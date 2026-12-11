// Shared prompt and DeepSeek adapter for the server-side search endpoint.

import type OpenAI from 'openai';
import type { WebSearchAttempt } from '../../shared/web-reader.js';
import type { WebResearch, WebSource } from '../lib/web-research.js';

export type { WebSource };
export type WebSearchResult = WebResearch;

export type WebSearcher = (query: string, signal?: AbortSignal) => Promise<WebSearchResult>;

// The web tools page documents them on deepseek-flash only.
export const DEEPSEEK_SEARCH_MODEL = 'deepseek-flash';
const MAX_ANSWER_CHARS = 6000;
const MAX_SOURCES = 8;

export const SEARCH_PROMPT = `Search the web to answer the question. The question comes from a music assistant researching for its user, and your answer comes back to it as research, so it reports on the subject rather than addressing the asker. Report what the sources say: names, dates, numbers and other facts, with what is uncertain or disputed marked as such. When the sources do not settle the question, say what you could not confirm. Answer in the question's language.`;

type Annotation = { type?: string; url?: string; title?: string; url_citation?: { url?: string; title?: string } };
type ServerToolCalls = Array<{ calls?: Array<{ sources?: Array<{ url?: string; title?: string }> }> }>;

/** Cited sources first, then other pages the search returned, without duplicates. */
export function sourcesFrom(message: { annotations?: Annotation[]; server_tool_calls?: ServerToolCalls }): WebSource[] {
  const seen = new Set<string>();
  const sources: WebSource[] = [];
  const add = (url?: string, title?: string) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url) || sources.length >= MAX_SOURCES) return;
    seen.add(url);
    sources.push({ url, title: title?.trim() || url });
  };
  for (const a of message.annotations ?? []) {
    if (a.type === 'url_citation') add(a.url_citation?.url ?? a.url, a.url_citation?.title ?? a.title);
  }
  if (sources.length === 0) {
    for (const step of message.server_tool_calls ?? []) {
      for (const call of step.calls ?? []) {
        for (const source of Array.isArray(call.sources) ? call.sources : []) add(source?.url, source?.title);
      }
    }
  }
  return sources;
}

export function createDeepSeekWebSearcher(client: OpenAI, options: {
  allowedDomains?: readonly string[];
  onUsage?: (usage: WebSearchAttempt['usage']) => void;
} = {}): WebSearcher {
  return async (query, signal) => {
    const response = await client.chat.completions.create({
      model: DEEPSEEK_SEARCH_MODEL,
      messages: [
        { role: 'system', content: SEARCH_PROMPT },
        { role: 'user', content: options.allowedDomains?.length
          ? `${query} (${options.allowedDomains.map(domain => `site:${domain}`).join(' OR ')})` : query },
      ],
      tools: [{ type: 'deepseek_web_search' }],
      thinking: { type: 'disabled' },
      stream: false,
    // DeepSeek extension fields: the server tool type and `thinking`.
    } as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming, { signal });
    const usage = response.usage as (OpenAI.CompletionUsage & { prompt_cache_hit_tokens?: number }) | undefined;
    if (usage) options.onUsage?.({
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens,
      cachedInputTokens: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens,
    });
    const message = response.choices[0]?.message as (OpenAI.ChatCompletionMessage & {
      server_tool_calls?: ServerToolCalls;
    }) | undefined;
    const answer = message?.content?.trim() ?? '';
    if (!answer) throw new Error('Web search returned no answer');
    return {
      query,
      answer: answer.length > MAX_ANSWER_CHARS ? `${answer.slice(0, MAX_ANSWER_CHARS)}…` : answer,
      sources: sourcesFrom(message as Parameters<typeof sourcesFrom>[0]),
    };
  };
}
