// Tool definitions for the strudel-coding agent.
// Each tool exposes an OpenAI-compatible JSON Schema (for function calling)
// and a handler that operates on a mutable AgentState. The `commit` tool is
// terminal — it throws CommitSignal which the loop catches.

import { FEATURE_OPTIONS } from '../lib/sample-search';
import { matchesCandidateSound, type CandidateSound } from '../lib/conversation-sounds';
import { searchSamples } from './search-samples';
import { DEFAULT_SAMPLE_LIMIT, type SampleBatchQuery, type SampleSearchResult } from '../lib/sample-search-batch';
import type { SessionProgress } from './progress';
import { applyScoreEdits, type ScoreEdits } from './score-edits';
import { describeEditTargets } from './score-layout';
import { codeTopComment, parseScore } from './parser';
import { analyzeScore, trackViewIssues, type TrackViewIssue } from './score-model';
import { validateCodeRuntime, validateCodeTranspiler, normalizeCode, inspectTracks } from '../services/strudel';
import { wrapMiniStrings } from '../lib/mini-string-format';
import { STACCATO_RATIO, articulationRatio, flatSwingWarning, staccatoWarning, swingIsFlat, swingSlices } from './performance-warnings';
import { describeCodeWarning, findCodeWarnings } from './code-warnings';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import { MAX_FUNCTIONS_PER_LOOKUP, MAX_TOPICS_PER_LOOKUP, TOPIC_IDS } from './knowledge/topic-ids';
import { GUIDE_STYLE_CATALOG, GUIDE_STYLE_IDS, MAX_STYLES_PER_LOOKUP, STYLE_IDS } from './styles/catalog';
import { normalizeGmSampleNames } from '../lib/sample-allowlist';
import { AbcError, layerName, scoreHeader, translateAbc, type ScoreHeader, type ScoreTrack } from './abc-score';
import { DrumError, translateDrums, type Meter } from './drum-grid';
import { checkTonality } from './score-tonality';
import { describeIntegrityIssue, integrityIssues, layersByName, sharedCode, normalizeTrack, wrapperOf } from './score-integrity';
import { DEVELOPMENTS, PlanError, checkMelody, checkPlan, compareMotif, describePlanDecisions, parsePlan, type PlanShape, type ScorePlan } from './score-plan';
import { readScore, voiceBars } from './score-readout';
import { pieceIntent, type PieceIntent } from './piece-form';
import { recordScore, type NoteOverride, type ScoreSource } from './score-source';
import { carryOverrides } from './abc-writeback';
import { describePlacement, lowestAtDownbeats, mergeDownbeats, type SoundingLayers } from './groove';
import { describeSoundingChanges } from './sounding-diff';

export interface AgentState {
  selectedSound?: CandidateSound;
  code: string;
  finalCode: string | null;
  /** The last score writeScore accepted with warnings, to catch an unchanged resend. */
  lastScore?: { abc: string; warnings: string[] };
  /** A plan sent with a score that could not be translated; reported once a resend without a plan lands. */
  pendingPlan?: ScorePlan;
  /** The plan of the last score that landed this run; it stands for later resends of single voices. */
  plan?: ScorePlan;
  /** The form, lead and motif of the last plan that landed, stored with the committed version. */
  intent?: PieceIntent;
  /**
   * Tracks translated from a score, normalized, by layer name: written by
   * writeScore this run or found in the run's starting code. Validate refuses
   * code where they were edited by hand.
   */
  scoreTracks?: Record<string, string>;
  /** Every layer of the run's starting code, normalized; layers left unchanged are not checked. */
  baselineLayers?: Record<string, string>;
  /** The run's starting code outside its layers; randomness already there is not checked. */
  baselineShared?: string;
  /** The meter and bar count of the last score written this run, for a drum grid sent on its own. */
  scoreShape?: { meter: Meter; bars: number };
  /**
   * What each score layer plays, bar by bar in the readout's terms, by layer
   * name, as of the last score written: the before and after a progress note
   * describes an edit from. Code written any other way makes it stale, so it
   * is dropped then.
   */
  scoreBars?: Record<string, string[]>;
  /** The meter, unit, tempo and key of the scores written this run: a resent voice that leaves them out is read in them. */
  scoreHeader?: ScoreHeader;
  /** The score the piece's score layers were written from, kept with the committed version. */
  scoreSource?: ScoreSource;
}

export interface ToolContext {
  state: AgentState;
  reportSession?: (entry: SessionProgress) => void;
  isZh?: boolean;
  sampleSearch?: (input: SampleBatchQuery) => Promise<SampleSearchResult[]>;
  /** Queries what each layer of the code plays over [0, cycles); one cycle is one bar. */
  sounding?: (code: string, cycles: number) => Promise<SoundingLayers>;
  /** Transcribes a score image found on the web, through a vision model. */
  readScoreImage?: (input: { url: string; page?: string; focus?: string }) => Promise<string>;
}

/** readScoreImage's arguments as the reader takes them, or nothing when the url is not an http(s) address. */
export function scoreImageInput(args: ToolArgs): { url: string; page?: string; focus?: string } | undefined {
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
  const url = text(args.url);
  return url && /^https?:\/\//i.test(url) ? { url, page: text(args.page), focus: text(args.focus) } : undefined;
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  /** Shown to the model beside a successful result, e.g. that malformed trailing arguments were ignored. */
  notice?: string;
}

export type ToolArgs = Record<string, unknown>;

export type ToolHandler = (
  args: ToolArgs,
  ctx: ToolContext
) => Promise<ToolResult> | ToolResult;

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: ToolHandler;
}

const LAYER_NOTES_ZH =
  '最终代码中每个音层一条，即使本次只改了其中一层：这一层用什么乐器、起什么作用，约 12 字，如 "温暖pad铺出天空和声"。读者是普通听众，乐器写常用名（gm_piano 写成钢琴），作用写听感而不是参数。只印在分享小票上，不进代码。';
const LAYER_NOTES_EN =
  'One entry for every layer in the final code, even when this run changed only one: which instrument does what, about six words, e.g. "warm pad spreads sky harmony". The reader is an ordinary listener, so instruments get plain names (gm_piano is piano) and the role is told by its sound, not its parameters. Printed only on the share card, never in the code.';

const LAYER_NOTE_MAX_CHARS = 40;

const SUGGESTIONS_ZH =
  '接下来最值得做的 2–3 步，最推荐的在前，只在那一条末尾加“（推荐）”。每条是一句用户点一下就能执行的短话：先写动作，再写听感会怎样变，如“开头的鼓再多铺两小节，让独奏先悬一会儿”。不写编号、问题或二选一。用语按用户对作曲编曲的熟悉程度定，从简报转述的用户原话判断：像懂行的人就用专业说法，按感受和画面描述音乐就用日常说法；音高、和弦、乐器名不算术语。分步创作的检查点上它们成为可点选的选项，其余时候显示为输入栏的下一步提示。';
const SUGGESTIONS_EN =
  'The two or three most worthwhile next steps, most recommended first, with " (recommended)" appended to that one only. Each is one short sentence the user can act on with a click: the action, then how it will sound, e.g. "Let the drums play two more bars before the solo comes in". No numbers, questions or either-or choices. Word them for the user\'s familiarity with composition and arrangement, judged from the user\'s words the brief quotes: technical terms for someone who writes like a musician, everyday descriptions of the sound for someone who describes music by feeling or scene; pitch, chord and instrument names are not jargon. At a stepwise checkpoint they become options the user can click; otherwise they show as next-step hints in the input field.';
const DEVIATION_ZH =
  '结果与简报的要求或你开始时的计划不一致时填写：遇到了什么问题，最终怎么做的，与要求相比有什么不同。用户给定的曲子改了音、已知曲子有段落没有谱子确认，都算不一致，写明对应小节。完全按简报完成时省略。Router 据此告诉用户。';
const DEVIATION_EN =
  'Fill in when the result differs from what the brief asked or from your initial plan: the problem that came up, what you did in the end, and how that differs from what was asked. A changed note in a tune the user gave, or a passage of a known tune no score confirmed, is a difference; name its bars. Omit when the brief was carried out as asked. Router tells the user from it.';
const SUGGESTION_MAX = 3;
const SUGGESTION_MAX_CHARS = 80;

/** Normalises commit `suggestions` into up to three one-line strings; malformed input yields none. */
export function parseSuggestions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map(entry => Array.from(entry.replace(/\s+/g, ' ').trim()).slice(0, SUGGESTION_MAX_CHARS).join(''))
    .filter(Boolean)
    .slice(0, SUGGESTION_MAX);
}



/**
 * Normalises commit `layerNotes` into { layerName: note }, keeping only layers that
 * exist in the committed code. A malformed or missing field yields no notes, never a
 * failed commit: notes only decorate the share card.
 */
export function parseLayerNotes(value: unknown, code: string): Record<string, string> {
  if (!Array.isArray(value)) return {};
  const layerNames = new Set(parseScore(code).layers.map(layer => layer.name));
  const notes: Record<string, string> = {};
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const { layer, note } = entry as { layer?: unknown; note?: unknown };
    if (typeof layer !== 'string' || typeof note !== 'string' || !layerNames.has(layer)) continue;
    const text = Array.from(note.replace(/\s+/g, ' ').trim()).slice(0, LAYER_NOTE_MAX_CHARS).join('');
    if (text) notes[layer] = text;
  }
  return notes;
}

export class CommitSignal extends Error {
  code: string;
  constructor(code: string) {
    super('commit');
    this.name = 'CommitSignal';
    this.code = code;
  }
}

// The Proxy dry-run in validateCodeRuntime throws `${name} is not defined` for
// any undefined global. Only attach the TidalCycles-substitute hint when the
// undefined name is actually one of these — otherwise the hint is a red
// herring that misdirects fixes toward unrelated code (e.g. `.late()`, which
// is a real, patternified Strudel API).
const TIDAL_ONLY_API_ERROR = /^by is not defined$/;

// A runtime error message alone doesn't say which track threw it. Re-run the
// dry-run with each track alone — shared `let`/`const` bindings, the tempo and
// any whole-piece chain stay in place, only the other tracks are removed. A
// track only counts as a match if the *exact same* error reproduces in
// isolation; we'd rather report no location than a confidently wrong one.
export function isolateTrack(code: string, layerIndex: number): string | null {
  const score = parseScore(code);
  const layer = score.layers[layerIndex];
  if (!layer) return null;
  if (score.hasStack) return code.slice(0, score.stackArgsStart) + layer.source + code.slice(score.stackArgsEnd);
  if (score.shape !== 'tracks') return null;
  let isolated = '';
  let cursor = 0;
  score.layers.forEach((other, index) => {
    if (index === layerIndex) return;
    isolated += code.slice(cursor, other.rawStart);
    cursor = other.rawEnd;
  });
  return isolated + code.slice(cursor);
}

async function findFailingLayers(code: string, errorMessage: string): Promise<string[]> {
  const score = parseScore(code);
  if (score.layers.length < 2) return [];
  const matches: string[] = [];
  for (const [index, layer] of score.layers.entries()) {
    const isolated = isolateTrack(code, index);
    if (isolated === null) return [];
    const result = await validateCodeRuntime(isolated);
    if (!result.ok && result.kind === 'runtime' && result.error === errorMessage) {
      matches.push(layer.name);
    }
  }
  return matches;
}

function describeTrackViewIssue(issue: TrackViewIssue, zh: boolean): string {
  switch (issue.kind) {
    case 'mixed-forms':
      return zh
        ? '`$:` 轨道和顶层表达式（如 `stack(...)`）不能写在同一份代码里：轨道写法只选一种形式——全部写进一个 `stack(...)`，或者每条轨道一句 `/* @layer NAME */ $: ...`。'
        : '`$:` tracks and a top-level expression (such as `stack(...)`) cannot share one script: pick one track-view form — everything in one `stack(...)`, or one `/* @layer NAME */ $: ...` statement per track.';
    case 'dangling-expressions':
      return zh
        ? `第 ${issue.lines.join('、')} 行各是一个独立的顶层模式，Strudel 只播放最后一个，前面的都不会发声。把所有轨道写进一个 stack(...)（每个参数前写 /* @layer NAME */，参数之间用逗号），或者在每条轨道前加 $:。`
        : `Lines ${issue.lines.join(', ')} are separate top-level patterns; Strudel plays only the last one, so the others are silent. Put every track in one stack(...) (a /* @layer NAME */ before each argument, commas between them), or start each track with $:.`;
    case 'repl-call':
      return issue.name === 'hush'
        ? zh ? `第 ${issue.line} 行的 hush() 会清掉前面注册过的所有 $: 轨道，请删掉；要静音某条轨道，把它的 $: 改成 _$:。` : `hush() on line ${issue.line} clears every $: track registered before it; remove it. To mute a track, change its $: to _$:.`
        : zh ? `第 ${issue.line} 行的 ${issue.name}() 在这里还不可用：要对整首统一处理，改用 stack 形式，把处理接在 stack(...) 后面，如 stack(...).room(.2)。` : `${issue.name}() on line ${issue.line} is not available here yet: to process the whole piece, use the stack form and chain onto it, e.g. stack(...).room(.2).`;
    case 'line-continuation':
      return zh
        ? `第 ${issue.line} 行以 (、[ 或反引号开头，JavaScript 会把它接到上一行的 @layer ${issue.track} 后面，结果会出错且不报错。请把这一行并到上一行，或改写成以 . 开头的方法链。`
        : `Line ${issue.line} starts with (, [ or a backtick, so JavaScript silently joins it onto @layer ${issue.track} above. Join it to the previous line, or rewrite it as a chain starting with a dot.`;
  }
}

async function validateCurrentCode(code: string, zh: boolean): Promise<ToolResult> {
  const runtime = await validateCodeRuntime(code);
  if (!runtime.ok) {
    if (runtime.kind === 'syntax') {
      return { ok: false, error: zh
        ? `语法错误: ${runtime.error}`
        : `Syntax error: ${runtime.error}` };
    }
    const isTidalOnlyApi = TIDAL_ONLY_API_ERROR.test(runtime.error ?? '');
    const hintZh = isTidalOnlyApi ? '（Strudel 没有 TidalCycles 的 by；要每隔几小节变化一次用 .lastOf(N, fast(2))）' : '';
    const hintEn = isTidalOnlyApi ? ' (Strudel has no TidalCycles `by`; to vary every few bars use .lastOf(N, fast(2)) instead)' : '';
    const failingLayers = await findFailingLayers(code, runtime.error ?? '');
    const locationZh = failingLayers.length > 0 ? `（错误位于 @layer ${failingLayers.join(', ')}）` : '';
    const locationEn = failingLayers.length > 0 ? ` (error originates in @layer ${failingLayers.join(', ')})` : '';
    return { ok: false, error: zh
      ? `运行时错误: ${runtime.error}${locationZh}${hintZh}`
      : `Runtime error: ${runtime.error}${locationEn}${hintEn}` };
  }
  const structure = trackViewIssues(code);
  if (structure.length) {
    return { ok: false, error: (zh ? '结构错误: ' : 'Structure error: ') + structure.map(issue => describeTrackViewIssue(issue, zh)).join(' ') };
  }
  const transpilerCheck = validateCodeTranspiler(code);
  return transpilerCheck.ok
    ? { ok: true, data: { valid: true } }
    : { ok: false, error: zh
        ? `Mini-notation 错误: ${transpilerCheck.error}`
        : `Mini-notation error: ${transpilerCheck.error}` };
}

const INSPECT_MAX_CYCLES = 64;

/**
 * What passes validation but probably sounds wrong (plan §4.4): static
 * warnings, plus per-track runtime facts — silence over the whole loop, synth
 * notes with no pitch, NaN gain. With `inspect`, each track's first sounding
 * cycle is previewed too. Never fails validation; engine errors are skipped.
 */
const gcd = (a: number, b: number): number => (b < 1e-9 ? a : gcd(b, a % b));

/**
 * Tracks whose loop lengths do not line up (32 and 24 only meet at 96) make
 * the piece repeat far later than any track does, which stretches the
 * progress bar and exports (plan §3.5 #5).
 */
function periodWarning(code: string, zh: boolean): string | undefined {
  const layers = parseScore(code).layers;
  if (layers.length < 2) return undefined;
  const periods: { name: string; cycles: number }[] = [];
  for (const [index, layer] of layers.entries()) {
    const isolated = isolateTrack(code, index);
    if (isolated === null) return undefined;
    periods.push({ name: layer.name, cycles: getStrudelLoopCycles(isolated) });
  }
  const values = periods.map(period => period.cycles).filter(cycles => Number.isFinite(cycles) && cycles > 0);
  if (values.length !== periods.length || values.some(value => !Number.isInteger(value))) return undefined;
  const lcm = values.reduce((a, b) => (a * b) / gcd(a, b));
  const longest = Math.max(...values);
  if (lcm <= longest) return undefined;
  const list = periods.map(period => `${period.name} ${period.cycles}`).join(', ');
  return zh
    ? `各轨道的循环长度对不上（${list}），整首要到第 ${lcm} 个 cycle 才回到起点。若不是有意为之，让各轨道长度一致，或都能整除全曲长度。`
    : `Track loop lengths do not line up (${list}), so the piece only repeats after ${lcm} cycles. Unless intended, make them equal or divide the piece length.`;
}

async function reviewCode(code: string, zh: boolean, inspect: boolean) {
  const warnings = findCodeWarnings(code).map(warning => describeCodeWarning(warning, zh));
  const period = periodWarning(code, zh);
  if (period) warnings.push(period);
  let previews: Record<string, string> | undefined;
  try {
    const cycles = Math.min(INSPECT_MAX_CYCLES, Math.max(4, getStrudelLoopCycles(code)));
    const tracks = await inspectTracks(code, cycles);
    const score = parseScore(code);
    const cps = score.cps != null && score.cps > 0 ? score.cps : 0.5;
    // Swing written after the top-level stack applies to every track in it.
    const outerChain = score.hasStack ? code.slice(score.stackArgsEnd + 1) : '';
    for (const track of tracks) {
      if (track.events === 0) warnings.push(zh
        ? `@layer ${track.track}: 在 ${cycles} 个 cycle 里一个音都没有发出（检查 mask、gain 或结构）。`
        : `@layer ${track.track}: makes no sound in ${cycles} cycles (check mask, gain or structure).`);
      if (track.pitchless) warnings.push(zh
        ? `@layer ${track.track}: ${track.pitchless} 个音有 n 但没有音高，合成器/GM 音色会都按默认音发声；接上 .scale() 或 .voicing()，或改用 note()。`
        : `@layer ${track.track}: ${track.pitchless} events have n but no pitch, so the synth/GM sound plays its default note; add .scale() or .voicing(), or use note().`);
      if (track.nanGain) warnings.push(zh
        ? `@layer ${track.track}: ${track.nanGain} 个音的 gain 不是数字。`
        : `@layer ${track.track}: ${track.nanGain} events have a gain that is not a number.`);
      const ratio = track.notes ? articulationRatio(track.notes, cps) : undefined;
      if (ratio !== undefined && ratio < STACCATO_RATIO) warnings.push(staccatoWarning(track.track, ratio, zh));
      const source = score.layers.find(layer => layer.name === track.track)?.source ?? '';
      const slices = swingSlices(source) ?? swingSlices(outerChain);
      if (slices && track.onsets && swingIsFlat(track.onsets, slices)) warnings.push(flatSwingWarning(track.track, slices, zh));
    }
    if (inspect) previews = Object.fromEntries(tracks.map(track => [track.track, track.preview || '(silent)']));
  } catch {
    // Inspection is advisory; validation already passed.
  }
  return { ...(warnings.length ? { warnings } : {}), ...(previews ? { inspect: previews } : {}) };
}

async function validateState(state: AgentState, zh: boolean): Promise<ToolResult> {
  const result = await validateCurrentCode(state.code, zh);
  if (!result.ok) return result;
  const issues = integrityIssues(state.code, {
    scoreTracks: state.scoreTracks, baselineLayers: state.baselineLayers, baselineShared: state.baselineShared,
  });
  if (issues.length) {
    return { ok: false, error: (zh ? '代码与谱子不对应: ' : 'Code does not match the score: ')
      + issues.map(issue => describeIntegrityIssue(issue, zh)).join(' ') };
  }
  if (state.selectedSound) {
    const selected = state.selectedSound;
    const layers = layersByName(state.code);
    const sameShared = state.baselineShared === sharedCode(state.code);
    const tracks = await inspectTracks(state.code, Math.max(1, getStrudelLoopCycles(state.code)));
    const applied = tracks.some(track => track.sounds?.some(played => matchesCandidateSound(played, selected))
      && !(sameShared && layers[track.track] !== undefined
        && state.baselineLayers?.[track.track] === layers[track.track]));
    if (!applied) return { ok: false, error: zh
      ? `新建或修改的声部没有演奏所选音色 ${selected.playback}。请修正对应声部的 sound=，保留变体编号，再校验。`
      : `No edited or new part plays the selected sound ${selected.playback}. Correct the voice's sound= including its variant index, then validate again.` };
  }
  return result;
}

/**
 * Validates code the loop finalizes without a commit call. Pass the run's
 * state so the checks know what the run started with; without it, every layer
 * and all shared code is checked.
 */
export async function validateCommittedCode(
  code: string,
  isZh = true,
  baseline: Pick<AgentState, 'selectedSound' | 'scoreTracks' | 'baselineLayers' | 'baselineShared'> = {},
): Promise<ToolResult> {
  return validateState({ code, finalCode: null, ...baseline }, isZh);
}

const pieceSchema = (description: string) => ({
  type: 'array', minItems: 1, description,
  items: {
    type: 'object', additionalProperties: false, required: ['id', 'code'],
    properties: { id: { type: 'string' }, code: { type: 'string' } },
  },
});

function editCodeParameters(isZh: boolean) {
  return {
    type: 'object', additionalProperties: false, required: ['explanation'],
    properties: {
      layers: pieceSchema(isZh
        ? '要改写的音层：每项给出音层 ID（如 layer-2）和这一层的完整新代码：/* @layer NAME */ 标记、说明注释，然后是 pattern。只写这一层，不写其他音层、分隔逗号或 stack(...)。注释所描述的音乐变了时一并改注释。'
        : "Layers to rewrite: each item gives a layer ID (such as layer-2) and that layer's complete new code: its /* @layer NAME */ marker, its comment, then its pattern. Write only that layer, with no other layers, separating commas or stack(...). Update the comment when the music it describes changes."),
      sections: pieceSchema(isZh
        ? '要改写的 arrange 段落：每项给出段落 ID 和该段 [时长, pattern] 中 pattern 的新代码，时长保持不变。'
        : 'Arrange sections to rewrite: each item gives a section ID and new code for the pattern in its [duration, pattern] slot; the duration stays.'),
      addLayers: {
        type: 'array', minItems: 1, items: { type: 'string' },
        description: isZh
          ? '按顺序追加到最后一层之后的新音层，每项一层：/* @layer NAME */ 标记、说明注释，然后是 pattern。沿用当前代码的写法：stack(...) 形式只写 pattern 表达式，不写逗号；$: 形式写一条 `$: pattern` 语句。'
          : "New layers appended after the last one, one per item: a /* @layer NAME */ marker, a comment, then the pattern. Follow the score's form: in stack(...) form write the pattern expression without a comma; in $: form write one `$: pattern` statement.",
      },
      removeLayers: {
        type: 'array', minItems: 1, items: { type: 'string' },
        description: isZh ? '要删除的音层 ID。' : 'Layer IDs to delete.',
      },
      definitions: {
        type: 'string',
        description: isZh
          ? '新的共享 let/const 声明，放在音层之前，用于几层共用的素材（如和弦进行），这样素材只写一次。只能新增，名字不能与已有声明重复。'
          : 'New shared let/const declarations, placed before the layers, for material several layers share (such as a chord progression) so it is written once. New names only.',
      },
      tempo: {
        type: 'string',
        description: isZh ? '新的速度参数，数字或数字算式，例如 90/240。' : 'New tempo argument: a number or arithmetic on numbers, such as 90/240.',
      },
      explanation: {
        type: 'string',
        description: isZh ? STEP_NOTE_ZH : STEP_NOTE_EN,
      },
    },
  };
}

const EDIT_CODE_DESCRIPTION_ZH = '就地修改当前草稿：只发送改动的部分（改写某几层或段落、追加或删除音层、新增共享声明、改速度，可在一次调用里组合），程序把它拼进草稿，没有点名的音层逐字保留。音层和段落按当前草稿的 ID 指定，每次调用返回更新后的 ID。草稿已经播放过时，结果带 changes：与改动前相比听起来不同的小节，只是挪了位置的小节与原位置对齐比较；简报没有要求改动却出现在 changes 中的小节，是这次编辑的副作用。改的是谱子翻译出的音层的音符时，重交 writeScore 的声部，而不是在这里改。';
const EDIT_CODE_DESCRIPTION_EN = 'Edit the current draft in place: send only the parts that change (rewrite some layers or sections, append or delete layers, add shared definitions, change the tempo; combine them in one call) and the runtime splices them in, keeping every layer you do not name byte for byte. Address layers and sections by their IDs in the current draft; each call returns the updated IDs. When the draft has already played, the result carries changes: the bars that now sound different from before, with bars that only moved lined up against where they were; a bar listed there that the brief did not ask to change is a side effect of the edit. The notes of a layer translated from the score change by resending its writeScore voice, not here.';

const STEP_NOTE_ZH = '一句话写明这一步写了什么（哪个声部、音色或结构），留在本次运行的记录里供 Router 核对。';
const STEP_NOTE_EN = 'One sentence on what this step writes (which part, sound or structure), kept in the run\'s record for Router to check.';

/** Reads editCode arguments, or returns a message saying which field is malformed. */
function parseScoreEdits(args: ToolArgs): ScoreEdits | string {
  const edits: ScoreEdits = {};
  const pieces = (field: 'layers' | 'sections') => {
    const value = args[field];
    if (value === undefined) return;
    if (!Array.isArray(value) || value.some(item => !item || typeof item !== 'object'
      || typeof item.id !== 'string' || typeof item.code !== 'string')) return `${field} must be a list of { id, code }.`;
    edits[field] = value.map(item => ({ id: item.id, code: normalizeGmSampleNames(item.code) }));
  };
  const error = pieces('layers') ?? pieces('sections');
  if (error) return error;
  for (const field of ['addLayers', 'removeLayers'] as const) {
    const value = args[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) return `${field} must be a list of strings.`;
    edits[field] = field === 'addLayers' ? value.map(normalizeGmSampleNames) : value;
  }
  for (const field of ['definitions', 'tempo'] as const) {
    const value = args[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') return `${field} must be a string.`;
    edits[field] = field === 'definitions' ? normalizeGmSampleNames(value) : value;
  }
  return edits;
}

/**
 * Translates a score — the ABC voices and/or the drum grid — and writes its
 * tracks into the draft: an empty draft becomes the score's piece; otherwise
 * each track replaces the layer of the same name or is appended. The ABC
 * score's tempo (or the grid's Q: on an empty draft) becomes the piece's tempo.
 */
function meterParts(meter: string | undefined): { beats: number; unit: number } {
  const written = meter?.match(/^\s*(\d+)\s*\/\s*(\d+)/);
  if (written) return { beats: Number(written[1]), unit: Number(written[2]) };
  return /^\s*C\|/.test(meter ?? '') ? { beats: 2, unit: 2 } : { beats: 4, unit: 4 };
}

/**
 * The header fields a score leaves out, as the piece already has them. Sending
 * one voice again is how a voice is revised, and it should not reset the
 * piece's meter, key or tempo to the defaults: they come from the last score
 * written this run, and the tempo, failing that, from the draft itself, whose
 * bars then keep their length.
 */
function standingHeader(own: ScoreHeader, state: AgentState): ScoreHeader {
  const given: ScoreHeader = {};
  for (const field of ['M', 'L', 'Q', 'K'] as const) {
    if (own[field] === undefined && state.scoreHeader?.[field] !== undefined) given[field] = state.scoreHeader[field];
  }
  if (own.Q === undefined && given.Q === undefined && state.code.trim()) {
    const cps = parseScore(state.code).cps;
    if (cps) {
      const { beats, unit } = meterParts(own.M ?? given.M);
      given.Q = `1/${unit}=${Math.round(cps * 60 * beats * 100) / 100}`;
    }
  }
  return given;
}

/** Says which header fields a score was read in without writing them, so the composer knows what it was read as. */
function describeHeader(own: ScoreHeader, given: ScoreHeader, editing: boolean, zh: boolean): string | undefined {
  const taken = Object.entries(given).map(([field, value]) => `${field}:${value}`);
  // With a draft already there, a meter or key left out and not known is read in the default, which may not be the piece's.
  const assumed = editing
    ? (['M', 'K'] as const).filter(field => own[field] === undefined && given[field] === undefined)
    : [];
  if (!taken.length && !assumed.length) return undefined;
  const defaults = { M: '4/4', K: zh ? 'C 大调（无升降号）' : 'C major (no sharps or flats)' };
  return zh
    ? [taken.length && `未写的 ${taken.join('、')} 沿用本曲当前值。`,
      assumed.length && `未写的 ${assumed.map(field => `${field}:`).join('、')} 取默认值 ${assumed.map(field => defaults[field]).join('、')}；与本曲不符时写明。`]
      .filter(Boolean).join('')
    : [taken.length && `Unwritten headers use the piece's current values: ${taken.join(', ')}.`,
      assumed.length && `${assumed.map(field => `${field}:`).join(' and ')} not written, read as the default ${assumed.map(field => defaults[field]).join(' and ')}; write it if the piece differs.`]
      .filter(Boolean).join(' ');
}

async function writeScore(
  input: { abc?: string; drums?: string },
  state: AgentState,
  zh: boolean,
  plan?: ScorePlan,
  sounding?: ToolContext['sounding'],
): Promise<ToolResult> {
  let translation: ReturnType<typeof translateAbc> | undefined;
  let drums: ReturnType<typeof translateDrums> | undefined;
  const ownHeader = input.abc ? scoreHeader(input.abc) : {};
  const givenHeader = input.abc ? standingHeader(ownHeader, state) : {};
  const headerNote = input.abc ? describeHeader(ownHeader, givenHeader, Boolean(state.code.trim()), zh) : undefined;
  try {
    if (input.abc) translation = translateAbc(input.abc, givenHeader);
  } catch (error) {
    const message = error instanceof AbcError ? error.message : String(error);
    return { ok: false, error: zh ? `谱子无法翻译：${message}` : `The score cannot be translated: ${message}` };
  }
  const known = translation ? { meter: translation.meter, bars: translation.bars } : state.scoreShape;
  try {
    if (input.drums) drums = translateDrums(input.drums, known?.meter);
  } catch (error) {
    const message = error instanceof DrumError ? error.message : String(error);
    return { ok: false, error: zh ? `鼓谱无法翻译：${message}` : `The drum grid cannot be translated: ${message}` };
  }
  const written: ScoreTrack[] = [...(translation?.tracks ?? []), ...(drums?.tracks ?? [])];
  const seen = new Set<string>();
  for (const track of written) {
    if (seen.has(track.name)) {
      return { ok: false, error: zh
        ? `谱子和鼓谱里有两个声部都叫 ${track.name}：给它们起不同的名字。`
        : `Two voices of the score and drum grid are both named ${track.name}; give them different names.` };
    }
    seen.add(track.name);
  }
  const tempo = translation ? { bpm: translation.bpm, cpm: translation.cpm } : drums?.tempo;
  if (!state.code.trim() && !tempo) {
    return { ok: false, error: zh
      ? '草稿还是空的：鼓谱单独交时要写 Q: 速度（如 Q:1/4=96），或者和 abc 谱子一起交。'
      : 'The draft is empty: a drum grid sent on its own needs a Q: tempo (e.g. Q:1/4=96), or send it together with the abc score.' };
  }

  // A resent voice keeps the per-note values set on it in bars it leaves as they were.
  const kept: Record<string, NoteOverride[]> = {};
  let dropped = 0;
  const tracks = written.map(track => {
    const code = normalizeGmSampleNames(track.code);
    const previous = state.scoreSource?.generated[track.name];
    if (!previous) return { ...track, code };
    const carried = carryOverrides(previous, code, state.scoreSource?.overrides?.[track.name]);
    if (carried.kept.length) kept[track.name] = carried.kept;
    dropped += carried.dropped;
    return { ...track, code: carried.code };
  });
  // Calls chained on after a resent voice's old code go back on after the new one.
  const current = new Map(parseScore(state.code).layers.map(layer => [layer.name, normalizeTrack(layer.source)]));
  const wrappers: Record<string, string> = {};
  for (const track of tracks) {
    const was = state.scoreTracks?.[track.name];
    const wrapper = was !== undefined ? wrapperOf(was, current.get(track.name) ?? '') : undefined;
    if (wrapper) wrappers[track.name] = wrapper;
  }
  const placed = (track: ScoreTrack) => (wrappers[track.name] ? `${track.code}\n  ${wrappers[track.name]}` : track.code);
  let code: string;
  if (!state.code.trim()) {
    const indent = (text: string) => text.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
    code = [
      codeTopComment(translation?.title, tempo!.cpm, (translation ?? drums)!.meter),
      `setcpm(${tempo!.cpm})`,
      '',
      'stack(',
      tracks.map(track => indent(track.code)).join(',\n\n'),
      ')',
    ].join('\n');
  } else {
    const dollar = analyzeScore(state.code).trackForm === 'dollar';
    const inForm = (track: string) => {
      if (!dollar) return track;
      const lines = track.split('\n');
      return [...lines.slice(0, 2), `$: ${lines[2]}`, ...lines.slice(3)].join('\n');
    };
    const existing = describeEditTargets(state.code, 0).layers;
    const edits: ScoreEdits = {};
    for (const track of tracks) {
      const match = existing.find(layer => layer.label?.toUpperCase() === track.name);
      if (match) (edits.layers ??= []).push({ id: match.id, code: inForm(placed(track)) });
      else (edits.addLayers ??= []).push(inForm(track.code));
    }
    if (translation) {
      const perMinute = /\bsetcpm\s*\(/.test(state.code);
      edits.tempo = perMinute ? String(translation.cpm) : String(Math.round((translation.cpm / 60) * 100000) / 100000);
    }
    const result = applyScoreEdits(state.code, edits);
    if (!result.ok) return { ok: false, error: result.error };
    code = result.code;
  }
  // Kept beside the code, so later turns can say where its sections are.
  if (plan) state.intent = pieceIntent(plan);
  state.code = code;
  state.scoreTracks ??= {};
  for (const track of tracks) state.scoreTracks[track.name] = normalizeTrack(track.code);
  // The score as written, so a later turn edits its text instead of reading it back out of the code.
  state.scoreSource = recordScore(state.scoreSource, input, tracks, kept);
  if (translation) {
    state.scoreShape = { meter: translation.meter, bars: translation.bars };
    state.scoreBars = { ...state.scoreBars, ...voiceBars(translation, layerName) };
    state.scoreHeader = { ...state.scoreHeader, ...givenHeader, ...ownHeader };
  } else if (drums && !state.scoreShape) state.scoreShape = { meter: drums.meter, bars: drums.bars };

  const targets = describeEditTargets(code, 0);
  // What every layer of the new code plays: a voice resent alone is checked
  // against the layers it sounds with, not as if it were the whole piece.
  const heardBars = translation?.bars ?? state.scoreShape?.bars;
  const heard = sounding && heardBars ? await sounding(code, heardBars).catch(() => undefined) : undefined;
  const checked = translation && heard
    ? { ...translation, bassAtDownbeats: mergeDownbeats(translation.bassAtDownbeats, lowestAtDownbeats(heard, translation.bars)) }
    : translation;
  // The plan stands until a new one replaces it: a resent voice is still read against it.
  const standing = plan ?? state.plan;
  const melodyResent = !plan && standing?.melody && translation?.notes.some(note => layerName(note.voice) === layerName(standing.melody!.voice));
  // The motif is read whenever its voice is (re)written, against the plan that stands.
  const placement = standing?.motifPlacement;
  const motif = translation && placement && (plan || translation.notes.some(note => layerName(note.voice) === layerName(placement.voice)))
    ? compareMotif(placement, translation, zh) : undefined;
  const warnings = [
    ...(motif?.warnings ?? []),
    ...(translation?.warnings ?? []),
    ...(checked && plan ? checkPlan(plan, checked, zh) : []),
    ...(translation && melodyResent ? checkMelody(standing!.melody!, translation, zh) : []),
    ...(translation ? checkTonality(translation, standing, zh) : []),
  ];
  // Where the lead's onsets fall against the other layers, when it sounds with any.
  const leadVoice = standing?.melody?.voice ?? placement?.voice;
  const leadOnsets = leadVoice && translation
    ? translation.notes.filter(note => layerName(note.voice) === layerName(leadVoice)).map(note => note.at)
    : [];
  const others = heard && leadVoice
    ? Object.fromEntries(Object.entries(heard).filter(([name, events]) => name.toUpperCase() !== layerName(leadVoice).toUpperCase() && events.length))
    : undefined;
  const groove = others && Object.keys(others).length
    ? describePlacement(layerName(leadVoice!), leadOnsets, others, translation!.meter.beats, zh)
    : undefined;
  const scoreBarCount = translation?.bars ?? state.scoreShape?.bars;
  if (drums && scoreBarCount !== undefined && drums.bars !== scoreBarCount) {
    warnings.push(zh
      ? `鼓谱有 ${drums.bars} 小节，谱子有 ${scoreBarCount} 小节：鼓谱逐小节对齐谱子（弱起小节也算一小节），不响的小节写 Z。`
      : `The drum grid has ${drums.bars} bars but the score has ${scoreBarCount}: align the grid bar for bar with the score (a pickup counts as a bar), writing Z for bars without drums.`);
  }
  return {
    ok: true,
    data: {
      bars: translation?.bars ?? drums!.bars,
      ...(tempo && { bpm: tempo.bpm }),
      // How long the written score plays, so a requested duration is checked here, not worked out in advance.
      ...(translation && { seconds: translation.seconds, secondsPerBar: Math.round((60 / translation.cpm) * 100) / 100 }),
      voices: tracks.map(track => track.name),
      layers: targets.layers.map(({ id, label }) => ({ id, label })),
      ...(warnings.length && { warnings }),
      // The notes as they will sound, so the composer hears back what was written, not what was meant.
      ...(translation && { readout: readScore(translation, zh, standing?.melody?.voice) }),
      ...(motif?.report && { motif: motif.report }),
      ...(groove && { groove }),
      ...(headerNote && { header: headerNote }),
      ...(Object.keys(wrappers).length && { reattached: zh
        ? `这些声部原来接在谱子代码之后的方法链已原样接回：${Object.entries(wrappers).map(([name, wrapper]) => `${name} ${wrapper}`).join('；')}`
        : `The calls chained on after these voices were put back on as they were: ${Object.entries(wrappers).map(([name, wrapper]) => `${name} ${wrapper}`).join('; ')}` }),
      ...((Object.keys(kept).length || dropped) && { perNoteValues: zh
        ? `单独设定的力度或余音：没改的小节保留 ${Object.values(kept).reduce((sum, list) => sum + list.length, 0)} 处${dropped ? `，改写的小节里 ${dropped} 处随之去掉` : ''}。`
        : `Per-note velocity or envelope values: ${Object.values(kept).reduce((sum, list) => sum + list.length, 0)} kept in unchanged bars${dropped ? `, ${dropped} dropped with the bars rewritten` : ''}.` }),
      // Unambiguous slips already translated as meant; reported so they stop recurring, not to be fixed.
      ...(translation?.corrections.length && { corrected: zh
        ? `已按本意翻译这些记号：升降号写在音名前面（${translation.corrections.join('；')}），无需重交。`
        : `Translated these as meant: an accidental goes before its note (${translation.corrections.join('; ')}); no resend needed.` }),
    },
  };
}

function sampleSearchParameters(isZh: boolean) {
  return {
    type: 'object', additionalProperties: false, required: ['queries'],
    properties: {
      queries: {
        type: 'array', minItems: 1,
        description: isZh
          ? '本次要检索的声部需求，每项一组。已经确定的需求放进同一次调用；依赖前次结果的需求可以之后单独再查。'
          : 'The role requirements to search, one group per item. Requirements already settled go in one call; one that depends on earlier results can be searched on its own later.',
        items: {
          type: 'object', additionalProperties: false, required: ['id', 'query'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 100, description: isZh ? '这组需求在本次调用中唯一的标识，返回的候选按它分组。' : 'This group\'s id, unique within the call; the candidates come back grouped by it.' },
            query: { type: 'string', minLength: 1, maxLength: 500, description: isZh ? '这个声部要怎样的声音，只写真正相关的听感，例如短尾干声军鼓。' : 'What this role should sound like, only the qualities that matter, e.g. a dry snare with a short tail.' },
            category: { type: 'string', maxLength: 100, description: isZh ? '乐器类别，例如 snare、piano；需求不限定类别时省略。' : 'Instrument category, e.g. snare or piano; leave out when the role does not fix one.' },
            styles: {
              type: 'array', items: { type: 'string', enum: STYLE_IDS },
              description: isZh
                ? '这个声部所属曲风的 ID，例如 city-pop 的贝斯；目录按曲风推荐音色。未收录的曲风写进 query。'
                : 'IDs of the styles this part belongs to, such as city-pop for its bass line; the catalog recommends sounds by style. Describe an unlisted style in query.',
            },
            features: {
              type: 'object', additionalProperties: false,
              description: isZh ? '结构化的听感偏好，只填与这个声部相关的维度。' : 'Structured listening preferences; fill only the dimensions that matter for this role.',
              properties: Object.fromEntries(Object.entries(FEATURE_OPTIONS).map(([key, values]) => [
                key, key === 'texture_tags' ? { type: 'array', items: { type: 'string', enum: values } } : { type: 'string', enum: values },
              ])),
            },
            limit: { type: 'integer', minimum: 1, description: isZh ? `期望的候选数量，默认 ${DEFAULT_SAMPLE_LIMIT}；实际数量按相关性决定。` : `Desired number of candidates, default ${DEFAULT_SAMPLE_LIMIT}; the actual number follows relevance.` },
          },
        },
      },
    },
  };
}

// ----- tool definitions ------------------------------------------------------

/** The longest stretch compared bar by bar after an edit. */
const CHANGE_BARS = 64;

/**
 * What an edit changed in what is heard, bar by bar, with moved bars lined up
 * against where they were. Nothing when there was no earlier draft, the code
 * did not change, or the query fails: the edit itself already landed.
 */
async function soundingChanges(before: string, after: string, ctx: ToolContext): Promise<string | undefined> {
  if (!ctx.sounding || !before.trim() || before === after) return undefined;
  try {
    const barsOf = (code: string) => Math.min(CHANGE_BARS, Math.max(1, Math.ceil(getStrudelLoopCycles(code))));
    const barsBefore = barsOf(before);
    const barsAfter = barsOf(after);
    const span = Math.max(barsBefore, barsAfter);
    const [old, now] = await Promise.all([ctx.sounding(before, span), ctx.sounding(after, span)]);
    return describeSoundingChanges(old, now, barsBefore, barsAfter, ctx.state.scoreShape?.meter.beats ?? 4, ctx.isZh ?? true);
  } catch {
    return undefined;
  }
}

export const TOOLS: ToolDef[] = [
  {
    name: 'reportArrangement',
    description: 'Report the next step or a musical decision to Router.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        plan: { type: 'string', description: 'The next step.' },
        strategy: { type: 'string', description: 'A musical decision and its reason.' },
      },
    },
    handler: (args, ctx) => {
      if (!ctx.reportSession) return { ok: false, error: 'Progress reporting is unavailable.' };
      const plan = typeof args.plan === 'string' ? args.plan.trim().slice(0, 900) : '';
      const strategy = typeof args.strategy === 'string' ? args.strategy.trim().slice(0, 1800) : '';
      if (!plan && !strategy) return { ok: false, error: 'Provide a plan or musical decision summary.' };
      if (plan) ctx.reportSession({ kind: 'plan', facts: { nextStep: plan } });
      if (strategy) ctx.reportSession({ kind: 'strategy', facts: { musicalDecisions: strategy } });
      return { ok: true };
    },
  },
  {
    name: 'searchSamples',
    description: '按声部类别和听感批量查找内置采样，一次检索多组已确定需求，结果按 id 分组。新增或替换已标注库音色前使用；同需求结果可复用，需后续判断的需求可补查。目录类别优先；听感是软参考。',
    parameters: sampleSearchParameters(true),
    handler: searchSamples,
  },

  {
    name: 'strudelDocs',
    description: 'Look up the Strudel reference: functions by name (signature, meaning, verified examples, pitfalls) and topic chapters.',
    parameters: {
      type: 'object',
      properties: {
        functions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Function names to look up, e.g. ["arrange", "duckorbit", "voicing"]',
        },
        topics: {
          type: 'array',
          items: { type: 'string', enum: TOPIC_IDS },
          description: 'Topic chapters to read',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const zh = ctx.isZh ?? true;
      const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : [];
      const functions = strings(args.functions);
      const topics = strings(args.topics);
      if (!functions.length && !topics.length) {
        return { ok: false, error: zh ? '请至少给出 functions 或 topics 之一。' : 'Give at least one of functions or topics.' };
      }
      const { lookupKnowledge } = await import('./knowledge');
      const result = await lookupKnowledge({ functions, topics });
      return {
        ok: true,
        data: {
          ...result,
          ...(result.truncated ? { notice: zh
            ? `每次最多查 ${MAX_FUNCTIONS_PER_LOOKUP} 个函数、${MAX_TOPICS_PER_LOOKUP} 个主题，其余请再查一次。`
            : `At most ${MAX_FUNCTIONS_PER_LOOKUP} functions and ${MAX_TOPICS_PER_LOOKUP} topics per call; look up the rest separately.` } : {}),
          ...(result.functions?.some(entry => entry.status !== 'ok') ? { notice2: zh
            ? 'status 为 absent / unknown 的名字在本运行时不存在，不要使用；可参考 suggestions 里的真实函数。'
            : 'Names with status absent/unknown do not exist in this runtime; do not use them. See suggestions for real functions.' } : {}),
        },
      };
    },
  },

  {
    name: 'styleGuide',
    description: 'Read style cards: what a practitioner of each style knows (groove, harmony, melody, bass and accompaniment, drums, instrumentation, form, signature devices, anti-patterns), with exemplar scores when the style has them.',
    parameters: {
      type: 'object',
      properties: {
        styles: {
          type: 'array',
          items: { type: 'string', enum: [...GUIDE_STYLE_IDS] },
          description: 'Style ids, one to three',
        },
      },
      required: ['styles'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const zh = ctx.isZh ?? true;
      const ids = Array.isArray(args.styles) ? args.styles.filter((item): item is string => typeof item === 'string') : [];
      if (!ids.length) {
        return { ok: false, error: zh ? '请给出至少一个风格 id。' : 'Give at least one style id.' };
      }
      const { lookupStyles } = await import('./styles');
      const result = lookupStyles(ids);
      if (!result.ok) {
        const known = GUIDE_STYLE_IDS.join(', ');
        return { ok: false, error: zh
          ? `没有这些风格：${result.unknown.join(', ')}。可用的风格 id：${known}。`
          : `Unknown styles: ${result.unknown.join(', ')}. Available style ids: ${known}.` };
      }
      return {
        ok: true,
        data: {
          styles: result.styles,
          ...(result.truncated ? { notice: zh
            ? `每次最多读 ${MAX_STYLES_PER_LOOKUP} 个风格，其余请再查一次。`
            : `At most ${MAX_STYLES_PER_LOOKUP} styles per call; read the rest separately.` } : {}),
        },
      };
    },
  },

  {
    name: 'validate',
    description:
      '对一段 strudel 代码做校验（不会播放）：先做 JS 语法检查，再在沙箱里 dry-run 一次以捕捉未定义函数（如 by 等幻觉 API）和类型错误。在 commit 前应该至少 validate 一次最终代码；若失败请按错误信息修代码后再 validate 一次。',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: '要校验的 strudel 代码；不传则校验当前编辑中的代码',
        },
        inspect: {
          type: 'boolean',
          description: '为 true 时额外返回每条轨道第一个发声 cycle 的事件预览',
        },
      },
      required: [],
    },
    handler: async (args, ctx) => {
      const zh = ctx.isZh ?? true;
      // Compare after the same normalization setCode applies, otherwise code
      // containing GM alias names (rewritten on store) would never match and
      // the model would loop on setCode → validate forever.
      if (
        typeof args.code === 'string' &&
        args.code.trim() &&
        normalizeGmSampleNames(args.code.trim()) !== ctx.state.code
      ) {
        return { ok: false, error: zh
          ? 'validate 只能校验当前草稿；请先用 setCode 或 editCode 写入修正后的代码，再调用 validate（不传 code）。'
          : 'validate can only check the current draft; write the corrected code with setCode or editCode, then call validate without code.' };
      }
      const result = await validateState(ctx.state, zh);
      if (!result.ok) return result;
      return { ok: true, data: { valid: true, ...(await reviewCode(ctx.state.code, zh, args.inspect === true)) } };
    },
  },

  {
    name: 'setCode',
    description:
      '设置完整的 Strudel 代码，适用于从头创作，或需要重新组织整首的修改（如改曲式、改时长、整体换风格）。只改其中几层、加减音层或改速度时，用 editCode 只提交改动的部分。若已有现存代码，代码已通过系统消息传入（含 BPM 和音层摘要），直接心算读取即可。设置后请用 validate 校验，通过后再 commit。',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description:
            '完整的 Strudel 代码（轨道写法）：第一行写顶部注释 `// STYLE | BPM: N`，接着写速度（setcpm(BPM/4) 或 setcps(N)）和需要共享的 let/const，然后是全部轨道——默认一个 stack(...)、每个参数一条轨道；很简单的曲子也可以每条轨道一句 `$: ...`。每条轨道前写 `/* @layer NAME */`，后另起一行写 `// 简短中文说明`',
        },
        explanation: {
          type: 'string',
          description:
            'One sentence on what this step writes.',
        },
      },
      required: ['code', 'explanation'],
    },
    handler: (args, ctx) => {
      if (typeof args.code !== 'string' || !args.code.trim()) {
        return { ok: false, error: (ctx.isZh ?? true) ? 'code 不能为空' : 'code must not be empty' };
      }
      // Rewrite MIDI-standard GM names (e.g. gm_acoustic_grand_piano) to strudel's
      // canonical names (gm_piano) so the stored/validated/committed code stays
      // portable to vanilla strudel — oddeNova's runtime aliases are only a fallback.
      const code = normalizeGmSampleNames(args.code.trim());
      const score = parseScore(code);
      ctx.state.code = code;
      return {
        ok: true,
        data: {
          layers: score.layers.length,
          bpm: score.bpm,
        },
      };
    },
  },

  {
    name: 'editCode',
    description: 'Apply targeted edits to the current score.',
    parameters: { type: 'object', properties: {} },
    handler: async (args, ctx) => {
      if (!ctx.state.code.trim()) return { ok: false, error: 'There is no score to edit yet; write it with writeScore or setCode.' };
      const edits = parseScoreEdits(args);
      if (typeof edits === 'string') return { ok: false, error: edits };
      const before = ctx.state.code;
      const result = applyScoreEdits(before, edits);
      if (!result.ok) return { ok: false, error: result.error };
      ctx.state.code = result.code;
      const targets = describeEditTargets(result.code, 0);
      const changes = await soundingChanges(before, result.code, ctx);
      return { ok: true, data: {
        changed: result.changed,
        ...(changes && { changes }),
        layers: targets.layers.map(({ id, label }) => ({ id, label })),
        ...(targets.sections.length && { sections: targets.sections.map(({ id, label }) => ({ id, label })) }),
      } };
    },
  },

  {
    name: 'writeScore',
    description: 'Write the pitched parts as an ABC score; the runtime translates it note for note into Strudel tracks.',
    parameters: {
      type: 'object',
      properties: {
        plan: {
          type: 'object',
          description: 'The composition plan, written before the notes.',
          properties: {
            motif: {
              type: 'object',
              properties: {
                contour: { type: 'string' },
                rhythm: { type: 'string' },
                character: { type: 'string' },
              },
              required: ['contour', 'rhythm'],
            },
            sections: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  bars: { type: 'integer', minimum: 1 },
                  energy: { type: 'number', minimum: 0, maximum: 10 },
                  development: { type: 'string', enum: [...DEVELOPMENTS] },
                  note: { type: 'string' },
                },
                required: ['name', 'bars', 'energy', 'development'],
              },
            },
            harmony: { type: 'string' },
            melody: {
              type: 'object',
              properties: {
                voice: { type: 'string' },
                outline: { type: 'string' },
              },
              required: ['voice', 'outline'],
            },
          },
          required: ['motif', 'sections', 'harmony'],
        },
        abc: { type: 'string', description: 'The ABC score.' },
        drums: { type: 'string', description: 'The drum grid.' },
        explanation: { type: 'string', description: 'One sentence on what this step writes.' },
      },
      required: ['explanation'],
    },
    handler: async (args, ctx) => {
      const zh = ctx.isZh ?? true;
      const abc = typeof args.abc === 'string' && args.abc.trim() ? args.abc : undefined;
      const drums = typeof args.drums === 'string' && args.drums.trim() ? args.drums : undefined;
      if (!abc && !drums) {
        const received = Object.keys(args).join(', ') || (zh ? '无' : 'none');
        return {
          ok: false,
          error: zh ? `这次调用收到的字段：${received}。abc 和 drums 至少交一个，写在这次调用的参数里。`
            : `This call carried: ${received}. Send abc, drums or both as arguments of the call.`,
        };
      }
      let plan: ScorePlan | undefined;
      if (args.plan !== undefined && args.plan !== null) {
        try {
          plan = parsePlan(args.plan);
        } catch (error) {
          const message = error instanceof PlanError ? error.message : String(error);
          return { ok: false, error: zh ? `plan 不完整：${message}` : `The plan is incomplete: ${message}` };
        }
      }
      const normalized = `${abc ?? ''}\n%drums\n${drums ?? ''}\n%plan\n${plan ? JSON.stringify(plan) : ''}`.replace(/\s+/g, ' ').trim();
      const last = ctx.state.lastScore;
      if (last && last.abc === normalized) {
        return { ok: false, error: zh
          ? `这份谱子和上一次交的完全相同，上次的警告仍然存在：${last.warnings.join('；')}。请改动警告指出的小节后再交。`
          : `This score is identical to the one you sent last time, so its warnings still stand: ${last.warnings.join('; ')}. Change the bars they name before sending it again.` };
      }
      // A plan whose score was rejected is checked when its resend without a plan lands.
      const before = ctx.state.code;
      const result = await writeScore({ abc, drums }, ctx.state, zh, plan ?? (abc ? ctx.state.pendingPlan : undefined), ctx.sounding);
      const warnings = result.ok ? (result.data as { warnings?: string[] }).warnings : undefined;
      ctx.state.lastScore = warnings?.length ? { abc: normalized, warnings } : undefined;
      // The plan is the piece's musical decisions; Router reports them without a reasoning trace.
      // A rejected score keeps its plan, since the fix is resent without one.
      if (!result.ok) {
        if (plan) ctx.state.pendingPlan = plan;
        return result;
      }
      const decided = abc ? plan ?? ctx.state.pendingPlan : undefined;
      if (abc) ctx.state.pendingPlan = undefined;
      if (decided) ctx.state.plan = decided;
      if (decided && abc) ctx.reportSession?.({ kind: 'strategy', facts: { musicalDecisions: describePlanDecisions(decided, abc) } });
      const changes = await soundingChanges(before, ctx.state.code, ctx);
      return changes ? { ...result, data: { ...(result.data as object), changes } } : result;
    },
  },

  {
    name: 'readScoreImage',
    description: 'Transcribe a score image from the brief\'s web research bar by bar.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string' },
        page: { type: 'string' },
        focus: { type: 'string' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const zh = ctx.isZh ?? true;
      if (!ctx.readScoreImage) return { ok: false, error: zh ? '本轮无法读取谱子图片' : 'Score images cannot be read this turn' };
      const input = scoreImageInput(args);
      if (!input) return { ok: false, error: zh ? 'url 必须是图片的 http(s) 地址' : 'url must be the image\'s http(s) address' };
      const { url } = input;
      try {
        const transcription = await ctx.readScoreImage(input);
        return { ok: true, data: { url, transcription } };
      } catch (error) {
        return { ok: false, error: zh
          ? `读谱失败：${error instanceof Error ? error.message : String(error)}`
          : `Could not read the score: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  },

  {
    name: 'commit',
    description:
      '终止本次 agent 循环，把最终代码交给播放器 hot-reload 播放。必须在所有编辑完成且 validate 通过后调用。一次会话内只能调用一次。',
    parameters: {
      type: 'object',
      properties: {
        explanation: {
          type: 'string',
          description:
            '【必填】一句话中文向用户解释这次改动，会作为聊天回复展示。如 "加了一层 lo-fi 鼓点" / "把 pad 调小声" / "切到 house 风格 128 BPM"。',
        },
        layerNotes: {
          type: 'array',
          description: LAYER_NOTES_ZH,
          items: {
            type: 'object',
            properties: {
              layer: { type: 'string', description: '音层名，与代码中 /* @layer NAME */ 的 NAME 一致' },
              note: { type: 'string', description: '该音层的简短说明' },
            },
            required: ['layer', 'note'],
          },
        },
        suggestions: {
          type: 'array',
          description: SUGGESTIONS_ZH,
          items: { type: 'string' },
        },
        deviation: { type: 'string', description: DEVIATION_ZH },
      },
      required: ['explanation'],
    },
    handler: async (_args, ctx) => {
      const validation = await validateState(ctx.state, ctx.isZh ?? true);
      if (!validation.ok) return validation;
      // Always use the tool-managed state.code — never let the LLM pass its own
      // code blob, which would bypass setcps and other accumulated edits.
      // Lay out long or multi-line mini-notation as aligned backtick strings,
      // then collapse what remains multi-line so Strudel's evaluator doesn't choke.
      const normalized = normalizeCode(wrapMiniStrings(ctx.state.code));
      throw new CommitSignal(normalized);
    },
  },
];

// Bilingual schema descriptions — kept separate from handler logic so the
// schema sent to the LLM is always in the user's language.
const STYLE_INDEX = GUIDE_STYLE_CATALOG.map(style => `${style.id}（${style.name}；${style.aliases.join('、')}）`).join('；');
const STYLE_INDEX_EN = GUIDE_STYLE_CATALOG.map(style => `${style.id} (${style.name}; ${style.aliases.join(', ')})`).join('; ');

const TOOL_SCHEMAS_ZH = {
  reportArrangement: {
    description: '向 Router 报告接下来具体的一步，或 plan 中没有的音乐决定；Router 据此给用户写进度。每个音层的编辑由运行时另行报告。',
    params: {
      plan: '接下来要做的具体一步。查资料时写在查什么；准备检索音色时写需要哪个声部或织体、它要贡献什么；规划曲式时写要塑造作品的哪一部分、它怎样发展。',
      strategy: 'plan 中没有的决定及理由：意图、记忆点、为何选这个音色，配器、调性或曲式上的取舍。写决定，不写推敲过程；计划有实质变化时再报。',
    },
  },
  styleGuide: {
    description: `读取风格卡：这个风格的从业者知道的东西——律动、和声、旋律、低音与伴奏、鼓、配器、曲式、标志手法和反模式；风格有范例谱子时一并返回。卡片记录常规做法，是参照而不是模板。简报点名了风格，或描述明显指向某个风格，且该风格在下列目录中时读卡；画面、情绪或场景式的请求本身不是风格需求。可用风格：${STYLE_INDEX}。`,
    params: {
      styles: `要读的风格 id，1–${MAX_STYLES_PER_LOOKUP} 个；融合风格一次读齐`,
    },
  },
  strudelDocs: {
    description: `查阅 Strudel 参考：按函数名返回签名、含义、经过验证的示例和陷阱，按主题返回章节。一次调用可查多个函数和主题（最多 ${MAX_FUNCTIONS_PER_LOOKUP} 个函数、${MAX_TOPICS_PER_LOOKUP} 个主题），要查的一次列全。不存在的名字标为 absent 或 unknown，并给出相近的真实函数。`,
    params: {
      functions: '要查的函数名，如 ["arrange", "duckorbit", "voicing"]',
      topics: '要读的主题章节',
    },
  },
  searchSamples: {
    description: '按声部需求检索内置音色目录（采样文件、GM 预设、内置合成器与噪声、示例曲目采样），按 id 分组返回候选、合法的 playback 写法和标注。目录类别说明声源；听感标注来自对单个音区和设置的试听，未知字段表示没有依据。某组没有匹配或检索失败时，其他组的结果仍然有效。新音色的名称和调用方式以 playback 为准，其中区分数组变体与音高映射。相同需求已有结果时直接复用。',
    params: {},
  },
  validate: {
    description:
      '校验当前草稿，不播放：语法检查后在沙箱里试运行，捕捉不存在的函数（如 by 这类臆造的 API）、类型错误、随机手段、被手改的谱子轨道和直接手写的鼓。失败时返回错误信息；通过时返回 valid，可能附带 warnings：不报错但听感多半不对的写法，如音阶名中的空格、没有音高的音、同一 orbit 上冲突的混响设置、始终不发声的轨道。',
    params: {
      code: '省略时校验当前草稿。只接受与当前草稿相同的代码；修正后的代码先用 setCode 或 editCode 写入。',
      inspect: '为 true 时附带每条轨道第一个发声 cycle 的事件（如 lead: c4 e4 g4），用于确认某个函数实际发出了什么',
    },
  },
  setCode: {
    description:
      '用一份完整脚本替换当前草稿。适合不经谱子写成的新作品，或重新组织整首（曲式、长度、整体风格）的改动；只动局部时用 editCode。返回音层数和 BPM。',
    params: {
      code: '完整的 Strudel 代码（轨道写法）：第一行顶部注释 `// STYLE | BPM: N`，接着写速度（setcpm(BPM/4) 或 setcps(N)）和共享的 let/const，然后是全部轨道——默认一个 stack(...)、每个参数一条轨道；很简单的曲子也可以每条轨道一句 `$: ...`。每条轨道前写 `/* @layer NAME */`，下一行写 `// 简短中文说明`',
      explanation: STEP_NOTE_ZH,
    },
  },
  writeScore: {
    description:
      '用 ABC 记谱法交出有音高的声部（旋律、和声、低音、对位等）的谱子，并把鼓组和打击乐写成鼓谱（drums），程序把它们逐音、逐格翻译成 Strudel 轨道：每个 V: 声部一条，按音层名替换同名音层或追加新音层，谱子写出的速度即整首的速度；重交时未写的 M:、L:、Q:、K: 沿用本曲当前值。草稿为空时它直接写成整首。翻译是确定的，谱上的音高、时值、休止、力度和鼓谱的每一格就是播放出来的声音；翻译出的轨道不手改，要改就只重交要改的声部。从零创作或整首重写时同时交 plan（动机、段落表、逐小节和声、旋律骨干音），程序会核对谱子与它是否一致；之后只重交个别声部时，仍按这份 plan 核对。返回各声部的音层、小节数、实际秒数和每小节秒数；readout 回读每个声部实际发出的音（带八度的音名、以拍计的时值、音域、结束音；plan.melody 所指声部另报最高音所在小节与出现次数，以及大跳），用于核对写下的音是否符合意图；以及小节长度对不上、谱子与 plan 不一致、旋律没经过骨干音、调外音、强拍上前后无级进的非和弦长音、鼓谱与谱子小节数不同之类的 warnings。之后 validate，通过后 commit。',
    params: {
      plan: '动笔前的构思，自上而下写：motif（contour 音程轮廓、rhythm 节奏型、character 性格）；sections 段落表（每段 name、bars 小节数、energy 能量 0–10、development 这段拿动机做什么：repeat 原样重复、sequence 模进、extend 扩充、contract 减缩、fragment 裁截、vary 变奏、augment 宽放或紧收、counterpoint 对位模仿、new 新材料、recap 再现；可加 note）；harmony 逐小节和弦，每小节一格，如 "| Am | F | C G | E7 |"；melody 有主导旋律时写：voice 承担旋律的 V: 声部，outline 旋律的骨干音，每小节一格、带八度，如 "| E5 | D5 C5 | B4 | C5 |"，没有骨干音的小节写 "-"。从零创作或整首重写时必填；只改个别声部时可省略。翻译后会核对段落总小节数、和声格数、每小节强拍最低音是否属于计划和弦、旋律是否经过骨干音',
      abc: 'ABC 谱子：头部 T/M/L/Q/K，然后每个声部一行 `V:音层名 sound=音色 gain=0到1 name="中文说明"`（可加 room=0.3 这类数值效果），接着是这个声部从头到尾的音符。记谱写法见《作曲与编曲》。只改鼓时省略',
      drums: '鼓谱：第一行 `M:` 拍号（与 abc 相同），每件鼓一行 `V:音层名 sound=采样名`（可加 bank=、gain=、name=、nudge= 和数值效果），接着是它从头到尾的小节：每小节按拍分组、组间空格隔开，格子平分这一拍，X 重音、x 普通、g 鬼音、. 不响，% 重复上一小节，Z 整小节不响。与 abc 逐小节对齐。写法见《作曲与编曲》中的鼓谱。只改有音高的声部时省略',
      explanation: STEP_NOTE_ZH,
    },
  },
  readScoreImage: {
    description: '用视觉模型把简报 webResearch.scorePages 中的一张谱图逐小节转写成文字：调（简谱的 1= ）、拍号、速度，每小节每个音写成 音高:拍数（简谱高八度点写 \'、低八度点写 ,），读不清的音标 ?。转写可能有错：同一小节两次读取一致、各小节拍数符合拍号，说明读对了；与页面上以文字写出的谱不一致时，以文字谱为准。多页谱子逐页读，按页序拼接。',
    params: {
      url: '谱图地址，照抄 scorePages 中 images 的 url',
      page: '谱图所在网页的地址（scorePages 的 url），用于取图',
      focus: '要重点读的部分，如“只读主旋律”“第 9–24 小节”；整页都要时省略',
    },
  },
  commit: {
    description:
      '结束本次运行：把当前草稿作为最终代码交给播放器，并把 explanation、layerNotes、suggestions 和 deviation 交给 Router。草稿要先通过 validate。每次运行只调用一次，之后不再有任何调用或文字。',
    params: {
      explanation:
        '一句话说明这次结果在听感上带来的变化，如“鼓组换成了刷子，整段松弛下来”，不列建议。描述最终代码实际做到的音乐和实际用到的声音；谈低频和音色时讲它们在编曲中的听感和作用。',
      layerNotes: LAYER_NOTES_ZH,
      suggestions: SUGGESTIONS_ZH,
      deviation: DEVIATION_ZH,
    },
  },
};

const TOOL_SCHEMAS_EN = {
  reportArrangement: {
    description: 'Report to Router the concrete next step, or a musical decision the plan does not hold; Router writes the user\'s progress from it. Each layer edit is reported separately by the runtime.',
    params: {
      plan: 'The concrete next step. In a lookup, what you are looking up; before a sound search, which part or texture you need and what it should contribute; when planning form, which part of the piece you will shape and how it develops.',
      strategy: 'Decisions the plan does not hold, with their reasons: the intent, the memorable element, why a sound was chosen, trade-offs of instrumentation, key or form. State decisions, not deliberation; report again when the plan changes in substance.',
    },
  },
  styleGuide: {
    description: `Read style cards: what a practitioner of each style knows — groove, harmony, melody, bass and accompaniment, drums, instrumentation, form, signature devices and anti-patterns — with exemplar scores when the style has them. A card records common practice; it is a reference, not a template, and cards are written in Chinese. Read one when the brief names a style, or its description plainly points to one, and that style is listed below; a request built on an image, mood or scene is not by itself a style requirement. Available styles: ${STYLE_INDEX_EN}.`,
    params: {
      styles: `Style ids to read, 1–${MAX_STYLES_PER_LOOKUP}; read a fusion's styles together`,
    },
  },
  strudelDocs: {
    description: `Look up the Strudel reference: functions by name (signature, meaning, verified examples, pitfalls) and topic chapters. One call takes several functions and topics (at most ${MAX_FUNCTIONS_PER_LOOKUP} functions and ${MAX_TOPICS_PER_LOOKUP} topics), so list everything you need at once. Names that do not exist come back as absent or unknown, with the nearest real functions.`,
    params: {
      functions: 'Function names to look up, e.g. ["arrange", "duckorbit", "voicing"]',
      topics: 'Topic chapters to read',
    },
  },
  searchSamples: {
    description: 'Search the built-in sound catalog (sample files, GM presets, built-in synths and noise, featured-track samples) by role requirement; returns candidates, their legal playback and their annotations, grouped by id. The catalog category establishes the source; listening annotations come from auditioning one register and setting, and an unknown field means no evidence. A group with no match or a failed search leaves the other groups\' results valid. A new sound\'s name and how it is played come from its playback, which distinguishes indexed variants from pitch maps. Reuse results when a requirement is unchanged.',
    params: {},
  },
  validate: {
    description:
      'Check the current draft without playing it: a syntax check, then a sandbox dry run that catches functions that do not exist (invented APIs such as by), type errors, randomness, hand-edited score tracks and drums written directly. A failure returns the error; a pass returns valid and may carry warnings: writings that do not error but likely sound wrong, such as a space in a scale name, notes without pitch, conflicting reverb settings on one orbit, or a track that never sounds.',
    params: {
      code: 'Leave out to check the current draft. Only code identical to the current draft is accepted; write corrected code with setCode or editCode first.',
      inspect: 'When true, also return each track\'s first sounding cycle (e.g. lead: c4 e4 g4), to see what a function actually produced',
    },
  },
  setCode: {
    description:
      'Replace the current draft with a complete script. Suits a new piece written without a score, or a change that reorganizes the whole piece (form, length, overall style); use editCode for local changes. Returns the layer count and BPM.',
    params: {
      code: 'Full Strudel code (track view): a top comment `// STYLE | BPM: N`, then the tempo (setcpm(BPM/4) or setcps(N)) and any shared let/const, then every track — by default one stack(...) with a track per argument; a very simple piece may instead write each track as `$: ...`. Put `/* @layer NAME */` before each track and a short English comment on the next line',
      explanation: STEP_NOTE_EN,
    },
  },
  writeScore: {
    description:
      'Hand in the pitched parts (melody, harmony, bass, counter-lines) as an ABC score and the drums and percussion as a drum grid (drums); the runtime translates them note for note and cell for cell into Strudel tracks: one per V: voice, replacing the layer with the same name or appending a new one, and a tempo written in the score becomes the piece\'s tempo; M:, L:, Q: or K: left out of a resend keep the piece\'s current values. On an empty draft it writes the whole piece. The translation is exact: the pitches, lengths, rests and dynamics on the score and every cell of the drum grid are what plays; never hand-edit the translated tracks, resend just the voices that change. When composing from scratch or rewriting the whole piece, hand in the plan too (motif, section table, harmony bar by bar, the melody outline); the runtime checks the score against it, and keeps checking later resends of single voices against it. Returns each voice\'s layer, the bar count, the actual seconds and seconds per bar; a readout of what each voice actually plays (pitch names with octave, lengths in beats, range, last note; for the plan.melody voice also the bars and number of times its highest note occurs, and its wide leaps) to check the written notes against the intent; and warnings such as bars whose length does not match the meter, a score that disagrees with its plan, a melody that misses its outline, notes outside the key, long strong-beat notes outside the planned chord with no step to the notes around them, or a drum grid whose bar count differs from the score. Then validate, and commit once it passes.',
    params: {
      plan: 'The composition plan, written top down before the notes: motif (contour, rhythm, character); sections (each with name, bars, energy 0–10 and development — what the section does with the motif: repeat, sequence, extend, contract, fragment, vary, augment (augmentation or diminution), counterpoint (imitation), new, recap — plus an optional note); harmony, the chords bar by bar, one cell per bar, e.g. "| Am | F | C G | E7 |"; melody, when there is a leading line: voice, the V: voice that carries it, and outline, its structural notes one cell per bar with octave, e.g. "| E5 | D5 C5 | B4 | C5 |", "-" for a bar without one. Required when composing from scratch or rewriting the whole piece; may be left out when changing a single voice. After translation the runtime checks the section total, the harmony cell count, whether each downbeat\'s lowest note belongs to the planned chord, and whether the melody passes through its outline',
      abc: 'The ABC score: headers T/M/L/Q/K, then for each voice a line `V:ID sound=SOUND gain=0-1 name="short description"` (numeric effects such as room=0.3 may follow), then that voice\'s notes from start to end. Notation as in Composition and arrangement. Leave out when only the drums change',
      drums: 'The drum grid: an `M:` line (the abc score\'s meter), then for each drum a line `V:ID sound=SAMPLE` (bank=, gain=, name=, nudge= and numeric effects may follow) and its bars from start to end: one group per beat separated by spaces, the cells dividing the beat evenly, X accent, x hit, g ghost, . silence, % repeats the previous bar, Z rests a whole bar. Lines up bar for bar with the abc score. See the drum grid in Composition and arrangement. Leave out when only pitched parts change',
      explanation: STEP_NOTE_EN,
    },
  },
  readScoreImage: {
    description: 'Transcribe one score image from the brief\'s webResearch.scorePages into text with a vision model: the key (jianpu\'s 1= line), meter and tempo, then every bar with each note as pitch:beats (in jianpu, \' for each dot above, , for each dot below), unreadable notes marked ?. A transcription can be wrong: two readings of a bar that agree, and bars that add up to the meter, mean it is right; where it disagrees with notation written as text on the page, the text wins. Read a multi-page score page by page and join the pages in order.',
    params: {
      url: 'The score image\'s address, copied from an images entry in scorePages',
      page: 'The address of the page the image is on (the scorePages url), used to fetch the image',
      focus: 'The part to read closely, e.g. "the melody only" or "bars 9–24"; leave out to read the whole page',
    },
  },
  commit: {
    description:
      'End the run: hand the current draft to the player as the final code, and explanation, layerNotes, suggestions and deviation to Router. The draft must pass validate first. Call it once per run; nothing follows it.',
    params: {
      explanation:
        'One sentence on what this result changes in the sound, e.g. "Swapped the kit for brushes, and the whole thing loosened up", without suggestions. Describe the music the final code actually makes and the sounds it actually uses; bass and timbre are told by their sound and role in the arrangement.',
      layerNotes: LAYER_NOTES_EN,
      suggestions: SUGGESTIONS_EN,
      deviation: DEVIATION_EN,
    },
  },
};

// ----- writeScore's plan in the form shape -----------------------------------
// A prompt version that teaches the form shape (v35's A/B) is offered only its
// fields, so neither shape's frame leaks into the other arm. parsePlan reads
// either shape whatever the schema showed.

const FORM_PLAN_PARAMETER = {
  type: 'object',
  description: 'The plan of the piece.',
  properties: {
    form: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          bars: { type: 'integer', minimum: 1 },
          about: { type: 'string' },
        },
        required: ['name', 'bars'],
      },
    },
    harmony: { type: 'string' },
    motif: {
      type: 'object',
      properties: {
        voice: { type: 'string' },
        bars: { type: 'array', items: { type: 'integer', minimum: 1 } },
        length: { type: 'integer', minimum: 1 },
        about: { type: 'string' },
      },
      required: ['voice', 'bars'],
    },
    lead: {
      type: 'object',
      properties: {
        voice: { type: 'string' },
        anchors: {
          type: 'array',
          items: {
            type: 'object',
            properties: { bar: { type: 'integer', minimum: 1 }, note: { type: 'string' } },
            required: ['bar', 'note'],
          },
        },
      },
      required: ['voice'],
    },
  },
  required: ['form'],
};

const WRITE_SCORE_FORM_ZH = {
  description:
    '把有音高的声部（旋律、和声、低音、对位）写成 ABC 谱子，把鼓和打击乐写成鼓谱（drums），程序逐音、逐格翻译成 Strudel 轨道。每个 V: 声部成为一条轨道：替换同名音层，或作为新音层追加；谱子里的速度就是整首的速度，重交时省略的 M:、L:、Q:、K: 沿用当前值。草稿为空时它写出整首。翻译是确定的：谱上的音高、时值、休止、力度和鼓谱的每一格就是播放出来的声音，所以这些轨道的音乐只在谱上改——重交要改的声部，其余声部保留；手改翻译出的轨道会让 validate 失败。返回各声部的音层、小节数、实际秒数和每小节秒数；readout：每个声部实际发出的音（带八度的音名、以拍计的时值、音域、结束音；plan.lead 的声部另报最高音所在小节与次数，以及大跳）；写了 plan.motif 时的 motif：动机每次出现与首次相比是原样、移位、只保留节奏还是不同；有其他音层时的 groove：主旋律（plan.lead 的声部，否则动机所在声部）的起音落在拍点、八分反拍还是十六分，以及与各音层同时起音的次数；草稿播放过时的 changes，同 editCode；以及 warnings：小节长度不符拍号、谱子与 plan 不一致、主旋律没有发出 plan.lead 的音、调外音、强拍上前后无级进的非和弦长音、鼓谱与谱子小节数不同。',
  plan: '这首曲子的结构和要程序核对的音。从零创作或整首重写时必填；只重交个别声部（包括修复）时省略，沿用已有的 plan。Router 把它当作你的音乐决定转述给用户。form：段落或乐句，每项 name、bars 小节数，可加 about 用你的话写这段在做什么；各项小节数之和等于谱子。harmony（可选）：逐小节和弦，每小节一格，一小节两个和弦写在同一格，转位写成分数和弦，无和弦写 -，如 "| Am | F | C G | E7/G# |"；写了就核对每小节强拍最低音是否属于该格和弦，并据此区分和弦色彩与调外音。motif（可选）：记忆点所在的 V: 声部 voice、开始出现的小节 bars（第一项是首次出现）、长度 length 小节（默认 1），about 用你的话写它是什么。lead（可选，有要核对的旋律时）：voice 是那个 V: 声部，anchors 是要核对的音，每项 { bar, note }，小节从 1 数（弱起算第 1 小节），音带八度，如 { "bar": 6, "note": "A5" }；程序核对该声部在该小节是否发出这个音。',
};

const WRITE_SCORE_FORM_EN = {
  description:
    'Write the pitched parts (melody, harmony, bass, counter-lines) as an ABC score and the drums and percussion as a drum grid (drums); the runtime translates them note for note and cell for cell into Strudel tracks. Each V: voice becomes a track, replacing the layer of the same name or appended as a new one; a tempo written in the score is the piece\'s tempo, and M:, L:, Q: or K: left out of a resend keep their current values. On an empty draft it writes the whole piece. The translation is exact: the pitches, lengths, rests and dynamics on the score and every cell of the drum grid are what plays, so the music of these tracks changes only on the score — resend the voices that change and the others stay; hand-editing a translated track makes validate fail. Returns each voice\'s layer, the bar count, the actual seconds and seconds per bar; readout: what each voice actually plays (pitch names with octave, lengths in beats, range, last note; for the plan.lead voice also the bars and number of times its highest note occurs, and its wide leaps); with plan.motif, motif: how each appearance compares with the first (the same, moved, the same rhythm only, or different); when other layers sound with it, groove: where the lead\'s onsets fall (on the beat, off-beat eighths, sixteenths) and how many land together with each layer\'s (the plan.lead voice, else the motif\'s voice); when the draft has already played, changes, as in editCode; and warnings: bars that do not fit the meter, a score that disagrees with its plan, a lead voice that misses a note plan.lead names, notes outside the key, long strong-beat notes outside the planned chord with no step to the notes around them, a drum grid whose bar count differs from the score.',
  plan: 'The piece\'s structure and the notes for the runtime to check. Required when composing from scratch or rewriting the whole piece; leave it out when resending single voices (fixes included), and the existing plan stands. Router relays it to the user as your musical decisions. form: the sections or phrases, each with name and bars, plus an optional about saying in your words what it does; their bars add up to the score. harmony (optional): the chords bar by bar, one cell per bar; two chords in a bar share a cell, an inversion is a slash chord, - for none, e.g. "| Am | F | C G | E7/G# |"; when given, each downbeat\'s lowest note is checked against its cell, and the chords tell colour from outside notes. motif (optional): voice, the V: voice of the memorable idea; bars, the bars where it starts, its first statement first; length in bars (default 1); about, what it is in your words. lead (optional, when there is a melody to check): voice, the V: voice, and anchors, the notes to check, each { bar, note } with bars counted from 1 (a pickup is bar 1) and the note with its octave, e.g. { "bar": 6, "note": "A5" }; the runtime checks that the voice sounds that note in that bar.',
};

// OpenAI ChatCompletion `tools` array.
export function getOpenAIToolSchemas(isZh = true, delegatedExecution = false, planShape: PlanShape = 'sections'): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> {
  const schemas = isZh ? TOOL_SCHEMAS_ZH : TOOL_SCHEMAS_EN;
  // editCode is offered even on an empty draft: writeScore can create the
  // draft mid-turn, and drums are then appended with editCode.
  return TOOLS.filter(tool => delegatedExecution || tool.name !== 'reportArrangement').map((t) => {
    if (t.name === 'editCode') return { type: 'function', function: {
      name: t.name, description: isZh ? EDIT_CODE_DESCRIPTION_ZH : EDIT_CODE_DESCRIPTION_EN, parameters: editCodeParameters(isZh),
    } };
    const form = t.name === 'writeScore' && planShape === 'form';
    const listed = schemas[t.name as keyof typeof schemas];
    const formText = isZh ? WRITE_SCORE_FORM_ZH : WRITE_SCORE_FORM_EN;
    const s = form ? { description: formText.description, params: { ...listed.params, plan: formText.plan } } : listed;
    const baseParameters = t.name === 'searchSamples' ? sampleSearchParameters(isZh)
      : form ? { ...t.parameters, properties: { ...(t.parameters as { properties: object }).properties, plan: FORM_PLAN_PARAMETER } }
        : t.parameters;
    // Merge bilingual param descriptions into a copy of the original parameters schema.
    const properties = (baseParameters as { properties: Record<string, { type: string; description?: string }> }).properties;
    const parameters = {
      ...baseParameters,
      properties: Object.fromEntries(Object.entries(properties).map(([key, val]) => {
        const description = s.params[key as keyof typeof s.params] ?? val.description;
        return [key, { ...val, description }];
      })),
    };
    return {
      type: 'function',
      function: { name: t.name, description: s.description, parameters },
    };
  });
}

export function findTool(name: string): ToolDef | undefined {
  return TOOLS.find((t) => t.name === name);
}
