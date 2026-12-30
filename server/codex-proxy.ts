import { Rpc } from './codex/rpc';
import { localCodexCatalog } from './codex/cloud-models';
import type { VercelRequest } from '@vercel/node';
import { codexSettings } from './codex/settings';
import { homedir } from 'node:os';
import { lstat } from 'node:fs/promises';
import { codexSessionId } from '../shared/codex-files';
import { CODEX_KEEPALIVE_MS_HEADER, CODEX_RESUME_HEADER, CODEX_TRACE_ID_HEADER, parseResumeCapabilityHeader, sanitizeTraceId } from '../shared/codex-stream';
import { workspaceDir } from './codex/workspace';
import { serveCodexFiles } from './codex-files';
import { fork, type ChildProcess } from 'node:child_process';
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Plugin } from 'vite';

type Target = { url: string; token: string };
const runs = ['/run', '/run-stream', '/run-control', '/run-status'];
const routes = new Set([...runs, '/router', '/turn', '/humming', '/accept', '/cancel', '/rewind', '/status', '/environment']);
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

type Authorize = (req: IncomingMessage) => Promise<string | undefined>;

export function codexProxy(target: () => Promise<Target>, project?: string, authorize?: Authorize) {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith(prefix + '/')) return next();
    const path = req.url.slice(prefix.length);
    if (!permitted(req) || (!routes.has(path) && !(project && path === '/files') && !(authorize && (path === '/agent' || path === '/runs')))) {
      res.writeHead(403).end();
      return;
    }
    if (project && path === '/files') {
      const admin = req.headers.authorization && authorize ? await authorize(req).catch(() => undefined) : undefined;
      await serveCodexFiles(req, res, project, join(homedir(), '.oddenova', 'workspaces'), !!admin);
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
      const adminId = authorize && (path === '/agent' || path === '/runs' || ((runs.includes(path) || path === '/turn' || path === '/router') && req.headers.authorization))
        ? await authorize(req) : undefined;
      if (path === '/runs' && !adminId) return void res.writeHead(404).end();
      if (path === '/agent') {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'application/json');
        if (!adminId) return void res.writeHead(404).end('{}');
        try {
          let body = '';
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 1024) throw Error();
          }
          const { agent, catalog } = JSON.parse(body);
          if (catalog === true) {
            const rpc = new Rpc(process.cwd());
            try {
              await rpc.initialize();
              res.end(JSON.stringify(await localCodexCatalog(rpc)));
            } finally { await rpc.close(); }
            return;
          }
          res.end(JSON.stringify(await codexSettings(agent)));
        } catch {
          res.writeHead(400).end('{"error":"invalid_agent"}');
        }
        return;
      }
      const { url, token } = await target();
      if (res.destroyed) return;
      const traceId = sanitizeTraceId(req.headers['x-codex-trace-id']);
      const upstream = request(
        url + path,
        {
          method: 'POST',
          headers: {
            ...(adminId && { 'x-nova-admin': adminId }),
            ...(traceId && { 'x-codex-trace-id': traceId }),
            authorization: 'Bearer ' + token,
            'content-type': 'application/json',
          },
        },
        (response) => {
          const headers: Record<string, string> = {
            'Content-Type': response.headers['content-type'] ?? 'application/json',
            'Cache-Control': typeof response.headers['cache-control'] === 'string'
              ? response.headers['cache-control']
              : 'no-store',
            'X-Content-Type-Options': 'nosniff',
          };
          if (typeof response.headers['x-accel-buffering'] === 'string') {
            headers['X-Accel-Buffering'] = response.headers['x-accel-buffering'];
          }
          if (typeof response.headers['x-codex-keepalive-ms'] === 'string') {
            headers[CODEX_KEEPALIVE_MS_HEADER] = response.headers['x-codex-keepalive-ms'];
          }
          if (parseResumeCapabilityHeader(
            typeof response.headers['x-codex-resume'] === 'string' ? response.headers['x-codex-resume'] : undefined,
          )) {
            headers[CODEX_RESUME_HEADER] = '1';
          }
          const respTraceId = sanitizeTraceId(response.headers['x-codex-trace-id']) ?? traceId;
          if (respTraceId) headers[CODEX_TRACE_ID_HEADER] = respTraceId;
          res.writeHead(response.statusCode ?? 502, headers);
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
export function localCodex() {
  let ready: Promise<Target> | undefined;
  let target: () => Promise<Target>;
  return {
    name: 'local-codex',
    apply: 'serve',
    api: {
      async deleteWorkspace(userId: string, id: string) {
        // Avoid booting Codex when deleting an ordinary session. If a service
        // is already running it may still be creating the directory.
        if (!ready && !process.env.NOVA_TOKEN) {
          const root = join(homedir(), '.oddenova', 'workspaces');
          const dir = workspaceDir(root, codexSessionId('user:' + userId, id));
          try {
            await lstat(dir);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw error;
          }
        }
        const { url, token } = await target();
        const response = await fetch(url + '/delete-workspace', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-nova-admin': userId },
          body: JSON.stringify({ id }),
        });
        if (!response.ok || (await response.json() as { ok?: boolean }).ok !== true)
          throw Error('Codex workspace deletion failed');
      },
    },
    configureServer(server) {
      let child: ChildProcess | undefined;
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
            'DEEPSEEK_API_KEY',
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
      target = start;
      server.middlewares.use(codexProxy(start, server.config.root, async req => {
        const { admin } = await import('./model-console');
        const user = await admin(req as VercelRequest);
        return user && user !== 'unavailable' ? user.id : undefined;
      }));
      server.httpServer?.once('close', () => child?.kill());
    },
  } satisfies Plugin;
}
