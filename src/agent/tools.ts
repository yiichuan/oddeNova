// Tool definitions for the strudel-coding agent.
// Each tool exposes an OpenAI-compatible JSON Schema (for function calling)
// and a handler that operates on a mutable AgentState. The `commit` tool is
// terminal — it throws CommitSignal which the loop catches.

import { FEATURE_OPTIONS } from '../lib/sample-search';
import { parseSampleSearchInput, DEFAULT_SAMPLE_LIMIT, type SampleBatchQuery, type SampleSearchResult } from '../lib/sample-search-batch';
import type { SessionProgress } from './progress';
import { applyScoreEdits, type ScoreEdits } from './score-edits';
import { describeEditTargets } from './score-layout';
import { parseScore } from './parser';
import { trackViewIssues, type TrackViewIssue } from './score-model';
import { validateCodeRuntime, validateCodeTranspiler, normalizeCode, inspectTracks } from '../services/strudel';
import { wrapMiniStrings } from '../lib/mini-string-format';
import { STACCATO_RATIO, articulationRatio, flatSwingWarning, staccatoWarning, swingIsFlat, swingSlices } from './performance-warnings';
import { describeCodeWarning, findCodeWarnings } from './code-warnings';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import { MAX_FUNCTIONS_PER_LOOKUP, MAX_TOPICS_PER_LOOKUP, TOPIC_IDS } from './knowledge/topic-ids';
import { buildHummingTurnReport, hasHummingWaveformReport } from '../lib/humming-context';
import type { HummingAttachment } from '../types/humming';
import { normalizeGmSampleNames } from '../lib/sample-allowlist';

export interface AgentState {
  code: string;
  finalCode: string | null;
}

export interface ToolContext {
  state: AgentState;
  reportSession?: (entry: SessionProgress) => void;
  isZh?: boolean;
  humming?: HummingAttachment;
  sampleSearch?: (input: SampleBatchQuery) => Promise<SampleSearchResult[]>;
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: string;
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
    const hintZh = isTidalOnlyApi ? '（Strudel 没有 TidalCycles 的 by；改用 .sometimesBy(0.5, fast(2)) 或 .every(N, fast(2))）' : '';
    const hintEn = isTidalOnlyApi ? ' (Strudel has no TidalCycles `by`; use .sometimesBy(0.5, fast(2)) or .every(N, fast(2)) instead)' : '';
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
  return validateCurrentCode(state.code, zh);
}

export async function validateCommittedCode(code: string, isZh = true): Promise<ToolResult> {
  return validateState({ code, finalCode: null }, isZh);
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
    handler: async (args, ctx) => {
      const zh = ctx.isZh ?? true;
      let input: ReturnType<typeof parseSampleSearchInput>;
      try {
        input = parseSampleSearchInput(args);
      } catch {
        return { ok: false, error: zh
          ? '无效的采样查询：queries 需为非空数组且 id 唯一，limit 需为正整数；请检查听感条件。'
          : 'Invalid sample queries: provide a nonempty queries array with unique ids, positive integer target limits, and valid listening features.' };
      }
      if (!ctx.sampleSearch) {
        return { ok: false, error: zh ? '当前会话未启用音色检索。' : 'Sample search is unavailable in this session.' };
      }
      try {
        const results = await ctx.sampleSearch({ queries: input.queries });
        const withNotices = results.map(result => result.ok ? {
          ...result, notice: result.candidates.length ? undefined : zh
            ? '没有匹配候选，可调整此组条件补查，或改用速查表中的内置合成器与常用鼓名。'
            : 'No matches; refine this query, or fall back to the built-in synths and common drum names in the cheat sheet.',
        } : result);
        // Historical calls/replays keep their single-query result shape.
        if (input.legacy) {
          const result = withNotices[0];
          return result.ok
            ? { ok: true, data: { candidates: result.candidates, notice: result.notice } }
            : { ok: false, error: result.error };
        }
        return { ok: true, data: { results: withNotices } };
      } catch {
        return { ok: false, error: zh ? '音色检索暂不可用，可稍后补查，或改用速查表中的内置合成器与常用鼓名继续创作。' : 'Sample search unavailable; retry later, or continue with the built-in synths and common drum names in the cheat sheet.' };
      }
    },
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
    handler: (args, ctx) => {
      if (!ctx.state.code.trim()) return { ok: false, error: 'There is no score to edit yet; write it with setCode.' };
      const edits = parseScoreEdits(args);
      if (typeof edits === 'string') return { ok: false, error: edits };
      const result = applyScoreEdits(ctx.state.code, edits);
      if (!result.ok) return { ok: false, error: result.error };
      ctx.state.code = result.code;
      const targets = describeEditTargets(result.code, 0);
      return { ok: true, data: {
        changed: result.changed,
        layers: targets.layers.map(({ id, label }) => ({ id, label })),
        ...(targets.sections.length && { sections: targets.sections.map(({ id, label }) => ({ id, label })) }),
      } };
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
const TOOL_SCHEMAS_ZH = {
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
  analyzeHummingWaveform: {
    description: '按录制顺序读取当前消息每段哼唱的时间轴、音高、时长、休止、音量、音高轮廓与可用的风格参考。速度与拍号仅在线索充足时提供估计。',
    params: {},
  },
  commit: {
    description:
      '终止本次 agent 循环，把最终代码交给播放器 hot-reload 播放。必须在所有编辑完成且 validate 通过后调用。一次会话内只能调用一次。',
    params: {
      explanation:
        '【必填】一句话中文向用户解释这次改动，会作为聊天回复展示。如 "加了一层 lo-fi 鼓点" / "把 pad 调小声" / "切到 house 风格 128 BPM"。',
      layerNotes: LAYER_NOTES_ZH,
    },
  },
};

const TOOL_SCHEMAS_EN = {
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
  analyzeHummingWaveform: {
    description: 'Read estimated pitches, recording-relative timing, rests, dynamics, pitch contours, and available style references for the attached takes in recording order. Tempo and meter estimates are supplied when supported.',
    params: {},
  },
  commit: {
    description:
      'Terminate the agent loop and hand the final code to the player for hot-reload playback. Must be called after all edits are complete and validate has passed. Can only be called once per session.',
    params: {
      explanation:
        '[Required] One short sentence in English explaining this change, shown as a chat reply. E.g. "Added a lo-fi drum layer" / "Turned the pad down" / "Switched to house style at 128 BPM".',
      layerNotes: LAYER_NOTES_EN,
    },
  },
};

// OpenAI ChatCompletion `tools` array.
export function getOpenAIToolSchemas(isZh = true, hasHummingWaveform = false, delegatedExecution = false, hasScore = false): Array<{
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}> {
  const schemas = isZh ? TOOL_SCHEMAS_ZH : TOOL_SCHEMAS_EN;
  return TOOLS.filter(tool => (hasHummingWaveform || tool.name !== 'analyzeHummingWaveform')
    && (delegatedExecution || tool.name !== 'reportArrangement')
    // editCode needs an existing score to splice into.
    && (hasScore || tool.name !== 'editCode')).map((t) => {
    if (t.name === 'reportArrangement') return { type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } };
    if (t.name === 'editCode') return { type: 'function', function: {
      name: t.name, description: isZh ? EDIT_CODE_DESCRIPTION_ZH : EDIT_CODE_DESCRIPTION_EN, parameters: editCodeParameters(isZh),
    } };
    const s = schemas[t.name as keyof typeof schemas];
    const baseParameters = t.name === 'searchSamples' ? sampleSearchParameters(isZh) : t.parameters;
    // Merge bilingual param descriptions into a copy of the original parameters schema.
    const properties = (baseParameters as { properties: Record<string, { type: string; description?: string }> }).properties;
    const parameters = {
      ...baseParameters,
      properties: Object.fromEntries(Object.entries(properties).map(([key, val]) => {
        const internal = delegatedExecution && key === 'explanation' && (t.name === 'setCode' || t.name === 'commit');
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
