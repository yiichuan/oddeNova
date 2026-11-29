// Runs one turn of the real session agent: the given prompt version's system
// prompt, the real tools (validate, strudelDocs, the two-view checks) and the
// real loop. Must run under vitest (see vitest.eval.config.ts), because the
// Strudel runtime needs the @kabelsalat/web alias.

import { runAgentLoop, type LLMCaller, type LLMUsage, type ProgressEvent } from '../../../src/agent/loop';
import { buildPersonaBlock } from '../../../src/persona/oddenova';

type PromptModule = {
  AGENT_SYSTEM_PROMPT_OPENAI: (persona: string, name: string) => string;
  AGENT_SYSTEM_PROMPT_EN: (persona: string, name: string) => string;
};

const promptModules = import.meta.glob<PromptModule>('../../../src/prompts/versions/v*.ts');

export async function systemPromptFor(version: string, locale: 'zh' | 'en'): Promise<string> {
  const entry = Object.entries(promptModules).find(([path]) => path.endsWith(`/${version}.ts`));
  if (!entry) throw new Error(`Unknown prompt version ${version}`);
  const module = await entry[1]();
  return locale === 'zh'
    ? module.AGENT_SYSTEM_PROMPT_OPENAI(buildPersonaBlock('zh'), 'oddeNova')
    : module.AGENT_SYSTEM_PROMPT_EN(buildPersonaBlock('en'), 'oddeNova');
}

export interface RealTurnResult {
  code: string;
  sectionCode: string | null;
  explanation: string;
  committed: boolean;
  iterations: number;
  terminationReason?: string;
  /** Calls per tool name, e.g. { setCode: 2, validate: 2, strudelDocs: 1, commit: 1 }. */
  toolCalls: Record<string, number>;
  /** validate/commit failures returned to the model. */
  toolErrors: string[];
  usage: { inputTokens: number; outputTokens: number; requests: number };
  durationMs: number;
}

export async function runRealTurn(options: {
  instruction: string;
  currentCode?: string;
  currentSectionCode?: string | null;
  version: string;
  locale?: 'zh' | 'en';
  llm: LLMCaller;
  /** Set when the caller tracks usage itself (createOpenAICaller's onUsage). */
  usage?: { inputTokens: number; outputTokens: number; requests: number };
  maxIter?: number;
  timeoutMs?: number;
}): Promise<RealTurnResult> {
  const started = Date.now();
  const locale = options.locale ?? 'zh';
  const toolCalls: Record<string, number> = {};
  const toolErrors: string[] = [];
  const usage = options.usage ?? { inputTokens: 0, outputTokens: 0, requests: 0 };
  const counting: LLMCaller = options.usage ? options.llm : {
    async chatWithTools(...args) {
      const response = await options.llm.chatWithTools(...args);
      const used: LLMUsage | undefined = response.usage;
      usage.requests++;
      if (used) {
        usage.inputTokens += used.inputTokens;
        usage.outputTokens += used.outputTokens;
      }
      return response;
    },
  };
  const result = await runAgentLoop({
    instruction: options.instruction,
    initialCode: options.currentCode ?? '',
    initialSectionCode: options.currentSectionCode ?? null,
    locale,
    systemPrompt: await systemPromptFor(options.version, locale),
    llm: counting,
    maxIter: options.maxIter,
    timeoutMs: options.timeoutMs,
    enableThinking: false,
    onProgress: (event: ProgressEvent) => {
      if (event.kind === 'tool_call') toolCalls[event.name] = (toolCalls[event.name] ?? 0) + 1;
      if (event.kind === 'tool_result' && !event.ok && event.error) toolErrors.push(`${event.name}: ${event.error.slice(0, 200)}`);
    },
  });
  return {
    code: result.code,
    sectionCode: result.sectionCode ?? null,
    explanation: result.explanation,
    committed: result.committed,
    iterations: result.iterations,
    terminationReason: result.terminationReason,
    toolCalls,
    toolErrors,
    usage,
    durationMs: Date.now() - started,
  };
}
