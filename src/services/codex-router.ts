import type { AuditionRequest, CodexAudition } from '../../shared/codex-audition';
import { codexSessionId } from '../../shared/codex-files';
import { findCandidateSound, formatScoreVoiceSound } from '../lib/conversation-sounds';
import { bindReadDeadline, DecisionError, routerTimeouts, validateDecision, type DecisionFailure, type RouterFunction } from '../../shared/codex-decision';
import { InvalidRouterResponse } from '../agent/router';
import type { LLMCaller } from '../agent/loop';
import { zh } from '../lib/i18n';
import { post, readEvents } from './codex-client';
import type { ConversationRequest } from './llm';

type ResponseMessage = import('../../shared/codex-decision').RouterRead | import('../../shared/codex-research').ResearchEvent | { type: 'decision_failure'; data: DecisionFailure } | { type: 'delta' | 'result'; text: string; deepSeekSession?: boolean } | { type: 'error'; error: string };

function decisionFailure() {
  return Error(zh ? '对话 Agent 暂时无法完成请求，请重试。' : 'The Router could not complete your request. Please try again.');
}

export function parseCodexDecision(text: string, functions: RouterFunction[]) {
  try {
    const result = validateDecision(text, functions, zh);
    if (result.reply !== undefined) return { content: result.reply, toolCalls: [] };
    return { content: null, toolCalls: [{ id: crypto.randomUUID(), name: result.name, arguments: JSON.stringify(result.arguments) }] };
  } catch (error) {
    if (error instanceof DecisionError) throw new InvalidRouterResponse(decisionFailure().message);
    throw error;
  }
}

export function createCodexRouter(request: ConversationRequest, onSession?: (deepSeek: boolean) => void) {
  const runId = crypto.randomUUID();
  const sessionId = codexSessionId(request.ownerKey, request.ref.sessionId);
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
        const body = { sessionId, runId, researchScope: phase === 'decision' ? request.codexResearch?.scope : undefined, webTurnId: request.ref.turnId, sequence: String(++sequence), phase, locale: request.uiLanguage ?? (zh ? 'zh' : 'en'), input };
        request.trace?.({ from: 'router', label: 'Codex Agent · ' + phase, data: { runId, sequence, chars: input.length } });
        const failed = new AbortController();
        const signal = AbortSignal.any([cancellation, failed.signal, AbortSignal.timeout(routerTimeouts[phase].client)]);
        const handle = async (event: import('../../shared/codex-decision').RouterRead) => {
          if (phase !== 'decision' || !read || !functions.some(fn => fn.name === event.tool)) throw decisionFailure();
          const started = performance.now();
          const localTimeout = typeof event.timeoutMs === 'number' && event.timeoutMs > 0
            ? AbortSignal.timeout(event.timeoutMs) : undefined;
          const readSignal = localTimeout
            ? bindReadDeadline(AbortSignal.any([signal, localTimeout]), event.timeoutMs)
            : signal;
          const timeoutResult = () => ({
            failed: 'yes',
            result: zh ? '本次读取超时，未取得有效结果。' : 'This read timed out without usable evidence.',
          });
          const reply = await read(event.tool, event.args, readSignal).then(
            result => localTimeout?.aborted ? timeoutResult() : { result },
            () => localTimeout?.aborted ? timeoutResult() : ({
              failed: 'yes', result: zh ? '本次读取失败，未取得资料。' : 'This read failed. No evidence returned.',
            }),
          );
          if (signal.aborted) return;
          request.trace?.({ from: 'tool', label: 'Codex Agent · ' + event.tool, failed: 'failed' in reply,
            durationMs: performance.now() - started, data: { args: event.args } });
          try {
            await post('router', { phase: 'readResult', sessionId, runId, webTurnId: body.webTurnId,
              sequence: body.sequence, token: event.token, ...reply }, signal, request.trace);
          } catch (error) {
            if (localTimeout?.aborted && !signal.aborted) return;
            throw error;
          }
        };
        const response = await post('router', body, signal, request.trace);
        let result = '';
        for await (const event of readEvents<ResponseMessage>(response)) {
          signal.throwIfAborted();
          if (event.type === 'routerRead') {
            // Codex can issue independent calls together. Never block the event stream on an earlier read.
            void handle(event).catch(error => failed.abort(error));
            continue;
          }
          if (event.type === 'research' || event.type === 'researchStatus') {
            request.codexResearch?.receive(event, 'router');
            continue;
          }
          if (event.type === 'decision_failure') {
            request.trace?.({ from: 'router', label: 'Codex Agent · decision 校验失败', failed: true, durationMs: event.data.durationMs,
              data: { runId, sequence, ...event.data } });
            continue;
          }
          if (event.type === 'error') {
            if (event.error === 'decision_invalid' || event.error === 'router_timeout') throw decisionFailure();
            if (event.error === 'deepseek_unavailable') throw Error(zh ? '请在 Codex Agent 服务端为对话 Agent 配置 DEEPSEEK_API_KEY。' : 'Set DEEPSEEK_API_KEY for the Router on the Codex Agent server.');
            if (event.error === 'router_admin_required') throw Error(zh ? '请使用管理员账号登录后再使用 Codex Agent。' : 'Sign in as an administrator to use Codex Agent.');
            throw Error(zh ? '对话 Agent 暂时无法回复，请检查 Codex Agent 的 DeepSeek 配置。' : 'Check the DeepSeek settings for Codex Agent.');
          }
          if (event.type === 'delta' && phase !== 'decision') onDelta?.(event.text);
          if (event.type === 'result') {
            if (typeof event.deepSeekSession === 'boolean') onSession?.(event.deepSeekSession);
            result = event.text;
          }
        }
        signal.throwIfAborted();
        if (phase === 'decision') return parseCodexDecision(result, functions);
        if (!result.trim()) throw Error(zh ? '对话 Agent 未返回结果' : 'No Router response');
        return { content: result, toolCalls: [] };
      });
      tail = run.then(() => {}, () => {});
      return run;
    },
  });
  return Object.assign(caller, {
    async audition(task: AuditionRequest): Promise<CodexAudition> {
      const result = await caller('delivery', task).chatWithTools([], []);
      const preview: CodexAudition = JSON.parse(result.content ?? '{}');
      if (!Array.isArray(preview.candidates)) throw decisionFailure();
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
