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
