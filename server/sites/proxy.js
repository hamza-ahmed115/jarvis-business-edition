// Jarvis's npm gate: the only way out to the internet for a website job's package install. A tiny
// HTTPS proxy on 127.0.0.1 that lets through only encrypted connections to registry.npmjs.org:443
// (HTTP CONNECT); everything else is refused. The sandboxed npm may talk only to this gate
// (sandbox.js, net 'gate'), so a lock file that points somewhere else simply fails to install.

import http from 'node:http';
import net from 'node:net';

export const NPM_HOST = 'registry.npmjs.org';

/** Starts the gate. Resolves { port, url, close() }. */
export function startNpmGate({ allowHost = NPM_HOST } = {}) {
  const sockets = new Set();
  const server = http.createServer((req, res) => { res.writeHead(403).end(); });   // plain HTTP: never
  server.on('connect', (req, client, head) => {
    const m = /^([a-z0-9.-]+):(\d+)$/i.exec(String(req.url || ''));
    if (!m || m[1].toLowerCase() !== allowHost || m[2] !== '443') {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const upstream = net.connect(443, allowHost, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    for (const s of [client, upstream]) { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => { client.destroy(); upstream.destroy(); }); }
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port, url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
      });
    });
  });
}
