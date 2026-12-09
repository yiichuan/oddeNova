// Jianpu typed as text (as on jianpu.space): a digit per note, its length in
// marks after it. Read here by program so a model never has to count the marks:
// _ halves a note, = halves it twice, a dot adds half, - holds the note before
// it (a beat, half a beat as -_, a quarter as -=), and a - opening a bar holds
// the last note of the bar before. , lowers a note an octave and ' raises it.

export interface JianpuNote {
  /** 0 for a rest, 1–7 for a degree, - for a hold carried over a barline. */
  degree: string;
  /** # or b before the digit. */
  accidental: string;
  /** Octaves above (positive) or below (negative) the middle one. */
  octave: number;
  beats: number;
}

export interface JianpuBar {
  notes: JianpuNote[];
  beats: number;
}

export interface JianpuLine {
  /** The number of the line's first bar, from 1. */
  start: number;
  bars: JianpuBar[];
  lyric?: string;
}

export interface JianpuReading {
  /** Beats a bar: from a meter on the page, or what most bars add up to. */
  beats: number;
  lines: JianpuLine[];
  /** Numbers of the bars that do not add up to the bar's beats, a pickup and the bar that completes it aside. */
  off: number[];
  /** Beats of a pickup: a short first bar, often completed by a short last bar. */
  pickup?: number;
}

const NOTATION_LINE = /^[\s0-7#b,'_=.\-|():[\]]+$/;
const LYRIC_LINE = /^\s*L\s*:\s*(.*)$/;
const METER = /(?:^|\s)(\d{1,2})\s*\/\s*(\d{1,2})(?:\s|$)/;

function lengthOf(marks: string): number {
  let beats = 1;
  for (const mark of marks) {
    if (mark === '_') beats /= 2;
    else if (mark === '=') beats /= 4;
  }
  const dots = marks.split('.').length - 1;
  return beats * (2 - 0.5 ** dots);
}

/** One bar's notes, or undefined when it holds something that is not jianpu. */
function parseBar(text: string): JianpuBar | undefined {
  const source = text.replace(/[\s():[\]]/g, '');
  const notes: JianpuNote[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const hold = rest.match(/^-([_=]*\.*)/);
    if (hold) {
      const beats = lengthOf(hold[1]);
      const last = notes.at(-1);
      if (last) last.beats += beats;
      else notes.push({ degree: '-', accidental: '', octave: 0, beats });
      index += hold[0].length;
      continue;
    }
    const note = rest.match(/^([#b]?)([0-7])([,'_=.]*)/);
    if (!note) return undefined;
    const marks = note[3];
    const octave = (marks.match(/'/g)?.length ?? 0) - (marks.match(/,/g)?.length ?? 0);
    notes.push({ degree: note[2], accidental: note[1], octave, beats: lengthOf(marks.replace(/[,']/g, '')) });
    index += note[0].length;
  }
  if (!notes.length) return undefined;
  return { notes, beats: notes.reduce((sum, note) => sum + note.beats, 0) };
}

function isNotationLine(line: string): boolean {
  return NOTATION_LINE.test(line) && line.includes('|') && /[0-7]/.test(line);
}

const sameLine = (a: { text: string; lyric?: string }, b: { text: string; lyric?: string }) =>
  a.text === b.text && a.lyric === b.lyric;

/**
 * Reads the jianpu typed in a page's notation text bar by bar. Nothing when the
 * text holds no jianpu, or when most bars do not add up to one meter: then the
 * reading would mislead more than the text itself.
 */
export function readJianpuText(text: string): JianpuReading | undefined {
  const rows = text.split(/\r?\n/);
  let systems: { text: string; lyric?: string }[] = [];
  let meter: number | undefined;
  for (const row of rows) {
    const line = row.trim();
    if (!line) continue;
    const lyric = line.match(LYRIC_LINE);
    if (lyric) {
      const last = systems.at(-1);
      if (last && last.lyric === undefined) last.lyric = lyric[1].trim();
      continue;
    }
    if (isNotationLine(line)) systems.push({ text: line });
    else if (meter === undefined && !systems.length) {
      const found = line.match(METER);
      if (found) meter = Number(found[1]);
    }
  }
  // Pages often print the notation twice, once as the score and once as its source.
  const half = systems.length / 2;
  if (Number.isInteger(half) && half > 0 && systems.slice(0, half).every((line, index) => sameLine(line, systems[half + index]))) {
    systems = systems.slice(0, half);
  }

  const lines: JianpuLine[] = [];
  let count = 0;
  for (const system of systems) {
    const bars: JianpuBar[] = [];
    for (const segment of system.text.split('|')) {
      if (!segment.replace(/[\s:[\]]/g, '')) continue;
      const bar = parseBar(segment);
      if (!bar) return undefined;
      bars.push(bar);
    }
    if (!bars.length) continue;
    lines.push({ start: count + 1, bars, ...(system.lyric && { lyric: system.lyric }) });
    count += bars.length;
  }
  if (count < 2) return undefined;

  const all = lines.flatMap(line => line.bars);
  const beats = meter ?? mostCommon(all.map(bar => bar.beats));
  const pickup = all[0].beats < beats - 1e-6 ? all[0].beats : undefined;
  const completes = (bar: JianpuBar, index: number) => pickup !== undefined && index === all.length - 1
    && Math.abs(bar.beats + pickup - beats) < 1e-6;
  const off = all.flatMap((bar, index) => (Math.abs(bar.beats - beats) > 1e-6 && !(index === 0 && pickup !== undefined) && !completes(bar, index)
    ? [index + 1] : []));
  if (off.length * 2 > all.length) return undefined;
  return { beats, lines, off, ...(pickup !== undefined && { pickup }) };
}

function mostCommon(values: number[]): number {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

const FRACTIONS: Record<string, string> = {
  '0.125': '⅛', '0.25': '¼', '0.375': '⅜', '0.5': '½', '0.625': '⅝', '0.75': '¾', '0.875': '⅞',
};

/** Beats as 1, ½, 3¼; a length finer than an eighth of a beat as a decimal. */
export function formatBeats(beats: number): string {
  const whole = Math.floor(beats + 1e-9);
  const part = beats - whole;
  if (part < 1e-6) return String(whole);
  const fraction = FRACTIONS[String(Math.round(part * 1000) / 1000)];
  if (!fraction) return String(Math.round(beats * 1000) / 1000);
  return whole ? `${whole}${fraction}` : fraction;
}

function formatNote(note: JianpuNote): string {
  const marks = note.octave > 0 ? "'".repeat(note.octave) : ','.repeat(-note.octave);
  return `${note.accidental}${note.degree}${marks}:${formatBeats(note.beats)}`;
}

/** The reading as text: one row per line of the page, bars numbered, bars that do not add up marked. */
export function describeJianpuReading(reading: JianpuReading, zh: boolean): string {
  const off = new Set(reading.off);
  const header = zh
    ? `程序逐小节读出的简谱（音:拍数；小节开头的 - 是上一小节最后一个音的延续；每小节 ${formatBeats(reading.beats)} 拍）：`
    : `The jianpu read bar by bar by program (note:beats; a - opening a bar holds the last note of the bar before; ${formatBeats(reading.beats)} beats a bar):`;
  const pickup = reading.pickup === undefined ? [] : [zh
    ? `第 1 小节是弱起，只有 ${formatBeats(reading.pickup)} 拍，从小节后部进入。`
    : `Bar 1 is a pickup of ${formatBeats(reading.pickup)} beat${reading.pickup === 1 ? '' : 's'}, coming in late in the bar.`];
  const rows = reading.lines.map(line => {
    const bars = line.bars.map((bar, index) => {
      const notes = bar.notes.map(formatNote).join(' ');
      return off.has(line.start + index) ? `${notes} ${zh ? `‹${formatBeats(bar.beats)} 拍›` : `‹${formatBeats(bar.beats)} beats›`}` : notes;
    });
    const end = line.start + line.bars.length - 1;
    const label = zh ? `第 ${line.start}–${end} 小节` : `bars ${line.start}–${end}`;
    return `${label}: | ${bars.join(' | ')} |${line.lyric ? `   ${line.lyric}` : ''}`;
  });
  const note = reading.off.length
    ? [zh ? `‹›标出的小节拍数与每小节 ${formatBeats(reading.beats)} 拍不符，回到原文核对这几处。`
      : `Bars marked ‹› do not add up to ${formatBeats(reading.beats)} beats; check those against the text.`]
    : [];
  return [header, ...pickup, ...rows, ...note].join('\n');
}
