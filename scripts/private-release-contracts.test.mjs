import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  createOwnerCheckpoints, createRequestBudget, matchesApiResponse, matchesMailboxMessage,
  openOwnerIntake, parseMailboxAction, searchOwnerIntake, verifyOwnerHandoff, verifyOwnerIntakeDetail, waitForApiAction,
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

const fixtureApi = 'https://api.ekavio.test:8443';
const wrongFixtureApi = 'https://wrong-api.example.invalid';
const fixtureList = '/api/billing/operator/access-requests';
const fixtureIntake = {
  receiptId: '55555555-5555-4555-8555-555555555555',
  publicReference: 'EV-REQ-' + 'A'.repeat(32),
};
const exactRecord = { id: fixtureIntake.receiptId, publicReference: fixtureIntake.publicReference };
const otherRecord = { id: '66666666-6666-4666-8666-666666666666', publicReference: 'EV-REQ-' + 'B'.repeat(32) };

function accessRequestMarkup(references) {
  return `<main>
    <h1>Commercial Intake</h1>
    <label>Search reference, business or contact<input id="search"></label>
    <section aria-label="Access requests">
      ` + references.map((ref, index) =>
        `<button type="button" data-index="` + index + `"><h3>Same synthetic business</h3><p>` + ref + `</p></button>`,
      ).join('') + `
    </section>
    <div id="detail"></div>
    </main>`;
}

function fixtureBrowserActions(config) {
  const { api, wrongApi, list, record, other, renderDetail, enabled, decoys } = config;
  document.querySelector('#search').addEventListener('input', async (event) => {
    const ref = encodeURIComponent(event.target.value);
    if (decoys) {
      await fetch(wrongApi + list + '?search=' + ref);
      await fetch(api + list + '/unrelated?search=' + ref);
      await fetch(api + list + '?search=' + ref, { method: 'POST' });
      await fetch(api + list + '?search=' + ref.slice(0, -1));
      await fetch(api + list + '?search=' + ref + '&%73earch=' + ref);
    }
    // Encode the first character explicitly so the match must use the decoded parameter.
    await fetch(api + list + '?page=1&search=%45' + ref.slice(1));
  }, { once: true });
  for (const row of document.querySelectorAll('button[data-index]')) {
    row.addEventListener('click', async () => {
      document.body.dataset.selectedIndex = row.dataset.index;
      if (decoys) {
        await fetch(api + list + '/' + other.id);
        await fetch(api + list + '/' + record.id, { method: 'POST' });
      }
      const response = await fetch(api + list + '/' + record.id);
      if (response.ok && renderDetail) {
        const reference = document.createElement('p');
        reference.className = 'public-reference';
        reference.textContent = (await response.json()).data.publicReference;
        const approve = document.createElement('button');
        approve.textContent = 'Mark approved';
        approve.disabled = !enabled;
        document.querySelector('#detail').append(reference, approve);
      }
    });
  }
}

async function navigationFixture(t, browser, options = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const detailRequested = Promise.withResolvers();
  const releaseDetail = Promise.withResolvers();
  t.after(async () => {
    releaseDetail.resolve();
    await context.close();
  });
  const hit = [];
  const {
    destination = origin + '/commercial/requests',
    records = [otherRecord, exactRecord],
    references = [otherRecord.publicReference, exactRecord.publicReference],
    detail = exactRecord, detailStatus = 200, holdDetail = false,
    renderDetail = true, enabled = true, decoys = false,
  } = options;
  const dashboard = `<aside aria-label="Workspace sidebar"><nav><details open>
    <summary>Platform operations</summary><a aria-label="Commercial Intake" href="` + destination + `">Commercial Intake</a>
    </details></nav></aside><main><section aria-label="Operator workspace">
    <a href="/commercial/requests">Commercial Intake</a></section></main>`;
  const config = { api: fixtureApi, wrongApi: wrongFixtureApi, list: fixtureList,
    record: exactRecord, other: otherRecord, renderDetail, enabled, decoys };
  const intake = accessRequestMarkup(references) + '<script>(' + fixtureBrowserActions.toString() + ')(' +
    JSON.stringify(config) + ');</script>';

  // No application or authority is mocked here. All traffic stays inside this browser fixture.
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.resourceType() === 'document') {
      if (url.href === origin + '/dashboard' || url.href === destination) {
        return route.fulfill({ contentType: 'text/html', body: url.pathname === '/dashboard' ? dashboard : intake });
      }
      return route.abort();
    }
    if (url.origin !== fixtureApi && url.origin !== wrongFixtureApi) return route.abort();
    const headers = { 'access-control-allow-origin': origin };
    if (url.origin === fixtureApi && url.pathname === fixtureList + '/' + exactRecord.id && request.method() === 'GET') {
      detailRequested.resolve();
      if (holdDetail) await releaseDetail.promise;
      hit.push('target-detail');
      return route.fulfill({ status: detailStatus, headers, json: { data: detail } });
    }
    if (url.origin === fixtureApi && url.pathname === fixtureList && request.method() === 'GET' &&
        url.searchParams.getAll('search').length === 1 && url.searchParams.get('search') === exactRecord.publicReference) {
      hit.push('target-search');
      return route.fulfill({ headers, json: { data: records } });
    }
    // Return a plausible result even for decoys so a too-broad response filter would pass.
    hit.push('decoy');
    return route.fulfill({ headers, json: { data: [exactRecord] } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  await page.goto(origin + '/dashboard');
  return { page, hit, detailRequested: detailRequested.promise, releaseDetail: releaseDetail.resolve };
}

test('owner intake navigation in a disposable Playwright browser', { timeout: 60000 }, async (t) => {
  const require = createRequire(new URL('../frontend/package.json', import.meta.url));
  const { chromium, expect } = require('@playwright/test');
  const browser = await chromium.launch({ headless: true, timeout: 10000 });
  t.after(() => browser.close());
  const check = expect.configure({ timeout: 1200 });
  const noStatus = () => {};
  const search = (page, record = noStatus) => searchOwnerIntake(page, check, fixtureApi, fixtureIntake, record);
  const verifyDetail = (page, row, record = noStatus) =>
    verifyOwnerIntakeDetail(page, check, fixtureApi, fixtureIntake, row, record);

  await t.test('page-wide navigation is ambiguous at the rehearsal viewport and the scoped link opens the intake', async (t) => {
    const { page } = await navigationFixture(t, browser);
    assert.deepEqual(page.viewportSize(), { width: 1280, height: 720 });
    const old = page.getByRole('link', { name: 'Commercial Intake', exact: true });
    assert.equal(await old.count(), 2);
    await assert.rejects(() => old.click(), /strict mode violation/);
    await openOwnerIntake(page, check, origin);
    assert.equal(page.url(), origin + '/commercial/requests');
  });

  await t.test('a wrong origin or pathname rejects navigation even when the destination renders the intake UI', async (t) => {
    for (const destination of [wrongFixtureApi + '/commercial/requests', origin + '/commercial/requests/other']) {
      const { page, hit } = await navigationFixture(t, browser, { destination });
      await assert.rejects(openOwnerIntake(page, check, origin), /toHaveURL/);
      assert.equal(page.url(), destination);
      assert.deepEqual(hit, []);
    }
  });

  await t.test('the exact decoded list query ignores unrelated responses and selects the exact reference among same-name rows', async (t) => {
    const { page, hit } = await navigationFixture(t, browser, { decoys: true });
    const statuses = [];
    await openOwnerIntake(page, check, origin);
    const row = await search(page, (status) => statuses.push(status));
    assert.equal(await row.getAttribute('data-index'), '1');
    assert.deepEqual(hit, ['decoy', 'decoy', 'decoy', 'decoy', 'decoy', 'target-search']);
    assert.deepEqual(statuses, [200]);
    await verifyDetail(page, row, (status) => statuses.push(status));
    assert.equal(await page.locator('body').getAttribute('data-selected-index'), '1');
    assert.deepEqual(statuses, [200, 200]);
    assert.deepEqual(hit.slice(-3), ['decoy', 'decoy', 'target-detail']);
  });

  await t.test('truncated, near-match and duplicate visible references cannot select a row', async (t) => {
    for (const references of [
      [exactRecord.publicReference.slice(0, -1), exactRecord.publicReference + 'X'],
      [exactRecord.publicReference, exactRecord.publicReference],
    ]) {
      const { page } = await navigationFixture(t, browser, { references });
      await openOwnerIntake(page, check, origin);
      await assert.rejects(search(page), /toHaveCount/);
      assert.equal(await page.locator('body').getAttribute('data-selected-index'), null);
    }
  });

  await t.test('mismatched or duplicate list records reject selection despite the exact row being visible', async (t) => {
    for (const records of [
      [{ ...exactRecord, id: otherRecord.id }],
      [{ ...exactRecord, publicReference: otherRecord.publicReference }],
      [exactRecord, exactRecord],
    ]) {
      const { page } = await navigationFixture(t, browser, { records });
      await openOwnerIntake(page, check, origin);
      await assert.rejects(search(page), /did not return one matching record/);
      assert.equal(await page.locator('body').getAttribute('data-selected-index'), null);
    }
  });

  await t.test('detail readiness stays pending until the exact response arrives and approval is enabled', async (t) => {
    const { page, detailRequested, releaseDetail } = await navigationFixture(t, browser, { holdDetail: true, enabled: false });
    const statuses = [];
    let ready = false;
    await openOwnerIntake(page, check, origin);
    const row = await search(page);
    const pending = verifyDetail(page, row, (status) => statuses.push(status)).then(() => { ready = true; });
    try {
      await detailRequested;
      assert.deepEqual(statuses, []);
      assert.equal(ready, false);
      releaseDetail();
      const approve = page.getByRole('button', { name: 'Mark approved', exact: true });
      await check(approve).toBeDisabled();
      assert.deepEqual(statuses, [200]);
      assert.equal(ready, false);
      await approve.evaluate((button) => { button.disabled = false; });
      await pending;
      assert.equal(ready, true);
    } finally {
      releaseDetail();
      await pending.catch(() => {});
    }
  });

  await t.test('unsuccessful or wrong detail data, missing panel content and disabled approval reject readiness', async (t) => {
    for (const [options, error] of [
      [{ detailStatus: 503 }, /detail did not load/],
      [{ detail: { ...exactRecord, id: otherRecord.id } }, /did not match/],
      [{ detail: { ...exactRecord, publicReference: otherRecord.publicReference } }, /did not match/],
      [{ renderDetail: false }, /toHaveText/],
      [{ enabled: false }, /toBeEnabled/],
    ]) {
      const { page } = await navigationFixture(t, browser, options);
      await openOwnerIntake(page, check, origin);
      const row = await search(page);
      await assert.rejects(verifyDetail(page, row), error);
    }
  });
});

test('owner intake receipts accept the three new checkpoint IDs and reject the obsolete ID', async () => {
  const receipts = [];
  const check = createOwnerCheckpoints((line) => receipts.push(line));
  await check('owner-intake-open', () => {});
  await check('owner-intake-search', (recordStatus) => recordStatus(200));
  await assert.rejects(check('owner-intake-detail', (recordStatus) => {
    recordStatus(503);
    throw new Error('Sensitive fixture exception');
  }));
  await assert.rejects(check('owner-intake-navigation', () => assert.fail('obsolete checkpoint executed')),
    /Unknown owner checkpoint/);
  assert.deepEqual(forward(receipts.join('\n')), {
    status: 0,
    receipts: ['PASS browser owner-intake-open', 'PASS browser owner-intake-search status=200',
      'FAIL browser owner-intake-detail status=503'],
  });
  assert.deepEqual(forward(receipts.concat('PASS browser owner-intake-navigation').join('\n')), {
    status: 1, receipts,
  });
});
