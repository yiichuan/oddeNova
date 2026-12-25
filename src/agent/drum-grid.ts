// Deterministic translation of a drum grid (writeScore's `drums`) into Strudel
// tracks. Drums are written like a drum machine's step grid, one line per
// instrument, so the groove is part of the score: bars line up with the ABC
// score, every bar is checked against the meter, and what is written is what
// plays — no random hits, no transforms.
//
//   M:4/4
//   V:KICK sound=bd bank=RolandTR808 gain=0.9 name="底鼓"
//   X... ..x. X... .... | X... ..x. X..x .... |
//   V:SNARE sound=sd
//   .... X..g .... X... | % |
//
// A bar holds one group per beat, separated by spaces; a group's cells divide
// its beat evenly, so `x...` is four sixteenths, `x.x` a triplet (shuffle) and
// `xxxxx` a quintuplet. `X` is an accent, `x` a normal hit, `g` a ghost note,
// `.` or `-` silence. `%` repeats the previous bar, `Z` (or `Z4`) rests whole bars.
// In compound meter (6/8, 9/8, 12/8) the beat is the dotted quarter.

import { layerName, type ScoreTrack } from './abc-score';
import { beatsPerBar, type Meter } from './parser';

export class DrumError extends Error {}

export { beatsPerBar, type Meter };

export interface DrumTranslation {
  bars: number;
  meter: Meter;
  /** Tempo from a Q: line, when the grid has one. */
  tempo?: { bpm: number; cpm: number };
  tracks: ScoreTrack[];
}

const VELOCITY: Record<string, number> = { X: 1, x: 0.75, g: 0.3 };
const MAX_CELLS = 16;

function readMeter(text: string): Meter {
  const value = text.trim();
  if (/^C\|$/.test(value)) return { beats: 2, unit: 2 };
  if (/^C$/.test(value)) return { beats: 4, unit: 4 };
  const match = value.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!match) throw new DrumError(`Cannot read the meter "M:${value}"; write it like M:4/4 or M:6/8.`);
  return { beats: Number(match[1]), unit: Number(match[2]) };
}

function readTempo(text: string, meter: Meter): { bpm: number; cpm: number } {
  const match = text.match(/(\d+)\/(\d+)\s*=\s*(\d+(?:\.\d+)?)/) ?? text.match(/()()(\d+(?:\.\d+)?)/);
  if (!match) throw new DrumError(`Cannot read the tempo "Q:${text.trim()}"; write it like Q:1/4=96.`);
  const beat = match[1] ? Number(match[1]) / Number(match[2]) : 1 / 4;
  const bpm = Number(match[3]);
  const cpm = Math.round((bpm * beat * 4 / ((meter.beats / meter.unit) * 4)) * 1000) / 1000;
  return { bpm, cpm };
}

interface DrumVoice {
  id: string;
  sound?: string;
  bank?: string;
  name?: string;
  gain: number;
  controls: [string, number][];
  grid: string[];
}

function parseVoiceLine(text: string): DrumVoice {
  const [id, ...rest] = text.trim().split(/\s+/);
  if (!id) throw new DrumError('A V: line needs a name, e.g. V:KICK sound=bd.');
  const voice: DrumVoice = { id, gain: 0.8, controls: [], grid: [] };
  for (const match of rest.join(' ').matchAll(/([A-Za-z]\w*)\s*=\s*(?:"([^"]*)"|(\S+))/g)) {
    const [, key, quoted, plain] = match;
    const value = quoted ?? plain;
    if (key === 'sound') voice.sound = value;
    else if (key === 'bank') voice.bank = value;
    else if (key === 'name') voice.name = value;
    else {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new DrumError(`V:${id}: ${key}=${value} must be a number.`);
      if (key === 'gain') voice.gain = number;
      else voice.controls = voice.controls.filter(([control]) => control !== key).concat([[key, number]]);
    }
  }
  return voice;
}

const fmt = (value: number) => String(Math.round(value * 1000) / 1000);

/** One bar as a mini-notation step and its matching velocity step; null cells are rests. */
function barSteps(cells: (string | null)[][], sound: string): { hits: string; velocity: string } {
  const group = (row: (string | null)[], hit: (cell: string) => string, rest: string) => {
    if (row.every(cell => cell === null)) return rest;
    const tokens = row.map(cell => (cell === null ? rest : hit(cell)));
    return tokens.length === 1 ? tokens[0] : `[${tokens.join(' ')}]`;
  };
  if (cells.every(row => row.every(cell => cell === null))) return { hits: '~', velocity: '0' };
  return {
    hits: `[${cells.map(row => group(row, () => sound, '~')).join(' ')}]`,
    velocity: `[${cells.map(row => group(row, cell => fmt(VELOCITY[cell]), '0')).join(' ')}]`,
  };
}

/** Parses one voice's grid into bars of beat groups; null marks a silent cell. */
function parseBars(voice: DrumVoice, meter: Meter): (string | null)[][][] {
  const beats = beatsPerBar(meter);
  const text = voice.grid.join(' ').replace(/\|\]/g, '|').replace(/\|\|/g, '|');
  const written = text.split('|').map(bar => bar.trim()).filter(Boolean);
  const bars: (string | null)[][][] = [];
  written.forEach(bar => {
    const where = `V:${voice.id} bar ${bars.length + 1}`;
    if (bar === '%') {
      if (!bars.length) throw new DrumError(`${where}: % repeats the previous bar, but there is none.`);
      bars.push(bars[bars.length - 1]);
      return;
    }
    const rest = bar.match(/^Z(\d*)$/);
    if (rest) {
      const count = rest[1] ? Number(rest[1]) : 1;
      for (let k = 0; k < count; k++) bars.push(Array.from({ length: beats }, () => [null]));
      return;
    }
    const groups = bar.split(/\s+/);
    if (groups.length !== beats) {
      throw new DrumError(`${where}: "${bar}" has ${groups.length} beat groups, but M:${meter.beats}/${meter.unit} has ${beats}`
        + ` beats; write one group per beat, separated by spaces (e.g. ${Array.from({ length: beats }, () => 'x...').join(' ')}).`);
    }
    bars.push(groups.map(group => {
      if (group.length > MAX_CELLS) throw new DrumError(`${where}: the beat "${group}" has more than ${MAX_CELLS} cells.`);
      return [...group].map(cell => {
        if (cell === '.' || cell === '-') return null;
        if (cell in VELOCITY) return cell;
        throw new DrumError(`${where}: "${cell}" in "${group}" is not a cell; use X (accent), x (hit), g (ghost), . (silence).`);
      });
    }));
  });
  return bars;
}

/** Expand a recorded V: block with the same rest and repeat rules as playback. */
export function drumVoiceBars(block: string, meter: Meter): string[] {
  const [header, ...grid] = block.split('\n');
  const voice = parseVoiceLine(header.slice(2));
  voice.grid = grid;
  return parseBars(voice, meter).map(bar =>
    bar.map(beat => beat.map(cell => cell ?? '.').join('')).join(' '));
}

function trackCode(voice: DrumVoice, name: string, bars: (string | null)[][][]): string {
  const rows: { hits: string; velocity: string; count: number }[] = [];
  for (const bar of bars) {
    const steps = barSteps(bar, voice.sound!);
    const last = rows[rows.length - 1];
    if (last && last.hits === steps.hits && last.velocity === steps.velocity) last.count++;
    else rows.push({ ...steps, count: 1 });
  }
  const lines = (key: 'hits' | 'velocity') => rows.map(row => `  ${row[key]}${row.count > 1 ? `!${row.count}` : ''}`).join('\n');
  return [
    `/* @layer ${name} */`,
    `// ${voice.name?.trim() || `drum voice ${voice.id}`}`,
    `s(\`<\n${lines('hits')}\n>\`)`,
    `  .velocity(\`<\n${lines('velocity')}\n>\`)`,
    ...(voice.bank ? [`  .bank("${voice.bank}")`] : []),
    `  .gain(${fmt(voice.gain)})`,
    ...voice.controls.map(([control, value]) => `  .${control}(${fmt(value)})`),
  ].join('\n');
}

/**
 * Translates a drum grid. `meter` is the ABC score's meter when the grid comes
 * with one; the grid's own M: line must then agree with it.
 */
export function translateDrums(text: string, meter?: Meter): DrumTranslation {
  let written: Meter | undefined;
  let tempoText: string | undefined;
  const voices: DrumVoice[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const field = line.match(/^([A-Za-z]):(.*)$/);
    if (field?.[1] === 'M') { written = readMeter(field[2]); continue; }
    if (field?.[1] === 'Q') { tempoText = field[2]; continue; }
    if (field?.[1] === 'V') { voices.push(parseVoiceLine(field[2])); continue; }
    if (field) throw new DrumError(`The drum grid has no ${field[1]}: field; use M:, Q: and V: lines.`);
    if (!voices.length) throw new DrumError('Start the drum grid with a V: line naming the instrument, e.g. V:KICK sound=bd.');
    voices[voices.length - 1].grid.push(line);
  }
  if (meter && written && (meter.beats !== written.beats || meter.unit !== written.unit)) {
    throw new DrumError(`The drum grid says M:${written.beats}/${written.unit} but the score is in ${meter.beats}/${meter.unit}; use the score's meter.`);
  }
  const used = meter ?? written;
  if (!used) throw new DrumError('The drum grid needs an M: line (the score\'s meter, e.g. M:4/4).');
  if (!voices.length) throw new DrumError('The drum grid has no V: lines.');

  const names = new Set<string>();
  const parsed = voices.map(voice => {
    if (!voice.sound) throw new DrumError(`V:${voice.id} needs sound=, e.g. sound=bd.`);
    if (!/^[\w.-]+(:\d+)?$/.test(voice.sound)) throw new DrumError(`V:${voice.id}: sound=${voice.sound} must be one sample name, e.g. bd or bd:3.`);
    const name = layerName(voice.id);
    if (names.has(name)) throw new DrumError(`Two drum voices are both named ${name}.`);
    names.add(name);
    const bars = parseBars(voice, used);
    if (!bars.length) throw new DrumError(`V:${voice.id} has no bars.`);
    return { voice, name, bars };
  });
  const counts = new Set(parsed.map(({ bars }) => bars.length));
  if (counts.size > 1) {
    throw new DrumError(`Drum voices have different lengths (${parsed.map(({ name, bars }) => `${name} ${bars.length}`).join(', ')}); write every voice for the whole piece, using Z for bars it rests.`);
  }
  return {
    bars: parsed[0].bars.length,
    meter: used,
    ...(tempoText !== undefined && { tempo: readTempo(tempoText, used) }),
    tracks: parsed.map(({ voice, name, bars }) => ({ name, code: trackCode(voice, name, bars) })),
  };
}
