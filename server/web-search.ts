import OpenAI from 'openai';
import type { WebSearchAttempt, WebSearchResponse } from '../shared/web-reader.js';
import { getErrorStatus } from '../src/lib/errors.js';
import { createDeepSeekWebSearcher, DEEPSEEK_SEARCH_MODEL, SEARCH_PROMPT, sourcesFrom } from '../src/services/web-search.js';
import { resolveOfficialApiKey } from './official-api-key.js';

const GPT_TIMEOUT_MS = 40_000;
const DEEPSEEK_TIMEOUT_MS = 30_000;
const OPENROUTER_RESPONSES_URL = 'https://openrouter.ai/api/v1/responses';

type Outcome = Omit<WebSearchAttempt, 'backend' | 'model' | 'durationMs'>;

export class SearchFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly attempts: WebSearchAttempt[];

  constructor(status: number, code: string, attempts: WebSearchAttempt[]) {
    super(code);
    this.status = status;
    this.code = code;
    this.attempts = attempts;
  }
}

interface OpenRouterOutput {
  type: string;
  status?: string;
  content?: { type: string; text?: string; annotations?: Parameters<typeof sourcesFrom>[0]['annotations'] }[];
}

interface OpenRouterSearchResponse {
  status?: string;
  error?: { message?: string };
  output?: OpenRouterOutput[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
}

function primaryFailure(status: number, message = ''): { reason: string; fallback: boolean } {
  if ((status === 403 && /not available in your region/i.test(message))
    || (status === 404 && /no endpoints|no available provider/i.test(message))) {
    return { reason: 'native_search_unavailable', fallback: true };
  }
  switch (status) {
    case 401: return { reason: 'openrouter_key_invalid', fallback: false };
    case 402: return { reason: 'openrouter_balance_insufficient', fallback: false };
    case 403: return { reason: 'openrouter_search_forbidden', fallback: false };
    case 408: return { reason: 'openrouter_timeout', fallback: true };
    case 429: return { reason: 'openrouter_rate_limited', fallback: true };
    default: return { reason: 'openrouter_request_failed', fallback: status >= 500 };
  }
}

function inDomains(url: string, domains: readonly string[]): boolean {
  if (!domains.length) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export async function searchWeb(input: {
  query: string;
  allowedDomains: readonly string[];
  signal: AbortSignal;
  takePrimaryRequest: () => Promise<boolean>;
}): Promise<WebSearchResponse> {
  const { query, allowedDomains, signal } = input;
  signal.throwIfAborted();
  const attempts: WebSearchAttempt[] = [];
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  const model = process.env.OFFICIAL_SEARCH_MODEL?.trim() || 'openai/gpt-5.2';

  function gptAttempt(started: number, outcome: Outcome) {
    attempts.push({ backend: 'openrouter', model, durationMs: Math.round(performance.now() - started), ...outcome });
  }

  if (!openRouterKey) {
    gptAttempt(performance.now(), { outcome: 'skipped', reason: 'openrouter_key_missing' });
  } else if (!model.startsWith('openai/')) {
    throw new SearchFailure(503, 'openrouter_search_model_invalid', attempts);
  } else if (!await input.takePrimaryRequest()) {
    gptAttempt(performance.now(), { outcome: 'skipped', reason: 'openrouter_search_quota_reached' });
  } else {
    signal.throwIfAborted();
    const started = performance.now();
    const deadline = AbortSignal.timeout(GPT_TIMEOUT_MS);
    const requestSignal = AbortSignal.any([signal, deadline]);
    try {
      const response = await fetch(OPENROUTER_RESPONSES_URL, {
        method: 'POST',
        signal: requestSignal,
        headers: { Authorization: `Bearer ${openRouterKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          provider: { only: ['openai'], allow_fallbacks: false },
          input: [{ role: 'developer', content: SEARCH_PROMPT }, { role: 'user', content: query }],
          tools: [{ type: 'openrouter:web_search', parameters: {
            engine: 'native',
            ...(allowedDomains.length && { allowed_domains: allowedDomains }),
          } }],
          tool_choice: 'required',
          max_output_tokens: 2_000,
          reasoning: { effort: 'low' },
        }),
      });
      const body = await response.json().catch(() => null) as OpenRouterSearchResponse | null;
      requestSignal.throwIfAborted();
      if (!response.ok) {
        const failure = primaryFailure(response.status, body?.error?.message);
        gptAttempt(started, { outcome: 'failed', reason: failure.reason, status: response.status });
        if (!failure.fallback) throw new SearchFailure(response.status, failure.reason, attempts);
      } else {
        const usage = body?.usage && {
          inputTokens: body.usage.input_tokens ?? 0,
          outputTokens: body.usage.output_tokens ?? 0,
          cachedInputTokens: body.usage.input_tokens_details?.cached_tokens,
        };
        const output = Array.isArray(body?.output) ? body.output : [];
        const parts = output.filter(item => item.type === 'message').flatMap(item => item.content ?? []);
        const answer = parts.filter(part => part.type === 'output_text' && typeof part.text === 'string')
          .map(part => part.text).join('\n').trim().slice(0, 6000);
        const sources = sourcesFrom({ annotations: parts.flatMap(part => part.annotations ?? []) })
          .filter(source => inDomains(source.url, allowedDomains));
        const didSearch = output.some(item => item.type === 'web_search_call' && item.status === 'completed') || sources.length > 0;
        if (didSearch && !body?.error && body?.status !== 'failed') {
          gptAttempt(started, { outcome: 'completed', usage });
          return { result: { query, answer, sources }, attempts };
        }
        gptAttempt(started, { outcome: 'failed', reason: 'openrouter_search_not_completed', usage });
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SearchFailure) throw error;
      if (!deadline.aborted && !(error instanceof TypeError)) throw error;
      gptAttempt(started, { outcome: 'failed', reason: deadline.aborted ? 'openrouter_timeout' : 'openrouter_connection_failed' });
    }
  }

  signal.throwIfAborted();
  const deepSeekKey = resolveOfficialApiKey();
  if (!deepSeekKey) throw new SearchFailure(503, 'deepseek_key_missing', attempts);
  const started = performance.now();
  let usage: WebSearchAttempt['usage'];
  const deadline = AbortSignal.timeout(DEEPSEEK_TIMEOUT_MS);
  const requestSignal = AbortSignal.any([signal, deadline]);
  const client = new OpenAI({ apiKey: deepSeekKey, baseURL: 'https://api.deepseek.com/v1', maxRetries: 0 });
  const deepSeek = createDeepSeekWebSearcher(client, { allowedDomains, onUsage: value => { usage = value; } });

  function deepSeekAttempt(outcome: Outcome) {
    attempts.push({ backend: 'deepseek', model: DEEPSEEK_SEARCH_MODEL, durationMs: Math.round(performance.now() - started), usage, ...outcome });
  }

  try {
    const result = await deepSeek(query, requestSignal);
    requestSignal.throwIfAborted();
    deepSeekAttempt({ outcome: 'completed' });
    return { result: { ...result, sources: result.sources.filter(source => inDomains(source.url, allowedDomains)) }, attempts };
  } catch (error) {
    signal.throwIfAborted();
    const status = getErrorStatus(error);
    const reason = status === 402 ? 'deepseek_balance_insufficient' : deadline.aborted ? 'deepseek_timeout' : 'deepseek_search_failed';
    deepSeekAttempt({ outcome: 'failed', reason, status });
    throw new SearchFailure(deadline.aborted ? 504 : status ?? 502, reason, attempts);
  }
}
