// What a translated score plays, read back to the composer (writeScore's
// `readout`). It is the same score in the terms a musician listens in: each
// voice bar by bar as pitch names with their octave and lengths in beats, and
// the shape of the line that carries the tune — its range, its high point and
// how often it returns there, where it ends and its widest leaps. Reading it is
// how the composer checks that the notes written are the notes meant; it
// reports facts and judges nothing.

import { layerName, type ScoreNote } from './abc-score.js';

export interface ReadoutInput {
  bars: number;
  meter: { beats: number; unit: number };
  notes: ScoreNote[];
}

const EPSILON = 1e-6;
/** Leaps wider than a perfect fifth are listed; a fifth or less is ordinary melodic motion. */
const WIDE_LEAP = 7;
const LISTED_LEAPS = 4;
const MAX_LINES = 160;

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function midi(pitch: string): number {
  const match = pitch.match(/^([A-G])(#|b)?(-?\d+)$/);
  if (!match) return NaN;
  return (Number(match[3]) + 1) * 12 + LETTER[match[1]] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0);
}

const FRACTIONS: [number, string][] = [[0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾']];

/** A length in beats as a musician would say it: 1, ½, 1½, ⅓, 2¾… */
function beats(value: number): string {
  const whole = Math.floor(value + EPSILON);
  const rest = value - whole;
  if (rest < EPSILON) return String(whole);
  const fraction = FRACTIONS.find(([amount]) => Math.abs(amount - rest) < 0.01)?.[1];
  if (!fraction) return String(Math.round(value * 100) / 100);
  return whole ? `${whole}${fraction}` : fraction;
}

const UNIT_NAME: Record<number, [string, string]> = {
  1: ['全音符', 'whole notes'], 2: ['二分音符', 'half notes'], 4: ['四分音符', 'quarter notes'],
  8: ['八分音符', 'eighth notes'], 16: ['十六分音符', 'sixteenth notes'],
};

function event(pitches: string[], length: number): string {
  const sound = pitches.length > 1 ? `[${pitches.join(' ')}]` : pitches[0];
  return Math.abs(length - 1) < EPSILON ? sound : `${sound}:${beats(length)}`;
}

/** The parts of a note the bar view reads. */
export type ScoreNoteLike = Pick<ScoreNote, 'at' | 'length' | 'pitches'>;

/** What one voice plays in each bar: each note where it starts, rests where nothing sounds. */
export function barContents(notes: ScoreNoteLike[], bars: number, perBar: number): string[] {
  const contents: string[] = [];
  let soundingUntil = 0;
  for (let bar = 0; bar < bars; bar++) {
    const items: string[] = [];
    let cursor = Math.max(bar, Math.min(soundingUntil, bar + 1));
    if (cursor > bar + EPSILON) items.push('~');
    for (const note of notes.filter(n => n.at >= bar - EPSILON && n.at < bar + 1 - EPSILON)) {
      if (note.at - cursor > EPSILON) items.push(`z:${beats((note.at - cursor) * perBar)}`.replace(/:1$/, ''));
      items.push(event(note.pitches, note.length * perBar));
      cursor = Math.max(cursor, note.at + note.length);
      soundingUntil = Math.max(soundingUntil, note.at + note.length);
    }
    if (bar + 1 - cursor > EPSILON) items.push(`z:${beats((bar + 1 - cursor) * perBar)}`.replace(/:1$/, ''));
    contents.push(items.join(' ') || 'z');
  }
  return contents;
}

function barLines(contents: string[]): string[] {
  return contents.map((content, index) =>
    `${String(index + 1).padStart(3)}| ${index > 0 && content === contents[index - 1] ? '%' : content}`);
}

function sounding(input: ReadoutInput, voice: string): ScoreNote[] {
  return input.notes.filter(note => note.voice === voice && note.pitches.length).sort((a, b) => a.at - b.at);
}

/**
 * Each voice's bars in the readout's terms, keyed by the voice's layer name:
 * what a voice plays, bar by bar, to compare one version with the next.
 */
export function voiceBars(input: ReadoutInput, name: (voice: string) => string = voice => voice): Record<string, string[]> {
  const voices = [...new Set(input.notes.map(note => note.voice))];
  return Object.fromEntries(voices.map(voice => [name(voice), barContents(sounding(input, voice), input.bars, input.meter.beats)]));
}

const lowest = (pitches: string[]) => pitches.reduce((a, b) => (midi(b) < midi(a) ? b : a));
const highest = (pitches: string[]) => pitches.reduce((a, b) => (midi(b) > midi(a) ? b : a));
const barOf = (note: ScoreNote) => Math.floor(note.at + EPSILON) + 1;

/** A voice's range and where it ends, with what else is said about it in between. */
function compass(voice: string, notes: ScoreNote[], zh: boolean, middle = ''): string {
  const all = notes.flatMap(note => note.pitches);
  const last = notes[notes.length - 1];
  const ending = last.pitches.length > 1 ? `[${last.pitches.join(' ')}]` : last.pitches[0];
  return zh
    ? `${voice}：音域 ${lowest(all)}–${highest(all)}，${middle}结束在 ${ending}（第 ${barOf(last)} 小节）`
    : `${voice}: range ${lowest(all)}–${highest(all)}, ${middle}ends on ${ending} (bar ${barOf(last)})`;
}

/** The shape of a line heard as a line, read from the top note of each event. */
function shape(voice: string, notes: ScoreNote[], zh: boolean): string {
  const tops = notes.map(note => highest(note.pitches));
  const high = highest(tops);
  const atHigh = notes.filter((_, index) => midi(tops[index]) === midi(high));
  const highBars = [...new Set(atHigh.map(barOf))];
  const leaps: string[] = [];
  for (let i = 1; i < notes.length; i++) {
    const size = midi(tops[i]) - midi(tops[i - 1]);
    if (Math.abs(size) <= WIDE_LEAP) continue;
    leaps.push(zh
      ? `第 ${barOf(notes[i])} 小节 ${tops[i - 1]}→${tops[i]}（${size > 0 ? '上' : '下'}行 ${Math.abs(size)} 个半音）`
      : `bar ${barOf(notes[i])} ${tops[i - 1]}→${tops[i]} (${size > 0 ? 'up' : 'down'} ${Math.abs(size)} semitones)`);
  }
  const shownLeaps = leaps.slice(0, LISTED_LEAPS).join(zh ? '；' : '; ')
    + (leaps.length > LISTED_LEAPS ? (zh ? `；另有 ${leaps.length - LISTED_LEAPS} 处` : `; and ${leaps.length - LISTED_LEAPS} more`) : '');
  const middle = zh
    ? `最高音 ${high}（第 ${highBars.join('、')} 小节，共 ${atHigh.length} 次），`
    : `highest ${high} (bar${highBars.length > 1 ? 's' : ''} ${highBars.join(', ')}, ${atHigh.length === 1 ? 'once' : `${atHigh.length} times`}), `;
  return compass(voice, notes, zh, middle) + (zh
    ? `；大于五度的跳进：${shownLeaps || '无'}`
    : `; leaps wider than a fifth: ${shownLeaps || 'none'}`);
}

/**
 * Each voice as it will sound: a line on the voice, then its bars. Notes are
 * pitch names with their octave (C4 is middle C) and a length in beats after
 * the colon when it is not one beat; z is a rest; % repeats the bar above. A
 * note held across a bar line is listed with its whole length in the bar where
 * it starts, and the bars it reaches into open with ~.
 *
 * The line on a voice gives its range and last note. The shape of a line — its
 * high point, how often it gets there, its wide leaps — is read for the voice
 * that carries the tune (`melodyVoice`, the plan's melody): a supporting voice
 * moves by its chords, and its leaps would only bury the tune's. With no tune
 * named, every voice is read that way, since any of them may be it.
 */
export function readScore(input: ReadoutInput, zh: boolean, melodyVoice?: string): string[] {
  const perBar = input.meter.beats;
  const [unitZh, unitEn] = UNIT_NAME[input.meter.unit] ?? [`1/${input.meter.unit} 音符`, `1/${input.meter.unit} notes`];
  const voices = [...new Set(input.notes.map(note => note.voice))];
  const isTune = (voice: string) => !melodyVoice || layerName(voice) === layerName(melodyVoice);
  const lines = [zh
    ? `时值以${unitZh}为一拍（每小节 ${perBar} 拍），不写即一拍；C4 是中央 C；z 休止，~ 上一小节的音延续进来，% 同上一小节。`
    : `Lengths in ${unitEn} (${perBar} per bar), one when not written; C4 is middle C; z is a rest, ~ a note held over from the bar before, % repeats the bar above.`];
  for (const voice of voices) {
    const notes = sounding(input, voice);
    if (!notes.length) continue;
    lines.push(isTune(voice) ? shape(voice, notes, zh) : compass(voice, notes, zh), ...barLines(barContents(notes, input.bars, perBar)));
  }
  if (lines.length <= MAX_LINES) return lines;
  return [...lines.slice(0, MAX_LINES), zh
    ? `……其余 ${lines.length - MAX_LINES} 行未列出。`
    : `… ${lines.length - MAX_LINES} more lines not shown.`];
}

