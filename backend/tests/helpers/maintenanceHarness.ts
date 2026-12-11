import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

export const revision = 'a'.repeat(40);
export const productionEnv = {
  NODE_ENV: 'production',
  EKAVIO_DEPLOYMENT_REVISION: revision,
  JWT_SECRET: 'synthetic-maintenance-test-jwt-32-characters',
  REFRESH_TOKEN_SECRET: 'synthetic-maintenance-test-refresh-32-characters',
  HTTP_ALLOWED_ORIGINS: 'https://app.example.invalid',
  SOCKET_ALLOWED_ORIGINS: 'https://app.example.invalid',
  TRUST_PROXY_HOPS: '0',
  EMAIL_TRANSPORT: 'disabled',
};

export const launch = async (configuration: NodeJS.ProcessEnv, cwd?: string) => {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const child = fork(fileURLToPath(new URL('./maintenanceChild.ts', import.meta.url)), [], {
    execArgv: ['--import', import.meta.resolve('tsx')],
    cwd,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      ...configuration,
      PORT: String(port),
      DOTENV_CONFIG_QUIET: 'true',
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = once(child, 'exit');
  const timeout = AbortSignal.timeout(12000);
  const waitForMessage = once(child, 'message', { signal: timeout });
  let state;
  try {
    [state] = await Promise.race([waitForMessage, exited.then(() => ['exited'])]);
  } catch (error) {
    child.kill();
    await exited;
    throw error;
  }
  return {
    state,
    url: 'http://127.0.0.1:' + port,
    stop: async () => {
      if (state === 'listening' && child.connected) child.send('stop');
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        const [code, signal] = await exited;
        assert.equal(code, 0);
        assert.equal(signal, null);
      } finally { clearTimeout(timer); }
    },
  };
};
