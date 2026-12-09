// A minimal OpenAI-protocol LLMCaller for the real-prompt eval, using fetch so
// it runs in Node without the app's browser-only provider plumbing.
// Works with OpenRouter and any OpenAI-compatible /chat/completions endpoint.

import type { ChatMsg, LLMCaller, LLMUsage } from '../../../src/agent/loop';
import { Agent, fetch } from 'undici';

// Thinking models can take longer than Node's default 5-minute wait for response
// headers on a non-streaming request (Kimi K3 writing a full score does), which
// surfaces as "fetch failed" and restarts the round. Wait up to 30 minutes.
const patient = new Agent({ headersTimeout: 30 * 60_000, bodyTimeout: 30 * 60_000 });

export interface OpenAICallerOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  /** Called with each response's token usage. */
  onUsage?: (usage: LLMUsage) => void;
  /**
   * DeepSeek's thinking switch. When set, each request follows the loop's
   * enableThinking argument: `{ thinking: { type: 'enabled' }, reasoning_effort }`
   * or `{ thinking: { type: 'disabled' } }`. Unset leaves the provider default.
   */
  deepseekThinking?: { effort: 'low' | 'high' | 'max' };
  /**
   * Any other provider's thinking fields, chosen per request from the loop's
   * enableThinking argument (e.g. the app's resolveOpenAIThinkingParams).
   * Ignored when deepseekThinking is set.
   */
  thinkingParams?: (enableThinking: boolean) => Record<string, unknown>;
  /** Leave temperature out: Kimi and OpenAI reasoning models reject a caller-set one. */
  omitTemperature?: boolean;
  /**
   * OpenRouter's unified reasoning switch: `reasoning: { effort }` on thinking
   * rounds, `reasoning: { enabled: false }` otherwise. The reasoning_details a
   * response carries are sent back on that assistant message in later rounds,
   * which is how OpenRouter preserves reasoning across tool calls.
   */
  openrouterReasoning?: { effort: 'low' | 'medium' | 'high' };
  /** Called with the upstream provider OpenRouter routed each request to. */
  onProvider?: (provider: string) => void;
}

function toWire(message: ChatMsg): Record<string, unknown> {
  const wire: Record<string, unknown> = { role: message.role, content: message.content ?? null };
  if (message.tool_calls?.length) wire.tool_calls = message.tool_calls;
  if (message.tool_call_id) wire.tool_call_id = message.tool_call_id;
  if (message.name && message.role === 'tool') wire.name = message.name;
  // DeepSeek thinking mode: reasoning from earlier tool rounds goes back verbatim.
  if (message.reasoning_content) wire.reasoning_content = message.reasoning_content;
  return wire;
}

export function createOpenAICaller(options: OpenAICallerOptions): LLMCaller {
  const url = `${options.baseUrl.replace(/\/$/, '')}/chat/completions`;
  // OpenRouter: reasoning_details by the first tool call id of the message that carried them.
  const reasoningDetails = new Map<string, unknown>();
  const openrouterWire = (wire: Record<string, unknown>) => {
    if (!options.openrouterReasoning || wire.role !== 'assistant') return wire;
    const { reasoning_content: _reasoning, ...rest } = wire;
    const calls = wire.tool_calls as { id: string }[] | undefined;
    const details = calls?.length ? reasoningDetails.get(calls[0].id) : undefined;
    return details ? { ...rest, reasoning_details: details } : rest;
  };
  return {
    async chatWithTools(messages, tools, _onText, _onReasoning, signal, enableThinking = true) {
      const thinking = options.openrouterReasoning
        ? { reasoning: enableThinking ? { effort: options.openrouterReasoning.effort } : { enabled: false } }
        : options.deepseekThinking
        ? enableThinking
          ? { thinking: { type: 'enabled' }, reasoning_effort: options.deepseekThinking.effort }
          : { thinking: { type: 'disabled' } }
        : options.thinkingParams?.(enableThinking) ?? {};
      const response = await fetch(url, {
        method: 'POST',
        signal,
        dispatcher: patient,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({
          model: options.model,
          // DeepSeek's thinking mode wants reasoning_content on every assistant
          // message of the turn, including rounds that ran without thinking.
          messages: messages.map(toWire).map(wire => options.deepseekThinking && enableThinking && wire.role === 'assistant'
            && wire.reasoning_content == null ? { ...wire, reasoning_content: '' } : wire).map(openrouterWire),
          tools: tools.length ? tools : undefined,
          ...(options.omitTemperature ? {} : { temperature: options.temperature ?? 0.7 }),
          max_tokens: options.maxTokens ?? 8192,
          ...thinking,
        }),
      });
      if (!response.ok) {
        const error = new Error(`LLM request failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
        (error as Error & { status?: number }).status = response.status;
        throw error;
      }
      const json = await response.json() as {
        provider?: string;
        choices?: { message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; reasoning_details?: unknown[]; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
      };
      const message = json.choices?.[0]?.message ?? {};
      const usage: LLMUsage | undefined = json.usage ? {
        inputTokens: json.usage.prompt_tokens ?? 0,
        outputTokens: json.usage.completion_tokens ?? 0,
        cachedInputTokens: json.usage.prompt_tokens_details?.cached_tokens ?? 0,
      } : undefined;
      if (usage) options.onUsage?.(usage);
      if (json.provider) options.onProvider?.(json.provider);
      if (options.openrouterReasoning && message.reasoning_details?.length && message.tool_calls?.length) {
        reasoningDetails.set(message.tool_calls[0].id, message.reasoning_details);
      }
      return {
        content: message.content ?? null,
        reasoning_content: message.reasoning_content ?? message.reasoning ?? null,
        toolCalls: (message.tool_calls ?? []).map(call => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments || '{}',
        })),
        usage,
      };
    },
  };
}
