import type { AuditionRequest, StudioAudition } from '../../shared/studio-audition';
import { findCandidateSound, formatScoreVoiceSound } from '../lib/conversation-sounds';
import { DecisionError, routerTimeouts, validateDecision, type DecisionFailure, type RouterFunction } from '../../shared/studio-decision';
import { InvalidRouterResponse } from '../agent/router';
import type { LLMCaller } from '../agent/loop';
import { zh } from '../lib/i18n';
import { post, readEvents } from './codex-client';
import type { ConversationRequest } from './llm';

type ResponseMessage = import('../../shared/studio-decision').RouterRead | import('../../shared/studio-research').ResearchEvent | { type: 'decision_failure'; data: DecisionFailure } | { type: 'delta' | 'result'; text: string; deepSeekSession?: boolean } | { type: 'error'; error: string };

function decisionFailure() {
  return Error(zh ? '创作助手暂时无法完成请求，请重试。' : 'The assistant could not complete your request. Please try again.');
}

export function parseStudioDecision(text: string, functions: RouterFunction[]) {
  try {
    const result = validateDecision(text, functions, zh);
    if (result.reply !== undefined) return { content: result.reply, toolCalls: [] };
    return { content: null, toolCalls: [{ id: crypto.randomUUID(), name: result.name, arguments: JSON.stringify(result.arguments) }] };
  } catch (error) {
    if (error instanceof DecisionError) throw new InvalidRouterResponse(decisionFailure().message);
    throw error;
  }
}

export function createStudioRouter(request: ConversationRequest, onSession?: (deepSeek: boolean) => void) {
  const runId = crypto.randomUUID();
  const sessionId = JSON.stringify([request.ownerKey ?? 'guest', request.ref.sessionId]);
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
        const body = { sessionId, runId, researchScope: phase === 'decision' ? request.studioResearch?.scope : undefined, webTurnId: request.ref.turnId, sequence: String(++sequence), phase, locale: zh ? 'zh' : 'en', input };
        request.trace?.({ from: 'router', label: 'Studio Router · ' + phase, data: { runId, sequence, chars: input.length } });
        const failed = new AbortController();
        const signal = AbortSignal.any([cancellation, failed.signal, AbortSignal.timeout(routerTimeouts[phase].client)]);
        const handle = async (event: import('../../shared/studio-decision').RouterRead) => {
          if (phase !== 'decision' || !read || !functions.some(fn => fn.name === event.tool)) throw decisionFailure();
          const started = performance.now();
          const reply = await read(event.tool, event.args).then(result => ({ result }), () => ({
            failed: 'yes', result: zh ? '本次读取失败，未取得资料。' : 'This read failed. No evidence returned.',
          }));
          signal.throwIfAborted();
          request.trace?.({ from: 'tool', label: 'Studio Router · ' + event.tool, failed: 'failed' in reply,
            durationMs: performance.now() - started, data: { args: event.args } });
          await post('router', { phase: 'readResult', sessionId, runId, webTurnId: body.webTurnId,
            sequence: body.sequence, token: event.token, ...reply }, signal, request.trace);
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
            request.studioResearch?.receive(event, 'router');
            continue;
          }
          if (event.type === 'decision_failure') {
            request.trace?.({ from: 'router', label: 'Studio Router · decision 校验失败', failed: true, durationMs: event.data.durationMs,
              data: { runId, sequence, ...event.data } });
            continue;
          }
          if (event.type === 'error') {
            if (event.error === 'decision_invalid' || event.error === 'router_timeout') throw decisionFailure();
            if (event.error === 'deepseek_unavailable') throw Error(zh ? '请配置 Studio Router 的服务端 DEEPSEEK_API_KEY。' : 'Set DEEPSEEK_API_KEY on the Studio Router server.');
            if (event.error === 'router_admin_required') throw Error(zh ? '请使用管理员账号登录 Studio。' : 'Sign in to Studio as an administrator.');
            throw Error(zh ? '创作助手暂时无法回复，请检查 Studio 的 DeepSeek 配置。' : 'Check the DeepSeek settings for Studio.');
          }
          if (event.type === 'delta' && phase !== 'decision') onDelta?.(event.text);
          if (event.type === 'result') {
            if (typeof event.deepSeekSession === 'boolean') onSession?.(event.deepSeekSession);
            result = event.text;
          }
        }
        signal.throwIfAborted();
        if (phase === 'decision') return parseStudioDecision(result, functions);
        if (!result.trim()) throw Error(zh ? '创作助手未返回结果' : 'No Router response');
        return { content: result, toolCalls: [] };
      });
      tail = run.then(() => {}, () => {});
      return run;
    },
  });
  return Object.assign(caller, {
    async audition(task: AuditionRequest): Promise<StudioAudition> {
      const result = await caller('delivery', task).chatWithTools([], []);
      const preview: StudioAudition = JSON.parse(result.content ?? '{}');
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
