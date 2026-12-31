// Sound-design A/B for the Router-delegated Session: does the Sound design
// module (prompt v33) make single notes sound right — envelopes, filters and
// the rest of the effect chain — compared with the prompt before it (v32)?
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/sound-design-ab.eval.ts
//   (EVAL_BRIEFS=lofi-rain narrows the run; EVAL_LABEL names the output folder)
//
// Both arms run the production Session as the app runs a Router task: the
// execution-only system prompt plus SESSION_EXECUTION_PROMPT, the real tools
// and sample retriever, DeepSeek thinking only in writing and repair rounds.
//   B  baseline: v32 as it was before the module, i.e. without "Sound design"
//      and with the composition module's original wording (modules carry no
//      version, so the two sentences that now point to the new module are
//      restored here)
//   S  v33: the Sound design module assembled after Composition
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
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';
import { AGENT_SYSTEM_PROMPT_OPENAI as V32 } from '../../../src/prompts/versions/v32';
import { AGENT_SYSTEM_PROMPT_OPENAI as V33 } from '../../../src/prompts/versions/v33';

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
const label = process.env.EVAL_LABEL || `sound-design-ab-${new Date().toISOString().slice(0, 10)}`;
const enabled = process.env.EVAL_REAL === '1' && Boolean(apiKey);
const root = path.resolve('scripts/eval/real/score-first');

/** The composition module's wording before the Sound design module, keyed by the wording that replaced it. */
const BEFORE_SOUND_DESIGN: [string, string][] = [
  [
    '- **直接写的有音高轨道**没有逐音的演奏，起音、余音和亮度按《音色设计》写进链里；不写时 GM 音色的音会在时值结束时戛然而止。',
    '- **直接写的有音高轨道**同样按乐器族写 `.attack()`、`.release()`：弦乐和铺底 attack 约 0.05–0.15、release 0.3–0.6，管乐 attack 0.02–0.06，钢琴和拨弦 release 0.3–0.6。不写时 GM 音色的音会在时值结束时戛然而止。',
  ],
  ['，会翻译成同名的 Strudel 方法；写哪些、写多少见《音色设计》。', '，会翻译成同名的 Strudel 方法。'],
];

function baselinePrompt(): string {
  let prompt = V32('', 'Session Agent');
  for (const [now, before] of BEFORE_SOUND_DESIGN) {
    if (!prompt.includes(now)) throw new Error(`baseline: wording not found: ${now.slice(0, 30)}`);
    prompt = prompt.replace(now, before);
  }
  if (prompt.includes('音色设计')) throw new Error('baseline still mentions 音色设计');
  return prompt;
}

const ARMS = [
  { id: 'B', name: 'v32（无音色设计）', systemPrompt: baselinePrompt() },
  { id: 'S', name: 'v33（音色设计）', systemPrompt: V33('', 'Session Agent') },
] as const;

// Written the way Router words a Session task; each leans on timbre in a different way.
const ALL_BRIEFS = [
  { id: 'lofi-rain', task: 'Write a lo-fi hip-hop study beat: a mellow electric piano chord progression with a short melodic hook, a deep round bass, and a laid-back swung drum groove (soft kick, snare on 2 and 4, dusty hats). Rainy-window mood, about 16 bars that loop well.' },
  { id: 'synthwave-drive', task: 'Write an 80s synthwave track for a night drive: a pulsing analog synth bass in eighth notes, a wide warm pad, a bright saw lead melody, and a gated-reverb style drum machine beat. About 110 BPM, 16–24 bars with a build into the chorus.' },
  { id: 'cello-lament', task: 'Write a slow, melancholy piece for cello and piano in a minor key: the cello sings a long-breathed melody over a gentle piano accompaniment, like remembering someone who has left. About 16–24 bars, with a clear ending.' },
  { id: 'pluck-house', task: 'Write a melodic deep-house groove: short plucky synth chords on the off-beats, a rubbery synth bass line, a soft bell-like arpeggio on top, and a four-on-the-floor kick with crisp hats and claps. About 122 BPM, 16 bars.' },
];

const only = (list: string | undefined) => list?.split(',').map(item => item.trim()).filter(Boolean);
const BRIEFS = ALL_BRIEFS.filter(brief => !only(process.env.EVAL_BRIEFS) || only(process.env.EVAL_BRIEFS)!.includes(brief.id));

interface Run {
  id: string;
  arm: 'B' | 'S';
  source: string;
  code: string;
  valid: boolean;
  error?: string;
  explanation?: string;
  committed: boolean;
  iterations: number;
  durationMs: number;
  outputTokens: number;
  toolCalls: Record<string, number>;
  toolErrors: string[];
}

async function check(code: string): Promise<{ valid: boolean; error?: string }> {
  if (!code.trim()) return { valid: false, error: 'no code' };
  const result = await validateCommittedCode(code, true);
  return result.ok ? { valid: true } : { valid: false, error: String(result.error).slice(0, 400) };
}

async function runSession(brief: typeof BRIEFS[number], arm: typeof ARMS[number]): Promise<Omit<Run, 'id'>> {
  const base = createOpenAICaller({ baseUrl, apiKey, model, maxTokens: 131072, deepseekThinking: { effort: 'high' } });
  let outputTokens = 0;
  let requests = 0;
  const music: LLMCaller = {
    async chatWithTools(...args) {
      const response = await base.chatWithTools(...args);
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
      systemPrompt: arm.systemPrompt + '\n' + SESSION_EXECUTION_PROMPT.zh,
      delegated: true,
      llm: music,
      sampleSearch: createSampleRetriever(createOpenAICaller({ baseUrl, apiKey, model, maxTokens: 8000, deepseekThinking: { effort: 'low' } })),
      enableThinking: true,
      thinkingRounds: 'writing',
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
      durationMs: Date.now() - started, outputTokens, toolCalls, toolErrors,
    };
  } catch (error) {
    return {
      arm: arm.id, source: brief.id, code: '', valid: false, error: String(error).slice(0, 400),
      committed: false, iterations: requests, durationMs: Date.now() - started, outputTokens, toolCalls, toolErrors,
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

/** Effect-chain calls per layer, so the metrics show what each arm actually wrote. */
function effectSummary(code: string): string {
  const names = ['attack', 'decay', 'sustain', 'release', 'lpf', 'lpq', 'lpenv', 'lpattack', 'lpdecay', 'lpsustain', 'hpf', 'fm', 'fmh', 'fmdecay', 'fmsustain', 'penv', 'vib', 'room', 'delay', 'distort', 'unison', 'detune'];
  return code.split(/\/\*\s*@layer\s+/).slice(1).map(layer => {
    const layerName = layer.match(/^(\S+)/)?.[1] ?? '?';
    const sound = layer.match(/\.s(?:ound)?\(\s*["'`]([^"'`]+)/)?.[1] ?? layer.match(/\bs\(\s*["'`]([^"'`]+)/)?.[1] ?? '?';
    const used = names.filter(name => new RegExp(`\\.${name}\\(`).test(layer));
    return `${layerName}(${sound}): ${used.join(' ') || '—'}`;
  }).join('<br>');
}

describe.skipIf(!enabled)(`sound-design A/B for the delegated Session (${model})`, () => {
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

  it('runs each brief on both prompts and writes a blind listening sheet', async () => {
    const results = await Promise.all(BRIEFS.flatMap(brief => ARMS.map(arm => runSession(brief, arm))));
    const ids = shuffle(Array.from({ length: results.length }, (_, k) => String(k + 1).padStart(2, '0')));
    const runs: Run[] = results.map((run, k) => ({ ...run, id: ids[k] }));

    const out = path.join(root, 'out', label);
    fs.mkdirSync(path.join(out, 'clips'), { recursive: true });
    for (const run of runs) fs.writeFileSync(path.join(out, 'clips', `${run.id}.strudel.js`), run.code || '// (no code)\n');
    fs.writeFileSync(path.join(out, 'key.json'), JSON.stringify({ label, model, arms: ARMS.map(({ id, name }) => ({ id, name })), runs }, null, 2));

    const line = (run: Run) => run.valid
      ? `- **${run.id}** — [在 strudel.cc 播放](${strudelLink(run.code)}) · [代码](clips/${run.id}.strudel.js)`
      : `- **${run.id}** — （没有生成可播放的代码）`;
    fs.writeFileSync(path.join(out, 'listening-sheet.md'), [
      `# 盲听：音色设计模块（${label}）`,
      '',
      `模型 \`${model}\`。听之前不要打开代码、key.json 和 metrics.md（效果链写法会暴露版本）。`,
      '这一轮只听**单个音的音色**，不评旋律和编曲：每个声部的音头、亮度变化、尾音像不像它该是的乐器或合成音色，音与音之间是否糊在一起或被硬切。',
      '每组两首来自同一个任务，组内顺序随机。记下音色更好的那首（或“差不多”），再给每首的音色打 1–5 分。',
      '',
      ...BRIEFS.flatMap((brief, k) => [
        `### 第 ${k + 1} 组：${brief.task}`,
        ...shuffle(runs.filter(run => run.source === brief.id)).map(line),
        '',
      ]),
    ].join('\n'));

    const row = (run: Run) => `| ${run.source} | ${run.arm} | ${run.id} | ${(run.durationMs / 1000).toFixed(0)} | ${run.iterations} | ${run.valid ? '✓' : '✗'} | ${effectSummary(run.code)} | ${run.toolErrors.length} |`;
    fs.writeFileSync(path.join(out, 'metrics.md'), [
      `# 指标（${label}，听完再看）`,
      '',
      ...ARMS.map(arm => `- ${arm.id}：${arm.name}`),
      '',
      '| 任务 | 组 | 编号 | 耗时 s | 轮数 | 可播放 | 各层效果链 | 工具报错 |',
      '|---|---|---|---|---|---|---|---|',
      ...BRIEFS.flatMap(brief => ARMS.map(arm => runs.find(run => run.source === brief.id && run.arm === arm.id)!)).map(row),
    ].join('\n'));
    console.log(`Wrote ${out}`);
    expect(runs.length).toBe(BRIEFS.length * ARMS.length);
  });
});
