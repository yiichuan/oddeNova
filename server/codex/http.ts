import type { RunInput } from '../../shared/codex-run';
import { checkScope, digest } from './research';
import type { ResearchEvent } from '../../shared/codex-research';
import type { DecisionFailure } from '../../shared/codex-decision';
import type { CodexSettings } from '../../shared/codex-agent';
import { codexSessionId } from '../../shared/codex-files';
import { browseCodexFiles } from '../codex-files';
import { materials } from './materials';
import { isPieceIntent } from '../../src/agent/piece-form';
import { isScoreSource } from '../../src/agent/score-source-schema';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { MissingProject } from './project';
import { MusicService } from './service';
import {
  CODEX_KEEPALIVE_MS_HEADER,
  CODEX_RESUME_HEADER,
  CODEX_SERVER_KEEPALIVE_MS,
  CODEX_TRACE_ID_HEADER,
  DISCONNECT_GRACE_MS,
  createCodexTraceId,
  normalizeStreamRoute,
  sanitizeTraceId,
  type CodexStreamCloseKind,
  type CodexStreamCloseReason,
  type CodexStreamPhase,
  type CodexStreamTerminalType,
} from '../../shared/codex-stream';
import { monotonicMs, publishServerStreamTelemetry } from '../codex-stream-diagnostics';
import { RunStreamRegistry, RunStreamSession } from './run-stream';

function terminalTypeOf(data: unknown): CodexStreamTerminalType | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const obj = data as { type?: unknown; event?: { type?: unknown } };
  const raw = typeof obj.type === 'string' ? obj.type : typeof obj.event?.type === 'string' ? obj.event.type : undefined;
  if (raw === 'result' || raw === 'error' || raw === 'finished' || raw === 'completed' || raw === 'duplicate' || raw === 'apply') {
    return raw;
  }
  return undefined;
}

class HttpStreamMetrics {
  readonly startNs = process.hrtime.bigint();
  readonly traceId: string;
  readonly route: string;
  readonly phase?: CodexStreamPhase;
  headersAtMs?: number;
  firstByteAtMs?: number;
  firstFrameAtMs?: number;
  lastByteAtMs?: number;
  lastFrameAtMs?: number;
  terminalFrameAtMs?: number;
  terminalFrameType?: CodexStreamTerminalType;
  streamClose: CodexStreamCloseKind = 'eof';
  closeReason: CodexStreamCloseReason = 'eof';
  keepaliveMs?: number;
  keepalivePings = 0;
  frameCount = 0;
  byteCount = 0;
  httpStatus = 200;
  private published = false;

  constructor(traceId: string, route: string, phase?: CodexStreamPhase) {
    this.traceId = traceId;
    this.route = route;
    this.phase = phase;
  }

  markHeaders(status = 200, keepaliveMs?: number) {
    if (this.headersAtMs === undefined) this.headersAtMs = monotonicMs(this.startNs);
    this.httpStatus = status;
    if (keepaliveMs !== undefined && keepaliveMs > 0) this.keepaliveMs = keepaliveMs;
  }

  markRawBytes(bytes: number, isKeepalive = false) {
    if (bytes <= 0) return;
    const now = monotonicMs(this.startNs);
    if (this.firstByteAtMs === undefined) this.firstByteAtMs = now;
    this.lastByteAtMs = now;
    this.byteCount += bytes;
    if (isKeepalive) this.keepalivePings++;
  }

  markFrame(data: unknown, bytes: number) {
    const now = monotonicMs(this.startNs);
    if (this.firstByteAtMs === undefined) this.firstByteAtMs = now;
    if (this.firstFrameAtMs === undefined) this.firstFrameAtMs = now;
    this.lastByteAtMs = now;
    this.lastFrameAtMs = now;
    this.frameCount++;
    this.byteCount += bytes;
    const term = terminalTypeOf(data);
    if (term && this.terminalFrameAtMs === undefined) {
      this.terminalFrameAtMs = now;
      this.terminalFrameType = term;
    }
  }

  markClose(kind: CodexStreamCloseKind, reason: CodexStreamCloseReason) {
    this.streamClose = kind;
    this.closeReason = reason;
  }

  publish() {
    if (this.published) return;
    this.published = true;
    publishServerStreamTelemetry({
      traceId: this.traceId,
      hop: 'http',
      route: normalizeStreamRoute(this.route),
      phase: this.phase,
      requestStartMs: 0,
      headersAtMs: this.headersAtMs,
      firstByteAtMs: this.firstByteAtMs,
      firstFrameAtMs: this.firstFrameAtMs,
      lastByteAtMs: this.lastByteAtMs,
      lastFrameAtMs: this.lastFrameAtMs,
      terminalFrameAtMs: this.terminalFrameAtMs,
      terminalFrameType: this.terminalFrameType,
      streamEndAtMs: monotonicMs(this.startNs),
      streamClose: this.streamClose,
      closeReason: this.closeReason,
      keepaliveMs: this.keepaliveMs,
      keepalivePings: this.keepalivePings,
      frameCount: this.frameCount,
      byteCount: this.byteCount,
      httpStatus: this.httpStatus,
    });
  }
}

class NdjsonStreamWriter {
  private readonly res: ServerResponse;
  private readonly metrics: HttpStreamMetrics;
  private timer?: ReturnType<typeof setInterval>;
  private writing = false;
  private ended = false;

  constructor(
    res: ServerResponse,
    traceId: string,
    metrics: HttpStreamMetrics,
    keepaliveMs: number,
    extraHeaders?: Record<string, string>,
  ) {
    this.res = res;
    this.metrics = metrics;
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      [CODEX_KEEPALIVE_MS_HEADER]: String(keepaliveMs),
      [CODEX_TRACE_ID_HEADER]: traceId,
      ...extraHeaders,
    });
    res.flushHeaders();
    metrics.markHeaders(200, keepaliveMs);
    // Write one initial keepalive blank line right after flushing headers so
    // proxies and clients observe immediate first-byte liveness.
    this.writeKeepalive();
    this.timer = setInterval(() => this.writeKeepalive(), keepaliveMs);
    this.timer.unref?.();
    const stop = () => this.stopTimer();
    res.once('close', stop);
    res.once('error', stop);
  }

  private stopTimer() {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private writeKeepalive() {
    if (this.ended || this.writing || this.res.destroyed || this.res.writableEnded) return;
    this.writing = true;
    try {
      this.res.write('\n');
      this.metrics.markRawBytes(1, true);
    } finally {
      this.writing = false;
    }
  }

  write(data: unknown): boolean {
    if (this.ended || this.res.destroyed || this.res.writableEnded) return false;
    const line = JSON.stringify(data) + '\n';
    this.writing = true;
    try {
      this.res.write(line);
      this.metrics.markFrame(data, Buffer.byteLength(line));
      return true;
    } finally {
      this.writing = false;
    }
  }

  end(finalData?: unknown) {
    this.stopTimer();
    if (finalData !== undefined) this.write(finalData);
    if (this.ended) return;
    this.ended = true;
    if (!this.res.destroyed && !this.res.writableEnded) this.res.end();
  }

  get destroyed() {
    return this.res.destroyed;
  }

  get raw() {
    return this.res;
  }
}

const KNOWN_SERVER_ERROR_CODES = new Set([
  'codex_unavailable',
  'chatgpt_required',
  'deepseek_unavailable',
  'deepseek_admin_required',
  'router_admin_required',
  'admin_required',
  'model_unavailable',
  'humming_agent_changed',
  'deepseek_material',
  'material_unavailable',
  'invalid_media',
  'invalid_image',
  'unknown_take',
  'decision_invalid',
  'router_timeout',
  'router_failed',
  'run_timeout',
  'run_failed',
  'conflicting_run',
  'stale_run',
  'stale_candidate',
  'conflicting_confirmation',
  'stale_receipt',
  'conflicting_receipt',
  'stale_humming',
  'stale_router_read',
  'busy',
  'humming_busy',
  'session_deleted',
  'request_too_large',
  'revision_stale',
  'usage_limit_exceeded',
  'rate_limited',
  'sign_in_required',
]);

function codexServerErrorCode(error: unknown, fallback: 'run_failed' | 'router_failed'): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return fallback === 'router_failed' ? 'router_timeout' : 'run_timeout';
    const message = error.message;
    if (KNOWN_SERVER_ERROR_CODES.has(message)) return message;
    if (/usage_limit_exceeded|usageLimitExceeded|hit your usage limit/i.test(message)) return 'usage_limit_exceeded';
    if (message === '消息过长') return 'request_too_large';
    if (message === '当前作品正在处理另一项操作') return 'busy';
    if (message === '会话已删除') return 'session_deleted';
    if (message === '无效的 JPEG') return 'invalid_image';
    if (['无效的附件类型', '无效的附件数据', '无效的素材', '无效的哼唱采样格式'].includes(message)) return 'invalid_media';
    if (/编辑器版本已变化|确认标识已失效|消息已处理|回滚目标不存在或版本已变化|待确认的轮次不存在|校验期间作品已变化|Codex 历史/.test(message)) {
      return 'revision_stale';
    }
  }
  return fallback;
}

const CANCEL_RELEASE_TIMEOUT_MS = 4_500;

async function awaitCancelReleaseBounded(
  promise: Promise<unknown>,
  req: IncomingMessage,
  res: ServerResponse,
  timeoutMs = CANCEL_RELEASE_TIMEOUT_MS,
): Promise<{ status: 'released'; value: unknown } | { status: 'timeout' } | { status: 'aborted' }> {
  if (req.aborted || res.destroyed || res.writableEnded) {
    return { status: 'aborted' };
  }
  return await new Promise(resolve => {
    let settled = false;
    const finish = (outcome: { status: 'released'; value: unknown } | { status: 'timeout' } | { status: 'aborted' }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.off('aborted', onAbort);
      res.off('close', onClose);
      resolve(outcome);
    };
    const onAbort = () => finish({ status: 'aborted' });
    const onClose = () => {
      if (!res.writableEnded) finish({ status: 'aborted' });
    };
    const timer = setTimeout(() => finish({ status: 'timeout' }), Math.max(1, timeoutMs));
    timer.unref?.();
    req.once('aborted', onAbort);
    res.once('close', onClose);
    Promise.resolve(promise).then(
      value => finish({ status: 'released', value }),
      () => finish({ status: 'released', value: undefined }),
    );
  });
}

async function read(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw Error('需要 application/json');
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    // Ten 2 MiB JPEGs and eight 31s mono WAVs, base64 encoded, plus the original 6 MB score budget.
    if (size > (['/turn', '/run', '/run-control'].includes(req.url ?? '') ? 43_000_000 : 6_000_000)) throw Error('消息过长');
    buffers.push(part);
  }
  const body = JSON.parse(Buffer.concat(buffers).toString('utf8'));
  function field(name: string, max = 256, empty = false) {
    const v = body?.[name];
    if (typeof v !== 'string' || (!empty && !v.trim()) || Buffer.byteLength(v) > max || v.includes('\0'))
      throw Error('无效字段 ' + name);
    return v;
  }
  const ids = (value: unknown): string[] | undefined => {
    if (value === undefined) return;
    if (!Array.isArray(value) || value.length > 10000 ||
      !value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)) throw Error('invalid_ids');
    return value;
  };
  return {
    body, ids,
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
      const revisionIds = ids(body.revisionIds);
      if (body.rewind === undefined)
        return { revisionIds, revisionId: body.revisionId === null ? null : field('revisionId') };
      const { messageIds, latestTurnId, revisionId } = body.rewind ?? {};
      const valid = (v: unknown) => typeof v === 'string' && v.trim() && Buffer.byteLength(v) <= 256 && !v.includes('\0');
      if (body.revisionId !== undefined || !Array.isArray(messageIds) || !messageIds.length
        || messageIds.length > 10000 || !messageIds.every(valid)
        || (latestTurnId !== undefined && !valid(latestTurnId))
        || (revisionId !== null && !valid(revisionId))) throw Error('无效回滚请求');
      return { revisionId, revisionIds, rewind: { messageIds, latestTurnId, removedTurns: ids(body.rewind.removedTurns) } };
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
    settings?: (selection: unknown, keyConfigured: boolean) => Promise<CodexSettings>;
  },
  streamWindowMs = 210_000,
  keepaliveMs = CODEX_SERVER_KEEPALIVE_MS,
  disconnectGraceMs = DISCONNECT_GRACE_MS,
  cancelReleaseTimeoutMs = CANCEL_RELEASE_TIMEOUT_MS,
) {
  if (token.length < 32) throw Error('本机服务密钥过短');
  // Owns live Service Run streams: atomic generation takeover, bounded replay
  // buffer (256 frames / 2 MiB), planned handoff, and 60s disconnect grace.
  const streamRegistry = new RunStreamRegistry();
  const pendingReads = new Map<string, {
    owner: string;
    finish: (value: import('./rpc').ToolResponse) => void;
  }>();
  const timedOutReads = new Map<string, string>();
  const server = createServer(async (req, res) => {
    if (req.headers.origin || req.headers.host !== host || req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const traceId = sanitizeTraceId(req.headers['x-codex-trace-id']) ?? createCodexTraceId();
    res.setHeader(CODEX_TRACE_ID_HEADER, traceId);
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
      // Internal only. Neither public proxy exposes this route. The sessions
      // API has authenticated the owner and validated the raw session UUID.
      if (req.url === '/delete-workspace') {
        const admin = req.headers['x-nova-admin'];
        if (typeof admin !== 'string' || !admin) return void res.writeHead(404).end();
        const id = (await read(req)).field('id');
        await service.deleteWorkspace(codexSessionId('user:' + admin, id));
        return void send({ ok: true });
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
      const { body, field, revision, optional, score, turnBase, researchScope, ids: checkedIds } = await read(req);
      const sessionId = field('sessionId');
      if (req.url === '/run' || req.url === '/run-control' || req.url === '/run-status' || req.url === '/run-stream') {
        const admin = req.headers['x-nova-admin'];
        const rawId = JSON.parse(sessionId)?.[1];
        if (typeof admin !== 'string' || !admin || typeof rawId !== 'string' || !rawId.trim()
          || sessionId !== codexSessionId('user:' + admin, rawId)) return void res.writeHead(403).end();
        const ids = { sessionId, messageId: field('messageId'), webTurnId: field('webTurnId') };
        if (req.url === '/run-stream') {
          const resumeToken = optional('resumeToken', 256);
          const ticket = optional('ticket', 256);
          const afterSeq = body.afterSeq;
          const session = streamRegistry.get(ids);
          if (!session) {
            const rejected = streamRegistry.rejectMissingSession({ adminId: admin, ids, resumeToken });
            res.statusCode = rejected.status;
            return void send({ error: rejected.error, ...(rejected.reason && { reason: rejected.reason }) });
          }
          const resumeMetrics = new HttpStreamMetrics(traceId, 'run-stream');
          const result = await session.attachResume(
            res,
            { adminId: admin, ids, resumeToken, ticket, afterSeq },
            targetRes => new NdjsonStreamWriter(targetRes, traceId, resumeMetrics, keepaliveMs, { [CODEX_RESUME_HEADER]: '1' }),
            () => {
              resumeMetrics.markClose('client_close', 'client_disconnect');
              resumeMetrics.publish();
            },
          );
          if (!result.ok) {
            res.statusCode = result.status;
            return void send({ error: result.error, ...(result.reason && { reason: result.reason }) });
          }
          res.once('close', () => resumeMetrics.publish());
          return;
        }
        if (req.url === '/run-status') {
          const state = await service.runStatus(ids);
          const active = typeof service.isSessionActive === 'function'
            ? service.isSessionActive(ids.sessionId)
            : false;
          return void send({ state, active, slotReleased: !active });
        }
        if (req.url === '/run-control') {
          const action = body.control?.action;
          if (action === 'cancel') {
            // Explicit Stop skips the 60s disconnect grace immediately, marks the
            // stream session non-revivable, and waits (bounded & abort-aware) for
            // the old run to unwind and release its session slot before returning
            // HTTP 200 `{ ok: true }`. Never falsely confirms release on timeout.
            try {
              const controlResult = service.control(ids, body.control);
              streamRegistry.markExplicitCancel(ids);
              if (controlResult && typeof (controlResult as PromiseLike<unknown>).then === 'function') {
                const outcome = await awaitCancelReleaseBounded(
                  Promise.resolve(controlResult),
                  req,
                  res,
                  cancelReleaseTimeoutMs,
                );
                if (outcome.status === 'aborted') return;
                if (outcome.status === 'timeout') {
                  return void send({ ok: false, released: false, error: 'cancel_release_timeout' });
                }
                const resolved = outcome.value;
                return void send({ ok: true, released: true, ...(resolved && typeof resolved === 'object' ? resolved : {}) });
              }
              return void send({ ok: true, released: true, ...(controlResult && typeof controlResult === 'object' ? controlResult : {}) });
            } catch (error) {
              const cancelledStream = streamRegistry.markExplicitCancel(ids);
              if (cancelledStream) return void send({ ok: true, released: true });
              throw error;
            }
          }
          try {
            const result = await service.control(ids, body.control);
            return void send({ ok: true, ...(result && typeof result === 'object' ? result : {}) });
          } catch (error) {
            if (
              action === 'confirm'
              && error instanceof Error
              && error.message === 'stale_run'
              && typeof service.confirmColdCandidate === 'function'
            ) {
              const coldResult = await service.confirmColdCandidate(ids, body.control);
              return void send({ ok: true, ...coldResult });
            }
            throw error;
          }
        }
        const { context, voices, revisionIds, removed, removedTurns, requireClaim } = body as RunInput;
        checkedIds(removed);
        checkedIds(removedTurns);
        if (!researchScope || !checkedIds(revisionIds) || (requireClaim !== undefined && requireClaim !== true)
          || typeof context?.text !== 'string' || Buffer.byteLength(context.text) > 100000
          || typeof context.current?.code !== 'string' || Buffer.byteLength(context.current.code) > 2_000_000
          || (context.current.revisionId !== undefined && context.current.revisionId !== revision())
          || (context.current.intent !== undefined && !isPieceIntent(context.current.intent))
          || (context.current.scoreSource !== undefined && !isScoreSource(context.current.scoreSource))
          || (context.history !== undefined && (!Array.isArray(context.history)
            || context.history.some(m => !m || !['assistant', 'user'].includes(m.role) || typeof m.content !== 'string')))
          || (context.images !== undefined && (!Array.isArray(context.images) || context.images.length > 10))
          || (!context.text.trim() && !context.images?.length && !context.humming)
          || ![voices?.zh, voices?.en].every(v => typeof v?.block === 'string' && typeof v.name === 'string'))
          throw Error('invalid_run');
        const input: RunInput = { ...ids, researchScope, revisionId: revision(), context, voices,
          previousTurnId: optional('previousTurnId'), cancelledWriterId: optional('cancelledWriterId'),
          revisionIds, removed, removedTurns, requireClaim, sessionTitle: optional('sessionTitle', 512) };
        const metrics = new HttpStreamMetrics(traceId, 'run');
        const streamSession = new RunStreamSession({
          ids,
          adminId: admin,
          requireClaim: Boolean(requireClaim),
          enableHandoff: req.headers['x-nova-relay'] === '1',
          streamWindowMs,
          disconnectGraceMs,
          readStatus: () => service.runStatus(ids),
          onSettled: meta => streamRegistry.markSettled(meta),
        });
        streamRegistry.register(streamSession);
        streamSession.attachInitial(
          res,
          targetRes => new NdjsonStreamWriter(targetRes, traceId, metrics, keepaliveMs, { [CODEX_RESUME_HEADER]: '1' }),
          () => metrics.markClose('client_close', 'client_disconnect'),
        );
        let seq = 0;
        try {
          await service.run(input, admin, frame => {
            seq = frame.seq;
            streamSession.pushFrame(frame);
          }, streamSession.controller.signal, deepSeekKey);
        } catch (error) {
          const code = codexServerErrorCode(error, 'run_failed');
          const raw = error instanceof Error && error.name === 'TimeoutError' ? 'run_timeout'
            : error instanceof Error ? error.message : 'run_failed';
          streamSession.pushFrame({ ...ids, seq: ++seq, event: { type: 'error', error: raw, code } });
          if (metrics.streamClose === 'eof') metrics.markClose('error', 'upstream_error');
        } finally {
          streamSession.markCompleted();
          metrics.publish();
        }
        return;
      }
      if (req.url === '/router') {
        const admin = typeof req.headers['x-nova-admin'] === 'string' ? req.headers['x-nova-admin'] : undefined;
        const phase = field('phase', 16);
        const owner = () => JSON.stringify([admin, sessionId, field('webTurnId'), field('runId'), field('sequence', 8)]);
        if (phase === 'readResult') {
          const token = field('token');
          const reqOwner = owner();
          const pending = pendingReads.get(token);
          if (admin && pending && pending.owner === reqOwner) {
            pending.finish({ success: optional('failed') !== 'yes', text: field('result', 3_500_000, true) });
            return void send({ accepted: true });
          }
          // Idempotently acknowledge late readResult for a same-owner, same-turn timed-out read.
          if (admin && timedOutReads.get(token) === reqOwner) {
            return void send({ accepted: true, ignored: true });
          }
          throw Error('stale_router_read');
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
        const controller = new AbortController();
        const streamPhase = phase === 'decision' || phase === 'progress' || phase === 'delivery' ? phase : undefined;
        const metrics = new HttpStreamMetrics(traceId, 'router', streamPhase);
        const reqOwner = owner();
        const webTurnId = field('webTurnId');
        const runId = field('runId');
        const sequence = Number(field('sequence', 8));
        const routerPhase = field('phase', 16);
        const locale = field('locale') === 'en' ? 'en' as const : 'zh' as const;
        const routerInput = field('input', 5_900_000);
        res.on('close', () => {
          if (!res.writableEnded) {
            metrics.markClose('client_close', 'client_disconnect');
            controller.abort();
          }
        });
        const requestReadTokens = new Set<string>();
        const routerWriter = new NdjsonStreamWriter(res, traceId, metrics, keepaliveMs);
        const writeRouter = (data: unknown) => {
          routerWriter.write(data);
        };
        const wake = {
          entry: 'router' as const,
          research,
          read: (tool: string, args: Record<string, unknown>, readSignal: AbortSignal, timeoutMs?: number) => {
            readSignal.throwIfAborted();
            return new Promise<import('./rpc').ToolResponse>((resolve, reject) => {
              const token = randomUUID();
              requestReadTokens.add(token);
              const abort = () => {
                pendingReads.delete(token);
                const reason = readSignal.reason;
                const isTimeout = typeof reason === 'object' && reason !== null && 'name' in reason
                  && (reason as { name?: unknown }).name === 'TimeoutError';
                if (!controller.signal.aborted && isTimeout) timedOutReads.set(token, reqOwner);
                reject(reason);
              };
              pendingReads.set(token, { owner: reqOwner, finish(value) {
                readSignal.removeEventListener('abort', abort);
                pendingReads.delete(token);
                resolve(value);
              } });
              readSignal.addEventListener('abort', abort, { once: true });
              writeRouter({
                type: 'routerRead',
                token,
                tool,
                args,
                ...(timeoutMs !== undefined && { timeoutMs }),
              });
            });
          },
          onResearch: (event: ResearchEvent) => {
            writeRouter(event);
          },
          onDecisionFailure: (data: DecisionFailure) => {
            writeRouter({ type: 'decision_failure', data });
          },
          onSession: (value: boolean) => { deepSeekSession = value; },
          sessionId, webTurnId, runId, sequence,
          adminId: typeof req.headers['x-nova-admin'] === 'string' ? req.headers['x-nova-admin'] : undefined,
          phase: routerPhase, locale,
          input: routerInput,
        };
        try {
          const text = await service.wakeRouter(wake, controller.signal, text => {
            if (wake.phase !== 'decision') writeRouter({ type: 'delta', text });
          }, deepSeekKey);
          routerWriter.end({ type: 'result', text, deepSeekSession });
        } catch (error) {
          const reason = codexServerErrorCode(error, 'router_failed');
          if (metrics.streamClose === 'eof') metrics.markClose('error', 'upstream_error');
          routerWriter.end({ type: 'error', error: reason, code: reason });
        } finally {
          routerWriter.end();
          controller.abort();
          for (const token of requestReadTokens) {
            pendingReads.delete(token);
            timedOutReads.delete(token);
          }
          metrics.publish();
        }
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
            await service.rewind(sessionId, messageId, field('latestMessageId'), optional('latestTurnId'), checkedIds(body.removedTurns)),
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
          const metrics = new HttpStreamMetrics(traceId, 'turn');
          res.on('close', () => {
            if (!res.writableEnded) {
              metrics.markClose('client_close', 'client_disconnect');
              controller.abort(Error('客户端断开'));
            }
          });
          const turnWriter = new NdjsonStreamWriter(res, traceId, metrics, keepaliveMs);
          try {
            const result = await service.turn(
              input,
              (e) => turnWriter.write(e),
              controller.signal,
              deepSeekKey,
            );
            turnWriter.end(result);
          } catch (turnError) {
            if (metrics.streamClose === 'eof') metrics.markClose('error', 'upstream_error');
            const code = codexServerErrorCode(turnError, 'run_failed');
            turnWriter.end({ type: 'error', error: turnError instanceof Error ? turnError.message : 'run_failed', code });
          } finally {
            turnWriter.end();
            metrics.publish();
          }
          break;
        }
        default:
          res.writeHead(404).end();
      }
    } catch (e) {
      if (res.destroyed) return;
      const code = codexServerErrorCode(e, 'run_failed');
      if (!res.headersSent) res.statusCode = code === 'request_too_large' ? 413 : 400;
      send({ type: 'error', error: e instanceof Error ? e.message : 'run_failed', code });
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
      streamRegistry.disposeAll();
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
