// A static file server for a built website: hands out files from the one folder it was given, on
// 127.0.0.1 at a free port, and runs none of the site's code. No imports but Node's own, so it can run
// by itself as a small program inside the macOS sandbox (startPreview in preview.js):
//   node static-server.mjs <folder>   prints {"port":N} once listening; stops when its input closes.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml', '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

/** Serve `dir` on 127.0.0.1 at a free port. Resolves { url, port, close() }. Unknown paths get index.html (single-page sites). */
export function serveFolder(dir) {
  const root = fs.realpathSync(dir);
  const server = http.createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    let file = path.join(root, path.normalize(rel));
    try {
      if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    } catch { file = path.extname(rel) ? null : path.join(root, 'index.html'); }
    let real = null;
    try { real = file && fs.realpathSync(file); } catch { /* missing */ }
    const r = real && path.relative(root, real);
    if (!real || r.startsWith('..') || path.isAbsolute(r) || req.method !== 'GET') { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(real).on('error', () => res.destroy()).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/`, port, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) });
    });
  });
}


// Run as a program: serve the folder named on the command line until Jarvis closes our input.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serveFolder(process.argv[2]).then((s) => {
    process.stdout.write(`${JSON.stringify({ port: s.port })}\n`);
    process.stdin.on('end', () => process.exit(0));
    process.stdin.on('error', () => process.exit(0));
    process.stdin.resume();
  }, () => process.exit(1));
}
