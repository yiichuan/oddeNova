import { checkScope, digest } from './research';
import type { ResearchEvent } from '../../shared/studio-research';
import type { DecisionFailure } from '../../shared/studio-decision';
import type { StudioSettings } from '../../shared/studio-agent';
import { browseCodexFiles } from '../codex-files';
import { materials } from './materials';
import { isPieceIntent } from '../../src/agent/piece-form';
import { isScoreSource } from '../../src/agent/score-source-schema';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { MissingProject } from './project';
import { MusicService } from './service';

async function read(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw Error('需要 application/json');
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    // Ten 2 MiB JPEGs and eight 31s mono WAVs, base64 encoded, plus the original 6 MB score budget.
    if (size > (req.url === '/turn' ? 43_000_000 : 6_000_000)) throw Error('消息过长');
    buffers.push(part);
  }
  const body = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  function field(name: string, max = 256, empty = false) {
    const v = body?.[name];
    if (typeof v !== 'string' || (!empty && !v.trim()) || Buffer.byteLength(v) > max || v.includes('\0'))
      throw Error('无效字段 ' + name);
    return v;
  }
  return {
    researchScope: body.researchScope === undefined ? undefined : checkScope(body.researchScope),
    agent: body?.agent,
    path: body?.path,
    offset: body?.offset,
    field,
    score: () => {
      const attachments = materials(body);
      if (!attachments.images.length && !attachments.recordings.length && !attachments.hummingReader) field('text', 100000);
      if (body.intent !== undefined && !isPieceIntent(body.intent)) throw Error('无效曲式');
      if (body.scoreSource !== undefined && !isScoreSource(body.scoreSource)) throw Error('无效谱子');
      return { ...attachments, intent: body.intent, scoreSource: body.scoreSource };
    },
    optional: (name: string, max = 256) => (body[name] === undefined ? undefined : field(name, max)),
    revision: () => (body.revisionId === null ? null : field('revisionId')),
    turnBase: () => {
      if (body.rewind === undefined)
        return { revisionId: body.revisionId === null ? null : field('revisionId') };
      const { messageIds, latestTurnId, revisionId } = body.rewind ?? {};
      const valid = (v: unknown) => typeof v === 'string' && v.trim() && Buffer.byteLength(v) <= 256 && !v.includes('\0');
      if (body.revisionId !== undefined || !Array.isArray(messageIds) || !messageIds.length
        || messageIds.length > 10000 || !messageIds.every(valid)
        || (latestTurnId !== undefined && !valid(latestTurnId))
        || (revisionId !== null && !valid(revisionId))) throw Error('无效回滚请求');
      return { revisionId, rewind: { messageIds, latestTurnId } };
    },
  };
}

// A trusted local proxy (phase 4) owns this capability. Never hand it to browser code.
export async function listen(
  service: MusicService, port = 0, token = randomBytes(32).toString('hex'),
  gate?: (path: string, res: ServerResponse, model?: string, deepSeekAvailable?: boolean) => Promise<boolean>,
  workspace?: {
    root: string;
    latest: () => string | undefined;
    settings?: (selection: unknown, keyConfigured: boolean) => Promise<StudioSettings>;
  },
) {
  if (token.length < 32) throw Error('本机服务密钥过短');
  const pendingReads = new Map<string, {
    owner: string;
    finish: (value: import('./rpc').ToolResponse) => void;
  }>();
  const server = createServer(async (req, res) => {
    if (req.headers.origin || req.headers.host !== host || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const send = (data: unknown) => res.end(JSON.stringify(data) + '\n');
    try {
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      if (req.url === '/runs') {
        if (!req.headers['x-nova-admin']) return void res.writeHead(404).end();
        send({ runs: await service.runs.list() });
        return;
      }
      if (req.url === '/agent' && gate && workspace?.settings) {
        const { agent } = await read(req);
        send(await workspace.settings(agent, req.headers['x-nova-key-configured'] === '1'));
        return;
      }
      const key = req.headers['x-nova-deepseek'];
      const deepSeekKey = workspace?.settings && typeof key === 'string' && req.headers['x-nova-admin'] ? key : undefined;
      const model = gate && req.url === '/model' ? (await read(req)).field('model', 256, true) : undefined;
      if (gate && !(await gate(req.url ?? '', res, model, !!deepSeekKey))) return;
      if (req.url === '/files' && gate && workspace) {
        const { path, offset } = await read(req);
        try {
          if (!Array.isArray(path) || JSON.stringify(path).length > 8192) throw Error();
          const result = await browseCodexFiles(process.cwd(), workspace.root, path, offset);
          send(path[0] === 'songs' && 'entries' in result ? { ...result, latest: workspace.latest() } : result);
        } catch {
          res.statusCode = 404;
          send({ error: 'file_unavailable' });
        }
        return;
      }
      const { field, revision, optional, score, turnBase, researchScope } = await read(req);
      const sessionId = field('sessionId');
      if (req.url === '/router') {
        const admin = typeof req.headers['x-nova-admin'] === 'string' ? req.headers['x-nova-admin'] : undefined;
        const phase = field('phase', 16);
        const owner = () => JSON.stringify([admin, sessionId, field('webTurnId'), field('runId'), field('sequence', 8)]);
        if (phase === 'readResult') {
          const pending = pendingReads.get(field('token'));
          if (!admin || !pending || pending.owner !== owner()) throw Error('stale_router_read');
          pending.finish({ success: optional('failed') !== 'yes', text: field('result', 3_500_000, true) });
          return void send({ accepted: true });
        }
        const research = researchScope && (phase === 'decision' || phase === 'research')
          ? await service.research(sessionId, admin, field('webTurnId'), researchScope) : undefined;
        if (phase === 'research' && research) {
          const key = optional('key', 12000);
          if (!key) return void send({ value: await research.read(optional('id')), id: optional('id') });
          if (!key.startsWith('page:') && !key.startsWith('image:')) throw Error('invalid_research_key');
          const hash = digest(key);
          const value = optional('value', 2_000_000);
          if (!value) {
            const hit = await research.lookup(hash);
            return void send(hit ? { id: hit.id, value: hit.value } : {});
          }
          const title = field('title', 4096);
          const image = optional('image', 3_000_000);
          if (image && !/^data:image\/(?:webp|png|jpeg|gif);base64,[a-zA-Z0-9+/=]+$/.test(image)) throw Error('invalid_image');
          const { entry } = await research.resolve(hash, async () => ({
            kind: key.startsWith('page:') ? 'pages' : 'readings', key: hash, title, value, image,
          }));
          return void send({ id: entry.id, value: entry.value });
        }
        let deepSeekSession: boolean | undefined;
        const wake = {
          research,
          read: (tool: string, args: Record<string, unknown>, signal: AbortSignal) => {
            signal.throwIfAborted();
            return new Promise<import('./rpc').ToolResponse>((resolve, reject) => {
              const token = randomUUID();
              const abort = () => { pendingReads.delete(token); reject(signal.reason); };
              pendingReads.set(token, { owner: owner(), finish(value) {
                signal.removeEventListener('abort', abort);
                pendingReads.delete(token);
                resolve(value);
              } });
              signal.addEventListener('abort', abort, { once: true });
              res.write(JSON.stringify({ type: 'routerRead', token, tool, args }) + '\n');
            });
          },
          onResearch: (event: ResearchEvent) => {
            if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
          },
          onDecisionFailure: (data: DecisionFailure) => {
            if (!res.destroyed) res.write(JSON.stringify({ type: 'decision_failure', data }) + '\n');
          },
          onSession: (value: boolean) => { deepSeekSession = value; },
          sessionId, webTurnId: field('webTurnId'), runId: field('runId'), sequence: Number(field('sequence', 8)),
          adminId: typeof req.headers['x-nova-admin'] === 'string' ? req.headers['x-nova-admin'] : undefined,
          phase: field('phase', 16), locale: field('locale') === 'en' ? 'en' as const : 'zh' as const,
          input: field('input', 5_900_000),
        };
        const controller = new AbortController();
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
        res.flushHeaders();
        try {
          const text = await service.wakeRouter(wake, controller.signal, text => {
            if (!res.destroyed && wake.phase !== 'decision') res.write(JSON.stringify({ type: 'delta', text }) + '\n');
          }, deepSeekKey);
          send({ type: 'result', text, deepSeekSession });
        } catch (error) {
          const reason = error instanceof Error && ['deepseek_unavailable', 'router_admin_required', 'decision_invalid'].includes(error.message)
            ? error.message : error instanceof Error && error.name === 'TimeoutError' ? 'router_timeout' : 'router_failed';
          if (!res.destroyed) send({ type: 'error', error: reason });
        } finally { controller.abort(); }
        return;
      }
      if (req.url === '/status') {
        try {
          send(await service.status(sessionId));
        } catch (error) {
          if (!(error instanceof MissingProject)) throw error;
          send({ messageIds: [], latest: null });
        }
        return;
      }
      const messageId = field('messageId');
      switch (req.url) {
        case '/cancel':
          send({ cancelled: service.cancel(sessionId, messageId, optional('webTurnId')) });
          break;
        case '/humming':
          service.finishHumming(sessionId, messageId, field('token'), field('result', 3_500_000), optional('failed') === 'yes');
          send({ received: true });
          break;
        case '/accept':
          service.accept(sessionId, messageId, {
            token: field('token'),
            code: field('code', 2000000, true),
            revisionId: revision(),
          });
          send({ accepted: true });
          break;
        case '/rewind':
          send(
            await service.rewind(sessionId, messageId, field('latestMessageId'), optional('latestTurnId')),
          );
          break;
        case '/turn': {
          const input = {
            ...score(),
            ...turnBase(),
            ...(researchScope && { researchScope }),
            adminId: typeof req.headers['x-nova-admin'] === 'string' ? req.headers['x-nova-admin'] : undefined,
            locale: optional('locale') === 'en' ? 'en' as const : 'zh' as const,
            sessionId,
            messageId,
            text: field('text', 100000, true),
            sessionBrief: optional('sessionBrief', 1_000_000),
            sessionTitle: optional('sessionTitle', 512),
            webTurnId: optional('webTurnId'),
            code: field('code', 2000000, true),
          };
          const controller = new AbortController();
          res.on('close', () => {
            if (!res.writableEnded) controller.abort(Error('客户端断开'));
          });
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
          res.flushHeaders();
          const result = await service.turn(
            input,
            (e) => {
              if (!res.destroyed) res.write(JSON.stringify(e) + '\n');
            },
            controller.signal,
            deepSeekKey,
          );
          send(result);
          break;
        }
        default:
          res.writeHead(404).end();
      }
    } catch (e) {
      if (res.destroyed) return;
      if (!res.headersSent) res.statusCode = 400;
      send({ type: 'error', error: e instanceof Error ? e.message : '请求失败' });
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('无法监听本地端口');
  const host = '127.0.0.1:' + addr.port;
  return {
    url: 'http://' + host,
    token,
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
