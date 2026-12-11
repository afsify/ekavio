import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [action, argument] = process.argv.slice(2);
const origin = 'http://app:5000';
const request = (route, options) => fetch(origin + route, { ...options, signal: AbortSignal.timeout(4000) });

async function assertResponse(route, expectedStatus, body, options) {
  const response = await request(route, options);
  assert.equal(response.status, expectedStatus, route);
  assert.deepEqual(await response.json(), body, route);
  assert.equal(response.headers.get('set-cookie'), null, route);
}

async function assertUpgradeBlocked() {
  const response = await new Promise((resolve, reject) => {
    const socket = connect({ host: 'app', port: 5000 });
    let data = '';
    socket.setEncoding('utf8');
    socket.setTimeout(4000, () => socket.destroy(new Error('WebSocket probe timed out')));
    socket.on('error', reject);
    socket.on('data', chunk => { data += chunk; });
    socket.on('connect', () => socket.write(
      'GET /socket.io/?EIO=4&transport=websocket HTTP/1.1\r\n' +
      'Host: app:5000\r\nOrigin: https://app.example.invalid\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
    ));
    socket.on('close', () => resolve(data));
  });
  assert.match(response, /^HTTP\/1\.1 503 /);
}

async function assertMaintenance() {
  await assertResponse('/health/live', 200, { status: 'ok', mode: 'maintenance', revision: argument });
  assert.equal((await request('/health/live', { method: 'HEAD' })).status, 200);
  const unavailable = { status: 'unavailable' };
  await assertResponse('/health/ready', 503, unavailable);
  for (const route of [
    '/api/auth/login',
    '/api/public/onboarding/complete',
    '/api/auth/accept-invitation',
    '/api/auth/accept-existing-invitation',
    '/api/staff/invitations',
  ]) await assertResponse(route, 503, unavailable, { method: 'POST' });
  await assertResponse('/socket.io/?EIO=4&transport=polling', 503, unavailable);
  await assertUpgradeBlocked();
}

async function assertNormal() {
  for (const route of ['/health/live', '/health/ready']) {
    assert.equal((await request(route)).status, 200, route);
  }
  await assertResponse('/api/auth/login', 401, { status: 'fail', message: 'Invalid credentials' }, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'missing-owner@example.invalid', password: 'synthetic test password' }),
  });
  await assertResponse('/api/auth/accept-existing-invitation', 401, { message: 'Authentication required' }, { method: 'POST' });
}

async function verifyFixture() {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.protocol, 'postgresql:');
  assert.equal(url.host, 'postgres:5432');
  assert.equal(url.pathname, '/ekavio_docker_fixture');
  assert.equal(url.username, 'ekavio_docker_fixture');
  assert.ok(url.password);
  assert.deepEqual([...url.searchParams], [['sslmode', 'verify-full'], ['sslrootcert', '/tmp/maintenance-ca.crt']]);

  const { PostgresDatabase } = await import('./dist/postgres/database.js');
  const { defaultMigrationsDirectory, migrate } = await import('./dist/postgres/migrations.js');
  const { readReleaseManifest } = await import('./dist/postgres/releaseLedger.js');
  const { checksums } = await readReleaseManifest();
  const canonical = Array.from(checksums, ([name, checksum]) => ({ name, checksum }));
  const last = canonical.at(-1);
  const db = new PostgresDatabase(url.href);
  try {
    const { rows } = await db.query(
      "SELECT ssl, current_database() AS db, current_user AS role, current_setting('server_version_num') AS version " +
      'FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
    );
    assert.deepEqual(rows, [{ ssl: true, db: 'ekavio_docker_fixture', role: 'ekavio_docker_fixture', version: '170011' }]);
    switch (action) {
      case 'tls': {
        url.hostname = 'postgres-wrong-name';
        const mismatch = new PostgresDatabase(url.href);
        try {
          await assert.rejects(mismatch.query('SELECT 1'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
        } finally { await mismatch.close(); }
        return;
      }
      case 'migrate': {
        const through = Number(argument);
        assert.ok([21, 22, 23, 24].includes(through));
        const prefix = await mkdtemp(path.join(tmpdir(), 'fixture-migrations-'));
        try {
          for (const { name } of canonical.slice(0, through)) {
            await copyFile(path.join(defaultMigrationsDirectory(), name), path.join(prefix, name));
          }
          await migrate(db, prefix);
        } finally { await rm(prefix, { recursive: true }); }
        return;
      }
      case 'ledger': {
        if (argument === '0') {
          assert.deepEqual((await db.query("SELECT to_regclass('public.schema_migrations') AS ledger")).rows, [{ ledger: null }]);
          return;
        }
        const through = argument === 'corrupt' ? 24 : Number(argument);
        assert.ok([21, 22, 23, 24].includes(through));
        const expected = canonical.slice(0, through);
        if (argument === 'corrupt') expected[23] = { ...last, checksum: '0'.repeat(64) };
        assert.deepEqual((await db.query('SELECT name, checksum FROM public.schema_migrations ORDER BY name')).rows, expected);
        return;
      }
      case 'corrupt':
      case 'recover':
        assert.equal((await db.query('UPDATE public.schema_migrations SET checksum = $1 WHERE name = $2', [
          action === 'corrupt' ? '0'.repeat(64) : last.checksum, last.name,
        ])).rowCount, 1);
        return;
      default:
        throw new Error('Unknown fixture action');
    }
  } finally { await db.close(); }
}

try {
  if (action === 'maintenance') await assertMaintenance();
  else if (action === 'normal') await assertNormal();
  else if (action === 'manifest') {
    const { readReleaseManifest } = await import('./dist/postgres/releaseLedger.js');
    const { digest, checksums } = await readReleaseManifest();
    assert.equal(checksums.size, 24);
    assert.equal(digest, argument);
  } else await verifyFixture();
  console.log('PASS ' + action + (argument ? ' ' + argument : ''));
} catch (error) {
  // Keep synthetic connection details and response bodies out of runner logs.
  console.error('Docker acceptance assertion failed:', action, error.code ?? error.name,
    error.operator === 'strictEqual' && typeof error.actual === 'number' ? 'observed ' + error.actual : '');
  process.exitCode = 1;
}
