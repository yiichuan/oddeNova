// Warnings about how a line is performed, read from the events a track plays:
// melodies cut into separate dots, and swing that only shifts a line later.
// These sound mechanical without being errors, so validate reports them for
// the model to fix or keep on purpose.

export interface PlayedNote {
  /** Onset in cycles. */
  begin: number;
  /** Sounding length in cycles after clip/legato. */
  length: number;
  /** Release tail in seconds. */
  release: number;
}

/** Below this median share of the time to the next note, a line sounds like separate dots. */
export const STACCATO_RATIO = 0.5;
const MIN_PAIRS = 4;
const EPSILON = 1e-6;

/**
 * Median share of the time from one onset to the next that a pitched line
 * actually sounds, release tail included; notes starting together count once,
 * by the longest. Undefined when the line has too few successive notes to judge.
 */
export function articulationRatio(notes: PlayedNote[], cps: number): number | undefined {
  const byOnset = new Map<number, number>();
  for (const note of notes) {
    const key = Math.round(note.begin / EPSILON) * EPSILON;
    const sounding = note.length + Math.max(0, note.release) * cps;
    byOnset.set(key, Math.max(byOnset.get(key) ?? 0, sounding));
  }
  const onsets = [...byOnset.entries()].sort((a, b) => a[0] - b[0]);
  const ratios: number[] = [];
  for (let index = 0; index + 1 < onsets.length; index++) {
    const gap = onsets[index + 1][0] - onsets[index][0];
    if (gap > EPSILON) ratios.push(Math.min(1, onsets[index][1] / gap));
  }
  if (ratios.length < MIN_PAIRS) return undefined;
  ratios.sort((a, b) => a - b);
  const middle = Math.floor(ratios.length / 2);
  return ratios.length % 2 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2;
}

/** The slice count of the first `swingBy(x, n)` or `swing(n)` in a chain, if any. */
export function swingSlices(source: string): number | undefined {
  const match = /\.\s*swingBy\s*\(\s*[^,()]+,\s*(\d+(?:\.\d+)?)\s*\)/.exec(source)
    ?? /\.\s*swing\s*\(\s*(\d+(?:\.\d+)?)\s*\)/.exec(source);
  const slices = match ? Number(match[1]) : NaN;
  return Number.isFinite(slices) && slices > 0 ? slices : undefined;
}

/**
 * Whether swing over `slices` leaves a line unchanged in feel: every onset sits
 * in the same half of its slice, so swing either moves none of them or moves
 * all of them by the same amount.
 */
export function swingIsFlat(onsets: number[], slices: number): boolean {
  const unique = [...new Set(onsets.map(onset => Math.round(onset / EPSILON) * EPSILON))];
  if (unique.length < MIN_PAIRS) return false;
  const halves = new Set(unique.map(onset => {
    const position = (onset * slices) % 1;
    return position >= 0.5 - EPSILON ? 'late' : 'early';
  }));
  return halves.size === 1;
}

export function staccatoWarning(track: string, ratio: number, zh: boolean): string {
  const percent = Math.round(ratio * 100);
  return zh
    ? `@layer ${track}: 音平均只响到下一个音之前的 ${percent}%，旋律或琶音会一颗一颗地断开。要连贯，用 @N 写长音、把休止留到句与句之间，或加 .legato(1)；有意的断奏可以保留（strudelDocs: phrasing-articulation）。`
    : `@layer ${track}: notes sound for only ${percent}% of the time to the next note on average, so a melody or arpeggio breaks into separate dots. To connect it, lengthen notes with @N, keep rests between phrases, or add .legato(1); deliberate staccato can stay (strudelDocs: phrasing-articulation).`;
}

export function flatSwingWarning(track: string, slices: number, zh: boolean): string {
  return zh
    ? `@layer ${track}: 所有音都落在每 1/${slices} cycle 的同一半，swing 只会把它们整体推后（或完全不动），听不出长短交替。线条里要同时有正拍和反拍的音；十六分格的律动用 swingBy(x, 8)（strudelDocs: phrasing-articulation）。`
    : `@layer ${track}: every onset sits in the same half of each 1/${slices} cycle, so swing only shifts them all (or none), with no long-short feel. The line needs notes on both on- and off-beats; for a sixteenth-note groove use swingBy(x, 8) (strudelDocs: phrasing-articulation).`;
}
