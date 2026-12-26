import { gatewayProviders, normalizeGatewaySpec } from './ai-gateway.js';
// The model console's settings and the AI Gateway usage count, in Supabase
// (supabase/migrations/*_official_model_console.sql), reached only with the
// service-role key and only from this module.
//
// A deployment without the key or the tables keeps working: settings read as
// empty, so every role falls back to its environment variable, and usage is
// not counted (the AI Gateway key's own spending limit still applies).

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { OFFICIAL_ROLES, type OfficialRole } from './official-model-route.js';
import { VISION_ROLES, type VisionRole } from './official-vision.js';

export type ConsoleRole = OfficialRole | VisionRole;

export function modelEnvironmentGroup(): 'production' | 'nonproduction' {
  return process.env.VERCEL_ENV === 'production' ? 'production' : 'nonproduction';
}

export interface RoleSetting {
  /** Provider-prefixed model ID. */
  model: string;
  providers?: string[];
}

export interface ConsoleSettings {
  models: Partial<Record<ConsoleRole, RoleSetting>>;
  visionFallbacks?: Partial<Record<VisionRole, RoleSetting>>;
  /** AI Gateway calls one user may make in a UTC day. */
  dailyRequests?: number;
  /** The most output tokens one AI Gateway call may ask for. */
  maxTokens?: number;
  /** When and by whom each key was last written. */
  changes: Record<string, { at: string; by?: string }>;
}

export const SETTING_KEYS = {
  dailyRequests: 'limit.openrouter_daily_requests',
  maxTokens: 'limit.openrouter_max_tokens',
  model: (role: ConsoleRole) => `model.${role}`,
  fallback: (role: VisionRole) => `fallback.${role}`,
} as const;

const CACHE_MS = 30_000;
const cache = new Map<ReturnType<typeof modelEnvironmentGroup>, { at: number; settings: ConsoleSettings }>();
let client: SupabaseClient | null | undefined;
let warned = false;

/** The service-role client, or null when this deployment has none. Replaceable in tests. */
export function consoleClient(): SupabaseClient | null {
  if (client !== undefined) return client;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  client = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  return client;
}

export function setConsoleClientForTests(next: SupabaseClient | null | undefined): void {
  client = next;
  cache.clear();
  warned = false;
}

const EMPTY: ConsoleSettings = { models: {}, changes: {} };

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

function roleSetting(value: unknown, allowed: RegExp): RoleSetting | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { model, providers } = value as Record<string, unknown>;
  if (typeof model !== 'string') return undefined;
  const normalized = normalizeGatewaySpec(model);
  if (!allowed.test(normalized)) return undefined;
  const list = Array.isArray(providers) ? providers.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  return { model: normalized, ...(list.length && { providers: normalized.startsWith('gateway:') ? gatewayProviders(list) : list }) };
}

/** The settings as stored, read at most every 30 seconds; empty when they cannot be read. */
export async function readConsoleSettings({ fresh = false } = {}): Promise<ConsoleSettings> {
  const group = modelEnvironmentGroup();
  const previous = cache.get(group);
  if (!fresh && previous && Date.now() - previous.at < CACHE_MS) return previous.settings;
  const prefix = `${group}.`;
  const supabase = consoleClient();
  if (!supabase) return EMPTY;
  const { data, error } = await supabase.from('console_settings').select('key, value, updated_at, updated_by');
  if (error) {
    if (!warned) console.warn('[console] settings could not be read; using environment variables', { code: error.code });
    warned = true;
    return previous?.settings ?? EMPTY;
  }
  const settings: ConsoleSettings = { models: {}, changes: {} };
  for (const row of data ?? []) {
    const storedKey = String(row.key);
    if (!storedKey.startsWith(prefix)) continue;
    const key = storedKey.slice(prefix.length);
    settings.changes[key] = { at: String(row.updated_at), ...(row.updated_by && { by: String(row.updated_by) }) };
    if (key === SETTING_KEYS.dailyRequests) settings.dailyRequests = positive(row.value);
    else if (key === SETTING_KEYS.maxTokens) settings.maxTokens = positive(row.value);
    else if (key.startsWith('fallback.')) {
      const role = VISION_ROLES.find(item => SETTING_KEYS.fallback(item) === key);
      const setting = roleSetting(row.value, /^qwen:\S+$/);
      if (role && setting) (settings.visionFallbacks ??= {})[role] = setting;
    } else {
      const role = [...OFFICIAL_ROLES, ...VISION_ROLES].find(item => SETTING_KEYS.model(item) === key);
      const setting = role && roleSetting(row.value, role === 'image' ? /^gateway:\S+$/ : /^(gateway|deepseek):\S+$/);
      if (role && setting) settings.models[role] = setting;
    }
  }
  cache.set(group, { at: Date.now(), settings });
  return settings;
}

/** Writes one setting, or clears it when value is null. Throws when there is no store. */
export async function writeConsoleSetting(key: string, value: unknown, userId: string): Promise<void> {
  const supabase = consoleClient();
  if (!supabase) throw new Error('The console store is not configured (SUPABASE_SERVICE_ROLE_KEY)');
  const scopedKey = `${modelEnvironmentGroup()}.${key}`;
  const { error } = value === null
    ? await supabase.from('console_settings').delete().eq('key', scopedKey)
    : await supabase.from('console_settings').upsert({ key: scopedKey, value, updated_at: new Date().toISOString(), updated_by: userId });
  if (error) throw new Error(`The setting could not be saved (${error.code ?? 'unknown'})`);
  cache.clear();
}

/**
 * Counts one AI Gateway call for the user, unless today's limit is reached.
 * True when the call may go ahead. Without a store nothing can be counted, so
 * the call goes ahead; when the store fails, it does not.
 */
export async function takeAiGatewayRequest(userId: string, limit: number): Promise<boolean> {
  if (limit <= 0) return false;
  const supabase = consoleClient();
  if (!supabase) return true;
  const { data, error } = await supabase.rpc('take_scoped_model_request', {
    p_environment: modelEnvironmentGroup(), p_user_id: userId, p_limit: limit,
  });
  // A store that is there but fails says nothing about the limit: the call goes to DeepSeek instead.
  if (error) {
    console.warn('[console] AI Gateway usage could not be counted', { code: error.code });
    return false;
  }
  return data === true;
}
