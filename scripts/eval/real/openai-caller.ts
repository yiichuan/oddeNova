// A minimal OpenAI-protocol LLMCaller for the real-prompt eval, using fetch so
// it runs in Node without the app's browser-only provider plumbing.
// Works with OpenRouter and any OpenAI-compatible /chat/completions endpoint.

import type { ChatMsg, LLMCaller, LLMUsage } from '../../../src/agent/loop';

export interface OpenAICallerOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  /** Called with each response's token usage. */
  onUsage?: (usage: LLMUsage) => void;
}

function toWire(message: ChatMsg): Record<string, unknown> {
  const wire: Record<string, unknown> = { role: message.role, content: message.content ?? null };
  if (message.tool_calls?.length) wire.tool_calls = message.tool_calls;
  if (message.tool_call_id) wire.tool_call_id = message.tool_call_id;
  if (message.name && message.role === 'tool') wire.name = message.name;
  return wire;
}

export function createOpenAICaller(options: OpenAICallerOptions): LLMCaller {
  const url = `${options.baseUrl.replace(/\/$/, '')}/chat/completions`;
  return {
    async chatWithTools(messages, tools, _onText, _onReasoning, signal) {
      const response = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({
          model: options.model,
          messages: messages.map(toWire),
          tools: tools.length ? tools : undefined,
          temperature: options.temperature ?? 0.7,
          max_tokens: options.maxTokens ?? 8192,
        }),
      });
      if (!response.ok) {
        const error = new Error(`LLM request failed: ${response.status} ${(await response.text()).slice(0, 300)}`);
        (error as Error & { status?: number }).status = response.status;
        throw error;
      }
      const json = await response.json() as {
        choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
      };
      const message = json.choices?.[0]?.message ?? {};
      const usage: LLMUsage | undefined = json.usage ? {
        inputTokens: json.usage.prompt_tokens ?? 0,
        outputTokens: json.usage.completion_tokens ?? 0,
        cachedInputTokens: json.usage.prompt_tokens_details?.cached_tokens ?? 0,
      } : undefined;
      if (usage) options.onUsage?.(usage);
      return {
        content: message.content ?? null,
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
