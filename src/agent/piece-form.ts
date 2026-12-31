// The composer's plan, as kept beside a version of the code: the sections with
// their bars, the lead voice and the motif's placements. It is stored on the
// turn's assistant message (ChatMessage.intent), never in the code, so the
// reader sees only music. Router reads it back when the user asks about the
// piece. It states intent, so a reader checks it against what the code plays.

import type { ScorePlan } from './score-plan.js';

export interface FormSection {
  name: string;
  /** First and last bar, counted from 1. */
  from: number;
  to: number;
  about?: string;
}

export interface PieceIntent {
  form: FormSection[];
  lead?: string;
  motif?: { voice: string; bars: number[]; about?: string };
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What a score plan says about the piece's form, lead and motif. */
export function pieceIntent(plan: ScorePlan): PieceIntent {
  const form: FormSection[] = [];
  let bar = 1;
  for (const section of plan.sections) {
    const about = section.about ?? section.note;
    form.push({ name: oneLine(section.name), from: bar, to: bar + section.bars - 1, ...(about && { about: oneLine(about) }) });
    bar += section.bars;
  }
  const motif = plan.motifPlacement;
  return {
    form,
    ...(plan.melody && { lead: plan.melody.voice }),
    ...(motif && { motif: { voice: motif.voice, bars: [...motif.bars], ...(motif.about && { about: oneLine(motif.about) }) } }),
  };
}

/** Whether a stored value is a PieceIntent; anything else is dropped. */
export function isPieceIntent(value: unknown): value is PieceIntent {
  if (typeof value !== 'object' || value === null) return false;
  const intent = value as Record<string, unknown>;
  const section = (entry: unknown) => typeof entry === 'object' && entry !== null
    && typeof (entry as FormSection).name === 'string'
    && Number.isFinite((entry as FormSection).from) && Number.isFinite((entry as FormSection).to)
    && ((entry as FormSection).about === undefined || typeof (entry as FormSection).about === 'string');
  if (!Array.isArray(intent.form) || !intent.form.every(section)) return false;
  if (intent.lead !== undefined && typeof intent.lead !== 'string') return false;
  if (intent.motif !== undefined) {
    const motif = intent.motif as Record<string, unknown>;
    if (typeof motif !== 'object' || motif === null || typeof motif.voice !== 'string'
      || !Array.isArray(motif.bars) || !motif.bars.every(Number.isFinite)
      || (motif.about !== undefined && typeof motif.about !== 'string')) return false;
  }
  return true;
}
