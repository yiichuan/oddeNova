// The score kept beside the code, exercised end to end with a real model:
// multi-turn sessions where the user edits the code by hand between turns.
//
//   EVAL_REAL=1 npx vitest run --config vitest.eval.config.ts scripts/eval/real/score-sync.eval.ts
//
// Scenarios (EVAL_SCENARIOS=wrapper,left,jianpu,moon,silent-night to pick):
// - wrapper: a call chained on by hand (.late) survives the voice being resent.
// - left:    a hand edit the score cannot hold (an <a b> alternation) leaves the
//            layer to the code: Session edits the code directly; then a rewrite
//            request takes it back into the score as a voice of the same name.
// - jianpu, moon, silent-night: a score page's typed jianpu (江南, 月亮代表我的心
//            with chord names and a pickup, 平安夜 in 3/4 with no meter given)
//            reaches Session read bar by bar; the written melody is checked
//            note by note against the page, lengths and intervals.
//
// Writes a report of every turn to scripts/eval/real/score-sync/out/<label>.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createOpenAICaller } from './openai-caller';
import { runAgentLoop, type ChatMsg, type LLMCaller, type RunAgentResult } from '../../../src/agent/loop';
import { createSampleRetriever } from '../../../src/agent/sample-retriever';
import { buildSystemPrompt } from '../../../src/prompts/build-system-prompt';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';
import { parseScore } from '../../../src/agent/parser';
import { composeAbc, type ScoreSource } from '../../../src/agent/score-source';
import { translateAbc } from '../../../src/agent/abc-score';
import { describeJianpuReading, formatBeats, readJianpuText } from '../../../src/lib/jianpu-text';

function readEnv(file: string, keys: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || !keys.includes(match[1])) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('.env.local'), ['OPENROUTER_API_KEY']);

const openrouter = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY || '' };
const MODEL = process.env.EVAL_MODEL || 'deepseek/deepseek-v4.1-flash-1017';
const enabled = process.env.EVAL_REAL === '1' && Boolean(openrouter.apiKey);
const label = process.env.EVAL_LABEL || `score-sync-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
const out = path.resolve('scripts/eval/real/score-sync/out', label);
const pick = process.env.EVAL_SCENARIOS?.split(',').map(item => item.trim());

interface Turn {
  instruction: string;
  /** The user message Session received, from the code block on. */
  userTurn: string;
  /** Every tool call with its arguments and what it returned. */
  tools: { name: string; args: string; result: string }[];
  result: RunAgentResult;
}

function caller(): LLMCaller {
  const base = createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 65536, omitTemperature: true, openrouterReasoning: { effort: 'medium' } });
  return {
    async chatWithTools(...args) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await base.chatWithTools(...args);
        } catch (error) {
          const status = (error as { status?: number }).status;
          if (attempt >= 4 || (status !== undefined && status !== 429 && status < 500)) throw error;
          await new Promise(resolve => setTimeout(resolve, 10_000 * (attempt + 1)));
        }
      }
    },
  };
}

async function turn(instruction: string, code: string, scoreSource: ScoreSource | undefined, extra: Record<string, unknown> = {}): Promise<Turn> {
  const { soundingEvents } = await import('../../../src/services/strudel');
  const llm = caller();
  let seen: ChatMsg[] = [];
  const recording: LLMCaller = {
    async chatWithTools(messages, ...rest) {
      seen = messages;
      return llm.chatWithTools(messages, ...rest);
    },
  };
  const result = await runAgentLoop({
    instruction: JSON.stringify({ task: instruction, ...extra }),
    initialCode: code,
    ...(scoreSource && { scoreSource }),
    locale: 'zh',
    systemPrompt: buildSystemPrompt({ executionOnly: true, locale: 'zh' }) + '\n' + SESSION_EXECUTION_PROMPT.zh,
    delegated: true,
    llm: recording,
    sounding: soundingEvents,
    sampleSearch: createSampleRetriever(createOpenAICaller({ ...openrouter, model: MODEL, maxTokens: 8000, openrouterReasoning: { effort: 'low' } })),
    enableThinking: true,
    thinkingRounds: 'all',
    thinkingLevel: 'medium',
    timeoutMs: 20 * 60_000,
  });
  const user = seen.find(message => message.role === 'user');
  const text = typeof user?.content === 'string' ? user.content : JSON.stringify(user?.content ?? '');
  const results = new Map(seen.filter(message => message.role === 'tool').map(message => [message.tool_call_id, String(message.content)]));
  const tools = seen.flatMap(message => (message.tool_calls ?? []).map(call => ({
    name: call.function.name, args: call.function.arguments, result: results.get(call.id) ?? '(none)',
  })));
  return { instruction, userTurn: text.slice(Math.max(0, text.indexOf('```'))), tools, result };
}

/** The first layer that plays pitches, by name. */
function pitchedLayer(code: string): string {
  const layer = parseScore(code).layers.find(item => /^\s*(?:\$:\s*)?note\(/.test(item.source.replace(/^\s*\/\/.*$/gm, '').trim()));
  if (!layer) throw new Error('no pitched layer');
  return layer.name;
}

/** The code with one layer's text changed by hand, as written in the code (indentation and all). */
function editLayer(code: string, name: string, change: (source: string) => string): string {
  const layer = parseScore(code).layers.find(item => item.name === name)!;
  const raw = code.slice(layer.rawStart, layer.rawEnd);
  const body = raw.replace(/[\s,]*$/, '');
  const next = change(body);
  if (next === body) throw new Error(`edit to ${name} changed nothing`);
  return code.slice(0, layer.rawStart) + next + raw.slice(body.length) + code.slice(layer.rawEnd);
}

function layerCode(code: string, name: string): string | undefined {
  return parseScore(code).layers.find(item => item.name === name)?.source;
}

const report: string[] = [];
function record(scenario: string, turns: Turn[], checks: Record<string, boolean>, notes: string[] = []) {
  report.push(`## ${scenario}`, '');
  turns.forEach((item, index) => {
    report.push(`### 第 ${index + 1} 轮：${item.instruction}`, '',
      `- 提交：${item.result.committed ? '是' : '否'}，轮数 ${item.result.iterations}`,
      `- 工具：${item.tools.map(tool => tool.name).join(' → ')}`, '');
    const source = item.userTurn.match(/当前谱子原稿[\s\S]*?(?=\n\n现有音层逐小节|\n\n用户指令|$)/)?.[0];
    if (source) report.push('Session 看到的谱子部分：', '```', source, '```', '');
    for (const tool of item.tools.filter(call => ['writeScore', 'editCode', 'validate', 'commit'].includes(call.name))) {
      report.push(`- **${tool.name}** 参数：`, '```', tool.args.slice(0, 2500), '```', '  结果：', '```', tool.result.slice(0, 2500), '```');
    }
    report.push('', '最终代码：', '```js', item.result.code, '```', '');
  });
  report.push('检查：', ...Object.entries(checks).map(([name, ok]) => `- ${ok ? '✅' : '❌'} ${name}`), ...notes, '');
}

const SONGS = [
  { id: 'jiangnan', title: '江南', bars: 8, url: 'https://jianpu.space/zh-tw/songList/history?rev=1&songID=643b8ac73ac403ab8420f6c8',
    task: '用钢琴弹林俊杰《江南》主歌开头 8 小节的旋律，照谱面的节奏，单旋律，不加伴奏和鼓' },
  { id: 'moon', title: '月亮代表我的心', bars: 9, url: 'https://jianpu.space/zh-tw/songList/history?songID=90&rev=6',
    task: '用钢琴弹《月亮代表我的心》开头两句的旋律（从弱起的“你”到“心”和下一句的“你”），照谱面的节奏，单旋律，不加伴奏和鼓' },
  { id: 'silent-night', title: '平安夜', bars: 8, url: 'https://jianpu.space/zh-tw/songList/history?songID=72&rev=4',
    task: '用钢琴弹《平安夜》前 8 小节的旋律，照谱面的节奏，单旋律，不加伴奏和鼓' },
];

const SCALE = [0, 2, 4, 5, 7, 9, 11];
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** A written pitch (Bb4, F#3) as a MIDI number. */
function midiOf(pitch: string): number | undefined {
  const match = pitch.match(/^([A-G])([#b]*)(-?\d)$/);
  if (!match) return undefined;
  const shift = [...match[2]].reduce((sum, mark) => sum + (mark === '#' ? 1 : -1), 0);
  return LETTERS[match[1]] + shift + (Number(match[3]) + 1) * 12;
}
const step = (from: number | undefined, to: number | undefined) => (from === undefined || to === undefined ? '' : String(to - from));

/** The melody of a song's jianpu page, written by Session from the page and its reading, note by note against the page. */
async function jianpuSong(song: typeof SONGS[number]): Promise<Record<string, boolean>> {
  const notation = fs.readFileSync(path.resolve(`scripts/eval/real/score-sync/${song.id}.txt`), 'utf8');
  const reading = readJianpuText(notation)!;
  const page = { url: song.url, title: `歌曲 ${song.title} - 簡譜空間`, notation, images: [], notationReading: describeJianpuReading(reading, true) };
  const first = await turn(song.task, '', undefined, {
    webResearch: [{ query: `${song.title} 简谱`, answer: `jianpu.space 有《${song.title}》的文字简谱。`, scorePages: [page] }],
  });
  // The page's notes in order: whole lengths (holds over a bar line added to the note they hold) and pitch in semitones from 1.
  const wanted: { beats: number; pitch: number }[] = [];
  for (const bar of reading.lines.flatMap(line => line.bars).slice(0, song.bars)) {
    for (const note of bar.notes) {
      if (note.degree === '-') { if (wanted.length) wanted[wanted.length - 1].beats += note.beats; }
      else if (note.degree !== '0') {
        const accidental = note.accidental === '#' ? 1 : note.accidental === 'b' ? -1 : 0;
        wanted.push({ beats: note.beats, pitch: SCALE[Number(note.degree) - 1] + accidental + note.octave * 12 });
      }
    }
  }
  const source = first.result.scoreSource;
  const abc = source && composeAbc(source);
  const translation = abc ? translateAbc(abc) : undefined;
  const voice = translation?.notes[0]?.voice;
  const beats = translation?.meter.beats ?? reading.beats;
  const written = (translation?.notes ?? []).filter(note => note.voice === voice && note.pitches.length)
    .map(note => ({ beats: Math.round(note.length * beats * 1000) / 1000, pitch: midiOf(note.pitches[0]) }));
  const rows = wanted.map((note, index) => {
    const made = written[index];
    const length = made !== undefined && Math.abs(made.beats - note.beats) < 1e-3;
    const interval = index === 0 || (made !== undefined && step(wanted[index - 1].pitch, note.pitch) === step(written[index - 1]?.pitch, made.pitch));
    return { index, note, made, length, interval };
  });
  const lengths = rows.filter(row => row.length).length;
  const intervals = rows.filter(row => row.interval).length;
  const table = ['| # | 谱面 拍数 / 距前一音 | 写出 拍数 / 距前一音 | |', '|---|---|---|---|', ...rows.map(row => {
    const was = `${formatBeats(row.note.beats)} / ${row.index ? step(wanted[row.index - 1].pitch, row.note.pitch) : '–'}`;
    const made = row.made ? `${formatBeats(row.made.beats)} / ${row.index ? step(written[row.index - 1]?.pitch, row.made.pitch) : '–'}` : '（无）';
    return `| ${row.index + 1} | ${was} | ${made} | ${row.length && row.interval ? '' : '✗'} |`;
  })];
  const checks = {
    'Session 收到了逐小节读法': first.userTurn.includes('程序逐小节读出的简谱') || JSON.stringify(first.userTurn).includes('notationReading'),
    '提交成功': first.result.committed,
    [`拍号与谱面一致（谱面每小节 ${formatBeats(reading.beats)} 拍，写出 ${formatBeats(beats)} 拍）`]: Math.abs(beats - reading.beats) < 1e-6,
    [`前 ${song.bars} 小节音长一致（${lengths}/${wanted.length}）`]: lengths >= wanted.length - 1,
    [`前 ${song.bars} 小节音高走向一致（${intervals}/${wanted.length}）`]: intervals >= wanted.length - 1,
    [`音数一致（谱面 ${wanted.length}，写出 ${Math.min(written.length, wanted.length)}${written.length > wanted.length ? ` 之后还有 ${written.length - wanted.length}` : ''}）`]: written.length >= wanted.length,
  };
  record(`简谱：${song.title}`, [first], checks, ['', '逐音对照（休止不计；“距前一音”是半音数，不受调和八度影响）：', ...table]);
  return checks;
}

const WRITE = '用钢琴写一段 8 小节的安静旋律，只要右手一条旋律线，不要伴奏，不要鼓';

const scenarios: Record<string, () => Promise<Record<string, boolean>>> = {
  async wrapper() {
    const first = await turn(WRITE, '', undefined);
    const name = pitchedLayer(first.result.code);
    const edited = editLayer(first.result.code, name, source => `${source}\n    .late(1/8)`);
    const second = await turn('把第 5 到 8 小节的旋律往高处走一点，更亮一些，前 4 小节不要动', edited, first.result.scoreSource);
    const wrote = second.tools.find(tool => tool.name === 'writeScore' && tool.args.includes(`V:${name}`));
    const checks = {
      '第 1 轮存下了谱子': Boolean(first.result.scoreSource?.voices[name]),
      'Session 被告知外壳 .late(1/8) 归代码': second.userTurn.includes(`${name}: .late(1/8)`),
      'Session 重交了旋律声部': Boolean(wrote),
      '重交后外壳 .late(1/8) 仍在这一层': Boolean(layerCode(second.result.code, name)?.includes('.late(1/8)')),
      '谱子记录跟着重交更新': second.result.scoreSource?.voices[name] !== first.result.scoreSource?.voices[name],
      '标题没有被部分重交改掉': second.result.scoreSource?.header.T === first.result.scoreSource?.header.T,
      '提交成功': second.result.committed,
    };
    record('外壳在重交后接回', [first, second], checks);
    return checks;
  },

  async left() {
    const first = await turn(WRITE, '', undefined);
    const name = pitchedLayer(first.result.code);
    // An alternation the score cannot write: the first note now alternates with the note a tone up.
    const edited = editLayer(first.result.code, name, source => source.replace(/note\(`(\s*)([A-G][#b]?\d)(@\d+)?/, (_, space, pitch, weight = '') => {
      const up = pitch.replace(/\d$/, (octave: string) => String(Number(octave) + 1));
      return `note(\`${space}<${pitch} ${up}>${weight}`;
    }));
    const second = await turn('把旋律最后一个音改高八度，其他都不动', edited, first.result.scoreSource);
    const third = await turn('把旋律整段重写成更活泼、跳跃一点的版本，还是 8 小节', second.result.code, second.result.scoreSource);
    const checks = {
      '同步把这一层交给代码（Session 被告知）': second.userTurn.includes(`${name}：改动谱子写不出`) || second.userTurn.includes(`音层 ${name} 是手写代码`),
      '第 2 轮直接改代码（editCode 或 setCode，没有从代码反推重写谱子）': second.tools.some(tool => tool.name === 'editCode' || tool.name === 'setCode')
        && !second.tools.some(tool => tool.name === 'writeScore' && tool.args.includes(`V:${name}`)),
      '第 2 轮保留了用户的 <a b> 写法': Boolean(layerCode(second.result.code, name)?.includes('<')),
      '第 2 轮提交成功': second.result.committed,
      '第 2 轮谱子记录里没有这一层': !second.result.scoreSource?.voices[name],
      '第 3 轮用同名声部重写，收回谱子': Boolean(third.result.scoreSource?.voices[name]),
      '第 3 轮提交成功': third.result.committed,
    };
    record('写不回的手改归代码，再收回谱子', [first, second, third], checks);
    return checks;
  },

  jianpu: () => jianpuSong(SONGS[0]),
  moon: () => jianpuSong(SONGS[1]),
  'silent-night': () => jianpuSong(SONGS[2]),
};

describe.skipIf(!enabled)('score kept beside the code, end to end', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/sample-annotations/')) {
        return new Response(fs.readFileSync(path.resolve('public', url.slice(1))), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  it('runs every scenario and writes a report', async () => {
    const chosen = Object.entries(scenarios).filter(([name]) => !pick || pick.includes(name));
    const outcomes = await Promise.all(chosen.map(async ([name, run]) => {
      try {
        return [name, await run()] as const;
      } catch (error) {
        report.push(`## ${name}`, '', `运行失败：${String(error)}`, '');
        return [name, { 运行成功: false }] as const;
      }
    }));
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'report.md'), [`# 谱子与代码同步端到端测试（${label}，${MODEL}）`, '', ...report].join('\n'));
    console.log(`Wrote ${out}/report.md`);
    console.log(JSON.stringify(Object.fromEntries(outcomes), null, 2));
    expect(outcomes.length).toBe(chosen.length);
  });
});
