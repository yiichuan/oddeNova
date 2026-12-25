import type { WebResearch } from '../src/lib/web-research.js';

export const WEB_READER_PATH = '/api/official/v1/tools/web-reader';

export interface WebPage {
  url: string;
  title: string;
  text: string;
  images: { number: number; url: string; alt?: string; link?: string; before?: string; after?: string }[];
}

export type WebReaderRequest =
  | { action: 'search'; query: string; allowedDomains?: string[] }
  | { action: 'page'; url: string; allowedUrls?: string[] }
  | { action: 'image'; cacheImage?: boolean; url: string; page?: string; focus: string; allowedUrls?: string[] };

export function normalizeWebUrl(raw: string): string | undefined {
  if (raw.length > 2000 || !/^https?:\/\//i.test(raw)) return undefined;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return undefined;
    url.hash = '';
    return url.href.length <= 2000 ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** HTTP(S) links written in the current user message, including Markdown destinations. */
export function userWebUrls(text: string): string[] {
  const urls = new Set<string>();
  for (const [candidate] of text.matchAll(/\bhttps?:\/\/[^\s<>"`，。！？；、）】》“”]+/gi)) {
    let raw = candidate;
    // Strip a Markdown link's closing delimiter while retaining balanced parentheses in the URL.
    let parentheses = 0;
    for (let index = 0; index < raw.length; index++) {
      if (raw[index] === '(') parentheses++;
      if (raw[index] === ')' && --parentheses < 0) {
        raw = raw.slice(0, index);
        break;
      }
    }
    const url = normalizeWebUrl(raw);
    if (url) urls.add(url);
  }
  return [...urls];
}

export interface WebSearchAttempt {
  backend: 'openrouter' | 'deepseek';
  model: string;
  outcome: 'completed' | 'failed' | 'skipped';
  durationMs: number;
  status?: number;
  reason?: string;
  usage?: { inputTokens: number; outputTokens: number; cachedInputTokens?: number };
}

export interface WebSearchResponse {
  result: WebResearch;
  attempts: WebSearchAttempt[];
}

/** Normalize domain filters for both validation and caching. */
export function searchDomains(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 10 || value.some(domain => typeof domain !== 'string'
    || domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain.trim()))) return undefined;
  return [...new Set(value.map(domain => domain.trim().toLowerCase()))].sort();
}
