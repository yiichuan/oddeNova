import type { LLMCaller, ThinkingBlock } from '../agent/loop';
import { getErrorMessage, getErrorStatus } from './errors';

export type TraceActor = 'client' | 'router' | 'session' | 'model' | 'tool';
export type AgentTraceSink = (event: {
  from: TraceActor;
  to?: TraceActor;
  label: string;
  data?: unknown;
  durationMs?: number;
  failed?: boolean;
}) => void;
export type TimedTraceEvent = Parameters<AgentTraceSink>[0] & { elapsedMs: number };

export function redactTraceSecrets(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9_.~+/-]+/gi, 'Bearer [redacted]')
    .replace(/\bAuthorization\s*:\s*[^\s,;]+/gi, 'Authorization: [redacted]')
    .replace(/\bsk-[A-Za-z0-9_*-]{8,}/g, '[redacted]');
}

export function traceError(error: unknown) {
  return { message: redactTraceSecrets(getErrorMessage(error)), status: getErrorStatus(error) };
}

/** Readable reasoning of a model reply: DeepSeek-style text or Anthropic thinking text, never signatures. */
function reasoningText(reasoningContent?: string | null, thinkingBlocks?: ThinkingBlock[]): string {
  if (reasoningContent) return reasoningContent;
  return (thinkingBlocks ?? []).map(block => block.thinking).filter(Boolean).join('\n\n');
}

export function traceModel(
  caller: LLMCaller,
  trace: AgentTraceSink | undefined,
  actor: 'router' | 'session',
  label: string,
  model: { provider: string; model: string },
): LLMCaller {
  if (!trace) return caller;
  let request = 0;
  return {
    async chatWithTools(...args) {
      const id = ++request;
      const [messages, tools, , , , thinking, thinkingLevel] = args;
      const started = performance.now();
      trace({
        from: actor, to: 'model', label: label + ' · 请求 ' + id, data: {
          provider: model.provider, model: model.model, thinking, thinkingLevel,
          messages: messages.map(({ role, content, tool_calls, tool_call_id, name, reasoning_content, thinking_blocks }) => {
            // The echoed reasoning is already in the earlier response event; only its size is kept here.
            const echoed = reasoningText(reasoning_content, thinking_blocks);
            return { role, content, tool_calls, tool_call_id, name, ...(echoed ? { echoedReasoningChars: echoed.length } : {}) };
          }),
          tools,
        },
      });
      try {
        const response = await caller.chatWithTools(...args);
        const { content, toolCalls, usage, servedBy } = response;
        const reasoning = reasoningText(response.reasoning_content, response.thinking_blocks);
        trace({
          from: 'model', to: actor, label: label + ' · 响应 ' + id + (servedBy ? ' · ' + servedBy.model : ''),
          durationMs: performance.now() - started,
          // servedBy: the model that answered; the request's `model` is only what the client asked for.
          data: { ...(servedBy && { servedBy }), content, toolCalls, usage, ...(reasoning ? { reasoning } : {}) },
        });
        return response;
      } catch (error) {
        trace({
          from: 'model', to: actor, label: label + ' · 请求失败 ' + id,
          durationMs: performance.now() - started, data: traceError(error), failed: true,
        });
        throw error;
      }
    },
  };
}
