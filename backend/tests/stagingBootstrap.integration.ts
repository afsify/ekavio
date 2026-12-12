import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { PostgresAccountRepository } from '../src/postgres/accountRepository.js';
import { PostgresDatabase } from '../src/postgres/database.js';
import { PostgresIdentityRepository } from '../src/postgres/identityRepository.js';
import { getMigrationStatus, migrate } from '../src/postgres/migrations.js';
import { lockOrganizationSeats, readSeatCapacity } from '../src/postgres/seatCapacity.js';

const run = promisify(execFile);
const phone = '+12025550123';
const password = 'disposable-synthetic-password';
const bootstrapScript = resolve('dist/scripts/bootstrapStaging.js');
const freshRefusal = /requires a fresh target/;

function bootstrap(url: string, overrides: NodeJS.ProcessEnv = {}) {
  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: url,
    STAGING_BOOTSTRAP_CONFIRM: 'staging',
    STAGING_BOOTSTRAP_PHONE: phone,
    STAGING_BOOTSTRAP_PASSWORD: password,
    STAGING_BOOTSTRAP_USER_NAME: 'Synthetic Operator',
    STAGING_BOOTSTRAP_ORGANIZATION_NAME: 'Synthetic Workspace',
    STAGING_BOOTSTRAP_ORGANIZATION_TYPE: 'clinic',
    STAGING_BOOTSTRAP_BRANCH_TIMEZONE: 'Asia/Kolkata',
    ...overrides,
  };
  return run(process.execPath, [bootstrapScript], { env, timeout: 25_000 });
}

async function counts(db: PostgresDatabase) {
  const { rows } = await db.query(`
    SELECT (SELECT count(*)::int FROM users) AS users,
           (SELECT count(*)::int FROM organizations) AS organizations,
           (SELECT count(*)::int FROM branches) AS branches,
           (SELECT count(*)::int FROM memberships) AS memberships,
           (SELECT count(*)::int FROM membership_branch_assignments) AS assignments,
           (SELECT count(*)::int FROM subscriptions) AS subscriptions,
           (SELECT count(*)::int FROM plans) AS plans,
           (SELECT count(*)::int FROM module_definitions) AS modules,
           (SELECT count(*)::int FROM add_ons) AS add_ons,
           (SELECT count(*)::int FROM audit_events) AS audit,
           (SELECT count(*)::int FROM operational_runtime_authority) AS operational,
           (SELECT count(*)::int FROM commercial_runtime_authority) AS commercial_cutover,
           (SELECT count(*)::int FROM final_runtime_authority) AS final_cutover,
           (SELECT count(*)::int FROM commercial_agreements) AS agreements,
           (SELECT count(*)::int FROM commercial_renewals) AS renewals,
           (SELECT count(*)::int FROM manual_commercial_payments) AS payments,
           (SELECT count(*)::int FROM manual_renewal_payments) AS renewal_payments,
           (SELECT count(*)::int FROM staff_invitations) AS invitations,
           (SELECT count(*)::int FROM user_email_identities) AS emails,
           (SELECT count(*)::int FROM auth_sessions) AS sessions
  `);
  return rows[0];
}

async function catalogueState(db: PostgresDatabase) {
  return (await db.query(`
    SELECT
      (SELECT jsonb_agg(m ORDER BY key) FROM module_definitions m) AS modules,
      (SELECT jsonb_agg(a ORDER BY key) FROM add_ons a) AS add_ons,
      (SELECT jsonb_agg(am ORDER BY add_on_id, module_definition_id) FROM add_on_modules am) AS links
  `)).rows[0];
}

test('staging bootstrap on disposable PostgreSQL', { timeout: 120_000 }, async (t) => {
  const adminUrl = new URL(process.env.POSTGRES_TEST_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(adminUrl.protocol) &&
    ['127.0.0.1', 'localhost'].includes(adminUrl.hostname) &&
    adminUrl.pathname === '/postgres' && !adminUrl.search && !adminUrl.hash,
  'A disposable loopback PostgreSQL maintenance URL is required');
  const admin = new PostgresDatabase(adminUrl.toString());
  t.after(() => admin.close());

  async function fixture(context: TestContext) {
    const name = 'staging_bootstrap_' + randomUUID().replaceAll('-', '');
    await admin.query('CREATE DATABASE "' + name + '"');
    const url = new URL(adminUrl);
    url.pathname = '/' + name;
    const db = new PostgresDatabase(url.toString());
    context.after(async () => {
      await db.close();
      await admin.query('DROP DATABASE "' + name + '"');
    });
    const migrated = await migrate(db);
    assert.ok(migrated.some(({ name }) => name === '024_staff_mailbox_enrollment.sql'));
    assert.ok((await getMigrationStatus(db)).every(({ state }) => state === 'applied'));
    return { db, url: url.toString() };
  }

  await t.test('a fresh target grants the canonical trial before admitting exactly one operator seat', async (context) => {
    const { db, url } = await fixture(context);
    await db.query(`
      CREATE FUNCTION qa_require_initial_license() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM subscriptions s JOIN plans p ON p.id = s.plan_id
          JOIN plan_limits l ON l.plan_id = p.id
          WHERE s.organization_id = NEW.organization_id
            AND p.key = 'pilot-core' AND s.status = 'trialing' AND s.source = 'pilot'
            AND l.limit_key = 'staff' AND l.value = 5
        ) THEN RAISE EXCEPTION 'Initial licensed membership order violated'; END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER qa_require_initial_license BEFORE INSERT ON memberships
      FOR EACH ROW EXECUTE FUNCTION qa_require_initial_license();
    `);

    const result = await bootstrap(url);
    const { status, userId, organizationId, branchId, membershipId } = JSON.parse(result.stdout);
    assert.equal(status, 'ready');
    assert.deepEqual((await db.query(`
      SELECT u.platform_role, m.role, m.status, b.code, b.timezone, o.name,
             u.legacy_mongo_id IS NULL AND o.legacy_mongo_id IS NULL AS native
      FROM users u JOIN memberships m ON m.user_id = u.id
      JOIN organizations o ON o.id = m.organization_id
      JOIN membership_branch_assignments a ON a.membership_id = m.id AND a.organization_id = o.id
      JOIN branches b ON b.id = a.branch_id AND b.organization_id = o.id
      WHERE u.id = $1 AND o.id = $2 AND b.id = $3 AND m.id = $4
    `, [userId, organizationId, branchId, membershipId])).rows, [{
      platform_role: 'operator', role: 'admin', status: 'active', code: 'main',
      timezone: 'Asia/Kolkata', name: 'Synthetic Workspace', native: true,
    }]);
    assert.deepEqual(await db.transaction(async (client) => {
      await lockOrganizationSeats(client, organizationId);
      return readSeatCapacity(db, client, organizationId);
    }), { allowed: 5, occupied: 1, reserved: 0, available: 4, overCapacity: false });

    const identities = new PostgresIdentityRepository(db);
    const [operator] = await identities.findByPhone(phone);
    assert.ok(operator);
    assert.equal(operator.id, userId);
    assert.equal(await bcrypt.compare(password, operator.passwordHash), true);
    assert.deepEqual(await identities.findByEmail('operator@example.invalid'), []);
    assert.deepEqual((await db.query('SELECT authority FROM operational_runtime_authority')).rows,
      [{ authority: 'postgresql' }]);
    assert.deepEqual((await db.query(`
      SELECT action, details->>'source' AS source FROM audit_events ORDER BY action
    `)).rows, [
      { action: 'commercial.subscription.updated', source: 'synthetic_staging_bootstrap' },
      { action: 'membership.created', source: 'synthetic_staging_bootstrap' },
    ]);
    assert.deepEqual(await counts(db), {
      users: 1, organizations: 1, branches: 1, memberships: 1, assignments: 1, subscriptions: 1,
      plans: 2, modules: 8, add_ons: 8, audit: 2, operational: 1, commercial_cutover: 0, final_cutover: 0,
      agreements: 0, renewals: 0, payments: 0, renewal_payments: 0, invitations: 0, emails: 0, sessions: 0,
    });

    // A later administrative change must never be silently reverted by the installer.
    await db.query("UPDATE subscriptions SET status = 'suspended', suspended_at = NOW()");
    await db.query('UPDATE users SET platform_role = NULL');
    const before = await counts(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await counts(db), before);
    assert.deepEqual((await db.query(`
      SELECT u.platform_role, s.status FROM subscriptions s
      JOIN users u ON u.id = s.created_by_user_id
    `)).rows, [{ platform_role: null, status: 'suspended' }]);
  });

  await t.test('concurrent invocations cannot duplicate a staging installation', async (context) => {
    const { db, url } = await fixture(context);
    const results = await Promise.allSettled([bootstrap(url), bootstrap(url)]);
    const failures = results.filter((r) => r.status === 'rejected');
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(failures.length, 1);
    assert.match(String(failures[0]?.reason), freshRefusal);
    const state = await counts(db);
    assert.equal(state?.users, 1);
    assert.equal(state?.memberships, 1);
    assert.equal(state?.subscriptions, 1);
    assert.equal(state?.audit, 2);
  });

  await t.test('unexpected identity or partial organization is refused without repair', async (context) => {
    const { db, url } = await fixture(context);
    await db.query("INSERT INTO users (name, phone, created_at, updated_at) VALUES ('Unrelated', $1, NOW(), NOW())", [phone]);
    const identityState = await counts(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await counts(db), identityState);
    await db.query('DELETE FROM users');
    await db.query(`
      INSERT INTO organizations (name, type, theme_mode, theme_primary_color, created_at, updated_at)
      VALUES ('Partial', 'clinic', 'light', '#4F46E5', NOW(), NOW())
    `);
    const partialState = await counts(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await counts(db), partialState);
  });

  await t.test('unexpected catalogue seed is refused without reconciliation', async (context) => {
    const { db, url } = await fixture(context);
    await db.query(`
      INSERT INTO add_ons (key, name, description, status, available, version, created_at, updated_at)
      VALUES ('module-queue', 'Unexpected add-on', 'Synthetic extra seed', 'active', TRUE, 1, NOW(), NOW())
    `);
    const before = await catalogueState(db);
    const empty = await counts(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await catalogueState(db), before);
    assert.deepEqual(await counts(db), empty);
  });

  await t.test('altered seed contents and relinked add-ons are refused at the original row counts', async (context) => {
    const { db, url } = await fixture(context);
    const empty = await counts(db);
    const originalCatalogue = await catalogueState(db);
    const originalModule = await db.query<{ description: string }>(
      "SELECT description FROM module_definitions WHERE key = 'crm'",
    );
    await db.query("UPDATE module_definitions SET description = 'Altered module' WHERE key = 'crm'");
    const altered = await catalogueState(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await catalogueState(db), altered);
    assert.deepEqual(await counts(db), empty);
    await db.query("UPDATE module_definitions SET description = $1 WHERE key = 'crm'", [originalModule.rows[0]!.description]);
    assert.deepEqual(await catalogueState(db), originalCatalogue);

    await db.query(`
      UPDATE add_on_modules SET module_definition_id = (SELECT id FROM module_definitions WHERE key = 'tasks')
      WHERE add_on_id = (SELECT id FROM add_ons WHERE key = 'module-crm')
    `);
    const relinked = await catalogueState(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await catalogueState(db), relinked);
    assert.deepEqual(await counts(db), empty);
  });

  await t.test('populated independent application state is refused even without tenant roots', async (context) => {
    const { db, url } = await fixture(context);
    await db.query(`
      INSERT INTO legacy_audit_migration_dispositions (source_ref_hash, source_fingerprint, reason_code)
      VALUES (repeat('a', 64), repeat('b', 64), 'unsafe_details')
    `);
    const before = await catalogueState(db);
    const empty = await counts(db);
    await assert.rejects(bootstrap(url), freshRefusal);
    assert.deepEqual(await catalogueState(db), before);
    assert.deepEqual(await counts(db), empty);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM legacy_audit_migration_dispositions')).rows[0]?.count, 1);
  });

  await t.test('missing, changed and unexpected migration ledger entries are refused', async (context) => {
    const { db, url } = await fixture(context);
    const name = '024_staff_mailbox_enrollment.sql';
    const empty = await counts(db);
    const canonical = await db.query<{ checksum: string; applied_at: Date }>(
      'DELETE FROM schema_migrations WHERE name = $1 RETURNING checksum, applied_at', [name],
    );
    await assert.rejects(bootstrap(url), /requires the canonical .* migration ledger/);
    await db.query('INSERT INTO schema_migrations (name, checksum, applied_at) VALUES ($1, repeat($2, 64), $3)',
      [name, '0', canonical.rows[0]!.applied_at]);
    await assert.rejects(bootstrap(url), /requires the canonical .* migration ledger/);
    await db.query('UPDATE schema_migrations SET checksum = $2 WHERE name = $1', [name, canonical.rows[0]!.checksum]);
    await db.query("INSERT INTO schema_migrations (name, checksum) VALUES ('025_unexpected.sql', repeat('0', 64))");
    await assert.rejects(bootstrap(url), /requires the canonical .* migration ledger/);
    assert.deepEqual(await counts(db), empty);
  });

  await t.test('a late failure rolls back everything and ordinary unlicensed registration stays blocked', async (context) => {
    const { db, url } = await fixture(context);
    const empty = await counts(db);
    await assert.rejects(new PostgresAccountRepository(db).registerAdmin({
      orgName: 'Unlicensed', orgType: 'clinic', userName: 'Unlicensed', phone, passwordHash: 'synthetic-only',
    }), /staff capacity is not available/);
    assert.deepEqual(await counts(db), empty);
    await db.query(`
      CREATE FUNCTION qa_refuse_authority() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Artificial late failure'; END;
      $$;
      CREATE TRIGGER qa_refuse_authority BEFORE INSERT ON operational_runtime_authority
      FOR EACH ROW EXECUTE FUNCTION qa_refuse_authority();
    `);
    await assert.rejects(bootstrap(url), /Staging bootstrap failed/);
    assert.deepEqual(await counts(db), empty);
    await db.query('DROP TRIGGER qa_refuse_authority ON operational_runtime_authority');
    await bootstrap(url);
    assert.equal((await counts(db))?.subscriptions, 1);
  });

  await t.test('compiled command refuses missing confirmation and production before provisioning', async (context) => {
    const { db, url } = await fixture(context);
    const empty = await counts(db);
    await assert.rejects(bootstrap(url, { STAGING_BOOTSTRAP_CONFIRM: '' }), /STAGING_BOOTSTRAP_CONFIRM/);
    await assert.rejects(bootstrap(url, { NODE_ENV: 'production' }), /refuses NODE_ENV=production/);
    assert.deepEqual(await counts(db), empty);
  });
});
