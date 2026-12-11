// ===========================================================================
// Web search for the Router, through a provider's own server-side search.
//
// DeepSeek (api-docs.deepseek.com/guides/web_tools): declaring
// { type: 'deepseek_web_search' } on Chat Completions lets the model search,
// read pages and answer with url_citation annotations, all on DeepSeek's side.
// Those server tools cannot share a request with function tools, so a search
// is its own request: the Router calls webSearch, this module asks DeepSeek,
// and the answer with its sources comes back as the tool result.
// ===========================================================================

import OpenAI from 'openai';
import type { ModelConfig } from './llm-config';
import type { WebResearch, WebSource } from '../lib/web-research';

export type { WebSource };
export type WebSearchResult = WebResearch;

export type WebSearcher = (query: string, signal?: AbortSignal) => Promise<WebSearchResult>;

// The web tools page documents them on deepseek-flash only.
const DEEPSEEK_SEARCH_MODEL = 'deepseek-flash';
const SEARCH_TIMEOUT_MS = 60_000;
const MAX_ANSWER_CHARS = 6000;
const MAX_SOURCES = 8;

const SEARCH_PROMPT = `Search the web to answer the question. The question comes from a music assistant researching for its user, and your answer comes back to it as research, so it reports on the subject rather than addressing the asker. Report what the sources say: names, dates, numbers and other facts, with what is uncertain or disputed marked as such. When the sources do not settle the question, say what you could not confirm. Answer in the question's language.`;

/** Providers whose own API can search the web. */
export function supportsWebSearch(cfg: Pick<ModelConfig, 'provider'>): boolean {
  // official proxies the request to DeepSeek with a server key.
  return cfg.provider === 'deepseek' || cfg.provider === 'official';
}

type Annotation = { type?: string; url_citation?: { url?: string; title?: string } };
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
    if (a.type === 'url_citation') add(a.url_citation?.url, a.url_citation?.title);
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

export function createDeepSeekWebSearcher(client: OpenAI): WebSearcher {
  return async (query, signal) => {
    const deadline = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const response = await client.chat.completions.create({
      model: DEEPSEEK_SEARCH_MODEL,
      messages: [
        { role: 'system', content: SEARCH_PROMPT },
        { role: 'user', content: query },
      ],
      tools: [{ type: 'deepseek_web_search' }],
      thinking: { type: 'disabled' },
      stream: false,
    // DeepSeek extension fields: the server tool type and `thinking`.
    } as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming, { signal: requestSignal });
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
