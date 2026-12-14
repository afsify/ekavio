import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createOwnerCheckpoints, createRequestBudget, matchesApiResponse, matchesMailboxMessage,
  parseMailboxAction, verifyOwnerHandoff, waitForApiAction,
} from './private-release-contracts.mjs';

const origin = 'https://app.ekavio.test:8443';
const address = 'synthetic@example.invalid';
const secret = Buffer.alloc(32, 1).toString('base64url');

for (const [purpose, Subject, path, fragment] of [
  ['commercial_owner_setup', 'EkaVio — Set up your workspace owner account', '/onboarding', 'mailbox'],
  ['staff_invitation', 'EkaVio — Your workspace invitation', '/accept-invitation', 'token'],
]) {
  const link = origin + path + '#' + fragment + '=' + secret;
  const message = { Subject, To: [{ Address: address }], Text: 'Synthetic mail\n' + link + '\n' };
  test(purpose + ' selects the exact subject and recipient and validates the production link', () => {
    assert.ok(matchesMailboxMessage(message, purpose, address));
    assert.equal(parseMailboxAction(message, purpose, origin), link);
    assert.equal(matchesMailboxMessage(message, purpose, 'other@example.invalid'), false);
    assert.equal(matchesMailboxMessage({ ...message, Subject: 'Fwd: ' + Subject }, purpose, address), false);
    assert.throws(() => parseMailboxAction({ ...message, Subject: 'Fwd: ' + Subject }, purpose, origin),
      /^Error: Invalid synthetic mailbox action$/);
  });

  test(purpose + ' rejects unsafe links and noncanonical secrets', () => {
    for (const Text of [
      link.replace('app.ekavio.test', 'api.ekavio.test'),
      link.replace('https:', 'http:'),
      link.replace(':8443', ''),
      link.replace('https://', 'https://untrusted@'),
      link.replace(path, '/other'),
      link.replace(path, '/other/..' + path),
      link.replace('#', '?state=1#'),
      link.replace('#' + fragment, fragment === 'token' ? '#mailbox' : '#token'),
      link + '&extra=1',
      link + ' ' + link,
      link.slice(0, -1),
      link.slice(0, -1) + 'B',
    ]) {
      assert.throws(() => parseMailboxAction({ ...message, Text }, purpose, origin),
        /^Error: Invalid synthetic mailbox action$/);
    }
  });
}

test('counts sensitive authentication separately from API and latches failures', () => {
  const budget = createRequestBudget();
  assert.ok(budget.allow('/socket.io/?transport=polling'));
  assert.ok(budget.allow('/api/auth/accept-existing-invitation'));
  assert.ok(budget.allow('/api/auth/login', 'OPTIONS'));
  for (let i = 0; i < 18; i++) assert.ok(budget.allow('/api/auth/inspect-action?x=1'));
  assert.deepEqual(budget.snapshot(), { failed: false, api: 20, auth: 18, intake: 0, onboarding: 0 });
  assert.equal(budget.allow('/api/auth/refresh'), false);
  assert.equal(budget.allow('/api/organization/context'), false);
});

test('enforces API and public route headroom and rejects upstream 429', () => {
  for (const [path, max] of [
    ['/api/organization/context', 90],
    ['/api/public/access-requests', 4],
    ['/api/public/onboarding/inspect-mailbox', 9],
  ]) {
    const budget = createRequestBudget();
    for (let i = 0; i < max; i++) assert.ok(budget.allow(path));
    assert.equal(budget.allow(path), false);
    assert.equal(budget.snapshot().failed, true);
  }
  const budget = createRequestBudget();
  budget.noteStatus(429);
  assert.equal(budget.allow('/api/organization/context'), false);
});

const api = 'https://api.ekavio.test:8443';
const replayPath = '/api/public/onboarding/inspect-mailbox';
const response = (url, method, status) => ({ url: () => url, request: () => ({ method: () => method }), status: () => status });

test('the replay waiter ignores OPTIONS and selects the exact POST 410', async () => {
  const preflight = response(api + replayPath, 'OPTIONS', 204);
  const replay = response(api + replayPath, 'POST', 410);
  const page = { waitForResponse: async (match) => [preflight, replay].find(match) };
  assert.equal((await waitForApiAction(page, api, replayPath, () => {})).status(), 410);
});

test('the replay matcher rejects other origins and endpoint variations', () => {
  assert.ok(matchesApiResponse(response(api + replayPath, 'POST', 410), api, replayPath));
  for (const url of [
    'http://api.ekavio.test:8443' + replayPath,
    'https://other.example.invalid:8443' + replayPath,
    api + '/other' + replayPath,
    api + replayPath + '/other',
    api + replayPath + '?extra=1',
    'https://api.ekavio.test' + replayPath,
  ]) assert.equal(matchesApiResponse(response(url, 'POST', 410), api, replayPath), false);
});

function handoffFixture({ status, headingVisible, buttonVisible, passwordCount, confirmationCount = 0 }) {
  const events = [];
  const business = 'Synthetic handoff';
  const handoff = origin + '/onboarding#token=' + secret;
  const page = {
    async waitForResponse(match) {
      events.push('watch');
      const observed = response(api + '/api/public/onboarding/inspect', 'POST', status);
      assert.ok(match(observed));
      return observed;
    },
    async goto(url) { assert.equal(url, handoff); events.push('navigate'); },
    getByRole(role, opts) {
      assert.deepEqual(opts, { name: role === 'heading' ? business : 'Send setup link', exact: true });
      return role;
    },
    getByLabel(label, opts) {
      assert.ok(label === 'Password' || label === 'Confirm password');
      assert.deepEqual(opts, { exact: true });
      return label;
    },
  };
  const expect = (target) => ({
    async toBeVisible() {
      events.push(target);
      assert.ok(target === 'heading' ? headingVisible : buttonVisible, 'Expected inspected handoff UI');
    },
    async toHaveCount(count) {
      events.push(target);
      assert.equal(target === 'Password' ? passwordCount : confirmationCount, count);
    },
  });
  return { events, check: () =>
    verifyOwnerHandoff(page, expect, api, handoff, business, (s) => events.push(s)) };
}

test('handoff readiness rejects invalid inspection and loading UI before password absence', async () => {
  for (const [state, calls] of [
    [{ status: 410, headingVisible: false, buttonVisible: false }, ['watch', 'navigate', 410]],
    [{ status: 200, headingVisible: false, buttonVisible: false }, ['watch', 'navigate', 200, 'heading']],
    [{ status: 200, headingVisible: true, buttonVisible: false }, ['watch', 'navigate', 200, 'heading', 'button']],
  ]) {
    const fixture = handoffFixture({ ...state, passwordCount: 0 });
    await assert.rejects(fixture.check);
    assert.deepEqual(fixture.events, calls);
  }
});

test('an inspected handoff checks that password controls are absent', async () => {
  const args = { status: 200, headingVisible: true, buttonVisible: true };
  const good = handoffFixture({ ...args, passwordCount: 0 });
  await good.check();
  assert.deepEqual(good.events, ['watch', 'navigate', 200, 'heading', 'button', 'Password', 'Confirm password']);
  const badPassword = handoffFixture({ ...args, passwordCount: 1 });
  await assert.rejects(badPassword.check);
  assert.deepEqual(badPassword.events, good.events.slice(0, -1));
  const badConfirmation = handoffFixture({ ...args, passwordCount: 0, confirmationCount: 1 });
  await assert.rejects(badConfirmation.check);
  assert.deepEqual(badConfirmation.events, good.events);
});

function forward(input, ...flags) {
  const script = fileURLToPath(new URL('./private-release-contracts.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--forward-browser-receipts', ...flags], {
    input, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  return { status: result.status, receipts: result.stdout.trimEnd().split(/\r?\n/).filter(Boolean) };
}

test('the production receipt CLI retains earlier checkpoints and exposes only the failed checkpoint and status', async () => {
  const lines = [];
  const check = createOwnerCheckpoints(line => lines.push(line));
  const sensitive = 'token=secret-example password=secret-example mailbox=secret@example.invalid';
  assert.equal(await check('owner-mailbox-request', async (record) => { record(202); return 'private result'; }), 'private result');
  await check('owner-mailbox-delivery', async (record) => { record(200); });
  await assert.rejects(check('owner-mailbox-link', () => { throw new Error(sensitive); }));
  await assert.rejects(check('owner-replay-rejection', (record) => { record(200); throw new Error(sensitive); }));
  assert.deepEqual(forward(lines.concat('FAIL browser mailbox-proven commercial owner').join('\n')), {
    status: 0,
    receipts: [
      'PASS browser owner-mailbox-request status=202', 'PASS browser owner-mailbox-delivery status=200',
      'FAIL browser owner-mailbox-link', 'FAIL browser owner-replay-rejection status=200',
      'FAIL browser mailbox-proven commercial owner',
    ],
  });
});

test('the receipt CLI rejects malformed IDs, status fields, counters and injected content', async () => {
  const invalid = [
    'PASS browser owner-unknown status=200', 'FAIL browser owner-agreement status=600',
    'FAIL browser owner-agreement status=099', 'PASS browser owner-agreement status=0200',
    'PASS browser owner-agreement status=200.0', 'PASS browser owner-agreement status=200 cookie=secret',
    'PASS browser owner-agreement status=200\rjunk', 'PASS browser owner-agreement status=200\u2028',
    'FAIL browser token secret', 'FAIL browser mailbox-proven commercial owner token=private',
    'PASS browser budget API 91 auth 1 intake 1 onboarding 1',
    'PASS browser budget API 31 auth 1 intake 1 onboarding 123456',
  ];
  assert.deepEqual(forward(['PASS browser owner-pricing status=200', ...invalid].join('\n')), {
    status: 1, receipts: ['PASS browser owner-pricing status=200'],
  });
  const receipts = [];
  const check = createOwnerCheckpoints(line => receipts.push(line));
  await assert.rejects(check('owner-unknown', () => assert.fail('must not execute unknown checkpoint')));
  await assert.rejects(check('owner-pricing', (record) => record('200 injected')));
  assert.deepEqual(receipts, ['FAIL browser owner-pricing']);
});

test('the success receipt is released only for a clean browser result', () => {
  const budget = 'PASS browser budget API 90 auth 18 intake 4 onboarding 9';
  const finish = 'PASS browser acceptance';
  assert.deepEqual(forward([budget, finish].join('\n'), '--require-acceptance'), {
    status: 0, receipts: [budget, finish],
  });
  assert.deepEqual(forward([budget, finish, 'FAIL browser owner-agreement status=400'].join('\n'), '--require-acceptance'), {
    status: 1, receipts: [budget, 'FAIL browser owner-agreement status=400'],
  });
  assert.deepEqual(forward(budget, '--require-acceptance'), { status: 1, receipts: [budget] });
});
