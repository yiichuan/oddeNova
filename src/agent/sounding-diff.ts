// What an edit changed in what the piece plays, bar by bar.
//
// Before and after are read from the code by querying it (groove.ts), so the
// comparison holds for any layer, written from the score or by hand. Bars that
// moved as a block (a prelude inserted before them, bars deleted) are lined up
// first, so the report names only the bars whose sound actually differs: the
// place where a re-copied voice slipped an octave, or a time-dependent
// transform now lands on different bars.

import { pitchName, type SoundingEvent, type SoundingLayers } from './groove';
import { barContents, type ScoreNoteLike } from './score-readout';

const EPS = 1e-4;
const MAX_LINES = 40;
/**
 * The smallest change in an onset's loudness (gain × velocity) reported. A
 * score performed again over a longer phrase nudges its levels by a few
 * hundredths, which no one hears.
 */
const LOUDNESS_STEP = 0.05;

interface BarView {
  /** Onsets, pitches and lengths: what the bar plays, apart from loudness. */
  notes: string;
  /** Every onset's loudness, in the order of notes. */
  levels: number[];
  /** Whether anything sounds or is held in the bar. */
  sounding: boolean;
}

const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

function label(event: SoundingEvent): string {
  return event.midi !== undefined ? pitchName(event.midi) : event.sound ?? 'x';
}

/** Every bar of a layer: what starts in it, and what is still sounding from the bar before. */
function barViews(events: SoundingEvent[], bars: number): BarView[] {
  return Array.from({ length: bars }, (_, bar) => {
    const inBar = events.filter(event => event.begin < bar + 1 - EPS && event.end > bar + EPS);
    const parts = inBar
      .map(event => ({
        key: `${event.begin < bar - EPS ? '~' : round(event.begin - bar)}:${label(event)}:${round(Math.min(event.end, bar + 1) - Math.max(event.begin, bar))}`,
        level: round(event.level ?? 1, 2),
      }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return {
      notes: parts.map(part => part.key).join(' '),
      levels: parts.map(part => part.level),
      sounding: parts.length > 0,
    };
  });
}

/** A layer's events as notes the readout can lay out: onsets sharing a start and end make one chord. */
function asNotes(events: SoundingEvent[]): ScoreNoteLike[] {
  const chords = new Map<string, ScoreNoteLike>();
  for (const event of [...events].sort((a, b) => a.begin - b.begin)) {
    const key = `${round(event.begin)}:${round(event.end)}`;
    const chord = chords.get(key);
    if (chord) chord.pitches.push(label(event));
    else chords.set(key, { at: event.begin, length: event.end - event.begin, pitches: [label(event)] });
  }
  return [...chords.values()];
}

/** The block shift (in bars) that lines up the most sounding bars of the layers both versions have. */
function bestShift(before: Record<string, BarView[]>, after: Record<string, BarView[]>, barsBefore: number, barsAfter: number): number {
  const layers = Object.keys(before).filter(name => name in after);
  let best = 0;
  let bestScore = -1;
  for (let shift = -(barsBefore - 1); shift <= barsAfter - 1; shift++) {
    let score = 0;
    for (const name of layers) {
      for (let bar = 0; bar < barsBefore; bar++) {
        const moved = bar + shift;
        if (moved < 0 || moved >= barsAfter) continue;
        if (before[name][bar].sounding && before[name][bar].notes === after[name][moved].notes) score++;
      }
    }
    const better = score > bestScore || (score === bestScore && Math.abs(shift) < Math.abs(best));
    if (better) { best = shift; bestScore = score; }
  }
  return bestScore > 0 ? best : 0;
}

const span = (from: number, to: number, zh: boolean) => (from === to
  ? (zh ? `第 ${from} 小节` : `bar ${from}`)
  : (zh ? `第 ${from}–${to} 小节` : `bars ${from}–${to}`));

/** Consecutive bar numbers as spans: [1, 2, 3, 7] → "1–3", "7". */
function spans(numbers: number[], zh: boolean): string[] {
  const result: string[] = [];
  let start: number | undefined;
  let previous: number | undefined;
  for (const number of [...numbers, Infinity]) {
    if (start !== undefined && number !== previous! + 1) {
      result.push(span(start, previous!, zh));
      start = undefined;
    }
    if (number === Infinity) break;
    start ??= number;
    previous = number;
  }
  return result;
}

/**
 * The bars whose sound an edit changed, after lining up bars that moved as a
 * block. Undefined when nothing could be compared (no earlier code).
 */
export function describeSoundingChanges(
  before: SoundingLayers,
  after: SoundingLayers,
  barsBefore: number,
  barsAfter: number,
  beats: number,
  zh: boolean,
): string | undefined {
  const audible = (layers: SoundingLayers) => Object.fromEntries(Object.entries(layers).filter(([, events]) => events.length));
  const was = audible(before);
  const now = audible(after);
  if (!Object.keys(was).length) return undefined;
  const viewsBefore = Object.fromEntries(Object.entries(was).map(([name, events]) => [name, barViews(events, barsBefore)]));
  const viewsAfter = Object.fromEntries(Object.entries(now).map(([name, events]) => [name, barViews(events, barsAfter)]));
  const shift = bestShift(viewsBefore, viewsAfter, barsBefore, barsAfter);

  const lines: string[] = [];
  if (shift) {
    const first = Math.max(1, 1 - shift);
    const last = Math.min(barsBefore, barsAfter - shift);
    lines.push(zh
      ? `旧${span(first, last, true)}整体${shift > 0 ? '后移' : '前移'} ${Math.abs(shift)} 小节，对应新${span(first + shift, last + shift, true)}。`
      : `Old ${span(first, last, false)} moved ${shift > 0 ? 'later' : 'earlier'} by ${Math.abs(shift)} bar${Math.abs(shift) === 1 ? '' : 's'}, now ${span(first + shift, last + shift, false)}.`);
  }
  const newBars = Array.from({ length: barsAfter }, (_, bar) => bar + 1).filter(bar => bar - shift < 1 || bar - shift > barsBefore);
  if (newBars.length) lines.push(zh ? `新增：${spans(newBars, true).join('、')}。` : `Added: ${spans(newBars, false).join(', ')}.`);
  const goneBars = Array.from({ length: barsBefore }, (_, bar) => bar + 1).filter(bar => bar + shift < 1 || bar + shift > barsAfter);
  if (goneBars.length) lines.push(zh ? `删去：旧${spans(goneBars, true).join('、')}。` : `Removed: old ${spans(goneBars, false).join(', ')}.`);
  for (const name of Object.keys(now)) if (!(name in was)) lines.push(zh ? `新声部 ${name}。` : `New layer ${name}.`);
  for (const name of Object.keys(was)) if (!(name in now)) lines.push(zh ? `声部 ${name} 不再发声。` : `Layer ${name} no longer sounds.`);

  const changed: string[] = [];
  for (const name of Object.keys(was).filter(layer => layer in now)) {
    const perBar = beats;
    const oldBars = barContents(asNotes(was[name]), barsBefore, perBar);
    const newBarsText = barContents(asNotes(now[name]), barsAfter, perBar);
    for (let bar = 0; bar < barsBefore; bar++) {
      const moved = bar + shift;
      if (moved < 0 || moved >= barsAfter) continue;
      const a = viewsBefore[name][bar];
      const b = viewsAfter[name][moved];
      if (a.notes === b.notes && a.levels.every((level, index) => Math.abs(level - b.levels[index]) < LOUDNESS_STEP)) continue;
      const where = shift
        ? (zh ? `旧第 ${bar + 1} → 新第 ${moved + 1} 小节` : `old bar ${bar + 1} → new bar ${moved + 1}`)
        : (zh ? `第 ${bar + 1} 小节` : `bar ${bar + 1}`);
      changed.push(a.notes === b.notes
        ? (zh ? `${name} ${where}：音不变，力度不同` : `${name} ${where}: same notes, different loudness`)
        : `${name} ${where}: ${oldBars[bar]} → ${newBarsText[moved]}`);
    }
  }
  if (changed.length) {
    lines.push(zh ? `变化的小节（${changed.length}）：` : `Bars that changed (${changed.length}):`);
    lines.push(...changed.slice(0, MAX_LINES).map(line => `- ${line}`));
    if (changed.length > MAX_LINES) lines.push(zh ? `……另有 ${changed.length - MAX_LINES} 处未列出。` : `…and ${changed.length - MAX_LINES} more.`);
  } else if (Object.keys(was).some(name => name in now)) {
    const barsMoved = shift || newBars.length || goneBars.length;
    const layersChanged = Object.keys(now).some(name => !(name in was)) || Object.keys(was).some(name => !(name in now));
    lines.push(zh
      ? (barsMoved ? '其余小节的声音与改前相同。' : layersChanged ? '原有音层的声音与改前相同。' : '改前改后实际发出的声音没有变化。')
      : (barsMoved ? 'Every other bar sounds as before.' : layersChanged ? 'The layers that were there sound as before.' : 'What plays is unchanged.'));
  }
  return lines.join('\n');
}
