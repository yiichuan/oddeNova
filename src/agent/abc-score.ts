// Deterministic translation of an ABC score into Strudel tracks.
//
// Session writes the pitched parts of a piece as an ABC score (writeScore) and
// this module plays it note for note: every voice becomes one track whose
// `note()` sequence spans the whole piece (`.slow(bars)`), so pickups, ties and
// phrases cross bar lines exactly as written. One cycle is one bar.
//
// Supported ABC: headers T/M/L/Q/K; voices `V:id sound=… gain=… name="…"` plus
// numeric Strudel controls such as `room=0.3`; notes with accidentals, octave
// marks and lengths; rests z/x/Z; ties; chords; tuplets `(p` and `(p:q:r`; broken rhythm
// `>`/`<`; dynamics `!pp!`…`!fff!`, hairpins, accents `!>!` and staccato `.`.
// Chord symbols, slurs and grace notes are ignored. Repeat signs and volta
// endings are not expanded: the bars play once as written, with a warning.
//
// The written dynamics are then performed (see `perform`): each note's velocity
// is shaped by beat weight, phrase arch, pitch height and length, and GM voices
// get the attack and release their instrument family needs. The notes and their
// timing stay exactly as written.

import { MINI_LINE_WIDTH, pack } from '../lib/mini-string-format.js';
import { codeTopComment } from './parser.js';

// One L unit. Divisible by every tuplet size up to 9 and by the halves and
// quarters of a unit inside them, so `(5`, `(7` and `(9` groups add up exactly.
const TICKS_PER_UNIT = 10080;

const DYNAMICS: Record<string, number> = { ppp: 0.28, pp: 0.36, p: 0.48, mp: 0.6, mf: 0.72, f: 0.84, ff: 0.94, fff: 1 };
const ACCENT = 0.12;
const STACCATO_CLIP = 0.45;

const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
const MAJOR_FIFTHS: Record<string, number> = {
  C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6, Cb: -7,
};
const MINOR_FIFTHS: Record<string, number> = {
  A: 0, E: 1, B: 2, 'F#': 3, 'C#': 4, 'G#': 5, 'D#': 6, D: -1, G: -2, C: -3, F: -4, Bb: -5, Eb: -6, Ab: -7,
};
const MODE_SHIFT: Record<string, number> = { ion: 0, maj: 0, dor: -2, phr: -4, lyd: 1, mix: -1, aeo: -3, min: -3, m: -3, loc: -5 };
const SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const RESERVED_ATTRIBUTES = new Set(['sound', 'gain', 'name', 'expression', 'clef', 'nm', 'snm', 'subname', 'middle', 'transpose', 'octave', 'stem']);

interface NoteEvent {
  start: number;
  dur: number;
  pitches: string[];
  velocity: number;
  clip: number;
  tieOut: boolean;
  accent?: boolean;
  /** Pitch classes of the key in force when the note was written. */
  scale: number[];
  /** Per-note attack and release in seconds, set by the performance for GM voices. */
  attack?: number;
  release?: number;
}

interface Voice {
  id: string;
  sound: string;
  gain: number;
  /** How far the performance shapes this voice, 0 (as written) to 1; from `expression=`. */
  expression?: number;
  name?: string;
  controls: [string, number][];
  events: NoteEvent[];
  time: number;
  barStarts: number[];
  level: number;
  hairpins: { from: number; to?: number; dir: 1 | -1 }[];
  dynamicsAt: { index: number; level: number }[];
  /** Repeat signs and volta endings as written, with where they stand; they are not expanded. */
  repeats: string[];
  /** Runs of notes written without a space between them, as the beat groups of the score. */
  groups: { from: number; to: number; text: string }[];
}

export interface ScoreTrack {
  /** Layer name, from the voice id. */
  name: string;
  /** The track's code: `@layer` marker, comment and pattern. */
  code: string;
}

export interface ScoreTranslation {
  title: string;
  /** Tempo in the unit of the Q: field, for the top comment. */
  bpm: number;
  /** Cycles (bars) per minute for `setcpm`. */
  cpm: number;
  bars: number;
  /** Whether the first bar is a pickup (counted as bar 1). */
  pickup: boolean;
  /** The lowest note sounding at the start of each bar across all voices, or null under rests. */
  bassAtDownbeats: (string | null)[];
  tracks: ScoreTrack[];
  /** The meter as written, e.g. 6/8 is { beats: 6, unit: 8 }. */
  meter: { beats: number; unit: number };
  /** Every sounding note, timed in bars from the start of bar 1 (a pickup bar counts as bar 1). */
  notes: ScoreNote[];
  /** How long the piece plays, in seconds: every bar once at the score's tempo. */
  seconds: number;
  /** Bars whose length does not match the meter, and similar slips worth checking. */
  warnings: string[];
  /** Notation slips translated as their unambiguous meaning; nothing to fix. */
  corrections: string[];
}

export interface ScoreNote {
  voice: string;
  /** Onset, in bars from the start of bar 1. */
  at: number;
  /** Length, in bars. */
  length: number;
  pitches: string[];
  /** Pitch classes of the key in force: the key signature's scale, plus the raised 6th and 7th in minor. */
  scale: number[];
}

export class AbcError extends Error {}

/** The pitch classes a key's notes belong to; minor keys also allow the raised 6th and 7th. */
function keyScale(key: string): number[] {
  const accidentals = keyAccidentals(key);
  const pcs = Object.keys(SEMITONE).map(letter => (SEMITONE[letter] + (accidentals[letter] ?? 0) + 12) % 12);
  const match = key.trim().match(/^([A-G][#b]?)\s*([A-Za-z]*)/);
  const mode = match?.[2].toLowerCase() ?? '';
  if (match && (mode === 'm' || mode.startsWith('min') || mode.startsWith('aeo'))) {
    const tonic = (SEMITONE[match[1][0]] + (match[1][1] === '#' ? 1 : match[1][1] === 'b' ? -1 : 0) + 12) % 12;
    pcs.push((tonic + 9) % 12, (tonic + 11) % 12);
  }
  return [...new Set(pcs)].sort((a, b) => a - b);
}

/** The accidental a key signature gives each letter. */
export function keyAccidentals(key: string): Record<string, number> {
  const text = key.trim();
  const accidentals: Record<string, number> = {};
  const unknown = () => new AbcError(`Unknown key "${text}"; use a major or minor key such as G, Bb, F#m, or a mode such as Ddor.`);
  if (!text || /^none\b/i.test(text)) return accidentals;
  const match = text.match(/^([A-G][#b]?)\s*([A-Za-z]*)/);
  if (!match) throw unknown();
  const tonic = match[1];
  const mode = match[2].toLowerCase();
  const shift = mode ? MODE_SHIFT[mode.slice(0, 3)] ?? MODE_SHIFT[mode] : 0;
  if (shift === undefined) throw unknown();
  const minor = mode === 'm' || mode.startsWith('min') || mode.startsWith('aeo');
  const fifths = minor ? MINOR_FIFTHS[tonic] : MAJOR_FIFTHS[tonic] === undefined ? undefined : MAJOR_FIFTHS[tonic] + shift;
  if (fifths === undefined) throw unknown();
  if (fifths > 0) SHARP_ORDER.slice(0, fifths).forEach(letter => { accidentals[letter] = 1; });
  if (fifths < 0) FLAT_ORDER.slice(0, -fifths).forEach(letter => { accidentals[letter] = -1; });
  return accidentals;
}

function fraction(text: string): number {
  const [num, den] = text.trim().split('/').map(Number);
  const value = den ? num / den : num;
  if (!Number.isFinite(value) || value <= 0) throw new AbcError(`Cannot read "${text}" as a length.`);
  return value;
}

function noteName(letter: string, accidental: number, octave: number): string {
  if (Math.abs(accidental) <= 1) return `${letter}${accidental === 1 ? '#' : accidental === -1 ? 'b' : ''}${octave}`;
  const midi = (octave + 1) * 12 + SEMITONE[letter] + accidental;
  return `${SHARP_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function parseAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Za-z]\w*)\s*=\s*(?:"([^"]*)"|(\S+))/g)) attributes[match[1]] = match[2] ?? match[3];
  return attributes;
}

export function layerName(id: string): string {
  const name = id.replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '');
  return (name || 'VOICE').toUpperCase();
}

interface VoiceState {
  barAccidentals: Record<string, number>;
  tuplet: { left: number; ratio: number };
  broken?: number;
  accent: boolean;
  staccato: boolean;
  key: Record<string, number>;
  scale: number[];
}

interface ParsedScore {
  title: string;
  meter: number;
  /** The meter as written, e.g. 6/8 is { beats: 6, unit: 8 }; C is 4/4. */
  signature: { beats: number; unit: number };
  barTicks: number;
  tempo: { beat: number; bpm: number };
  voices: Voice[];
  /** Slips the parser corrected because their meaning was unambiguous. */
  corrections: string[];
  /** Sharps written after a note and followed by a digit (`F#5`), read with the digit as a length. */
  sharpsBeforeDigits: { voice: Voice; line: number; written: string }[];
}

// Accidentals written after their note, where only one reading is possible.
// `#` means nothing in ABC, so a `#` after a note (`F#,`, `c#'`) can only be
// that note's sharp. `_` and `^` do mean an accidental, of the note after
// them, so after a note they are moved only where no note follows (`B_`,
// `F^,`); in `A_B` the flat stays with the B.
const POSTFIX_SHARP = /(?<![_^=])([A-Ga-g])([,']*)(##?)([,']*)/g;
const POSTFIX_ACCIDENTAL = /(?<![_^=])([A-Ga-g])([,']*)(__|\^\^|[_^])([,']*)(?![_^=A-Ga-g])/g;
// Text the notes pass through untouched: chord symbols, decorations, inline fields.
const NOT_NOTES = /("[^"]*"|![^!]*!|\[[A-Za-z]:[^\]]*\])/;

/**
 * Moves accidentals written after their note to the front, and lists each one moved.
 * A sharp followed by a digit (`F#5`) is listed apart: the digit is read as a length,
 * which holds only if the bars still fit; it may instead be an octave number.
 */
function movePostfixAccidentals(text: string): { text: string; moved: string[]; beforeDigits: string[] } {
  const moved: string[] = [];
  const beforeDigits: string[] = [];
  const move = (whole: string, letter: string, before: string, accidental: string, after: string,
    offset: number, part: string) => {
    const note = `${accidental.replace(/#/g, '^')}${letter}${before}${after}`;
    moved.push(`${whole} → ${note}`);
    const digit = part.slice(offset + whole.length).match(/^\d+/);
    if (whole.includes('#') && digit) beforeDigits.push(`${whole}${digit[0]}`);
    return note;
  };
  const fixed = text.split(NOT_NOTES).map((part, index) => (index % 2 ? part
    : part.replace(POSTFIX_SHARP, move).replace(POSTFIX_ACCIDENTAL, move))).join('');
  return { text: fixed, moved, beforeDigits };
}

function parseScore(abc: string, given: ScoreHeader = {}): ParsedScore {
  let title = '';
  let meter = 1;
  let signature = { beats: 4, unit: 4 };
  let unit = 1 / 8;
  let unitSet = false;
  let tempo = { beat: 1 / 4, bpm: 100 };
  let key: Record<string, number> = {};
  let scale = keyScale('C');
  const voices = new Map<string, Voice>();
  const states = new Map<Voice, VoiceState>();
  let current: Voice | undefined;

  const voiceFor = (id: string, attributeText = ''): Voice => {
    let voice = voices.get(id);
    if (!voice) {
      voice = { id, sound: 'gm_piano', gain: 0.8, controls: [], events: [], time: 0, barStarts: [], level: DYNAMICS.mf, hairpins: [], dynamicsAt: [], repeats: [], groups: [] };
      voices.set(id, voice);
    }
    const attributes = parseAttributes(attributeText);
    for (const [name, value] of Object.entries(attributes)) {
      if (name === 'sound') voice.sound = value;
      else if (name === 'gain') voice.gain = Number(value);
      else if (name === 'name') voice.name = value;
      else if (name === 'expression') {
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0 || number > 1) throw new AbcError(`Voice ${id}: expression=${value} must be a number from 0 to 1.`);
        voice.expression = number;
      } else if (!RESERVED_ATTRIBUTES.has(name)) {
        const number = Number(value);
        if (!Number.isFinite(number)) throw new AbcError(`Voice ${id}: ${name}=${value} must be a number.`);
        voice.controls = voice.controls.filter(([control]) => control !== name).concat([[name, number]]);
      }
    }
    if (!Number.isFinite(voice.gain)) throw new AbcError(`Voice ${id}: gain must be a number.`);
    return voice;
  };
  const stateFor = (voice: Voice): VoiceState => {
    let state = states.get(voice);
    if (!state) {
      state = { barAccidentals: {}, tuplet: { left: 0, ratio: 1 }, accent: false, staccato: false, key, scale };
      states.set(voice, state);
    }
    return state;
  };

  const header = (field: string, value: string) => {
    if (field === 'T' && !title) title = value.trim();
    if (field === 'M') {
      const common = value.match(/^\s*C(\|)?\s*$/);
      meter = common ? 1 : fraction(value);
      const written = value.match(/^\s*(\d+)\s*\/\s*(\d+)/);
      signature = common ? (common[1] ? { beats: 2, unit: 2 } : { beats: 4, unit: 4 })
        : written ? { beats: Number(written[1]), unit: Number(written[2]) } : { beats: 4, unit: 4 };
    }
    if (field === 'L') { unit = fraction(value); unitSet = true; }
    if (field === 'Q') {
      const match = value.match(/(\d+\/\d+)\s*=\s*(\d+(?:\.\d+)?)/) ?? value.match(/()(\d+(?:\.\d+)?)/);
      if (match) tempo = { beat: match[1] ? fraction(match[1]) : 1 / 4, bpm: Number(match[2]) };
    }
    if (field === 'K') {
      const text = value.replace(/\b(clef|middle|transpose)=\S+/g, '');
      key = keyAccidentals(text);
      scale = /^\s*none\b/i.test(text) || !text.trim() ? [] : keyScale(text);
      for (const state of states.values()) { state.key = key; state.scale = scale; }
    }
    if (field === 'V') {
      const [id, ...rest] = value.trim().split(/\s+/);
      current = voiceFor(id, rest.join(' '));
    }
  };

  // Header fields the score leaves out, read as if written at its top.
  for (const [field, value] of Object.entries(given)) if (value !== undefined) header(field, value);

  const body: { voice: Voice; text: string; line: number }[] = [];
  const corrections: string[] = [];
  const sharpsBeforeDigits: ParsedScore['sharpsBeforeDigits'] = [];
  abc.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/%.*$/, '').trimEnd();
    if (!line.trim()) return;
    const field = line.match(/^([A-Za-z]):(.*)$/);
    if (field) {
      header(field[1], field[2]);
      return;
    }
    current ??= voiceFor('1');
    stateFor(current);
    const { text, moved, beforeDigits } = movePostfixAccidentals(line);
    if (moved.length) corrections.push(`Line ${index + 1}: ${moved.join(', ')}`);
    for (const written of beforeDigits) sharpsBeforeDigits.push({ voice: current, line: index + 1, written });
    body.push({ voice: current, text, line: index + 1 });
  });
  if (!unitSet) unit = meter < 0.75 ? 1 / 16 : 1 / 8;
  const barTicks = Math.round((meter / unit) * TICKS_PER_UNIT);

  for (const { voice: lineVoice, text: s, line } of body) {
    let voice = lineVoice;
    let st = stateFor(voice);
    let i = 0;
    // The notes written together since the last space or bar line: one beat group.
    let groupAt = 0;
    let groupTime = voice.time;
    const closeGroup = () => {
      const text = s.slice(groupAt, i).trim();
      if (voice.time > groupTime && text) voice.groups.push({ from: groupTime, to: voice.time, text });
      groupAt = i;
      groupTime = voice.time;
    };
    const fail = (message: string): never => {
      // `C#` is chord-symbol spelling, and `A_` / `E^` put the accidental on the
      // wrong side; ABC writes accidentals before the note.
      const afterNote = /[A-Ga-g][,']*$/.test(s.slice(0, i));
      const hint = s[i] === '#' ? '; ABC writes a sharp before the note (^C, ^F), not after it (C#)'
        : afterNote && s[i] === '_' ? '; ABC writes a flat before the note (_A, _E), not after it (A_)'
          : afterNote && s[i] === '^' ? '; ABC writes a sharp before the note (^F), not after it (F^)'
            : '';
      throw new AbcError(`Line ${line}: ${message} at "${s.slice(i, i + 16)}"${hint}`);
    };

    const readLength = (): number => {
      const match = s.slice(i).match(/^(\d*)(\/*)(\d*)/)!;
      if (!match[0]) return 1;
      i += match[0].length;
      const num = match[1] ? Number(match[1]) : 1;
      if (!match[2]) return num;
      const den = match[3] ? Number(match[3]) : 2 ** match[2].length;
      return num / den;
    };

    const readPitch = (): string | undefined => {
      const match = s.slice(i).match(/^(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)/);
      if (!match) return undefined;
      i += match[0].length;
      const letter = match[2].toUpperCase();
      let octave = match[2] === letter ? 4 : 5;
      for (const mark of match[3]) octave += mark === "'" ? 1 : -1;
      const slot = `${letter}${octave}`;
      if (match[1]) st.barAccidentals[slot] = { '^^': 2, '^': 1, '=': 0, _: -1, __: -2 }[match[1]]!;
      return noteName(letter, st.barAccidentals[slot] ?? st.key[letter] ?? 0, octave);
    };

    const place = (pitches: string[], length: number, tie: boolean) => {
      let ticks = length * TICKS_PER_UNIT;
      if (st.tuplet.left > 0) {
        ticks *= st.tuplet.ratio;
        st.tuplet.left--;
      }
      if (st.broken !== undefined) {
        ticks *= st.broken;
        st.broken = undefined;
      }
      ticks = Math.round(ticks);
      if (ticks <= 0) fail('a note is too short to place');
      const previous = voice.events[voice.events.length - 1];
      if (pitches.length && previous?.tieOut && previous.start + previous.dur === voice.time
        && previous.pitches.join() === pitches.join()) {
        previous.dur += ticks;
        previous.tieOut = tie;
      } else if (pitches.length) {
        const velocity = Math.min(1, voice.level + (st.accent ? ACCENT : 0));
        voice.events.push({ start: voice.time, dur: ticks, pitches, velocity, clip: st.staccato ? STACCATO_CLIP : 1, tieOut: tie, accent: st.accent, scale: st.scale });
      }
      st.accent = false;
      st.staccato = false;
      voice.time += ticks;
    };

    while (i < s.length) {
      const ch = s[i];
      const rest = s.slice(i);
      if (/\s/.test(ch)) { closeGroup(); i++; continue; }
      if (ch === '\\' || ch === 'y' || ch === '`') { i++; continue; }
      const inlineField = rest.match(/^\[([A-Za-z]):([^\]]*)\]/);
      if (inlineField) {
        i += inlineField[0].length;
        if (inlineField[1] === 'V') {
          const [id, ...attributes] = inlineField[2].trim().split(/\s+/);
          closeGroup();
          voice = voiceFor(id, attributes.join(' '));
          st = stateFor(voice);
          groupAt = i;
          groupTime = voice.time;
        } else if (inlineField[1] === 'K') {
          st.key = keyAccidentals(inlineField[2]);
          st.scale = /^\s*none\b/i.test(inlineField[2]) || !inlineField[2].trim() ? [] : keyScale(inlineField[2]);
        }
        continue;
      }
      // Bars finished so far, for naming where a repeat sign stands.
      const barsDone = () => voice.barStarts.filter(time => time > 0).length;
      const volta = rest.match(/^\[\d+(?:[,-]\d+)*/);
      if (volta) {
        i += volta[0].length;
        voice.repeats.push(`${volta[0]} at bar ${barsDone() + 1}`);
        continue;
      }
      const bar = rest.match(/^(?::*\|[|\]:]*\d*|\[\||::)/);
      if (bar) {
        closeGroup();
        i += bar[0].length;
        groupAt = i;
        voice.barStarts.push(voice.time);
        if (/[:\d]/.test(bar[0])) {
          voice.repeats.push(voice.time > 0 ? `${bar[0]} after bar ${barsDone()}` : `${bar[0]} before bar 1`);
        }
        st.barAccidentals = {};
        continue;
      }
      if (ch === '"') { i = s.indexOf('"', i + 1) + 1 || s.length; continue; }
      if (ch === '{') { i = s.indexOf('}', i + 1) + 1 || s.length; continue; }
      if (ch === '!' || ch === '+') {
        const end = s.indexOf(ch, i + 1);
        if (end < 0) fail('unclosed decoration');
        const decoration = s.slice(i + 1, end);
        i = end + 1;
        if (decoration in DYNAMICS) {
          voice.level = DYNAMICS[decoration];
          voice.dynamicsAt.push({ index: voice.events.length, level: voice.level });
        } else if (['>', 'accent', 'emphasis'].includes(decoration)) {
          st.accent = true;
        } else if (decoration === 'staccato') {
          st.staccato = true;
        } else if (decoration === '<(' || decoration === 'crescendo(') {
          voice.hairpins.push({ from: voice.events.length, dir: 1 });
        } else if (decoration === '>(' || decoration === 'diminuendo(') {
          voice.hairpins.push({ from: voice.events.length, dir: -1 });
        } else if (['<)', '>)', 'crescendo)', 'diminuendo)'].includes(decoration)) {
          const open = [...voice.hairpins].reverse().find(pin => pin.to === undefined);
          if (open) open.to = voice.events.length;
        }
        continue;
      }
      if (ch === '.') { st.staccato = true; i++; continue; }
      const tuplet = rest.match(/^\((\d+)(?::(\d*)(?::(\d*))?)?/);
      if (tuplet) {
        // ABC: p notes in the time of q, over the next r notes. Unwritten q is
        // 3 for 2, 4 and 8, 2 for 3 and 6, and for other sizes 3 in compound
        // meter (6/8, 9/8, 12/8) and 2 otherwise.
        const p = Number(tuplet[1]);
        if (p < 2 || p > 9) fail(`(${p} is not a tuplet; write (2 to (9, or (p:q:r`);
        const compound = signature.unit === 8 && signature.beats % 3 === 0 && signature.beats > 3;
        const q = tuplet[2] ? Number(tuplet[2]) : [2, 4, 8].includes(p) ? 3 : [3, 6].includes(p) ? 2 : compound ? 3 : 2;
        const r = tuplet[3] ? Number(tuplet[3]) : p;
        st.tuplet = { left: r, ratio: q / p };
        i += tuplet[0].length;
        continue;
      }
      if (ch === '(' || ch === ')' || ch === '-') { i++; continue; }
      if (ch === '>' || ch === '<') {
        const count = rest.match(/^[<>]+/)![0].length;
        const factor = ch === '>' ? 2 - 0.5 ** count : 0.5 ** count;
        const previous = voice.events[voice.events.length - 1];
        if (previous && previous.start + previous.dur === voice.time) {
          const delta = Math.round(previous.dur * factor) - previous.dur;
          previous.dur += delta;
          voice.time += delta;
        }
        st.broken = 2 - factor;
        i += count;
        continue;
      }
      if (ch === '[') {
        i++;
        const pitches: string[] = [];
        let length = 0;
        while (i < s.length && s[i] !== ']') {
          const pitch = readPitch();
          if (!pitch) {
            if (/\s/.test(s[i])) { i++; continue; }
            fail('unexpected symbol inside a chord');
          }
          const inner = readLength();
          if (!length) length = inner;
          pitches.push(pitch!);
          if (s[i] === '-') i++;
        }
        if (s[i] !== ']') fail('unclosed chord');
        i++;
        length = (length || 1) * readLength();
        const tie = s[i] === '-';
        if (tie) i++;
        place([...new Set(pitches)], length, tie);
        continue;
      }
      if (ch === 'z' || ch === 'x') {
        i++;
        place([], readLength(), false);
        continue;
      }
      if (ch === 'Z' || ch === 'X') {
        i++;
        const bars = readLength();
        const start = voice.time;
        // A multi-bar rest holds its own bar lines; the bar line after it closes the last one.
        for (let k = 1; k < Math.round(bars); k++) voice.barStarts.push(start + k * barTicks);
        voice.time += bars * barTicks;
        continue;
      }
      const pitch = readPitch();
      if (pitch) {
        const length = readLength();
        const tie = s[i] === '-';
        if (tie) i++;
        place([pitch], length, tie);
        continue;
      }
      fail('unsupported ABC');
    }
    closeGroup();
  }

  const sounding = [...voices.values()].filter(voice => voice.events.length);
  if (!sounding.length) throw new AbcError('The score has no notes.');

  // Hairpins ramp from where they start toward the next marked dynamic.
  for (const voice of sounding) {
    for (const pin of voice.hairpins) {
      const end = Math.min(pin.to ?? voice.events.length, voice.events.length);
      const startLevel = voice.events[pin.from]?.velocity ?? voice.level;
      const next = voice.dynamicsAt.find(mark => mark.index >= end);
      const target = next?.level ?? Math.min(1, Math.max(0.2, startLevel + pin.dir * 0.24));
      const span = Math.max(1, end - pin.from);
      for (let k = pin.from; k < end; k++) {
        const offset = (target - startLevel) * ((k - pin.from + 1) / (span + 1));
        voice.events[k].velocity = Math.min(1, Math.max(0.1, voice.events[k].velocity + offset));
      }
    }
  }
  return { title, meter, signature, barTicks, tempo, voices: sounding, corrections, sharpsBeforeDigits };
}

// ============================================================================
// Performance: what a musician adds to the written notes.
//
// Velocity is shaped by four long-standing rules of expressive performance
// (as in the KTH performance rules): beat weight, a phrase arch that grows
// toward the phrase's middle and eases at its end, higher notes a little louder,
// and longer notes a little fuller. A small fixed jitter keeps repeated notes
// from being identical. The shaping is normalized per voice, so it moves notes
// around the written dynamic instead of making the voice louder or quieter.
// ============================================================================

type Family = 'bowed' | 'wind' | 'decaying' | 'bass' | 'synth' | 'other';

const OSCILLATORS = /^(sawtooth|saw|square|sqr|triangle|tri|sine|sin|supersaw|pulse|white|pink|brown|z_\w+)$/;

/** The instrument family a sound name belongs to, which decides its envelope and how far it is shaped. */
export function soundFamily(sound: string): Family {
  const name = sound.toLowerCase();
  if (!name.startsWith('gm_')) return OSCILLATORS.test(name) ? 'synth' : 'other';
  if (/pizzicato|harp/.test(name)) return 'decaying';
  if (/bass/.test(name) && !/contrabass/.test(name)) return 'bass';
  if (/violin|viola|cello|contrabass|string|choir|voice|aahs|oohs|pad|organ|accordion|harmonica|bandoneon/.test(name)) return 'bowed';
  if (/flute|piccolo|recorder|whistle|ocarina|oboe|horn|bassoon|clarinet|sax|trumpet|trombone|tuba|brass|shakuhachi|shanai|bagpipe|bottle|lead/.test(name)) return 'wind';
  return 'decaying';
}

/** Default shaping depth per family: sequenced synths stay close to the grid. */
const FAMILY_DEPTH: Record<Family, number> = { bowed: 1, wind: 1, decaying: 1, bass: 0.7, synth: 0.4, other: 0.7 };

const SEMITONE_INDEX: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function midiOf(pitch: string): number {
  const match = pitch.match(/^([A-G])(#|b)?(-?\d+)$/)!;
  return (Number(match[3]) + 1) * 12 + SEMITONE_INDEX[match[1]] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** A fixed pseudo-random number in [-1, 1) per voice and note, so a translation is repeatable. */
function jitter(voiceIndex: number, noteIndex: number): number {
  let h = (voiceIndex * 374761393 + noteIndex * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}

interface Meter { barTicks: number; beatTicks: number; beats: number; compound: boolean }

function meterOf(score: ParsedScore): Meter {
  const { beats: count, unit } = score.signature;
  const compound = unit === 8 && count % 3 === 0 && count > 3;
  const beats = compound ? count / 3 : count;
  return { barTicks: score.barTicks, beatTicks: score.barTicks / beats, beats, compound };
}

/** Beat weight: the downbeat strongest, a mid-bar beat next, other beats, then off-beats and finer. */
function metricWeight(event: NoteEvent, meter: Meter): number {
  const position = event.start % meter.barTicks;
  const beat = position / meter.beatTicks;
  if (Number.isInteger(beat)) {
    if (beat === 0) return 1;
    if (meter.beats >= 4 && meter.beats % 2 === 0 && beat === meter.beats / 2) return 0.93;
    if (meter.beats === 3) return 0.86; // the light second and third beats of a waltz bar
    return meter.compound ? 0.9 : 0.88;
  }
  // A syncopation that holds across the next beat carries the weight it displaced.
  const toNextBeat = (Math.ceil(beat) - beat) * meter.beatTicks;
  if (event.dur > toNextBeat) return 0.97;
  const subdivisions = meter.compound ? 3 : 2;
  return Number.isInteger(beat * subdivisions) ? 0.8 : 0.74;
}

/**
 * Where phrases start in a voice: after a rest, and after a long note when the
 * voice otherwise moves. Phrases longer than four bars are cut on the
 * four-bar grid so continuous accompaniment still breathes.
 */
function phraseStarts(events: NoteEvent[], meter: Meter): number[] {
  const starts = new Set<number>([events[0].start]);
  const moving = median(events.map(event => event.dur)) < 2 * meter.beatTicks;
  for (let index = 1; index < events.length; index++) {
    const previous = events[index - 1];
    const gap = events[index].start > previous.start + previous.dur;
    // A held chord is accompaniment sustaining, not a melody coming to rest.
    const rests = moving && previous.pitches.length === 1 && previous.dur >= 2 * meter.beatTicks;
    if (gap || rests) starts.add(events[index].start);
  }
  return [...starts].sort((a, b) => a - b);
}

/** Rises to the phrase's peak a little past its middle, then eases off. */
function archWeight(position: number): number {
  const shape = position < 0.6 ? Math.sin((Math.PI / 2) * (position / 0.6)) : Math.cos((Math.PI / 2) * ((position - 0.6) / 0.4));
  return 0.86 + 0.18 * shape;
}

/**
 * The voice's phrases, as groups of notes: split where phraseStarts and the
 * leader's phrases begin, cut on the four-bar grid when a group runs on.
 */
function phraseGroups(events: NoteEvent[], meter: Meter, leaderStarts: number[]): NoteEvent[][] {
  const starts = [...new Set([...phraseStarts(events, meter), ...leaderStarts])].sort((a, b) => a - b);
  const groups: NoteEvent[][] = [];
  let boundary = 0;
  for (const event of events) {
    while (boundary < starts.length && starts[boundary] <= event.start) {
      boundary++;
      groups.push([]);
    }
    if (!groups.length) groups.push([]);
    const group = groups[groups.length - 1];
    if (group.length && event.start - group[0].start >= 4 * meter.barTicks) groups.push([event]);
    else group.push(event);
  }

  // A note or two that follows a phrase without a rest closes that phrase rather than starting one.
  for (let index = groups.length - 1; index > 0; index--) {
    const previous = groups[index - 1];
    const tail = previous[previous.length - 1];
    if (groups[index].length && groups[index].length < 3 && tail && tail.start + tail.dur === groups[index][0].start) {
      previous.push(...groups[index]);
      groups.splice(index, 1);
    }
  }
  return groups.filter(group => group.length);
}

function shapeVelocities(voice: Voice, voiceIndex: number, meter: Meter, groups: NoteEvent[][], depth: number): void {
  const events = voice.events;
  if (!events.length || depth <= 0) return;
  // Height is judged on the voice's single notes; a chord's top says little about the line.
  const singles = events.filter(event => event.pitches.length === 1).map(event => midiOf(event.pitches[0]));
  const centre = singles.length ? median(singles) : 0;
  const factors = new Map<NoteEvent, number>();
  for (const group of groups) {
    const from = group[0].start;
    // Position runs from the first onset to the last, so a long closing note sits at the phrase's end.
    const last = group[group.length - 1];
    const span = Math.max(1, last.start - from);
    // Only a real phrase arches: a few notes over at least a bar.
    const phrase = group.length >= 3 && last.start + last.dur - from >= meter.barTicks;
    group.forEach((event, index) => {
      const noteIndex = events.indexOf(event);
      let factor = metricWeight(event, meter);
      if (phrase) factor *= archWeight((event.start - from) / span);
      if (phrase && index === group.length - 1) factor *= 0.92; // the phrase lets go
      if (event.pitches.length === 1) factor *= clamp(1 + 0.04 * ((midiOf(event.pitches[0]) - centre) / 12), 0.95, 1.05);
      // Every note of a chord sounds, so a pianist plays each one lighter than a single note.
      else factor *= Math.max(0.88, 1 - 0.03 * (event.pitches.length - 1));
      if (event.dur < meter.beatTicks / 2) factor *= 0.95;
      else if (event.dur >= 2 * meter.beatTicks) factor *= 1.04;
      factor *= 1 + 0.02 * jitter(voiceIndex, noteIndex);
      factors.set(event, factor);
    });
  }
  const mean = [...factors.values()].reduce((sum, factor) => sum + factor, 0) / factors.size;
  for (const [event, factor] of factors) {
    event.velocity = clamp(event.velocity * (1 + depth * (factor / mean - 1)), 0.05, 1);
  }
}

/**
 * How a family's notes start and stop, in seconds. The family sets the range;
 * each note's place in the music picks the value: `legato` is the tail that
 * joins a note to the next one, `ring` the longest tail before a rest or at the
 * end, `staccato` the tail of a detached note. Bowed and blown notes swell in
 * over a share of their length (`attack.scale`) within `attack.min`–`attack.max`.
 */
interface FamilyEnvelope {
  attack?: { scale: number; min: number; max: number };
  legato: number;
  /** Struck and plucked sounds ring through legato as under a sustain pedal, whatever the note speed. */
  pedal?: boolean;
  ring: number;
  staccato: number;
}

const FAMILY_ENVELOPE: Partial<Record<Family, FamilyEnvelope>> = {
  bowed: { attack: { scale: 0.2, min: 0.03, max: 0.18 }, legato: 0.12, ring: 0.7, staccato: 0.06 },
  wind: { attack: { scale: 0.12, min: 0.02, max: 0.06 }, legato: 0.06, ring: 0.3, staccato: 0.04 },
  decaying: { legato: 0.5, ring: 0.8, staccato: 0.08, pedal: true },
  bass: { legato: 0.05, ring: 0.2, staccato: 0.04 },
};

function seconds(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Gives each note of a GM voice its own attack and release from where it sits:
 * a bowed or blown note running into the next is joined by a short tail
 * (shorter still when the notes are fast) while piano and other struck or
 * plucked sounds ring on into it as if pedalled, a note before a rest or at the end rings into the
 * silence, a staccato note stops short; a long bowed or blown note swells in
 * slowly, a short or accented one speaks at once, and a phrase's first note
 * starts a little softer. Attack or release written on the voice line wins.
 * A value every note shares becomes one control, returned for the chain.
 */
function shapeEnvelopes(voice: Voice, family: Family, groups: NoteEvent[][], secondsPerTick: number): [string, number][] {
  const shape = FAMILY_ENVELOPE[family];
  if (!shape || !voice.sound.toLowerCase().startsWith('gm_')) return [];
  const written = new Set(voice.controls.map(([control]) => control));
  const firsts = new Set(groups.map(group => group[0]));
  const events = voice.events;
  events.forEach((event, index) => {
    const length = event.dur * event.clip * secondsPerTick;
    const next = events[index + 1];
    const gap = next ? (next.start - (event.start + event.dur)) * secondsPerTick : Infinity;
    if (!written.has('release')) {
      let release: number;
      if (event.clip < 1) release = shape.staccato;
      else if (gap > 0) release = clamp(gap, shape.legato, shape.ring);
      else if (shape.pedal) release = shape.legato;
      // A bowed or blown note running into the next: a long tail would smear the two; even a phrase's end only joins.
      else release = Math.min(shape.legato, Math.max(0.03, 0.5 * length));
      event.release = seconds(release);
    }
    if (shape.attack && !written.has('attack')) {
      let attack = shape.attack.scale * length;
      if (event.accent || event.clip < 1) attack = shape.attack.min;
      else if (firsts.has(event)) attack *= 1.4;
      event.attack = seconds(clamp(attack, shape.attack.min, shape.attack.max));
    }
  });
  const controls: [string, number][] = [];
  for (const key of ['attack', 'release'] as const) {
    const values = new Set(events.map(event => event[key]).filter(value => value !== undefined));
    if (values.size === 1) {
      controls.push([key, [...values][0]!]);
      for (const event of events) delete event[key];
    }
  }
  return controls;
}

/** Performs every voice of the score in place; returns the envelope controls to add per voice. */
function perform(score: ParsedScore, secondsPerTick: number): Map<Voice, [string, number][]> {
  const meter = meterOf(score);
  const leaderStarts = phraseStarts(score.voices[0].events, meter);
  const envelopes = new Map<Voice, [string, number][]>();
  score.voices.forEach((voice, index) => {
    const family = soundFamily(voice.sound);
    const groups = phraseGroups(voice.events, meter, index === 0 ? [] : leaderStarts);
    shapeVelocities(voice, index, meter, groups, voice.expression ?? FAMILY_DEPTH[family]);
    envelopes.set(voice, shapeEnvelopes(voice, family, groups, secondsPerTick));
  });
  return envelopes;
}

function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a; }

function round(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** What a bar holds, in L: units, so a wrong bar length can be traced to the note that caused it. */
function barContents(voice: Voice, from: number, to: number): string {
  const parts: string[] = [];
  let time = from;
  for (const event of voice.events) {
    const start = Math.max(event.start, from);
    const end = Math.min(event.start + event.dur, to);
    if (end <= start) continue;
    if (start > time) parts.push(`z ${round((start - time) / TICKS_PER_UNIT)}`);
    parts.push(`${event.pitches.join('+') || 'z'} ${round((end - start) / TICKS_PER_UNIT)}`);
    time = Math.max(time, end);
  }
  if (time < to) parts.push(`z ${round((to - time) / TICKS_PER_UNIT)}`);
  return parts.join(', ');
}

const SHORT_NOTE_HINT = '; `C/` is half a unit, and in `C>D` / `C<D` the `>` or `<` already halves the other note, so do not add `/` to it';

function barEdges(voice: Voice): number[] {
  const edges = [0, ...voice.barStarts.filter(time => time > 0)];
  if (edges.at(-1)! < voice.time) edges.push(voice.time);
  return edges;
}

/**
 * `F#5` was read as F sharp lasting 5 units. When the bars of that voice then overrun
 * the meter, the digit was more likely an octave number, and the score is returned.
 */
function checkSharpsBeforeDigits(score: ParsedScore): void {
  const overrun = new Set(score.voices.filter(voice => barEdges(voice)
    .some((edge, index, edges) => index > 0 && edge - edges[index - 1] > score.barTicks)));
  const doubtful = score.sharpsBeforeDigits.filter(({ voice }) => overrun.has(voice));
  if (!doubtful.length) return;
  const { line, written } = doubtful[0];
  throw new AbcError(`Line ${line}: "${written}" was read as a sharp lasting ${written.match(/\d+$/)![0]} L: units, `
    + 'and with that reading the bars of this voice run longer than the meter. If the digit is an octave number: '
    + 'ABC shows the octave by letter case with , and \' (C3 = C,; C4 = C; C5 = c; C6 = c\'), writes the sharp '
    + 'before the note, and reads a digit after a note as its length (F#5 → ^f, D5 → d, A4 → A). '
    + 'Rewrite every note of the score in ABC form.');
}

/** The length of one beat: the dotted quarter in compound meters (6/8, 9/8, 12/8), else the meter's unit. */
function beatTicks(score: ParsedScore): number {
  const { beats, unit } = score.signature;
  const compound = unit === 8 && beats % 3 === 0 && beats > 3;
  return score.barTicks / (compound ? beats / 3 : beats);
}

/**
 * In a bar written in beat groups, the groups that are not a whole number of beats,
 * which is where the bar's length went wrong. Empty when most groups are not whole
 * beats, as when every note stands apart.
 */
function brokenGroups(voice: Voice, from: number, to: number, beat: number): string {
  const groups = voice.groups.filter(group => group.from >= from && group.to <= to);
  const broken = groups.filter(group => (group.to - group.from) % beat !== 0);
  if (!broken.length || broken.length * 2 > groups.length) return '';
  return `; groups that are not whole beats: ${broken
    .map(group => `"${group.text}" ${round((group.to - group.from) / beat)} beats`).join(', ')}`;
}

/** Bars that are longer or shorter than the meter, except a pickup and the last bar. */
function barWarnings(voice: Voice, barTicks: number, beat: number): string[] {
  const edges = barEdges(voice);
  const warnings: string[] = [];
  let hinted = false;
  for (let index = 1; index < edges.length; index++) {
    const length = edges[index] - edges[index - 1];
    const pickup = index === 1 && length < barTicks;
    const last = index === edges.length - 1 && length < barTicks;
    if (length !== barTicks && !pickup && !last) {
      const contents = barContents(voice, edges[index - 1], edges[index]);
      const fractional = voice.events.some(event => event.start >= edges[index - 1] && event.start < edges[index]
        && event.dur % TICKS_PER_UNIT !== 0);
      const hint: string = fractional && !hinted ? SHORT_NOTE_HINT : '';
      hinted ||= Boolean(hint);
      warnings.push(`Voice ${voice.id}, bar ${index}: ${round(length / barTicks)} of a bar long `
        + `(${round(length / TICKS_PER_UNIT)} of ${round(barTicks / TICKS_PER_UNIT)} L: units: ${contents}`
        + `${brokenGroups(voice, edges[index - 1], edges[index], beat)}${hint})`);
    }
  }
  return warnings;
}

function sequences(voice: Voice, barTicks: number, total: number) {
  const segments: { dur: number; event?: NoteEvent }[] = [];
  // A rest is split at bar lines (it sounds the same), so a rest never joins two bars into one row.
  const rest = (from: number, to: number) => {
    for (let at = from; at < to;) {
      const next = Math.min(to, (Math.floor(at / barTicks) + 1) * barTicks);
      segments.push({ dur: next - at });
      at = next;
    }
  };
  let time = 0;
  for (const event of [...voice.events].sort((a, b) => a.start - b.start)) {
    if (event.start < time) continue;
    if (event.start > time) rest(time, event.start);
    const dur = Math.min(event.dur, total - event.start);
    segments.push({ dur, event });
    time = event.start + dur;
  }
  if (time < total) rest(time, total);
  const step = segments.reduce((acc, segment) => gcd(acc, segment.dur), 0) || 1;
  const rows = {
    note: [[]] as string[][], velocity: [[]] as string[][], clip: [[]] as string[][],
    attack: [[]] as string[][], release: [[]] as string[][],
  };
  // The bar each row starts in; a note held across a bar line keeps its bars in one row.
  const rowBars = [0];
  const has = (key: 'attack' | 'release') => voice.events.some(event => event[key] !== undefined);
  const attacks = has('attack');
  const releases = has('release');
  // A rest's envelope is never heard; repeat a value the voice already uses so the row reads plainly.
  const restAttack = Math.min(...voice.events.map(event => event.attack ?? Infinity));
  const restRelease = Math.max(0, ...voice.events.map(event => event.release ?? 0));
  let at = 0;
  for (const segment of segments) {
    const weight = segment.dur / step;
    const suffix = weight === 1 ? '' : `@${weight}`;
    const event = segment.event;
    rows.note.at(-1)!.push((event ? (event.pitches.length === 1 ? event.pitches[0] : `[${event.pitches.join(',')}]`) : '~') + suffix);
    rows.velocity.at(-1)!.push((event ? event.velocity.toFixed(2) : '0') + suffix);
    rows.clip.at(-1)!.push((event ? String(event.clip) : '1') + suffix);
    if (attacks) rows.attack.at(-1)!.push(round(event?.attack ?? restAttack) + suffix);
    if (releases) rows.release.at(-1)!.push(round(event?.release ?? restRelease) + suffix);
    at += segment.dur;
    if (at % barTicks === 0 && at < total) {
      Object.values(rows).forEach(list => list.push([]));
      rowBars.push(at / barTicks);
    }
  }
  const legato = rows.clip.flat().every(token => token.split('@')[0] === '1');
  const shown = [rows.note, rows.velocity, ...(legato ? [] : [rows.clip]),
    ...(attacks ? [rows.attack] : []), ...(releases ? [rows.release] : [])];
  const join = barLines(shown, rowBars, total / barTicks);
  return {
    note: join(rows.note),
    velocity: join(rows.velocity),
    clip: legato ? undefined : join(rows.clip),
    attack: attacks ? join(rows.attack) : undefined,
    release: releases ? join(rows.release) : undefined,
  };
}

/** Columns a track row may use; its strings start 4 columns in, inside `stack(`. */
const ROW_WIDTH = MINI_LINE_WIDTH - 4;
/** Separates bars that share a line, so bar lines stay visible. */
const BAR_GAP = '  ';

/**
 * Lays rows out so each line holds the same span of bars in every sequence of
 * a track (notes, velocity, envelopes), letting a reader match them line for
 * line. It puts as many bars on a line as fit the code panel: the whole piece,
 * or else the widest power-of-two span, which follows phrase lengths. A single
 * bar too wide for a line is packed over several lines.
 */
function barLines(sequences: string[][][], rowBars: number[], bars: number) {
  const linesFor = (span: number) => {
    const groups: number[][] = [];
    rowBars.forEach((bar, row) => {
      const group = Math.floor(bar / span);
      (groups[group] ??= []).push(row);
    });
    return groups.filter(Boolean);
  };
  const text = (list: string[][], rows: number[]) => rows.map(row => list[row].join(' ')).filter(Boolean).join(BAR_GAP);
  const fits = (span: number) => linesFor(span).every(rows => sequences.every(list => text(list, rows).length <= ROW_WIDTH));
  const spans = [bars, ...[16, 8, 4, 2].filter(span => span < bars)];
  const span = spans.find(fits) ?? 1;
  const lines = linesFor(span);
  return (list: string[][]) => lines
    .flatMap(rows => {
      const line = text(list, rows);
      return line.length <= ROW_WIDTH ? [line] : pack(line.split(' ').filter(Boolean), ROW_WIDTH);
    })
    .filter(Boolean)
    .join('\n  ');
}

/** Translates an ABC score into one Strudel track per voice, note for note. */
/** The header fields that set how a score's notes are read and played: meter, unit length, tempo, key. */
export type ScoreHeader = Partial<Record<'M' | 'L' | 'Q' | 'K', string>>;

/** The meter, unit length, tempo and key a score writes as header lines, each as first written. */
export function scoreHeader(abc: string): ScoreHeader {
  const header: ScoreHeader = {};
  for (const raw of abc.split(/\r?\n/)) {
    const field = raw.replace(/%.*$/, '').match(/^([MLQK]):(.*)$/);
    if (field && !(field[1] in header)) header[field[1] as keyof ScoreHeader] = field[2].trim();
  }
  return header;
}

/**
 * Translates a score. `given` stands for header fields the score does not
 * write — a voice resent on its own is read in the piece's meter, key and
 * tempo, not in the defaults.
 */
export function translateAbc(abc: string, given: ScoreHeader = {}): ScoreTranslation {
  const score = parseScore(abc, given);
  checkSharpsBeforeDigits(score);
  const leader = score.voices[0];
  const firstBar = leader.barStarts.find(time => time > 0) ?? leader.time;
  const pickup = firstBar < score.barTicks ? score.barTicks - firstBar : 0;
  if (pickup) for (const voice of score.voices) for (const event of voice.events) event.start += pickup;
  // Trailing rests count: a voice lasts until its written end, not its last note.
  const end = Math.max(...score.voices.map(voice => voice.time + pickup));
  const bars = Math.max(1, Math.ceil(end / score.barTicks - 1e-9));
  const total = bars * score.barTicks;
  const quartersPerBar = score.meter * 4;
  const cpm = Math.round((score.tempo.bpm * score.tempo.beat * 4 / quartersPerBar) * 1000) / 1000;
  const envelopes = perform(score, 60 / cpm / score.barTicks);

  const warnings = score.voices.flatMap(voice => barWarnings(voice, score.barTicks, beatTicks(score)));
  const lengths = new Set(score.voices.map(voice => Math.ceil((voice.time + pickup) / score.barTicks - 1e-9)));
  if (lengths.size > 1) warnings.push(`Voices end in different bars: ${score.voices.map(voice => `${voice.id} ${Math.ceil((voice.time + pickup) / score.barTicks - 1e-9)}`).join(', ')}`);

  for (const voice of score.voices) {
    if (voice.repeats.length) {
      warnings.push(`Voice ${voice.id} has repeat signs (${voice.repeats.join(', ')}), which are not expanded: `
        + 'those bars play once as written. Write the repeated bars out in full instead.');
    }
  }

  const names = new Set<string>();
  const tracks = score.voices.map(voice => {
    let name = layerName(voice.id);
    while (names.has(name)) name += '_2';
    names.add(name);
    const seq = sequences(voice, score.barTicks, total);
    const lines = [
      `/* @layer ${name} */`,
      `// ${voice.name?.trim() || `score voice ${voice.id}`}`,
      `note(\`\n  ${seq.note}\n\`).slow(${bars})`,
      `  .velocity(\`\n  ${seq.velocity}\n\`.slow(${bars}))`,
      ...(seq.clip ? [`  .clip(\`\n  ${seq.clip}\n\`.slow(${bars}))`] : []),
      ...(seq.attack ? [`  .attack(\`\n  ${seq.attack}\n\`.slow(${bars}))`] : []),
      ...(seq.release ? [`  .release(\`\n  ${seq.release}\n\`.slow(${bars}))`] : []),
      `  .s("${voice.sound}")`,
      `  .gain(${round(voice.gain)})`,
      ...[...voice.controls, ...(envelopes.get(voice) ?? [])].map(([control, value]) => `  .${control}(${round(value)})`),
    ];
    return { name, code: lines.join('\n') };
  });

  const bassAtDownbeats = Array.from({ length: bars }, (_, bar) => {
    const at = bar * score.barTicks;
    const sounding = score.voices.flatMap(voice => voice.events)
      .filter(event => event.start <= at && at < event.start + event.dur)
      .flatMap(event => event.pitches);
    return sounding.length ? sounding.reduce((low, pitch) => (midiOf(pitch) < midiOf(low) ? pitch : low)) : null;
  });

  return {
    title: score.title,
    bpm: score.tempo.bpm,
    cpm,
    bars,
    pickup: pickup > 0,
    bassAtDownbeats,
    tracks,
    meter: score.signature,
    notes: score.voices.flatMap(voice => voice.events.map(event => ({
      voice: voice.id,
      at: event.start / score.barTicks,
      length: event.dur / score.barTicks,
      pitches: event.pitches,
      scale: event.scale,
    }))),
    seconds: Math.round((bars * 60 / cpm) * 10) / 10,
    warnings,
    corrections: score.corrections,
  };
}

/** A complete Strudel script for the score: top comment, tempo and one stack. */
export function abcToStrudel(abc: string): string {
  const translation = translateAbc(abc);
  const indent = (code: string) => code.split('\n').map(line => (line ? `  ${line}` : line)).join('\n');
  return [
    codeTopComment(translation.title, translation.cpm, translation.meter),
    `setcpm(${translation.cpm})`,
    '',
    'stack(',
    translation.tracks.map(track => indent(track.code)).join(',\n\n'),
    ')',
  ].join('\n');
}
