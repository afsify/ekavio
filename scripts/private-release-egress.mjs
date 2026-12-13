import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { Resolver } from 'node:dns/promises';
import { connect, createServer, isIPv4 } from 'node:net';

const [mode, target] = process.argv.slice(2);
const port = 18941;
const marker = 'ekavio-rehearsal-canary';

if (mode === 'serve') {
  createServer((socket) => socket.end(marker)).listen(port, '0.0.0.0');
  const udp = createSocket('udp4');
  udp.on('message', (message, remote) => {
    if (message.toString() === marker) udp.send(marker, remote.port, remote.address);
  });
  udp.bind(port, '0.0.0.0');
} else {
  assert.ok(['witness', 'deny'].includes(mode) && isIPv4(target) && !target.startsWith('127.'));
  const tcp = new Promise((done) => {
    const socket = connect({ host: target, port });
    let response = '';
    const finish = (result) => { socket.destroy(); done(result); };
    // A successful connection alone disproves TCP isolation.
    socket.on('connect', () => { if (mode === 'deny') finish(true); });
    socket.setTimeout(1600, () => finish(false));
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('end', () => finish(response === marker));
    socket.once('error', () => finish(false));
  });
  const udp = new Promise((done) => {
    const socket = createSocket('udp4');
    const timer = setTimeout(() => finish(false), 1600);
    function finish(result) { clearTimeout(timer); socket.close(); done(result); }
    socket.once('error', () => finish(false));
    socket.once('message', (message, remote) => finish(mode === 'deny' ||
      (remote.address === target && remote.port === port && message.toString() === marker)));
    socket.send(marker, port, target);
  });
  const reachable = await Promise.all([tcp, udp]);
  assert.deepEqual(reachable, [mode === 'witness', mode === 'witness']);

  if (mode === 'deny') {
    const dns = new Resolver({ timeout: 800, tries: 1 });
    dns.setServers(['127.0.0.11']);
    assert.ok((await dns.resolve4('postgres')).every((ip) => isIPv4(ip)));
    await assert.rejects(dns.resolve4('no-rehearsal-egress.invalid'),
      (error) => ['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'ETIMEOUT', 'EREFUSED', 'ECONNREFUSED'].includes(error.code));
  }
}
