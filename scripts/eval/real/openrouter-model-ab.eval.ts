// Model A/B through OpenRouter: which model writes the better music with the
// same prompt, without any provider's official key.
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/openrouter-model-ab.eval.ts
//   (EVAL_BRIEFS=piano-relaxed and EVAL_ARMS=D,G narrow the run; EVAL_LABEL names the output
//   folder; EVAL_RUNS=2 writes each model more than once)
//
// Every arm runs the production Session as the app runs a Router task: the
// active execution-only system prompt plus SESSION_EXECUTION_PROMPT and the real
// tools, thinking in every round at OpenRouter's unified reasoning effort
// "medium", temperature left to each model's default. Sample search runs on the
// same DeepSeek model for every arm, so only the music model differs. The key is
// OPENROUTER_API_KEY in .env.local.
// Output: scripts/eval/real/score-first/out/<label>/ with blind clip ids, a
// listening sheet with strudel.cc links, metrics.md (time per run and the
// upstream providers OpenRouter routed to) and key.json (read after listening).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runAgentLoop, type LLMCaller, type ProgressEvent } from '../../../src/agent/loop';
import { createSampleRetriever } from '../../../src/agent/sample-retriever';
import { validateCommittedCode } from '../../../src/agent/tools';
import { buildSystemPrompt } from '../../../src/prompts/build-system-prompt';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';

function readEnv(file: string, keys: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || !keys.includes(match[1])) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('.env.local'), ['OPENROUTER_API_KEY']);

const label = process.env.EVAL_LABEL || `openrouter-ab-${new Date().toISOString().slice(0, 10)}`;
const root = path.resolve('scripts/eval/real/score-first');
const openrouter = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY || '' };
const only = (list: string | undefined) => list?.split(',').map(item => item.trim()).filter(Boolean);

// The newest model of each family on OpenRouter as of 2026-12-06.
const ALL_ARMS = [
  { id: 'D', name: 'DeepSeek-V4.1-Flash (1017)', model: 'deepseek/deepseek-v4.1-flash-1017' },
  { id: 'G', name: 'GLM-5.4', model: 'z-ai/glm-5.4' },
  { id: 'K', name: 'Kimi K3.1 Pro', model: 'moonshotai/kimi-k3.1-pro' },
  { id: 'M', name: 'MiniMax-M4', model: 'minimax/minimax-m4' },
] as const;
const ARMS = ALL_ARMS.filter(arm => !only(process.env.EVAL_ARMS) || only(process.env.EVAL_ARMS)!.includes(arm.id));
type Arm = typeof ALL_ARMS[number];
const RUNS_PER_ARM = Math.max(1, Number(process.env.EVAL_RUNS) || 1);
const SEARCH_MODEL = 'deepseek/deepseek-v4.1-flash-1017';

const enabled = process.env.EVAL_REAL === '1' && Boolean(openrouter.apiKey);

// The user's words, given to every model unchanged.
const ALL_BRIEFS = [
  { id: 'citypop-tokyo-rain', task: '一段 city pop，16 小节，场景是在雨夜开车穿过东京街道' },
  { id: 'piano-relaxed', task: '一段一分钟的钢琴曲，主题是“轻松”' },
];
const BRIEFS = ALL_BRIEFS.filter(brief => !only(process.env.EVAL_BRIEFS) || only(process.env.EVAL_BRIEFS)!.includes(brief.id));

interface Run {
  id: string;
  arm: Arm['id'];
  source: string;
  take: number;
  code: string;
  valid: boolean;
  error?: string;
  explanation?: string;
  committed: boolean;
  iterations: number;
  durationMs: number;
  outputTokens: number;
  providers: string[];
  retries: number;
  toolCalls: Record<string, number>;
  toolErrors: string[];
}

async function check(code: string): Promise<{ valid: boolean; error?: string }> {
  if (!code.trim()) return { valid: false, error: 'no code' };
  const result = await validateCommittedCode(code, true);
  return result.ok ? { valid: true } : { valid: false, error: String(result.error).slice(0, 400) };
}

async function runSession(brief: typeof BRIEFS[number], arm: Arm, take: number): Promise<Omit<Run, 'id'>> {
  let outputTokens = 0;
  let requests = 0;
  let retries = 0;
  const providers = new Set<string>();
  const base = createOpenAICaller({
    ...openrouter, model: arm.model, maxTokens: 131072, omitTemperature: true,
    openrouterReasoning: { effort: 'medium' }, onProvider: provider => providers.add(provider),
  });
  // Retry rate limits and upstream failures; the retried request's time stays in the total.
  const music: LLMCaller = {
    async chatWithTools(...args) {
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await base.chatWithTools(...args);
          requests++;
          outputTokens += response.usage?.outputTokens ?? 0;
          return response;
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (attempt >= 4 || (status !== undefined && status !== 429 && status < 500)) throw error;
          retries++;
          await new Promise(resolve => setTimeout(resolve, 10_000 * (attempt + 1)));
        }
      }
    },
  };
  const toolCalls: Record<string, number> = {};
  const toolErrors: string[] = [];
  const started = Date.now();
  try {
    const result = await runAgentLoop({
      instruction: JSON.stringify({ task: brief.task, waveformAvailable: false }),
      initialCode: '',
      locale: 'zh',
      systemPrompt: buildSystemPrompt({ executionOnly: true, locale: 'zh' }) + '\n' + SESSION_EXECUTION_PROMPT.zh,
      delegated: true,
      llm: music,
      sampleSearch: createSampleRetriever(createOpenAICaller({
        ...openrouter, model: SEARCH_MODEL, maxTokens: 8000, openrouterReasoning: { effort: 'low' },
      })),
      enableThinking: true,
      thinkingRounds: 'all',
      thinkingLevel: 'medium',
      timeoutMs: 30 * 60_000,
      onProgress: (event: ProgressEvent) => {
        if (event.kind === 'tool_call') toolCalls[event.name] = (toolCalls[event.name] ?? 0) + 1;
        if (event.kind === 'tool_result' && !event.ok && event.error) toolErrors.push(`${event.name}: ${event.error.slice(0, 200)}`);
      },
    });
    return {
      arm: arm.id, source: brief.id, take, code: result.code, ...(await check(result.code)),
      explanation: result.explanation, committed: result.committed, iterations: result.iterations,
      durationMs: Date.now() - started, outputTokens, providers: [...providers], retries, toolCalls, toolErrors,
    };
  } catch (error) {
    return {
      arm: arm.id, source: brief.id, take, code: '', valid: false, error: String(error).slice(0, 400),
      committed: false, iterations: requests, durationMs: Date.now() - started, outputTokens,
      providers: [...providers], retries, toolCalls, toolErrors,
    };
  }
}

/**
 * A strudel.cc link carrying the code in its hash. Whole-line comments,
 * indentation and repeated spaces are dropped (the music is unchanged) and the
 * base64 is not percent-encoded (strudel.cc decodes either), so a long piece
 * still fits in a link the Markdown viewer renders.
 */
function strudelLink(code: string): string {
  const compact = code.split('\n')
    .map(line => line.trim().replace(/ {2,}/g, ' '))
    .filter(line => line && !line.startsWith('//') && !/^\/\*.*\*\/$/.test(line))
    .join('\n');
  return `https://strudel.cc/#${Buffer.from(`${compact}\n`, 'utf8').toString('base64')}`;
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

describe.skipIf(!enabled)('model A/B through OpenRouter', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
    // The sample catalog is served from public/ in the app; read it from disk here.
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/sample-annotations/')) {
        return new Response(fs.readFileSync(path.resolve('public', url.slice(1))), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  it('runs the brief on every model and writes a blind listening sheet', async () => {
    const jobs = ARMS.flatMap(arm => BRIEFS.flatMap(brief => Array.from({ length: RUNS_PER_ARM }, (_, take) => ({ arm, brief, take: take + 1 }))));
    const results = await Promise.all(jobs.map(({ arm, brief, take }) => runSession(brief, arm, take)));
    const ids = shuffle(Array.from({ length: results.length }, (_, k) => String(k + 1).padStart(2, '0')));
    const runs: Run[] = results.map((run, k) => ({ ...run, id: ids[k] }));

    const out = path.join(root, 'out', label);
    fs.mkdirSync(path.join(out, 'clips'), { recursive: true });
    for (const run of runs) fs.writeFileSync(path.join(out, 'clips', `${run.id}.strudel.js`), run.code || '// (no code)\n');
    fs.writeFileSync(path.join(out, 'key.json'), JSON.stringify({ label, searchModel: SEARCH_MODEL, arms: ARMS, runs }, null, 2));

    const line = (run: Run) => run.valid
      ? `- **${run.id}** — [在 strudel.cc 播放](${strudelLink(run.code)}) · [代码](clips/${run.id}.strudel.js)`
      : `- **${run.id}** — （没有生成可播放的代码）`;
    fs.writeFileSync(path.join(out, 'listening-sheet.md'), [
      `# 盲听：哪个模型写的音乐更好（${label}）`,
      '',
      '听之前不要打开代码、key.json 和 metrics.md（写法和耗时会暴露模型）。',
      '这一轮听**整体音乐性**：旋律好不好记、节奏有没有变化和性格、有没有发展和走向、编配和音色是否得当，以及是否贴合提示词。',
      `每组 ${runs.length / BRIEFS.length} 首来自同一个提示词，组内顺序随机。给每首打 1–5 分，再记下组内最好的一首。`,
      '',
      ...BRIEFS.flatMap((brief, k) => [
        `### 第 ${k + 1} 组：${brief.task}`,
        ...shuffle(runs.filter(run => run.source === brief.id)).map(line),
        '',
      ]),
    ].join('\n'));

    const row = (run: Run) => `| ${run.source} | ${run.arm}${RUNS_PER_ARM > 1 ? `#${run.take}` : ''} | ${run.id} | ${(run.durationMs / 1000).toFixed(0)} | ${run.iterations} | ${run.outputTokens} | ${run.valid ? '✓' : `✗ ${run.error?.slice(0, 80) ?? ''}`} | ${run.toolErrors.length} | ${run.retries} | ${run.providers.join(', ')} |`;
    fs.writeFileSync(path.join(out, 'metrics.md'), [
      `# 指标（${label}，听完再看）`,
      '',
      ...ARMS.map(arm => `- ${arm.id}：${arm.name}（\`${arm.model}\`）`),
      `- 选样检索：\`${SEARCH_MODEL}\`（所有组相同）`,
      '',
      '| 任务 | 组 | 编号 | 耗时 s | 轮数 | 输出 token | 可播放 | 工具报错 | 重试 | OpenRouter 上游 |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...runs.slice().sort((a, b) => a.arm.localeCompare(b.arm) || a.take - b.take).map(row),
    ].join('\n'));
    console.log(`Wrote ${out}`);
    expect(runs.length).toBe(jobs.length);
  });
});
