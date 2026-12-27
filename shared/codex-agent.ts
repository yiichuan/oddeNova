import { parseCodexOptions, type CodexOptions } from './codex-models';
export const deepSeekModels = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export type DeepSeekModel = typeof deepSeekModels[number];
export const deepSeekEfforts = ['none', 'low', 'high', 'max'] as const;
export type DeepSeekEffort = typeof deepSeekEfforts[number];
export type DeepSeekOptions = { effort: DeepSeekEffort; pickerModel: DeepSeekModel; pickerEffort: DeepSeekEffort };
export const defaultDeepSeekOptions: DeepSeekOptions = { effort: 'high', pickerModel: 'deepseek-flash', pickerEffort: 'none' };

function parseOptions(input: unknown): DeepSeekOptions {
  if (!input || typeof input !== 'object') throw Error('invalid_agent');
  const effort = deepSeekEfforts.find(value => 'effort' in input && input.effort === value);
  const pickerEffort = deepSeekEfforts.find(value => 'pickerEffort' in input && input.pickerEffort === value);
  const pickerModel = deepSeekModels.find(value => 'pickerModel' in input && input.pickerModel === value);
  if (!effort || !pickerEffort || !pickerModel) throw Error('invalid_agent');
  return { effort, pickerModel, pickerEffort };
}

export type CodexDeepSeek = { engine: 'codex'; provider: 'deepseek'; model: DeepSeekModel; options?: DeepSeekOptions };
export type RouterPhase = 'decision' | 'progress' | 'delivery';
export type RouterSettings = Record<RouterPhase, { model: DeepSeekModel; effort: DeepSeekEffort }>;
export const defaultRouterSettings: RouterSettings = {
  decision: { model: 'deepseek-flash', effort: 'none' },
  progress: { model: 'deepseek-flash', effort: 'none' },
  delivery: { model: 'deepseek-flash', effort: 'none' },
};

function parsePhase(input: unknown): RouterSettings[RouterPhase] {
  if (!input || typeof input !== 'object') throw Error('invalid_agent');
  const model = deepSeekModels.find(value => 'model' in input && input.model === value);
  const effort = deepSeekEfforts.find(value => 'effort' in input && input.effort === value);
  if (!model || !effort) throw Error('invalid_agent');
  return { model, effort };
}

export type CodexAgentConfig = ({ engine: 'codex'; provider?: 'openai'; openai?: CodexOptions } | CodexDeepSeek) & { router?: RouterSettings };
export type CodexSettings = { agent: CodexAgentConfig; keyConfigured: boolean };

export function parseCodexAgentConfig(input: unknown): CodexAgentConfig {
  const agent = parseEngine(input);
  if (!input || typeof input !== 'object' || !('router' in input)) return agent;
  const { router } = input;
  // Legacy engine choices are ignored, including those in saved song ledgers.
  if (router === 'codex' || router === 'codex-deepseek' || router === 'claude-code') return agent;
  if (!router || typeof router !== 'object' || !('decision' in router && 'progress' in router && 'delivery' in router)) throw Error('invalid_agent');
  return { ...agent, router: {
    decision: parsePhase(router.decision), progress: parsePhase(router.progress), delivery: parsePhase(router.delivery),
  } };
}

function parseEngine(input: unknown): CodexAgentConfig {
  if (input && typeof input === 'object' && 'engine' in input) {
    const provider = 'provider' in input ? input.provider : undefined;
    if (input.engine === 'codex' && (provider === 'openai' || (provider === undefined && !('model' in input))))
      return { engine: 'codex', ...('openai' in input && { openai: parseCodexOptions(input.openai) }) };
    if ('model' in input) {
      const model = deepSeekModels.find(value => value === input.model);
      if (model && input.engine === 'codex' && provider === 'deepseek') return {
        engine: 'codex', provider, model, ...('options' in input && { options: parseOptions(input.options) }),
      };
    }
  }
  throw Error('invalid_agent');
}

export interface CodexRun {
  metrics?: CodexMetrics;
  id: string;
  workspace: string;
  title?: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  engine: CodexAgentConfig['engine'];
  provider: 'openai' | 'deepseek';
  models: string[];
  source: 'thread' | 'requested' | 'unknown';
}

export type CodexMetrics = {
  firstScoreMs?: number;
  firstDraftMs?: number;
  firstBindingMs?: number;
  mainCatalogReads?: number;
  pieceReads?: number;
  pieceReused?: number;
  pickerStartedMs?: number;
  pickerFinishedMs?: number;
  waitMs: number;
  queries: number;
  repeated: number;
  lookupChars: number;
  mainLookupChars: number;
  resolved: number;
  adopted: number;
  scores: number;
  mixes: number;
  listeningClips?: number;
  pickerTokens?: number;
  mainTokens?: number;
};
