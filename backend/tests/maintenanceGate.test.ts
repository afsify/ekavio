import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import test from 'node:test';
import { assertLocalDatabase, readOperatingMode } from '../src/config/operatingMode.js';
import { readReleaseManifest } from '../src/postgres/releaseLedger.js';
import { launch, productionEnv, revision } from './helpers/maintenanceHarness.js';

test('hosted or production startup cannot use the development default', () => {
  assert.throws(() => readOperatingMode({ NODE_ENV: 'production' }));
  assert.throws(() => readOperatingMode({ RENDER: 'true', NODE_ENV: 'development' }));
  assert.throws(() => readOperatingMode({ RENDER_SERVICE_ID: 'srv-test', NODE_ENV: 'test' }));
  assert.throws(() => assertLocalDatabase('postgresql://db.example.invalid/db'));
  assert.throws(() => assertLocalDatabase('postgresql://127.0.0.1/db?host=db.example.invalid'));
  assert.doesNotThrow(() => assertLocalDatabase('postgresql://postgres/db'));
  assert.deepEqual(readOperatingMode({ NODE_ENV: 'test' }), { mode: 'normal' });
});

test('Render release approval uses the platform revision', () => {
  const config = { ...productionEnv, RENDER: 'true', RENDER_GIT_COMMIT: 'b'.repeat(40),
    EKAVIO_OPERATING_MODE: 'normal', EKAVIO_NORMAL_RELEASE: revision + ':' + 'c'.repeat(64) };
  assert.throws(() => readOperatingMode(config));
  assert.throws(() => readOperatingMode({ ...config, RENDER_GIT_COMMIT: undefined }));
  assert.equal(readOperatingMode({ ...config, EKAVIO_NORMAL_RELEASE: 'b'.repeat(40) + ':' + 'c'.repeat(64) }).mode, 'normal');
});

test('production rejects missing mode, invalid mode and unapproved normal release without opening ingress', async () => {
  for (const mode of [undefined, 'open', 'normal']) {
    const server = await launch({ ...productionEnv, EKAVIO_OPERATING_MODE: mode });
    try { assert.equal(server.state, 'blocked'); } finally { await server.stop(); }
    await assert.rejects(fetch(server.url + '/health/live'));
  }
});


test('normal production stays closed when its approved database cannot complete a connection', async () => {
  let connections = 0;
  const unavailable = createServer(socket => {
    connections++;
    socket.destroy();
  }).listen(0, '127.0.0.1');
  await once(unavailable, 'listening');
  const address = unavailable.address();
  assert(address && typeof address !== 'string');
  try {
    const { digest } = await readReleaseManifest();
    const server = await launch({ ...productionEnv, EKAVIO_OPERATING_MODE: 'normal',
      EKAVIO_NORMAL_RELEASE: revision + ':' + digest,
      DATABASE_URL: 'postgresql://127.0.0.1:' + address.port + '/unavailable?sslmode=verify-full' });
    try {
      assert.equal(server.state, 'blocked');
      assert.equal(connections, 1);
    } finally { await server.stop(); }
    await assert.rejects(fetch(server.url + '/health/live'));
  } finally {
    await new Promise<void>((resolve, reject) => unavailable.close(error => error ? reject(error) : resolve()));
  }
});

const wireRequest = async (url: string, message: string): Promise<string> => {
  const socket = connect(Number(new URL(url).port), '127.0.0.1');
  socket.setTimeout(2000, () => socket.destroy(new Error('test socket timeout')));
  const chunks: Buffer[] = [];
  socket.on('data', chunk => chunks.push(chunk));
  await once(socket, 'connect');
  socket.write(message);
  await once(socket, 'close');
  return Buffer.concat(chunks).toString('utf8');
};

test('maintenance is isolated even on restart, with unavailable database and mail configuration', async () => {
  for (let restart = 0; restart < 2; restart++) {
    const server = await launch({ ...productionEnv, EKAVIO_OPERATING_MODE: 'maintenance',
      TEST_MAINTENANCE_ONLY: '1', DATABASE_URL: 'invalid-database-config', EMAIL_TRANSPORT: 'invalid-mail-config',
      EKAVIO_NORMAL_RELEASE: revision + ':' + 'c'.repeat(64) });
    try {
      assert.equal(server.state, 'listening');
      const live = await fetch(server.url + '/health/live');
      assert.equal(live.status, 200);
      assert.deepEqual(await live.json(), { status: 'ok', mode: 'maintenance', revision });
      assert.equal((await fetch(server.url + '/health/live', { method: 'HEAD' })).status, 200);
      for (const route of ['/health/ready', '/api/auth/login', '/api/auth/refresh', '/api/public/onboarding/complete',
        '/api/staff/invitations', '/api/auth/accept-invitation', '/api/auth/accept-existing-invitation',
        '/socket.io/?EIO=4&transport=polling', '/api-docs']) {
        const response = await fetch(server.url + route);
        assert.equal(response.status, 503, route);
        assert.deepEqual(await response.json(), { status: 'unavailable' });
      }
      const existing = await fetch(server.url + '/api/auth/accept-existing-invitation', { method: 'POST' });
      assert.equal(existing.status, 503);
      assert.deepEqual(await existing.json(), { status: 'unavailable' });
      for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'OPTIONS', 'DELETE']) {
        assert.equal((await fetch(server.url + '/api/staff/invitations', { method })).status, 503, method);
      }
      for (const message of [
        'GET /socket.io/?EIO=4&transport=websocket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
        'CONNECT example.invalid:443 HTTP/1.1\r\nHost: localhost\r\n\r\n',
        'TRACE / HTTP/1.1\r\nHost: localhost\r\n\r\n',
        'POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\nExpect: 100-continue\r\nContent-Length: 5\r\n\r\n',
      ]) assert.match(await wireRequest(server.url, message), /^HTTP\/1\.1 503 /);
    } finally { await server.stop(); }
    await assert.rejects(fetch(server.url + '/health/live'));
  }
});
