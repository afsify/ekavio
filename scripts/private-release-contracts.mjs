import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const mailboxContracts = {
  commercial_owner_setup: {
    subject: 'EkaVio — Set up your workspace owner account',
    path: '/onboarding',
    fragment: 'mailbox',
  },
  staff_invitation: {
    subject: 'EkaVio — Your workspace invitation',
    path: '/accept-invitation',
    fragment: 'token',
  },
};

export function matchesMailboxMessage(message, purpose, address) {
  const contract = mailboxContracts[purpose];
  return Boolean(contract) && message?.Subject === contract.subject &&
    Array.isArray(message?.To) && message.To.some((recipient) => recipient?.Address === address);
}

export function parseMailboxAction(message, purpose, origin) {
  const contract = mailboxContracts[purpose];
  const links = typeof message?.Text === 'string' ? message.Text.match(/https?:\/\/[^\s<>]+/gi) : null;
  const invalid = () => new Error('Invalid synthetic mailbox action');
  if (!contract || message?.Subject !== contract.subject || links?.length !== 1) throw invalid();
  let url;
  try { url = new URL(links[0]); } catch { throw invalid(); }
  const fragment = '#' + contract.fragment + '=';
  const secret = url.hash.slice(fragment.length);
  if (url.protocol !== 'https:' || url.origin !== origin || url.pathname !== contract.path ||
      !url.hash.startsWith(fragment) || !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
      Buffer.from(secret, 'base64url').toString('base64url') !== secret ||
      links[0] !== origin + contract.path + fragment + secret) throw invalid();
  return url.href;
}

// Mirrors the pinned server's sensitive auth and two public commercial rate limiters.
// CORS handles OPTIONS before route limiters. Count preflights only in total traffic.
const sensitive = new Set(['/login', '/refresh', '/register', '/forgot-password',
  '/reset-password', '/inspect-action', '/verify-email', '/email', '/email/resend',
  '/accept-invitation']);
const limits = { api: 90, auth: 18, intake: 4, onboarding: 9 };
export function createRequestBudget() {
  const counts = { api: 0, auth: 0, intake: 0, onboarding: 0 };
  let failed = false;
  return {
    allow(requestTarget, method = 'GET') {
      if (failed) return false;
      const path = new URL(requestTarget, 'https://api.ekavio.test').pathname.toLowerCase().replace(/\/+$/, '');
      if (path !== '/api' && !path.startsWith('/api/')) return true;
      counts.api++;
      if (method !== 'OPTIONS') {
        if (path.startsWith('/api/auth/') && sensitive.has(path.slice('/api/auth'.length))) counts.auth++;
        if (path === '/api/public/access-requests') counts.intake++;
        if (path.startsWith('/api/public/onboarding/')) counts.onboarding++;
      }
      failed = Object.keys(limits).some((key) => counts[key] > limits[key]);
      return !failed;
    },
    noteStatus(status) { if (status === 429) failed = true; },
    snapshot() { return { failed, ...counts }; },
  };
}

// Match the intended request even when a CORS preflight uses the same URL.
export const matchesApiResponse = (response, origin, path, method = 'POST') =>
  response.url() === origin + path && response.request().method() === method;

export async function waitForApiAction(page, origin, path, action, method = 'POST') {
  const [response] = await Promise.all([
    page.waitForResponse((r) => matchesApiResponse(r, origin, path, method)),
    Promise.resolve().then(action),
  ]);
  return response;
}

export async function verifyOwnerHandoff(page, expect, origin, handoffUrl, businessName, recordStatus) {
  const response = await waitForApiAction(page, origin, '/api/public/onboarding/inspect', () => page.goto(handoffUrl));
  const status = response.status();
  recordStatus(status);
  if (status !== 200) throw new Error('Owner handoff inspection did not succeed');
  await expect(page.getByRole('heading', { name: businessName, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send setup link', exact: true })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Confirm password', { exact: true })).toHaveCount(0);
}

const ownerCheckpoints = new Set([
  'owner-pricing', 'owner-intake', 'owner-intake-navigation', 'owner-approval',
  'owner-agreement', 'owner-settlement', 'owner-invitation', 'owner-handoff-inspection',
  'owner-reject-handoff-completion', 'owner-mailbox-request', 'owner-mailbox-delivery',
  'owner-mailbox-link', 'owner-proof-inspection', 'owner-account-completion',
  'owner-replay-rejection', 'owner-login', 'owner-authority',
]);

export function createOwnerCheckpoints(emit) {
  return async (id, action) => {
    if (!ownerCheckpoints.has(id)) throw new Error('Unknown owner checkpoint');
    let status;
    const recordStatus = (value) => {
      if (!Number.isInteger(value) || value < 100 || value > 599) {
        throw new Error('Invalid checkpoint HTTP status');
      }
      status = value;
    };
    try {
      const result = await action(recordStatus);
      emit('PASS browser ' + id + (status === undefined ? '' : ' status=' + status));
      return result;
    } catch (error) {
      emit('FAIL browser ' + id + (status === undefined ? '' : ' status=' + status));
      throw error;
    }
  };
}

// These existing outer receipts are fixed strings. Free-form errors never cross this boundary.
const browserReceipts = new Set([
  'PASS browser login rotation secure cookies and origins',
  'PASS browser mailbox-proven commercial owner',
  'PASS browser operator tenant branch RBAC and entitlement boundaries',
  'PASS browser staff enrollment existing-account invitation and licensed seats',
  'PASS browser Socket.IO authorization and reconnect',
  'PASS browser logout and session revocation',
  'PASS browser S1-R response-loss recovery',
  'FAIL browser setup',
  'FAIL browser production browser login rotation and origin',
  'FAIL browser mailbox-proven commercial owner',
  'FAIL browser tenant RBAC branch and entitlement denials',
  'FAIL browser staff mailbox enrollment and existing-account invitation',
  'FAIL browser Socket.IO authorization and reconnect',
  'FAIL browser logout and session revocation',
  'FAIL browser S1-R recovery after a committed refresh response is lost',
  'FAIL browser PWA control offline shell and cache isolation',
  'FAIL browser production request budget',
]);

function isBrowserReceipt(line) {
  if (browserReceipts.has(line)) return true;
  const owner = /^(?:PASS|FAIL) browser (owner-[a-z-]+)(?: status=[1-5][0-9]{2})?$/.exec(line);
  if (owner?.[0] === line) return ownerCheckpoints.has(owner[1]);
  const budget = /^PASS browser budget API (0|[1-9][0-9]?) auth (0|[1-9][0-9]?) intake (0|[1-9][0-9]?) onboarding (0|[1-9][0-9]?)$/.exec(line);
  return Boolean(budget?.[0] === line && [limits.api, limits.auth, limits.intake, limits.onboarding]
    .every((limit, index) => Number(budget[index + 1]) <= limit));
}

export function forwardBrowserReceipts(input, emit, { requireAcceptance = false } = {}) {
  let valid = true;
  let accepted = false;
  let failed = false;
  for (const line of input.split(/\r?\n/)) {
    if (!line) continue;
    if (line === 'PASS browser acceptance') {
      valid &&= !accepted;
      accepted = true;
    } else if (isBrowserReceipt(line)) {
      emit(line);
      failed ||= line.startsWith('FAIL ');
    } else {
      valid = false;
    }
  }
  if (!requireAcceptance) return valid && !accepted;
  if (!valid || !accepted || failed) return false;
  emit('PASS browser acceptance');
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, flag, ...extra] = process.argv.slice(2);
  if (command !== '--forward-browser-receipts' ||
      (flag !== undefined && flag !== '--require-acceptance') || extra.length) {
    process.exitCode = 1;
  } else {
    const valid = forwardBrowserReceipts(readFileSync(0, 'utf8'), console.log, {
      requireAcceptance: flag === '--require-acceptance',
    });
    if (!valid) process.exitCode = 1;
  }
}
