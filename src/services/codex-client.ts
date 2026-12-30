import { createProgress } from './codex-progress';
import type { CodexAudition } from '../../shared/codex-audition';
import { codexSessionId } from '../../shared/codex-files';
import { findCandidateSound, formatScoreVoiceSound } from '../lib/conversation-sounds';
import { flushCodexRollbacks, pendingCodexRollback, removedCodexTurns } from './codex-rollback';
import { cloudCodex } from '../lib/codex-mode';
import { codexMaterials, playableAnswer } from './codex-materials';
import { withoutMusicPreviewLinks } from '../lib/music-preview-links';
import { type HummingWaveformEvent, type CodexActivity, type MusicStep, type ScoreEvent } from '../lib/codex-progress';
import { redactTraceSecrets } from '../lib/agent-trace';
import type { ConversationRequest, ConversationResult } from './llm';
import { isZh, t } from '../lib/i18n';
import type { ChatMessage } from '../hooks/useChat';
import {
  CODEX_KEEPALIVE_MS_HEADER,
  CODEX_TRACE_ID_HEADER,
  CODEX_TURN_TOTAL_BUDGET_MS,
  DETACHED_DRAIN_MAX_MS,
  HEADER_TIMEOUT_MS,
  READER_CANCEL_TIMEOUT_MS,
  READ_IDLE_TIMEOUT_MS,
  awaitWithSignal,
  createCodexTraceId,
  createTimeoutSignal,
  isCachedAccessTokenUsable,
  parseKeepaliveMsHeader,
} from '../../shared/codex-stream';
import { ClientStreamTracker, subscribeCodexStreamTelemetry } from './codex-stream-telemetry';
import {
  CodexClientError,
  CodexHttpError,
  CodexStreamError,
  CODEX_REASON_TO_NOTICE,
  isNoRetryError,
  localError,
  resolveCodexErrorReason,
  type CodexErrorReason,
  type CodexStreamErrorKind,
} from './codex-error';

export {
  CodexClientError,
  CodexHttpError,
  CodexStreamError,
  CODEX_REASON_TO_NOTICE,
  HEADER_TIMEOUT_MS,
  READER_CANCEL_TIMEOUT_MS,
  READ_IDLE_TIMEOUT_MS,
  isNoRetryError,
  localError,
  resolveCodexErrorReason,
  subscribeCodexStreamTelemetry,
  type CodexErrorReason,
  type CodexStreamErrorKind,
};

type Progress =
  | HummingWaveformEvent
  | ScoreEvent
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'started'; threadId: string; turnId: string }
  | { type: 'text'; delta: string }
  | CodexActivity
  | { type: 'validating' };
type Candidate = Pick<ConversationRequest['current'], 'intent' | 'scoreSource'> & {
  audition?: CodexAudition;
  layerNotes?: Record<string, string>;
  suggestions?: string[];
  type: 'candidate';
  changed: boolean;
  answer: string;
  code: string;
  token: string;
};
type Event =
  | import('../../shared/codex-research').ResearchEvent
  | { type: 'readMaterial'; token: string; tool: string; args: Record<string, unknown> }
  | { type: 'readHumming'; token: string; takes?: number[] }
  | Progress
  | Candidate
  | { type: 'error'; error: string; code?: string }
  | { type: 'completed'; messageId: string; changed: boolean; turnId: string; revisionId: string | null };
type Base = { code: string; revisionId: string | null; revisionIds?: string[] };
export type CodexResult = { audition?: CodexAudition; routed: ConversationResult; summary?: string; undo: () => Promise<void> };
class LegacyTurn extends Error {}

// The developer timeline is independent of the condensed music progress UI.
// Never include candidate tokens, binary payloads, or shell scripts.
function recordCodexEvent(trace: NonNullable<ConversationRequest['trace']>, event: Event) {
  if (event.type === 'text' || event.type === 'readHumming') return;
  if (event.type === 'activity') {
    const { kind, stage, id, exitCode, durationMs, error } = event;
    const failed = error !== undefined || (typeof exitCode === 'number' && exitCode !== 0);
    const command = event.command?.replace(/^.*?\s-[a-z]*c\s+['"]?/, '').trim();
    const executable = command?.match(/^[a-zA-Z0-9_./-]+/)?.[0].split('/').at(-1);
    const name = executable === 'nova' ? command?.match(/^nova(?: +[a-z-]+){0,2}/)?.[0] : executable;
    const status = stage === 'started' ? '开始' : failed ? '失败' : '完成';
    const safeError = typeof error === 'string' ? redactTraceSecrets(error) : error;
    trace({ from: 'tool', label: status + ' · ' + (name || kind), failed, durationMs: durationMs ?? undefined,
      data: { kind, stage, id, exitCode, error: safeError, files: event.files, command: name,
        picker: event.picker, resultChars: event.resultChars, reused: event.reused, candidates: event.candidates, adopted: event.adopted } });
    return;
  }
  if (event.type === 'error') {
    trace({ from: 'session', label: 'Codex Agent 服务失败', failed: true, data: { error: redactTraceSecrets(String(event.error)).slice(0, 2000) } });
    return;
  }
  if (event.type === 'candidate') {
    trace({ from: 'session', label: '待确认版本', data: { changed: event.changed, answer: event.answer } });
    return;
  }
  if (event.type === 'musicStep') {
    trace({ from: 'tool', label: event.action + (event.started ? ' · 开始' : ''), failed: event.action === 'failed', data: event });
    return;
  }
  if (event.type === 'research' || event.type === 'researchStatus' || event.type === 'readMaterial') return;
  const labels = { hummingWaveform: '哼唱波形分析', started: 'Codex Agent 开始', commentary: '执行说明', form: '曲式', scoreRead: '读取乐谱',
    scoreWritten: '写入乐谱', feedback: '试听反馈', draft: '草稿更新', validating: '校验作品', completed: '服务端确认' };
  trace({ from: 'session', label: labels[event.type], data: event.type === 'draft' ? { chars: event.code.length } : event });
}

export interface PostOptions {
  traceId?: string;
  tracker?: ClientStreamTracker;
  uiLanguage?: string;
  headerTimeoutMs?: number;
  userSignal?: AbortSignal;
  preferredToken?: string;
  onToken?: (token: string) => void;
}

export async function post(
  route: string,
  body: object,
  signal = AbortSignal.timeout(120000),
  trace?: ConversationRequest['trace'],
  options?: PostOptions,
) {
  const traceId = options?.traceId ?? options?.tracker?.traceId ?? createCodexTraceId();
  const headerTimeoutMs = options?.headerTimeoutMs ?? HEADER_TIMEOUT_MS;
  const owner = !cloudCodex && ['turn', 'router', 'run', 'run-control', 'run-status'].includes(route) && 'sessionId' in body && typeof body.sessionId === 'string'
    ? JSON.parse(body.sessionId)[0] : undefined;
  const resolveLocalToken = async (uid: string): Promise<string | null> => {
    const authBound = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
      ? createTimeoutSignal(headerTimeoutMs)
      : undefined;
    const authSignals = [signal, options?.userSignal, authBound?.signal].filter((s): s is AbortSignal => Boolean(s));
    try {
      const auth = await awaitWithSignal(
        import('./auth-service'),
        authSignals.length ? AbortSignal.any(authSignals) : undefined,
      );
      const fresh = await awaitWithSignal(
        auth.getAccessToken(uid),
        authSignals.length ? AbortSignal.any(authSignals) : undefined,
      );
      if (fresh) options?.onToken?.(fresh);
      return fresh;
    } catch (error) {
      if (options?.userSignal?.aborted) {
        options?.tracker?.markStreamClose('aborted', 'user_abort');
        throw createUserAbortError(options.userSignal.reason);
      }
      if (authBound?.signal.aborted && !signal.aborted) {
        options?.tracker?.markStreamClose('header_timeout', 'header_timeout');
        throw new CodexStreamError('header_timeout', {
          uiLanguage: options?.uiLanguage,
          traceId,
          reason: 'reply_timeout',
          uncertainOutcome: false,
        });
      }
      if (signal.aborted) {
        options?.tracker?.markStreamClose('total_timeout', 'total_timeout');
        throw new CodexStreamError('total_timeout', {
          uiLanguage: options?.uiLanguage,
          traceId,
          reason: 'reply_timeout',
          uncertainOutcome: true,
        });
      }
      throw error;
    } finally {
      authBound?.clear();
    }
  };
  let token: string | null = null;
  let usedPreferredToken = false;
  if (typeof owner === 'string' && owner.startsWith('user:')) {
    if (isCachedAccessTokenUsable(options?.preferredToken)) {
      token = options!.preferredToken!;
      usedPreferredToken = true;
    } else {
      token = await resolveLocalToken(owner.slice(5));
    }
  }
  let response: Response;
  if (cloudCodex) {
    try {
      response = await (await import('./cloud-codex')).cloudPost(route, body, signal, {
        traceId,
        headerTimeoutMs,
        uiLanguage: options?.uiLanguage,
        userSignal: options?.userSignal,
        preferredToken: options?.preferredToken,
        onToken: options?.onToken,
      });
    } catch (error) {
      if (options?.userSignal?.aborted) {
        options?.tracker?.markStreamClose('aborted', 'user_abort');
        throw createUserAbortError(options.userSignal.reason);
      }
      if (error instanceof CodexStreamError && error.streamKind === 'header_timeout') {
        options?.tracker?.markStreamClose('header_timeout', 'header_timeout');
      } else if (signal.aborted) {
        options?.tracker?.markStreamClose('total_timeout', 'total_timeout');
        throw new CodexStreamError('total_timeout', {
          uiLanguage: options?.uiLanguage,
          traceId,
          reason: 'reply_timeout',
          uncertainOutcome: true,
        });
      }
      throw error;
    }
  } else {
    const fetchLocal = async (activeToken: string | null): Promise<Response> => {
      const headerController = new AbortController();
      let headerTimedOut = false;
      const headerTimer = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
        ? setTimeout(() => {
          headerTimedOut = true;
          headerController.abort(new DOMException('Header timeout', 'TimeoutError'));
        }, headerTimeoutMs)
        : undefined;
      try {
        const fetchSignal = headerTimer !== undefined ? AbortSignal.any([signal, headerController.signal]) : signal;
        return await awaitWithSignal(
          fetch('/api/local/codex/' + route, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Nova-Client': 'studio',
              [CODEX_TRACE_ID_HEADER]: traceId,
              ...(activeToken && { Authorization: 'Bearer ' + activeToken }),
            },
            body: JSON.stringify(body),
            signal: fetchSignal,
          }),
          fetchSignal,
        );
      } catch (error) {
        if (options?.userSignal?.aborted) {
          options?.tracker?.markStreamClose('aborted', 'user_abort');
          throw createUserAbortError(options.userSignal.reason);
        }
        if (headerTimedOut && !signal.aborted) {
          options?.tracker?.markStreamClose('header_timeout', 'header_timeout');
          throw new CodexStreamError('header_timeout', {
            uiLanguage: options?.uiLanguage,
            traceId,
            reason: 'reply_timeout',
            uncertainOutcome: false,
          });
        }
        throw error;
      } finally {
        if (headerTimer !== undefined) clearTimeout(headerTimer);
      }
    };
    response = await fetchLocal(token);
    // If a cached preferred token was rejected with 401, fall back to a fresh token once.
    if (response.status === 401 && usedPreferredToken && typeof owner === 'string' && owner.startsWith('user:')) {
      usedPreferredToken = false;
      const refreshed = await resolveLocalToken(owner.slice(5));
      if (refreshed) response = await fetchLocal(refreshed);
    }
  }
  const keepaliveMs = parseKeepaliveMsHeader(response.headers?.get?.(CODEX_KEEPALIVE_MS_HEADER));
  options?.tracker?.markHeaders(response.status, keepaliveMs);
  if (!response.ok) {
    options?.tracker?.markStreamClose('error', 'http_error');
    const errorBodyBound = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
      ? createTimeoutSignal(headerTimeoutMs)
      : undefined;
    const errorBodySignals = [signal, options?.userSignal, errorBodyBound?.signal].filter(
      (s): s is AbortSignal => Boolean(s),
    );
    const errorBodySignal = errorBodySignals.length > 1
      ? AbortSignal.any(errorBodySignals)
      : errorBodySignals[0];
    let error: { error?: unknown; code?: unknown } | null = null;
    try {
      error = await awaitWithSignal(
        response.json().catch(() => null),
        errorBodySignal,
      ).catch(() => null) as { error?: unknown; code?: unknown } | null;
    } finally {
      errorBodyBound?.clear();
    }
    if (options?.userSignal?.aborted) {
      options?.tracker?.markStreamClose('aborted', 'user_abort');
      throw createUserAbortError(options.userSignal.reason);
    }
    if (route === 'turn' && 'rewind' in body && response.status === 400 && error?.error === '无效字段 revisionId')
      throw new LegacyTurn();
    const errorKind = resolveCodexErrorReason(error?.error, { status: response.status, code: error?.code });
    // Strict whitelist: never pass raw HTTP response bodies, echoed headers,
    // or free-form error strings into trace callbacks.
    trace?.({
      from: 'client',
      label: 'Codex Agent HTTP · ' + route,
      failed: true,
      data: {
        httpStatus: response.status,
        errorKind,
        closeReason: 'http_error',
      },
    });
    throw new CodexHttpError(response.status, error?.error, error?.code, options?.uiLanguage);
  }
  return response;
}

export function createUserAbortError(reason?: unknown): DOMException & { streamKind: 'user_abort'; noRetry: true } {
  const err = reason instanceof DOMException && reason.name === 'AbortError'
    ? reason
    : new DOMException('Request was aborted.', 'AbortError');
  return Object.assign(err, { streamKind: 'user_abort' as const, noRetry: true as const });
}

export function cancelReaderBounded(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs = READER_CANCEL_TIMEOUT_MS,
): Promise<{ durationMs: number; timedOut: boolean; rejected: boolean }> {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  return new Promise(resolve => {
    const finish = (timedOut: boolean, rejected: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({
        durationMs: Math.max(0, Math.round(performance.now() - start)),
        timedOut,
        rejected,
      });
    };
    timer = setTimeout(() => finish(true, false), Math.max(0, timeoutMs));
    try {
      Promise.resolve(reader.cancel()).then(
        () => finish(false, false),
        () => finish(false, true),
      );
    } catch {
      finish(false, true);
    }
  });
}

export interface ReadEventsOptions {
  traceId?: string;
  tracker?: ClientStreamTracker;
  uiLanguage?: string;
  userSignal?: AbortSignal;
  totalSignal?: AbortSignal;
  cancelTimeoutMs?: number;
  readIdleTimeoutMs?: number;
  keepStreamOpenOnUncertain?: boolean;
  detachedDrainMaxMs?: number;
  onReadIdle?: (probeSignal: AbortSignal) => Promise<'continue' | 'stop'>;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b;
  if (b.byteLength === 0) return a;
  const merged = new Uint8Array(a.byteLength + b.byteLength);
  merged.set(a, 0);
  merged.set(b, a.byteLength);
  return merged;
}

function isAsciiWhitespaceOnly(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b !== 0x20 && b !== 0x09 && b !== 0x0d && b !== 0x0a) return false;
  }
  return true;
}

function detachReaderWithoutCancel(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null,
  options?: { maxMs?: number; cancelTimeoutMs?: number },
) {
  // Keep the underlying HTTP connection open when exiting on an uncertain
  // outcome (e.g. probe timeout or total budget exhaustion) so we never send a
  // TCP FIN/RST that triggers a server-side disconnect abort. Passively drain
  // and immediately discard each chunk in O(1) memory until natural server EOF
  // — NEVER cancel on byte volume during active server work. Only enforce a
  // zombie-socket lifetime backstop strictly beyond the server/client max run
  // lifetime (20m) so permanently stalled connections without EOF still free.
  const maxMs = options?.maxMs ?? DETACHED_DRAIN_MAX_MS;
  const cancelTimeoutMs = options?.cancelTimeoutMs ?? READER_CANCEL_TIMEOUT_MS;
  void (async () => {
    let closedByBackstop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopAndCancel = () => {
      if (closedByBackstop) return;
      closedByBackstop = true;
      void cancelReaderBounded(reader, cancelTimeoutMs);
    };
    if (maxMs > 0 && Number.isFinite(maxMs)) {
      timer = setTimeout(stopAndCancel, maxMs);
      (timer as { unref?: () => void }).unref?.();
    }
    try {
      let next: Promise<ReadableStreamReadResult<Uint8Array>> | null = pendingRead ?? reader.read();
      while (!closedByBackstop && next) {
        const { done } = await next;
        next = null;
        if (done || closedByBackstop) break;
        next = reader.read();
      }
    } catch {
      // Ignore late transport errors on detached streams.
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      try {
        reader.releaseLock();
      } catch {
        // Ignore if lock was already released.
      }
    }
  })();
}

type SignalRaceOutcome =
  | { kind: 'read'; result: ReadableStreamReadResult<Uint8Array> }
  | { kind: 'read_error'; error: unknown }
  | { kind: 'abort' }
  | { kind: 'idle' };

function waitForReadOrTimeout(
  pendingRead: Promise<ReadableStreamReadResult<Uint8Array>>,
  signals: AbortSignal[],
  idleMs?: number,
): Promise<SignalRaceOutcome> {
  return new Promise(resolve => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: SignalRaceOutcome) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      for (const sig of signals) sig.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => finish({ kind: 'abort' });
    for (const sig of signals) {
      if (sig.aborted) {
        finish({ kind: 'abort' });
        return;
      }
      sig.addEventListener('abort', onAbort, { once: true });
    }
    if (idleMs !== undefined) {
      timer = setTimeout(() => finish({ kind: 'idle' }), Math.max(0, idleMs));
    }
    pendingRead.then(
      result => finish({ kind: 'read', result }),
      error => finish({ kind: 'read_error', error }),
    );
  });
}

type ProbeRaceOutcome =
  | { kind: 'read'; result: ReadableStreamReadResult<Uint8Array> }
  | { kind: 'read_error'; error: unknown }
  | { kind: 'abort' }
  | { kind: 'probe'; action: 'continue' | 'stop' }
  | { kind: 'probe_error'; error: unknown };

function raceReadWithProbe(
  pendingRead: Promise<ReadableStreamReadResult<Uint8Array>>,
  probePromise: Promise<'continue' | 'stop'>,
  signals: AbortSignal[],
): Promise<ProbeRaceOutcome> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (outcome: ProbeRaceOutcome) => {
      if (settled) return;
      settled = true;
      for (const sig of signals) sig.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => finish({ kind: 'abort' });
    for (const sig of signals) {
      if (sig.aborted) {
        finish({ kind: 'abort' });
        return;
      }
      sig.addEventListener('abort', onAbort, { once: true });
    }
    pendingRead.then(
      result => finish({ kind: 'read', result }),
      error => finish({ kind: 'read_error', error }),
    );
    probePromise.then(
      action => finish({ kind: 'probe', action }),
      error => finish({ kind: 'probe_error', error }),
    );
  });
}

export async function* readEvents<T = Event>(response: Response, options?: ReadEventsOptions) {
  const tracker = options?.tracker;
  const traceId = options?.traceId ?? tracker?.traceId;
  const uiLanguage = options?.uiLanguage;
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    tracker?.markStreamClose('error', 'invalid_content_type');
    throw new CodexClientError('service_unavailable', { uiLanguage });
  }
  const negotiatedKeepaliveMs = parseKeepaliveMsHeader(response.headers.get(CODEX_KEEPALIVE_MS_HEADER));
  tracker?.markHeaders(response.status, negotiatedKeepaliveMs);
  // Capability gating: enable short read-idle timeout ONLY when server declared a valid positive X-Codex-Keepalive-Ms.
  const idleTimeoutMs = negotiatedKeepaliveMs !== undefined
    ? (options?.readIdleTimeoutMs ?? READ_IDLE_TIMEOUT_MS)
    : undefined;
  const signals = [options?.userSignal, options?.totalSignal].filter((s): s is AbortSignal => Boolean(s));
  const reader = response.body.getReader();
  const lineDecoder = new TextDecoder('utf-8', { fatal: true });
  let pendingBytes: Uint8Array = new Uint8Array(0);
  let reachedEof = false;
  let failed = false;
  let probeStopped = false;
  let detachStream = false;
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;

  const throwForSignalOrReadError = (): never => {
    failed = true;
    if (options?.userSignal?.aborted) {
      tracker?.markStreamClose('aborted', 'user_abort');
      throw createUserAbortError(options.userSignal.reason);
    }
    if (options?.totalSignal?.aborted) {
      if (options?.keepStreamOpenOnUncertain) detachStream = true;
      tracker?.markStreamClose('total_timeout', 'total_timeout');
      throw new CodexStreamError('total_timeout', {
        uiLanguage,
        traceId,
        reason: 'reply_timeout',
        uncertainOutcome: true,
      });
    }
    tracker?.markStreamClose('error', 'read_error');
    throw new CodexStreamError('read_error', { uiLanguage, traceId, uncertainOutcome: true });
  };

  try {
    outer: while (true) {
      // Read-idle timer runs ONLY while actively awaiting bytes from the stream.
      // It is paused automatically while suspended at `yield` during consumer local work.
      let idleDeadlineAt = idleTimeoutMs !== undefined ? performance.now() + idleTimeoutMs : undefined;
      let chunk: ReadableStreamReadResult<Uint8Array> | undefined;

      while (!chunk) {
        if (options?.userSignal?.aborted || options?.totalSignal?.aborted) {
          throwForSignalOrReadError();
        }
        const currentRead = (pendingRead ??= reader.read());
        const waitMs = idleDeadlineAt !== undefined ? Math.max(0, idleDeadlineAt - performance.now()) : undefined;
        const outcome = await waitForReadOrTimeout(currentRead, signals, waitMs);

        if (outcome.kind === 'read') {
          pendingRead = null;
          const { value, done } = outcome.result;
          if (done || (value && value.byteLength > 0)) {
            chunk = outcome.result;
            break;
          }
          // Zero-byte non-EOF chunk does NOT reset the read-idle timer.
          continue;
        }
        if (outcome.kind === 'read_error' || outcome.kind === 'abort') {
          if (outcome.kind === 'read_error') pendingRead = null;
          throwForSignalOrReadError();
        }
        // outcome.kind === 'idle'
        if (!options?.onReadIdle) {
          failed = true;
          tracker?.markStreamClose('idle_timeout', 'read_idle_timeout');
          throw new CodexStreamError('read_idle_timeout', {
            uiLanguage,
            traceId,
            uncertainOutcome: true,
          });
        }
        // Service Run red line: keep original stream and pendingRead OPEN while probing /run-status.
        const probeController = new AbortController();
        const probePromise = options.onReadIdle(probeController.signal);
        let probeResolved = false;
        while (!probeResolved) {
          const probeRead = (pendingRead ??= reader.read());
          const raced = await raceReadWithProbe(probeRead, probePromise, signals);
          if (raced.kind === 'read') {
            pendingRead = null;
            const { value, done } = raced.result;
            if (!done && (!value || value.byteLength === 0)) {
              // Strictly ignore synthetic 0-byte non-EOF chunks; never cancel the in-flight probe.
              continue;
            }
            // Genuine non-empty bytes (or EOF) recovered during probe: abort & discard stale probe result!
            probeController.abort();
            void probePromise.catch(() => {});
            chunk = raced.result;
            probeResolved = true;
            break;
          }
          if (raced.kind === 'read_error' || raced.kind === 'abort') {
            probeController.abort();
            void probePromise.catch(() => {});
            if (raced.kind === 'read_error') pendingRead = null;
            throwForSignalOrReadError();
          }
          if (raced.kind === 'probe') {
            probeResolved = true;
            if (raced.action === 'continue') {
              // Server is still running: keep stream open and reset next idle probe to full 35s.
              idleDeadlineAt = idleTimeoutMs !== undefined ? performance.now() + idleTimeoutMs : undefined;
              break;
            }
            // Probe resolved a terminal state on server: close stream cleanly without sending cancel.
            probeStopped = true;
            tracker?.markStreamClose('client_close', 'idle_probe_resolved');
            break outer;
          }
          if (raced.kind === 'probe_error') {
            probeResolved = true;
            failed = true;
            if (options?.keepStreamOpenOnUncertain && (raced.error as { keepStreamOpen?: unknown })?.keepStreamOpen === true) {
              detachStream = true;
            }
            tracker?.markStreamClose('idle_timeout', 'idle_probe_failed');
            throw raced.error;
          }
        }
      }

      const { value, done } = chunk;
      if (value && value.byteLength > 0) {
        tracker?.markBytes(value.byteLength);
        pendingBytes = concatBytes(pendingBytes, value);
      }
      // Split complete NDJSON lines at raw 0x0a ('\n') byte boundaries BEFORE
      // fatal UTF-8 decoding so trailing corrupt bytes after a complete valid
      // terminal frame in the same chunk cannot poison the valid frame.
      let lineStart = 0;
      while (lineStart < pendingBytes.byteLength) {
        const nlIndex = pendingBytes.indexOf(0x0a, lineStart);
        if (nlIndex < 0) break;
        const lineEnd = nlIndex > lineStart && pendingBytes[nlIndex - 1] === 0x0d ? nlIndex - 1 : nlIndex;
        const lineBytes = pendingBytes.subarray(lineStart, lineEnd);
        lineStart = nlIndex + 1;
        if (isAsciiWhitespaceOnly(lineBytes)) {
          tracker?.markKeepalivePing();
          continue;
        }
        let decoded: string;
        try {
          decoded = lineDecoder.decode(lineBytes);
        } catch {
          failed = true;
          tracker?.markStreamClose('error', 'read_error');
          throw new CodexStreamError('read_error', { uiLanguage, traceId, uncertainOutcome: true });
        }
        let parsed: T;
        try {
          parsed = JSON.parse(decoded.trim()) as T;
        } catch {
          failed = true;
          tracker?.markStreamClose('error', 'invalid_json');
          throw new CodexStreamError('invalid_json', { uiLanguage, traceId, uncertainOutcome: true });
        }
        tracker?.markFrame();
        yield parsed;
      }
      if (lineStart > 0) {
        pendingBytes = lineStart >= pendingBytes.byteLength
          ? new Uint8Array(0)
          : pendingBytes.slice(lineStart);
      }
      if (done) {
        reachedEof = true;
        break;
      }
    }
    if (!probeStopped && pendingBytes.byteLength > 0 && !isAsciiWhitespaceOnly(pendingBytes)) {
      let decoded: string;
      try {
        decoded = lineDecoder.decode(pendingBytes);
      } catch {
        failed = true;
        tracker?.markStreamClose('error', 'read_error');
        throw new CodexStreamError('read_error', { uiLanguage, traceId, uncertainOutcome: true });
      }
      const trailing = decoded.trim();
      if (trailing) {
        let parsed: T;
        try {
          parsed = JSON.parse(trailing) as T;
        } catch {
          failed = true;
          tracker?.markStreamClose('eof', 'truncated_line');
          throw new CodexStreamError('truncated_line', { uiLanguage, traceId, uncertainOutcome: true });
        }
        tracker?.markFrame();
        yield parsed;
      }
    }
  } finally {
    if (detachStream && !reachedEof && !options?.userSignal?.aborted) {
      detachReaderWithoutCancel(reader, pendingRead, {
        maxMs: options?.detachedDrainMaxMs,
        cancelTimeoutMs: options?.cancelTimeoutMs,
      });
    } else if (reachedEof) {
      if (pendingRead) void pendingRead.catch(() => {});
      if (!failed) tracker?.markStreamClose('eof', 'eof');
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader lock was already released.
      }
    } else {
      if (pendingRead) void pendingRead.catch(() => {});
      if (!failed && !probeStopped) {
        if (options?.userSignal?.aborted) {
          tracker?.markStreamClose('aborted', 'user_abort');
        } else {
          tracker?.markStreamClose('client_close', 'terminal_frame');
        }
      }
      const cancelled = await cancelReaderBounded(reader, options?.cancelTimeoutMs ?? READER_CANCEL_TIMEOUT_MS);
      tracker?.markReaderCancel(cancelled.durationMs, cancelled.timedOut);
    }
  }
}

// Only a confirmed turn can skip status. The service still compares both IDs
// under its session lock, including when a resend reused the message ID.
const confirmedHeads = new Map<string, { messageId: string; turnId: string }>();

export function forgetConfirmedHead(sessionId: string) {
  confirmedHeads.delete(sessionId);
}

async function rewind(sessionId: string, messageId: string, latestMessageId: string, latestTurnId: string, removedTurns?: string[]) {
  confirmedHeads.delete(sessionId);
  const timeout = createTimeoutSignal(120_000);
  try {
    const response = await post('rewind', { sessionId, messageId, latestMessageId, latestTurnId, removedTurns }, timeout.signal);
    return (await awaitWithSignal(response.json(), timeout.signal)) as { code: string };
  } finally {
    timeout.clear();
  }
}

export async function rewindCodex(
  owner: string,
  id: string,
  messages: ChatMessage[],
  target: string,
  stillCurrent = () => true,
) {
  const index = messages.findIndex((m) => m.id === target);
  if (index < 0) return;
  await flushCodexRollbacks(owner, id);
  const removed = messages.slice(index).filter(m => m.role === 'user').map(m => m.id);
  return rewindRemovedTurns(owner, id, removed, stillCurrent, removedCodexTurns(messages.slice(index)));
}

export async function rewindRemovedTurns(owner: string, id: string, messageIds: string[], stillCurrent = () => true, removedTurns?: string[]) {
  const target = messageIds[0];
  if (!target) return;
  const sessionId = codexSessionId(owner, id);
  const head = confirmedHeads.get(sessionId);
  if (!stillCurrent()) throw new CodexClientError('revision_stale');
  if (head?.messageId === target) {
    return (await rewind(sessionId, target, target, head.turnId, removedTurns)).code;
  }
  const statusTimeout = createTimeoutSignal(120_000);
  let status: {
    messageIds: string[];
    latest: { messageId: string; turnId: string } | null;
  };
  try {
    const statusResponse = await post('status', { sessionId }, statusTimeout.signal);
    status = (await awaitWithSignal(statusResponse.json(), statusTimeout.signal)) as typeof status;
  } finally {
    statusTimeout.clear();
  }
  if (!status.latest) return;
  const removed = new Set(messageIds);
  const first = status.messageIds.find((mid) => removed.has(mid));
  if (!first) return;
  if (!removed.has(status.latest.messageId)) throw new CodexClientError('updated_in_another_tab');
  if (!stillCurrent()) throw new CodexClientError('revision_stale');
  const result = await rewind(sessionId, first, status.latest.messageId, status.latest.turnId, removedTurns);
  // An earlier non-Codex or cancelled message may be the actual rollback target.
  return first === target ? result.code : undefined;
}

export async function runCodexTurn(
  request: ConversationRequest,
  base: Base & { sessionTitle?: string },
  canAccept: () => boolean,
  sessionBrief?: string,
  readHumming?: (takes?: number[]) => Promise<string>,
  sessionMode: 'compose' | 'audition' = 'compose',
  selectedId?: string,
): Promise<CodexResult> {
  const { ref, signal } = request;
  const uiLanguage = request.uiLanguage ?? (isZh() ? 'zh' : 'en');
  const isChinese = uiLanguage === 'zh';
  const ids = { sessionId: codexSessionId(request.ownerKey, ref.sessionId), messageId: ref.messageId };
  signal.throwIfAborted();
  const owner = request.ownerKey ?? 'guest';
  const [pending, media] = await Promise.all([
    pendingCodexRollback(owner, ref.sessionId, signal),
    codexMaterials(readHumming ? { ...request, humming: undefined } : request),
  ]);
  signal.throwIfAborted();
  const input = {
    ...media,
    ...(request.codexResearch && { researchScope: request.codexResearch.scope, web: request.codexResearch.scope.web }),
    ...(readHumming && { hummingReader: true }),
    sessionBrief,
    ...(sessionMode === 'audition' && { sessionMode }),
    ...(selectedId && { selectedId }),
    ...ids,
    ...base,
    sessionTitle: base.sessionTitle?.trim().slice(0, 100) || undefined,
    locale: uiLanguage,
    intent: request.current?.intent,
    scoreSource: request.current?.scoreSource,
    webTurnId: ref.turnId,
    text: sessionBrief ? request.text : [request.text, request.moodContext].filter(Boolean).join('\n\n'),
  };
  const controller = new AbortController();
  let nativeId: string | undefined;
  let streamReady = false;
  let inspected = false;
  const cancel = () => void post('cancel', { ...ids, webTurnId: ref.turnId }).catch(() => controller.abort());
  let stopped = false,
    stale = false,
    candidate: Candidate | undefined,
    accepted = false,
    completed = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    timeout = setTimeout(() => controller.abort(), 30000);
    if (streamReady) cancel();
  };
  signal.addEventListener('abort', stop, { once: true });
  const progress = createProgress(request, base, Boolean(sessionBrief), sessionMode === 'audition', isChinese);
  if (!sessionBrief) request.onProgress?.({ kind: 'router_stage', stage: media.recordings.length ? 'humming' : media.images.length ? 'image' : 'routing' });
  const tracker = new ClientStreamTracker({ route: 'turn', turnId: ref.turnId });
  const totalBudget = createTimeoutSignal(CODEX_TURN_TOTAL_BUDGET_MS);
  let hadProgress = false;
  try {
    const streamSignal = AbortSignal.any([controller.signal, totalBudget.signal]);
    const head = confirmedHeads.get(ids.sessionId);
    const rollback = pending && {
      messageIds: pending.messageIds, removedTurns: pending.removedTurns,
      latestTurnId: head && pending.messageIds.includes(head.messageId) ? head.turnId : undefined,
      revisionId: base.revisionId,
    };
    // Nest the revision so an older sandbox rejects the request before it
    // can silently start a turn without applying the rewind.
    let stream: Response;
    try {
      stream = await post('turn', rollback ? { ...input, revisionId: undefined, rewind: rollback } : input, streamSignal, request.trace, { tracker, uiLanguage, userSignal: signal });
    } catch (error) {
      if (!(error instanceof LegacyTurn)) throw error;
      signal.throwIfAborted();
      await flushCodexRollbacks(owner, ref.sessionId);
      signal.throwIfAborted();
      stream = await post('turn', input, streamSignal, request.trace, { tracker, uiLanguage, userSignal: signal });
    }
    streamReady = true;
    if (stopped) cancel();
    for await (const event of readEvents(stream, { tracker, uiLanguage, userSignal: signal, totalSignal: streamSignal })) {
      if (event.type !== 'error' && event.type !== 'completed') hadProgress = true;
      if (event.type === 'research' || event.type === 'researchStatus') {
        request.codexResearch?.receive(event, 'session');
        continue;
      }
      if (event.type === 'readMaterial') {
        const reader = request.codexResearch?.reader;
        if (!reader || candidate || !event.token || !['readResearch', 'readWebPage', 'readImage'].includes(event.tool))
          throw new CodexClientError('service_unavailable', { uiLanguage });
        const reply = await reader(event.tool, event.args).then(result => ({ result }), () => ({
          failed: 'yes', result: t('codexMaterialUnavailable', uiLanguage),
        }));
        signal.throwIfAborted();
        await post('humming', { ...ids, token: event.token, ...reply }, streamSignal, request.trace);
        continue;
      }
      if (event.type === 'readHumming') {
        if (!readHumming || candidate || !event.token) throw new CodexClientError('service_unavailable', { uiLanguage });
        signal.throwIfAborted();
        const reply = await readHumming(event.takes).then(result => ({ result }), (error: unknown) => {
          // Only forward known reader errors. Provider diagnostics stay in the local trace.
          const reason = error instanceof Error ? error.message : '';
          const result = /^(No take #|This message has no hummed takes|The recording is no longer on this device)/.test(reason)
            ? reason.slice(0, 1000) : t('codexHummingFailed', uiLanguage);
          return { failed: 'yes', result };
        });
        signal.throwIfAborted();
        await post('humming', { ...ids, token: event.token, ...reply }, AbortSignal.any([signal, streamSignal]), request.trace);
        continue;
      }
      if (request.trace) recordCodexEvent(request.trace, event);
      if (event.type === 'started') {
        if (!nativeId && pending) {
          pending.acknowledge();
          confirmedHeads.delete(ids.sessionId);
        }
        nativeId = event.turnId;
      }
      if (event.type === 'error') {
        totalBudget.clear();
        tracker.markTerminalFrame('error');
        tracker.setCloseReason('terminal_frame');
        throw localError(event.error, event.code, uiLanguage);
      }
      if (event.type === 'candidate') {
        if (candidate || !nativeId) throw new CodexClientError('service_unavailable', { uiLanguage });
        if (sessionMode === 'audition' && (event.changed || event.code !== base.code || !event.audition)) {
          stop();
          throw new CodexClientError('service_unavailable', { uiLanguage });
        }
        candidate = { ...event, answer: await playableAnswer(withoutMusicPreviewLinks(event.answer)) };
        if (sessionMode === 'audition' && candidate.audition) {
          const checked = await Promise.all(candidate.audition.candidates.map(async pick => {
            const sound = await findCandidateSound(pick.variantId).catch(() => undefined);
            return sound && formatScoreVoiceSound(sound) === pick.sound ? pick : undefined;
          }));
          const candidates = checked.filter(pick => pick !== undefined);
          candidate.audition = { candidates, status: candidates.length ? 'ready'
            : checked.length ? 'unavailable' : candidate.audition.status };
        }
        if (stopped || !canAccept()) {
          stale = true;
          stop();
          continue;
        }
        progress(candidate);
        await post('accept', { ...ids, code: base.code, revisionId: base.revisionId, token: event.token }, undefined, request.trace);
        accepted = true;
        continue;
      }
      if (event.type === 'completed') {
        totalBudget.clear();
        tracker.markTerminalFrame('completed');
        tracker.setCloseReason('terminal_frame');
        if (
          !candidate ||
          !accepted ||
          event.turnId !== nativeId ||
          event.messageId !== ref.messageId ||
          event.changed !== candidate.changed ||
          event.revisionId !== (event.changed ? 'rev-' + ref.turnId : base.revisionId)
        )
          throw new CodexClientError('service_unavailable', { uiLanguage });
        completed = true;
        const undo = async () => {
          await rewind(ids.sessionId, ids.messageId, ids.messageId, event.turnId, [ref.turnId]);
        };
        const { answer, code, changed } = candidate;
        if (!canAccept() || signal.aborted) {
          await undo();
          throw new CodexClientError('revision_stale', { uiLanguage });
        }
        confirmedHeads.delete(ids.sessionId);
        if (confirmedHeads.size >= 64) confirmedHeads.delete(confirmedHeads.keys().next().value!);
        confirmedHeads.set(ids.sessionId, { messageId: ids.messageId, turnId: event.turnId });
        const { intent, scoreSource, layerNotes, suggestions } = candidate;
        if (!changed) {
          if (!sessionBrief) {
            request.onProgress?.({ kind: 'router_stage', stage: 'reply' });
            request.onProgress?.({ kind: 'router_reply_complete', text: answer });
          }
          return {
            undo,
            ...(candidate.audition && { audition: candidate.audition }),
            routed: {
              kind: 'reply',
              route: inspected ? 'inspect' : 'reply',
              text: answer || t('agentRouterNoChange', uiLanguage),
              ...(!answer ? { systemNotice: 'agentRouterNoChange' as const } : {}),
            },
          };
        }
        return {
          undo,
          summary: answer,
          routed: {
            kind: 'execute',
            created: !base.code.trim(),
            status: 'candidate',
            result: { code, intent, scoreSource, layerNotes, suggestions, iterations: 1, committed: true, terminationReason: 'committed' },
          },
        };
      }
      if (event.type === 'scoreRead' || (event.type === 'musicStep' && (event.action === 'inspect' || event.action === 'piece'))) inspected = true;
      if (!stopped) progress(event);
    }
    const kind = hadProgress ? 'progress_only_eof' : 'empty_stream';
    tracker.setCloseReason(kind);
    throw new CodexStreamError(kind, { uiLanguage, traceId: tracker.traceId, uncertainOutcome: true });
  } catch (error) {
    if (!completed && !stale && candidate && nativeId) {
      if (!accepted) stop();
      // An accept can reach the service even if either response gets lost.
      // Compare the native turn as a resend can reuse the same message ID.
      for (let attempt = 0; ; attempt++) {
        const statusTimeout = createTimeoutSignal(35_000);
        try {
          const statusResponse = await post('status', { sessionId: ids.sessionId }, statusTimeout.signal);
          const { latest } = (await awaitWithSignal(statusResponse.json(), statusTimeout.signal)) as {
            latest?: { turnId?: string; messageId?: string } | null;
          };
          if (latest?.turnId === nativeId && latest.messageId === ids.messageId)
            await rewind(ids.sessionId, ids.messageId, ids.messageId, nativeId, [ref.turnId]);
          break;
        } catch (recovery) {
          if (
            attempt >= 4 ||
            !(recovery instanceof CodexClientError) ||
            recovery.reason !== 'busy'
          )
            throw new CodexClientError('updated_in_another_tab', { uiLanguage });
          await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        } finally {
          statusTimeout.clear();
        }
      }
      // Clean rollback/status check confirmed no silent commit remained.
      if (error instanceof CodexStreamError && (error.streamKind === 'progress_only_eof' || error.streamKind === 'empty_stream')) {
        throw new CodexClientError('service_unavailable', { uiLanguage });
      }
    }
    if (stale) throw new CodexClientError('revision_stale', { uiLanguage });
    if (error instanceof TypeError) throw new CodexClientError('service_unavailable', { uiLanguage });
    throw error;
  } finally {
    totalBudget.clear();
    tracker.finish();
    if (sessionMode !== 'audition') request.onProgress?.({ kind: 'code_draft' });
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
