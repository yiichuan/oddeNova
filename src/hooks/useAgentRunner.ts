import { isWebSearchEnabled } from '../lib/web-search-preference';
import { serviceRunEnabled } from '../lib/codex-mode';
import { imageOwner } from '../lib/image-owner';
import type { ServiceRun } from '../services/codex-run';
import { draftBaseCode } from '../lib/draft-diff';
import type { ImageAttachment } from '../lib/image-attachments';
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { useStrudel } from './useStrudel';
import type { useSessions, AgentRevisionCommit, PlaybackStatus, Session } from './useSessions';
import type { CodexResult } from '../services/codex-client';
import { runConversationTurn } from '../services/llm-loader';
import type { TurnRef } from '../agent/router';
import type { RouterStage } from '../agent/progress';
import { traceError, type AgentTraceSink } from '../lib/agent-trace';
import type { LocalAgentTrace } from '../lib/local-agent-trace';
import { executionReceiptKey, formatExecutionReceipt, turnMessage } from '../agent/router-presentation';
import { isSystemNoticeKey, type SystemNoticeKey } from '../lib/system-notice';
import type { ConversationRequest, ConversationResult, EarlierHumming, SessionExecutionTask } from '../services/llm';
import type { ConversationTurn, ProgressEvent } from '../services/llm-loader';
import type { ChatMessage, InputMode, MessageFindings } from './useChat';
import { conversationHistoryFromMessages } from '../lib/conversation-history';
import { isStepwiseChoice, parseNextSteps, stepwiseOptionMessage, stripNextSteps } from '../services/suggestions';
import { getActiveModelConfig } from '../services/llm-config';
import {
  trackAgentTurnFinished,
  trackAgentTurnStarted,
  type AgentEntryPoint,
  type AgentTurnFinishedProperties,
  type AgentTurnOutcome,
} from '../lib/analytics';
import { t } from '../lib/i18n';
import { turnStatus } from '../lib/turn-status';
import { getLanguageSnapshot, type InterfaceLanguage } from '../lib/language-preferences';
import { stripLegacyReplyLanguageHeader } from '../lib/legacy-reply-language';
import { summarizeHummingTake } from '../lib/humming-context';
import type { StrudelState } from '../services/strudel';
import { analyticsContext, analyticsError, analyticsId, rememberAnalyticsTurn, type AnalyticsContext } from '../lib/analytics-context';
import { isAbortError, classifyAgentResponseError, TurnSubmissionError } from '../lib/errors';
import { beginTurnUiTelemetry, finishTurnUiTelemetry, markTurnUiStateSettled } from '../services/codex-stream-telemetry';
import { hummingTakes, projectHummingAttachment } from '../lib/humming-transfer';
import { isTranscribedHumming, type HummingAttachment } from '../types/humming';
import type { Submission } from '../lib/turn-storage';
import type { IssueFailure } from '../../shared/issue-report';

// ── Pure agent-turn logic (testable in isolation) ────────────────────────────
//
// One Agent turn: instruction in → LLM generation → playback + persistence.
// Shared verbatim by the text-instruction and mood-instruction entry points,
// which differ only in how they build the input. See CONTEXT.md (Agent turn).

export interface FirstTurnTitleContext {
  messageId: string;
  turnId: string;
  firstReply?: string;
  attachmentSummary?: string;
  uiLanguage: InterfaceLanguage;
}

/** Everything that varies per turn. */
export interface AgentTurnInput {
  trace?: AgentTraceSink;
  submission?: Submission;
  replacements?: Map<string, ImageAttachment>;
  /** Final instruction text handed to the agent. */
  text: string;
  images?: ImageAttachment[];
  selectedChoice?: true;
  /** Product surface that initiated this turn. */
  entryPoint: AgentEntryPoint;
  /** Optional mood context appended to the system prompt. */
  moodContext?: string;
  /** Whether to feed the agent prior conversation history. Mood turns pass false. */
  includeHistory: boolean;
  /** Retry atomically replaces the old turn, retaining its user message ID. */
  skipAddMessage?: boolean;
  messageId?: string;
  initialRevisionId?: string;
  /** Override the code fed to the agent (resend / rollback). Defaults to live code. */
  initialCode?: string;
  /** Explicit history (resend); overrides the snapshot when includeHistory is true. */
  suppliedHistory?: ConversationTurn[];
  /** Called once the first user turn completes with its reply/summary so the session can be named. */
  onFirstTurnCompleted?: (context: FirstTurnTitleContext) => void;
  /** Local transcription metadata attached to this user message. */
  humming?: HummingAttachment;
}

/**
 * The stateful collaborators a turn touches. This is the module's internal seam
 * (used by the hook wiring + the tests); the external interface callers see is
 * just `run(input)`. Pure helpers (history parse, next-steps, i18n, analytics)
 * are imported directly rather than injected.
 */
export interface AgentTurnDeps {
  codex?: boolean;
  liveSession?: (id: string) => Session | undefined;
  beginLocalTrace?: (sessionId: string) => LocalAgentTrace;
  router: {
    run: typeof runConversationTurn;
    snapshot: () => Session | null;
    /** Saves what the turn found (web research, image readings, a humming reading) on a user message. */
    saveFindings?: (ref: TurnRef, findings: MessageFindings) => void;
    checkCodexBase?: (ref: TurnRef) => Promise<boolean>;
    verifyCodexRevision?: (ref: TurnRef, revisionId: string, code: string, expectedCode: string) => Promise<boolean>;
    commit: (commit: AgentRevisionCommit, canCommit: () => boolean) => Promise<string | null>;
    updateReceipt: (sessionId: string, revisionId: string, status: PlaybackStatus, text: string,
      metadata?: { inputMode?: InputMode; suggestions?: string[]; systemNotice?: SystemNoticeKey | null; playbackFailedNotice?: boolean }) => void;
    flushLocalWrites: (sessionId: string) => Promise<void>;
    /** The draft as the editor holds it. While an older version is being previewed this is still
     *  the draft, not the version on screen: reading is not editing. */
    getLiveEditorCode: () => string;
    /** Whether the editor is showing another version for reading; a saved revision does not take it over. */
    isPreviewing?: () => boolean;
    setEditorCode: (code: string) => void;
  };
  makeProgressHandler: (sessionId: string, canPublish?: () => boolean) => (e: ProgressEvent) => void;

  // strudel (live audio)
  play: (code: string, context?: AnalyticsContext, signal?: AbortSignal) => Promise<boolean>;
  engineStatus: () => StrudelState['engineStatus'];

  // sessions (persisted code + messages)
  getCurrentId: () => string | null;
  isCurrentSession: (sessionId: string) => boolean;
  snapshotHistory: () => ConversationTurn[];
  acceptTurn: ReturnType<typeof useSessions>['acceptTurn'];
  /** Allocate the hand edit now, publish it together with the user message. */
  prepareManualEdit?: (sessionId: string, beforeCode: string, afterCode: string) => { revisionId: string; messageId: string };
  finalizeLastAssistantMessage: (
    text: string, sessionId: string, turnId?: string, inputMode?: InputMode, failure?: IssueFailure, systemNotice?: SystemNoticeKey,
  ) => void;
  checkpointSession: (sessionId: string) => Promise<void>;

  // loading / abort lifecycle (owned by App's controller map + loading set)
  beginLoading: (sessionId: string, turnId: string, initialStage?: RouterStage) => AbortController;
  endLoading: (sessionId: string, controller: AbortController) => void;
  isCurrentController: (sessionId: string, controller: AbortController, turnId: string) => boolean;

  // UI side-effects
  resetSuggestions: () => void;
  setCommitSuggestions: (steps: string[], ref: TurnRef, revisionId: string) => void;

  // analytics
  analyticsOwnerKey?: string;
  getModelConfig: () => { provider: string; model: string };
  trackAgentTurnStarted: typeof trackAgentTurnStarted;
  trackAgentTurnFinished: typeof trackAgentTurnFinished;
}

/** Distinguish a user-triggered abort from a genuine error. */
export function isUserAbort(error: unknown, signal?: AbortSignal): boolean {
  return isAbortError(error, signal);
}

function safelyTrackAnalytics(capture: () => void): void {
  try {
    capture();
  } catch {
    // Analytics must never alter Agent, playback, or persistence behavior.
  }
}

/** The hummed recordings on user messages before this one, oldest first. */
function earlierHummingOf(messages: ChatMessage[], messageId: string): EarlierHumming[] {
  const end = messages.findIndex(message => message.id === messageId);
  return (end < 0 ? messages : messages.slice(0, end)).flatMap(message => {
    const humming = message.role === 'user' ? projectHummingAttachment(message.humming) : null;
    return humming ? [{ messageId: message.id, humming }] : [];
  });
}

function conversationContext(
  session: Session | null,
  ref: TurnRef,
  code: string,
  retry: boolean,
  initialRevisionId?: string,
): Pick<ConversationRequest, 'current' | 'previous' | 'lastReceipt'> {
  const revisions = session?.revisions ?? [];
  const baseIndex = retry
    ? revisions.findIndex(revision => revision.id === initialRevisionId)
    : revisions.length - 1;
  const latest = revisions[baseIndex];
  // The plan of the newest version that had one, up to this base: an edit
  // without a new plan keeps the sections it was written in.
  const messages = session?.messages ?? [];
  const baseMessage = latest ? messages.findIndex(message => message.revisionId === latest.id) : -1;
  const upToBase = baseMessage === -1
    ? retry ? messages.slice(0, Math.max(0, messages.findIndex(message => message.id === ref.messageId))) : messages
    : messages.slice(0, baseMessage + 1);
  const intent = upToBase.findLast(message => message.intent)?.intent;
  // The score kept with the newest version that had one; layers whose code no longer reads as it produced are left to the code.
  const scoreSource = upToBase.findLast(message => message.scoreSource)?.scoreSource;
  const planned = { ...(intent && { intent }), ...(scoreSource && { scoreSource }) };
  if (!latest) return { current: { code, ...planned } };
  if (latest.afterCode !== code) {
    return { current: { code, ...planned }, previous: { code: latest.afterCode, revisionId: latest.id } };
  }
  const previous = revisions[baseIndex - 1];
  const captured = messages[baseMessage];
  const capturedSummary = captured?.role === 'assistant'
    ? stripLegacyReplyLanguageHeader(captured.content)
    : captured?.content;
  return {
    current: { code, revisionId: latest.id, ...planned },
    previous: { code: latest.beforeCode, revisionId: previous?.afterCode === latest.beforeCode ? previous.id : undefined },
    lastReceipt: capturedSummary && JSON.stringify({
      revisionId: latest.id, summary: capturedSummary, sessionId: ref.sessionId,
      playback: session?.pendingCodexPlayback === latest.id ? 'unknown' : latest.playbackStatus,
      // Written in the editor, not by a turn: whatever was offered before it
      // (options included) was offered against `previous`, not this code.
      ...(captured?.manualEdit && { manualEdit: true }),
    }),
  };
}

type RoutedExecution = Extract<ConversationResult, { kind: 'execute' }>;

function publishRouterAnswer(deps: AgentTurnDeps, text: string, ref: TurnRef, systemNotice?: SystemNoticeKey) {
  if (isStepwiseChoice(text)) {
    deps.finalizeLastAssistantMessage(text, ref.sessionId, ref.turnId, 'choice');
  } else if (systemNotice) {
    deps.finalizeLastAssistantMessage(text, ref.sessionId, ref.turnId, undefined, undefined, systemNotice);
  } else {
    deps.finalizeLastAssistantMessage(text, ref.sessionId, ref.turnId);
  }
}

async function applyRoutedExecution(
  router: AgentTurnDeps['router'],
  deps: AgentTurnDeps,
  routed: RoutedExecution,
  getUiLanguage: () => InterfaceLanguage,
  ref: TurnRef,
  baseline: { beforeCode: string; expectedCode: string; expectedRevisionId?: string; editorCode: string },
  ownsTurn: () => boolean,
  signal: AbortSignal,
  context: AnalyticsContext,
  onSaved: () => void,
  onPreparingPlayback: () => void,
  onPlayed: () => void,
  trace?: AgentTraceSink,
  serviceRun?: ServiceRun,
): Promise<{ outcome: AgentTurnOutcome; terminationReason?: string; finalReply?: string }> {
  const { result, synthesize, created, status } = routed;
  if (status !== 'candidate') {
    const receipt = { ref, status, playback: 'not_attempted' } as const;
    let noticeKey: SystemNoticeKey | undefined = result.clarification ? undefined : executionReceiptKey(created, receipt);
    let answer = result.clarification ?? formatExecutionReceipt(created, receipt, getUiLanguage());
    let modelReply = result.clarification ? stripNextSteps(result.clarification) : undefined;
    trace?.({ from: 'router', label: '结束执行 · 未产生修订', data: receipt, failed: status !== 'no_change' });
    if (synthesize && ownsTurn() && !signal.aborted) {
      try {
        const synthesized = await synthesize(receipt);
        if (typeof synthesized === 'string') {
          answer = synthesized;
          modelReply = stripNextSteps(synthesized);
          noticeKey = undefined;
        } else if (isSystemNoticeKey(synthesized.systemNotice)) {
          noticeKey = synthesized.systemNotice;
          answer = turnStatus(noticeKey, getUiLanguage());
          modelReply = undefined;
        } else {
          answer = synthesized.text;
          modelReply = stripNextSteps(synthesized.text);
          noticeKey = undefined;
        }
      } catch (error) {
        trace?.({ from: 'router', label: '使用标准回执', data: traceError(error), failed: !signal.aborted });
      }
    }
    if (ownsTurn()) {
      if (signal.aborted) {
        publishRouterAnswer(deps, turnMessage('interrupted', getUiLanguage()), ref, 'interrupted');
      } else {
        const finalText = noticeKey ? turnStatus(noticeKey, getUiLanguage()) : answer;
        publishRouterAnswer(deps, finalText, ref, noticeKey);
      }
    }
    return {
      outcome: signal.aborted || !ownsTurn() ? 'aborted' : result.clarification ? 'answered' : 'not_committed',
      terminationReason: signal.aborted || !ownsTurn() ? 'aborted' : status,
      finalReply: signal.aborted || !ownsTurn() ? undefined : modelReply,
    };
  }

  const savedNoticeKey: SystemNoticeKey = created ? 'agentRouterCreated' : 'agentRevisionSaved';
  const summary = formatExecutionReceipt(created, { ref, status: 'saved', playback: 'not_attempted' }, getUiLanguage());
  // Session's next steps become the input field's suggestions for this version, without the recommended mark.
  const nextSteps = (result.suggestions ?? []).map(stepwiseOptionMessage).filter(Boolean);
  const canCommit = () => ownsTurn() && !signal.aborted
    && (!serviceRun || (serviceRun.canApply() && deps.isCurrentSession(ref.sessionId)))
    && (!deps.isCurrentSession(ref.sessionId) || router.getLiveEditorCode() === baseline.editorCode);
  trace?.({ from: 'client', label: '检查回合归属与版本基线', data: {
    ref, expectedCode: baseline.expectedCode, expectedRevisionId: baseline.expectedRevisionId,
  } });
  const pendingSave = turnMessage('codexSaveUnconfirmed', getUiLanguage());
  const revisionId = await router.commit({
    ref,
    expectedCode: baseline.expectedCode,
    expectedRevisionId: baseline.expectedRevisionId,
    beforeCode: baseline.beforeCode,
    code: result.code,
    summary: serviceRun ? pendingSave : summary,
    systemNotice: serviceRun ? 'codexSaveUnconfirmed' : savedNoticeKey,
    layerNotes: result.layerNotes,
    intent: result.intent,
    scoreSource: result.scoreSource,
    inputMode: 'normal',
    suggestions: nextSteps,
  }, canCommit);
  if (!revisionId) {
    trace?.({ from: 'client', label: '未接受候选版本', failed: !signal.aborted,
      data: { ref, reason: signal.aborted ? 'aborted' : !ownsTurn() ? 'superseded' : 'stale_revision' } });
    if (ownsTurn()) {
      const notice = signal.aborted ? 'interrupted' : 'agentRevisionStale';
      deps.finalizeLastAssistantMessage(
        turnMessage(notice, getUiLanguage()), ref.sessionId, ref.turnId, undefined, undefined, notice,
      );
    }
    return signal.aborted || !ownsTurn()
      ? { outcome: 'aborted', terminationReason: 'aborted' }
      : { outcome: 'not_committed', terminationReason: 'stale_revision' };
  }

  rememberAnalyticsTurn(ref.sessionId, result.code, ref.turnId, deps.analyticsOwnerKey);
  onSaved();
  const editorIsDraft = () => deps.isCurrentSession(ref.sessionId) && !router.isPreviewing?.()
    && router.getLiveEditorCode() === baseline.editorCode;
  await router.flushLocalWrites(ref.sessionId);
  if (serviceRun) {
    const verified = await router.verifyCodexRevision?.(ref, revisionId, result.code, baseline.expectedCode).catch(() => false);
    if (!verified) {
      // Adoption succeeded. Leaving the pre-turn editor behind would mirror
      // that old draft over the revision as a fabricated hand edit.
      if (ownsTurn() && editorIsDraft()) router.setEditorCode(result.code);
      trace?.({ from: 'client', label: '未能核实修订保存', data: { revisionId }, failed: true });
      return { outcome: 'generated', terminationReason: 'save_unknown' };
    }
    serviceRun.saved(revisionId);
    if (!ownsTurn()) return { outcome: 'generated' };
  }
  trace?.({ from: 'client', label: '会话已接受修订', data: { ref, revisionId, summary, created } });
  let playback: PlaybackStatus = 'not_attempted';
  // Someone listening to an older version keeps listening; the new one waits behind its own key.
  if (ownsTurn() && editorIsDraft()) {
    if (!signal.aborted && (!serviceRun || serviceRun.canApply())) {
      onPreparingPlayback();
      trace?.({ from: 'client', label: '尝试播放修订', data: { revisionId } });
      const played = await deps.play(result.code, context, signal).catch(error => {
        trace?.({ from: 'client', label: '播放异常', failed: true, data: traceError(error) });
        return false;
      });
      if (played) playback = 'played';
      else if (!signal.aborted && ownsTurn() && deps.isCurrentSession(ref.sessionId) && !router.isPreviewing?.()) playback = 'failed';
    }
    // When playback could not set the editor, still present the saved revision.
    if (playback !== 'played' && ownsTurn() && editorIsDraft()) {
      router.setEditorCode(result.code);
    }
  }

  if (playback === 'played') onPlayed();
  const playbackFailed = playback === 'failed';
  const appendPlaybackNote = (text: string) => {
    const playbackNote = playbackFailed ? turnMessage('agentRevisionPlaybackFailed', getUiLanguage()) : '';
    return [text, playbackNote].filter(Boolean).join('\n\n');
  };
  // Once accepted, the revision keeps its receipt even if a newer turn starts.
  // This write is keyed by revision and becomes a no-op after rollback/deletion.
  const receipt = { ref, revisionId, status: 'saved' as const, playback };
  const liveSummary = formatExecutionReceipt(created, { ref, status: 'saved', playback: 'not_attempted' }, getUiLanguage());
  trace?.({ from: 'router', to: 'client', label: '更新执行回执', data: receipt, failed: playbackFailed });
  if (serviceRun && !ownsTurn()) return { outcome: 'generated' };
  if (serviceRun || playbackFailed) {
    router.updateReceipt(ref.sessionId, revisionId, playback, appendPlaybackNote(liveSummary), {
      ...(serviceRun ? { systemNotice: savedNoticeKey } : {}),
      ...(playbackFailed ? { playbackFailedNotice: true } : {}),
    });
  } else {
    router.updateReceipt(ref.sessionId, revisionId, playback, appendPlaybackNote(liveSummary));
  }
  if (nextSteps.length && ownsTurn() && deps.isCurrentSession(ref.sessionId)) deps.setCommitSuggestions(nextSteps, ref, revisionId);

  let synthesizedReply: string | undefined;
  if (synthesize && ownsTurn() && !signal.aborted) {
    try {
      trace?.({ from: 'client', to: 'router', label: '交给对话 Agent 综合回复', data: receipt });
      const synthesized = await synthesize(receipt);
      if (ownsTurn() && !signal.aborted) {
        const rawAnswer = typeof synthesized === 'string' ? synthesized : synthesized.text;
        const synthesizedNotice = typeof synthesized === 'string'
          ? undefined
          : (isSystemNoticeKey(synthesized.systemNotice) ? synthesized.systemNotice : undefined);
        trace?.({ from: 'router', to: 'client', label: '返回综合回复', data: { answer: rawAnswer, revisionId, systemNotice: synthesizedNotice } });
        if (synthesizedNotice) {
          router.updateReceipt(
            ref.sessionId,
            revisionId,
            playback,
            appendPlaybackNote(turnStatus(synthesizedNotice, getUiLanguage())),
            {
              inputMode: 'normal',
              suggestions: nextSteps,
              systemNotice: synthesizedNotice,
              ...(playbackFailed ? { playbackFailedNotice: true } : {}),
            },
          );
          if (nextSteps.length && deps.isCurrentSession(ref.sessionId)) deps.setCommitSuggestions(nextSteps, ref, revisionId);
        } else {
          const answerSteps = parseNextSteps(rawAnswer);
          const suggestions = answerSteps.length ? answerSteps : nextSteps;
          const inputMode = isStepwiseChoice(rawAnswer) ? 'choice' : 'normal';
          synthesizedReply = stripNextSteps(rawAnswer);
          router.updateReceipt(ref.sessionId, revisionId, playback, appendPlaybackNote(synthesizedReply), {
            inputMode, suggestions, systemNotice: null, ...(playbackFailed ? { playbackFailedNotice: true } : {}),
          });
          if (suggestions.length && deps.isCurrentSession(ref.sessionId)) deps.setCommitSuggestions(suggestions, ref, revisionId);
        }
      }
    } catch (error) {
      trace?.({ from: 'router', to: 'client', label: '保留原执行回执', data: traceError(error), failed: !signal.aborted });
    }
  }
  return {
    outcome: playback === 'not_attempted' ? 'generated' : playback === 'played' ? 'played' : 'playback_failed',
    finalReply: synthesizedReply,
  };
}

type TurnResult = 'sent' | 'cancelled' | 'failed';

export async function runAgentTurn(input: AgentTurnInput, deps: AgentTurnDeps): Promise<TurnResult> {
  const initialSnapshotLanguage = getLanguageSnapshot().language;
  const submissionUiLanguage = input.submission?.uiLanguage ?? initialSnapshotLanguage;
  const liveUiLanguage = (): InterfaceLanguage => {
    const current = getLanguageSnapshot().language;
    if (current !== initialSnapshotLanguage) return current;
    return submissionUiLanguage;
  };
  const sessionId = deps.getCurrentId();
  const base = deps.router.snapshot();
  if (!sessionId || !base || base.id !== sessionId) return 'failed';

  // The revision baseline is the editor state at turn start. Capture it once:
  // reading live code after the async agent call would include later user edits.
  const router = deps.router;
  const useService = deps.codex && serviceRunEnabled(deps.analyticsOwnerKey, sessionId);
  const login = useService ? imageOwner() : undefined;
  const web = useService ? isWebSearchEnabled() : undefined;
  let snapshot = base;
  const editorCode = input.initialCode ?? router.getLiveEditorCode();
  const beforeCode = editorCode;
  const previousTurnId = base.localTurnId;

  // A hand edit since the last take becomes a version of its own before this
  // turn builds on it: it keeps its widget in the reading, and the turn — its
  // receipt, its commit guard — knows the code it starts from was the user's.
  if (snapshot && input.initialCode === undefined && !input.skipAddMessage) {
    const lastTake = draftBaseCode(snapshot.messages);
    const recorded = lastTake !== null && editorCode !== lastTake
      ? deps.prepareManualEdit?.(snapshot.id, lastTake, editorCode)
      : undefined;
    if (recorded) {
      const now = Date.now();
      snapshot = {
        ...snapshot,
        revisions: [...(snapshot.revisions ?? []), {
          id: recorded.revisionId, beforeCode: lastTake!, afterCode: editorCode, playbackStatus: 'not_attempted', createdAt: now,
        }],
        messages: [...snapshot.messages, {
          id: recorded.messageId, role: 'assistant', content: turnStatus('manualEditSaved', submissionUiLanguage),
          systemNotice: 'manualEditSaved', code: editorCode,
          revisionId: recorded.revisionId, manualEdit: true, timestamp: now,
        }],
      };
    }
  }

  // Snapshot history BEFORE the user message is written, so the current turn is
  // not echoed back into its own history.
  const history: ConversationTurn[] | undefined = input.includeHistory
    ? input.suppliedHistory ?? deps.snapshotHistory()
    : undefined;

  const { provider, model } = deps.getModelConfig();
  const turnId = analyticsId() ?? crypto.randomUUID();
  const initialStage: RouterStage = input.submission?.prepare || input.images?.length || input.humming
    ? 'preparing'
    : 'submitting';
  const controller = deps.beginLoading(sessionId, turnId, initialStage);
  const signal = login ? AbortSignal.any([controller.signal, login.signal]) : controller.signal;
  const ownsTurn = () => deps.isCurrentController(sessionId, controller, turnId)
    && (!login || (!login.signal.aborted && (login.uid === undefined || 'user:' + login.uid === deps.analyticsOwnerKey)));
  const startedAt = Date.now();
  const context = { ...analyticsContext(sessionId, deps.analyticsOwnerKey), turn_id: turnId };
  const submission = input.submission;
  const cancel = () => controller.abort();
  submission?.signal?.addEventListener('abort', cancel, { once: true });
  let insertion;
  try {
    submission?.signal?.throwIfAborted();
    if (input.skipAddMessage && !input.messageId) throw new TurnSubmissionError('invalid_target');
    const draft = await submission?.prepare?.(signal);
    signal.throwIfAborted();
    insertion = await deps.acceptTurn(input.text, {
      codeAtSend: beforeCode,
      ...(input.selectedChoice ? { selectedChoice: true } : {}),
      ...(!input.selectedChoice && input.images?.length ? { images: input.images } : {}),
      ...(!input.selectedChoice && input.humming ? { humming: input.humming } : {}),
    }, { base, snapshot, turnId, serviceRun: useService, retryId: input.skipAddMessage ? input.messageId : undefined,
      signal, draft, replacements: input.replacements });
  } catch (error) {
    deps.endLoading(sessionId, controller);
    if (signal.aborted || isUserAbort(error, signal)) return 'cancelled';
    throw error;
  } finally {
    // Composer lifetime ends here. Switching sessions after acceptance must
    // not cancel a background turn or resurrect its consumed recording.
    submission?.signal?.removeEventListener('abort', cancel);
  }
  const messageId = insertion.id;
  const ref = { sessionId, messageId, turnId };
  try {
    submission?.onAccepted?.();
  } catch (error) {
    console.error('[agent] accepted turn observer failed', error);
  }
  if (ownsTurn() && deps.isCurrentSession(sessionId)) {
    deps.resetSuggestions();
  }
  let localTrace: LocalAgentTrace | undefined;
  if (import.meta.env.DEV && !input.trace) {
    try {
      localTrace = deps.beginLocalTrace?.(sessionId);
    } catch { /* Local diagnostics must not affect the turn. */ }
  }
  const trace = import.meta.env.DEV ? input.trace ?? localTrace?.trace : undefined;
  trace?.({ from: 'client', label: '开始回合', data: {
    sessionId, messageId, turnId: ref?.turnId ?? context.turn_id, entryPoint: input.entryPoint,
    text: input.text, imageCount: input.images?.length ?? 0, humming: input.humming, provider, model,
  } });
  const analyticsBase = {
    context,
    input_mode: beforeCode.trim() ? 'revise' : 'create',
    image_count: input.images?.length ?? 0,
    entry_point: input.entryPoint,
    provider,
    model,
    has_existing_code: beforeCode.trim().length > 0,
    has_history: Boolean(history?.length),
  } as const;
  let codexResult: CodexResult | undefined;
  let serviceRun: ServiceRun | undefined;
  let acceptedLocally = false;
  let imageReadingSummary: string | undefined;
  let hummingReadingSummary: string | undefined = input.humming
    ? hummingTakes(input.humming)
      .filter(isTranscribedHumming)
      .map(take => summarizeHummingTake(take, 8))
      .join('\n')
      .slice(0, 500) || undefined
    : undefined;
  let firstTurnNotified = false;
  const canNameFirstTurn = Boolean(
    input.onFirstTurnCompleted
    && ((insertion.isFirstUserMessage && !input.skipAddMessage)
      || (insertion.isFirstMessageRetry && input.skipAddMessage)),
  );
  const notifyFirstTurnCompleted = (firstReply?: string) => {
    if (firstTurnNotified || !canNameFirstTurn || signal.aborted || !ownsTurn()) return;
    firstTurnNotified = true;
    const attachmentSummary = [imageReadingSummary, hummingReadingSummary].filter(Boolean).join('\n').slice(0, 800) || undefined;
    input.onFirstTurnCompleted?.({
      messageId,
      turnId,
      ...(firstReply?.trim() ? { firstReply: firstReply.trim() } : {}),
      ...(attachmentSummary ? { attachmentSummary } : {}),
      uiLanguage: submissionUiLanguage,
    });
  };
  let outcome: AgentTurnOutcome = 'agent_failed';
  let iterations = 0;
  let requestRetryCount = 0;
  let toolFailureCount = 0;
  let terminationReason = 'exception';
  let stage = 'request';
  const routerMetrics: Pick<AgentTurnFinishedProperties,
    'route' | 'preparation_ms' | 'router_request_count' | 'router_duration_ms'
    | 'router_input_tokens' | 'router_output_tokens' | 'first_answer_ms' | 'time_to_play_ms'
  > = {};
  let failure: Pick<AgentTurnFinishedProperties, 'error_code' | 'failure_stage' | 'http_status'> = {};

  safelyTrackAnalytics(() => deps.trackAgentTurnStarted(analyticsBase));

  let disposeProgress: (() => void) | undefined;
  const onAbortProgress = () => disposeProgress?.();
  signal.addEventListener('abort', onAbortProgress, { once: true });
  if (deps.codex) beginTurnUiTelemetry(turnId);

  try {
    signal.throwIfAborted();
    if (!ownsTurn()) return 'cancelled';
    const onProgress = deps.makeProgressHandler(sessionId, () => ownsTurn() && !signal.aborted);
    disposeProgress = (onProgress as { dispose?: () => void }).dispose;
    const humming = projectHummingAttachment(input.humming) ?? undefined;
    const reportProgress = (event: ProgressEvent) => {
      if (event.kind === 'router_request') {
        routerMetrics.router_request_count = (routerMetrics.router_request_count ?? 0) + 1;
        routerMetrics.router_duration_ms = (routerMetrics.router_duration_ms ?? 0) + event.durationMs;
        if (event.usage) {
          routerMetrics.router_input_tokens = (routerMetrics.router_input_tokens ?? 0) + event.usage.inputTokens;
          routerMetrics.router_output_tokens = (routerMetrics.router_output_tokens ?? 0) + event.usage.outputTokens;
        }
        return;
      }
      if (event.kind === 'route_decision') {
        routerMetrics.route = event.route;
        routerMetrics.preparation_ms = event.preparationMs;
        return;
      }
      if (!ownsTurn() || signal.aborted) return;
      if (event.kind === 'iteration') iterations = event.index;
      if (event.kind === 'request_retry') requestRetryCount++;
      if (event.kind === 'tool_result' && !event.ok) toolFailureCount++;
      if (event.kind === 'request_retry' || event.kind === 'warn' || event.kind === 'iteration'
        || event.kind === 'request_attempt_discarded') {
        trace?.({ from: iterations === 0 ? 'router' : 'session', label: {
          request_retry: '重试模型请求', warn: '运行提示', iteration: '开始生成迭代', request_attempt_discarded: '丢弃未完成的模型响应',
        }[event.kind], data: event });
      }
      if (event.kind === 'router_progress' || event.kind === 'router_stage' || event.kind === 'code_draft'
        || event.kind === 'router_reply_delta' || event.kind === 'router_reply_complete' || event.kind === 'router_reply_reset') onProgress(event);
    };
    const request: ConversationRequest = {
      uiLanguage: submissionUiLanguage,
      ref,
      text: input.text,
      entryPoint: input.entryPoint,
      moodContext: input.moodContext,
      ...conversationContext(snapshot, ref, beforeCode, Boolean(input.skipAddMessage), input.initialRevisionId),
      history,
      images: input.images,
      humming,
      ...(history && snapshot && { earlierHumming: earlierHummingOf(snapshot.messages, ref.messageId) }),
      ownerKey: deps.analyticsOwnerKey,
      signal,
      onFindings: findings => {
        if (!ownsTurn() || signal.aborted) return;
        if (findings.imageReadings?.length) {
          imageReadingSummary = findings.imageReadings
            .map(reading => reading.observation)
            .filter(Boolean)
            .join('\n')
            .slice(0, 500) || imageReadingSummary;
        }
        router.saveFindings?.(ref, findings);
      },
      // A reading stays on the message whose takes it read, for later turns.
      onHummingRead: (targetMessageId, read) => {
        if (!ownsTurn() || signal.aborted) return;
        if (targetMessageId === messageId) {
          hummingReadingSummary = hummingTakes(read)
            .filter(isTranscribedHumming)
            .map(take => summarizeHummingTake(take, 8))
            .join('\n')
            .slice(0, 500) || hummingReadingSummary;
        }
        router.saveFindings?.({ ...ref, messageId: targetMessageId }, { humming: read });
      },
      onProgress: reportProgress,
      trace,
    };
    const expectedRevisionId = input.skipAddMessage ? input.initialRevisionId : snapshot?.revisions?.at(-1)?.id;
    if (deps.codex) {
      const { CodexResearch } = await import('../services/codex-research');
      const prior = snapshot?.messages ?? [];
      const cut = prior.findIndex(m => m.id === ref.messageId);
      const research = new CodexResearch(request,
        (cut < 0 ? prior : prior.slice(0, cut)).flatMap(m => m.studioResearch ?? []),
        refs => { if (ownsTurn() && !signal.aborted) router.saveFindings?.(ref, { studioResearch: refs }); }, web);
      request.codexResearch = research;
      const revisionIds = snapshot.revisions?.map(revision => revision.id) ?? [];
      if (input.skipAddMessage) revisionIds.splice(expectedRevisionId ? revisionIds.indexOf(expectedRevisionId) + 1 : 0);
      if (useService) {
        const { runCodexConversation } = await import('../services/codex-run');
        const matches = () => {
          if (!ownsTurn() || signal.aborted || !deps.isCurrentSession(sessionId)
            || router.getLiveEditorCode() !== editorCode) return false;
          const live = deps.liveSession?.(sessionId);
          return !deps.liveSession || !!live && live.id === sessionId && live.localTurnId === ref.turnId
            && live.messages.findLast(m => m.role === 'user')?.id === ref.messageId
            && live.code === (input.initialCode ?? snapshot.code)
            && live.revisions?.at(-1)?.id === expectedRevisionId;
        };
        serviceRun = await runCodexConversation(request, research, {
          previousTurnId, sessionTitle: snapshot.title, revisionId: expectedRevisionId ?? null,
          revisionIds,
        }, ownsTurn, async () => matches() && (!router.checkCodexBase || await router.checkCodexBase(ref)) && matches());
      } else {
        const { createCodexRouter } = await import('../services/codex-router');
        let deepSeekSession = false;
        const codexRouter = createCodexRouter(request, value => { deepSeekSession = value; });
        request.nativeRouter = codexRouter;
        request.auditionSession = codexRouter.audition;
        const runCodexSession = async ({ instruction, onProgress, readers, selectedId }: SessionExecutionTask) => {
          const readHumming = deepSeekSession && readers?.schemas.some(s => s.function.name === 'readHumming')
            ? (takes?: number[]) => readers.read('readHumming', { takes }) : undefined;
          if (request.codexResearch && readers) request.codexResearch.reader = readers.read;
          const { runCodexTurn } = await import('../services/codex-client');
          codexResult = await runCodexTurn({ ...request, onProgress }, {
            sessionTitle: snapshot?.title, code: beforeCode, revisionId: expectedRevisionId ?? null, revisionIds,
          }, () => {
            if (!ownsTurn() || signal.aborted) return false;
            if (deps.isCurrentSession(sessionId) && router.getLiveEditorCode() !== editorCode) return false;
            const live = deps.liveSession?.(sessionId);
            return !deps.liveSession || (live?.messages.findLast(m => m.role === 'user')?.id === ref.messageId
              && (live?.revisions?.at(-1)?.id === expectedRevisionId));
          }, instruction, readHumming, 'compose', selectedId);
          return codexResult;
        };
        request.executeSession = async task => {
          const { routed, summary } = await runCodexSession(task);
          if (routed.kind === 'reply') {
            return { code: beforeCode, explanation: routed.text, committed: false, iterations: 1, terminationReason: 'text_reply' };
          }
          return { ...routed.result, explanation: summary ?? '' };
        };
      }
    }
    const routed = serviceRun?.routed ?? await router.run(request);
    if (routed.kind === 'reply') {
      if (signal.aborted || !ownsTurn()) {
        outcome = 'aborted';
        terminationReason = 'aborted';
        if (ownsTurn()) {
          deps.finalizeLastAssistantMessage(
            turnMessage('interrupted', liveUiLanguage()), sessionId, context.turn_id, undefined, undefined, 'interrupted',
          );
        }
        return 'cancelled';
      }
      routerMetrics.first_answer_ms = Date.now() - startedAt;
      outcome = 'answered';
      terminationReason = routed.route === 'inspect' ? 'session_inspection' : 'text_reply';
      const replyNotice = isSystemNoticeKey(routed.systemNotice) ? routed.systemNotice : undefined;
      publishRouterAnswer(deps, replyNotice ? turnStatus(replyNotice, liveUiLanguage()) : routed.text, ref, replyNotice);
      acceptedLocally = true;
      notifyFirstTurnCompleted(replyNotice ? undefined : stripNextSteps(routed.text));
      return 'sent';
    }
    const { result } = routed;
    iterations = result.iterations;
    terminationReason = result.terminationReason ?? (result.committed ? 'committed' : 'no_commit');
    if (terminationReason === 'validation_failed') failure = { failure_stage: 'validation', error_code: 'validation_failed' };
    if (terminationReason === 'timeout') failure = { failure_stage: 'agent_loop', error_code: 'timeout' };

    if (signal.aborted || !ownsTurn()) {
      outcome = 'aborted';
      terminationReason = 'aborted';
      if (ownsTurn()) {
        deps.finalizeLastAssistantMessage(
          turnMessage('interrupted', liveUiLanguage()), sessionId, context.turn_id, undefined, undefined, 'interrupted',
        );
      }
      return 'cancelled';
    }

    stage = 'result';
    const completion = await applyRoutedExecution(router, deps, routed, liveUiLanguage, ref, {
      beforeCode,
      expectedCode: input.initialCode ?? snapshot?.code ?? beforeCode,
      expectedRevisionId,
      editorCode,
    }, ownsTurn, signal, context,
    () => { acceptedLocally = true; routerMetrics.first_answer_ms = Date.now() - startedAt; },
    () => reportProgress({ kind: 'router_stage', stage: 'playback' }),
    () => { routerMetrics.time_to_play_ms = Date.now() - startedAt; }, trace, serviceRun);
    // A no-change Session is still a confirmed native turn when Router delivered it.
    if (completion.outcome === 'not_committed' && routed.status === 'no_change') acceptedLocally = true;
    outcome = completion.outcome;
    terminationReason = completion.terminationReason ?? terminationReason;
    if (outcome === 'playback_failed') failure = {
      failure_stage: 'playback',
      error_code: deps.engineStatus() === 'ready' ? 'playback_failed' : 'engine_unavailable',
    };
    if (outcome !== 'aborted' && outcome !== 'agent_failed') {
      notifyFirstTurnCompleted(completion.finalReply);
    }
  } catch (e: unknown) {
    trace?.({ from: 'client', label: signal.aborted ? '回合已取消' : '回合异常',
      failed: !signal.aborted, data: traceError(e) });
    if (!ownsTurn() || isUserAbort(e, signal)) {
      outcome = 'aborted';
      terminationReason = 'aborted';
      if (ownsTurn()) {
        deps.finalizeLastAssistantMessage(
          turnMessage('interrupted', liveUiLanguage()), sessionId, context.turn_id, undefined, undefined, 'interrupted',
        );
      }
    } else {
      outcome = 'agent_failed';
      terminationReason = 'exception';
      failure = { failure_stage: stage, ...analyticsError(e) };
      const errMsg = e instanceof Error ? e.message : t('requestFailed');
      const classified = classifyAgentResponseError(e);
      const explicitNotice = e instanceof Error ? (e as Error & { systemNotice?: unknown }).systemNotice : undefined;
      const finalNotice: SystemNoticeKey = isSystemNoticeKey(explicitNotice)
        ? explicitNotice
        : (deps.codex && classified === 'agentResponseFailed' ? 'codexTurnFailed' : classified);
      console.error('[agent] Request failed', {
        provider,
        model,
        errorName: e instanceof Error ? e.name : typeof e,
        errorMessage: errMsg,
      });
      deps.finalizeLastAssistantMessage(turnStatus(finalNotice, liveUiLanguage()), sessionId, context.turn_id, undefined, {
        kind: 'agent',
        stage,
        errorCode: failure.error_code,
        errorName: e instanceof Error ? e.name : typeof e,
        errorMessage: errMsg.slice(0, 1000),
        provider,
        model,
        turnId: context.turn_id,
        sessionId,
        at: Date.now(),
      }, finalNotice);
    }
  } finally {
    signal.removeEventListener('abort', onAbortProgress);
    disposeProgress?.();
    await serviceRun?.close(acceptedLocally);
    if (codexResult && !acceptedLocally) {
      try {
        await codexResult.undo();
      } catch (error) {
        trace?.({ from: 'client', label: 'Codex 回退失败', failed: true, data: traceError(error) });
        if (ownsTurn()) {
          deps.finalizeLastAssistantMessage(
            turnMessage('codexUpdatedInAnotherTab', liveUiLanguage()),
            sessionId,
            context.turn_id,
            undefined,
            undefined,
            'codexUpdatedInAnotherTab',
          );
        }
      }
    }
    trace?.({ from: 'client', label: '回合结束', durationMs: Date.now() - startedAt,
      failed: outcome === 'agent_failed' || outcome === 'playback_failed',
      data: { outcome, terminationReason, iterations, requestRetryCount, toolFailureCount, failure } });
    localTrace?.finish();
    const finishedProperties: AgentTurnFinishedProperties = {
      ...analyticsBase,
      outcome,
      duration_ms: Date.now() - startedAt,
      iterations,
      request_retry_count: requestRetryCount,
      tool_failure_count: toolFailureCount,
      termination_reason: terminationReason,
      ...failure,
      ...routerMetrics,
    };
    safelyTrackAnalytics(() => deps.trackAgentTurnFinished(finishedProperties));
    // The indicator goes down before the turn is saved, not after. The
    // checkpoint is a cloud round trip, and behind it the thinking indicator
    // outlived the message that ended the turn — pressing stop wrote "已中断"
    // above a spinner that then hung there until the network answered.
    // Ordering is unaffected: the checkpoint reads its snapshot inside a state
    // updater queued after every message this turn wrote, whenever it runs.
    const shouldCheckpoint = ownsTurn();
    deps.endLoading(sessionId, controller);
    if (deps.codex) markTurnUiStateSettled(turnId);
    try {
      if (shouldCheckpoint) {
        // The Codex workspace has already settled. Release the composer and
        // cross-tab turn lock after local persistence, even on a slow cloud save.
        const checkpoint = deps.checkpointSession(sessionId);
        if (deps.codex) void checkpoint.catch(() => {});
        else await checkpoint;
        if (ref) await router.flushLocalWrites(sessionId);
      }
    } finally {
      if (deps.codex) finishTurnUiTelemetry(turnId);
    }
  }
  if (outcome === 'aborted') return 'cancelled';
  // Playback can fail after the revision and its message were accepted.
  return outcome === 'agent_failed' || outcome === 'not_committed' ? 'failed' : 'sent';
}

// ── React hook wrapper ───────────────────────────────────────────────────────

export interface UseAgentRunnerConfig {
  codex?: boolean;
  liveSession?: AgentTurnDeps['liveSession'];
  localDiagnostics?: boolean;
  beginLocalTrace?: AgentTurnDeps['beginLocalTrace'];
  analyticsOwnerKey?: string;
  strudel: ReturnType<typeof useStrudel>;
  sessions: ReturnType<typeof useSessions>;
  getLiveEditorCode?: () => string;
  isPreviewing?: () => boolean;
  isOwnerActive?: () => boolean;
  abortControllersRef: MutableRefObject<Map<string, AbortController>>;
  currentIdRef: MutableRefObject<string | null>;
  setLoadingSessions: Dispatch<SetStateAction<Set<string>>>;
  setCommitSuggestions: Dispatch<SetStateAction<string[] | null>>;
  makeProgressHandler: (sessionId: string, canPublish?: () => boolean) => (e: ProgressEvent) => void;
}

export function createAgentTurnDeps(cfg: UseAgentRunnerConfig): AgentTurnDeps {
  const {
    strudel,
    sessions,
    abortControllersRef,
    currentIdRef,
    setLoadingSessions,
    setCommitSuggestions,
    makeProgressHandler,
  } = cfg;

  return {
    codex: cfg.codex,
    liveSession: cfg.liveSession,
    beginLocalTrace: cfg.beginLocalTrace,
    analyticsOwnerKey: cfg.analyticsOwnerKey,
    router: {
      run: runConversationTurn,
      snapshot: () => sessions.currentSession,
      saveFindings: sessions.setMessageFindings,
      commit: sessions.commitAgentRevision,
      checkCodexBase: sessions.checkCodexBase,
      verifyCodexRevision: sessions.verifyCodexRevision,
      updateReceipt: sessions.updateAgentReceipt,
      flushLocalWrites: sessions.flushLocalWrites,
      getLiveEditorCode: cfg.getLiveEditorCode ?? (() => strudel.code),
      isPreviewing: cfg.isPreviewing,
      setEditorCode: strudel.setCode,
    },
    makeProgressHandler,
    play: (code, context, signal) => strudel.play(code, 'agent', context, signal),
    engineStatus: () => strudel.engineStatus,
    getCurrentId: () => sessions.currentId,
    isCurrentSession: (id) => id === currentIdRef.current,
    snapshotHistory: () => conversationHistoryFromMessages(sessions.currentSession?.messages ?? []),
    acceptTurn: sessions.acceptTurn,
    prepareManualEdit: () => ({ revisionId: 'rev-' + crypto.randomUUID(), messageId: 'msg-' + crypto.randomUUID() }),
    finalizeLastAssistantMessage: (text, id, turnId, mode, failure, systemNotice) => systemNotice
      ? sessions.finalizeLastAssistantMessage(text, id, turnId, mode, failure, systemNotice)
      : failure
        ? sessions.finalizeLastAssistantMessage(text, id, turnId, mode, failure)
        : mode
          ? sessions.finalizeLastAssistantMessage(text, id, turnId, mode)
          : sessions.finalizeLastAssistantMessage(text, id, turnId),
    checkpointSession: (id) => sessions.checkpointSession(id),
    beginLoading: (id, turnId, initialStage = 'submitting') => {
      sessions.updateLiveRouterProgress?.(id, () => ({ turnId, stage: initialStage }));
      setLoadingSessions((prev) => new Set(prev).add(id));
      const controller = new AbortController();
      abortControllersRef.current.get(id)?.abort();
      abortControllersRef.current.set(id, controller);
      return controller;
    },
    endLoading: (id, controller) => {
      if (abortControllersRef.current.get(id) === controller) {
        sessions.updateLiveRouterProgress?.(id);
        abortControllersRef.current.delete(id);
        setLoadingSessions((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    isCurrentController: (id, controller, turnId) => (cfg.isOwnerActive?.() ?? true)
      && abortControllersRef.current.get(id) === controller
      && (sessions.hasSession?.(id, turnId) ?? true),
    resetSuggestions: () => setCommitSuggestions(null),
    setCommitSuggestions: (steps, ref, revisionId) =>
      sessions.publishRevisionSuggestions(ref, revisionId, () => setCommitSuggestions(steps)),
    getModelConfig: () => {
      if (cfg.codex) return { provider: 'openai', model: import.meta.env.DEV ? 'codex-local' : 'codex-cloud' };
      const c = getActiveModelConfig();
      return { provider: c.provider, model: c.model };
    },
    trackAgentTurnStarted: cfg.localDiagnostics ? () => undefined : trackAgentTurnStarted,
    trackAgentTurnFinished: cfg.localDiagnostics ? () => undefined : trackAgentTurnFinished,
  };
}

/**
 * Captures the stateful collaborators once and exposes a narrow `run(input)`.
 * Mirrors the pure-core + thin-hook split used by useReplay.
 */
export function useAgentRunner(cfg: UseAgentRunnerConfig): (input: AgentTurnInput) => Promise<TurnResult> {
  const { analyticsOwnerKey } = cfg;
  const ownerScope = useRef(analyticsOwnerKey);
  const latest = useRef(cfg.sessions.sessions);
  const { abortControllersRef, setLoadingSessions } = cfg;
  useLayoutEffect(() => {
    // A deleted session can go silent during decision. Cancel without
    // waiting for the next network frame or the remote deletion queue.
    if (cfg.codex && latest.current !== cfg.sessions.sessions) {
      for (const [id, controller] of abortControllersRef.current) {
        const prior = latest.current.find(s => s.id === id);
        if (prior?.localTurnId && prior.messages.findLast(m => m.role === 'user')?.codexTurnId === prior.localTurnId
          && !cfg.sessions.sessions.some(s => s.id === id)) controller.abort();
      }
    }
    latest.current = cfg.sessions.sessions;
  });
  const { updateLiveRouterProgress } = cfg.sessions;
  useLayoutEffect(() => {
    ownerScope.current = analyticsOwnerKey;
    const controllers = abortControllersRef.current;
    return () => {
      const ids = [...controllers.keys()];
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      for (const id of ids) updateLiveRouterProgress?.(id);
      if (ids.length) setLoadingSessions(previous => {
        const next = new Set(previous);
        for (const id of ids) next.delete(id);
        return next;
      });
    };
  }, [abortControllersRef, setLoadingSessions, updateLiveRouterProgress, analyticsOwnerKey]);

  return useCallback((input: AgentTurnInput) => runAgentTurn(input, createAgentTurnDeps({
    ...cfg,
    liveSession: id => latest.current.find(session => session.id === id),
    isOwnerActive: () => ownerScope.current === cfg.analyticsOwnerKey,
  })), [cfg]);
}
