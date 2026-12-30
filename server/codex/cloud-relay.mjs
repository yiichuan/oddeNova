// No public sandbox port. The gateway sends an ephemeral key over stdin so
// sandbox command logs contain neither device codes nor conversation text.
import { createCipheriv, randomBytes } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buffer } from 'node:stream/consumers';

const { key, route, body, parts, adminId, deepSeekKey, keyConfigured, traceId, meta } = JSON.parse((await buffer(process.stdin)).toString());
const TRACE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const safeTraceId = typeof traceId === 'string' && TRACE_ID_RE.test(traceId.trim()) ? traceId.trim() : undefined;
const startNs = process.hrtime.bigint();
const elapsedMs = () => {
  const diff = process.hrtime.bigint() - startNs;
  return diff > 0n ? Math.round(Number(diff) / 1e6) : 0;
};
function send(data) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  const content = Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  process.stdout.write(content.toString('base64') + '.\n');
}

async function endpoint() {
  for (let i = 0; i < 150; i++) {
    try {
      const target = JSON.parse(await readFile(join(homedir(), '.nova-endpoint'), 'utf8'));
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(target.url)) throw Error();
      const check = await fetch(target.url, { redirect: 'error', signal: AbortSignal.timeout(1000) });
      if (check.status === 403) return target;
    } catch { /* The daemon may still be booting after a restore. */ }
    await delay(150);
  }
  throw Error('Service unavailable');
}
const target = await endpoint();
async function assemble() {
  const chunks = [];
  for (let i = 0; i < parts.count; i++) {
    const path = '/tmp/nova-' + parts.id + '-' + i;
    const chunk = await readFile(path);
    await unlink(path);
    if (chunk.length > 3_000_000) throw Error('Invalid chunk');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const response = await fetch(target.url + '/' + route, {
  method: 'POST', redirect: 'error',
  signal: AbortSignal.timeout((route === 'turn' || route === 'router' || route === 'run' || route === 'run-stream')
    ? 260_000 : route === 'run-control' ? 150_000 : 100_000),
  headers: {
    authorization: 'Bearer ' + target.token, 'content-type': 'application/json',
    ...(safeTraceId && { 'x-codex-trace-id': safeTraceId }),
    ...(route === 'run' && { 'x-nova-relay': '1' }),
    ...(route === 'agent' && keyConfigured && { 'x-nova-key-configured': '1' }),
    ...((route === 'turn' || route === 'router' || route === 'run' || route === 'run-control' || route === 'run-stream' || route === 'run-status' || route === 'runs' || route === 'delete-workspace') && adminId && { 'x-nova-admin': adminId }),
    ...((route === 'turn' || route === 'router' || route === 'run') && deepSeekKey && { 'x-nova-deepseek': deepSeekKey }),
  },
  body: parts ? await assemble() : JSON.stringify(body),
});
const headersAtMs = elapsedMs();
if (meta === true) {
  const headers = {};
  for (const name of ['content-type', 'cache-control', 'x-accel-buffering', 'x-codex-keepalive-ms', 'x-codex-resume', 'x-codex-trace-id']) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  send(JSON.stringify({ status: response.status, headers }));
} else {
  send(String(response.status));
}
let firstByteAtMs;
let lastByteAtMs;
let firstFrameAtMs;
let lastFrameAtMs;
let byteCount = 0;
let chunkCount = 0;
let frameCount = 0;
let keepalivePings = 0;
let lineHasNonWs = false;
let streamClose = 'eof';
let closeReason = 'eof';
const isNdjson = response.status === 200 && (response.headers.get('content-type') || '').includes('application/x-ndjson');
const scanLines = (chunk, now) => {
  if (!isNdjson) return;
  for (let i = 0; i < chunk.length; i++) {
    const b = chunk[i];
    if (b === 0x0a) {
      if (lineHasNonWs) {
        if (firstFrameAtMs === undefined) firstFrameAtMs = now;
        lastFrameAtMs = now;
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
  for await (const chunk of response.body) {
    if (chunk.length > 0) {
      const now = elapsedMs();
      if (firstByteAtMs === undefined) firstByteAtMs = now;
      lastByteAtMs = now;
      byteCount += chunk.length;
      chunkCount++;
      scanLines(chunk, now);
    }
    for (let offset = 0; offset < chunk.length; offset += 16384) send(chunk.subarray(offset, offset + 16384));
  }
  if (isNdjson && lineHasNonWs) {
    const now = elapsedMs();
    if (firstFrameAtMs === undefined) firstFrameAtMs = now;
    lastFrameAtMs = now;
    frameCount++;
    lineHasNonWs = false;
  }
} catch (error) {
  streamClose = 'error';
  closeReason = 'upstream_error';
  throw error;
} finally {
  if (process.env.NOVA_CODEX_STREAM_LOG === '1') {
    process.stderr.write('[codex.stream.relay] ' + JSON.stringify({
      traceId: safeTraceId,
      hop: 'relay',
      route,
      httpStatus: response.status,
      requestStartMs: 0,
      headersAtMs,
      firstByteAtMs,
      firstFrameAtMs,
      lastByteAtMs,
      lastFrameAtMs,
      streamEndAtMs: elapsedMs(),
      streamClose,
      closeReason,
      keepalivePings,
      chunkCount,
      frameCount,
      byteCount,
    }) + '\n');
  }
}
