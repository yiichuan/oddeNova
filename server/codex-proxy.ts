import { homedir } from 'node:os';
import { serveCodexFiles } from './codex-files';
import { fork, type ChildProcess } from 'node:child_process';
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Plugin } from 'vite';

type Target = { url: string; token: string };
const routes = new Set(['/turn', '/accept', '/cancel', '/rewind', '/status', '/environment']);
const prefix = '/api/local/codex';

function permitted(req: IncomingMessage) {
  const { host, origin } = req.headers;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false;
  return (
    req.method === 'POST' &&
    !!host &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) &&
    (origin === 'http://' + host || origin === 'https://' + host) &&
    req.headers['x-nova-client'] === 'studio' &&
    req.headers['content-type'] === 'application/json'
  );
}

export function codexProxy(target: () => Promise<Target>, project?: string) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith(prefix + '/')) return next();
    const path = req.url.slice(prefix.length);
    if (!permitted(req) || (!routes.has(path) && !(project && path === '/files'))) {
      res.writeHead(403).end();
      return;
    }
    if (project && path === '/files') {
      await serveCodexFiles(req, res, project, join(homedir(), '.oddenova', 'workspaces'));
      return;
    }
    const fail = () => {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res
        .writeHead(503, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'codex_unavailable' }));
    };
    try {
      const { url, token } = await target();
      if (res.destroyed) return;
      const upstream = request(
        url + path,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + token,
            'content-type': 'application/json',
          },
        },
        (response) => {
          res.writeHead(response.statusCode ?? 502, {
            'Content-Type': response.headers['content-type'] ?? 'application/json',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.flushHeaders();
          response.on('error', fail).pipe(res);
        },
      );
      res.on('close', () => upstream.destroy());
      req.on('error', () => upstream.destroy());
      upstream.on('error', fail);
      req.pipe(upstream);
    } catch {
      fail();
    }
  };
}

// Keep Codex out of Vite's module graph, especially its import.meta.dirname
// paths and the CLI's browser build. Start only on a local experiment request.
export function localCodex(): Plugin {
  return {
    name: 'local-codex',
    apply: 'serve',
    configureServer(server) {
      let child: ChildProcess | undefined;
      let ready: Promise<Target> | undefined;
      function start() {
        const { NOVA_PORT: port, NOVA_TOKEN: token } = process.env;
        if (token && port && /^\d+$/.test(port))
          return Promise.resolve({ url: 'http://127.0.0.1:' + port, token });
        return (ready ??= new Promise<Target>((resolve, reject) => {
          const env: NodeJS.ProcessEnv = {};
          for (const key of [
            'PATH',
            'HOME',
            'USER',
            'LANG',
            'TMPDIR',
            'CODEX_HOME',
            'NOVA_CHROME',
            'OPENAI_API_KEY',
            'HTTPS_PROXY',
            'HTTP_PROXY',
            'NO_PROXY',
          ]) {
            if (process.env[key]) env[key] = process.env[key];
          }
          const proc = fork(join(server.config.root, 'server/codex/main.ts'), [], {
            execArgv: ['--import', 'tsx/esm'],
            cwd: server.config.root,
            env,
          });
          child = proc;
          const timer = setTimeout(() => {
            reject(Error('Codex startup timeout'));
            proc.kill();
          }, 60000);
          proc.once('message', (msg: Target) => {
            clearTimeout(timer);
            resolve(msg);
          });
          proc.once('error', reject);
          proc.once('exit', () => {
            clearTimeout(timer);
            if (child === proc) {
              child = undefined;
              ready = undefined;
            }
            reject(Error('Codex service exited'));
          });
        }));
      }
      server.middlewares.use(codexProxy(start, server.config.root));
      server.httpServer?.once('close', () => child?.kill());
    },
  };
}
