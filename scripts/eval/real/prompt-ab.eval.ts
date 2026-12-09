// Prompt-version A/B: the same user request through two Session prompt
// versions, several takes each, for a blind listening test.
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/prompt-ab.eval.ts
//   (EVAL_VERSIONS=v34,v35 picks the versions, EVAL_TASK the request, EVAL_RUNS the takes
//   per version, EVAL_LABEL the output folder)
//
// Each take runs the Session as the app runs a Router task of depth "full": the
// version's execution-only system prompt plus SESSION_EXECUTION_PROMPT, the
// real tools and loop, thinking in writing rounds at medium effort. The brief
// carries the user's words unchanged (no Router), so the prompt version is the
// only difference between arms. Session and sample search run on
// DeepSeek-V4.1-Flash through OpenRouter (OPENROUTER_API_KEY in .env.local).
// Output: scripts/eval/real/score-first/out/<label>/ with blind clip ids, a
// listening sheet with strudel.cc links, metrics.md and key.json (read after
// listening).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runAgentLoop, type ChatMsg, type LLMCaller, type ProgressEvent } from '../../../src/agent/loop';
import { createSampleRetriever } from '../../../src/agent/sample-retriever';
import { validateCommittedCode } from '../../../src/agent/tools';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';
import type { PlanShape } from '../../../src/agent/score-plan';

function readEnv(file: string, keys: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || !keys.includes(match[1])) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('.env.local'), ['OPENROUTER_API_KEY']);

const MODEL = 'deepseek/deepseek-v4.1-flash-1017';
const openrouter = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY || '' };
const versions = (process.env.EVAL_VERSIONS || 'v34,v35').split(',').map(v => v.trim()).filter(Boolean);
const task = process.env.EVAL_TASK || '写一首 16 秒的钢琴曲，主题是“乐园”';
const runsPerVersion = Math.max(1, Number(process.env.EVAL_RUNS) || 3);
const label = process.env.EVAL_LABEL || `prompt-ab-${versions.join('-')}-${new Date().toISOString().slice(0, 10)}`;
const enabled = process.env.EVAL_REAL === '1' && Boolean(openrouter.apiKey);

type PromptVersion = { AGENT_SYSTEM_PROMPT_OPENAI: (persona: string, name: string) => string; PLAN_SHAPE?: PlanShape };
const promptModules = import.meta.glob<PromptVersion>('../../../src/prompts/versions/v*.ts');

/** The version's Session prompt, as buildSystemPrompt({ executionOnly: true, locale: 'zh' }) builds it, and the plan shape it teaches. */
async function promptVersion(version: string): Promise<{ systemPrompt: string; planShape: PlanShape }> {
  const entry = Object.entries(promptModules).find(([file]) => file.endsWith(`/${version}.ts`));
  if (!entry) throw new Error(`Unknown prompt version ${version}`);
  const module = await entry[1]();
  return {
    systemPrompt: module.AGENT_SYSTEM_PROMPT_OPENAI('', 'Session Agent') + '\n' + SESSION_EXECUTION_PROMPT,
    planShape: module.PLAN_SHAPE ?? 'sections',
  };
}

interface Run {
  id: string;
  version: string;
  take: number;
  code: string;
  valid: boolean;
  error?: string;
  explanation?: string;
  committed: boolean;
  iterations: number;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  retries: number;
  toolCalls: Record<string, number>;
  toolErrors: string[];
  /** The last plan sent with writeScore, and writeScore's last answer. */
  plan?: unknown;
  lastWriteScore?: string;
}

async function check(code: string): Promise<{ valid: boolean; error?: string }> {
  if (!code.trim()) return { valid: false, error: 'no code' };
  const result = await validateCommittedCode(code, true);
  return result.ok ? { valid: true } : { valid: false, error: String(result.error).slice(0, 400) };
}

async function runSession(version: string, take: number): Promise<Omit<Run, 'id'>> {
  let inputTokens = 0;
  let outputTokens = 0;
  let requests = 0;
  let retries = 0;
  let plan: unknown;
  let lastWriteScore: string | undefined;
  const base = createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 65536, openrouterReasoning: { effort: 'medium' } });
  const music: LLMCaller = {
    async chatWithTools(messages, ...rest) {
      const answers = messages.filter((message: ChatMsg) => message.role === 'tool' && message.name === 'writeScore');
      if (answers.length) lastWriteScore = String(answers[answers.length - 1].content ?? '');
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await base.chatWithTools(messages, ...rest);
          requests++;
          inputTokens += response.usage?.inputTokens ?? 0;
          outputTokens += response.usage?.outputTokens ?? 0;
          for (const call of response.toolCalls) {
            if (call.name !== 'writeScore') continue;
            try {
              const args = JSON.parse(call.arguments) as { plan?: unknown };
              if (args.plan) plan = args.plan;
            } catch { /* kept as is */ }
          }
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
      instruction: JSON.stringify({ task, depth: 'full', waveformAvailable: false }),
      initialCode: '',
      locale: 'zh',
      ...await promptVersion(version),
      delegated: true,
      llm: music,
      sampleSearch: createSampleRetriever(createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 8000, openrouterReasoning: { effort: 'low' } })),
      enableThinking: true,
      thinkingRounds: 'writing',
      thinkingLevel: 'medium',
      timeoutMs: 30 * 60_000,
      onProgress: (event: ProgressEvent) => {
        if (event.kind === 'tool_call') toolCalls[event.name] = (toolCalls[event.name] ?? 0) + 1;
        if (event.kind === 'tool_result' && !event.ok && event.error) toolErrors.push(`${event.name}: ${event.error.slice(0, 200)}`);
      },
    });
    return {
      version, take, code: result.code, ...(await check(result.code)),
      explanation: result.explanation, committed: result.committed, iterations: result.iterations,
      durationMs: Date.now() - started, inputTokens, outputTokens, retries, toolCalls, toolErrors, plan, lastWriteScore,
    };
  } catch (error) {
    return {
      version, take, code: '', valid: false, error: String(error).slice(0, 400), committed: false, iterations: requests,
      durationMs: Date.now() - started, inputTokens, outputTokens, retries, toolCalls, toolErrors, plan, lastWriteScore,
    };
  }
}

/** A strudel.cc link carrying the code in its hash; whole-line comments and extra spaces are dropped. */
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

describe.skipIf(!enabled)('prompt version A/B', () => {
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

  it('runs the request on every version and writes a blind listening sheet', async () => {
    const jobs = versions.flatMap(version => Array.from({ length: runsPerVersion }, (_, take) => ({ version, take: take + 1 })));
    const results = await Promise.all(jobs.map(({ version, take }) => runSession(version, take)));
    const ids = shuffle(Array.from({ length: results.length }, (_, k) => String(k + 1).padStart(2, '0')));
    const runs: Run[] = results.map((run, k) => ({ ...run, id: ids[k] })).sort((a, b) => a.id.localeCompare(b.id));

    const out = path.resolve('scripts/eval/real/score-first/out', label);
    fs.mkdirSync(path.join(out, 'clips'), { recursive: true });
    for (const run of runs) fs.writeFileSync(path.join(out, 'clips', `${run.id}.strudel.js`), run.code || '// (no code)\n');
    fs.writeFileSync(path.join(out, 'key.json'), JSON.stringify({ label, task, model: MODEL, versions, runs }, null, 2));

    fs.writeFileSync(path.join(out, 'listening-sheet.md'), [
      `# 盲听：同一提示词，两版 Session 提示词（${label}）`,
      '',
      '听之前不要打开代码、key.json 和 metrics.md（写法和耗时会暴露版本）。',
      `提示词：${task}`,
      `共 ${runs.length} 首，顺序随机。听**整体音乐性**：旋律好不好记、节奏有没有性格、有没有走向、钢琴写法是否得当、是否贴合“乐园”。给每首打 1–5 分，再记下最好的一首。`,
      '',
      ...runs.map(run => run.valid
        ? `- **${run.id}** — [在 strudel.cc 播放](${strudelLink(run.code)}) · [代码](clips/${run.id}.strudel.js)`
        : `- **${run.id}** — （没有生成可播放的代码）`),
    ].join('\n'));

    const seconds = (run: Run) => run.lastWriteScore?.match(/"seconds":\s*([\d.]+)/)?.[1] ?? '?';
    fs.writeFileSync(path.join(out, 'metrics.md'), [
      `# 指标（${label}，听完再看）`,
      '',
      `- 模型：\`${MODEL}\`（音乐与选样相同）`,
      `- 提示词：${task}`,
      '',
      '| 版本 | 编号 | 作品秒数 | 耗时 s | 轮数 | 输入 token | 输出 token | 可播放 | 工具调用 | 工具报错 | 重试 |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
      ...runs.slice().sort((a, b) => a.version.localeCompare(b.version) || a.take - b.take).map(run =>
        `| ${run.version}#${run.take} | ${run.id} | ${seconds(run)} | ${(run.durationMs / 1000).toFixed(0)} | ${run.iterations} | ${run.inputTokens} | ${run.outputTokens} | ${run.valid ? '✓' : `✗ ${run.error?.slice(0, 80) ?? ''}`} | ${Object.entries(run.toolCalls).map(([name, n]) => `${name}×${n}`).join(' ')} | ${run.toolErrors.length} | ${run.retries} |`),
    ].join('\n'));
    console.log(`Wrote ${out}`);
    expect(runs.length).toBe(jobs.length);
  });
});
