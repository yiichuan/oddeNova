// Tonality checks for a translated score (writeScore warnings). They compare
// the notes with the key the score declares (K:) and, when a plan comes with
// it, with the planned chords — the same facts a teacher marks on a student's
// exercise. They do not judge taste: an intended blue note is kept, and the
// warning says so.
//
// A tone outside the chord is how a line creates tension, and a step is how
// the ear hears that tension as leaning toward somewhere: a suspension is held
// over from the note before, an appoggiatura or passing note moves on by step.
// Only a tone with no step on either side sounds like a wrong note rather than
// an embellishment, so only that is reported.

import type { ScoreNote } from './abc-score';
import { midi } from './score-readout';
import { chordTones, harmonyCells, pitchClass, type ScorePlan } from './score-plan';

export interface TonalityInput {
  bars: number;
  pickup: boolean;
  meter: { beats: number; unit: number };
  notes: ScoreNote[];
}

const LISTED = 8;
const EPSILON = 1e-6;

const isWhole = (value: number) => Math.abs(value - Math.round(value)) < EPSILON;

/** The chord symbol sounding at a point in the piece, from the plan's grid; null where none is planned. */
function chordLookup(plan: ScorePlan | undefined, input: TonalityInput) {
  if (!plan?.harmony) return () => undefined;
  const cells = harmonyCells(plan.harmony);
  const offset = cells.length === input.bars ? 0 : input.pickup && cells.length === input.bars - 1 ? 1 : undefined;
  // A grid that does not match the score is reported by checkPlan; chords are not guessed then.
  if (offset === undefined) return () => undefined;
  return (at: number): { symbol: string; tones: Set<number> } | undefined => {
    const bar = Math.floor(at + EPSILON);
    const cell = cells[bar - offset];
    if (!cell) return undefined;
    const chords = cell.split(/\s+/).filter(Boolean);
    const index = Math.min(chords.length - 1, Math.floor((at - bar) * chords.length + EPSILON));
    const symbol = chords[index];
    if (symbol === '-' || /^n\.?c\.?$/i.test(symbol)) return undefined;
    const tones = chordTones(symbol);
    return tones && { symbol, tones };
  };
}

function list(items: string[], zh: boolean): string {
  const shown = items.slice(0, LISTED).join(zh ? '；' : '; ');
  const more = items.length - LISTED;
  return more > 0 ? (zh ? `${shown}；另有 ${more} 处` : `${shown}; and ${more} more`) : shown;
}

/** Whether a pitch is held over from, or a step away from, a note of the event before or after it. */
function connectedByStep(pitch: string, before: ScoreNote | undefined, after: ScoreNote | undefined): boolean {
  const own = midi(pitch);
  return [before, after].some(note => note?.pitches.some(other => Math.abs(midi(other) - own) <= 2));
}

/**
 * Notes outside the key that the plan's chord does not explain, and long notes
 * on strong beats outside the planned chord that no step ties to the notes
 * around them.
 */
export function checkTonality(input: TonalityInput, plan: ScorePlan | undefined, zh: boolean): string[] {
  const { beats, unit } = input.meter;
  const compound = unit === 8 && beats % 3 === 0 && beats > 3;
  const beatsPerBar = compound ? beats / 3 : beats;
  const beat = 1 / beatsPerBar;
  const chordAt = chordLookup(plan, input);
  const outOfKey: string[] = [];
  const strongClashes: string[] = [];

  const byVoice = new Map<string, ScoreNote[]>();
  for (const note of [...input.notes].sort((a, b) => a.at - b.at)) {
    if (note.pitches.length) byVoice.set(note.voice, [...(byVoice.get(note.voice) ?? []), note]);
  }
  const neighbours = (note: ScoreNote) => {
    const line = byVoice.get(note.voice) ?? [];
    const index = line.indexOf(note);
    return [line[index - 1], line[index + 1]] as const;
  };

  for (const note of [...input.notes].sort((a, b) => a.at - b.at)) {
    const bar = Math.floor(note.at + EPSILON) + 1;
    const inBar = note.at - (bar - 1);
    const onBeat = isWhole(inBar / beat);
    const strong = isWhole(inBar) || (beatsPerBar >= 4 && beatsPerBar % 2 === 0 && Math.abs(inBar - 0.5) < EPSILON);
    const long = note.length >= beat - EPSILON;
    const chord = chordAt(note.at);
    for (const pitch of note.pitches) {
      const pc = pitchClass(pitch)!;
      // A short chromatic note between beats is a passing or neighbour note.
      if (note.scale.length && !note.scale.includes(pc) && !chord?.tones.has(pc) && (onBeat || long)) {
        outOfKey.push(`${note.voice} ${bar}: ${pitch}`);
      }
      if (chord && strong && long && !chord.tones.has(pc) && !connectedByStep(pitch, ...neighbours(note))) {
        strongClashes.push(`${note.voice} ${bar}: ${chord.symbol} / ${pitch}`);
      }
    }
  }

  const warnings: string[] = [];
  if (outOfKey.length) {
    warnings.push(zh
      ? `这些音不在调号（K:）的调内，也不属于该处计划的和弦（声部 小节: 音）：${list(outOfKey, zh)}。借用和弦或转调写进 plan.harmony 或用 [K:] 换调；有意的调外色彩可以保留，否则改成调内音。`
      : `These notes are outside the key (K:) and not in the chord planned there (voice bar: note): ${list(outOfKey, zh)}. Write a borrowed chord or modulation into plan.harmony or change key with [K:]; keep an intended outside colour, otherwise move the note into the key.`);
  }
  if (strongClashes.length) {
    warnings.push(zh
      ? `以下强拍长音不属于计划和弦，且与前后音无级进连接，听感上是错音而非装饰（声部 小节: 和弦 / 音）：${list(strongClashes, zh)}。由前一音延续或级进解决到和弦音，即成为挂留或倚音；否则是音写错，或计划和弦需更改。`
      : `These long strong-beat notes are outside the planned chord with no stepwise connection to adjacent notes, so they are heard as wrong notes, not embellishments (voice bar: chord / note): ${list(strongClashes, zh)}. Held over from the previous note or resolved by step to a chord tone, such a note becomes a suspension or appoggiatura; otherwise the note or the planned chord is wrong.`);
  }
  return warnings;
}
