// Which model answers an official request, chosen on the server per role.
//
// The client names the role a request plays (?role=session) and nothing else:
// the model is the server's to choose, so a model can be changed in the
// deployment's environment without a client release, and a client cannot spend
// the official keys on a model it picks itself.
//
//   OFFICIAL_SESSION_MODEL=openrouter:anthropic/claude-x   → OpenRouter, that model
//   OFFICIAL_SESSION_MODEL=deepseek:deepseek-v4-pro        → DeepSeek, that model
//   OFFICIAL_SESSION_PROVIDERS=anthropic,google-vertex     → OpenRouter upstreams, in order, no others
//
// The model console (/console, server/console-store.ts) can set a role's model
// too; a console setting comes before the environment variable. A role with
// neither, an unknown role or no role keeps today's behaviour: the request goes
// to DeepSeek as the client wrote it, except humming, whose notes go to
// HUMMING_DEFAULT_MODEL on OpenRouter. Web search has its own server-side routing.

export const OFFICIAL_ROLES = ['router', 'session', 'samples', 'humming'] as const;
export type OfficialRole = typeof OFFICIAL_ROLES[number];

export type OfficialRoute =
  | { upstream: 'deepseek'; model?: string }
  | { upstream: 'openrouter'; model: string; providers?: string[] };

export function officialRole(value: unknown): OfficialRole | undefined {
  const role = Array.isArray(value) ? value[0] : value;
  return (OFFICIAL_ROLES as readonly unknown[]).includes(role) ? role as OfficialRole : undefined;
}

/** Reads the frame measurements of a hummed take into notes unless the console or OFFICIAL_HUMMING_MODEL says otherwise. */
export const HUMMING_DEFAULT_MODEL = 'openai/gpt-6.2-sol';

/** A model as the console and the environment write it, `openrouter:<model>` or `deepseek:<model>`, as a route. */
export function routeOf(spec: string | undefined, providers?: string[]): OfficialRoute | undefined {
  const match = spec?.trim().match(/^(openrouter|deepseek):(\S+)$/);
  if (!match) return undefined;
  if (match[1] === 'deepseek') return { upstream: 'deepseek', model: match[2] };
  return { upstream: 'openrouter', model: match[2], ...(providers?.length && { providers }) };
}

/** Where a role's route came from: the console, an environment variable, or neither (DeepSeek as sent). */
export type RouteSource = 'console' | 'environment' | 'default';

/**
 * The route for a role: the console's setting, else OFFICIAL_<ROLE>_MODEL,
 * else humming's OpenRouter default, else DeepSeek as sent. A value that is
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
  if (spec) console.warn(`[official-proxy] OFFICIAL_${name}_MODEL is not "openrouter:<model>" or "deepseek:<model>"; using the default`);
  if (role === 'humming') return { upstream: 'openrouter', model: HUMMING_DEFAULT_MODEL, source: 'default' };
  return { upstream: 'deepseek', source: 'default' };
}

/** OpenRouter calls one user may make in a UTC day, and output tokens one call may ask for, when nothing sets them. */
export const OPENROUTER_DEFAULTS = { dailyRequests: 300, maxTokens: 65536 } as const;

/**
 * The limits on OpenRouter calls: the console's, else OFFICIAL_OPENROUTER_DAILY_REQUESTS
 * and OFFICIAL_OPENROUTER_MAX_TOKENS, else the defaults.
 */
export function openRouterLimits(
  set: { dailyRequests?: number; maxTokens?: number } = {},
  env: Record<string, string | undefined> = process.env,
): { dailyRequests: number; maxTokens: number } {
  const fromEnv = (name: string) => {
    const value = Number(env[name]?.trim());
    return env[name]?.trim() && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  };
  return {
    dailyRequests: set.dailyRequests ?? fromEnv('OFFICIAL_OPENROUTER_DAILY_REQUESTS') ?? OPENROUTER_DEFAULTS.dailyRequests,
    maxTokens: set.maxTokens ?? fromEnv('OFFICIAL_OPENROUTER_MAX_TOKENS') ?? OPENROUTER_DEFAULTS.maxTokens,
  };
}

/**
 * The same OpenRouter request with reasoning turned on at the lowest effort,
 * for a model that refused it turned off (some, such as Claude Opus 5.5,
 * always reason); undefined when the request did not turn reasoning off or the
 * refusal was something else.
 */
export function withMandatoryReasoning(payload: Record<string, unknown>, status: number, errorBody: string): Record<string, unknown> | undefined {
  const off = (payload.reasoning as { enabled?: unknown } | undefined)?.enabled === false;
  if (!off || status !== 400 || !/reasoning is mandatory/i.test(errorBody)) return undefined;
  return { ...payload, reasoning: { effort: 'low' } };
}

const CACHE = { type: 'ephemeral' } as const;

// DeepSeek's effort values (low, high, max) on OpenRouter's scale.
const EFFORT: Record<string, string> = { minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', max: 'high', xhigh: 'high' };

/**
 * A request the client wrote for DeepSeek, rewritten for OpenRouter: the
 * route's model, DeepSeek's `thinking` / `reasoning_effort` as OpenRouter's
 * `reasoning`, no caller temperature (reasoning models fix their own), and no
 * DeepSeek `reasoning_content` on earlier messages, and output tokens held to
 * `maxTokens`. Everything else, including `reasoning_details` the client echoes
 * back, passes through.
 *
 * Claude caches a prompt only where the request marks it, and DeepSeek, which
 * the client writes for, caches without marks. So a Claude request marks the
 * first system message, reused by every turn, and asks OpenRouter to mark the
 * end of the conversation too, reused by the next round of the same turn.
 */
export function toOpenRouterBody(
  body: Record<string, unknown>,
  route: Extract<OfficialRoute, { upstream: 'openrouter' }>,
  maxTokens?: number,
): Record<string, unknown> {
  const { thinking, reasoning_effort: effort, temperature: _temperature, messages, ...rest } = body;
  if (maxTokens !== undefined) {
    const asked = typeof rest.max_tokens === 'number' ? rest.max_tokens : Infinity;
    rest.max_tokens = Math.min(asked, maxTokens);
    delete rest.max_completion_tokens;
  }
  const type = (thinking as { type?: unknown } | undefined)?.type;
  const reasoning = type === 'disabled'
    ? { enabled: false }
    : type === 'enabled' || effort !== undefined
      ? { effort: EFFORT[String(effort)] ?? 'medium' }
      : undefined;
  const claude = route.model.startsWith('anthropic/');
  let systemMarked = false;
  return {
    ...rest,
    model: route.model,
    ...(Array.isArray(messages) && {
      messages: messages.map(message => {
        if (!message || typeof message !== 'object') return message;
        const { reasoning_content: _dropped, ...kept } = message as Record<string, unknown>;
        if (claude && !systemMarked && kept.role === 'system' && typeof kept.content === 'string') {
          systemMarked = true;
          return { ...kept, content: [{ type: 'text', text: kept.content, cache_control: CACHE }] };
        }
        return 'reasoning_content' in message ? kept : message;
      }),
    }),
    ...(claude && { cache_control: CACHE }),
    ...(reasoning && { reasoning }),
    ...(route.providers && { provider: { order: route.providers, allow_fallbacks: false } }),
  };
}
