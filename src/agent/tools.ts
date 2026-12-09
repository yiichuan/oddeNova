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
import { buildHummingTurnReport, hasHummingWaveformReport } from '../lib/humming-context';
import type { HummingAttachment } from '../types/humming';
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
  humming?: HummingAttachment;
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
  '为最终代码中的每个音层写一句简短说明（约 12 字以内），讲这一层用什么乐器实现什么功能，乐器写中文常用名而不是照抄音色名（gm_piano → 钢琴），如 "温暖pad铺出天空和声"。只印在分享小票上，不写进代码注释。';
const LAYER_NOTES_EN =
  'One short note (about 6 words) for every layer in the final code: which instrument does what, in plain words rather than the raw sound name (gm_piano → piano), e.g. "warm pad spreads sky harmony". Printed only on the share card, never written into code comments.';

const LAYER_NOTE_MAX_CHARS = 40;

const SUGGESTIONS_ZH =
  '接下来最值得做的 2–3 步（最多 3 条），按推荐程度排列：分步创作的检查点上它们会变成可点选的选项，其余时候显示为输入栏里的下一步提示。每条一句短话、用户点一下就能直接执行：先写动作，再接上听感会变成什么样，如“开头的鼓再多铺两小节，让独奏先悬一会儿”。按用户对作曲编曲的了解程度选择用语（从简报和其中转述的用户原话判断）：用户说话像懂行的人，就用专业说法；用户按感受和画面描述音乐，就用日常说法描述听感。音高、和弦、乐器名这类大众熟知的词不算术语。不写编号、不写成问题。在你最推荐的那一条末尾加上“（推荐）”，只标一条。';
const SUGGESTIONS_EN =
  'The two or three most worthwhile next steps (three at most), most recommended first: at a stepwise checkpoint they become options the user can click, otherwise they are shown as next-step hints in the input field. Each is one short sentence the user can act on with one click: the action, then how it will sound, e.g. "Let the drums play two more bars before the solo comes in". Word them for the user\'s familiarity with composition and arrangement, judged from the brief and the user\'s words it quotes: technical terms for a user who writes like a musician, everyday descriptions of the sound for one who describes music by feeling or scene. Widely known words such as pitch, chord or instrument names are not jargon. No numbers, no questions. Append " (recommended)" to the one you recommend most, and only to that one.';
const DEVIATION_ZH =
  '结果与任务简报的要求或你开始的计划不一致时填写：遇到了什么问题，最终怎么做的，与要求相比有什么不同。完全按简报完成时省略。Router 据此告诉用户。';
const DEVIATION_EN =
  'Fill in when the result differs from what the brief asked or from your initial plan: what problem came up, what you did in the end, and how that differs from what was asked. Omit when the brief was carried out as asked. Router relays it to the user.';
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
        ? '要改写的音层：每项给出音层 ID（如 layer-2）和这一层改写后的完整代码，即 /* @layer NAME */ 标记、说明注释，然后是 pattern。只写这一层，不写其他音层、分隔逗号或 stack(...)。'
        : "Layers to rewrite: each item gives a layer ID (such as layer-2) and that layer's complete new code: its /* @layer NAME */ marker, its comment, then its pattern. Write only that layer: no other layers, separating commas or stack(...)."),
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
          ? '新的共享 let/const 声明（例如几层共用的和弦进行），放在音层之前。只能新增，名字不能和已有声明重复。'
          : 'New shared let/const declarations (such as a chord progression several layers use), placed before the layers. New names only.',
      },
      tempo: {
        type: 'string',
        description: isZh ? '新的速度参数，数字或数字算式，例如 90/240。' : 'New tempo argument: a number or arithmetic on numbers, such as 90/240.',
      },
      explanation: {
        type: 'string',
        description: isZh ? '一句话说明这一步改了什么。' : 'One sentence on what this step changes.',
      },
    },
  };
}

const EDIT_CODE_DESCRIPTION_ZH = '定向修改当前代码：只提交要改的部分（改写某几层或段落、追加或删除音层、新增共享声明、改速度，可在一次调用里组合），程序把它拼进当前草稿，没提到的音层逐字保留。音层和段落按当前草稿的 ID 指定；每次调用后会返回最新的 ID。适合只动局部的修改；要重新组织整首时用 setCode。之后用 validate 校验，通过后 commit。';
const EDIT_CODE_DESCRIPTION_EN = 'Edit the current draft in place: send only the parts you change (rewrite some layers or sections, append or delete layers, add shared definitions, change the tempo; combine them in one call) and the runtime splices them in, keeping every layer you do not name byte-for-byte. Address layers and sections by their IDs in the current draft; each call returns the updated IDs. Use it when most of the score stays; use setCode to reorganize the whole piece. Then validate, and commit once it passes.';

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
          ? `已确定的声部需求可合并搜索；每组默认期望${DEFAULT_SAMPLE_LIMIT}个候选，不设组数、候选数或整批预算的硬上限。支持单组及后续补查。`
          : `Batch known role requirements, targeting ${DEFAULT_SAMPLE_LIMIT} candidates per query by default. No hard caps on queries, candidates or total budget. A single query and follow-up searches are supported.`,
        items: {
          type: 'object', additionalProperties: false, required: ['id', 'query'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 100, description: isZh ? '本批唯一的需求标识，结果按此 id 分组。' : 'Unique query id within this batch; results use this id.' },
            query: { type: 'string', minLength: 1, maxLength: 500, description: isZh ? '该声部的听感需求，例如短尾干声军鼓。' : 'Audible needs for this role, e.g. a dry snare with a short tail.' },
            category: { type: 'string', maxLength: 100, description: isZh ? '可选乐器类别，例如军鼓 snare、钢琴 piano。' : 'Optional instrument category, e.g. snare or piano.' },
            styles: {
              type: 'array', items: { type: 'string', enum: STYLE_IDS },
              description: isZh
                ? '填写适用于这个声部的曲风 ID，例如指弹低音的 city-pop。未收录的曲风写进 query。曲风推荐辅助选择。'
                : 'Include the known style IDs relevant to this voice, such as city-pop for a bass line. Describe unlisted styles in query. Style recommendations inform selection.',
            },
            features: {
              type: 'object', additionalProperties: false,
              description: isZh ? '该需求的可选结构化听感条件。' : 'Optional structured listening preferences for this query.',
              properties: Object.fromEntries(Object.entries(FEATURE_OPTIONS).map(([key, values]) => [
                key, key === 'texture_tags' ? { type: 'array', items: { type: 'string', enum: values } } : { type: 'string', enum: values },
              ])),
            },
            limit: { type: 'integer', minimum: 1, description: isZh ? '期望候选数量，默认3；实际按相关性返回，不设硬上限。' : 'Target candidate count, default 3; actual count follows relevance without a hard cap.' },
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
    description: 'Report an actual next step or a concise summary of musical decisions to Router.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        plan: { type: 'string', description: 'What you are about to do.' },
        strategy: { type: 'string', description: 'Chosen instrumentation, tonality, form or structural trade-offs. Summarize decisions and reasons.' },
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
            '【必填】用你的人格口吻、一句话现在进行时说明这一步 setCode 在做什么，会作为进度消息展示给用户。如 "加上完整 mask 编排，intro→drop 结构" / "给 bass 加一层低通滤波"。',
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
    name: 'analyzeHummingWaveform',
    description: 'Read the waveform analysis and available style reference for each humming take attached to the current turn.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    handler: (_args, ctx) => {
      if (!hasHummingWaveformReport(ctx.humming)) {
        return { ok: false, error: ctx.isZh ? '当前消息没有可分析的哼唱录音' : 'This turn has no analyzed humming recording' };
      }
      return { ok: true, data: buildHummingTurnReport(ctx.humming) };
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
  styleGuide: {
    description: `读取风格卡：这个风格的从业者知道的东西——律动、和声、旋律、低音与伴奏、鼓、配器、曲式、标志手法和反模式；风格有范例谱子时一并返回。卡片是起点，不是模板。只在简报有明确的风格需求、且该风格在下列可用风格中时使用；画面、情绪或场景式的请求不要为了凑风格而读卡。可用风格：${STYLE_INDEX}。`,
    params: {
      styles: `要读的风格 id，1–${MAX_STYLES_PER_LOOKUP} 个；融合风格一次读齐`,
    },
  },
  strudelDocs: {
    description: '查阅 Strudel 参考：按函数名查签名、含义、经过验证的示例和陷阱，或读取主题章节。不确定参数含义、或要用本轮还没用过的函数时先查再写；把要查的一次列全。不存在的名字会标为 absent/unknown 并给出相近的真实函数。',
    params: {
      functions: '要查的函数名，如 ["arrange", "duckorbit", "voicing"]',
      topics: '要读的主题章节',
    },
  },
  searchSamples: { description: "新增或替换已标注库音色前，批量检索已确定的声部和听感需求，按 id 返回每组候选、合法播放方式及标注。目录类别优先，模型初标是软参考。同需求结果可复用，支持单组与补查。", params: {} },
  validate: {
    description:
      '对一段 strudel 代码做校验（不会播放）：先做 JS 语法检查，再在沙箱里 dry-run 一次以捕捉未定义函数（如 by 等幻觉 API）和类型错误。在 commit 前应该至少 validate 一次最终代码；若失败请按错误信息修代码后再 validate 一次。',
    params: {
      code: '要校验的 strudel 代码；不传则校验当前编辑中的代码',
      inspect: '为 true 时额外返回每条轨道第一个发声 cycle 的事件预览（如 lead: c4 e4 g4），对某个函数的效果没把握时用来看实际结果',
    },
  },
  setCode: {
    description:
      '设置完整的 Strudel 代码，适用于从头创作，或需要重新组织整首的修改（如改曲式、改时长、整体换风格）。只改其中几层、加减音层或改速度时，用 editCode 只提交改动的部分。若已有现存代码，代码已通过系统消息传入（含 BPM 和音层摘要），直接心算读取即可。设置后请用 validate 校验，通过后再 commit。',
    params: {
      code: '完整的 Strudel 代码（轨道写法）：第一行写顶部注释 `// STYLE | BPM: N`，接着写速度（setcpm(BPM/4) 或 setcps(N)）和需要共享的 let/const，然后是全部轨道——默认一个 stack(...)、每个参数一条轨道；很简单的曲子也可以每条轨道一句 `$: ...`。每条轨道前写 `/* @layer NAME */`，后另起一行写 `// 简短中文说明`',
      explanation: '【必填】用你的人格口吻、一句话现在进行时说明这一步 setCode 在做什么，会作为进度消息展示给用户。如 "加上完整 mask 编排，intro→drop 结构" / "给 bass 加一层低通滤波"。',
    },
  },
  writeScore: {
    description:
      '用 ABC 记谱法交出有音高的声部（旋律、和声、低音、对位等）的谱子，并把鼓组和打击乐写成鼓谱（drums），程序把它们逐音、逐格翻译成 Strudel 轨道：每个 V: 声部一条，按音层名替换同名音层或追加新音层，谱子写出的速度即整首的速度；重交时未写的 M:、L:、Q:、K: 沿用本曲当前值。草稿为空时它直接写成整首。翻译是确定的，谱上的音高、时值、休止、力度和鼓谱的每一格就是播放出来的声音；翻译出的轨道不手改，要改就只重交要改的声部。从零创作或整首重写时同时交 plan（动机、段落表、逐小节和声、旋律骨干音），程序会核对谱子与它是否一致；之后只重交个别声部时，仍按这份 plan 核对。返回各声部的音层、小节数、实际秒数和每小节秒数；readout 回读每个声部实际发出的音（带八度的音名、以拍计的时值、音域、结束音；plan.melody 所指声部另报最高音所在小节与出现次数，以及大跳），用于核对写下的音是否符合意图；以及小节长度对不上、谱子与 plan 不一致、旋律没经过骨干音、调外音、强拍上前后无级进的非和弦长音、鼓谱与谱子小节数不同之类的 warnings。之后 validate，通过后 commit。',
    params: {
      plan: '动笔前的构思，自上而下写：motif（contour 音程轮廓、rhythm 节奏型、character 性格）；sections 段落表（每段 name、bars 小节数、energy 能量 0–10、development 这段拿动机做什么：repeat 原样重复、sequence 模进、extend 扩充、contract 减缩、fragment 裁截、vary 变奏、augment 宽放或紧收、counterpoint 对位模仿、new 新材料、recap 再现；可加 note）；harmony 逐小节和弦，每小节一格，如 "| Am | F | C G | E7 |"；melody 有主导旋律时写：voice 承担旋律的 V: 声部，outline 旋律的骨干音，每小节一格、带八度，如 "| E5 | D5 C5 | B4 | C5 |"，没有骨干音的小节写 "-"。从零创作或整首重写时必填；只改个别声部时可省略。翻译后会核对段落总小节数、和声格数、每小节强拍最低音是否属于计划和弦、旋律是否经过骨干音',
      abc: 'ABC 谱子：头部 T/M/L/Q/K，然后每个声部一行 `V:音层名 sound=音色 gain=0到1 name="中文说明"`（可加 room=0.3 这类数值效果），接着写这个声部从头到尾的音符。写法见《作曲与编曲》中的记谱格式。只改鼓时可省略',
      drums: '鼓谱：第一行 `M:` 拍号（与 abc 相同），每件鼓一行 `V:音层名 sound=采样名`（可加 bank=、gain=、name=、nudge= 和数值效果），接着写它从头到尾的小节：每小节按拍分组、组间空格隔开，格子平分这一拍，X 重音、x 普通、g 鬼音、. 不响，% 重复上一小节，Z 整小节不响。与 abc 逐小节对齐。写法见《作曲与编曲》中的鼓谱',
      explanation: '【必填】用你的人格口吻、一句话现在进行时说明这一步在写什么，会作为进度消息展示给用户。如 "写下钢琴的主题和左手伴奏"。',
    },
  },
  analyzeHummingWaveform: {
    description: '按录制顺序读取当前消息每段哼唱的时间轴、音高、时长、休止、音量、音高轮廓与可用的风格参考。速度与拍号仅在线索充足时提供估计。',
    params: {},
  },
  readScoreImage: {
    description: '用视觉模型把一张谱子图片逐小节转写成文字：调（简谱的 1= ）、拍号、速度，每小节每个音写成 音高:拍数（简谱高八度点写 \'、低八度点写 ,），读不清的音标 ?。图片来自简报 webResearch.scorePages 的 images。多页谱子逐页读，按页序拼接；只需要某段时用 focus 说明。转写是视觉模型读出来的，可能有错：与页面上的文字谱或你确知的旋律对不上时，以可核实的为准。',
    params: {
      url: '谱子图片地址，照抄 scorePages 中 images 的 url',
      page: '图片所在网页的地址（scorePages 的 url），用于取图',
      focus: '可选：要重点读的部分，如“只读主旋律”“第 9–24 小节”',
    },
  },
  commit: {
    description:
      '终止本次 agent 循环，把最终代码交给播放器 hot-reload 播放。必须在所有编辑完成且 validate 通过后调用。一次会话内只能调用一次。',
    params: {
      explanation:
        '【必填】一句话中文向用户解释这次改动，会作为聊天回复展示。如 "加了一层 lo-fi 鼓点" / "把 pad 调小声" / "切到 house 风格 128 BPM"。',
      layerNotes: LAYER_NOTES_ZH,
      suggestions: SUGGESTIONS_ZH,
      deviation: DEVIATION_ZH,
    },
  },
};

const TOOL_SCHEMAS_EN = {
  styleGuide: {
    description: `Read style cards: what a practitioner of each style knows — groove, harmony, melody, bass and accompaniment, drums, instrumentation, form, signature devices and anti-patterns — with exemplar scores when the style has them. A card is a starting point, not a template; cards are written in Chinese. Use it only when the brief carries a clear style requirement for one of the styles below; do not read a card to fit an image, mood or scene request to the nearest style. Available styles: ${STYLE_INDEX_EN}.`,
    params: {
      styles: `Style ids to read, 1–${MAX_STYLES_PER_LOOKUP}; read a fusion's styles together`,
    },
  },
  strudelDocs: {
    description: 'Look up the Strudel reference: functions by name (signature, meaning, verified examples, pitfalls) or topic chapters. Look things up before writing when unsure about a parameter or using a function not yet used this turn; batch everything into one call. Names that do not exist come back as absent/unknown with the nearest real functions.',
    params: {
      functions: 'Function names to look up, e.g. ["arrange", "duckorbit", "voicing"]',
      topics: 'Topic chapters to read',
    },
  },
  searchSamples: { description: "Before adding or replacing annotated timbres, batch known role and listening requirements. Returns candidates, legal playback and annotations grouped by id. Catalog identity takes precedence; model observations are soft guidance. Reuse unchanged results; single-query and follow-up searches are supported.", params: {} },
  validate: {
    description:
      'Validate a snippet of Strudel code (no playback): runs a JS syntax check then dry-runs in a sandbox to catch undefined functions (e.g. hallucinated APIs like by) and type errors. Call validate at least once before commit; if it fails, fix the code per the error message and validate again.',
    params: {
      code: 'The Strudel code to validate; omit to validate the code currently being edited',
      inspect: 'When true, also return a preview of each track\'s first sounding cycle (e.g. lead: c4 e4 g4) — use it to see what a function really did when unsure',
    },
  },
  setCode: {
    description:
      'Write the complete Strudel code, for brand-new compositions or changes that reorganize the whole piece (form, length, overall style). To change a few layers, add or remove layers, or change the tempo, use editCode and send only the changed parts. If existing code was provided, it was already injected via the system message (with BPM and layer summary) — read it mentally without calling any tool. After setting, call validate, then commit once it passes.',
    params: {
      code: 'Full Strudel code (track view): a top comment `// STYLE | BPM: N`, then the tempo (setcpm(BPM/4) or setcps(N)) and any shared let/const, then every track — by default one stack(...) with a track per argument; a very simple piece may instead write each track as `$: ...`. Put `/* @layer NAME */` before each track and a short English comment on the next line',
      explanation: '[Required] In your persona voice, one present-tense sentence describing what this setCode step is doing; shown to the user as a progress message. E.g. "Adding the full mask arrangement, intro→drop structure" / "Adding a low-pass filter to the bass".',
    },
  },
  writeScore: {
    description:
      'Hand in the pitched parts (melody, harmony, bass, counter-lines) as an ABC score and the drums and percussion as a drum grid (drums); the runtime translates them note for note and cell for cell into Strudel tracks: one per V: voice, replacing the layer with the same name or appending a new one, and a tempo written in the score becomes the piece\'s tempo; M:, L:, Q: or K: left out of a resend keep the piece\'s current values. On an empty draft it writes the whole piece. The translation is exact: the pitches, lengths, rests and dynamics on the score and every cell of the drum grid are what plays; never hand-edit the translated tracks, resend just the voices that change. When composing from scratch or rewriting the whole piece, hand in the plan too (motif, section table, harmony bar by bar, the melody outline); the runtime checks the score against it, and keeps checking later resends of single voices against it. Returns each voice\'s layer, the bar count, the actual seconds and seconds per bar; a readout of what each voice actually plays (pitch names with octave, lengths in beats, range, last note; for the plan.melody voice also the bars and number of times its highest note occurs, and its wide leaps) to check the written notes against the intent; and warnings such as bars whose length does not match the meter, a score that disagrees with its plan, a melody that misses its outline, notes outside the key, long strong-beat notes outside the planned chord with no step to the notes around them, or a drum grid whose bar count differs from the score. Then validate, and commit once it passes.',
    params: {
      plan: 'The composition plan, written top down before the notes: motif (contour, rhythm, character); sections (each with name, bars, energy 0–10 and development — what the section does with the motif: repeat, sequence, extend, contract, fragment, vary, augment (augmentation or diminution), counterpoint (imitation), new, recap — plus an optional note); harmony, the chords bar by bar, one cell per bar, e.g. "| Am | F | C G | E7 |"; melody, when there is a leading line: voice, the V: voice that carries it, and outline, its structural notes one cell per bar with octave, e.g. "| E5 | D5 C5 | B4 | C5 |", "-" for a bar without one. Required when composing from scratch or rewriting the whole piece; may be left out when changing a single voice. After translation the runtime checks the section total, the harmony cell count, whether each downbeat\'s lowest note belongs to the planned chord, and whether the melody passes through its outline',
      abc: 'The ABC score: headers T/M/L/Q/K, then for each voice a line `V:ID sound=SOUND gain=0-1 name="short description"` (numeric effects such as room=0.3 may follow), then that voice\'s notes from start to end. See the notation section in Composition and arrangement. May be left out when only the drums change',
      drums: 'The drum grid: an `M:` line (the abc score\'s meter), then for each drum a line `V:ID sound=SAMPLE` (bank=, gain=, name=, nudge= and numeric effects may follow) and its bars from start to end: one group per beat separated by spaces, the cells dividing the beat evenly, X accent, x hit, g ghost, . silence, % repeats the previous bar, Z rests a whole bar. Lines up bar for bar with the abc score. See the drum grid in Composition and arrangement',
      explanation: '[Required] In your persona voice, one present-tense sentence on what this step writes; shown to the user as a progress message. E.g. "Writing the piano theme and the left-hand accompaniment".',
    },
  },
  analyzeHummingWaveform: {
    description: 'Read estimated pitches, recording-relative timing, rests, dynamics, pitch contours, and available style references for the attached takes in recording order. Tempo and meter estimates are supplied when supported.',
    params: {},
  },
  readScoreImage: {
    description: 'Transcribe one score image into text with a vision model: the key (jianpu\'s 1= line), meter and tempo, then every bar with each note as pitch:beats (in jianpu, \' for each dot above, , for each dot below), unreadable notes marked ?. The images come from the brief\'s webResearch.scorePages. Read a multi-page score page by page and join the pages in order; use focus when you need only part of it. The transcription is a vision model\'s reading and can be wrong: where it disagrees with notation text on the page or a melody you know for certain, go by what can be checked.',
    params: {
      url: 'The score image\'s address, copied from an images entry in scorePages',
      page: 'The address of the page the image is on (the scorePages url), used to fetch the image',
      focus: 'Optional: the part to read closely, e.g. "the melody only" or "bars 9–24"',
    },
  },
  commit: {
    description:
      'Terminate the agent loop and hand the final code to the player for hot-reload playback. Must be called after all edits are complete and validate has passed. Can only be called once per session.',
    params: {
      explanation:
        '[Required] One short sentence in English explaining this change, shown as a chat reply. E.g. "Added a lo-fi drum layer" / "Turned the pad down" / "Switched to house style at 128 BPM".',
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
    '用 ABC 记谱法交出有音高的声部（旋律、和声、低音、对位等）的谱子，并把鼓组和打击乐写成鼓谱（drums），程序把它们逐音、逐格翻译成 Strudel 轨道：每个 V: 声部一条，按音层名替换同名音层或追加新音层，谱子写出的速度即整首的速度；重交时未写的 M:、L:、Q:、K: 沿用本曲当前值。草稿为空时它直接写成整首。翻译是确定的，谱上的音高、时值、休止、力度和鼓谱的每一格就是播放出来的声音；翻译出的轨道不手改，要改就只重交要改的声部。从零创作或整首重写时同时交 plan（段落与小节数，可选的逐小节和声，可选的动机位置，可选的主旋律声部与要核对的音），程序会核对谱子与它是否一致；之后只重交个别声部时，仍按这份 plan 核对。返回各声部的音层、小节数、实际秒数和每小节秒数；写了 plan.motif 时，motif 回报动机每次出现与首次出现相比是原样、移位、只保留节奏还是不同；曲中还有其他音层时，groove 回报主旋律（plan.lead 所指声部，否则动机所在声部）的起音落在拍点、八分反拍还是十六分位置，以及与各音层同时起音的次数；readout 回读每个声部实际发出的音（带八度的音名、以拍计的时值、音域、结束音；plan.lead 所指声部另报最高音所在小节与出现次数，以及大跳），用于核对写下的音是否符合意图；以及小节长度对不上、谱子与 plan 不一致、主旋律没发出 plan.lead 指定的音、调外音、强拍上前后无级进的非和弦长音、鼓谱与谱子小节数不同之类的 warnings。之后 validate，通过后 commit。',
  plan: '这首曲子的结构和要核对的音：form 段落或乐句（每项 name、bars 小节数，可加 about 用你的话写这段在做什么）；harmony（可选）逐小节和弦，每小节一格，如 "| Am | F | C G | E7 |"；motif（可选）作品记忆点所在的 V: 声部 voice、它开始出现的小节 bars（第一项是首次出现）、长度 length 小节（默认 1），about 用你的话写它是什么；lead（可选，有主旋律时）voice 承担主旋律的 V: 声部，anchors 要核对的音，每项 { bar, note }，小节从 1 数（弱起算第 1 小节），音带八度，如 { "bar": 6, "note": "A5" }。从零创作或整首重写时必填；只改个别声部时可省略。翻译后会核对 form 总小节数，写了和声时核对和声格数与每小节强拍最低音，写了 anchors 时核对主旋律是否在该小节发出这些音',
};

const WRITE_SCORE_FORM_EN = {
  description:
    'Hand in the pitched parts (melody, harmony, bass, counter-lines) as an ABC score and the drums and percussion as a drum grid (drums); the runtime translates them note for note and cell for cell into Strudel tracks: one per V: voice, replacing the layer with the same name or appending a new one, and a tempo written in the score becomes the piece\'s tempo; M:, L:, Q: or K: left out of a resend keep the piece\'s current values. On an empty draft it writes the whole piece. The translation is exact: the pitches, lengths, rests and dynamics on the score and every cell of the drum grid are what plays; never hand-edit the translated tracks, resend just the voices that change. When composing from scratch or rewriting the whole piece, hand in the plan too (the form with its lengths, optionally the harmony bar by bar, optionally where the motif sounds, optionally the lead voice and the notes to check); the runtime checks the score against it, and keeps checking later resends of single voices against it. Returns each voice\'s layer, the bar count, the actual seconds and seconds per bar; with plan.motif, a motif report saying how each appearance compares with the first (the same, moved, the same rhythm only, or different); when other layers sound with it, a groove report saying where the lead\'s onsets fall (on the beat, off-beat eighths, sixteenths) and how many land together with each layer\'s (the plan.lead voice, else the motif\'s voice); a readout of what each voice actually plays (pitch names with octave, lengths in beats, range, last note; for the plan.lead voice also the bars and number of times its highest note occurs, and its wide leaps) to check the written notes against the intent; and warnings such as bars whose length does not match the meter, a score that disagrees with its plan, a lead voice that misses a note plan.lead names, notes outside the key, long strong-beat notes outside the planned chord with no step to the notes around them, or a drum grid whose bar count differs from the score. Then validate, and commit once it passes.',
  plan: 'The piece\'s structure and the notes to check: form, the sections or phrases (each with name, bars and an optional about saying in your words what it does); harmony (optional), the chords bar by bar, one cell per bar, e.g. "| Am | F | C G | E7 |"; motif (optional), where the piece\'s memorable idea sounds: voice, the V: voice; bars, the bars where it starts, its first statement first; length in bars (default 1); about, what it is in your words; lead (optional, when there is a tune): voice, the V: voice that carries it, and anchors, the notes to check, each { bar, note } with bars counted from 1 (a pickup is bar 1) and the note with its octave, e.g. { "bar": 6, "note": "A5" }. Required when composing from scratch or rewriting the whole piece; may be left out when changing single voices. After translation the runtime checks the form total, the harmony cell count and each downbeat\'s lowest note when harmony is given, and whether the lead voice sounds the anchors in their bars',
};

// OpenAI ChatCompletion `tools` array.
export function getOpenAIToolSchemas(isZh = true, hasHummingWaveform = false, delegatedExecution = false, planShape: PlanShape = 'sections'): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> {
  const schemas = isZh ? TOOL_SCHEMAS_ZH : TOOL_SCHEMAS_EN;
  return TOOLS.filter(tool => (hasHummingWaveform || tool.name !== 'analyzeHummingWaveform')
    // editCode is offered even on an empty draft: writeScore can create the
    // draft mid-turn, and drums are then appended with editCode.
    && (delegatedExecution || tool.name !== 'reportArrangement')).map((t) => {
    if (t.name === 'reportArrangement') return { type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } };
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
        const internal = delegatedExecution && key === 'explanation' && (t.name === 'setCode' || t.name === 'writeScore' || t.name === 'commit');
        const description = internal
          ? isZh ? '简要记录实际实施细节，供 Router 核对。' : 'Brief factual implementation notes for Router.'
          : s.params[key as keyof typeof s.params] ?? val.description;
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
