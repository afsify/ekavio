import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import type { OperatingMode } from './config/operatingMode.js';

export const createMaintenanceServer = ({ revision }: Extract<OperatingMode, { mode: 'maintenance' }>) => {
  const respond = (request: IncomingMessage, response: ServerResponse): void => {
    const healthRequest = request.method === 'GET' || request.method === 'HEAD';
    const live = healthRequest && request.url === '/health/live';
    response.writeHead(live ? 200 : 503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    response.end(JSON.stringify(live
      ? { status: 'ok', mode: 'maintenance', ...(revision ? { revision } : {}) }
      : { status: 'unavailable' }));
  };

  const server = createServer(respond);
  server.on('checkContinue', respond);
  server.on('checkExpectation', respond);
  const rejectAlternateProtocol = (_request: IncomingMessage, socket: import('node:stream').Duplex): void => {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  };
  server.on('upgrade', rejectAlternateProtocol);
  server.on('connect', rejectAlternateProtocol);
  return server;
};
