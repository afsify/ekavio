import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { extname, resolve, sep } from 'node:path';
import { createRequestBudget, matchesMailboxMessage, parseMailboxAction } from './private-release-contracts.mjs';

const require = createRequire('/work/package.json');
const { chromium, request, expect } = require('@playwright/test');
const { io } = require('socket.io-client');
const site = 'https://app.ekavio.test:8443';
const api = 'https://api.ekavio.test:8443';
const frontend = '/work/dist';
const phone = process.env.QA_PHONE;
const password = process.env.QA_PASSWORD;
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
let stage = 'setup';
const budget = createRequestBudget();

const tls = {
  cert: readFileSync('/qa-tls/server.crt'),
  key: readFileSync('/qa-tls/server.key'),
};
function proxyHeaders(req) {
  const { connection, upgrade, 'x-forwarded-for': oldFor, 'x-forwarded-host': oldHost,
    'x-forwarded-proto': oldProto, forwarded, ...headers } = req.headers;
  return {
    ...headers,
    host: 'app:5000',
    'x-forwarded-for': req.socket.remoteAddress,
    'x-forwarded-host': 'api.ekavio.test:8443',
    'x-forwarded-proto': 'https',
    ...(upgrade && connection ? { connection: 'Upgrade', upgrade } : {}),
  };
}
const gateway = createServer(tls, (req, res) => {
  if (req.headers.host === 'api.ekavio.test:8443' && /^\/(?:api|socket\.io|health)(?:\/|\?|$)/.test(req.url)) {
    if (!budget.allow(req.url, req.method)) { res.writeHead(503).end(); return; }
    const up = httpRequest({ hostname: 'app', port: 5000, method: req.method,
      path: req.url, headers: proxyHeaders(req), timeout: 12_000 }, (response) => {
      budget.noteStatus(response.statusCode);
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    up.on('timeout', () => up.destroy());
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
    return;
  }
  if (req.headers.host !== 'app.ekavio.test:8443' || !['GET', 'HEAD'].includes(req.method)
      || /^\/(?:api|socket\.io|__test)(?:\/|\?|$)/.test(req.url)) {
    res.writeHead(404).end();
    return;
  }
  try {
    const url = new URL(req.url, site);
    let path = resolve(frontend, '.' + decodeURIComponent(url.pathname));
    if (path !== frontend && !path.startsWith(frontend + sep)) {
      res.writeHead(404).end(); return;
    }
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      // Render static-site navigation fallback, without turning missing assets into HTML.
      if (!req.headers.accept?.includes('text/html')) { res.writeHead(404).end(); return; }
      path = resolve(frontend, 'index.html');
    }
    res.writeHead(200, { 'content-type': mime[extname(path)] ?? 'application/octet-stream' });
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).on('error', () => res.destroy()).pipe(res);
  } catch {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});
gateway.on('upgrade', (req, socket, head) => {
  if (req.headers.host !== 'api.ekavio.test:8443' || !req.url.startsWith('/socket.io/')) {
    socket.destroy(); return;
  }
  const up = connect(5000, 'app');
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
  up.on('connect', () => {
    const headers = Object.entries(proxyHeaders(req)).flatMap(([key, value]) =>
      (Array.isArray(value) ? value : [value]).map((entry) => key + ': ' + entry));
    up.write([req.method + ' ' + req.url + ' HTTP/1.1', ...headers, '', ''].join('\r\n'));
    if (head.length) up.write(head);
    socket.pipe(up).pipe(socket);
  });
});

const scope = (actor, org = actor.organizationId, branch = actor.branchId) => ({
  authorization: 'Bearer ' + actor.accessToken,
  'x-tenant-id': org,
  'x-branch-id': branch,
});
const endpoint = (response, path) => response.url() === api + path && response.request().method() === 'POST';
const randomMail = () => randomUUID() + '@example.invalid';
const credential = () => randomUUID() + '-qa!';
async function mailbox(address, purpose) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const received = await fetch('http://mail:8025/api/v1/messages', { signal: AbortSignal.timeout(3500) });
    assert.equal(received.status, 200);
    const message = (await received.json()).messages.find((item) =>
      matchesMailboxMessage(item, purpose, address));
    if (message) {
      const response = await fetch('http://mail:8025/api/v1/message/' + encodeURIComponent(message.ID),
        { signal: AbortSignal.timeout(3500) });
      assert.equal(response.status, 200);
      return parseMailboxAction(await response.json(), purpose, site);
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error('Missing synthetic message');
}
async function uiLogin(page, identifier, secret) {
  await page.goto(site + '/login');
  await page.getByLabel('Phone or email').fill(identifier);
  await page.getByLabel('Password', { exact: true }).fill(secret);
  const login = page.waitForResponse((r) => endpoint(r, '/api/auth/login'));
  await page.getByRole('button', { name: 'Sign In to Ekavio' }).click();
  const response = await login;
  assert.equal(response.status(), 200);
  const actor = await response.json();
  assert.match(actor.accessToken, /^[^.]+\.[^.]+\.[^.]+$/);
  await expect(page).toHaveURL(/dashboard/);
  return actor;
}
async function apiLogin(client, identifier, secret) {
  const response = await client.post(api + '/api/auth/login', { data: { identifier, password: secret } });
  assert.equal(response.status(), 200);
  return response.json();
}
async function browserCookie(context) {
  const cookie = (await context.cookies(api + '/api/auth/refresh')).find((item) => item.name === 'ekavio_refresh');
  assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax' &&
    cookie.path === '/api/auth' && cookie.domain === 'api.ekavio.test');
  return cookie;
}
async function reviewed(page, label) {
  await page.getByRole('button', { name: label, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Review', exact: true }).click();
  await dialog.getByRole('button', { name: label, exact: true }).click();
}
async function ownerEnrollment(page, browser, http, operator) {
  const email = randomMail();
  const name = 'Synthetic rehearsal customer';
  const auth = scope(operator);
  const pricing = await http.put(api + '/api/billing/operator/public-pricing/plan/pilot-core', {
    headers: auth, data: { pricingMode: 'fixed', currency: 'INR', monthlyPriceMinor: '10000',
      yearlyPriceMinor: '100000', published: true, displayOrder: 0, marketingLabel: null },
  });
  assert.equal(pricing.status(), 200);
  const receipt = await http.post(api + '/api/public/access-requests', {
    data: { businessName: name, businessType: 'Clinic', contactName: 'Synthetic owner',
      phone: '+12025550134', email, billingCycle: 'monthly', planKey: 'pilot-core', addOnKeys: [] },
  });
  assert.equal(receipt.status(), 201);
  const reference = (await receipt.json()).data.publicReference;
  await page.getByRole('link', { name: 'Commercial Intake', exact: true }).click();
  await page.getByLabel('Search reference, business or contact').fill(reference);
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await reviewed(page, 'Mark approved');
  await expect(page.getByRole('heading', { name: 'Finalize commercial agreement' })).toBeVisible();
  await expect(page.getByText('Unverified. Mailbox proof is required during owner setup.')).toBeVisible();
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 30);
  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await page.getByLabel('Agreed total ₹', { exact: true }).fill('100');
  await page.getByLabel('Adjustment / complimentary reason').fill('Synthetic rehearsal approval');
  await page.getByLabel('Subscription starts').fill(local(start));
  await page.getByLabel('Subscription ends').fill(local(end));
  await reviewed(page, 'Finalize agreement');
  await expect(page.getByRole('heading', { name: 'Record manual payment' })).toBeVisible();
  await page.getByLabel('Amount ₹', { exact: true }).fill('100');
  await page.getByLabel('Safe reference (optional)').fill('Synthetic sandbox record, no real funds');
  await page.getByLabel('Paid at').fill(local(new Date()));
  await reviewed(page, 'Record payment');
  const invitation = page.waitForResponse((r) => r.url().endsWith('/onboarding-invitations') && r.request().method() === 'POST');
  await reviewed(page, 'Generate onboarding link');
  const invitationResponse = await invitation;
  assert.equal(invitationResponse.status(), 201);
  const handoff = new URL((await invitationResponse.json()).data.onboardingPath, site);
  assert.equal(handoff.origin, site);
  assert.equal(handoff.pathname, '/onboarding');
  assert.match(handoff.hash, /^#token=[A-Za-z0-9_-]{43}$/);
  const setupContext = await browser.newContext();
  const setup = await setupContext.newPage();
  const secret = credential();
  try {
    await setup.goto(handoff.href);
    await expect(setup.getByLabel('Password', { exact: true })).toHaveCount(0);
    const denied = await http.post(api + '/api/public/onboarding/complete', {
      data: { mailboxToken: new URLSearchParams(handoff.hash.slice(1)).get('token'), password: secret, timezone: 'Asia/Kolkata' },
    });
    assert.equal(denied.status(), 410);
    await setup.getByRole('button', { name: 'Send setup link' }).click();
    await expect(setup.getByRole('status').filter({ hasText: 'Check your inbox' })).toBeVisible();
    const url = await mailbox(email, 'commercial_owner_setup');
    await setup.goto(url);
    await expect(setup).toHaveURL(/onboarding$/);
    await setup.getByLabel('Password', { exact: true }).fill(secret);
    await setup.getByLabel('Confirm password', { exact: true }).fill(secret);
    await setup.getByRole('button', { name: 'Create my workspace' }).click();
    await expect(setup).toHaveURL(/login$/);
    const replay = setup.waitForResponse((r) => r.url().endsWith('/onboarding/inspect-mailbox'));
    await setup.goto(url);
    assert.equal((await replay).status(), 410);
  } finally {
    await setupContext.close();
  }
  const actor = await apiLogin(http, email, secret);
  assert.equal(actor.role, 'owner');
  assert.equal(actor.platformOperator, false);
  assert.notEqual(actor.organizationId, operator.organizationId);
  return actor;
}

async function staffEnrollment(browser, http, issuer, operator) {
  const path = '/api/staff/invitations';
  const email = randomMail();
  const record = { name: 'Synthetic enrollment', role: 'staff', branchIds: [issuer.branchId] };
  const invitation = await http.post(api + path, {
    headers: scope(issuer), data: { ...record, email },
  });
  assert.equal(invitation.status(), 201);
  assert.equal((await invitation.json()).data.delivery, 'email');
  const link = await mailbox(email, 'staff_invitation');
  const context = await browser.newContext();
  const page = await context.newPage();
  const secret = credential();
  try {
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Set up your account' })).toBeVisible();
    await page.getByLabel('New password', { exact: true }).fill(secret);
    await page.getByLabel('Confirm password', { exact: true }).fill(secret);
    const result = page.waitForResponse((r) => endpoint(r, '/api/auth/accept-invitation'));
    await page.getByRole('button', { name: 'Accept invitation', exact: true }).click();
    const accepted = await result;
    assert.ok(accepted.ok());
    assert.equal(await accepted.headerValue('set-cookie'), null);
    await page.goto(link);
    await expect(page.getByRole('alert')).toContainText('already used');
  } finally {
    await context.close();
  }
  const staff = await apiLogin(http, email, secret);
  assert.equal(staff.role, 'staff');
  assert.equal(staff.branchId, issuer.branchId);
  assert.equal((await http.get(api + path, { headers: scope(staff) })).status(), 403);

  const existing = await http.post(api + path, {
    headers: scope(issuer), data: { ...record, phone },
  });
  assert.equal(existing.status(), 201);
  const handoff = (await existing.json()).data;
  assert.equal(handoff.delivery, 'manual');
  const existingUrl = new URL(handoff.handoffUrl);
  assert.equal(existingUrl.origin, site);
  const token = new URLSearchParams(existingUrl.hash.slice(1)).get('token');
  const accept = '/api/auth/accept-existing-invitation';
  assert.equal((await http.post(api + accept, { data: { token } })).status(), 401);
  assert.equal((await http.post(api + accept, { headers: scope(issuer), data: { token } })).status(), 403);
  assert.equal((await http.post(api + accept, { headers: scope(operator), data: { token } })).status(), 200);
  assert.equal((await http.get(api + '/api/organization/context', {
    headers: scope(operator, issuer.organizationId, issuer.branchId),
  })).status(), 200);
  for (let i = 0; i < 3; i++) {
    const reservation = await http.post(api + path, { headers: scope(issuer), data: { ...record, email: randomMail() } });
    assert.equal(reservation.status(), i < 2 ? 201 : 409);
  }
  return staff;
}

function socketEvent(socket, event) {
  return new Promise((resolveEvent, rejectEvent) => {
    const timer = setTimeout(() => { socket.off(event, done); rejectEvent(new Error('Socket event timeout')); }, 7000);
    function done(value) { clearTimeout(timer); resolveEvent(value); }
    socket.once(event, done);
  });
}
const realtime = (actor, org = actor.organizationId, branch = actor.branchId, origin = site) => io(api, {
  autoConnect: false, forceNew: true, timeout: 4000, reconnectionAttempts: 1, reconnectionDelay: 250,
  transports: ['websocket'], extraHeaders: { Origin: origin },
  auth: { token: actor.accessToken, organizationId: org, branchId: branch },
});
async function denySocket(actor, org, branch, origin) {
  const socket = realtime(actor, org, branch, origin);
  try {
    const denied = socketEvent(socket, 'connect_error');
    socket.connect();
    await denied;
    assert.equal(socket.connected, false);
  } finally { socket.close(); }
}

let browser, http;
try {
  assert.match(phone, /^\+1202555\d{4}$/);
  assert.match(password, /^[0-9a-f]{48}$/);
  await new Promise((done, fail) => {
    gateway.once('error', fail);
    gateway.listen(8443, '127.0.0.1', done);
  });
  browser = await chromium.launch({ headless: true });
  http = await request.newContext({ timeout: 6500, ignoreHTTPSErrors: false });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: false });
  const page = await ctx.newPage();
  const network = new Set();
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/')) network.add(url.origin);
  });
  const sockets = new Set();
  page.on('websocket', (socket) => sockets.add(new URL(socket.url()).origin));
  stage = 'production browser login rotation and origin';
  let operator = await uiLogin(page, phone, password);
  assert.equal(operator.platformOperator, true);
  assert.equal(operator.entitlements.limits.staff, 5);
  const initialCookie = await browserCookie(ctx);
  const rotating = page.waitForResponse((r) => endpoint(r, '/api/auth/refresh'));
  await page.reload();
  const rotation = await rotating;
  assert.equal(rotation.status(), 200);
  await rotation.finished();
  operator = await rotation.json();
  assert.notEqual((await browserCookie(ctx)).value, initialCookie.value);
  await expect(page.getByRole('complementary', { name: 'Workspace sidebar' })).toBeVisible();
  assert.deepEqual([...network], [api]);
  await expect.poll(() => sockets.has(api.replace('https:', 'wss:'))).toBeTruthy();
  assert.equal((await http.get(api + '/api/platform/organizations', { headers: scope(operator) })).status(), 200);
  assert.equal((await http.get(api + '/api/inventory', { headers: scope(operator) })).status(), 403);

  console.log('PASS browser login rotation secure cookies and origins');
  stage = 'mailbox-proven commercial owner';
  const owner = await ownerEnrollment(page, browser, http, operator);
  console.log('PASS browser mailbox-proven commercial owner');
  stage = 'tenant RBAC branch and entitlement denials';
  assert.equal((await http.get(api + '/api/platform/organizations', { headers: scope(owner) })).status(), 403);
  assert.equal((await http.get(api + '/api/organization/context', {
    headers: scope(owner, operator.organizationId, operator.branchId),
  })).status(), 403);
  assert.equal((await http.get(api + '/api/organization/context', {
    headers: scope(owner, owner.organizationId, operator.branchId),
  })).status(), 403);

  console.log('PASS browser operator tenant branch RBAC and entitlement boundaries');
  stage = 'staff mailbox enrollment and existing-account invitation';
  const staff = await staffEnrollment(browser, http, owner, operator);
  console.log('PASS browser staff enrollment existing-account invitation and licensed seats');
  stage = 'Socket.IO authorization and reconnect';
  await denySocket(staff, operator.organizationId, operator.branchId);
  await denySocket(staff, staff.organizationId, operator.branchId);
  await denySocket(staff, staff.organizationId, staff.branchId, 'https://untrusted.invalid');
  const socket = realtime(operator);
  try {
    const connected = socketEvent(socket, 'connect');
    socket.connect();
    await connected;
    const previous = socket.id;
    const reconnected = socketEvent(socket, 'connect');
    socket.io.engine.close();
    await reconnected;
    assert.notEqual(socket.id, previous);

    console.log('PASS browser Socket.IO authorization and reconnect');
    stage = 'logout and session revocation';
    const ended = socketEvent(socket, 'disconnect');
    const cookie = await browserCookie(ctx);
    const loggedOut = page.waitForResponse((r) => endpoint(r, '/api/auth/logout'));
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    assert.equal((await loggedOut).status(), 200);
    await ended;
    await expect(page).toHaveURL(/\/login$/);
    assert.equal((await http.get(api + '/api/organization/context', { headers: scope(operator) })).status(), 401);
    assert.equal((await http.post(api + '/api/auth/refresh', {
      headers: { cookie: cookie.name + '=' + cookie.value },
    })).status(), 401);
    await denySocket(operator);
  } finally { socket.close(); }

  console.log('PASS browser logout and session revocation');
  stage = 'S1-R recovery after a committed refresh response is lost';
  await uiLogin(page, phone, password);
  const lost = await browserCookie(ctx);
  const refresh = api + '/api/auth/refresh';
  let injected = false;
  await page.route(refresh, async (route) => {
    if (injected || route.request().method() !== 'POST') return route.continue();
    injected = true;
    const committed = await http.post(refresh, { headers: { cookie: lost.name + '=' + lost.value } });
    assert.equal(committed.status(), 200);
    await committed.dispose();
    await route.abort('connectionfailed');
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'We couldn’t reach your workspace' })).toBeVisible();
  assert.equal((await browserCookie(ctx)).value, lost.value);
  const rejected = page.waitForResponse((r) => endpoint(r, '/api/auth/refresh'));
  await page.getByRole('button', { name: 'Try again' }).click();
  assert.equal((await rejected).status(), 401);
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('main').getByRole('status')).toContainText('Sign in again to continue.');
  assert.equal(await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      for (const item of await (await caches.open(name)).keys()) {
        const url = new URL(item.url);
        if (url.origin !== location.origin || /^\/(?:api|socket\.io)(?:\/|$)/.test(url.pathname)) return false;
      }
    }
    return true;
  }), true);
  await ctx.close();
  console.log('PASS browser S1-R response-loss recovery');

  stage = 'PWA control offline shell and cache isolation';
  const pwa = await browser.newContext({ ignoreHTTPSErrors: false });
  const publicPage = await pwa.newPage();
  await publicPage.goto(site);
  await publicPage.getByRole('navigation', { name: 'Public navigation' }).waitFor();
  await publicPage.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  await publicPage.reload();
  await publicPage.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const cache = await publicPage.evaluate(async (service) => {
    const live = await fetch(service + '/api/public/commercial/catalogue');
    const active = (await navigator.serviceWorker.ready).active.scriptURL;
    const entries = [];
    for (const name of await caches.keys()) for (const item of await (await caches.open(name)).keys()) entries.push(item.url);
    return { status: live.status, active, entries };
  }, api);
  assert.equal(cache.status, 200);
  assert.equal(cache.active, site + '/sw.js');
  assert.ok(cache.entries.some((entry) => new URL(entry).pathname === '/index.html'));
  assert.ok(cache.entries.every((entry) => new URL(entry).origin === site &&
    !/^\/(?:api|socket\.io)(?:\/|$)/.test(new URL(entry).pathname)));
  await pwa.setOffline(true);
  await publicPage.reload();
  await publicPage.getByRole('navigation', { name: 'Public navigation' }).waitFor();
  await pwa.close();
  stage = 'production request budget';
  const counts = budget.snapshot();
  assert.equal(counts.failed, false);
  console.log('PASS browser budget API ' + counts.api + ' auth ' + counts.auth +
    ' intake ' + counts.intake + ' onboarding ' + counts.onboarding);
  console.log('PASS browser acceptance');
} catch {
  // Stacks and assertion diffs can contain passwords, tokens, response bodies or cookies.
  console.log('FAIL browser ' + (budget.snapshot().failed ? 'production request budget' : stage));
  process.exitCode = 1;
} finally {
  await http?.dispose();
  await browser?.close();
  gateway.closeAllConnections();
  if (gateway.listening) await new Promise((done) => gateway.close(done));
}
