import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, appendFile, copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PostgresDatabase } from '../src/postgres/database.js';
import { defaultMigrationsDirectory, migrate } from '../src/postgres/migrations.js';
import { readReleaseManifest } from '../src/postgres/releaseLedger.js';
import { launch, productionEnv, revision } from './helpers/maintenanceHarness.js';

test('production gate enforces the exact ledger and preserves synthetic PostgreSQL state', { timeout: 90000 }, async t => {
  let url: URL;
  try {
    url = new URL(process.env.POSTGRES_MAINTENANCE_TLS_URL ?? '');
  } catch {
    throw new Error('POSTGRES_MAINTENANCE_TLS_URL must identify the owned disposable TLS fixture');
  }
  await access(new URL('../dist/server.js', import.meta.url));
  assert(['postgresql:', 'postgres:'].includes(url.protocol) && url.hostname === '127.0.0.1' &&
    url.pathname === '/postgres' && url.port && url.searchParams.get('sslmode') === 'verify-full' &&
    url.searchParams.has('sslrootcert'), 'Disposably owned TLS loopback PostgreSQL is required');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['sslmode', 'sslrootcert']);
  const adminUrl = url.href;
  const admin = new PostgresDatabase(adminUrl);
  t.after(() => admin.close());
  const name = 'ekavio_maintenance_' + randomUUID().replaceAll('-', '');
  const { rows } = await admin.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
  assert.deepEqual(rows, [{ ssl: true }]);
  await admin.query('CREATE DATABASE ' + name);
  t.after(async () => {
    const cleanup = new PostgresDatabase(adminUrl);
    try { await cleanup.query('DROP DATABASE ' + name); } finally { await cleanup.close(); }
  });
  const scratch = await mkdtemp(path.join(tmpdir(), 'ekavio-maintenance-migrations-'));
  t.after(() => rm(scratch, { recursive: true }));
  url.pathname = '/' + name;
  const db = new PostgresDatabase(url.href);
  const manifest = await readReleaseManifest();
  const config = { ...productionEnv, DATABASE_URL: url.href, EKAVIO_OPERATING_MODE: 'normal',
    EKAVIO_NORMAL_RELEASE: revision + ':' + manifest.digest };
  const status = async () => (await db.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name')).rows;
  const figures = async () => (await db.query(
    'SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM staff_invitations) AS invitations, ' +
    '(SELECT count(*) FROM account_security_events) AS events, ' +
    '(SELECT count(*) FROM commercial_onboarding_invitations) AS owner_invitations',
  )).rows;
  const check = async (environment: NodeJS.ProcessEnv, expected: 'blocked' | 'maintenance' | 'normal', cwd?: string) => {
    const child = await launch({ ...environment, TEST_COMPILED_SERVER: '1' }, cwd);
    try {
      assert.equal(child.state, expected === 'blocked' ? 'blocked' : 'listening');
      if (expected === 'blocked') {
        await assert.rejects(fetch(child.url + '/health/live'));
      } else {
        assert.equal((await fetch(child.url + '/health/live')).status, 200);
        assert.equal((await fetch(child.url + '/health/ready')).status, expected === 'normal' ? 200 : 503);
        if (expected === 'normal') {
          const login = await fetch(child.url + '/api/auth/login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ identifier: 'missing-owner@example.invalid', password: 'synthetic test password' }),
          });
          assert.equal(login.status, 401);
          assert.deepEqual(await login.json(), { status: 'fail', message: 'Invalid credentials' });
          assert.equal(login.headers.get('set-cookie'), null);
          const existing = await fetch(child.url + '/api/auth/accept-existing-invitation', { method: 'POST' });
          assert.equal(existing.status, 401);
          assert.deepEqual(await existing.json(), { message: 'Authentication required' });
          assert.equal(existing.headers.get('set-cookie'), null);
        }
      }
    } finally { await child.stop(); }
  };

  try {
    await t.test('absent ledger is rejected without creating it', async () => {
      await check(config, 'blocked');
      const result = await db.query("SELECT to_regclass('public.schema_migrations') AS ledger");
      assert.equal(result.rows[0]?.ledger, null);
    });
    const files = (await readdir(defaultMigrationsDirectory())).filter(f => manifest.checksums.has(f)).sort();
    for (const [index, file] of files.entries()) {
      await copyFile(path.join(defaultMigrationsDirectory(), file), path.join(scratch, file));
      if (index < 20) continue;
      const through = index + 1;
      await migrate(db, scratch);
      await t.test('schema ' + through + ' startup and read-only ledger', async () => {
        const before = await status(), beforeFigures = await figures();
        assert.equal(before.length, through);
        if (through === 21 || through === 24) {
          await check({ ...config, EKAVIO_OPERATING_MODE: 'maintenance', TEST_MAINTENANCE_ONLY: '1' }, 'maintenance');
        }
        await check(config, through === 24 ? 'normal' : 'blocked');
        assert.deepEqual(await status(), before);
        assert.deepEqual(await figures(), beforeFigures);
      });
    }
    const last = [...manifest.checksums.keys()].at(-1)!;
    const checksum = manifest.checksums.get(last)!;
    await t.test('schema 024 rejects a checksum mismatch without repair', async () => {
      const bad = '0'.repeat(64);
      await db.query('UPDATE public.schema_migrations SET checksum = $1 WHERE name = $2', [bad, last]);
      await check(config, 'blocked');
      assert.equal((await status()).at(-1)?.checksum, bad);
      await db.query('UPDATE public.schema_migrations SET checksum = $1 WHERE name = $2', [checksum, last]);
    });
    await t.test('schema 024 rejects a missing canonical ledger row without repair', async () => {
      await db.query('DELETE FROM public.schema_migrations WHERE name = $1', [last]);
      await check(config, 'blocked');
      assert.equal((await status()).length, 23);
      await db.query('INSERT INTO public.schema_migrations(name, checksum) VALUES ($1, $2)', [last, checksum]);
    });
    await t.test('unexpected ledger migration and stale release approval are rejected', async () => {
      await db.query("INSERT INTO public.schema_migrations(name, checksum) VALUES ('999_test_unexpected.sql', repeat('0', 64))");
      await check(config, 'blocked');
      assert.equal((await status()).length, 25);
      await db.query("DELETE FROM public.schema_migrations WHERE name = '999_test_unexpected.sql'");
      await check({ ...config, EKAVIO_NORMAL_RELEASE: revision + ':' + '0'.repeat(64) }, 'blocked');
      await check(config, 'normal');
    });
    await t.test('same approval survives restart and withdrawing it holds normal ingress closed', async () => {
      await check(config, 'normal');
      await check(config, 'normal');
      await check({ ...config, EKAVIO_OPERATING_MODE: 'maintenance', EKAVIO_NORMAL_RELEASE: undefined,
        TEST_MAINTENANCE_ONLY: '1' }, 'maintenance');
      await check({ ...config, EKAVIO_NORMAL_RELEASE: undefined }, 'blocked');
    });
    await t.test('a changed revision or packaged inventory invalidates approval on startup', async () => {
      await check({ ...config, RENDER: 'true', RENDER_GIT_COMMIT: revision }, 'normal');
      await check({ ...config, RENDER: 'true', RENDER_GIT_COMMIT: 'b'.repeat(40) }, 'blocked');

      const changedPackage = path.join(scratch, 'changed-package');
      const migrations = path.join(changedPackage, 'postgres', 'migrations');
      await mkdir(migrations, { recursive: true });
      for (const file of files) await copyFile(path.join(defaultMigrationsDirectory(), file), path.join(migrations, file));
      await appendFile(path.join(migrations, last), '\n-- altered synthetic package inventory\n');
      const before = await status();
      await check(config, 'blocked', changedPackage);
      assert.deepEqual(await status(), before);
    });
  } finally { await db.close(); }
});
