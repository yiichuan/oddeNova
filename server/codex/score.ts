import { samples } from '../../music/cli/samples';
import { queryPiece } from '../../music/cli/piece';
import { candidateSoundFromPlayback, formatScoreVoiceSound, matchesCandidateSound, type PlayedSound } from '../../src/lib/conversation-sounds';
import { syncScore } from '../../src/agent/abc-writeback';
import { isPieceIntent, pieceIntent, type PieceIntent } from '../../src/agent/piece-form';
import { parsePlan } from '../../src/agent/score-plan';
import { composeAbc, composeDrums, followingLayers } from '../../src/agent/score-source';
import { isScoreSource, type ScoreSource } from '../../src/agent/score-source-schema';
import {
  describeIntegrityIssue, integrityIssues, layersByName, sharedCode, needsNotation,
} from '../../src/agent/score-integrity';
import { findTool, parseLayerNotes, parseSuggestions, type AgentState } from '../../src/agent/tools';
import type { Project } from './project';
import { Auditions, prose } from './auditions';
import type { Arrangement, ScoreEvent } from '../../src/lib/codex-progress';

type Baseline = { choices?: string[]; locale?: 'zh' | 'en'; code: string; intent?: PieceIntent; scoreSource?: ScoreSource };
type Details = { layerNotes: Record<string, string>; suggestions: string[] };

function fields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('需要 JSON 对象');
  return value as Record<string, unknown>;
}

// One draft per turn. Only the service holds the generated tracks used as the
// integrity baseline. The workspace supplies notation, never its own proof.
export class ScoreTurn {
  readonly auditions = new Auditions();
  private state: AgentState;
  private readonly sync: ReturnType<typeof syncScore>;
  private pending?: Record<string, unknown>;
  private details?: Details & { code: string };
  private displayed: string;
  private readonly fresh: boolean;

  private readonly project: Pick<Project, 'code' | 'replaceCode'>;
  private readonly emit: (event: ScoreEvent) => void;

  private readonly base: Baseline;

  constructor(project: ScoreTurn['project'], base: Baseline, emit: ScoreTurn['emit']) {
    this.project = project;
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

  async query(mode: string, args: Record<string, unknown>, signal: AbortSignal) {
    return queryPiece(await this.project.code(), mode, args, signal, this.state.intent, this.base.locale !== 'en');
  }

  async choose(index: number) {
    const id = this.base.choices?.[index - 1];
    if (!Number.isInteger(index) || !id) throw Error('找不到这个候选序号，请核对最近的试听列表');
    const { results } = await samples('info', id, { limit: 100, offset: 0 });
    const hit = results.find(row => 'id' in row && row.id === id);
    const sound = hit && 'playback' in hit && candidateSoundFromPlayback(hit.playback);
    if (!sound) throw Error('找不到可播放的候选音色');
    this.state.selectedSound = sound;
    return { id, playback: sound.playback, scoreVoiceSound: formatScoreVoiceSound(sound) };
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
    if (this.displayed === code) return;
    this.emit({ type: 'draft', code });
    this.displayed = code;
  }

  async checkEntry(code: string) {
    if (await this.project.code() !== code) throw Error('草稿已变化，请重新读取');
    this.check(code);
    this.preview(code);
  }

  async command(input: unknown) {
    const args = fields(input);
    const code = await this.project.code();
    const notes = args.mode === 'write' && args.notes ? fields(args.notes) : undefined;
    const feedback = args.mode === 'feedback' ? args.feedback : args.mode === 'finish'
      ? fields(args.details).feedback : notes?.feedback;
    const review = await this.auditions.feedback(feedback);
    if (review) this.emit(review);
    if (args.mode === 'feedback') return { recorded: !!review };
    if (args.mode === 'show') {
      const { source, scored, written } = followingLayers(this.state.scoreSource, code);
      this.emit({ type: 'scoreRead' });
      return {
        intent: this.state.intent, scored, written, syncedAtStart: this.sync.layers,
        ...(source && { abc: composeAbc(source, code), drums: composeDrums(source) }),
      };
    }
    if (args.mode === 'plan') {
      const plan = fields(args.plan);
      if (!Array.isArray(plan.form)) throw Error('需要 plan.form');
      if (Array.isArray(plan.harmony) && plan.harmony.length && plan.harmony.every(c => typeof c === 'string' && c.trim() && !c.includes('|')))
        plan.harmony = '| ' + plan.harmony.join(' | ') + ' |';
      const intent = pieceIntent(parsePlan(plan));
      if (!isPieceIntent(intent) || intent.form.length > 128 ||
        intent.form.some(s => s.name.length > 100 || (s.about?.length ?? 0) > 500 || !Number.isSafeInteger(s.to)))
        throw Error('曲式过长或小节数无效');
      this.pending = plan;
      this.emit({ type: 'form', form: intent.form, summary: prose(plan.summary, 160), rationale: prose(plan.rationale) });
      return intent;
    }
    if (args.mode === 'finish') {
      this.check(code);
      const { layerNotes, suggestions } = fields(args.details);
      this.details = {
        code, layerNotes: parseLayerNotes(layerNotes, code), suggestions: parseSuggestions(suggestions),
      };
      return { layers: Object.keys(this.details.layerNotes), suggestions: this.details.suggestions };
    }
    if (args.mode !== 'write') throw Error('未知乐谱操作');
    if (((this.fresh && !this.state.plan) || !code.trim()) && !this.pending)
      throw Error('新作先用 nova score plan 交曲式，再写谱。');
    // Commit the write, including the plan and original notation, atomically.
    const next = structuredClone(this.state);
    next.code = code;
    const result = await findTool('writeScore')!.handler(
      { abc: args.abc, drums: args.drums, plan: this.pending }, { state: next, isZh: true },
    );
    if (!result.ok) throw Error(result.error);
    if (this.pending) next.plan = parsePlan(this.pending);
    const data = fields(result.data);
    if (!isScoreSource(next.scoreSource) || !Array.isArray(data.voices)
      || data.voices.some(name => typeof name !== 'string' || !Object.hasOwn(next.scoreSource!.generated, name)))
      throw Error('无法保存声部原稿。请为各声部写明独立的 V: 行并检查长度。');
    if (await this.project.code() !== code) throw Error('草稿已变化，请重新读取');
    await this.project.replaceCode(next.code);
    this.state = next;
    this.pending = undefined;
    const before = layersByName(code), after = layersByName(next.code);
    const changed = new Set(data.voices.filter(name => Object.hasOwn(after, name) && before[name] !== after[name]));
    const arrangements: Arrangement[] = [];
    if (Array.isArray(notes?.arrangements)) {
      for (const row of notes.arrangements.slice(0, 32)) {
        if (!row || !Array.isArray(row.layers) || !row.layers.length || !row.layers.every((n: unknown) => typeof n === 'string')) continue;
        const layers = row.layers.map((n: string) => n.trim().toUpperCase());
        const title = prose(row.title, 80), summary = prose(row.summary, 150), detail = prose(row.detail);
        if (title && detail && layers.every((name: string) => changed.has(name))) {
          arrangements.push({ layers, title, summary, detail });
          for (const layer of layers) changed.delete(layer);
        }
      }
    }
    if (this.displayed !== next.code) this.emit({ type: 'scoreWritten', arrangements });
    this.preview(next.code);
    return result.data;
  }

  check(code: string) {
    const state = this.state;
    const issues = integrityIssues(code, state);
    if (issues.length) throw Error(issues.map(i => describeIntegrityIssue(i, true))
      .join(' ').replaceAll('writeScore', 'nova score write').replaceAll('editCode', '编辑 music.strudel'));
    const layers = layersByName(code);
    for (const [name, body] of Object.entries(layers)) {
      if (!Object.hasOwn(state.scoreTracks!, name) && !Object.hasOwn(state.baselineLayers!, name) && needsNotation(body))
        throw Error('新旋律和鼓请用 nova score write 写入。');
    }
    const replacesTracks = Object.keys(state.baselineLayers!).length > 0 || !!state.plan;
    if (!Object.keys(layers).length && (this.fresh || replacesTracks) && needsNotation(code))
      throw Error('新作请先用 nova score plan 交曲式，再用 nova score write 写入。');
    if (this.pending) throw Error('曲式还没有写入音乐，请用 nova score write 写谱。');
    const scoreSource = followingLayers(state.scoreSource, code).source;
    const { layerNotes, suggestions } = this.details?.code === code ? this.details : {};
    return { scoreSource, intent: state.intent, layerNotes, suggestions };
  }
}
