export const CODEX_TRACE_ID_HEADER = 'X-Codex-Trace-Id';
export const CODEX_KEEPALIVE_MS_HEADER = 'X-Codex-Keepalive-Ms';
export const CODEX_RESUME_HEADER = 'X-Codex-Resume';

export const CODEX_SERVER_KEEPALIVE_MS = 10_000;
export const READER_CANCEL_TIMEOUT_MS = 1_000;
export const HEADER_TIMEOUT_MS = 35_000;
export const READ_IDLE_TIMEOUT_MS = 35_000;
export const RUN_STATUS_PROBE_TIMEOUT_MS = 8_000;
export const CODEX_CLAIM_TIMEOUT_MS = 12_000;
export const DISCONNECT_GRACE_MS = 60_000;
export const REPLAY_BUFFER_MAX_EVENTS = 256;
export const REPLAY_BUFFER_MAX_BYTES = 2 * 1024 * 1024;
export const CODEX_TURN_TOTAL_BUDGET_MS = 17 * 60_000;
export const CODEX_RUN_TOTAL_BUDGET_MS = 17 * 60_000;
export const DETACHED_DRAIN_MAX_MS = 20 * 60_000;

export const CODEX_STREAM_ROUTES = new Set([
  'router',
  'turn',
  'run',
  'run-stream',
  'run-status',
  'run-control',
  'accept',
  'cancel',
  'humming',
  'status',
  'rewind',
]);

export type CodexStreamRoute =
  | 'router'
  | 'turn'
  | 'run'
  | 'run-stream'
  | 'run-status'
  | 'run-control'
  | 'accept'
  | 'cancel'
  | 'humming'
  | 'status'
  | 'rewind'
  | 'other';

export type CodexStreamPhase = 'decision' | 'progress' | 'delivery';

export type CodexStreamCloseKind =
  | 'eof'
  | 'client_close'
  | 'error'
  | 'aborted'
  | 'idle_timeout'
  | 'header_timeout'
  | 'total_timeout';

export type CodexStreamTerminalType =
  | 'result'
  | 'error'
  | 'finished'
  | 'completed'
  | 'duplicate'
  | 'apply';

export type CodexStreamCloseReason =
  | 'terminal_frame'
  | 'eof'
  | 'empty_stream'
  | 'progress_only_eof'
  | 'truncated_line'
  | 'invalid_json'
  | 'read_error'
  | 'user_abort'
  | 'header_timeout'
  | 'read_idle_timeout'
  | 'total_timeout'
  | 'idle_probe_resolved'
  | 'idle_probe_failed'
  | 'http_error'
  | 'invalid_content_type'
  | 'upstream_error'
  | 'client_disconnect'
  | 'unknown';

export type CodexStreamHop = 'client' | 'gateway' | 'relay' | 'http';
export type UiFinishedFallbackReason = 'timeout_still_disabled';

export interface ClientStreamTelemetry {
  traceId: string;
  hop: 'client';
  telemetryStage?: 'service' | 'ui';
  route: CodexStreamRoute;
  phase?: CodexStreamPhase;
  requestStartMs: 0;
  headersAtMs?: number;
  firstByteAtMs?: number;
  firstFrameAtMs?: number;
  lastByteAtMs?: number;
  lastFrameAtMs?: number;
  terminalFrameAtMs?: number;
  terminalFrameType?: CodexStreamTerminalType;
  streamEndAtMs?: number;
  streamClose?: CodexStreamCloseKind;
  readerCancelMs?: number;
  readerCancelTimedOut?: boolean;
  serviceFinishedAtMs?: number;
  uiStateSettledAtMs?: number;
  uiFinishedAtMs?: number;
  uiInteractiveConfirmed?: boolean;
  uiFinishedFallbackReason?: UiFinishedFallbackReason;
  closeReason: CodexStreamCloseReason;
  keepaliveNegotiatedMs?: number;
  keepalivePings: number;
  frameCount: number;
  byteCount: number;
  httpStatus?: number;
}

export interface ServerStreamTelemetry {
  traceId: string;
  hop: Exclude<CodexStreamHop, 'client'>;
  route: CodexStreamRoute;
  phase?: CodexStreamPhase;
  requestStartMs: 0;
  headersAtMs?: number;
  firstByteAtMs?: number;
  firstFrameAtMs?: number;
  lastByteAtMs?: number;
  lastFrameAtMs?: number;
  terminalFrameAtMs?: number;
  terminalFrameType?: CodexStreamTerminalType;
  streamEndAtMs?: number;
  streamClose?: CodexStreamCloseKind;
  closeReason: CodexStreamCloseReason;
  keepaliveMs?: number;
  keepalivePings: number;
  chunkCount?: number;
  frameCount: number;
  byteCount: number;
  httpStatus?: number;
}

const TRACE_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const ALLOWED_PHASES = new Set<string>(['decision', 'progress', 'delivery']);
const ALLOWED_CLOSE_KINDS = new Set<string>([
  'eof',
  'client_close',
  'error',
  'aborted',
  'idle_timeout',
  'header_timeout',
  'total_timeout',
]);
const ALLOWED_TERMINAL_TYPES = new Set<string>([
  'result',
  'error',
  'finished',
  'completed',
  'duplicate',
  'apply',
]);
const ALLOWED_CLOSE_REASONS = new Set<string>([
  'terminal_frame',
  'eof',
  'empty_stream',
  'progress_only_eof',
  'truncated_line',
  'invalid_json',
  'read_error',
  'user_abort',
  'header_timeout',
  'read_idle_timeout',
  'total_timeout',
  'idle_probe_resolved',
  'idle_probe_failed',
  'http_error',
  'invalid_content_type',
  'upstream_error',
  'client_disconnect',
  'unknown',
]);

export function createCodexTraceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function sanitizeTraceId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return TRACE_ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function parseKeepaliveMsHeader(value: string | null | undefined): number | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
}

export function parseResumeCapabilityHeader(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim() === '1';
}

export function normalizeStreamRoute(route: unknown): CodexStreamRoute {
  if (typeof route !== 'string') return 'other';
  const cleaned = route.startsWith('/') ? route.slice(1) : route;
  return CODEX_STREAM_ROUTES.has(cleaned) ? (cleaned as CodexStreamRoute) : 'other';
}

export function roundMs(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.round(value));
}

/**
 * Creates a cancellable TimeoutError AbortSignal backed by setTimeout so
 * timers are deterministically released on completion and compatible with
 * fake-timer tests.
 */
export function createTimeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  const bounded = Math.max(0, ms);
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
  }, bounded);
  const nativeSignal = AbortSignal.timeout(bounded);
  return {
    signal: AbortSignal.any([controller.signal, nativeSignal]),
    clear: () => clearTimeout(timer),
  };
}

function nonNegativeInt(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

function optionalHttpStatus(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 100 || value > 599) return undefined;
  return value;
}

export function sanitizeClientStreamTelemetry(input: ClientStreamTelemetry): ClientStreamTelemetry {
  const out: ClientStreamTelemetry = {
    traceId: sanitizeTraceId(input.traceId) ?? createCodexTraceId(),
    hop: 'client',
    route: normalizeStreamRoute(input.route),
    requestStartMs: 0,
    closeReason: ALLOWED_CLOSE_REASONS.has(input.closeReason) ? input.closeReason : 'unknown',
    keepalivePings: nonNegativeInt(input.keepalivePings),
    frameCount: nonNegativeInt(input.frameCount),
    byteCount: nonNegativeInt(input.byteCount),
  };
  if (input.telemetryStage === 'service' || input.telemetryStage === 'ui') {
    out.telemetryStage = input.telemetryStage;
  }
  if (input.phase && ALLOWED_PHASES.has(input.phase)) out.phase = input.phase;
  const headersAtMs = roundMs(input.headersAtMs);
  if (headersAtMs !== undefined) out.headersAtMs = headersAtMs;
  const firstByteAtMs = roundMs(input.firstByteAtMs);
  if (firstByteAtMs !== undefined) out.firstByteAtMs = firstByteAtMs;
  const firstFrameAtMs = roundMs(input.firstFrameAtMs);
  if (firstFrameAtMs !== undefined) out.firstFrameAtMs = firstFrameAtMs;
  const lastByteAtMs = roundMs(input.lastByteAtMs);
  if (lastByteAtMs !== undefined) out.lastByteAtMs = lastByteAtMs;
  const lastFrameAtMs = roundMs(input.lastFrameAtMs);
  if (lastFrameAtMs !== undefined) out.lastFrameAtMs = lastFrameAtMs;
  const terminalFrameAtMs = roundMs(input.terminalFrameAtMs);
  if (terminalFrameAtMs !== undefined) out.terminalFrameAtMs = terminalFrameAtMs;
  if (input.terminalFrameType && ALLOWED_TERMINAL_TYPES.has(input.terminalFrameType)) {
    out.terminalFrameType = input.terminalFrameType;
  }
  const streamEndAtMs = roundMs(input.streamEndAtMs);
  if (streamEndAtMs !== undefined) out.streamEndAtMs = streamEndAtMs;
  if (input.streamClose && ALLOWED_CLOSE_KINDS.has(input.streamClose)) {
    out.streamClose = input.streamClose;
  }
  const readerCancelMs = roundMs(input.readerCancelMs);
  if (readerCancelMs !== undefined) out.readerCancelMs = readerCancelMs;
  if (typeof input.readerCancelTimedOut === 'boolean') out.readerCancelTimedOut = input.readerCancelTimedOut;
  const serviceFinishedAtMs = roundMs(input.serviceFinishedAtMs);
  if (serviceFinishedAtMs !== undefined) out.serviceFinishedAtMs = serviceFinishedAtMs;
  const uiStateSettledAtMs = roundMs(input.uiStateSettledAtMs);
  if (uiStateSettledAtMs !== undefined) out.uiStateSettledAtMs = uiStateSettledAtMs;
  const uiFinishedAtMs = roundMs(input.uiFinishedAtMs);
  if (uiFinishedAtMs !== undefined) out.uiFinishedAtMs = uiFinishedAtMs;
  if (typeof input.uiInteractiveConfirmed === 'boolean') {
    out.uiInteractiveConfirmed = input.uiInteractiveConfirmed;
  }
  if (input.uiFinishedFallbackReason === 'timeout_still_disabled') {
    out.uiFinishedFallbackReason = input.uiFinishedFallbackReason;
  }
  const keepaliveNegotiatedMs = roundMs(input.keepaliveNegotiatedMs);
  if (keepaliveNegotiatedMs !== undefined && keepaliveNegotiatedMs > 0) {
    out.keepaliveNegotiatedMs = keepaliveNegotiatedMs;
  }
  const httpStatus = optionalHttpStatus(input.httpStatus);
  if (httpStatus !== undefined) out.httpStatus = httpStatus;
  return out;
}

export function sanitizeServerStreamTelemetry(input: ServerStreamTelemetry): ServerStreamTelemetry {
  const hop = input.hop === 'gateway' || input.hop === 'relay' || input.hop === 'http' ? input.hop : 'http';
  const out: ServerStreamTelemetry = {
    traceId: sanitizeTraceId(input.traceId) ?? createCodexTraceId(),
    hop,
    route: normalizeStreamRoute(input.route),
    requestStartMs: 0,
    closeReason: ALLOWED_CLOSE_REASONS.has(input.closeReason) ? input.closeReason : 'unknown',
    keepalivePings: nonNegativeInt(input.keepalivePings),
    frameCount: nonNegativeInt(input.frameCount),
    byteCount: nonNegativeInt(input.byteCount),
  };
  if (input.phase && ALLOWED_PHASES.has(input.phase)) out.phase = input.phase;
  const headersAtMs = roundMs(input.headersAtMs);
  if (headersAtMs !== undefined) out.headersAtMs = headersAtMs;
  const firstByteAtMs = roundMs(input.firstByteAtMs);
  if (firstByteAtMs !== undefined) out.firstByteAtMs = firstByteAtMs;
  const firstFrameAtMs = roundMs(input.firstFrameAtMs);
  if (firstFrameAtMs !== undefined) out.firstFrameAtMs = firstFrameAtMs;
  const lastByteAtMs = roundMs(input.lastByteAtMs);
  if (lastByteAtMs !== undefined) out.lastByteAtMs = lastByteAtMs;
  const lastFrameAtMs = roundMs(input.lastFrameAtMs);
  if (lastFrameAtMs !== undefined) out.lastFrameAtMs = lastFrameAtMs;
  const terminalFrameAtMs = roundMs(input.terminalFrameAtMs);
  if (terminalFrameAtMs !== undefined) out.terminalFrameAtMs = terminalFrameAtMs;
  if (input.terminalFrameType && ALLOWED_TERMINAL_TYPES.has(input.terminalFrameType)) {
    out.terminalFrameType = input.terminalFrameType;
  }
  const streamEndAtMs = roundMs(input.streamEndAtMs);
  if (streamEndAtMs !== undefined) out.streamEndAtMs = streamEndAtMs;
  if (input.streamClose && ALLOWED_CLOSE_KINDS.has(input.streamClose)) {
    out.streamClose = input.streamClose;
  }
  const keepaliveMs = roundMs(input.keepaliveMs);
  if (keepaliveMs !== undefined && keepaliveMs > 0) out.keepaliveMs = keepaliveMs;
  if (input.chunkCount !== undefined) out.chunkCount = nonNegativeInt(input.chunkCount);
  const httpStatus = optionalHttpStatus(input.httpStatus);
  if (httpStatus !== undefined) out.httpStatus = httpStatus;
  return out;
}

/**
 * Checks whether a cached Bearer token is usable without waiting on an
 * in-flight refresh. Non-JWT opaque tokens are treated as valid; JWTs with a
 * numeric `exp` claim are rejected once within 5s of expiry so callers refresh.
 */
export function isCachedAccessTokenUsable(token: string | null | undefined, nowMs = Date.now()): boolean {
  if (typeof token !== 'string' || !token.trim()) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return true;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const decoded = typeof atob === 'function'
      ? atob(padded)
      : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(decoded) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000 > nowMs + 5_000;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Awaits a promise while racing against an AbortSignal, always cleaning up
 * the abort listener and swallowing late rejections if the signal wins.
 */
export function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(signal.reason ?? new DOMException('Request was aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      void promise.catch(() => {});
      reject(signal.reason ?? new DOMException('Request was aborted.', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
