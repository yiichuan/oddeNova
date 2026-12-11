// Thinking A/B for the Router-delegated Session: does turning DeepSeek's
// thinking off cost music quality, and how much time does it save?
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/thinking-ab.eval.ts
//   (EVAL_BRIEFS=bossa-evening EVAL_ARMS=N narrows the run; EVAL_EFFORT=low|high|max sets the
//   thinking effort, default high = the app's medium; EVAL_LABEL names the output folder)
//
// Both arms run the production Session: the execution-only system prompt plus
// SESSION_EXECUTION_PROMPT, delegated progress, the real tools and the real
// sample retriever (thinking off, as in the app), on the same endpoint and
// model as the app's `official` provider.
//   T  thinking on, reasoning_effort "high" (the app's "medium" level)
//   N  thinking off
//   W  thinking only in writing and repair rounds (what Router tasks now use)
// Output: scripts/eval/real/score-first/out/<label>/ with blind clip ids, a
// listening sheet with strudel.cc links, metrics.md (read after listening)
// and key.json for unblinding.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runAgentLoop, type LLMCaller, type ProgressEvent } from '../../../src/agent/loop';
import { createSampleRetriever } from '../../../src/agent/sample-retriever';
import { validateCommittedCode } from '../../../src/agent/tools';
import { buildSystemPrompt } from '../../../src/prompts/build-system-prompt';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';

function readEnv(file: string, keys?: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || (keys && !keys.includes(match[1]))) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('scripts/eval/.env'));
readEnv(path.resolve('.env'), ['OFFICIAL_API_KEY']);

const apiKey = process.env.EVAL_API_KEY || process.env.OFFICIAL_API_KEY || '';
const baseUrl = process.env.EVAL_BASE_URL || 'https://api.deepseek.com/v1';
const model = process.env.EVAL_MODEL || 'deepseek-flash';
// DeepSeek reasoning_effort for thinking rounds: the app sends low / high / max for its low / medium / high levels.
const effort = (process.env.EVAL_EFFORT || 'high') as 'low' | 'high' | 'max';
const label = process.env.EVAL_LABEL || `thinking-ab-${new Date().toISOString().slice(0, 10)}`;
const enabled = process.env.EVAL_REAL === '1' && Boolean(apiKey);
const root = path.resolve('scripts/eval/real/score-first');

// Written the way Router words a Session task.
const ALL_BRIEFS = [
  { id: 'cello-lament', task: 'Write a slow, melancholy piece for cello and piano in a minor key: the cello sings a long-breathed melody over a gentle piano accompaniment, like remembering someone who has left. About 16–24 bars, with a clear ending.' },
  { id: 'celtic-jig', task: 'Write a lively Celtic jig in 6/8: a tin whistle or flute plays the dance tune, with a guitar keeping the rhythm and a light bodhrán-like drum. Two contrasting 8-bar strains, each played twice, then end.' },
  { id: 'bossa-evening', task: 'Write a relaxed bossa nova: nylon-string guitar comping with jazzy chords, a soft melody on flute or vibraphone, a walking upright bass and light brush or shaker percussion. Warm summer-evening mood, about 16–24 bars.' },
  { id: 'lofi-rain', task: 'Write a lo-fi hip-hop study beat: a mellow electric piano chord progression with a short melodic hook, a deep round bass, and a laid-back swung drum groove (soft kick, snare on 2 and 4, dusty hats). Rainy-window mood, about 16 bars that loop well.' },
];

const only = (list: string | undefined) => list?.split(',').map(item => item.trim()).filter(Boolean);
const BRIEFS = ALL_BRIEFS.filter(brief => !only(process.env.EVAL_BRIEFS) || only(process.env.EVAL_BRIEFS)!.includes(brief.id));
const ARMS = ([
  { id: 'T', thinking: true, rounds: 'all' },
  { id: 'N', thinking: false, rounds: 'all' },
  { id: 'W', thinking: true, rounds: 'writing' },
] as const).filter(arm => !only(process.env.EVAL_ARMS) || only(process.env.EVAL_ARMS)!.includes(arm.id));

interface Run {
  id: string;
  arm: 'T' | 'N' | 'W';
  source: string;
  code: string;
  valid: boolean;
  error?: string;
  explanation?: string;
  committed: boolean;
  iterations: number;
  durationMs: number;
  /** Per music-model request: wall time and output tokens, in order. */
  requests: { ms: number; outputTokens: number; calls: string[] }[];
  /** Tool results the model saw before each request after the first (truncated). */
  toolResults: string[][];
  toolCalls: Record<string, number>;
  toolErrors: string[];
  inputTokens: number;
  outputTokens: number;
}

async function check(code: string): Promise<{ valid: boolean; error?: string }> {
  if (!code.trim()) return { valid: false, error: 'no code' };
  const result = await validateCommittedCode(code, true);
  return result.ok ? { valid: true } : { valid: false, error: String(result.error).slice(0, 400) };
}

async function runSession(brief: typeof BRIEFS[number], arm: typeof ARMS[number]): Promise<Omit<Run, 'id'>> {
  const base = createOpenAICaller({ baseUrl, apiKey, model, maxTokens: 131072, deepseekThinking: { effort } });
  const requests: Run['requests'] = [];
  const toolResults: Run['toolResults'] = [];
  const music: LLMCaller = {
    async chatWithTools(...args) {
      const messages = args[0];
      const lastAssistant = messages.map(m => m.role).lastIndexOf('assistant');
      if (lastAssistant >= 0) {
        toolResults.push(messages.slice(lastAssistant + 1).filter(m => m.role === 'tool')
          .map(m => `${m.name}: ${String(m.content).slice(0, 1500)}`));
      }
      const started = Date.now();
      const response = await base.chatWithTools(...args);
      requests.push({ ms: Date.now() - started, outputTokens: response.usage?.outputTokens ?? 0, calls: response.toolCalls.map(call => call.name) });
      return response;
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
      sampleSearch: createSampleRetriever(createOpenAICaller({ baseUrl, apiKey, model, maxTokens: 8000, deepseekThinking: { effort: 'low' } })),
      enableThinking: arm.thinking,
      thinkingRounds: arm.rounds,
      thinkingLevel: 'medium',
      timeoutMs: 15 * 60_000,
      onProgress: (event: ProgressEvent) => {
        if (event.kind === 'tool_call') toolCalls[event.name] = (toolCalls[event.name] ?? 0) + 1;
        if (event.kind === 'tool_result' && !event.ok && event.error) toolErrors.push(`${event.name}: ${event.error.slice(0, 200)}`);
      },
    });
    return {
      arm: arm.id, source: brief.id, code: result.code, ...(await check(result.code)),
      explanation: result.explanation, committed: result.committed, iterations: result.iterations,
      durationMs: Date.now() - started, requests, toolResults, toolCalls, toolErrors,
      inputTokens: 0, outputTokens: requests.reduce((sum, r) => sum + r.outputTokens, 0),
    };
  } catch (error) {
    return {
      arm: arm.id, source: brief.id, code: '', valid: false, error: String(error).slice(0, 400),
      committed: false, iterations: requests.length, durationMs: Date.now() - started, requests, toolResults, toolCalls, toolErrors,
      inputTokens: 0, outputTokens: requests.reduce((sum, r) => sum + r.outputTokens, 0),
    };
  }
}

function strudelLink(code: string): string {
  return `https://strudel.cc/#${encodeURIComponent(Buffer.from(code, 'utf8').toString('base64'))}`;
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);

describe.skipIf(!enabled)(`thinking A/B for the delegated Session (${model})`, () => {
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

  it('runs each brief with thinking on and off and writes a blind listening sheet', async () => {
    const results = await Promise.all(BRIEFS.flatMap(brief => ARMS.map(arm => runSession(brief, arm))));
    const ids = shuffle(Array.from({ length: results.length }, (_, k) => String(k + 1).padStart(2, '0')));
    const runs: Run[] = results.map((run, k) => ({ ...run, id: ids[k] }));

    const out = path.join(root, 'out', label);
    fs.mkdirSync(path.join(out, 'clips'), { recursive: true });
    for (const run of runs) fs.writeFileSync(path.join(out, 'clips', `${run.id}.strudel.js`), run.code || '// (no code)\n');
    fs.writeFileSync(path.join(out, 'key.json'), JSON.stringify({ label, model, runs }, null, 2));

    const line = (run: Run) => run.valid
      ? `- **${run.id}** — [在 strudel.cc 播放](${strudelLink(run.code)}) · [代码](clips/${run.id}.strudel.js)`
      : `- **${run.id}** — （没有生成可播放的代码）`;
    fs.writeFileSync(path.join(out, 'listening-sheet.md'), [
      `# 盲听：Session 开思考 vs 关思考（${label}）`,
      '',
      `模型 \`${model}\`。听之前不要打开 key.json 和 metrics.md（耗时会暴露版本）。`,
      '每组两首来自同一个任务，组内顺序随机。记下更好听的那首（或“差不多”），再给每首打 1–5 分。',
      '',
      ...BRIEFS.flatMap((brief, k) => [
        `### 第 ${k + 1} 组：${brief.task}`,
        ...shuffle(runs.filter(run => run.source === brief.id)).map(line),
        '',
      ]),
    ].join('\n'));

    const row = (run: Run) => `| ${run.source} | ${run.arm} | ${run.id} | ${seconds(run.durationMs)} | ${run.iterations} | ${run.outputTokens} | ${run.valid ? '✓' : '✗'} | ${run.requests.map(r => `${seconds(r.ms)}s/${r.outputTokens}t ${r.calls.join('+') || '—'}`).join(' → ')} | ${run.toolErrors.length} |`;
    const mean = (arm: Run['arm'], pick: (run: Run) => number) => {
      const list = runs.filter(run => run.arm === arm);
      return list.reduce((sum, run) => sum + pick(run), 0) / list.length;
    };
    fs.writeFileSync(path.join(out, 'metrics.md'), [
      `# 指标（${label}，听完再看）`,
      '',
      '| 任务 | 组 | 编号 | 总耗时 s | 轮数 | 输出 token | 可播放 | 每轮（耗时/输出 token 调用） | 工具报错 |',
      '|---|---|---|---|---|---|---|---|---|',
      ...BRIEFS.flatMap(brief => ARMS.map(arm => runs.find(run => run.source === brief.id && run.arm === arm.id)!)).map(row),
      '',
      ...ARMS.map(arm => `- ${arm.id}（${!arm.thinking ? '关思考' : arm.rounds === 'writing' ? '只在写谱轮思考' : '开思考'}）：平均 ${seconds(mean(arm.id, run => run.durationMs))} s，${mean(arm.id, run => run.iterations).toFixed(1)} 轮，${Math.round(mean(arm.id, run => run.outputTokens))} 输出 token`),
    ].join('\n'));
    console.log(`Wrote ${out}`);
    expect(runs.length).toBe(BRIEFS.length * ARMS.length);
  });
});
