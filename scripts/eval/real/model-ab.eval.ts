// Model A/B for the Router-delegated Session: which model writes the better
// music with the same prompt — DeepSeek-V4.1-Flash (what the app uses now),
// Kimi K3 or GLM-5.3?
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/model-ab.eval.ts
//   (EVAL_BRIEFS=lofi-rain and EVAL_ARMS=D,K narrow the run; EVAL_LABEL names the output folder;
//   EVAL_MERGE=<label> keeps that run's results for the arms not run now and re-blinds them together)
//
// Every arm runs the production Session as the app runs a Router task: the
// active execution-only system prompt plus SESSION_EXECUTION_PROMPT and the real
// tools, with medium thinking in every round so all three models think equally:
// each provider's thinking fields are the ones the app sends at the medium level
// (resolveOpenAIThinkingParams; DeepSeek's medium is reasoning_effort "high"). Sample search stays on DeepSeek flash for every arm, so only the
// music model differs.
//   D  deepseek-flash (DeepSeek-V4.1-Flash), key OFFICIAL_API_KEY in .env
//   K  kimi-k3 (Moonshot), key KIMI_API_KEY in .env.local; its briefs run one at a time,
//      because the account allows one concurrent kimi-k3 request and 3 requests a minute:
//      its requests are spaced and retried on 429, and that wait is left out of its time
//   G  glm-5.3 (Zhipu), key GLM_API_KEY in .env.local
// Output: scripts/eval/real/score-first/out/<label>/ with blind clip ids, a
// listening sheet with strudel.cc links, metrics.md and key.json (read after
// listening).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runAgentLoop, type LLMCaller, type ProgressEvent } from '../../../src/agent/loop';
import { createSampleRetriever } from '../../../src/agent/sample-retriever';
import { validateCommittedCode } from '../../../src/agent/tools';
import { buildSystemPrompt } from '../../../src/prompts/build-system-prompt';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';
import { resolveOpenAIClassificationParams, resolveOpenAIThinkingParams } from '../../../src/services/thinking-params';

function readEnv(file: string, keys: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || !keys.includes(match[1])) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('.env'), ['OFFICIAL_API_KEY']);
readEnv(path.resolve('.env.local'), ['KIMI_API_KEY', 'GLM_API_KEY']);

const label = process.env.EVAL_LABEL || `model-ab-${new Date().toISOString().slice(0, 10)}`;
const root = path.resolve('scripts/eval/real/score-first');
const deepseek = { baseUrl: 'https://api.deepseek.com/v1', apiKey: process.env.OFFICIAL_API_KEY || '' };

const only = (list: string | undefined) => list?.split(',').map(item => item.trim()).filter(Boolean);

const ALL_ARMS = [
  { id: 'D', name: 'DeepSeek-V4.1-Flash', provider: 'official', model: 'deepseek-flash', ...deepseek },
  { id: 'K', name: 'Kimi K3', provider: 'kimi', model: 'kimi-k3', baseUrl: 'https://api.moonshot.cn/v1', apiKey: process.env.KIMI_API_KEY || '', serial: true, rpm: 3 },
  { id: 'G', name: 'GLM-5.3', provider: 'glm', model: 'glm-5.3', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: process.env.GLM_API_KEY || '' },
] as const;
const ARMS = ALL_ARMS.filter(arm => !only(process.env.EVAL_ARMS) || only(process.env.EVAL_ARMS)!.includes(arm.id));
type Arm = typeof ALL_ARMS[number];

const enabled = process.env.EVAL_REAL === '1' && Boolean(deepseek.apiKey) && ARMS.every(arm => arm.apiKey);

// Written the way Router words a Session task; each leans on melody and musicality.
const ALL_BRIEFS = [
  { id: 'lofi-rain', task: 'Write a lo-fi hip-hop study beat: a mellow electric piano chord progression with a short melodic hook, a deep round bass, and a laid-back swung drum groove (soft kick, snare on 2 and 4, dusty hats). Rainy-window mood, about 16 bars that loop well.' },
  { id: 'synthwave-drive', task: 'Write an 80s synthwave track for a night drive: a pulsing analog synth bass in eighth notes, a wide warm pad, a bright saw lead melody, and a gated-reverb style drum machine beat. About 110 BPM, 16–24 bars with a build into the chorus.' },
  { id: 'cello-lament', task: 'Write a slow, melancholy piece for cello and piano in a minor key: the cello sings a long-breathed melody over a gentle piano accompaniment, like remembering someone who has left. About 16–24 bars, with a clear ending.' },
  { id: 'folk-morning', task: 'Write a warm acoustic folk tune for a spring morning walk: fingerpicked guitar, a singable melody on flute or harmonica that you could hum afterwards, a light upright bass and soft percussion. About 100 BPM, a verse and a chorus, 24–32 bars.' },
];
const BRIEFS = ALL_BRIEFS.filter(brief => !only(process.env.EVAL_BRIEFS) || only(process.env.EVAL_BRIEFS)!.includes(brief.id));

interface Run {
  id: string;
  arm: Arm['id'];
  source: string;
  code: string;
  valid: boolean;
  error?: string;
  explanation?: string;
  committed: boolean;
  iterations: number;
  durationMs: number;
  outputTokens: number;
  /** Time spent waiting on the provider's rate limit, not working; left out of the reported time. */
  waitMs?: number;
  toolCalls: Record<string, number>;
  toolErrors: string[];
}

async function check(code: string): Promise<{ valid: boolean; error?: string }> {
  if (!code.trim()) return { valid: false, error: 'no code' };
  const result = await validateCommittedCode(code, true);
  return result.ok ? { valid: true } : { valid: false, error: String(result.error).slice(0, 400) };
}

/** The music model, sending each provider's thinking fields the way the app does. */
function musicCaller(arm: Arm) {
  return createOpenAICaller({
    baseUrl: arm.baseUrl, apiKey: arm.apiKey, model: arm.model, maxTokens: 131072,
    omitTemperature: arm.provider === 'kimi',
    ...(arm.provider === 'official'
      ? { deepseekThinking: { effort: 'high' as const } }
      : { thinkingParams: (thinking: boolean) => thinking
        ? resolveOpenAIThinkingParams(arm.provider, arm.model, 'medium')
        : resolveOpenAIClassificationParams(arm.provider, arm.model) }),
  });
}

/** When each rate-limited arm last sent a request. */
const lastRequestAt = new Map<string, number>();

async function runSession(brief: typeof BRIEFS[number], arm: Arm): Promise<Omit<Run, 'id'>> {
  const base = musicCaller(arm);
  let outputTokens = 0;
  let requests = 0;
  let waitMs = 0;
  const sleep = async (ms: number) => { waitMs += ms; await new Promise(resolve => setTimeout(resolve, ms)); };
  const rpm = 'rpm' in arm ? arm.rpm : undefined;
  const music: LLMCaller = {
    async chatWithTools(...args) {
      let response: Awaited<ReturnType<LLMCaller['chatWithTools']>> | undefined;
      for (let attempt = 0; !response; attempt++) {
        if (rpm) {
          const gap = 60_000 / rpm + 1000 - (Date.now() - (lastRequestAt.get(arm.id) ?? 0));
          if (gap > 0) await sleep(gap);
          lastRequestAt.set(arm.id, Date.now());
        }
        try {
          response = await base.chatWithTools(...args);
        } catch (error) {
          if ((error as { status?: number }).status !== 429 || attempt >= 20) throw error;
          await sleep(30_000);
        }
      }
      requests++;
      outputTokens += response.usage?.outputTokens ?? 0;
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
      sampleSearch: createSampleRetriever(createOpenAICaller({ ...deepseek, model: 'deepseek-flash', maxTokens: 8000, deepseekThinking: { effort: 'low' } })),
      enableThinking: true,
      thinkingRounds: 'all',
      thinkingLevel: 'medium',
      timeoutMs: 20 * 60_000,
      onProgress: (event: ProgressEvent) => {
        if (event.kind === 'tool_call') toolCalls[event.name] = (toolCalls[event.name] ?? 0) + 1;
        if (event.kind === 'tool_result' && !event.ok && event.error) toolErrors.push(`${event.name}: ${event.error.slice(0, 200)}`);
      },
    });
    return {
      arm: arm.id, source: brief.id, code: result.code, ...(await check(result.code)),
      explanation: result.explanation, committed: result.committed, iterations: result.iterations,
      durationMs: Date.now() - started - waitMs, waitMs, outputTokens, toolCalls, toolErrors,
    };
  } catch (error) {
    return {
      arm: arm.id, source: brief.id, code: '', valid: false, error: String(error).slice(0, 400),
      committed: false, iterations: requests, durationMs: Date.now() - started - waitMs, waitMs, outputTokens, toolCalls, toolErrors,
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

describe.skipIf(!enabled)('model A/B for the delegated Session', () => {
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

  it('runs each brief on every model and writes a blind listening sheet', async () => {
    // Arms run side by side; a serial arm runs its briefs one after another.
    const perArm = await Promise.all(ARMS.map(async arm => {
      if (!('serial' in arm && arm.serial)) return Promise.all(BRIEFS.map(brief => runSession(brief, arm)));
      const done: Omit<Run, 'id'>[] = [];
      for (const brief of BRIEFS) done.push(await runSession(brief, arm));
      return done;
    }));
    const merged = process.env.EVAL_MERGE
      ? (JSON.parse(fs.readFileSync(path.join(root, 'out', process.env.EVAL_MERGE, 'key.json'), 'utf8')).runs as Run[])
        .filter(run => !ARMS.some(arm => arm.id === run.arm) && BRIEFS.some(brief => brief.id === run.source))
        .map(({ id: _id, ...run }) => run)
      : [];
    const results = [...perArm.flat(), ...merged];
    const runArms = ALL_ARMS.filter(arm => results.some(run => run.arm === arm.id));
    const ids = shuffle(Array.from({ length: results.length }, (_, k) => String(k + 1).padStart(2, '0')));
    const runs: Run[] = results.map((run, k) => ({ ...run, id: ids[k] }));

    const out = path.join(root, 'out', label);
    fs.mkdirSync(path.join(out, 'clips'), { recursive: true });
    for (const run of runs) fs.writeFileSync(path.join(out, 'clips', `${run.id}.strudel.js`), run.code || '// (no code)\n');
    fs.writeFileSync(path.join(out, 'key.json'), JSON.stringify({ label, arms: runArms.map(({ id, name, model }) => ({ id, name, model })), runs }, null, 2));

    const line = (run: Run) => run.valid
      ? `- **${run.id}** — [在 strudel.cc 播放](${strudelLink(run.code)}) · [代码](clips/${run.id}.strudel.js)`
      : `- **${run.id}** — （没有生成可播放的代码）`;
    fs.writeFileSync(path.join(out, 'listening-sheet.md'), [
      `# 盲听：哪个模型写的音乐更好（${label}）`,
      '',
      '听之前不要打开代码、key.json 和 metrics.md（写法和耗时会暴露模型）。',
      '这一轮听**整体音乐性**：旋律好不好记、节奏有没有变化和性格、有没有发展和走向、编配和音色是否得当。',
      `每组 ${runArms.length} 首来自同一个任务，组内顺序随机。给每首打 1–5 分，再记下组内最好的一首。`,
      '',
      ...BRIEFS.flatMap((brief, k) => [
        `### 第 ${k + 1} 组：${brief.task}`,
        ...shuffle(runs.filter(run => run.source === brief.id)).map(line),
        '',
      ]),
    ].join('\n'));

    const row = (run: Run) => `| ${run.source} | ${run.arm} | ${run.id} | ${(run.durationMs / 1000).toFixed(0)}${run.waitMs ? `（另等限流 ${(run.waitMs / 1000).toFixed(0)}）` : ''} | ${run.iterations} | ${run.outputTokens} | ${run.valid ? '✓' : `✗ ${run.error?.slice(0, 80) ?? ''}`} | ${run.toolErrors.length} |`;
    fs.writeFileSync(path.join(out, 'metrics.md'), [
      `# 指标（${label}，听完再看）`,
      '',
      ...runArms.map(arm => `- ${arm.id}：${arm.name}（\`${arm.model}\`）`),
      '',
      '| 任务 | 组 | 编号 | 耗时 s（不含限流等待） | 轮数 | 输出 token | 可播放 | 工具报错 |',
      '|---|---|---|---|---|---|---|---|',
      ...BRIEFS.flatMap(brief => runArms.map(arm => runs.find(run => run.source === brief.id && run.arm === arm.id)!)).map(row),
    ].join('\n'));
    console.log(`Wrote ${out}`);
    expect(runs.length).toBe(BRIEFS.length * runArms.length);
  });
});
