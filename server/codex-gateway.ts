import type { VercelRequest, VercelResponse } from '@vercel/node';
import { APIError, Sandbox } from '@vercel/sandbox';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { admin } from './model-console.js';
import {
  CODEX_KEEPALIVE_MS_HEADER,
  CODEX_RESUME_HEADER,
  CODEX_TRACE_ID_HEADER,
  createCodexTraceId,
  normalizeStreamRoute,
  parseKeepaliveMsHeader,
  parseResumeCapabilityHeader,
  sanitizeTraceId,
  type CodexStreamCloseKind,
  type CodexStreamCloseReason,
} from '../shared/codex-stream.js';
import { monotonicMs, publishServerStreamTelemetry } from './codex-stream-diagnostics.js';

const streams = new Set(['turn', 'router', 'run', 'run-stream']);
const routes = new Set(['run', 'run-stream', 'run-control', 'run-status', 'access', 'agent', 'runs', 'account', 'login', 'logout', 'model', 'files', 'router', 'turn', 'humming', 'accept', 'cancel', 'status', 'rewind', 'chunk']);
const validId = (id: unknown) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const index = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 15;

async function workspace(userId: string, snapshotId: string, route: string, create: boolean) {
  // Keep an upgraded workspace across compatible template rebuilds only.
  const namespace = process.env.CODEX_SANDBOX_NAMESPACE || snapshotId;
  const scope = [process.env.VERCEL_ENV, process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL, userId, namespace];
  const name = 'nova-' + createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 32);
  try {
    const vm = await Sandbox.get({ name, resume: true });
    const left = (vm.expiresAt?.getTime() ?? Infinity) - Date.now();
    const need = route === 'login' ? 17 * 60_000 : streams.has(route) ? 6 * 60_000 : route === 'run-control' ? 3 * 60_000 : 60_000;
    if (left < need) await vm.extendTimeout(need - left);
    return vm;
  } catch (error) {
    if (!(error instanceof APIError) || error.response.status !== 404) throw error;
    if (!create) return null;
    return Sandbox.create({
      name, source: { type: 'snapshot', snapshotId }, persistent: true,
      timeout: 20 * 60_000, keepLastSnapshots: { count: 1 },
    });
  }
}

export async function* frames(logs: AsyncIterable<{ stream: string; data: string }>, key: Buffer) {
  let pending = '';
  for await (const log of logs) {
    if (log.stream !== 'stdout') continue;
    pending += log.data.replace(/\s/g, '');
    const records = pending.split('.');
    pending = records.pop()!;
    if (pending.length > 24000) throw Error();
    for (const record of records) {
      const bytes = Buffer.from(record, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      yield Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
    }
  }
  if (pending) throw Error();
}

async function relay(vm: Sandbox, payload: object) {
  // A kernel lock serializes cold starts and disappears when the VM stops.
  await vm.runCommand({ cmd: 'flock', args: ['-n', '/tmp/nova.lock', 'node', '--import', 'tsx/esm', 'server/codex/cloud-main.ts'], detached: true });
  const key = randomBytes(32);
  const command = await vm.runCommand({
    cmd: 'node', args: ['server/codex/cloud-relay.mjs'], detached: true,
    stdin: Readable.from([Buffer.from(JSON.stringify({ key: key.toString('base64'), ...payload }))]),
  });
  return { command, key };
}

// Called only by the authenticated session DELETE handler. Never create a
// sandbox for a missing workspace, or forward a caller-supplied owner/path.
export async function deleteCloudWorkspace(userId: string, id: string) {
  const snapshot = process.env.CODEX_SANDBOX_SNAPSHOT;
  if (!snapshot) return;
  const vm = await workspace(userId, snapshot, 'delete-workspace', false);
  if (!vm) return;
  const { command, key } = await relay(vm, { route: 'delete-workspace', adminId: userId, body: { id } });
  let status: number | undefined;
  const body: Buffer[] = [];
  for await (const frame of frames(command.logs(), key)) {
    if (status === undefined) status = Number(frame.toString());
    else body.push(frame);
  }
  if ((await command.wait()).exitCode !== 0 || status !== 200 || JSON.parse(Buffer.concat(body).toString()).ok !== true)
    throw Error('Codex workspace deletion failed');
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  const route = req.query.codex;
  const snapshot = process.env.CODEX_SANDBOX_SNAPSHOT;
  if (!snapshot || req.method !== 'POST' || typeof route !== 'string' || !routes.has(route)
    || req.headers['content-type']?.split(';')[0] !== 'application/json') return res.status(404).end();
  const user = await admin(req);
  if (!user || user === 'unavailable') return res.status(user ? 503 : 404).end();
  if (route === 'access') return res.status(204).end();
  const body = req.body;
  const parts = body?.parts;
  if (parts && ((!streams.has(route) && route !== 'run-control') || !validId(parts.id) || typeof parts.count !== 'number' || !index(parts.count - 1)))
    return res.status(400).end();
  try {
    const deepSeekKey = process.env.DEEPSEEK_API_KEY?.trim();
    const create = route === 'login' || route === 'files' || (route === 'agent' && !!body?.agent);
    const vm = await workspace(user.id, snapshot, route, create);
    if (!vm) {
      if (route === 'runs') return res.json({ runs: [] });
      if (route === 'agent') return res.json({
        agent: { engine: 'codex' }, keyConfigured: !!deepSeekKey,
      });
      if (route === 'account' || route === 'logout') return res.json({ state: 'offline' });
      return res.status(401).json({ error: 'chatgpt_required' });
    }
    if (route === 'chunk') {
      if (!validId(body?.id) || !index(body.i) || typeof body.data !== 'string' || body.data.length > 4_000_000)
        return res.status(400).end();
      await vm.writeFiles([{ path: '/tmp/nova-' + body.id + '-' + body.i, content: Buffer.from(body.data, 'base64') }]);
      return res.status(204).end();
    }
    // Request-scoped credentials travel only on the private stdin channel.
    // Never trust identity or configuration supplied in the browser payload.
    const traceId = sanitizeTraceId(req.headers['x-codex-trace-id']) ?? createCodexTraceId();
    const startNs = process.hrtime.bigint();
    const context = streams.has(route) && route !== 'run-stream' ? { adminId: user.id, deepSeekKey }
      : ['runs', 'run-status', 'run-control', 'run-stream'].includes(route) ? { adminId: user.id }
      : route === 'agent' ? { keyConfigured: !!deepSeekKey } : {};
    const { command, key } = await relay(vm, { route, body, parts, traceId, meta: true, ...context });
    const abort = new AbortController();
    let clientDisconnected = false;
    res.once('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        abort.abort();
        void command.kill().catch(() => {});
      }
    });
    let status = 0;
    let headersAtMs: number | undefined;
    let firstByteAtMs: number | undefined;
    let lastByteAtMs: number | undefined;
    let firstFrameAtMs: number | undefined;
    let lastFrameAtMs: number | undefined;
    let byteCount = 0;
    let chunkCount = 0;
    let frameCount = 0;
    let keepalivePings = 0;
    let lineHasNonWs = false;
    let keepaliveMs: number | undefined;
    let streamClose: CodexStreamCloseKind = 'error';
    let closeReason: CodexStreamCloseReason = 'upstream_error';
    const isNdjsonStream = () => streams.has(route) && status === 200;
    const scanChunkLines = (chunk: Buffer, nowMs: number) => {
      if (!isNdjsonStream()) return;
      for (let i = 0; i < chunk.length; i++) {
        const b = chunk[i];
        if (b === 0x0a) {
          if (lineHasNonWs) {
            if (firstFrameAtMs === undefined) firstFrameAtMs = nowMs;
            lastFrameAtMs = nowMs;
            frameCount++;
          } else {
            keepalivePings++;
          }
          lineHasNonWs = false;
        } else if (b !== 0x20 && b !== 0x09 && b !== 0x0d) {
          lineHasNonWs = true;
        }
      }
    };
    try {
      for await (const chunk of frames(command.logs({ signal: abort.signal }), key)) {
        if (!status) {
          const text = chunk.toString();
          let upstreamHeaders: Record<string, string> | undefined;
          if (text.startsWith('{')) {
            const parsed = JSON.parse(text) as { status?: unknown; headers?: Record<string, unknown> };
            status = typeof parsed.status === 'number' ? parsed.status : 0;
            if (parsed.headers && typeof parsed.headers === 'object') {
              upstreamHeaders = {};
              for (const [k, v] of Object.entries(parsed.headers)) {
                if (typeof v === 'string') upstreamHeaders[k.toLowerCase()] = v;
              }
            }
          } else {
            status = Number(text);
          }
          if (!Number.isInteger(status) || status < 200 || status > 599) throw Error();
          headersAtMs = monotonicMs(startNs);
          res.status(status);
          const contentType = upstreamHeaders?.['content-type']
            || (streams.has(route) && status === 200 ? 'application/x-ndjson' : 'application/json');
          res.setHeader('Content-Type', contentType);
          res.setHeader(CODEX_TRACE_ID_HEADER, sanitizeTraceId(upstreamHeaders?.['x-codex-trace-id']) ?? traceId);
          if (streams.has(route) && status === 200) {
            if (upstreamHeaders?.['cache-control']) {
              res.setHeader('Cache-Control', upstreamHeaders['cache-control']);
            }
            if (upstreamHeaders?.['x-accel-buffering']) {
              res.setHeader('X-Accel-Buffering', upstreamHeaders['x-accel-buffering']);
            }
            const parsedKeepalive = parseKeepaliveMsHeader(upstreamHeaders?.['x-codex-keepalive-ms']);
            if (parsedKeepalive !== undefined) {
              keepaliveMs = parsedKeepalive;
              res.setHeader(CODEX_KEEPALIVE_MS_HEADER, String(parsedKeepalive));
            }
            if (parseResumeCapabilityHeader(upstreamHeaders?.['x-codex-resume'])) {
              res.setHeader(CODEX_RESUME_HEADER, '1');
            }
          }
          res.flushHeaders();
        } else {
          if (chunk.length > 0) {
            const now = monotonicMs(startNs);
            if (firstByteAtMs === undefined) firstByteAtMs = now;
            lastByteAtMs = now;
            byteCount += chunk.length;
            chunkCount++;
            scanChunkLines(chunk, now);
          }
          res.write(chunk);
        }
      }
      if (!status || (await command.wait()).exitCode !== 0) throw Error();
      if (isNdjsonStream() && lineHasNonWs) {
        const now = monotonicMs(startNs);
        if (firstFrameAtMs === undefined) firstFrameAtMs = now;
        lastFrameAtMs = now;
        frameCount++;
        lineHasNonWs = false;
      }
      streamClose = 'eof';
      closeReason = 'eof';
      res.end();
    } catch (streamError) {
      if (clientDisconnected) {
        streamClose = 'client_close';
        closeReason = 'client_disconnect';
      }
      throw streamError;
    } finally {
      if (streams.has(route)) {
        publishServerStreamTelemetry({
          traceId,
          hop: 'gateway',
          route: normalizeStreamRoute(route),
          requestStartMs: 0,
          headersAtMs,
          firstByteAtMs,
          firstFrameAtMs,
          lastByteAtMs,
          lastFrameAtMs,
          streamEndAtMs: monotonicMs(startNs),
          streamClose,
          closeReason,
          keepaliveMs,
          keepalivePings,
          chunkCount,
          frameCount,
          byteCount,
          httpStatus: status || undefined,
        });
      }
    }
  } catch {
    if (res.destroyed) return;
    if (!res.headersSent) return res.status(502).json({ error: 'codex_unavailable' });
    res.destroy();
  }
}
