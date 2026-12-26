import { gatewayProviderOptions, gatewayProviders, normalizeGatewaySpec } from './ai-gateway.js';

// Which model answers an official request, chosen on the server per role.
//
// The client names the role a request plays (?role=session) and nothing else:
// the model is the server's to choose, so a model can be changed in the
// deployment's environment without a client release, and a client cannot spend
// the official keys on a model it picks itself.
//
//   OFFICIAL_SESSION_MODEL=gateway:anthropic/claude-x   → AI Gateway, that model
//   OFFICIAL_SESSION_MODEL=deepseek:deepseek-v4-pro        → DeepSeek, that model
//   OFFICIAL_SESSION_PROVIDERS=anthropic,google-vertex     → AI Gateway upstreams, in order, no others
//
// The model console (/console, server/console-store.ts) can set a role's model
// too; a console setting comes before the environment variable. A role with
// neither, an unknown role or no role keeps today's behaviour: the request goes
// to DeepSeek as the client wrote it, except humming, whose notes go to
// HUMMING_DEFAULT_MODEL on AI Gateway. Web search has its own server-side routing.

export const OFFICIAL_ROLES = ['router', 'session', 'samples', 'humming'] as const;
export type OfficialRole = typeof OFFICIAL_ROLES[number];

export type OfficialRoute =
  | { upstream: 'deepseek'; model?: string }
  | { upstream: 'gateway'; model: string; providers?: string[] };

export function officialRole(value: unknown): OfficialRole | undefined {
  const role = Array.isArray(value) ? value[0] : value;
  return (OFFICIAL_ROLES as readonly unknown[]).includes(role) ? role as OfficialRole : undefined;
}

/** Reads the frame measurements of a hummed take into notes unless the console or OFFICIAL_HUMMING_MODEL says otherwise. */
export const HUMMING_DEFAULT_MODEL = 'openai/gpt-6.2-sol';

/** A model as the console and the environment write it, `gateway:<model>` or `deepseek:<model>`, as a route. */
export function routeOf(spec: string | undefined, providers?: string[]): OfficialRoute | undefined {
  const match = normalizeGatewaySpec(spec?.trim() ?? '').match(/^(gateway|deepseek):(\S+)$/);
  if (!match) return undefined;
  if (match[1] === 'deepseek') return { upstream: 'deepseek', model: match[2] };
  return { upstream: 'gateway', model: match[2], ...(providers?.length && { providers: gatewayProviders(providers) }) };
}

/** Where a role's route came from: the console, an environment variable, or neither (DeepSeek as sent). */
export type RouteSource = 'console' | 'environment' | 'default';

/**
 * The route for a role: the console's setting, else OFFICIAL_<ROLE>_MODEL,
 * else humming's AI Gateway default, else DeepSeek as sent. A value that is
 * not understood is passed over.
 */
export function resolveOfficialRoute(
  role: OfficialRole | undefined,
  env: Record<string, string | undefined> = process.env,
  consoleModels: Partial<Record<OfficialRole, { model: string; providers?: string[] }>> = {},
): OfficialRoute & { source: RouteSource } {
  if (!role) return { upstream: 'deepseek', source: 'default' };
  const set = consoleModels[role];
  const fromConsole = set && routeOf(set.model, set.providers);
  if (fromConsole) return { ...fromConsole, source: 'console' };
  const name = role.toUpperCase();
  const spec = env[`OFFICIAL_${name}_MODEL`]?.trim();
  const providers = env[`OFFICIAL_${name}_PROVIDERS`]?.split(',').map(item => item.trim()).filter(Boolean);
  const fromEnv = routeOf(spec, providers);
  if (fromEnv) return { ...fromEnv, source: 'environment' };
  if (spec) console.warn(`[official-proxy] OFFICIAL_${name}_MODEL is not "gateway:<model>" or "deepseek:<model>"; using the default`);
  if (role === 'humming') return { upstream: 'gateway', model: HUMMING_DEFAULT_MODEL, source: 'default' };
  return { upstream: 'deepseek', source: 'default' };
}

/** AI Gateway calls one user may make in a UTC day, and output tokens one call may ask for, when nothing sets them. */
export const AI_GATEWAY_DEFAULTS = { dailyRequests: 300, maxTokens: 65536 } as const;

/**
 * The limits on AI Gateway calls: the console's, else OFFICIAL_AI_GATEWAY_DAILY_REQUESTS
 * and OFFICIAL_AI_GATEWAY_MAX_TOKENS, else the defaults.
 */
export function aiGatewayLimits(
  set: { dailyRequests?: number; maxTokens?: number } = {},
  env: Record<string, string | undefined> = process.env,
): { dailyRequests: number; maxTokens: number } {
  const fromEnv = (name: string) => {
    const value = Number(env[name]?.trim());
    return env[name]?.trim() && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  };
  return {
    dailyRequests: set.dailyRequests ?? fromEnv('OFFICIAL_AI_GATEWAY_DAILY_REQUESTS') ?? fromEnv('OFFICIAL_OPENROUTER_DAILY_REQUESTS') ?? AI_GATEWAY_DEFAULTS.dailyRequests,
    maxTokens: set.maxTokens ?? fromEnv('OFFICIAL_AI_GATEWAY_MAX_TOKENS') ?? fromEnv('OFFICIAL_OPENROUTER_MAX_TOKENS') ?? AI_GATEWAY_DEFAULTS.maxTokens,
  };
}

/** Retry only when the upstream explicitly requires reasoning. */
export function withMandatoryReasoning(payload: Record<string, unknown>, status: number, errorBody: string): Record<string, unknown> | undefined {
  const off = (payload.reasoning as { effort?: unknown } | undefined)?.effort === 'none';
  if (!off || status !== 400 || !/reasoning is mandatory|reasoning.*(?:cannot be disabled|does not support none)/i.test(errorBody)) return undefined;
  return { ...payload, reasoning: { effort: 'low' } };
}

const EFFORT: Record<string, string> = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', max: 'high', xhigh: 'xhigh' };

/** Convert the client's DeepSeek request into a server-controlled Gateway request. */
export function toAiGatewayBody(
  body: Record<string, unknown>,
  route: Extract<OfficialRoute, { upstream: 'gateway' }>,
  maxTokens?: number,
): Record<string, unknown> {
  const {
    thinking, reasoning_effort: effort, temperature: _temperature, messages,
    models: _models, provider: _provider, providerOptions: _providerOptions, provider_options: _providerOptionsSnake,
    reasoning: _reasoning, cache_control: _cache, ...rest
  } = body;
  if (maxTokens !== undefined) {
    const asked = typeof rest.max_tokens === 'number' ? rest.max_tokens : Infinity;
    const completionAsked = typeof rest.max_completion_tokens === 'number' ? rest.max_completion_tokens : Infinity;
    rest.max_tokens = Math.min(asked, completionAsked, maxTokens);
    delete rest.max_completion_tokens;
  }
  const type = (thinking as { type?: unknown } | undefined)?.type;
  const reasoning = type === 'disabled'
    ? { effort: 'none' }
    : type === 'enabled' || effort !== undefined
      ? { effort: EFFORT[String(effort)] ?? 'medium' }
      : undefined;
  return {
    ...rest,
    model: route.model,
    ...(Array.isArray(messages) && {
      messages: messages.map(message => {
        if (!message || typeof message !== 'object') return message;
        const { reasoning_content: _dropped, ...kept } = message as Record<string, unknown>;
        return kept;
      }),
    }),
    ...(reasoning && { reasoning }),
    ...gatewayProviderOptions(route.providers, route.model.startsWith('anthropic/')),
  };
}
