import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { freemem } from 'node:os';
import test, { type TestContext } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { initializeRuntimeConfig } from '../src/config/env.js';
import { runtimePostgresDatabase } from '../src/persistence/runtimePersistence.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { getMigrationStatus, migrate } from '../src/postgres/migrations.js';
import { PostgresSessionRepository } from '../src/postgres/sessionRepository.js';
import { LicensedTestAccounts } from './helpers/licensedAccounts.js';

const auditConstraint = 'branch_diagnostic_reject_audit';
const mib = 1024 * 1024;

function disposableAdminUrl(): URL {
  const raw = process.env.BRANCH_CREATE_TEST_URL;
  assert.ok(raw && URL.canParse(raw), 'Provide the disposable loopback PostgreSQL 18 admin URL');
  const url = new URL(raw);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.port
    && url.pathname === '/postgres' && url.username && url.password && !url.search && !url.hash,
    'Require an explicit loopback port and credentials for the disposable admin database');
  assert.ok(freemem() >= 1024 * mib, 'Require at least 1024 MiB available before PostgreSQL integration');
  return url;
}

function beforeCommitReceipt(error: unknown) {
  if (typeof error === 'object' && error !== null
    && 'code' in error && error.code === '23514'
    && 'constraint' in error && error.constraint === auditConstraint) {
    return { phase: 'before-commit', sqlstate: '23514', constraint: auditConstraint };
  }
  return { phase: 'before-commit' };
}

async function sanitized(operation: () => Promise<void>) {
  try { await operation(); }
  catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    assert.fail('Unexpected error in branch creation diagnostic');
  }
}

// Supply BRANCH_CREATE_TEST_URL for an owned, new cluster with the expected
// cluster_name. This suite does not initialize or connect to existing targets.
test('branch creation and commit-boundary diagnostics on disposable PostgreSQL 18', t => sanitized(async () => {
  const check = (name: string, run: (subtest: TestContext) => Promise<void>) =>
    t.test(name, subtest => sanitized(() => run(subtest)));
  const url = disposableAdminUrl();
  const admin = new PostgresDatabase(url.href);
  const fixture: { db?: PostgresDatabase; name?: string; listener?: ReturnType<typeof createServer> } = {};
  t.after(() => sanitized(async () => {
    try {
      if (fixture.listener?.listening) {
        const server = fixture.listener;
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    } finally {
      try {
        if (fixture.name) {
          await Promise.all([runtimePostgresDatabase.close(), fixture.db?.close()]);
          await admin.query(`DROP DATABASE "${fixture.name}"`);
        }
      } finally { await admin.close(); }
    }
  }));

  const identity = await admin.query(`SELECT
    current_database() = 'postgres' AND host(inet_server_addr()) = '127.0.0.1'
      AND current_setting('server_version_num')::integer BETWEEN 180000 AND 189999
      AND current_setting('cluster_name') = 'ekavio_branch_create_test'
      AND NOT EXISTS (SELECT FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres')
      AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid())
      AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public')
    AS disposable`);
  assert.equal(identity.rows[0]?.disposable, true, 'Disposable PostgreSQL 18 cluster identity and freshness must match');

  const name = 'ekavio_branch_qa_' + randomUUID().replaceAll('-', '');
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  fixture.name = name;
  const databaseUrl = new URL(url);
  databaseUrl.pathname = '/' + name;
  const db = new PostgresDatabase(databaseUrl.href);
  fixture.db = db;

  await migrate(db);
  const migrations = await getMigrationStatus(db);
  assert.equal(migrations.length, 24);
  assert.ok(migrations.every(migration => migration.state === 'applied'));

  const accounts = new LicensedTestAccounts(db);
  const owner = await accounts.registerAdmin({
    orgName: 'Branch QA', orgType: 'shop', userName: 'Branch owner', phone: '+919876540001', passwordHash: 'synthetic-only',
  });
  const foreign = await accounts.registerAdmin({
    orgName: 'Other Branch QA', orgType: 'shop', userName: 'Other owner', phone: '+919876540002', passwordHash: 'synthetic-only',
  });
  const config = initializeRuntimeConfig({
    NODE_ENV: 'test', EMAIL_TRANSPORT: 'disabled', DATABASE_URL: databaseUrl.href,
    JWT_SECRET: randomUUID(), REFRESH_TOKEN_SECRET: randomUUID(),
    HTTP_ALLOWED_ORIGINS: 'http://127.0.0.1', SOCKET_ALLOWED_ORIGINS: 'http://127.0.0.1',
  });
  assert.equal(config.email?.transport, 'disabled');

  const orgId = String(owner.user.tenantId);
  const userId = String(owner.user.id);
  const branchId = String((owner.branch as { id: string }).id);
  const sessionId = randomUUID().replaceAll('-', '');
  await new PostgresSessionRepository(db).create({
    sessionId, userId, refreshTokenHash: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 60_000), lastUsedAt: new Date(), revokedAt: null,
  });

  const edge = express();
  let droppedResponses = 0;
  edge.use((req, res, next) => {
    if (req.method === 'POST' && req.path === '/api/branches' && req.get('x-branch-diagnostic') === 'drop-response') {
      const json = res.json.bind(res);
      res.json = body => {
        if (res.statusCode !== 200) return json(body);
        droppedResponses++;
        res.destroy();
        return res;
      };
    }
    next();
  });
  edge.use(createApp({ config }));
  const server = createServer(edge);
  fixture.listener = server;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });

  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const token = jwt.sign({ id: userId, tenantId: orgId, sessionId }, config.jwtSecret);
  const auth = { Authorization: 'Bearer ' + token, 'x-tenant-id': orgId, 'x-branch-id': branchId };
  const branch = (code: string, status: 'active' | 'inactive' = 'inactive') => ({
    name: code, code, status, timezone: 'Asia/Kolkata',
  });
  const create = (body: ReturnType<typeof branch>, headers: Record<string, string> = auth) => fetch(origin + '/api/branches', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });

  async function counts() {
    const result = await db.query(`SELECT
      (SELECT count(*)::int FROM branches) AS branches,
      (SELECT count(*)::int FROM stock_locations) AS locations,
      (SELECT count(*)::int FROM organization_admin_events WHERE action = 'branch.created') AS audit`);
    return result.rows[0];
  }

  async function persisted(code: string, status: 'active' | 'inactive') {
    const result = await db.query(`SELECT b.status, b.version, b.timezone, s.status AS stock_status, s.is_default,
        (SELECT count(*)::int FROM organization_admin_events a WHERE a.action = 'branch.created'
          AND a.organization_id = b.organization_id AND a.target_id = b.id
          AND a.actor_user_id = $3) AS audit
      FROM branches b JOIN stock_locations s ON s.branch_id = b.id AND s.organization_id = b.organization_id
      WHERE b.organization_id = $1 AND b.code = $2`, [orgId, code, userId]);
    assert.deepEqual(result.rows, [{
      status, version: 1, timezone: 'Asia/Kolkata', stock_status: status, is_default: true, audit: 1,
    }]);
  }

  await check('valid active and inactive POSTs persist one branch, default stock location and audit event', async () => {
    assert.equal((await create(branch('qa-active', 'active'))).status, 200);
    await persisted('qa-active', 'active');
    assert.equal((await create(branch('qa-inactive'))).status, 200);
    await persisted('qa-inactive', 'inactive');
  });

  await check('duplicate code, invalid input and missing authority leave all three tables unchanged', async () => {
    const before = await counts();
    const duplicate = await create(branch('qa-active'));
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).message === 'Branch code already exists in this organization', true);
    assert.equal((await create(branch('Invalid code'))).status, 400);
    assert.equal((await create({ ...branch('qa-bad-timezone'), timezone: 'Not/AZone' })).status, 400);
    assert.equal((await create(branch('qa-unauthenticated'), {})).status, 401);
    assert.equal((await create(branch('qa-foreign-org'), { ...auth, 'x-tenant-id': String(foreign.user.tenantId) })).status, 403);
    assert.equal((await create(branch('qa-foreign-branch'), { ...auth, 'x-branch-id': String((foreign.branch as { id: string }).id) })).status, 403);
    await db.query("UPDATE memberships SET role='staff' WHERE user_id=$1 AND organization_id=$2", [userId, orgId]);
    try { assert.equal((await create(branch('qa-missing-rbac'))).status, 403); }
    finally { await db.query("UPDATE memberships SET role='admin' WHERE user_id=$1 AND organization_id=$2", [userId, orgId]); }
    assert.deepEqual(await counts(), before);
  });

  await check('audit constraint failure before commit rolls back branch and default stock', async subtest => {
    const before = await counts();
    const transaction = runtimePostgresDatabase.transaction.bind(runtimePostgresDatabase);
    let receipt: ReturnType<typeof beforeCommitReceipt> | undefined;
    subtest.mock.method(console, 'error', () => {});
    const observe = subtest.mock.method(runtimePostgresDatabase, 'transaction', (operation: Parameters<PostgresDatabase['transaction']>[0]) =>
      transaction(async client => {
        try { return await operation(client); }
        catch (error) { receipt = beforeCommitReceipt(error); throw error; }
      }));
    await db.query(`ALTER TABLE organization_admin_events ADD CONSTRAINT ${auditConstraint}
      CHECK (action <> 'branch.created') NOT VALID`);
    try {
      const response = await create(branch('qa-before-commit'));
      assert.equal(response.status, 500);
      assert.equal((await response.json()).message === 'Internal Server Error', true);
      assert.deepEqual(receipt, { phase: 'before-commit', sqlstate: '23514', constraint: auditConstraint });
      subtest.diagnostic(JSON.stringify(receipt));
      assert.deepEqual(await counts(), before);
    } finally {
      observe.mock.restore();
      await db.query(`ALTER TABLE organization_admin_events DROP CONSTRAINT ${auditConstraint}`);
    }
  });

  await check('error after commit still returns a generic 500 with exactly one complete record', async subtest => {
    const transaction = runtimePostgresDatabase.transaction.bind(runtimePostgresDatabase);
    subtest.mock.method(console, 'error', () => {});
    const failAfterCommit = subtest.mock.method(runtimePostgresDatabase, 'transaction', async (operation: Parameters<PostgresDatabase['transaction']>[0]) => {
      await transaction(operation);
      throw new Error('Synthetic failure after acknowledged commit');
    });
    try {
      const response = await create(branch('qa-after-commit'));
      assert.equal(response.status, 500);
      assert.equal((await response.json()).message === 'Internal Server Error', true);
      await persisted('qa-after-commit', 'inactive');
      subtest.diagnostic(JSON.stringify({ phase: 'after-commit' }));
    } finally { failAfterCommit.mock.restore(); }
  });

  await check('lost success response leaves one record and an authoritative read before any new command', async subtest => {
    const input = branch('qa-response-lost');
    const connectionLost = await create(input, { ...auth, 'x-branch-diagnostic': 'drop-response' })
      .then(() => false, (error: unknown) => error instanceof TypeError);
    assert.equal(connectionLost, true);
    assert.equal(droppedResponses, 1);
    const response = await fetch(origin + '/api/branches?search=qa-response-lost', { headers: auth, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(Array.isArray(data) && data.length === 1 && data[0].code === input.code, true);
    await persisted(input.code, 'inactive');

    // A deliberate duplicate in this fixture checks the server backstop, not client retry behavior.
    assert.equal((await create(input)).status, 409);
    await persisted(input.code, 'inactive');
    subtest.diagnostic(JSON.stringify({ phase: 'response-lost-after-commit' }));
  });
}));
