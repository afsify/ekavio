import dotenv from 'dotenv';
import http, { type Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertLocalDatabase, readOperatingMode } from './config/operatingMode.js';
import { createMaintenanceServer } from './maintenanceServer.js';

const listen = async (server: Server, port: number): Promise<void> => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '0.0.0.0', () => {
    server.off('error', reject);
    resolve();
  });
});

const onShutdown = (shutdown: () => Promise<void>): void => {
  let shuttingDown = false;
  const stop = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void shutdown().catch(() => {
      console.error('Server shutdown failed');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
};

export const startServer = async (): Promise<Server> => {
  if (process.env.NODE_ENV !== 'production' && process.env.RENDER === undefined
    && process.env.RENDER_SERVICE_ID === undefined && process.env.RENDER_GIT_COMMIT === undefined) {
    dotenv.config({ quiet: true });
  }
  const operatingMode = readOperatingMode(process.env);
  if (operatingMode.mode === 'maintenance') {
    const server = createMaintenanceServer(operatingMode);
    await listen(server, operatingMode.port);
    onShutdown(() => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }));
    console.log('Maintenance listener is active');
    return server;
  }

  const { initializeRuntimeConfig } = await import('./config/env.js');
  const config = initializeRuntimeConfig();
  if (operatingMode.release) {
    const { assertReleaseLedger } = await import('./postgres/releaseLedger.js');
    await assertReleaseLedger(config.databaseUrl, operatingMode.release.approvedDigest);
  } else {
    assertLocalDatabase(config.databaseUrl);
  }

  const { createApp } = await import('./app.js');
  const { closeSocket, setupSocket } = await import('./config/socket.js');
  const { runtimePostgresDatabase: postgres } = await import('./persistence/runtimePersistence.js');

  const app = createApp({
    config,
    isReady: async () => ({ postgresql: await postgres.isReady() }),
  });
  const server = http.createServer(app);
  setupSocket(server, config);
  try {
    await postgres.query('SELECT 1');
    await listen(server, config.port);
  } catch {
    await Promise.allSettled([closeSocket(), postgres.close()]);
    throw new Error('Required PostgreSQL connectivity or listener startup failed');
  }

  onShutdown(async () => {
    // Socket.IO owns the attached HTTP server and awaits its close.
    try {
      await closeSocket();
    } finally {
      await postgres.close();
    }
    console.log('Server shutdown complete');
  });
  console.log('Server is running on port ' + config.port);
  return server;
};

const entryPath = process.argv[1];
const isEntryPoint = Boolean(
  entryPath && import.meta.url === pathToFileURL(path.resolve(entryPath)).href,
);

if (isEntryPoint) {
  startServer().catch(() => {
    console.error('Server startup failed');
    process.exitCode = 1;
  });
}
