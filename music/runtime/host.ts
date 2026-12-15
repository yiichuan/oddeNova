import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { vcslProxyHandler } from '../../server/vcsl-proxy';

const root = resolve(import.meta.dirname, '../..');
export async function serve(playerFile?: string) {
  const key = randomUUID();
  const page = playerFile
    ? await readFile(resolve(root, 'music/player/index.html'), 'utf8')
    : '<!doctype html><div hidden id="engine"></div><script type="module" src="/nova.js"></script>';
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== address || req.method !== 'GET') {
        res.writeHead(403).end();
        return;
      }
      const url = new URL(req.url!, origin);
      const path = url.pathname;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; script-src 'self' 'unsafe-eval' blob:; style-src 'unsafe-inline'; worker-src blob:; connect-src 'self' https://raw.githubusercontent.com https://felixroos.github.io; media-src blob:; img-src data:",
      );
      if (path === '/' + key) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(page);
      } else if (playerFile && path === '/' + key + '/code') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(await readFile(playerFile));
      } else if (/^\/[\w.-]+\.js$/.test(path)) {
        res.setHeader('Content-Type', 'application/javascript');
        res.end(await readFile(resolve(root, 'node_modules/.nova', path.slice(1))));
      } else if (/^\/sample-index\/[\w-]+\.json$/.test(path)) {
        res.setHeader('Content-Type', 'application/json');
        res.end(await readFile(resolve(root, 'public', path.slice(1))));
      } else if (path === '/api/vcsl') await vcslProxyHandler(req, res);
      else res.writeHead(404).end();
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('本地端口不可用');
  const address = '127.0.0.1:' + addr.port;
  const origin = 'http://' + address;
  return {
    url: origin + '/' + key,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
