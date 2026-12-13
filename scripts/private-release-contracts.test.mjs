import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequestBudget, matchesMailboxMessage, parseMailboxAction } from './private-release-contracts.mjs';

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
