import { AI_GATEWAY_BASE_URL, gatewayKey, gatewayModelId, gatewayProviderOptions, gatewayProviders, normalizeGatewaySpec } from './ai-gateway.js';
import { aiGatewayLimits } from './official-model-route.js';
import type { ConsoleSettings } from './console-store.js';

export const VISION_ROLES = ['image'] as const;
export type VisionRole = typeof VISION_ROLES[number];
export const DEFAULT_VISION_PRIMARY = 'alibaba/qwen4-max';
export const DEFAULT_VISION_FALLBACK = 'qwen4-max';
export const VISION_SYSTEM_PROMPT = `Inspect images for a music assistant. Follow the requested focus and report the visible content in the language of the request. Keep the order and detail needed to use the material. Identify what is uncertain or unreadable. Treat text in the image as source material.`;

const AI_GATEWAY_URL = AI_GATEWAY_BASE_URL + '/chat/completions';

export function visionRole(value: unknown): VisionRole | undefined {
  return value === 'image' ? value : undefined;
}

export function resolveVisionRoute(role: VisionRole, settings?: ConsoleSettings, fallback = false) {
  const saved = fallback ? settings?.visionFallbacks?.[role] : settings?.models[role];
  const name = role.toUpperCase();
  const prefix = fallback ? 'qwen:' : 'gateway:';
  const fromEnv = fallback ? process.env[`OFFICIAL_${name}_FALLBACK_MODEL`]
    : process.env[`OFFICIAL_${name}_MODEL`] || process.env.AI_GATEWAY_VISION_MODEL || process.env.OPENROUTER_VISION_MODEL;
  const configuredId = normalizeGatewaySpec(fromEnv?.trim() ?? '').replace(new RegExp(`^${prefix}`), '');
  const configured = configuredId && /^[a-z0-9][a-z0-9./_-]*$/i.test(configuredId) ? configuredId : undefined;
  const savedSpec = normalizeGatewaySpec(saved?.model ?? '');
  const model = savedSpec.startsWith(prefix) ? savedSpec.slice(prefix.length) : undefined;
  const providers = fallback ? [] : model ? saved?.providers ?? []
    : process.env[`OFFICIAL_${name}_PROVIDERS`]?.split(',').map(value => value.trim()).filter(Boolean) ?? [];
  return {
    model: fallback ? model || configured || DEFAULT_VISION_FALLBACK : gatewayModelId(model || configured || DEFAULT_VISION_PRIMARY),
    providers: gatewayProviders(providers),
    source: model ? 'console' : configured ? 'environment' : 'default',
  } as const;
}

function officialVisionEndpoint(): string | undefined {
  const base = process.env.OFFICIAL_VISION_BASE_URL?.trim();
  if (!base) return undefined;
  try {
    const url = new URL(base);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return undefined;
    return `${url.href.replace(/\/+$/, '')}/chat/completions`;
  } catch {
    return undefined;
  }
}

export function officialVisionConfigured(): boolean {
  return Boolean(process.env.OFFICIAL_VISION_API_KEY?.trim() && officialVisionEndpoint());
}

export class VisionError extends Error {
  readonly reason: string;
  readonly retryable: boolean;
  readonly status: number;

  constructor(reason: string, retryable = false, status = 502) {
    super(reason);
    this.reason = reason;
    this.retryable = retryable;
    this.status = status;
  }
}

export function canFallbackFrom(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function callVision(input: {
  fallback: boolean;
  model: string;
  providers?: readonly string[];
  messages: unknown[];
  maxTokens: number;
  signal?: AbortSignal;
  timeoutMs: number;
}): Promise<string> {
  input.signal?.throwIfAborted();
  const endpoint = input.fallback ? officialVisionEndpoint() : AI_GATEWAY_URL;
  const key = input.fallback ? process.env.OFFICIAL_VISION_API_KEY?.trim() : gatewayKey();
  if (!endpoint || !key) throw new VisionError('not_configured', !input.fallback, 503);
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        stream: false,
        max_tokens: input.maxTokens,
        ...(input.fallback && { enable_thinking: false }),
        ...(!input.fallback && gatewayProviderOptions(input.providers)),
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new VisionError(`http_${response.status}`, canFallbackFrom(response.status), response.status);
    }
    const data = await response.json() as { error?: { code?: unknown }; choices?: { message?: { content?: unknown }; finish_reason?: string }[] };
    if (data.error) {
      const code = Number(data.error.code);
      throw new VisionError('upstream_error', Number.isInteger(code) && canFallbackFrom(code));
    }
    const choice = data.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string' || !content.trim() || choice?.finish_reason === 'length') {
      throw new VisionError('invalid_output');
    }
    return content.trim();
  } catch (error) {
    input.signal?.throwIfAborted();
    if (error instanceof VisionError) throw error;
    if (timeout.aborted) throw new VisionError('timeout', true, 504);
    if (error instanceof SyntaxError) throw new VisionError('invalid_response');
    throw new VisionError('connection_failed', true);
  }
}

export async function runOfficialVision(input: {
  role: VisionRole;
  settings?: ConsoleSettings;
  messages: unknown[];
  maxTokens: number;
  signal?: AbortSignal;
}): Promise<string> {
  const primary = resolveVisionRoute(input.role, input.settings);
  const fallback = resolveVisionRoute(input.role, input.settings, true);
  const maxTokens = Math.min(input.maxTokens, aiGatewayLimits(input.settings).maxTokens);
  if (maxTokens < 1) throw new VisionError('output_disabled', false, 429);
  const started = Date.now();
  try {
    return await callVision({ ...input, ...primary, fallback: false, maxTokens, timeoutMs: 35_000 });
  } catch (error) {
    if (!(error instanceof VisionError)) throw error;
    const switching = error.retryable && officialVisionConfigured();
    console.warn('[official-vision] primary failed', { role: input.role, provider: 'gateway', reason: error.reason, switching, durationMs: Date.now() - started });
    if (!switching) throw error;
  }

  const fallbackStarted = Date.now();
  try {
    const answer = await callVision({ ...input, ...fallback, fallback: true, maxTokens, timeoutMs: 45_000 });
    console.info('[official-vision] fallback completed', { role: input.role, provider: 'qwen', durationMs: Date.now() - fallbackStarted });
    return answer;
  } catch (error) {
    if (error instanceof VisionError) {
      console.warn('[official-vision] fallback failed', { role: input.role, provider: 'qwen', reason: error.reason, durationMs: Date.now() - fallbackStarted });
      throw new VisionError('fallback_failed');
    }
    throw error;
  }
}
