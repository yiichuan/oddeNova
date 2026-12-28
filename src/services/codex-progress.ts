import type { CodexAudition } from '../../shared/codex-audition';
import { toolProgressFacts } from '../agent/router-progress';
import { parseScore } from '../agent/parser';
import { draftOperations } from '../agent/draft-operations';
import { changedPartNotes, draftChanges, type HummingWaveformEvent, type CodexActivity, type MusicStep, type ScoreEvent } from '../lib/codex-progress';
import type { ConversationRequest } from './llm';
import { t } from '../lib/i18n';
import { sampleSearchPlan, type RouterStage, type RouterProgress } from '../agent/progress';

type Progress =
  | HummingWaveformEvent
  | ScoreEvent
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'started'; threadId: string; turnId: string }
  | { type: 'text'; delta: string }
  | CodexActivity
  | { type: 'validating' };
type Candidate = Pick<ConversationRequest['current'], 'intent' | 'scoreSource'> & {
  audition?: CodexAudition;
  layerNotes?: Record<string, string>;
  suggestions?: string[];
  type: 'candidate';
  changed: boolean;
  answer: string;
  code: string;
  token: string;
};
type Base = { code: string; revisionId: string | null };
export function createProgress(request: Pick<ConversationRequest, 'onProgress'>, base: Base, delegated: boolean, auditionOnly: boolean, zh: boolean) {
  let previous = base.code;
  const arrangementStage = () => previous.trim() ? 'adjusting' : 'composition';
  let repairing = false;
  let validatedCode: string | undefined;
  let finalValidation = false;
  const reportValidation = (action: 'validate' | 'validate final draft', ok: boolean) => {
    const facts = toolProgressFacts(action, {}, { ok });
    if (facts) request.onProgress?.({ kind: 'session_progress', entry: { kind: 'tool', facts } });
  };
  let phase: RouterStage = auditionOnly ? 'search' : base.code.trim() ? 'analysis' : 'structure';
  let searches = 0;
  let mixing = false;
  let plannedSampleSearch = false;
  let scoreReadReported = false;
  let audition = 0;
  const send: NonNullable<ConversationRequest['onProgress']> = event => request.onProgress?.(event);
  // Catalog lookups can finish while the main thread is still rendering.
  let foreground: RouterStage = phase;
  let visible: RouterStage | undefined;
  const stage = (value: RouterStage) => {
    foreground = value;
    const next = value !== phase ? value : mixing ? 'mixing' : searches ? 'search' : phase;
    if (next !== visible) send({ kind: 'router_stage', stage: next });
    visible = next;
  };
  return (event: Progress | Candidate) => {
    if (event.type === 'candidate') {
      // The host emits a changed candidate only after checking the final draft.
      // Reusing an explicit validation of the same code is not another check.
      if (finalValidation && event.changed && event.code !== validatedCode) reportValidation('validate final draft', true);
      if (delegated || !event.changed || !event.layerNotes || audition) return;
      const notes = changedPartNotes(base.code, event.code, event.layerNotes);
      if (notes.length) send({ kind: 'session_progress', entry: {
        kind: 'operation', codexToolAction: 'nova-arrange', facts: { layerNotes: notes },
      } });
      return;
    }

    // Deltas have no phase and may be commentary. Publish the classified
    // message only, keeping delivery text out of the draft and repair stages.
    if (event.type === 'text') return;
    if (event.type === 'hummingWaveform') {
      send({ kind: 'humming_waveform', takes: event.takes });
      return;
    }
    if (event.type === 'form') {
      phase = 'scoring';
      const { durationMs } = event;
      const formBars = event.form.at(-1)?.to;
      const summary = event.summary || event.form.map(s => s.name).join(' → ');
      const sentences = [event.rationale, ...event.form.map(section => section.about)]
        .map(text => text?.trim()).filter((text): text is string => !!text && text !== summary);
      const detail = [...new Set(sentences)].map(text => /[.!?。！？]$/.test(text) ? text : text + (zh ? '。' : '.'))
        .join(zh ? '' : ' ');
      const entry: RouterProgress = {
        kind: 'strategy', title: t('reasoningTitle', zh ? 'zh' : 'en'), studio: true, showForm: event.form.length > 1,
        formBars, bpm: event.bpm, durationMs, detail: detail || summary, summary,
      };
      if (delegated) {
        const musicalDecisions = { rationale: event.rationale, form: event.form, chords: event.chords };
        request.onProgress?.({ kind: 'session_progress', entry: {
          kind: 'strategy', durationMs, facts: { summary, musicalDecisions, bpm: event.bpm, bars: formBars }, fallback: entry,
        } });
      } else send({ kind: 'router_progress', entry });
      stage(phase);
      return;
    }
    if (event.type === 'scoreRead' || event.type === 'scoreWritten') {
      const read = event.type === 'scoreRead';
      if (read && (!previous.trim() || scoreReadReported)) return;
      scoreReadReported = read;
      if (!read) {
        phase = arrangementStage();
        repairing = false;
      }
      stage(phase);
      if (read) {
        const { bpm, layers } = parseScore(previous);
        send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
          action: 'inspect score versions', currentScore: { bpm, layers: layers.map(layer => layer.name) },
        } } });
      }
      return;
    }
    if (event.type === 'draft') {
      if (event.code !== previous) scoreReadReported = false;
      phase = arrangementStage();
      stage(repairing ? 'repair' : phase);
      send({ kind: 'code_draft', draft: { code: event.code, baseline: previous || undefined, phase: repairing ? 'repair' : 'writing' } });
      if (!audition) {
        const operations = event.operations ?? draftOperations(previous, event.code);
        for (const facts of operations) send({ kind: 'session_progress', entry: { kind: 'operation', facts } });
      } else {
        const changes = draftChanges(previous, event.code, zh);
        if (changes.length) send({ kind: 'session_progress', entry: {
          kind: 'operation', codexToolAction: 'nova-review-diff', codexDetail: changes.join('\n'),
          facts: { auditionId: audition, draftChanges: changes },
        } });
      }
      previous = event.code;
      if (!previous.trim()) repairing = false;
      return;
    }
    if (event.type === 'feedback') {
      if (audition && event.auditionId === audition) send({ kind: 'session_progress', entry: {
        kind: 'operation', codexToolAction: 'nova-review-feedback',
        facts: { auditionId: audition, observation: event.observation, decision: event.decision },
      } });
      return;
    }
    if (event.type === 'validating') {
      finalValidation = true;
      stage('validation');
      return;
    }
    if (event.type === 'started') {
      stage(phase);
      return;
    }
    if (event.type === 'commentary') return;
    if (event.type === 'activity') {
      // A command can contain a whole shell script. The score and audio
      // services report actual writes and renders independently.
      // Activity metrics count all catalog calls, including guide and picker polling.
      const delta = event.stage === 'started' ? 1 : -1;
      if (event.kind === 'music mix') mixing = delta > 0;
      else if (event.kind === 'samples resolve' || event.kind === 'samples details' || event.kind === 'samples search'
        || (event.sampleSearch && !event.kind?.startsWith('samples '))) searches = Math.max(0, searches + delta);
      else return;
      stage(foreground);
      return;
    }
    const { action } = event;
    // Writes and edits are described from the draft's musical differences.
    if (action === 'score' || action === 'edit') {
      if (event.started) {
        phase = arrangementStage();
        stage(repairing ? 'repair' : phase);
      }
      return;
    }
    if (action === 'validate') {
      if (event.started) stage('validation');
      else {
        repairing = false;
        validatedCode = previous;
        stage(phase);
        reportValidation('validate', true);
      }
      return;
    }
    if (action === 'piece' || action === 'inspect') {
      stage(event.started ? 'analysis' : phase);
      if (!event.started && (event.observation?.trim() || event.ranges?.length || event.tracks !== undefined || event.view)) {
        send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
          action: 'read the piece', view: event.view, ranges: event.ranges, observation: event.observation,
          tracks: event.tracks, loopSeconds: event.seconds,
        } } });
      }
      return;
    }
    if (action === 'web' || action === 'webpage') {
      stage(event.started ? action : phase);
      if (!event.started) {
        const url = action === 'webpage' && event.purpose && /^https?:\/\//i.test(event.purpose) ? event.purpose : undefined;
        send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
          action: action === 'web' ? 'search the web' : 'read a web page', phase: 'finished', observation: event.observation,
          query: action === 'web' ? event.purpose : undefined, sources: url ? [{ url }] : undefined,
        } } });
      }
      return;
    }
    // Ignore retired events from older services.
    if (!['samples', 'style', 'listen', 'failed'].includes(action)) return;
    if (action === 'samples' && event.started) {
      if (delegated && !plannedSampleSearch) {
        plannedSampleSearch = true;
        send({ kind: 'session_progress', entry: {
          ...sampleSearchPlan(event.sampleQueries), immediate: true,
        } });
      }
      return;
    }
    if (action === 'failed' && event.failedAction === 'validate') {
      validatedCode = undefined;
      reportValidation('validate', false);
    }
    if (action === 'failed' && event.repair) {
      repairing = !!previous.trim();
      if (!repairing) phase = 'composition';
    }
    if (event.started) {
      stage(action === 'listen' ? 'preview' : 'analysis');
      return;
    }
    if (action === 'listen' && event.auditionId) phase = 'analysis';
    if (action === 'samples') {
      send({ kind: 'session_progress', entry: {
        kind: 'tool', codexToolAction: 'searchSamples',
        facts: { action: 'searchSamples', phase: 'finished', queries: event.sampleQueries, searchEvidence: event.sampleDescriptions ?? [] },
      } });
      return;
    }
    if (action === 'style') {
      send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
        action: 'styleGuide', phase: 'finished', observation: event.purpose,
      } } });
      return;
    }
    stage(repairing ? 'repair' : phase);
    if (action === 'listen') {
      if (event.auditionId) audition = event.auditionId;
      send({ kind: 'session_progress', entry: {
        kind: 'tool', codexToolAction: event.auditionId ? 'nova-review-clip' : 'nova-listen',
        facts: { action: 'prepare listening excerpt', phase: 'finished', startSeconds: event.start,
          durationSeconds: event.seconds, purpose: event.purpose, auditionId: event.auditionId, replayOf: event.replayOf },
      } });
    }
  };
}
