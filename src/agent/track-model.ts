// A score track as data: the notes and per-note values its sequences hold,
// the calls after them, and what was chained on after the score's own code.
//
// writeScore produces tracks of one shape (see translateAbc):
//
//   note(`D5@2 F5@2 ...`).slow(15)
//     .velocity(`0.60@2 0.60@2 ...`.slow(15))
//     .release(`0.5@2 ...`.slow(15))
//     .s("gm_piano").gain(0.75).room(0.3)
//     .late(1/8)            <- chained on afterwards: the wrapper, which belongs to the code
//
// Reading one back lets a hand edit be told apart: a changed note, a changed
// per-note value, a changed sound or effect, or calls added after the score's.

import { normalizeTrack } from './score-integrity';

export interface Call {
  name: string;
  /** The argument text, as written (normalized whitespace). */
  args: string;
}

/** A track's code as a head call and the chain after it. */
export interface Chain {
  head: Call;
  calls: Call[];
  /** The normalized code read. */
  text: string;
  /** Where each call ends in text: the head's, then each call's. */
  ends: number[];
}

export const ENVELOPES = ['velocity', 'clip', 'attack', 'release'] as const;
export type Envelope = typeof ENVELOPES[number];

export interface Token {
  value: string;
  weight: number;
}

/** One sounding note of a track, timed in bars. */
export interface TrackNote {
  at: number;
  length: number;
  pitches: string[];
  values: Partial<Record<Envelope, number>>;
}

export interface ReadTrack {
  body: TrackBody;
  /** Calls chained on after the body. */
  wrapper: Call[];
  /** The normalized code of the body, and of the wrapper after it. */
  bodyText: string;
  wrapperText: string;
}

/** The part of a score track that the score writes. */
export interface TrackBody {
  bars: number;
  notes: Token[];
  envelopes: Partial<Record<Envelope, Token[]>>;
  /** Calls after the sequences: s, gain and numeric effects. */
  calls: Call[];
}

const IDENT = /^[A-Za-z_$][\w$]*/;

/** The index just past the bracket that closes the one at `open`, skipping strings; -1 when unbalanced. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = text.indexOf(ch, i + 1);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Reads `head(args).a(args).b(args)…`; undefined for anything else. */
export function readChain(source: string): Chain | undefined {
  const text = normalizeTrack(source);
  const calls: Call[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (calls.length) {
      while (text[i] === ' ') i++;
      if (text[i] !== '.') return undefined;
      i++;
      while (text[i] === ' ') i++;
    }
    const name = text.slice(i).match(IDENT)?.[0];
    if (!name) return undefined;
    i += name.length;
    while (text[i] === ' ') i++;
    if (text[i] !== '(') return undefined;
    const end = closing(text, i);
    if (end < 0) return undefined;
    calls.push({ name, args: text.slice(i + 1, end - 1).trim() });
    ends.push(end);
    i = end;
    while (text[i] === ' ') i++;
  }
  const [head, ...rest] = calls;
  return head ? { head, calls: rest, text, ends } : undefined;
}

export function chainText(calls: Call[]): string {
  return calls.map(call => `.${call.name}(${call.args})`).join(' ');
}

/** The tokens of a mini-notation sequence written by the translation: `value@weight` separated by spaces. */
function readTokens(sequence: string): Token[] | undefined {
  const tokens: Token[] = [];
  for (const part of sequence.trim().split(/\s+/)) {
    if (!part) continue;
    const match = part.match(/^([^@\s]+)(?:@(\d+))?$/);
    if (!match) return undefined;
    tokens.push({ value: match[1], weight: match[2] ? Number(match[2]) : 1 });
  }
  return tokens.length ? tokens : undefined;
}

const SEQUENCE = /^`([^`]*)`$/;
const SLOWED = /^`([^`]*)`\s*\.slow\(\s*(\d+)\s*\)$/;
const PITCH = /^[A-G](?:#|b)?-?\d$/;

/**
 * Reads a track in the shape writeScore gives pitched voices. Returns the body
 * and the calls after it that the body does not account for, given how many
 * calls the score's own code had after its sequences (`ownCalls`); without
 * it, every call is body. Undefined when the code is not in that shape.
 */
export function readTrack(source: string, ownCalls?: number): ReadTrack | undefined {
  const chain = readChain(source);
  if (!chain || chain.head.name !== 'note') return undefined;
  const notesText = chain.head.args.match(SEQUENCE)?.[1];
  const slow = chain.calls[0];
  if (notesText === undefined || slow?.name !== 'slow' || !/^\d+$/.test(slow.args)) return undefined;
  const bars = Number(slow.args);
  const notes = readTokens(notesText);
  if (!notes || !notes.every(token => token.value === '~' || readPitches(token.value))) return undefined;
  const envelopes: TrackBody['envelopes'] = {};
  let index = 1;
  for (; index < chain.calls.length; index++) {
    const call = chain.calls[index];
    if (!(ENVELOPES as readonly string[]).includes(call.name)) break;
    const match = call.args.match(SLOWED);
    if (!match || Number(match[2]) !== bars) return undefined;
    const tokens = readTokens(match[1]);
    if (!tokens || !tokens.every(token => Number.isFinite(Number(token.value)))) return undefined;
    envelopes[call.name as Envelope] = tokens;
  }
  if (!envelopes.velocity) return undefined;
  const rest = chain.calls.slice(index);
  const own = ownCalls === undefined ? rest.length : ownCalls;
  if (own > rest.length) return undefined;
  const bodyEnd = chain.ends[index + own];
  return {
    body: { bars, notes, envelopes, calls: rest.slice(0, own) },
    wrapper: rest.slice(own),
    bodyText: chain.text.slice(0, bodyEnd),
    wrapperText: chain.text.slice(bodyEnd).trim(),
  };
}

/** The pitches of a note token (`D5` or `[D4,F4]`), or undefined. */
function readPitches(value: string): string[] | undefined {
  const inner = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  const pitches = inner.split(',');
  return pitches.every(pitch => PITCH.test(pitch)) ? pitches : undefined;
}

/** Each token's onset and length, in bars. */
function timed(tokens: Token[], bars: number): { at: number; length: number; token: Token; index: number }[] {
  const total = tokens.reduce((sum, token) => sum + token.weight, 0);
  let steps = 0;
  return tokens.map((token, index) => {
    const at = (steps / total) * bars;
    steps += token.weight;
    return { at, length: (token.weight / total) * bars, token, index };
  });
}

/** The value a sequence holds at a point in time. */
function valueAt(tokens: Token[], bars: number, at: number): number | undefined {
  const found = timed(tokens, bars).find(entry => entry.at <= at + 1e-9 && at < entry.at + entry.length - 1e-9);
  return found ? Number(found.token.value) : undefined;
}

/** The sounding notes of a body with their per-note values. */
export function bodyNotes(body: TrackBody): TrackNote[] {
  return timed(body.notes, body.bars).flatMap(({ at, length, token }) => {
    const pitches = readPitches(token.value);
    if (!pitches) return [];
    const values: TrackNote['values'] = {};
    for (const field of ENVELOPES) {
      const tokens = body.envelopes[field];
      if (tokens) {
        const value = valueAt(tokens, body.bars, at);
        if (value !== undefined) values[field] = value;
      }
    }
    return [{ at, length, pitches, values }];
  });
}

const near = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;
/** Per-note values are written to two decimals (envelope seconds to three). */
const VALUE_TOLERANCE = 0.0051;

export function sameTiming(a: TrackNote, b: TrackNote): boolean {
  return near(a.at, b.at) && near(a.length, b.length) && a.pitches.join() === b.pitches.join();
}

/** Whether two bodies play the same: same notes, per-note values within `tolerance`, same calls. Layout and spelling of numbers aside. */
export function sameBody(a: TrackBody, b: TrackBody, tolerance = VALUE_TOLERANCE): boolean {
  if (!near(a.bars, b.bars) || !sameCalls(a.calls, b.calls)) return false;
  const left = bodyNotes(a);
  const right = bodyNotes(b);
  return left.length === right.length && left.every((note, index) => {
    const other = right[index];
    return sameTiming(note, other) && ENVELOPES.every(field => {
      const x = note.values[field] ?? defaultValue(field);
      const y = other.values[field] ?? defaultValue(field);
      return x === undefined || y === undefined ? x === y : Math.abs(x - y) <= tolerance + 1e-9;
    });
  });
}

/** What a note gets when its track has no sequence for the field. */
function defaultValue(field: Envelope): number | undefined {
  return field === 'clip' ? 1 : undefined;
}

export function sameCalls(a: Call[], b: Call[]): boolean {
  return a.length === b.length && a.every((call, index) => call.name === b[index].name && sameArgs(call.args, b[index].args));
}

function sameArgs(a: string, b: string): boolean {
  if (a === b) return true;
  const x = Number(a);
  const y = Number(b);
  if (a.trim() && b.trim() && Number.isFinite(x) && Number.isFinite(y)) return near(x, y, 1e-9);
  return a.replace(/'/g, '"') === b.replace(/'/g, '"');
}

/**
 * Sets single notes' values in a track's code, keeping its layout: each value
 * replaces the token of its sequence at the note's onset. Returns undefined
 * when a sequence or onset is not there.
 */
export function setNoteValues(code: string, values: { at: number; field: Envelope; value: number }[]): string | undefined {
  const track = readTrack(code);
  if (!track) return undefined;
  let result = code;
  for (const field of ENVELOPES) {
    const wanted = values.filter(entry => entry.field === field);
    if (!wanted.length) continue;
    const tokens = track.body.envelopes[field];
    if (!tokens) return undefined;
    const entries = timed(tokens, track.body.bars);
    const replace = new Map<number, string>();
    for (const entry of wanted) {
      const found = entries.find(item => near(item.at, entry.at));
      if (!found) return undefined;
      replace.set(found.index, formatValue(entry.value, field));
    }
    const replaced = replaceSequenceTokens(result, field, replace);
    if (replaced === undefined) return undefined;
    result = replaced;
  }
  return result;
}

function formatValue(value: number, field: Envelope): string {
  return field === 'velocity' ? value.toFixed(2) : String(Math.round(value * 1000) / 1000);
}

/** Replaces tokens (by index) inside the `.field(`…`)` sequence of the code, leaving everything else as written. */
function replaceSequenceTokens(code: string, field: Envelope, replace: Map<number, string>): string | undefined {
  const call = new RegExp(`\\.\\s*${field}\\s*\\(\\s*\``).exec(code);
  if (!call) return undefined;
  const start = call.index + call[0].length;
  const end = code.indexOf('`', start);
  if (end < 0) return undefined;
  let index = 0;
  const inner = code.slice(start, end).replace(/[^\s]+/g, token => {
    const next = replace.get(index++);
    if (next === undefined) return token;
    const weight = token.match(/@\d+$/)?.[0] ?? '';
    return `${next}${weight}`;
  });
  return code.slice(0, start) + inner + code.slice(end);
}
