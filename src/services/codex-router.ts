import type { AuditionRequest, CodexAudition } from '../../shared/codex-audition';
import { codexSessionId } from '../../shared/codex-files';
import { findCandidateSound, formatScoreVoiceSound } from '../lib/conversation-sounds';
import { bindReadDeadline, DecisionError, routerTimeouts, validateDecision, type DecisionFailure, type RouterFunction } from '../../shared/codex-decision';
import { createTimeoutSignal } from '../../shared/codex-stream';
import { InvalidRouterResponse } from '../agent/router';
import type { LLMCaller } from '../agent/loop';
import { isZh, t } from '../lib/i18n';
import { redactTraceSecrets } from '../lib/agent-trace';
import type { SystemNoticeKey } from '../lib/system-notice';
import { CodexClientError, CodexStreamError, localError } from './codex-error';
import { createUserAbortError, post, readEvents } from './codex-client';
import { ClientStreamTracker } from './codex-stream-telemetry';
import type { ConversationRequest } from './llm';

type ResponseMessage =
  | import('../../shared/codex-decision').RouterRead
  | import('../../shared/codex-research').ResearchEvent
  | { type: 'decision_failure'; data: DecisionFailure }
  | { type: 'delta' | 'result'; text: string; deepSeekSession?: boolean }
  | { type: 'error'; error: string; code?: string };

function replyFailure(uiLanguage?: string) {
  return new CodexClientError('reply_failed', { uiLanguage });
}

export function parseCodexDecision(text: string, functions: RouterFunction[], uiLanguage?: string) {
  const isChinese = uiLanguage ? uiLanguage === 'zh' : isZh();
  try {
    const result = validateDecision(text, functions, isChinese);
    if (result.reply !== undefined) return { content: result.reply, toolCalls: [] };
    return { content: null, toolCalls: [{ id: crypto.randomUUID(), name: result.name, arguments: JSON.stringify(result.arguments) }] };
  } catch (error) {
    if (error instanceof DecisionError) {
      const invalid = new InvalidRouterResponse(t('codexReplyFailed', uiLanguage)) as InvalidRouterResponse & {
        systemNotice?: SystemNoticeKey;
      };
      invalid.systemNotice = 'codexReplyFailed';
      throw invalid;
    }
    throw error;
  }
}

export function createCodexRouter(request: ConversationRequest, onSession?: (deepSeek: boolean) => void) {
  const runId = crypto.randomUUID();
  const sessionId = codexSessionId(request.ownerKey, request.ref.sessionId);
  const uiLanguage = request.uiLanguage ?? (isZh() ? 'zh' : 'en');
  const isChinese = uiLanguage === 'zh';
  let sequence = 0;
  let tail = Promise.resolve();
  let read: import('../agent/router').RouterReader | undefined;
  const caller = (phase: 'decision' | 'progress' | 'delivery', audition?: AuditionRequest): LLMCaller => ({
    managesRouterRequest: true,
    bindRouterReader: reader => { read = reader; },
    chatWithTools(...args: Parameters<LLMCaller['chatWithTools']>) {
      const [messages, tools, onDelta, , stop] = args;
      const cancellation = stop ? AbortSignal.any([request.signal, stop]) : request.signal;
      const run = tail.then(async () => {
        cancellation.throwIfAborted();
        const functions = tools.map(tool => tool.function);
        const input = JSON.stringify(audition ? { phase, audition } : { phase, instructions: messages[0]?.content, ...(functions.length && { functions }),
          messages: phase === 'decision' ? messages.slice(1) : messages.slice(-1) });
        const body = { sessionId, runId, researchScope: phase === 'decision' ? request.codexResearch?.scope : undefined, webTurnId: request.ref.turnId, sequence: String(++sequence), phase, locale: uiLanguage, input };
        request.trace?.({ from: 'router', label: 'Codex Agent · ' + phase, data: { runId, sequence, chars: input.length } });
        const failed = new AbortController();
        const phaseTimeout = createTimeoutSignal(routerTimeouts[phase].client);
        const signal = AbortSignal.any([cancellation, failed.signal, phaseTimeout.signal]);
        const tracker = new ClientStreamTracker({ route: 'router', phase, turnId: request.ref.turnId });
        let settled = false;
        let hadProgress = false;
        const handle = async (event: import('../../shared/codex-decision').RouterRead) => {
          if (phase !== 'decision' || !read || !functions.some(fn => fn.name === event.tool)) throw replyFailure(uiLanguage);
          const started = performance.now();
          const localTimeout = typeof event.timeoutMs === 'number' && event.timeoutMs > 0
            ? AbortSignal.timeout(event.timeoutMs) : undefined;
          const readSignal = localTimeout
            ? bindReadDeadline(AbortSignal.any([signal, localTimeout]), event.timeoutMs)
            : signal;
          const timeoutResult = () => ({
            failed: 'yes',
            result: isChinese ? '本次读取超时，未取得有效结果。' : 'This read timed out without usable evidence.',
          });
          const reply = await read(event.tool, event.args, readSignal).then(
            result => localTimeout?.aborted ? timeoutResult() : { result },
            () => localTimeout?.aborted ? timeoutResult() : ({
              failed: 'yes', result: isChinese ? '本次读取失败，未取得资料。' : 'This read failed. No evidence returned.',
            }),
          );
          if (signal.aborted || settled) return;
          request.trace?.({ from: 'tool', label: 'Codex Agent · ' + event.tool, failed: 'failed' in reply,
            durationMs: performance.now() - started, data: { args: event.args } });
          try {
            await post('router', { phase: 'readResult', sessionId, runId, webTurnId: body.webTurnId,
              sequence: body.sequence, token: event.token, ...reply }, signal, request.trace, { traceId: tracker.traceId, uiLanguage });
          } catch (error) {
            if ((localTimeout?.aborted && !signal.aborted) || settled) return;
            throw error;
          }
        };
        try {
          const response = await post('router', body, signal, request.trace, { tracker, uiLanguage, userSignal: cancellation });
          for await (const event of readEvents<ResponseMessage>(response, {
            tracker,
            uiLanguage,
            userSignal: cancellation,
            totalSignal: phaseTimeout.signal,
          })) {
            if (cancellation.aborted) {
              tracker.markStreamClose('aborted', 'user_abort');
              throw createUserAbortError(cancellation.reason);
            }
            if (failed.signal.aborted) throw failed.signal.reason;
            if (signal.aborted) {
              tracker.markStreamClose('total_timeout', 'total_timeout');
              throw new CodexStreamError('total_timeout', {
                uiLanguage,
                traceId: tracker.traceId,
                reason: 'reply_timeout',
                uncertainOutcome: true,
              });
            }
            if (event.type === 'routerRead') {
              hadProgress = true;
              // Codex can issue independent calls together. Never block the event stream on an earlier read.
              void handle(event).catch(error => {
                if (!settled) failed.abort(error);
              });
              continue;
            }
            if (event.type === 'research' || event.type === 'researchStatus') {
              hadProgress = true;
              request.codexResearch?.receive(event, 'router');
              continue;
            }
            if (event.type === 'decision_failure') {
              hadProgress = true;
              request.trace?.({
                from: 'router',
                label: 'Codex Agent · decision 校验失败',
                failed: true,
                durationMs: event.data.durationMs,
                data: {
                  runId,
                  sequence,
                  ...event.data,
                  raw: typeof event.data.raw === 'string' ? redactTraceSecrets(event.data.raw) : event.data.raw,
                },
              });
              continue;
            }
            if (event.type === 'error') {
              settled = true;
              phaseTimeout.clear();
              tracker.markTerminalFrame('error');
              tracker.setCloseReason('terminal_frame');
              throw localError(event.error, event.code, uiLanguage);
            }
            if (event.type === 'delta') {
              hadProgress = true;
              if (phase !== 'decision') onDelta?.(event.text);
              continue;
            }
            if (event.type === 'result') {
              if (typeof event.text !== 'string') {
                settled = true;
                phaseTimeout.clear();
                tracker.markTerminalFrame('result');
                tracker.setCloseReason('invalid_json');
                throw replyFailure(uiLanguage);
              }
              settled = true;
              phaseTimeout.clear();
              tracker.markTerminalFrame('result');
              tracker.setCloseReason('terminal_frame');
              if (typeof event.deepSeekSession === 'boolean') onSession?.(event.deepSeekSession);
              if (phase === 'decision') return parseCodexDecision(event.text, functions, uiLanguage);
              if (!event.text.trim()) throw replyFailure(uiLanguage);
              return { content: event.text, toolCalls: [] };
            }
          }
          if (cancellation.aborted) {
            tracker.markStreamClose('aborted', 'user_abort');
            throw createUserAbortError(cancellation.reason);
          }
          if (failed.signal.aborted) throw failed.signal.reason;
          if (signal.aborted) {
            tracker.markStreamClose('total_timeout', 'total_timeout');
            throw new CodexStreamError('total_timeout', {
              uiLanguage,
              traceId: tracker.traceId,
              reason: 'reply_timeout',
              uncertainOutcome: true,
            });
          }
          const kind = hadProgress ? 'progress_only_eof' : 'empty_stream';
          tracker.setCloseReason(kind);
          throw new CodexStreamError(kind, {
            uiLanguage,
            traceId: tracker.traceId,
            uncertainOutcome: true,
          });
        } catch (error) {
          if (cancellation.aborted) {
            tracker.markStreamClose('aborted', 'user_abort');
            throw createUserAbortError(cancellation.reason);
          }
          // Once a terminal business error/result has been received, never let
          // cleanup-time timeouts overwrite it.
          if (settled) throw error;
          if (failed.signal.aborted) throw failed.signal.reason;
          if (error instanceof CodexStreamError) throw error;
          if (signal.aborted) {
            tracker.markStreamClose('total_timeout', 'total_timeout');
            throw new CodexStreamError('total_timeout', {
              uiLanguage,
              traceId: tracker.traceId,
              reason: 'reply_timeout',
              uncertainOutcome: true,
            });
          }
          throw error;
        } finally {
          phaseTimeout.clear();
          settled = true;
          tracker.finish();
        }
      });
      tail = run.then(() => {}, () => {});
      return run;
    },
  });
  return Object.assign(caller, {
    async audition(task: AuditionRequest): Promise<CodexAudition> {
      const result = await caller('delivery', task).chatWithTools([], []);
      const preview: CodexAudition = JSON.parse(result.content ?? '{}');
      if (!Array.isArray(preview.candidates)) throw replyFailure(uiLanguage);
      const checked = await Promise.all(preview.candidates.map(async pick => {
        const sound = await findCandidateSound(pick.variantId).catch(() => undefined);
        return sound && formatScoreVoiceSound(sound) === pick.sound ? pick : undefined;
      }));
      request.signal.throwIfAborted();
      const candidates = checked.filter(pick => pick !== undefined);
      return { ...preview, candidates, status: candidates.length ? 'ready'
        : checked.length ? 'unavailable' : preview.status };
    },
  });
}
