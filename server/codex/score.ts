import { bindSounds, compactMeterWarnings, pendingVoices } from './score-groups';
import { inheritMix, mixOnlyRewrite, prepareMix } from './mix';
import { execute } from '../../music/runtime/headless';
import { samples, type SampleLookup } from '../../music/mcp/samples';
import { PieceReader } from '../../music/mcp/piece';
import { candidateSoundFromPlayback, formatScoreVoiceSound, matchesCandidateSound, type PlayedSound } from '../../src/lib/conversation-sounds';
import { beatsPerBar } from '../../src/agent/parser';
import { drumVoiceBars } from '../../src/agent/drum-grid';
import { syncScore } from '../../src/agent/abc-writeback';
import { isPieceIntent, pieceIntent, type PieceIntent } from '../../src/agent/piece-form';
import { harmonyCells, parseFormPlan } from '../../src/agent/score-plan';
import { codeTempo, composeAbc, composeDrums, followingLayers } from '../../src/agent/score-source';
import { isScoreSource, type ScoreSource } from '../../src/agent/score-source-schema';
import {
  describeIntegrityIssue, integrityIssues, layersByName, sharedCode, needsNotation,
} from '../../src/agent/score-integrity';
import { findTool, parseLayerNotes, parseSuggestions, type AgentState } from '../../src/agent/tools';
import type { Project } from './project';
import { Auditions, prose } from './auditions';
import { draftOperations } from '../../src/agent/draft-operations';
import type { ScoreEvent } from '../../src/lib/codex-progress';

type Baseline = { selectedId?: string; sessionMode?: 'compose' | 'audition'; text?: string; choices?: string[]; locale?: 'zh' | 'en'; code: string; intent?: PieceIntent; scoreSource?: ScoreSource };
type Details = { layerNotes: Record<string, string>; suggestions: string[] };

function fields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('需要 JSON 对象');
  return value as Record<string, unknown>;
}

// One draft per turn. Only the service holds the generated tracks used as the
// integrity baseline. The workspace supplies notation, never its own proof.
export class ScoreTurn {
  get auditionOnly() { return this.base.sessionMode === 'audition'; }
  picks?: ReturnType<SampleLookup['preview']>;
  readonly failedSamples = new Map<string, string>();
  readonly auditions = new Auditions();
  private state: AgentState;
  private readonly sync: ReturnType<typeof syncScore>;
  private details?: Details & { code: string };
  private displayed: string;
  private displayedBars?: AgentState['scoreBars'];
  private pending: string[] = [];

  requireSounds() {
    if (this.pending.length) throw Error('Bind pending voices with music score sounds before playback or delivery: ' + this.pending.join(', '));
  }
  private readonly fresh: boolean;

  private draft: Pick<Project, 'code' | 'replaceCode'> & Partial<Pick<Project, 'publishScore'>>;
  get project() { return this.draft; }

  async withDraft<T>(draft: Project, work: () => Promise<T>) {
    const original = this.draft;
    this.draft = draft;
    try { return await work(); } finally { this.draft = original; }
  }
  private readonly emit: (event: ScoreEvent) => void;

  private readonly base: Baseline;

  constructor(project: ScoreTurn['project'], base: Baseline, emit: ScoreTurn['emit']) {
    this.draft = project;
    this.base = base;
    this.emit = emit;
    this.displayed = base.code;
    this.fresh = !base.code.trim();
    this.sync = syncScore(base.scoreSource, base.code);
    const source = this.sync.source;
    const { M, L, K } = source?.header ?? {};
    this.state = {
      code: base.code, finalCode: null, intent: base.intent,
      scoreSource: source, scoreHeader: { M, L, K },
      scoreTracks: { ...source?.generated },
      baselineLayers: layersByName(base.code), baselineShared: sharedCode(base.code),
    };
  }

  private readonly reader = new PieceReader();
  private tracks?: { code: string; result: object };

  async inspect(code: string, signal: AbortSignal) {
    this.requireSounds();
    signal.throwIfAborted();
    const stable = this.stable(code);
    if (stable && this.tracks?.code === code) return { result: { ...this.tracks.result, reused: true } };
    const { result } = await execute(code, 'inspect', undefined, signal, this.failedSamples);
    signal.throwIfAborted();
    // Retain the full track inventory, but bound per-note examples. Exact
    // requested bar ranges are available in the notes view.
    const data = result as { tracks?: { notes?: unknown[]; onsets?: number[] }[] };
    const summary = data.tracks && JSON.stringify(data.tracks).length > 12000
      ? { ...data, tracks: data.tracks.map(track => ({ ...track,
        notes: track.notes?.slice(0, 8), onsets: track.onsets?.slice(0, 8) })), eventPreviewLimit: 8 }
      : data;
    if (stable) this.tracks = { code, result: summary };
    return { result: { ...summary, reused: false } };
  }

  private stable(code: string) {
    const generated = this.state.scoreSource?.generated;
    const layers = Object.entries(layersByName(code));
    return !!generated && layers.length > 0 && layers.every(([k, body]) => body === generated[k])
      && !/[^\s,;()]/.test(sharedCode(code).replace(/^\s*\/\/.*$/gm, '').replace(/setcp[ms]\([\d.]+\)|stack/g, ''));
  }

  async query(mode: string, args: Record<string, unknown>, signal: AbortSignal) {
    this.requireSounds();
    const code = await this.project.code();
    return this.reader.query(code, mode, args, signal, this.state.intent, this.base.locale !== 'en', this.stable(code));
  }

  async choose(index: number) {
    const id = this.base.choices?.[index - 1];
    if (!Number.isInteger(index) || !id) throw Error('找不到这个候选序号，请核对最近的试听列表');
    if (this.base.selectedId && this.base.selectedId !== id) throw Error('Use the selected preview');
    return this.select(id);
  }

  async select(id: string) {
    const catalogId = /^[a-f0-9]{64}$/.test(id) ? id.slice(0, 12) : id;
    const { results } = await samples('info', catalogId, { limit: 100, offset: 0 });
    const hit = results.find(row => 'id' in row && row.id === catalogId);
    const sound = hit && 'playback' in hit && candidateSoundFromPlayback(hit.playback);
    if (!sound) throw Error('找不到可播放的候选音色');
    this.validated = undefined;
    this.state.selectedSound = sound;
    return { id, playback: sound.playback, scoreVoiceSound: formatScoreVoiceSound(sound) };
  }

  private failedValidation?: string;
  private validated?: { code: string; output: Awaited<ReturnType<typeof execute>> };

  async validate(code: string, signal: AbortSignal) {
    signal.throwIfAborted();
    this.requireSounds();
    if (this.validated?.code === code) return this.validated.output;
    const output = await execute(code, this.validationAction, undefined, signal).catch(error => {
      if (!signal.aborted) this.failedValidation = code;
      throw error;
    });
    this.verifySound(code, output.result);
    this.failedValidation = undefined;
    signal.throwIfAborted();
    this.validated = { code, output };
    return output;
  }

  needsRepair(code: string) { return this.failedValidation === code; }

  async checkRender(code: string, signal: AbortSignal) {
    await this.checkEntry(code);
    if (this.needsRepair(code)) throw Error('Validation failed. Repair the draft or retry validate before rendering.');
    if (this.state.selectedSound) await this.validate(code, signal);
  }

  get validationAction() { return this.state.selectedSound ? 'verifySound' : 'validate'; }

  verifySound(code: string, result: { tracks?: { track: string; sounds?: PlayedSound[] }[] }) {
    const selected = this.state.selectedSound;
    if (!selected) return;
    const layers = layersByName(code);
    const sharedChanged = this.state.baselineShared !== sharedCode(code);
    if (!result.tracks?.some(t => t.sounds?.some(s => matchesCandidateSound(s, selected))
      && (sharedChanged || layers[t.track] === undefined || this.state.baselineLayers?.[t.track] !== layers[t.track])))
      throw Error('修改的声部未演奏所选音色，请保留变体编号 ' + formatScoreVoiceSound(selected));
  }

  preview(code: string) {
    if (this.pending.length || this.displayed === code) return;
    // Pending voices may span several writes before the first audible draft.
    const after = code === this.state.code ? this.state.scoreBars : undefined;
    const operations = after && draftOperations(this.displayed, code, { before: this.displayedBars, after });
    this.emit({ type: 'draft', code, operations });
    this.displayedBars = after;
    this.displayed = code;
  }

  async checkEntry(code: string) {
    if (await this.project.code() !== code) throw Error('草稿已变化，请重新读取');
    this.check(code);
    this.preview(code);
  }

  view(code: string) {
    const { source, scored, written } = followingLayers(this.state.scoreSource, code);
    return {
      intent: this.state.intent, scored, written, syncedAtStart: this.sync.layers,
      ...(source && { abc: composeAbc(source, code), drums: composeDrums(source) }),
    };
  }

  async command(input: unknown) {
    let args = fields(input);
    const code = await this.project.code();

    if (args.mode === 'feedback') {
      const review = await this.auditions.feedback(args.feedback);
      if (review) this.emit(review);
      return { recorded: !!review };
    }
    if (args.mode === 'finish') {
      this.check(code);
      const { layerNotes, suggestions } = fields(args.details);
      this.details = {
        code, layerNotes: parseLayerNotes(layerNotes, code), suggestions: parseSuggestions(suggestions),
      };
      return { layers: Object.keys(this.details.layerNotes), suggestions: this.details.suggestions };
    }
    if (args.mode === 'mix') {
      this.requireSounds();
      const mix = prepareMix(code, this.state.scoreSource, args.layers);
      if (await this.project.code() !== code) throw Error('草稿已变化，请重新读取');
      if (mix.code !== code) await this.project.replaceCode(mix.code);
      this.state.code = mix.code;
      this.state.scoreSource = mix.source;
      this.state.scoreTracks = { ...this.state.scoreTracks, ...mix.source.generated };
      if (this.details?.code === code) this.details.code = mix.code;
      await this.project.publishScore?.(this.view(mix.code));
      this.preview(mix.code);
      return { mixed: mix.mixed, layers: args.layers };
    }
    if (args.mode !== 'write') throw Error('未知乐谱操作');
    const binding = args.sounds !== undefined;
    if (binding) {
      if (args.abc !== undefined || args.drums !== undefined || args.plan !== undefined)
        throw Error('Send sounds separately from notation and plan');
      const bound = bindSounds(this.state.scoreSource, code, fields(args.sounds));
      args = { ...args, ...bound };
    }
    const plan = args.plan === undefined ? undefined : { ...fields(args.plan) };
    let parsedPlan;
    if (plan) {
      if (Array.isArray(plan.form) && plan.form.length > 128) throw Error('曲式过长或小节数无效');
      if (Array.isArray(plan.harmony) && plan.harmony.length && plan.harmony.every(c => typeof c === 'string' && c.trim() && !c.includes('|')))
        plan.harmony = '| ' + plan.harmony.join(' | ') + ' |';
      parsedPlan = parseFormPlan(plan);
      const intent = pieceIntent(parsedPlan);
      if (!isPieceIntent(intent) ||
        intent.form.some(s => s.name.length > 100 || (s.about?.length ?? 0) > 500 || !Number.isSafeInteger(s.to)))
        throw Error('曲式过长或小节数无效');
    }
    if (((this.fresh && !this.state.plan) || !code.trim()) && !plan)
      throw Error('新作请在 music score 中同时提交 plan.form 和乐谱。');
    const current = !binding && this.state.scoreSource && followingLayers(this.state.scoreSource, code).source;
    if (current) {
      args = { ...args, ...inheritMix(args.abc, args.drums, current, args.resetMix) };
    } else if (args.resetMix !== undefined) throw Error('resetMix requires existing notation');
    // Commit the write, including the plan and original notation, atomically.
    const next = structuredClone(this.state);
    next.code = code;
    const result = await findTool('writeScore')!.handler(
      { abc: args.abc, drums: args.drums, plan }, { state: next, isZh: this.base.locale !== 'en' },
    );
    if (!result.ok) throw Error(result.error);
    if (parsedPlan) next.plan = parsedPlan;
    const data = fields(result.data);
    if (!isScoreSource(next.scoreSource) || !Array.isArray(data.voices)
      || data.voices.some(name => typeof name !== 'string' || !Object.hasOwn(next.scoreSource!.generated, name)))
      throw Error('无法保存声部原稿。请为各声部写明独立的 V: 行并检查长度。');
    if (current && !plan && sharedCode(code) === sharedCode(next.code)) {
      const fixed = mixOnlyRewrite(code, current, next.scoreSource, data.voices);
      if (fixed) {
        next.code = fixed.code;
        next.scoreSource = fixed.source;
        next.scoreTracks = { ...next.scoreTracks, ...fixed.source.generated };
      }
    }
    // A duplicate bpm is a consistency check, never a second tempo edit.
    if (args.bpm !== undefined) {
      const notation = args.abc || args.drums;
      const tempos = typeof notation === 'string' ? notation.split(/\r?\n/).filter(line => /^Q:/.test(line)) : [];
      const q = tempos.length === 1 && /^Q:\s*(?:(\d+)\/(\d+)\s*=\s*)?(\d+(?:\.\d+)?)\s*(?:%.*)?$/.exec(tempos[0]);
      const meter = next.scoreShape?.meter;
      const beat = q && q[1] ? Number(q[1]) / Number(q[2]) : 1 / 4;
      const bpm = q && meter ? Number(q[3]) * beat * meter.unit * beatsPerBar(meter) / meter.beats : NaN;
      if (typeof args.bpm !== 'number' || !Number.isFinite(args.bpm) || !Number.isFinite(bpm) || bpm <= 0 || Math.abs(bpm - args.bpm) > 1e-9)
        throw Error('Use Q: in the score header. Reserve bpm for a separate tempo-only edit.');
    }
    const pending = pendingVoices(next.scoreSource);
    if (args.drums && next.scoreShape) {
      const meter = next.scoreShape.meter;
      for (const name of data.voices) {
        const block = next.scoreSource.drums?.voices[name];
        if (block) (next.scoreBars ??= {})[name] = drumVoiceBars(block, meter);
      }
    }
    if (binding) {
      for (const name of data.voices) {
        if (JSON.stringify(this.state.scoreBars?.[name]) !== JSON.stringify(next.scoreBars?.[name]))
          throw Error('Binding would change the notation of ' + name + '. Resend this voice with its sound.');
      }
    }
    if (await this.project.code() !== code) throw Error('草稿已变化，请重新读取');
    if (next.code !== code) await this.project.replaceCode(next.code);
    const previous = this.state.intent?.form;
    const priorBars = this.state.scoreBars;
    this.state = next;
    this.pending = pending;
    const before = layersByName(code), after = layersByName(next.code);
    const changed = new Set(data.voices.filter(name => Object.hasOwn(after, name) && before[name] !== after[name]));
    const summary = data.voices.map(name => {
      const bars = next.scoreBars?.[name];
      const old = priorBars?.[name];
      const onset = (bar: string) => /[A-GXxg]/.test(bar);
      return { name, changed: changed.has(name), bars: bars?.length ?? data.bars,
        firstOnsetBar: bars ? bars.findIndex(onset) + 1 || null : undefined,
        lastOnsetBar: bars ? bars.findLastIndex(onset) + 1 || null : undefined,
        changedBars: old && bars ? Array.from({ length: Math.max(old.length, bars.length) },
          (_, i) => i).filter(i => old[i] !== bars[i]).map(i => i + 1) : undefined };
    });
    await this.project.publishScore?.(this.view(next.code));
    const form = next.intent?.form;
    if (plan && form && (previous?.length !== form.length || form.some(({ name, from, to, about }, i) => {
      const old = previous[i];
      return name !== old.name || from !== old.from || to !== old.to || about !== old.about;
    }))) {
      const meter = next.scoreShape?.meter;
      const tempo = meter && codeTempo(next.code, `${meter.beats}/${meter.unit}`);
      const bpm = tempo?.startsWith('1/4=') ? Number(tempo.slice(4)) : undefined;
      this.emit({ type: 'form', form, bpm, chords: parsedPlan?.harmony ? harmonyCells(parsedPlan.harmony) : undefined, summary: prose(plan.summary, 160), rationale: prose(plan.rationale) });
    }
    if (code !== next.code && !binding) this.emit({ type: 'scoreWritten' });
    this.preview(next.code);
    // Keep detailed events accessible via piece without echoing an entire long score.
    if (Array.isArray(data.readout) && data.readout.join('').length > 1200)
      data.readout = data.readout.filter(line => !/^\s*\d+\|/.test(line));
    const warningCount = Array.isArray(data.warnings) ? data.warnings.length : 0;
    if (Array.isArray(data.warnings)) data.warnings = compactMeterWarnings(data.warnings, this.base.locale !== 'en');
    return { ...data, summary, formBars: form?.at(-1)?.to, warningCount, pendingSounds: pending };
  }

  check(code: string) {
    this.requireSounds();
    const state = this.state;
    const issues = integrityIssues(code, state);
    if (issues.length) throw Error(issues.map(i => describeIntegrityIssue(i, true))
      .join(' ').replaceAll('writeScore', 'music score').replaceAll('editCode', '编辑 music.strudel'));
    const layers = layersByName(code);
    for (const [name, body] of Object.entries(layers)) {
      if (!Object.hasOwn(state.scoreTracks!, name) && !Object.hasOwn(state.baselineLayers!, name) && needsNotation(body))
        throw Error('新旋律和鼓请用 music score 写入。');
    }
    const replacesTracks = Object.keys(state.baselineLayers!).length > 0 || !!state.plan;
    if (!Object.keys(layers).length && (this.fresh || replacesTracks) && needsNotation(code))
      throw Error('新作请用 music score 同时提交 plan.form 和乐谱。');
    const scoreSource = followingLayers(state.scoreSource, code).source;
    const { layerNotes, suggestions } = this.details?.code === code ? this.details : {};
    return { scoreSource, intent: state.intent, layerNotes, suggestions };
  }
}
