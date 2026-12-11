import { register } from 'node:module';

// A maintenance child must remain runnable even when the normal runtime cannot load.
if (process.env.TEST_MAINTENANCE_ONLY === '1') {
  register('data:text/javascript,' + encodeURIComponent(
    "export function resolve(specifier, context, next) { if (/\\/(app|runtimePersistence|socket|env|releaseLedger)\\.js$/.test(specifier) && /\\/(src|dist)\\/server\\.(?:ts|js)$/.test(context.parentURL || '')) throw new Error('Normal runtime import attempted'); return next(specifier, context); }",
  ), import.meta.url);
}

try {
  const entry = process.env.TEST_COMPILED_SERVER === '1' ? '../../dist/server.js' : '../../src/server.js';
  const { startServer } = await import(entry);
  await startServer();
  process.on('message', message => {
    if (message === 'stop') {
      process.emit('SIGTERM', 'SIGTERM');
      process.disconnect?.();
    }
  });
  process.send?.('listening');
} catch {
  process.send?.('blocked');
  process.disconnect?.();
}
