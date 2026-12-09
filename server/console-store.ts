// The model console's settings and the OpenRouter usage count, in Supabase
// (supabase/migrations/*_official_model_console.sql), reached only with the
// service-role key and only from this module.
//
// A deployment without the key or the tables keeps working: settings read as
// empty, so every role falls back to its environment variable, and usage is
// not counted (the OpenRouter key's own spending limit still applies).

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { OFFICIAL_ROLES, type OfficialRole } from './official-model-route.js';

export interface RoleSetting {
  /** `openrouter:<model>` or `deepseek:<model>`. */
  model: string;
  providers?: string[];
}

export interface ConsoleSettings {
  models: Partial<Record<OfficialRole, RoleSetting>>;
  /** OpenRouter calls one user may make in a UTC day. */
  dailyRequests?: number;
  /** The most output tokens one OpenRouter call may ask for. */
  maxTokens?: number;
  /** When and by whom each key was last written. */
  changes: Record<string, { at: string; by?: string }>;
}

export const SETTING_KEYS = {
  dailyRequests: 'limit.openrouter_daily_requests',
  maxTokens: 'limit.openrouter_max_tokens',
  model: (role: OfficialRole) => `model.${role}`,
} as const;

const CACHE_MS = 30_000;
let cache: { at: number; settings: ConsoleSettings } | undefined;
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
  cache = undefined;
  warned = false;
}

const EMPTY: ConsoleSettings = { models: {}, changes: {} };

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

function roleSetting(value: unknown): RoleSetting | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { model, providers } = value as Record<string, unknown>;
  if (typeof model !== 'string' || !/^(openrouter|deepseek):\S+$/.test(model)) return undefined;
  const list = Array.isArray(providers) ? providers.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  return { model, ...(list.length && { providers: list }) };
}

/** The settings as stored, read at most every 30 seconds; empty when they cannot be read. */
export async function readConsoleSettings({ fresh = false } = {}): Promise<ConsoleSettings> {
  if (!fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.settings;
  const supabase = consoleClient();
  if (!supabase) return EMPTY;
  const { data, error } = await supabase.from('console_settings').select('key, value, updated_at, updated_by');
  if (error) {
    if (!warned) console.warn('[console] settings could not be read; using environment variables', { code: error.code });
    warned = true;
    return cache?.settings ?? EMPTY;
  }
  const settings: ConsoleSettings = { models: {}, changes: {} };
  for (const row of data ?? []) {
    const key = String(row.key);
    settings.changes[key] = { at: String(row.updated_at), ...(row.updated_by && { by: String(row.updated_by) }) };
    if (key === SETTING_KEYS.dailyRequests) settings.dailyRequests = positive(row.value);
    else if (key === SETTING_KEYS.maxTokens) settings.maxTokens = positive(row.value);
    else {
      const role = OFFICIAL_ROLES.find(item => SETTING_KEYS.model(item) === key);
      const setting = role && roleSetting(row.value);
      if (role && setting) settings.models[role] = setting;
    }
  }
  cache = { at: Date.now(), settings };
  return settings;
}

/** Writes one setting, or clears it when value is null. Throws when there is no store. */
export async function writeConsoleSetting(key: string, value: unknown, userId: string): Promise<void> {
  const supabase = consoleClient();
  if (!supabase) throw new Error('The console store is not configured (SUPABASE_SERVICE_ROLE_KEY)');
  const { error } = value === null
    ? await supabase.from('console_settings').delete().eq('key', key)
    : await supabase.from('console_settings').upsert({ key, value, updated_at: new Date().toISOString(), updated_by: userId });
  if (error) throw new Error(`The setting could not be saved (${error.code ?? 'unknown'})`);
  cache = undefined;
}

/**
 * Counts one OpenRouter call for the user, unless today's limit is reached.
 * True when the call may go ahead. Without a store nothing can be counted, so
 * the call goes ahead; when the store fails, it does not.
 */
export async function takeOpenRouterRequest(userId: string, limit: number): Promise<boolean> {
  const supabase = consoleClient();
  if (!supabase) return true;
  const { data, error } = await supabase.rpc('take_openrouter_request', { p_user_id: userId, p_limit: limit });
  // A store that is there but fails says nothing about the limit: the call goes to DeepSeek instead.
  if (error) {
    console.warn('[console] OpenRouter usage could not be counted', { code: error.code });
    return false;
  }
  return data === true;
}
