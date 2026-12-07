// What the piece's layers actually play, read from the code by querying it,
// so a voice written against existing layers is written against their real
// rhythm and pitches rather than against a guess from the source text.
//
// One cycle is one bar (score translation writes setcpm in bars per minute).
// The events come from services/strudel.ts soundingEvents(); everything here
// is pure so it can be tested without Strudel.

import { midi } from './score-readout';

export interface SoundingEvent {
  /** Onset and end, in cycles (bars) from the start. */
  begin: number;
  end: number;
  /** MIDI pitch of a pitched event. */
  midi?: number;
  /** Sound name of an unpitched (or any) event. */
  sound?: string;
  /** Loudness as written: gain × velocity × postgain (1 when unset). */
  level?: number;
}

/** Each layer's audible onsets, by layer name. */
export type SoundingLayers = Record<string, SoundingEvent[]>;

const EPS = 1e-4;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MAX_VIEW_CHARS = 9000;

export function pitchName(value: number): string {
  const rounded = Math.round(value);
  return `${NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

export const pitched = (events: SoundingEvent[]) => events.length > 0
  && events.filter(event => event.midi !== undefined).length * 2 > events.length;

const onGrid = (time: number, steps: number) => Math.abs(time * steps - Math.round(time * steps)) < EPS * steps;

/** The coarsest steps per beat (up to 8) that every onset falls on; 4, rounded, when none fits. */
function stepsPerBeat(events: SoundingEvent[], beats: number): { steps: number; exact: boolean } {
  for (const steps of [1, 2, 3, 4, 6, 8]) {
    if (events.every(event => onGrid(event.begin, beats * steps))) return { steps, exact: true };
  }
  return { steps: 4, exact: false };
}

/** One bar of a layer as a step grid: an onset as its pitch (or x), a held note as -, silence as . */
function barCells(events: SoundingEvent[], bar: number, beats: number, steps: number, withPitch: boolean): string {
  const total = beats * steps;
  const cells: string[] = Array.from({ length: total }, () => '.');
  for (const event of events) {
    const first = Math.round((event.begin - bar) * total);
    const last = Math.ceil((event.end - bar) * total - EPS);
    if (first >= total || last <= 0) continue;
    for (let step = Math.max(0, first + 1); step < Math.min(total, last); step++) if (cells[step] === '.') cells[step] = withPitch ? '-' : '.';
    if (first >= 0) {
      const label = withPitch && event.midi !== undefined ? pitchName(event.midi) : 'x';
      cells[first] = cells[first] === '.' || cells[first] === '-' ? label
        : withPitch && !cells[first].split('+').includes(label) ? `${cells[first]}+${label}` : cells[first];
    }
  }
  const groups: string[] = [];
  for (let beat = 0; beat < beats; beat++) {
    const group = cells.slice(beat * steps, (beat + 1) * steps);
    groups.push(withPitch ? group.join(' ') : group.join(''));
  }
  return groups.join(withPitch ? ' / ' : ' ');
}

/**
 * What every layer plays, bar by bar, as a step grid the composer can read
 * like its own drum grid: the existing groove to write a new voice against.
 */
export function describeSounding(layers: SoundingLayers, bars: number, beats: number, zh: boolean, from = 0): string | undefined {
  const lines: string[] = [];
  for (const [name, all] of Object.entries(layers)) {
    const events = all.filter(event => event.begin < bars - EPS && event.end > from + EPS);
    if (!events.length) continue;
    const withPitch = pitched(events);
    const { steps, exact } = stepsPerBeat(events, beats);
    lines.push(zh
      ? `${name}（${withPitch ? '有音高' : '无音高'}，每拍 ${steps} 格${exact ? '' : '，有些起音不在格上，取最近的格'}）`
      : `${name} (${withPitch ? 'pitched' : 'unpitched'}, ${steps} step${steps === 1 ? '' : 's'} per beat${exact ? '' : '; some onsets fall between steps and are shown at the nearest'})`);
    let previous: string | undefined;
    for (let bar = from; bar < bars; bar++) {
      const row = barCells(events, bar, beats, steps, withPitch);
      lines.push(`${String(bar + 1).padStart(3)}| ${row === previous ? '%' : row}`);
      previous = row;
    }
  }
  if (!lines.length) return undefined;
  let body = lines.join('\n');
  if (body.length > MAX_VIEW_CHARS) body = `${body.slice(0, MAX_VIEW_CHARS)}\n…`;
  const head = zh
    ? `现有音层逐小节实际发出的声音（由代码查询所得，每小节按拍分组；音名或 x 是起音，- 是延续，. 是无声，% 同上一小节）：`
    : `What the existing layers actually play, bar by bar (queried from the code, grouped by beat; a pitch or x is an onset, - a held note, . silence, % the same as the bar before):`;
  return `${head}\n${body}`;
}

/** The lowest pitch sounding at the start of each bar across the pitched layers, or null. */
export function lowestAtDownbeats(layers: SoundingLayers, bars: number): (string | null)[] {
  return Array.from({ length: bars }, (_, bar) => {
    let lowest: number | undefined;
    for (const events of Object.values(layers)) {
      if (!pitched(events)) continue;
      for (const event of events) {
        if (event.midi === undefined || event.begin > bar + EPS || event.end <= bar + EPS) continue;
        if (lowest === undefined || event.midi < lowest) lowest = event.midi;
      }
    }
    return lowest === undefined ? null : pitchName(lowest);
  });
}

/** The lower of two downbeat basses, bar by bar. */
export function mergeDownbeats(own: (string | null)[], other: (string | null)[]): (string | null)[] {
  return own.map((bass, index) => {
    const theirs = other[index];
    if (!bass) return theirs ?? null;
    if (!theirs) return bass;
    return midi(theirs) < midi(bass) ? theirs : bass;
  });
}

/** Where an onset sits in its beat: on the beat, the off-beat eighth, a sixteenth, or elsewhere. */
function position(time: number, beats: number): 'beat' | 'eighth' | 'sixteenth' | 'other' {
  if (onGrid(time, beats)) return 'beat';
  if (onGrid(time, beats * 2)) return 'eighth';
  if (onGrid(time, beats * 4)) return 'sixteenth';
  return 'other';
}

function positions(onsets: number[], beats: number) {
  const count = { beat: 0, eighth: 0, sixteenth: 0, other: 0 };
  for (const onset of onsets) count[position(onset, beats)]++;
  return count;
}

/**
 * Where a voice's onsets fall against the other layers: on the beat, the
 * off-beat or a sixteenth, and how many land together with each layer's
 * onsets. A fact for the composer to judge against its intent, not a verdict.
 */
export function describePlacement(
  voice: string,
  onsets: number[],
  others: SoundingLayers,
  beats: number,
  zh: boolean,
): string | undefined {
  if (!onsets.length) return undefined;
  const describe = (count: ReturnType<typeof positions>) => {
    const parts = zh
      ? [`拍点 ${count.beat}`, `八分反拍 ${count.eighth}`, `十六分位置 ${count.sixteenth}`, count.other ? `其他 ${count.other}` : '']
      : [`on the beat ${count.beat}`, `off-beat eighths ${count.eighth}`, `sixteenths ${count.sixteenth}`, count.other ? `elsewhere ${count.other}` : ''];
    return parts.filter(Boolean).join(zh ? '，' : ', ');
  };
  // The other layers are counted over the same whole bars the voice spans.
  const span = Math.floor(Math.max(...onsets) + EPS) + 1;
  const together = Object.entries(others).flatMap(([name, events]) => {
    const theirs = events.map(event => event.begin).filter(begin => begin < span - EPS);
    if (!theirs.length) return [];
    const shared = onsets.filter(onset => theirs.some(begin => Math.abs(begin - onset) < EPS)).length;
    const mix = describe(positions(theirs, beats));
    return [zh ? `${name}（${mix}）同时起音 ${shared}` : `${name} (${mix}): together ${shared}`];
  });
  const own = describe(positions(onsets, beats));
  return zh
    ? `${voice} 的 ${onsets.length} 个起音：${own}。${together.length ? `与其他音层同时起音：${together.join('；')}。` : ''}`
    : `${voice}'s ${onsets.length} onsets: ${own}.${together.length ? ` Onsets shared with other layers: ${together.join('; ')}.` : ''}`;
}
