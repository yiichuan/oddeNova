import type { RunFrame, RunIds, RunState, RunStreamControlFrame } from '../../shared/codex-run';
import {
  CODEX_RESUME_HEADER,
  CODEX_RUN_TOTAL_BUDGET_MS,
  DISCONNECT_GRACE_MS,
  RUN_STATUS_PROBE_TIMEOUT_MS,
  awaitWithSignal,
  createTimeoutSignal,
  parseResumeCapabilityHeader,
} from '../../shared/codex-stream';
import { post, readEvents } from './codex-client';

const RECOVERY_STORAGE_PREFIX = 'oddenova:codex-run-recovery:';
const RECOVERY_TTL_MS = CODEX_RUN_TOTAL_BUDGET_MS + DISCONNECT_GRACE_MS;

export interface StoredRunRecovery {
  ids: RunIds;
  ownerKey: string;
  resumeToken?: string;
  lastSeq: number;
  resumeSupported: boolean;
  startedAt: number;
  updatedAt: number;
}

function recoveryKey(sessionId: string): string {
  return RECOVERY_STORAGE_PREFIX + sessionId;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function saveRunRecovery(record: StoredRunRecovery): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(recoveryKey(record.ids.sessionId), JSON.stringify(record));
  } catch {
    // Storage quota/privacy mode failures must never block run execution.
  }
}

export function updateRunRecoverySeq(sessionId: string, webTurnId: string, lastSeq: number): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(recoveryKey(sessionId));
    if (!raw) return;
    const parsed = JSON.parse(raw) as StoredRunRecovery;
    if (parsed.ids?.webTurnId !== webTurnId) return;
    if (typeof parsed.lastSeq === 'number' && lastSeq <= parsed.lastSeq) return;
    parsed.lastSeq = lastSeq;
    parsed.updatedAt = Date.now();
    storage.setItem(recoveryKey(sessionId), JSON.stringify(parsed));
  } catch {
    // Ignore corrupt or unavailable localStorage.
  }
}

export function readRunRecovery(sessionId: string, ownerKey: string, now = Date.now()): StoredRunRecovery | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(recoveryKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRunRecovery>;
    if (
      !parsed
      || typeof parsed.ownerKey !== 'string'
      || parsed.ownerKey !== ownerKey
      || !parsed.ids
      || parsed.ids.sessionId !== sessionId
      || typeof parsed.ids.messageId !== 'string'
      || typeof parsed.ids.webTurnId !== 'string'
      || typeof parsed.lastSeq !== 'number'
      || !Number.isInteger(parsed.lastSeq)
      || parsed.lastSeq < 0
    ) {
      return null;
    }
    const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0;
    if (now - updatedAt > RECOVERY_TTL_MS) {
      storage.removeItem(recoveryKey(sessionId));
      return null;
    }
    return {
      ids: parsed.ids,
      ownerKey: parsed.ownerKey,
      ...(typeof parsed.resumeToken === 'string' && parsed.resumeToken ? { resumeToken: parsed.resumeToken } : {}),
      lastSeq: parsed.lastSeq,
      resumeSupported: Boolean(parsed.resumeSupported),
      startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : updatedAt,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function clearRunRecovery(sessionId: string, webTurnId?: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (webTurnId) {
      const raw = storage.getItem(recoveryKey(sessionId));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredRunRecovery>;
        if (parsed.ids?.webTurnId && parsed.ids.webTurnId !== webTurnId) return;
      }
    }
    storage.removeItem(recoveryKey(sessionId));
  } catch {
    // Ignore unavailable localStorage.
  }
}

// Tracks sessions currently recovering an active or interrupted Service Run so
// same-session sends are intercepted cleanly (preserving draft + showing
// codexBusy) without affecting any other session.
const recoveringSessions = new Map<string, number>();
const recoveryListeners = new Set<() => void>();

function notifyRecoveryListeners() {
  for (const listener of Array.from(recoveryListeners)) {
    try {
      listener();
    } catch {
      // Never break recovery teardown.
    }
  }
}

export function beginSessionRecovery(sessionId: string): void {
  recoveringSessions.set(sessionId, (recoveringSessions.get(sessionId) ?? 0) + 1);
  notifyRecoveryListeners();
}

export function endSessionRecovery(sessionId: string): void {
  const current = recoveringSessions.get(sessionId) ?? 0;
  if (current <= 1) recoveringSessions.delete(sessionId);
  else recoveringSessions.set(sessionId, current - 1);
  notifyRecoveryListeners();
}

export function isSessionRecovering(sessionId: string): boolean {
  return (recoveringSessions.get(sessionId) ?? 0) > 0;
}

export function subscribeSessionRecovery(listener: () => void): () => void {
  recoveryListeners.add(listener);
  return () => {
    recoveryListeners.delete(listener);
  };
}

export type SessionRecoveryResult =
  | { status: 'finished'; state: RunState }
  | { status: 'candidate'; state: RunState }
  | { status: 'interrupted'; state?: RunState }
  | { status: 'stopped'; localStopped: true; serverCancelConfirmed: boolean }
  | { status: 'detached' }
  | { status: 'unconfirmed'; state?: RunState }
  | { status: 'unknown' };

async function sendExplicitCancel(
  ids: RunIds,
  uiLanguage?: string,
  preferredToken?: string,
): Promise<{ localStopped: true; serverCancelConfirmed: boolean }> {
  const budget = createTimeoutSignal(5_000);
  try {
    const response = await post('run-control', { ...ids, control: { action: 'cancel' } }, budget.signal, undefined, {
      uiLanguage,
      headerTimeoutMs: 5_000,
      ...(preferredToken && { preferredToken }),
    });
    if (response.status === 200) {
      const parsed = await awaitWithSignal(
        response.json().catch(() => null),
        budget.signal,
      ).catch(() => null) as { ok?: unknown } | null;
      if (parsed && typeof parsed === 'object' && parsed.ok === true) {
        return { localStopped: true, serverCancelConfirmed: true };
      }
    }
    return { localStopped: true, serverCancelConfirmed: false };
  } catch {
    return { localStopped: true, serverCancelConfirmed: false };
  } finally {
    budget.clear();
  }
}

async function fetchStatusOnce(
  ids: RunIds,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RunState | undefined> {
  const boundedMs = Math.max(1, Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, Math.ceil(timeoutMs)));
  const budget = createTimeoutSignal(boundedMs);
  try {
    const combined = signal ? AbortSignal.any([signal, budget.signal]) : budget.signal;
    const response = await post('run-status', ids, combined, undefined, {
      headerTimeoutMs: boundedMs,
    });
    const parsed = await awaitWithSignal(response.json(), combined) as { state?: RunState };
    return parsed.state;
  } catch {
    return undefined;
  } finally {
    budget.clear();
  }
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Recovers an in-flight or recently settled Service Run after refresh or
 * cross-tab reopen:
 * - Prefers live `resume(seq)` when a valid owner-scoped `resumeToken` exists
 *   and server supports `X-Codex-Resume: 1`.
 * - Bounded strictly by 60s (`DISCONNECT_GRACE_MS`), exiting immediately on
 *   terminal state, explicit cancel, or user Stop.
 * - Never auto-applies an unconfirmed candidate or duplicates a direct reply.
 * - Pressing Stop immediately cancels recovery and dispatches `/run-control`
 *   `cancel` without letting late frames overwrite stopped state.
 */
export async function recoverCodexSessionRun(params: {
  ids: RunIds;
  ownerKey: string;
  uiLanguage?: string;
  /** Explicit user Stop signal: immediately cancels recovery AND dispatches /run-control cancel. */
  signal?: AbortSignal;
  /** Local unmount/navigation signal: stops local recovery WITHOUT cancelling the server run. */
  detachSignal?: AbortSignal;
  onProgress?: (event: Parameters<NonNullable<import('./conversation').ConversationRequest['onProgress']>>[0]) => void;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  preferredToken?: string;
}): Promise<SessionRecoveryResult> {
  const { ids, ownerKey, uiLanguage, signal, detachSignal, onProgress, preferredToken } = params;
  const maxWaitMs = Math.max(1, Math.min(params.maxWaitMs ?? DISCONNECT_GRACE_MS, DISCONNECT_GRACE_MS));
  const pollIntervalMs = Math.max(100, params.pollIntervalMs ?? 2_000);
  const startedAt = performance.now();
  const remainingMs = () => Math.max(0, maxWaitMs - (performance.now() - startedAt));
  const recoveryBudget = createTimeoutSignal(maxWaitMs);
  const combinedSignals = [signal, detachSignal, recoveryBudget.signal].filter((s): s is AbortSignal => Boolean(s));
  const combinedSignal = combinedSignals.length > 1 ? AbortSignal.any(combinedSignals) : combinedSignals[0];

  beginSessionRecovery(ids.sessionId);
  try {
    if (signal?.aborted) {
      clearRunRecovery(ids.sessionId, ids.webTurnId);
      const cancelResult = await sendExplicitCancel(ids, uiLanguage, preferredToken);
      return { status: 'stopped', ...cancelResult };
    }
    if (detachSignal?.aborted) {
      return { status: 'detached' };
    }

    const stored = readRunRecovery(ids.sessionId, ownerKey);
    const matchingStored = stored
      && stored.ids.webTurnId === ids.webTurnId
      && stored.ids.messageId === ids.messageId
      ? stored
      : null;

    // 1) If we have a valid owner-scoped resumeToken and server declared resume support,
    // attempt live resume(seq) first.
    if (matchingStored?.resumeSupported && matchingStored.resumeToken && remainingMs() > 0) {
      let lastSeq = matchingStored.lastSeq;
      try {
        const response = await post(
          'run-stream',
          { ...ids, resumeToken: matchingStored.resumeToken, afterSeq: lastSeq },
          combinedSignal,
          undefined,
          {
            uiLanguage,
            userSignal: signal,
            headerTimeoutMs: Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, remainingMs()),
            ...(preferredToken && { preferredToken }),
          },
        );
        if (parseResumeCapabilityHeader(response.headers?.get?.(CODEX_RESUME_HEADER))) {
          for await (const frame of readEvents<RunFrame | RunStreamControlFrame>(response, {
            uiLanguage,
            userSignal: signal,
            totalSignal: combinedSignal,
          })) {
            if (signal?.aborted) break;
            if ('type' in frame && frame.type === 'resume_init') continue;
            if ('type' in frame && frame.type === 'replay_gap') {
              const gapState = frame.state;
              if (gapState?.phase === 'finished') {
                clearRunRecovery(ids.sessionId, ids.webTurnId);
                return { status: 'finished', state: gapState };
              }
              if (gapState?.phase === 'candidate') {
                return { status: 'candidate', state: gapState };
              }
              if (gapState?.phase === 'interrupted') {
                clearRunRecovery(ids.sessionId, ids.webTurnId);
                return { status: 'interrupted', state: gapState };
              }
              break;
            }
            if ('ticket' in frame) continue;
            if (frame.seq <= lastSeq) continue;
            lastSeq = frame.seq;
            updateRunRecoverySeq(ids.sessionId, ids.webTurnId, lastSeq);
            const { event } = frame;
            if (event.type === 'progress') {
              onProgress?.(event.event);
            } else if (event.type === 'candidate') {
              return {
                status: 'candidate',
                state: {
                  phase: 'candidate',
                  confirmed: false,
                  candidate: {
                    token: event.token,
                    code: event.code,
                    changed: event.changed,
                    revisionId: event.changed ? 'rev-' + ids.webTurnId : null,
                  },
                },
              };
            } else if (event.type === 'finished') {
              clearRunRecovery(ids.sessionId, ids.webTurnId);
              return {
                status: 'finished',
                state: {
                  phase: 'finished',
                  route: event.route,
                  final: event.text,
                  finalSystemNotice: event.systemNotice,
                  finalReceipt: event.receipt,
                  receipt: event.receipt,
                },
              };
            } else if (event.type === 'duplicate') {
              clearRunRecovery(ids.sessionId, ids.webTurnId);
              if (event.state.phase === 'finished') return { status: 'finished', state: event.state };
              if (event.state.phase === 'candidate') return { status: 'candidate', state: event.state };
              return { status: 'interrupted', state: event.state };
            } else if (event.type === 'error') {
              clearRunRecovery(ids.sessionId, ids.webTurnId);
              const postErrState = await fetchStatusOnce(ids, Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, Math.max(1, remainingMs())), signal);
              return { status: 'interrupted', state: postErrState };
            }
          }
        }
      } catch {
        // Fall through to stop handling or read-only status check below.
      }
      if (signal?.aborted) {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        const cancelResult = await sendExplicitCancel(ids, uiLanguage, preferredToken);
        return { status: 'stopped', ...cancelResult };
      }
      if (detachSignal?.aborted) return { status: 'detached' };
    }

    // 2) Read-only `/run-status` reconciliation (also handles old snapshots and cold recovery).
    // Note: `/run-status` never extends server disconnect grace.
    let lastState: RunState | undefined;
    while (true) {
      if (signal?.aborted) {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        const cancelResult = await sendExplicitCancel(ids, uiLanguage, preferredToken);
        return { status: 'stopped', ...cancelResult };
      }
      if (detachSignal?.aborted) return { status: 'detached' };
      const left = remainingMs();
      if (left <= 0) {
        return { status: 'unconfirmed', state: lastState };
      }
      const state = await fetchStatusOnce(ids, left, combinedSignal);
      if (signal?.aborted) {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        const cancelResult = await sendExplicitCancel(ids, uiLanguage, preferredToken);
        return { status: 'stopped', ...cancelResult };
      }
      if (detachSignal?.aborted) return { status: 'detached' };
      lastState = state;
      if (!state) {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        return { status: 'unknown' };
      }
      if (state.phase === 'finished') {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        return { status: 'finished', state };
      }
      if (state.phase === 'candidate') {
        return { status: 'candidate', state };
      }
      if (state.phase === 'interrupted') {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        return { status: 'interrupted', state };
      }
      // Still running/accepted on server: wait bounded interval (within 60s cap) or abort immediately on Stop.
      const waitMs = Math.min(pollIntervalMs, remainingMs());
      if (waitMs <= 0) return { status: 'unconfirmed', state };
      const keptWaiting = await waitAbortable(waitMs, combinedSignal);
      if (!keptWaiting && signal?.aborted) {
        clearRunRecovery(ids.sessionId, ids.webTurnId);
        const cancelResult = await sendExplicitCancel(ids, uiLanguage, preferredToken);
        return { status: 'stopped', ...cancelResult };
      }
    }
  } finally {
    recoveryBudget.clear();
    endSessionRecovery(ids.sessionId);
  }
}
