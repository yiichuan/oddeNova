// The model console's API, behind /api/console (rewritten onto the official
// chat function, see vercel.json). Only users named in CONSOLE_ADMIN_USER_IDS
// get an answer; anyone else, signed in or not, gets 404, the same as a route
// that does not exist. With no administrators configured the console is off.
//
//   GET                         → what each role uses, the limits, the offered models
//   PUT  { kind: 'model', role, model | null, providers? }
//   PUT  { kind: 'limits', dailyRequests?, maxTokens? }      (null clears one)
//   POST { action: 'test', model, providers? }               → a short live check of the model

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { authenticateUser } from './session-utils.js';
import { consoleClient, readConsoleSettings, SETTING_KEYS, writeConsoleSetting } from './console-store.js';
import { modelChoices } from './console-models.js';
import { probeModel } from './model-probe.js';
import { OFFICIAL_ROLES, officialRole, openRouterLimits, resolveOfficialRoute, routeOf } from './official-model-route.js';
import { resolveOfficialApiKey } from './official-api-key.js';

const PROVIDER_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_LIMIT = 1_000_000;

export function consoleAdmins(env: Record<string, string | undefined> = process.env): Set<string> {
  return new Set((env.CONSOLE_ADMIN_USER_IDS ?? '').split(',').map(item => item.trim()).filter(Boolean));
}

async function admin(req: VercelRequest): Promise<{ id: string } | 'unavailable' | null> {
  const admins = consoleAdmins();
  if (!admins.size) return null;
  try {
    const auth = await authenticateUser(req);
    return auth && admins.has(auth.user.id) ? { id: auth.user.id } : null;
  } catch {
    return 'unavailable';
  }
}

function providersOf(value: unknown): string[] | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 8 || !value.every(item => typeof item === 'string' && PROVIDER_NAME.test(item))) return false;
  return value.length ? value as string[] : undefined;
}

function limitOf(value: unknown): number | null | undefined | false {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_LIMIT ? value : false;
}

async function state() {
  const settings = await readConsoleSettings({ fresh: true });
  const limits = openRouterLimits(settings);
  return {
    environment: process.env.VERCEL_ENV ?? 'development',
    storeConfigured: Boolean(consoleClient()),
    openRouterConfigured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    roles: OFFICIAL_ROLES.map(role => {
      const route = resolveOfficialRoute(role, process.env, settings.models);
      return {
        role,
        model: route.upstream === 'openrouter' ? `openrouter:${route.model}` : route.model ? `deepseek:${route.model}` : null,
        providers: route.upstream === 'openrouter' ? route.providers ?? [] : [],
        source: route.source,
        changed: settings.changes[SETTING_KEYS.model(role)],
      };
    }),
    limits: {
      ...limits,
      dailyRequestsSource: settings.dailyRequests !== undefined ? 'console' : process.env.OFFICIAL_OPENROUTER_DAILY_REQUESTS ? 'environment' : 'default',
      maxTokensSource: settings.maxTokens !== undefined ? 'console' : process.env.OFFICIAL_OPENROUTER_MAX_TOKENS ? 'environment' : 'default',
    },
    choices: modelChoices(),
  };
}

export async function handleConsoleRequest(req: VercelRequest, res: VercelResponse): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  const user = await admin(req);
  if (user === 'unavailable') return void res.status(503).json({ error: 'Authentication service unavailable' });
  if (!user) return void res.status(404).json({ error: 'Not found' });

  try {
    if (req.method === 'GET') return void res.status(200).json(await state());

    const body = (req.body ?? {}) as Record<string, unknown>;
    const offered = new Set(modelChoices().map(choice => choice.model));

    if (req.method === 'POST' && body.action === 'test') {
      const providers = providersOf(body.providers);
      const route = typeof body.model === 'string' && offered.has(body.model) && providers !== false ? routeOf(body.model, providers) : undefined;
      if (!route) return void res.status(400).json({ error: 'Choose one of the offered models' });
      const result = await probeModel(route, { openrouter: process.env.OPENROUTER_API_KEY?.trim(), deepseek: resolveOfficialApiKey() });
      return void res.status(200).json(result);
    }

    if (req.method === 'PUT' && body.kind === 'model') {
      const role = officialRole(body.role);
      const providers = providersOf(body.providers);
      if (!role || providers === false) return void res.status(400).json({ error: 'Invalid role or providers' });
      if (body.model === null) {
        await writeConsoleSetting(SETTING_KEYS.model(role), null, user.id);
      } else {
        if (typeof body.model !== 'string' || !offered.has(body.model)) return void res.status(400).json({ error: 'Choose one of the offered models' });
        await writeConsoleSetting(SETTING_KEYS.model(role), {
          model: body.model,
          ...(body.model.startsWith('openrouter:') && providers && { providers }),
        }, user.id);
      }
      return void res.status(200).json(await state());
    }

    if (req.method === 'PUT' && body.kind === 'limits') {
      const daily = limitOf(body.dailyRequests);
      const tokens = limitOf(body.maxTokens);
      if (daily === false || tokens === false) return void res.status(400).json({ error: `Limits are whole numbers from 0 to ${MAX_LIMIT}` });
      if (daily !== undefined) await writeConsoleSetting(SETTING_KEYS.dailyRequests, daily, user.id);
      if (tokens !== undefined) await writeConsoleSetting(SETTING_KEYS.maxTokens, tokens, user.id);
      return void res.status(200).json(await state());
    }

    return void res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error('[console] request failed', { method: req.method, error: error instanceof Error ? error.message : 'unknown' });
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Console request failed' });
  }
}
