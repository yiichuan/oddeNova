import { materials } from './materials';
import { isPieceIntent } from '../../src/agent/piece-form';
import { isScoreSource } from '../../src/agent/score-source-schema';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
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
    field,
    score: () => {
      const attachments = materials(body);
      if (!attachments.images.length && !attachments.recordings.length) field('text', 100000);
      if (body.intent !== undefined && !isPieceIntent(body.intent)) throw Error('无效曲式');
      if (body.scoreSource !== undefined && !isScoreSource(body.scoreSource)) throw Error('无效谱子');
      return { ...attachments, intent: body.intent, scoreSource: body.scoreSource };
    },
    optional: (name: string) => (body[name] === undefined ? undefined : field(name)),
    revision: () => (body.revisionId === null ? null : field('revisionId')),
  };
}

// A trusted local proxy (phase 4) owns this capability. Never hand it to browser code.
export async function listen(
  service: MusicService, port = 0, token = randomBytes(32).toString('hex'),
  gate?: (path: string, res: ServerResponse) => Promise<boolean>,
) {
  if (token.length < 32) throw Error('本机服务密钥过短');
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
      if (gate && !(await gate(req.url ?? '', res))) return;
      const { field, revision, optional, score } = await read(req);
      const sessionId = field('sessionId');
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
            locale: optional('locale') === 'en' ? 'en' as const : 'zh' as const,
            sessionId,
            messageId,
            text: field('text', 100000, true),
            webTurnId: optional('webTurnId'),
            code: field('code', 2000000, true),
            revisionId: revision(),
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
