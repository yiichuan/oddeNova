import { codexSessionId } from '../../shared/codex-files';
import { bindReadDeadline } from '../../shared/codex-decision';
import {
  CODEX_CLAIM_TIMEOUT_MS,
  CODEX_RESUME_HEADER,
  CODEX_RUN_TOTAL_BUDGET_MS,
  DISCONNECT_GRACE_MS,
  HEADER_TIMEOUT_MS,
  RUN_STATUS_PROBE_TIMEOUT_MS,
  awaitWithSignal,
  createTimeoutSignal,
  parseResumeCapabilityHeader,
} from '../../shared/codex-stream';
import type {
  RunControl,
  RunEvent,
  RunFrame,
  RunIds,
  RunInput,
  RunReceipt,
  RunState,
  RunStreamControlFrame,
} from '../../shared/codex-run';
import type { ConversationRequest, ConversationResult } from './conversation';
import { getActivePersonaSync } from '../lib/persona-storage';
import { resolvePersonaBlock } from '../prompts/build-system-prompt';
import { stripLegacyReplyLanguageHeader } from '../lib/legacy-reply-language';
import { isSystemNoticeKey, type SystemNoticeKey } from '../lib/system-notice';
import { turnStatus } from '../lib/turn-status';
import { pendingCodexRollback } from './codex-rollback';
import { CodexMaterialError } from './codex-materials';
import { assistRun } from './codex-assistance';
import {
  CodexClientError,
  CodexHttpError,
  CodexStreamError,
  forgetConfirmedHead,
  localError,
  post,
  readEvents,
  type ReadEventsOptions,
} from './codex-client';
import { ClientStreamTracker } from './codex-stream-telemetry';
import {
  beginSessionStoppingHandle,
  clearRunRecovery,
  recoverCodexSessionRun,
  saveRunRecovery,
  updateRunRecoverySeq,
} from './codex-run-recovery';
import type { CodexResearch } from './codex-research';

export { recoverCodexSessionRun };

export type ServiceRun = {
  routed: ConversationResult;
  saved: (revisionId: string) => void;
  canApply: () => boolean;
  close: (adopted: boolean) => Promise<void>;
};

export async function queryCodexRun(
  ids: RunIds,
  timeoutMs = RUN_STATUS_PROBE_TIMEOUT_MS,
  signal?: AbortSignal,
  traceId?: string,
): Promise<RunState | undefined> {
  const boundedMs = Math.max(1, Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, Math.ceil(timeoutMs)));
  const timeout = createTimeoutSignal(boundedMs);
  try {
    const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
    const response = await post('run-status', ids, combined, undefined, {
      traceId,
      headerTimeoutMs: boundedMs,
    });
    const parsed = await awaitWithSignal(response.json(), combined) as { state?: RunState };
    return parsed.state;
  } finally {
    timeout.clear();
  }
}

class ResumeStreamTrigger extends Error {
  readonly keepStreamOpen = true;
  constructor() {
    super('resume_stream');
    this.name = 'ResumeStreamTrigger';
  }
}

function waitReconnectDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isResumableStreamFailure(error: unknown): boolean {
  if (error instanceof ResumeStreamTrigger) return true;
  if (error instanceof CodexStreamError) {
    return error.streamKind === 'read_error'
      || error.streamKind === 'empty_stream'
      || error.streamKind === 'progress_only_eof'
      || error.streamKind === 'truncated_line'
      || error.streamKind === 'read_idle_timeout';
  }
  if (error instanceof TypeError) return true;
  return false;
}

interface RunFramesControl {
  resumeSupported: boolean;
  getLastSeq: () => number;
  onResumeInit: (resumeToken: string | undefined, generation: number) => void;
  onReplayGap: (state?: RunState) => void;
  onResumeCancelled: () => void;
  shouldStopFollow: () => boolean;
  canResume: () => boolean;
  remainingTotalBudgetMs: () => number;
  getPreferredToken: () => string | undefined;
  onToken: (token: string) => void;
  userSignal: AbortSignal;
  lifetimeSignal: AbortSignal;
  uiLanguage?: string;
  trace?: ConversationRequest['trace'];
}

function hasMismatchedOptionalIds(frame: object, ids: RunIds): boolean {
  const record = frame as Record<string, unknown>;
  if (record.sessionId !== undefined && record.sessionId !== ids.sessionId) return true;
  if (record.messageId !== undefined && record.messageId !== ids.messageId) return true;
  if (record.webTurnId !== undefined && record.webTurnId !== ids.webTurnId) return true;
  return false;
}

function isValidRunFrameForIds(frame: RunFrame, ids: RunIds): boolean {
  return frame.sessionId === ids.sessionId
    && frame.messageId === ids.messageId
    && frame.webTurnId === ids.webTurnId
    && typeof frame.seq === 'number'
    && Number.isInteger(frame.seq)
    && frame.seq >= 1;
}

// Unified stream reader supporting:
// - P2 planned handoff (210s) without waiting for old stream EOF
// - P2 unexpected disconnect reconnect via resume(afterSeq) within 60s grace
// - Strict seq deduplication and out-of-order discard
// - Graceful P1 fallback for legacy snapshots without X-Codex-Resume: 1
async function* runFrames(
  first: Response,
  ids: RunIds,
  fetchSignal: AbortSignal,
  readOptions: ReadEventsOptions,
  control: RunFramesControl,
) {
  let resumeToken: string | undefined;
  let response: Response | undefined = first;

  const reconnect = async (ticket?: string): Promise<Response | undefined> => {
    if (!control.resumeSupported || !resumeToken || !control.canResume()) return undefined;
    const disconnectStartedAt = performance.now();
    let delayMs = 200;
    let firstAttempt = true;
    while (control.canResume()) {
      const graceLeft = DISCONNECT_GRACE_MS - (performance.now() - disconnectStartedAt);
      const budgetLeft = control.remainingTotalBudgetMs();
      const remaining = Math.min(graceLeft, budgetLeft);
      if (remaining <= 0) return undefined;
      if (!firstAttempt) {
        const waited = await waitReconnectDelay(Math.min(delayMs, remaining), control.lifetimeSignal);
        if (!waited || !control.canResume()) return undefined;
        delayMs = Math.min(4_000, delayMs * 2);
      }
      firstAttempt = false;
      const attemptRemaining = Math.min(
        DISCONNECT_GRACE_MS - (performance.now() - disconnectStartedAt),
        control.remainingTotalBudgetMs(),
      );
      if (attemptRemaining <= 0) return undefined;
      const attemptBudget = createTimeoutSignal(Math.min(HEADER_TIMEOUT_MS, attemptRemaining));
      try {
        const attemptSignal = AbortSignal.any([fetchSignal, control.lifetimeSignal, attemptBudget.signal]);
        const nextRes = await post(
          'run-stream',
          {
            ...ids,
            resumeToken,
            ...(ticket ? { ticket } : {}),
            afterSeq: control.getLastSeq(),
          },
          attemptSignal,
          control.trace,
          {
            traceId: readOptions.traceId,
            uiLanguage: control.uiLanguage,
            userSignal: control.userSignal,
            headerTimeoutMs: Math.min(HEADER_TIMEOUT_MS, attemptRemaining),
            preferredToken: control.getPreferredToken(),
            onToken: control.onToken,
          },
        );
        return nextRes;
      } catch (err) {
        if (control.userSignal.aborted) throw err;
        if (err instanceof CodexHttpError) {
          if (err.status === 409) {
            control.onResumeCancelled();
            return undefined;
          }
          if (err.status >= 400 && err.status < 500) {
            return undefined;
          }
        }
        // Only consume one-time ticket on the initial handoff attempt; subsequent
        // retries resume using the persistent resumeToken + afterSeq.
        ticket = undefined;
      } finally {
        attemptBudget.clear();
      }
    }
    return undefined;
  };

  while (response) {
    let follow: Promise<Response | undefined> | undefined;
    let switchedEarly = false;
    let streamFailed: unknown;
    try {
      for await (const frame of readEvents<RunFrame | RunStreamControlFrame>(response, readOptions)) {
        if ('type' in frame && frame.type === 'resume_init') {
          if (hasMismatchedOptionalIds(frame, ids)) throw Error('invalid_frame');
          if (typeof frame.resumeToken === 'string' && frame.resumeToken) {
            resumeToken = frame.resumeToken;
          }
          control.onResumeInit(frame.resumeToken, frame.generation);
          continue;
        }
        if ('type' in frame && frame.type === 'replay_gap') {
          if (hasMismatchedOptionalIds(frame, ids)) throw Error('invalid_frame');
          control.onReplayGap(frame.state);
          return;
        }
        if ('ticket' in frame) {
          if (typeof frame.ticket !== 'string') throw Error('invalid_stream');
          if (hasMismatchedOptionalIds(frame, ids)) throw Error('invalid_frame');
          if (control.resumeSupported && resumeToken) {
            // Planned 210s handoff: immediately establish successor stream and
            // switch without waiting for the old stream's EOF.
            const nextRes = await reconnect(frame.ticket);
            if (!nextRes) {
              if (control.shouldStopFollow()) return;
              throw new CodexStreamError('read_error', {
                uiLanguage: control.uiLanguage,
                traceId: readOptions.traceId,
                uncertainOutcome: true,
              });
            }
            response = nextRes;
            switchedEarly = true;
            break;
          }
          if (follow) throw Error('invalid_stream');
          follow = post('run-stream', { ...ids, ticket: frame.ticket }, fetchSignal, undefined, {
            traceId: readOptions.traceId,
            uiLanguage: readOptions.uiLanguage,
            userSignal: readOptions.userSignal,
            preferredToken: control.getPreferredToken(),
            onToken: control.onToken,
          }).catch(() => undefined);
          continue;
        }
        // Validate all 3 turn IDs and strict seq continuity before dedup or yield.
        if (!isValidRunFrameForIds(frame, ids)) throw Error('invalid_frame');
        const expectedLastSeq = control.getLastSeq();
        if (frame.seq <= expectedLastSeq) continue;
        if (frame.seq !== expectedLastSeq + 1) throw Error('invalid_frame');
        yield frame;
      }
    } catch (err) {
      streamFailed = err;
    }

    if (switchedEarly) continue;

    if (!streamFailed && follow) {
      if (control.shouldStopFollow()) break;
      response = await follow;
      continue;
    }

    const canAttemptResume = control.resumeSupported
      && Boolean(resumeToken)
      && control.canResume()
      && (!streamFailed || isResumableStreamFailure(streamFailed));

    if (canAttemptResume) {
      const resumed = await reconnect();
      if (resumed) {
        response = resumed;
        continue;
      }
      if (streamFailed instanceof ResumeStreamTrigger) {
        throw noticeError('codexResultUnconfirmed', control.uiLanguage, { keepStreamOpen: true });
      }
    }

    if (streamFailed) throw streamFailed;
    break;
  }
}

function noticeError(
  key: SystemNoticeKey,
  uiLanguage?: string,
  options?: { keepStreamOpen?: boolean },
): Error & { systemNotice?: SystemNoticeKey; keepStreamOpen?: boolean } {
  const error = Error(turnStatus(key, uiLanguage)) as Error & {
    systemNotice?: SystemNoticeKey;
    keepStreamOpen?: boolean;
  };
  error.systemNotice = key;
  if (options?.keepStreamOpen) error.keepStreamOpen = true;
  return error;
}

function uncertain(state?: RunState, uiLanguage?: string) {
  if (state?.receipt?.status === 'saved') return noticeError('codexPlaybackUnconfirmed', uiLanguage);
  if (state?.accepted) return noticeError('codexCandidateUnconfirmed', uiLanguage);
  return noticeError('codexTurnUnconfirmed', uiLanguage);
}

// A stopped successor may never have reached the server. Remember the last
// cancelled writer only in this tab, keyed by the owner-scoped workspace.
const stopped = new Map<string, { turn: string; writer: string }>();

export async function runCodexConversation(request: ConversationRequest, research: CodexResearch, base: {
  previousTurnId?: string; sessionTitle?: string; revisionId: string | null; revisionIds: string[];
}, owns: () => boolean, matches: () => boolean | Promise<boolean>): Promise<ServiceRun> {
  const { ref, ownerKey, signal, trace, text, uiLanguage, current, previous, lastReceipt,
    entryPoint, moodContext, earlierHumming, humming, images, history } = request;
  if (!ownerKey?.startsWith('user:')) throw new CodexClientError('sign_in_required', { status: 401, uiLanguage });
  const ids = { sessionId: codexSessionId(ownerKey, ref.sessionId), messageId: ref.messageId, webTurnId: ref.turnId };
  const prior = stopped.get(ids.sessionId);
  // No frame can mean either an unregistered request or a buffered response.
  // Preserve the immediate predecessor and let the server match the actual lock.
  const cancelledWriterId = prior && prior.turn === base.previousTurnId && prior.writer !== prior.turn
    ? prior.writer : undefined;
  const pending = await pendingCodexRollback(ownerKey, ref.sessionId, signal);
  const persona = getActivePersonaSync();
  // Only metadata for numbered images goes on the wire. The device resolves
  // their actual paths on demand within this request.
  const meta = (values: typeof images) => values?.map(({ id, name, width, height, mimeType, size }) =>
    ({ id, name, width, height, mimeType, size, path: '' }));
  const input: RunInput = {
    ...ids, ...base, cancelledWriterId, sessionTitle: base.sessionTitle?.trim().slice(0, 100) || undefined,
    researchScope: research.scope, requireClaim: true, removed: pending?.messageIds, removedTurns: pending?.removedTurns,
    voices: { zh: resolvePersonaBlock(persona, 'zh'), en: resolvePersonaBlock(persona, 'en') },
    context: { text, uiLanguage, current, previous, lastReceipt, entryPoint, moodContext, earlierHumming,
      humming, images: meta(images), history: history?.map(turn => ({ ...turn, images: meta(turn.images) })) },
  };
  const active = () => !signal.aborted && owns();
  const runStartedAt = performance.now();
  const remainingTotalBudgetMs = () => Math.max(0, CODEX_RUN_TOTAL_BUDGET_MS - (performance.now() - runStartedAt));
  const tracker = new ClientStreamTracker({ route: 'run', turnId: ref.turnId });
  const closed = new AbortController();
  // Separate fetchAbort from totalBudget so uncertain outcomes (probe timeout
  // or budget exhaustion) never abort the live HTTP /run connection and trigger
  // a server-side disconnect abort.
  const fetchAbort = new AbortController();
  const totalBudget = createTimeoutSignal(CODEX_RUN_TOTAL_BUDGET_MS);
  const lifetime = AbortSignal.any([closed.signal, totalBudget.signal]);
  // Remember the verified access token obtained for this run so an explicit
  // Stop (/run-control cancel) can dispatch immediately without being blocked
  // by a hung singleflight token refresh shared with /run-status probes.
  let runAccessToken: string | undefined;
  const rememberToken = (token: string) => { runAccessToken = token; };
  const control = async (control: RunControl, timeout = 12_000, preferredToken?: string) => {
    const budget = createTimeoutSignal(timeout);
    try {
      return await post('run-control', { ...ids, control }, budget.signal, trace, {
        traceId: tracker.traceId,
        uiLanguage,
        headerTimeoutMs: timeout,
        ...(preferredToken && { preferredToken }),
        onToken: rememberToken,
      });
    } finally {
      budget.clear();
    }
  };
  const status = async () => {
    const state = await queryCodexRun(ids, Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, Math.max(1, remainingTotalBudgetMs())), undefined, tracker.traceId)
      .catch(() => undefined);
    trace?.({ from: 'client', label: '核对本轮记录', data: { turnId: ref.turnId, phase: state?.phase,
      accepted: state?.accepted, receipt: state?.receipt } });
    return state;
  };
  let cancelled: Promise<unknown> | undefined;
  const cancel = () => {
    if (signal.aborted && !cancelled) {
      const writer = !seq && prior && prior.turn === base.previousTurnId ? prior.writer : ref.turnId;
      stopped.set(ids.sessionId, { turn: ref.turnId, writer });
      if (stopped.size > 128) stopped.delete(stopped.keys().next().value!);
    }
    cancelled ??= (async () => {
      const stopping = beginSessionStoppingHandle(ids.sessionId);
      const budget = createTimeoutSignal(5000);
      let handedOff = false;
      try {
        const response = await post('run-control', { ...ids, control: { action: 'cancel' } }, budget.signal, trace, {
          traceId: tracker.traceId,
          uiLanguage,
          headerTimeoutMs: 5000,
          ...(runAccessToken && { preferredToken: runAccessToken }),
          onToken: rememberToken,
        });
        let confirmed = false;
        let explicitUnreleased = false;
        if (response.status === 200) {
          const parsed = await awaitWithSignal(
            response.json().catch(() => null),
            budget.signal,
          ).catch(() => null) as { ok?: unknown; released?: unknown } | null;
          confirmed = Boolean(parsed && typeof parsed === 'object' && parsed.ok === true && parsed.released !== false);
          explicitUnreleased = Boolean(parsed && typeof parsed === 'object' && parsed.released === false);
        }
        if (confirmed) {
          trace?.({
            from: 'client',
            label: '停止请求已送达服务端',
            data: { turnId: ref.turnId, localStopped: true, serverCancelConfirmed: true, httpStatus: response.status },
          });
        } else {
          if (explicitUnreleased || budget.signal.aborted) {
            handedOff = true;
            stopping.handoffToReleaseWatch({ ids, preferredToken: runAccessToken });
          }
          trace?.({
            from: 'client',
            label: '本地已停止但未确认服务端取消',
            failed: true,
            data: { turnId: ref.turnId, localStopped: true, serverCancelConfirmed: false, httpStatus: response.status },
          });
        }
      } catch {
        if (budget.signal.aborted) {
          handedOff = true;
          stopping.handoffToReleaseWatch({ ids, preferredToken: runAccessToken });
        }
        trace?.({
          from: 'client',
          label: '本地已停止但未确认服务端取消',
          failed: true,
          data: { turnId: ref.turnId, localStopped: true, serverCancelConfirmed: false },
        });
      } finally {
        budget.clear();
        if (!handedOff) stopping.release();
      }
    })();
    fetchAbort.abort();
    closed.abort();
  };
  let candidate: Extract<RunEvent, { type: 'candidate' }> | undefined;
  let applied = false;
  let applyUntil = 0;
  const canApply = () => active() && !lifetime.aborted && performance.now() < applyUntil;
  let savedId: string | undefined;
  const saved = (id: string) => { savedId = id; };
  let reported = false;
  let finished = false;
  let receivedError = false;
  let suppressCancel = false;
  let suppressReceiptOnClose = false;
  let probeSettled = false;
  let keepStreamOpen = false;
  let resumeSupported = false;
  let activeResumeToken: string | undefined;
  let probeFinishedState: RunState | undefined;
  let replayGapReceived = false;
  let replayGapState: RunState | undefined;
  let seq = 0;
  const assists = new Set<string>();
  let materialFailure: CodexMaterialError | undefined;
  let events: AsyncGenerator<RunFrame> | undefined;
  const sendReceipt = async (receipt: RunReceipt) => {
    if (reported || !candidate) throw Error('duplicate_receipt');
    reported = true;
    trace?.({ from: 'client', label: '回传修订与播放结果', data: receipt });
    const payload = { action: 'receipt', token: candidate.token, receipt } as const;
    try { await control(payload); }
    catch {
      const state = await status();
      if (!state?.receipt && state?.accepted) await control(payload);
      else if (!state?.receipt) throw uncertain(state, uiLanguage);
    }
  };
  const close = async (adopted: boolean) => {
    signal.removeEventListener('abort', cancel);
    if (!finished && applied && !reported && candidate && !suppressReceiptOnClose) {
      const receipt: RunReceipt = savedId ? { status: 'saved', revisionId: savedId, playback: 'unknown' }
        : adopted && candidate.changed
        ? { status: 'save_unknown', revisionId: 'rev-' + ref.turnId, playback: 'not_attempted' }
        : { status: candidate.changed ? 'not_applied' : 'no_change', playback: 'not_attempted' };
      await sendReceipt(receipt).catch(() => {});
    } else if (!finished && !applied && !receivedError && (!suppressCancel || signal.aborted)) cancel();
    if (finished || receivedError || signal.aborted) {
      clearRunRecovery(ids.sessionId, ids.webTurnId);
    }
    totalBudget.clear();
    if (!keepStreamOpen || signal.aborted) {
      fetchAbort.abort();
      closed.abort();
      await events?.return(undefined).catch(() => {});
    } else {
      // Uncertain outcome without user stop: detach without aborting the live
      // HTTP connection so the server never receives a disconnect abort.
      closed.abort();
    }
    await cancelled;
    tracker.finish();
  };

  // Silent read-idle out-of-band /run-status probe:
  // NEVER aborts the live stream first and NEVER triggers cancel (explicit or
  // via HTTP disconnect) on probe timeout/failure/unknown state.
  const onReadIdle = async (probeSignal: AbortSignal): Promise<'continue' | 'stop'> => {
    if (probeSignal.aborted || !active()) return 'continue';
    const remaining = remainingTotalBudgetMs();
    if (remaining <= 0) {
      suppressCancel = true;
      probeSettled = true;
      keepStreamOpen = true;
      suppressReceiptOnClose = true;
      throw noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
    }
    const probeTimeoutMs = Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, remaining);
    let state: RunState | undefined;
    try {
      state = await queryCodexRun(ids, probeTimeoutMs, probeSignal, tracker.traceId);
    } catch {
      if (probeSignal.aborted || signal.aborted) return 'continue';
      suppressCancel = true;
      probeSettled = true;
      keepStreamOpen = true;
      suppressReceiptOnClose = true;
      throw noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
    }
    if (probeSignal.aborted || signal.aborted) return 'continue';
    trace?.({
      from: 'client',
      label: '读空闲旁路核对',
      data: { turnId: ref.turnId, phase: state?.phase, accepted: Boolean(state?.accepted) },
    });
    if (state?.phase === 'running' || state?.phase === 'candidate' || state?.phase === 'accepted') {
      // When P2 resume is negotiated, proactively switch to a fresh /run-stream
      // (without cancelling the old reader first) so half-open TCP zombies
      // recover immediately via atomic generation takeover.
      if (resumeSupported && activeResumeToken) {
        throw new ResumeStreamTrigger();
      }
      return 'continue';
    }
    if (state?.phase === 'finished') {
      probeFinishedState = state;
      suppressCancel = true;
      probeSettled = true;
      return 'stop';
    }
    if (state?.phase === 'interrupted') {
      suppressCancel = true;
      probeSettled = true;
      throw uncertain(state, uiLanguage);
    }
    suppressCancel = true;
    probeSettled = true;
    keepStreamOpen = true;
    suppressReceiptOnClose = true;
    throw noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
  };

  const next = async () => {
    while (events) {
      const { done, value } = await events.next();
      if (done) {
        if (replayGapReceived) {
          const state = replayGapState;
          replayGapReceived = false;
          replayGapState = undefined;
          if (state?.phase === 'finished') {
            if (applied && reported) {
              return {
                type: 'finished' as const,
                route: state.route ?? 'execute',
                text: state.final ?? '',
                systemNotice: state.finalSystemNotice,
                receipt: state.finalReceipt,
              };
            }
            if (!applied && !state.accepted && (state.final || isSystemNoticeKey(state.finalSystemNotice))) {
              finished = true;
              tracker.markTerminalFrame('finished');
              tracker.setCloseReason('idle_probe_resolved');
              return {
                type: 'finished' as const,
                route: state.route ?? 'reply',
                text: state.final ?? '',
                systemNotice: state.finalSystemNotice,
                receipt: state.finalReceipt,
              };
            }
          }
          // Replay gap without a safely confirmable terminal state: degrade to
          // unconfirmed without re-issuing one-time claim or cancelling.
          suppressCancel = true;
          probeSettled = true;
          keepStreamOpen = true;
          suppressReceiptOnClose = true;
          throw noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
        }
        if (probeFinishedState) {
          const state = probeFinishedState;
          probeFinishedState = undefined;
          if (applied && reported) {
            return {
              type: 'finished' as const,
              route: state.route ?? 'execute',
              text: state.final ?? '',
              systemNotice: state.finalSystemNotice,
              receipt: state.finalReceipt,
            };
          }
          if (!applied && !state.accepted && (state.final || isSystemNoticeKey(state.finalSystemNotice))) {
            finished = true;
            tracker.markTerminalFrame('finished');
            tracker.setCloseReason('idle_probe_resolved');
            return {
              type: 'finished' as const,
              route: state.route ?? 'reply',
              text: state.final ?? '',
              systemNotice: state.finalSystemNotice,
              receipt: state.finalReceipt,
            };
          }
          throw uncertain(state, uiLanguage);
        }
        break;
      }
      if (!active()) throw new DOMException('Superseded', 'AbortError');
      if (value.webTurnId !== ids.webTurnId || value.messageId !== ids.messageId ||
        value.sessionId !== ids.sessionId || value.seq !== ++seq) throw Error('invalid_frame');
      if (resumeSupported) updateRunRecoverySeq(ids.sessionId, ids.webTurnId, seq);
      const { event } = value;
      switch (event.type) {
        case 'aligned':
          if (stopped.get(ids.sessionId) === prior) stopped.delete(ids.sessionId);
          pending?.acknowledge();
          forgetConfirmedHead(ids.sessionId);
          break;
        // Legacy runs could emit a standalone language frame; ignore safely.
        case 'language': break;
        case 'progress': request.onProgress?.(event.event); break;
        case 'findings': request.onFindings?.(event.data); break;
        case 'humming': request.onHummingRead?.(event.messageId, event.data); break;
        case 'researchRef': research.remember(event.id); break;
        case 'assist': {
          if (candidate || assists.has(event.token) || !event.token) throw Error('stale_assistance');
          assists.add(event.token);
          const localTimeout = typeof event.timeoutMs === 'number' && event.timeoutMs > 0
            ? AbortSignal.timeout(event.timeoutMs) : undefined;
          const assistSignal = localTimeout
            ? bindReadDeadline(AbortSignal.any([signal, lifetime, localTimeout]), event.timeoutMs)
            : AbortSignal.any([signal, lifetime]);
          // Independent reads can overlap. Keep consuming progress while the
          // browser resolves the account's local media and signed web requests.
          void assistRun({ ...request, signal: assistSignal }, event.request, input.researchScope.web)
            .then(data => localTimeout?.aborted ? { failed: true } : { data }, error => {
              if (!localTimeout?.aborted) {
                if (error instanceof CodexMaterialError) materialFailure = error;
                else if (event.request.kind === 'take') {
                  materialFailure = new CodexMaterialError(
                    error instanceof Error && error.message === 'unknown_take' ? 'unknown_take' : 'humming_failed',
                    uiLanguage,
                  );
                } else if (error instanceof Error && error.message === 'unknown_image') {
                  materialFailure = new CodexMaterialError('invalid_image', uiLanguage);
                }
              }
              return { failed: true };
            })
            .then(reply => {
              if (!active() || lifetime.aborted) return;
              return control({ action: 'assist', token: event.token, ...reply }, 120_000);
            }).catch(() => {
              if (localTimeout?.aborted && active() && !lifetime.aborted) return;
              closed.abort();
            });
          break;
        }
        case 'candidate':
          if (candidate || !event.token || event.changed !== (event.code !== current.code)) throw Error('invalid_candidate');
          candidate = event;
          if (!await matches()) throw noticeError('agentRevisionStale');
          trace?.({ from: 'session', label: '确认候选', data: { changed: event.changed, turnId: ref.turnId } });
          for (let attempt = 0; ; attempt++) {
            try {
              await control({ action: 'confirm', token: event.token, code: current.code, revisionId: base.revisionId });
              break;
            } catch {
              // Journal commit may still be pending after a lost HTTP reply.
              // Retry the identical upload once only if it never arrived.
              const state = await status();
              if (state?.accepted || state?.confirmed) break;
              if (attempt || state?.phase !== 'candidate') throw uncertain(state);
              if (!active() || !await matches()) throw noticeError('agentRevisionStale');
            }
          }
          break;
        case 'apply': {
          if (applied || !candidate || !event.nativeId || event.token !== candidate.token ||
            event.revisionId !== (candidate.changed ? 'rev-' + ref.turnId : base.revisionId) ||
            event.execution.result.code !== candidate.code ||
            event.execution.status !== (candidate.changed ? 'candidate' : 'no_change')) throw Error('invalid_application');
          // A buffered apply frame can arrive long after the writer was
          // released. Claim it once while that same round still owns the lock.
          // Single combined budget for headers + JSON body capped by remaining
          // total budget (never restarts a second 12s window).
          const remainingForClaim = remainingTotalBudgetMs();
          if (remainingForClaim <= 0 || totalBudget.signal.aborted) {
            suppressCancel = true;
            probeSettled = true;
            keepStreamOpen = true;
            suppressReceiptOnClose = true;
            throw new CodexStreamError('total_timeout', {
              uiLanguage,
              traceId: tracker.traceId,
              reason: 'result_unconfirmed',
              uncertainOutcome: true,
            });
          }
          applied = true;
          const sent = performance.now();
          const claimTimeoutMs = Math.min(CODEX_CLAIM_TIMEOUT_MS, remainingForClaim);
          const claimBudget = createTimeoutSignal(claimTimeoutMs);
          const claimSignal = AbortSignal.any([signal, lifetime, claimBudget.signal]);
          let remainingMs: number;
          try {
            const response = await post(
              'run-control',
              { ...ids, control: { action: 'claim', token: event.token } },
              claimSignal,
              trace,
              {
                traceId: tracker.traceId,
                uiLanguage,
                headerTimeoutMs: claimTimeoutMs,
                userSignal: signal,
                ...(runAccessToken && { preferredToken: runAccessToken }),
                onToken: rememberToken,
              },
            );
            ({ remainingMs } = await awaitWithSignal(
              response.json(),
              claimSignal,
            ) as { remainingMs: number });
          } catch (claimError) {
            if (totalBudget.signal.aborted && !signal.aborted) {
              suppressCancel = true;
              probeSettled = true;
              keepStreamOpen = true;
              suppressReceiptOnClose = true;
              throw new CodexStreamError('total_timeout', {
                uiLanguage,
                traceId: tracker.traceId,
                reason: 'result_unconfirmed',
                uncertainOutcome: true,
              });
            }
            throw claimError;
          } finally {
            claimBudget.clear();
          }
          if (!Number.isFinite(remainingMs)) throw Error('invalid_claim');
          applyUntil = sent + remainingMs;
          const currentRun = await status();
          if (currentRun?.phase !== 'accepted' || currentRun.receipt || currentRun.accepted?.nativeId !== event.nativeId
            || !await matches() || !canApply()) throw noticeError('agentRevisionStale');
          return event;
        }
        case 'finished':
          if (applied !== (event.route === 'execute') || (applied && !reported)) throw Error('invalid_final');
          finished = true;
          totalBudget.clear();
          tracker.markTerminalFrame('finished');
          tracker.setCloseReason('terminal_frame');
          return event;
        case 'duplicate':
          // A retransmission is an observation, never a second application lease.
          finished = true;
          totalBudget.clear();
          tracker.markTerminalFrame('duplicate');
          tracker.setCloseReason('terminal_frame');
          throw new CodexClientError('updated_in_another_tab', { uiLanguage });
        case 'error':
          receivedError = event.error !== 'run_timeout';
          totalBudget.clear();
          tracker.markTerminalFrame('error');
          tracker.setCloseReason('terminal_frame');
          if (event.error === 'material_unavailable' && materialFailure) throw materialFailure;
          throw localError(event.error, event.code, uiLanguage);
        default: throw Error('invalid_event');
      }
    }
    throw Error('incomplete_run');
  };

  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (!active()) throw new DOMException('Superseded', 'AbortError');
    const response = await post('run', input, fetchAbort.signal, trace, {
      tracker,
      uiLanguage,
      userSignal: signal,
      onToken: rememberToken,
    });
    resumeSupported = parseResumeCapabilityHeader(response.headers?.get?.(CODEX_RESUME_HEADER));
    events = runFrames(
      response,
      ids,
      fetchAbort.signal,
      {
        traceId: tracker.traceId,
        tracker,
        uiLanguage,
        userSignal: signal,
        totalSignal: lifetime,
        keepStreamOpenOnUncertain: true,
        onReadIdle,
      },
      {
        resumeSupported,
        getLastSeq: () => seq,
        onResumeInit: token => {
          if (typeof token === 'string' && token) {
            activeResumeToken = token;
            if (resumeSupported) {
              const now = Date.now();
              saveRunRecovery({
                ids,
                ownerKey,
                resumeToken: token,
                lastSeq: seq,
                resumeSupported: true,
                startedAt: now,
                updatedAt: now,
              });
            }
          }
        },
        onReplayGap: state => {
          replayGapReceived = true;
          replayGapState = state;
        },
        onResumeCancelled: () => {
          suppressCancel = true;
        },
        shouldStopFollow: () => probeSettled || keepStreamOpen,
        canResume: () => !finished && !signal.aborted && !probeSettled && !totalBudget.signal.aborted && active(),
        remainingTotalBudgetMs,
        getPreferredToken: () => runAccessToken,
        onToken: rememberToken,
        userSignal: signal,
        lifetimeSignal: lifetime,
        uiLanguage,
        trace,
      },
    );
    const result = await next();
    if (result.type === 'finished') {
      const notice = isSystemNoticeKey(result.systemNotice) ? result.systemNotice : undefined;
      return { saved, close, canApply, routed: {
        kind: 'reply',
        route: result.route === 'inspect' ? 'inspect' : 'reply',
        text: notice ? turnStatus(notice, uiLanguage) : stripLegacyReplyLanguageHeader(result.text),
        ...(notice && { systemNotice: notice }),
      } };
    }
    return {
      saved, close, canApply,
      routed: { ...result.execution, synthesize: async receipt => {
        if (!active() || receipt.ref.turnId !== ref.turnId || receipt.status === 'failed')
          throw Error('stale_receipt');
        try {
          await sendReceipt(receipt.status === 'no_change' ? { status: 'no_change', playback: 'not_attempted' }
            : { status: 'saved', revisionId: receipt.revisionId, playback: receipt.playback });
          const event = await next();
          if (event.type !== 'finished' || event.receipt?.status !== receipt.status ||
            event.receipt.revisionId !== receipt.revisionId || event.receipt.playback !== receipt.playback)
            throw Error('missing_final');
          finished = true;
          const notice = isSystemNoticeKey(event.systemNotice) ? event.systemNotice : undefined;
          if (notice) return { text: turnStatus(notice, uiLanguage), systemNotice: notice };
          return stripLegacyReplyLanguageHeader(event.text);
        } catch (error) {
          const isTotalTimeout = error instanceof CodexStreamError && error.streamKind === 'total_timeout';
          if (isTotalTimeout && !signal.aborted) {
            // Post-receipt total budget expiry (whether racing a 1015s probe or pure keepalives to 17m):
            // never issue an extra /run-status query, never abort the live HTTP stream, never send cancel,
            // and never surface a retry-inducing timeout message.
            suppressCancel = true;
            probeSettled = true;
            keepStreamOpen = true;
            throw noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
          }
          if (active() && !probeSettled) {
            const state = await status();
            if (state?.phase === 'finished' && state.finalReceipt?.status === receipt.status &&
              state.finalReceipt.revisionId === receipt.revisionId && state.finalReceipt.playback === receipt.playback && state.final) {
              finished = true;
              const notice = isSystemNoticeKey(state.finalSystemNotice) ? state.finalSystemNotice : undefined;
              if (notice) return { text: turnStatus(notice, uiLanguage), systemNotice: notice };
              return stripLegacyReplyLanguageHeader(state.final);
            }
          }
          throw error;
        }
      } },
    };
  } catch (error) {
    let failure = error;
    if (!events && error instanceof CodexHttpError && error.status >= 400 && error.status < 500) receivedError = true;
    const isRevisionStale = (error instanceof CodexClientError && error.reason === 'revision_stale')
      || (error instanceof Error && (error as Error & { systemNotice?: unknown }).systemNotice === 'agentRevisionStale');
    const isTotalTimeout = (error instanceof CodexStreamError && error.streamKind === 'total_timeout')
      || (totalBudget.signal.aborted && !signal.aborted);
    if (isTotalTimeout && !signal.aborted) {
      // Total budget exhausted (including during claim or while racing an in-flight probe):
      // never issue an extra /run-status, never send not_applied or /run-control cancel,
      // and never abort the live HTTP stream.
      suppressCancel = true;
      probeSettled = true;
      keepStreamOpen = true;
      suppressReceiptOnClose = true;
      failure = noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
    } else if (!receivedError && !finished && !probeSettled && active() && !isRevisionStale) {
      const state = await status();
      if (state?.phase === 'finished' && state.final && !state.accepted) {
        const notice = isSystemNoticeKey(state.finalSystemNotice) ? state.finalSystemNotice : undefined;
        const cleaned = stripLegacyReplyLanguageHeader(state.final).trim();
        if (notice || cleaned) {
          finished = true;
          return { saved, close, canApply, routed: {
            kind: 'reply',
            route: state.route === 'inspect' ? 'inspect' : 'reply',
            text: notice ? turnStatus(notice, uiLanguage) : cleaned,
            ...(notice && { systemNotice: notice }),
          } };
        }
      }
      if (!state && applied && !reported) {
        // Claim failed or timed out (including HTTP 500 with stalled body) and
        // /run-status returned unknown/empty state: never send not_applied,
        // never abort the live stream or cancel reader, surface unconfirmed notice.
        suppressCancel = true;
        probeSettled = true;
        keepStreamOpen = true;
        suppressReceiptOnClose = true;
        failure = noticeError('codexResultUnconfirmed', uiLanguage, { keepStreamOpen: true });
      } else if (!state && error instanceof CodexHttpError) {
        receivedError = true;
      } else {
        failure = uncertain(state, uiLanguage);
      }
    }
    await close(false);
    throw failure;
  }
}
