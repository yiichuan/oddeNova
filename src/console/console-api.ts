// The model console's calls to /api/console (server/model-console.ts), with
// the signed-in user's token. The server decides who may use it.

import { getAccessToken } from '../services/auth-service';

export type ConsoleRole = 'router' | 'session' | 'samples' | 'humming' | 'image' | 'score';
export type SettingSource = 'console' | 'environment' | 'default';

export interface ConsoleState {
  environment: string;
  environmentGroup: 'production' | 'nonproduction';
  officialVisionConfigured: boolean;
  hummingAudio: { model: string; configured: boolean };
  storeConfigured: boolean;
  openRouterConfigured: boolean;
  roles: {
    role: ConsoleRole;
    fallback?: boolean;
    model: string | null;
    providers: string[];
    source: SettingSource;
    changed?: { at: string; by?: string };
  }[];
  limits: { dailyRequests: number; maxTokens: number; dailyRequestsSource: SettingSource; maxTokensSource: SettingSource };
  choices: { model: string; label: string; note?: string }[];
  visionChoices: ConsoleState['choices'];
  visionFallbackChoices: ConsoleState['choices'];
}

export interface ProbeResult {
  ok: boolean;
  durationMs: number;
  rounds: { toolCalls: string[]; reasoned: boolean; details: number }[];
  answer?: string;
  error?: string;
}

export class ConsoleError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(method: 'GET' | 'PUT' | 'POST', body?: unknown): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new ConsoleError('signed-out', 401);
  const response = await fetch('/api/console', {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new ConsoleError(data.error ?? `HTTP ${response.status}`, response.status);
  return data as T;
}

export const consoleApi = {
  state: () => call<ConsoleState>('GET'),
  setModel: (role: ConsoleRole, model: string | null, providers: string[], fallback?: boolean) => call<ConsoleState>('PUT', { kind: 'model', role, model, providers, fallback }),
  setLimits: (limits: { dailyRequests?: number | null; maxTokens?: number | null }) => call<ConsoleState>('PUT', { kind: 'limits', ...limits }),
  test: (role: ConsoleRole, model: string, providers: string[], fallback?: boolean) => call<ProbeResult>('POST', { action: 'test', role, model, providers, fallback }),
};
