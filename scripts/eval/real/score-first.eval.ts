// Score-first experiment: is the session agent's music weak because it cannot
// write good music, or because writing straight into Strudel bends what it writes?
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/score-first.eval.ts
//
// Arms, all with the same model and the same composition guidance (prompt v31):
//   S  current agent: the brief goes to the real session agent, which writes Strudel.
//   A  score first: the model writes an ABC score only (no Strudel), translated
//      note for note by abc-to-strudel.ts.
//   Rd known-good scores (public domain) through the same deterministic translation.
//   Ra the same scores translated by the real session agent.
// Output: scripts/eval/real/score-first/out/<label>/ with blind clip ids, a
// listening sheet with strudel.cc links, and key.json for unblinding.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runRealTurn, systemPromptFor } from './real-agent';
import { abcToStrudel } from './abc-to-strudel';
import { validateCommittedCode } from '../../../src/agent/tools';
import type { ChatMsg } from '../../../src/agent/loop';

function readEnv(file: string, keys?: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || (keys && !keys.includes(match[1]))) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('scripts/eval/.env'));
readEnv(path.resolve('.env.local'), ['AI_GATEWAY_API_KEY']);

const apiKey = process.env.EVAL_API_KEY || process.env.AI_GATEWAY_API_KEY || '';
const baseUrl = process.env.EVAL_BASE_URL || 'https://ai-gateway.vercel.sh/v1';
const model = process.env.EVAL_MODEL || 'deepseek/deepseek-v4-flash';
const version = process.env.EVAL_VERSION || 'v31';
const label = process.env.EVAL_LABEL || `score-first-${new Date().toISOString().slice(0, 10)}`;
const enabled = process.env.EVAL_REAL === '1' && Boolean(apiKey);
const root = path.resolve('scripts/eval/real/score-first');

const BRIEFS = [
  { id: 'nostalgic-piano', text: '写一首温柔、怀旧的钢琴独奏小品，像傍晚走在回家路上想起旧事，16 小节左右。' },
  { id: 'playful-waltz', text: '写一首轻快、有点俏皮的钢琴圆舞曲，3/4 拍，16 小节左右。' },
  { id: 'late-night-cafe', text: '电钢琴弹主旋律，配一条柔和的贝斯，慵懒的深夜咖啡馆感觉，16 小节左右。' },
  { id: 'valley-folk', text: '长笛吹一段抒情的旋律，钢琴伴奏，像清晨山谷里的民谣，16 小节左右。' },
];

const SOUNDS = [
  'gm_piano', 'gm_bright_acoustic_piano', 'gm_epiano1', 'gm_epiano2', 'gm_electric_grand_piano',
  'gm_flute', 'gm_oboe', 'gm_clarinet', 'gm_violin', 'gm_cello', 'gm_string_ensemble_1',
  'gm_acoustic_guitar_nylon', 'gm_acoustic_bass', 'gm_electric_bass_finger', 'gm_fretless_bass',
  'gm_vibraphone', 'gm_celesta', 'gm_music_box', 'gm_orchestral_harp', 'gm_pad_warm',
];

const ABC_GUIDE = `## 记谱格式：ABC
用 ABC 记谱法写，放进一个 \`\`\`abc 代码块。支持的写法：
- 头部：T: 标题；M: 拍号（如 3/4、4/4、6/8）；L:1/8（固定）；Q: 速度（如 Q:1/4=76，6/8 用 Q:3/8=60）；K: 调（如 C、G、Bb、Am、F#m）
- 声部：每个声部以一行 \`V:名称 sound=音色 gain=0到1\` 开头，后面接这个声部从头到尾的音符；钢琴的左右手写成两个声部。音色只能从这些里选：${SOUNDS.join('、')}
- 音高：C D E F G A B 是 C4–B4；c d e f g a b 是 C5–B5；逗号降八度（C, = C3，C,, = C2），撇号升八度（c' = C6）；^ 升、_ 降、= 还原，临时记号在本小节内有效，调号自动生效
- 时值以八分音符为 1：C = 八分，C2 = 四分，C3 = 附点四分，C4 = 二分，C6 = 附点二分，C8 = 全音符，C/ = 十六分；三连音写 (3CDE
- 休止 z（z2 = 四分休止）；连音线 - 把同一个音延续过小节线（C4- | C2）；和弦写 [CEG]2
- 力度：!pp! !p! !mp! !mf! !f! !ff!（持续到下一个记号），渐强 !<(! … !<)!，渐弱 !>(! … !>)!，重音 !>!，断奏在音符前加 .
- 小节线 |，结尾 |]；弱起时第一小节直接写不完整的拍数；不用反复记号，重复的段落完整写出；各声部的总长度一致`;

async function composerSystemPrompt(): Promise<string> {
  const full = await systemPromptFor(version, 'zh');
  const start = full.indexOf('## 作曲与编曲');
  const end = full.indexOf('### 二、代码书写');
  if (start < 0 || end < 0) throw new Error(`Composition section not found in ${version}`);
  return [
    '你是作曲家。为用户的简报写一份完整的谱子。只写谱，不写任何代码：谱子会被逐音翻译成声音播放，谱面上写的音高、时值、休止、力度和声部，就是听众听到的全部。',
    '',
    full.slice(start, end).trim(),
    '',
    ABC_GUIDE,
    '',
    '先用一两句话说明构思，再给出一个 abc 代码块。',
  ].join('\n');
}

function extractAbc(text: string): string | undefined {
  return text.match(/```abc\s*\n([\s\S]*?)```/)?.[1] ?? text.match(/```\s*\n(X:[\s\S]*?)```/)?.[1];
}

function strudelLink(code: string): string {
  return `https://strudel.cc/#${encodeURIComponent(Buffer.from(code, 'utf8').toString('base64'))}`;
}

interface Clip {
  id: string;
  arm: 'S' | 'A' | 'Rd' | 'Ra';
  source: string;
  code: string;
  valid: boolean;
  error?: string;
  notes?: string;
  abc?: string;
}

const llm = () => createOpenAICaller({ baseUrl, apiKey, model, maxTokens: 16000 });

async function check(code: string): Promise<{ valid: boolean; error?: string }> {
  if (!code.trim()) return { valid: false, error: 'no code' };
  const result = await validateCommittedCode(code, true);
  return result.ok ? { valid: true } : { valid: false, error: String(result.error).slice(0, 400) };
}

async function agentClip(arm: 'S' | 'Ra', source: string, instruction: string): Promise<Omit<Clip, 'id'>> {
  try {
    const turn = await runRealTurn({ instruction, version, locale: 'zh', llm: llm(), timeoutMs: 15 * 60_000 });
    return { arm, source, code: turn.code, ...(await check(turn.code)), notes: turn.explanation };
  } catch (error) {
    return { arm, source, code: '', valid: false, error: String(error).slice(0, 400) };
  }
}

async function scoreFirstClip(brief: { id: string; text: string }): Promise<Omit<Clip, 'id'>> {
  const caller = llm();
  const messages: ChatMsg[] = [
    { role: 'system', content: await composerSystemPrompt() },
    { role: 'user', content: brief.text },
  ];
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await caller.chatWithTools(messages, [], () => {}, () => {});
    const text = response.content ?? '';
    const abc = extractAbc(text);
    try {
      if (!abc) throw new Error('没有找到 abc 代码块');
      const code = abcToStrudel(abc);
      const checked = await check(code);
      if (!checked.valid) throw new Error(checked.error);
      return { arm: 'A', source: brief.id, code, valid: true, abc, notes: text.replace(/```[\s\S]*?```/g, '').trim() };
    } catch (error) {
      lastError = String(error);
      messages.push({ role: 'assistant', content: text });
      messages.push({ role: 'user', content: `这份谱子无法解析：${lastError}。请按记谱格式修正后重新给出完整的 abc 代码块。` });
    }
  }
  return { arm: 'A', source: brief.id, code: '', valid: false, error: lastError };
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

describe.skipIf(!enabled)(`score-first experiment (${model}, ${version})`, () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('runs all four arms and writes a blind listening sheet', async () => {
    const refs = fs.readdirSync(path.join(root, 'refs')).filter(file => file.endsWith('.abc')).sort()
      .map(file => ({ id: file.replace(/\.abc$/, ''), abc: fs.readFileSync(path.join(root, 'refs', file), 'utf8') }));

    const pending: Promise<Omit<Clip, 'id'>>[] = [
      ...BRIEFS.map(brief => agentClip('S', brief.id, brief.text)),
      ...BRIEFS.map(brief => scoreFirstClip(brief)),
      ...refs.map(ref => agentClip('Ra', ref.id,
        `把下面这份谱子用 Strudel 演奏出来：音高、时值、力度和声部都忠实于谱面，不要改编，音色用谱上 sound= 标的音色。\n\n\`\`\`abc\n${ref.abc}\`\`\``)),
      ...refs.map(async ref => {
        const code = abcToStrudel(ref.abc);
        return { arm: 'Rd' as const, source: ref.id, code, ...(await check(code)), abc: ref.abc };
      }),
    ];
    const results = await Promise.all(pending);

    const ids = shuffle(Array.from({ length: results.length }, (_, k) => String(k + 1).padStart(2, '0')));
    const clips: Clip[] = results.map((clip, k) => ({ ...clip, id: ids[k] }));

    const out = path.join(root, 'out', label);
    fs.mkdirSync(path.join(out, 'clips'), { recursive: true });
    for (const clip of clips) fs.writeFileSync(path.join(out, 'clips', `${clip.id}.strudel.js`), clip.code || '// (no code)\n');
    fs.writeFileSync(path.join(out, 'key.json'), JSON.stringify({ label, model, version, clips }, null, 2));

    const line = (clip: Clip) => clip.valid
      ? `- **${clip.id}** — [在 strudel.cc 播放](${strudelLink(clip.code)}) · [代码](clips/${clip.id}.strudel.js)`
      : `- **${clip.id}** — （没有生成可播放的代码）`;
    const sheet = [
      `# 盲听：先写谱 vs 直接写 Strudel（${label}）`,
      '',
      `模型 \`${model}\` · prompt ${version}。听之前不要打开 key.json。`,
      '',
      '## 第一部分：同一个简报的两首，哪首更好听？',
      '每组两首，分别来自不同的写法，组内顺序是随机的。请记下更好听的那首（或“差不多”），再给每首的旋律打 1–5 分。',
      '',
      ...BRIEFS.flatMap((brief, k) => {
        const pair = shuffle(clips.filter(clip => clip.source === brief.id));
        return [`### 第 ${k + 1} 组：${brief.text}`, ...pair.map(line), ''];
      }),
      '## 第二部分：好谱子用 Strudel 演奏出来，好听吗？',
      '每首曲子有两个版本，组内顺序是随机的。请给每个版本打 1–5 分，并记下哪个版本更接近这首曲子本来的样子。',
      '',
      ...refs.flatMap(ref => {
        const pair = shuffle(clips.filter(clip => clip.source === ref.id));
        return [`### ${ref.abc.match(/^T:(.*)$/m)?.[1]?.trim() ?? ref.id}`, ...pair.map(line), ''];
      }),
    ].join('\n');
    fs.writeFileSync(path.join(out, 'listening-sheet.md'), sheet);
    console.log(`Wrote ${out}`);
    expect(clips.length).toBe(BRIEFS.length * 2 + refs.length * 2);
  });
});
