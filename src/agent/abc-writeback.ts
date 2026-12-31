// Hand edits to score tracks, written back into the score.
//
// A run starts from the code the user last saw, which they may have edited by
// hand. For each layer that the kept score produced, the edit is sorted:
//
// - calls chained on after the score's code (`.late(1/8)`) are the wrapper:
//   the code keeps them and the score is untouched;
// - a changed sound, gain or numeric effect goes back onto the voice's V: line;
// - changed notes go back into the bars of the voice that hold them, those
//   bars rewritten from the notes and the rest of the voice left as written;
// - per-note values the score cannot write (velocity, clip, attack, release)
//   are kept as overrides laid over what the score produces.
//
// Every write-back is proven by translating the new score again: with its
// overrides laid on, it must play exactly what the code plays. A layer that
// fails, or whose code is no longer in the score's shape, leaves the score and
// belongs to the code from then on.

import { keyAccidentals, layerName, translateAbc, type ScoreHeader } from './abc-score';
import { normalizeTrack, scoreShaped } from './score-integrity';
import { headerMeter, parseScore } from './parser';
import { normalizeGmSampleNames } from '../lib/sample-allowlist';
import {
  ENVELOPES, bodyNotes, readChain, readTrack, sameBody, sameTiming, setNoteValues,
  type Call, type ReadTrack, type TrackNote,
} from './track-model';
import { composeAbc, forget, wrapperOf, type LayerSyncNote, type NoteOverride, type ScoreSource } from './score-source';

// ----- writing notes as ABC --------------------------------------------------

/** The accidental the key signature gives each letter, as the translation reads K:; none for a key it cannot read. */
export function keySignature(key: string | undefined): Record<string, number> {
  try {
    return keyAccidentals((key ?? '').replace(/\b(clef|middle|transpose)=\S+/g, ''));
  } catch {
    return {};
  }
}

/** Length units in one bar, as the translation reads M: and L:. */
export function unitsPerBar(header: ScoreHeader): number {
  const meter = header.M?.trim();
  const common = meter?.match(/^C(\|)?$/);
  const ratio = (text: string) => {
    const [num, den] = text.split('/').map(Number);
    return den ? num / den : num;
  };
  const length = !meter ? 1 : common ? 1 : ratio(meter);
  const unit = header.L ? ratio(header.L.trim()) : length < 0.75 ? 1 / 16 : 1 / 8;
  return length / unit;
}

/** A length in units as ABC writes it after a note: '', 2, 3/2, /2, 2/3. */
export function abcLength(units: number): string | undefined {
  for (let den = 1; den <= 96; den++) {
    const num = units * den;
    if (Math.abs(num - Math.round(num)) > 1e-6) continue;
    const n = Math.round(num);
    if (n <= 0) return undefined;
    if (den === 1) return n === 1 ? '' : String(n);
    return `${n === 1 ? '' : n}/${den}`;
  }
  return undefined;
}

const PITCH = /^([A-G])(#|b)?(-?\d)$/;

/** A pitch as ABC writes it, given what the bar has already set; updates the bar's accidentals. */
function abcPitch(pitch: string, signature: Record<string, number>, bar: Record<string, number>): string | undefined {
  const match = pitch.match(PITCH);
  if (!match) return undefined;
  const [, letter, mark, octaveText] = match;
  const octave = Number(octaveText);
  const accidental = mark === '#' ? 1 : mark === 'b' ? -1 : 0;
  const slot = `${letter}${octave}`;
  const implied = bar[slot] ?? signature[letter] ?? 0;
  let prefix = '';
  if (accidental !== implied) {
    prefix = accidental === 1 ? '^' : accidental === -1 ? '_' : '=';
    bar[slot] = accidental;
  }
  const name = octave >= 5 ? letter.toLowerCase() + "'".repeat(octave - 5) : letter + ','.repeat(Math.max(0, 4 - octave));
  return `${prefix}${name}`;
}

/**
 * Bars of notes written as ABC, one string per bar: rests fill the gaps, a
 * note held over a bar line is tied across it. Undefined when a length or
 * pitch cannot be written.
 */
export function writeBars(notes: TrackNote[], from: number, to: number, header: ScoreHeader): string[] | undefined {
  const units = unitsPerBar(header);
  const signature = keySignature(header.K);
  const bars: string[] = [];
  for (let bar = from; bar < to; bar++) {
    const accidentals: Record<string, number> = {};
    const parts: string[] = [];
    let time = bar;
    const inBar = notes
      .filter(note => note.at < bar + 1 - 1e-9 && note.at + note.length > bar + 1e-9)
      .sort((a, b) => a.at - b.at);
    const rest = (length: number) => {
      const text = abcLength(length * units);
      if (text === undefined) return false;
      parts.push(`z${text}`);
      return true;
    };
    for (const note of inBar) {
      const start = Math.max(note.at, bar);
      if (start < time - 1e-9) return undefined; // overlapping notes are not one voice
      if (start > time + 1e-9 && !rest(start - time)) return undefined;
      const end = Math.min(note.at + note.length, bar + 1);
      const length = abcLength((end - start) * units);
      if (length === undefined) return undefined;
      const pitches = note.pitches.map(pitch => abcPitch(pitch, signature, accidentals));
      if (pitches.some(pitch => pitch === undefined)) return undefined;
      const tie = note.at + note.length > bar + 1 + 1e-9 ? '-' : '';
      parts.push(pitches.length === 1 ? `${pitches[0]}${length}${tie}` : `[${pitches.join('')}]${length}${tie}`);
      time = end;
    }
    if (time < bar + 1 - 1e-9 && !rest(bar + 1 - time)) return undefined;
    bars.push(parts.join(' '));
  }
  return bars;
}

// ----- the bars of a voice's text --------------------------------------------

interface VoiceBar {
  /** Where the bar's text starts and ends in the voice text (bar lines excluded). */
  start: number;
  end: number;
}

const BAR_LINE = /^(?::*\|[|\]:]*\d*|\[\||::)/;

/**
 * The bars of a voice as written, in order. Undefined when the voice holds
 * what a bar-by-bar rewrite cannot keep straight: repeats, multi-bar rests,
 * inline voice or key changes.
 */
export function voiceBarsOf(text: string): { head: number; bars: VoiceBar[] } | undefined {
  const lines = text.split('\n');
  const headLines = lines.findIndex(line => !/^\s*[A-Za-z]:/.test(line) && line.trim() && !/^\s*%/.test(line));
  if (headLines < 0) return undefined;
  const head = lines.slice(0, headLines).reduce((sum, line) => sum + line.length + 1, 0);
  const bars: VoiceBar[] = [];
  let start = head;
  let content = false;
  let i = head;
  const close = (end: number) => {
    if (content) bars.push({ start, end });
    content = false;
  };
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);
    if (ch === '%') { const eol = text.indexOf('\n', i); i = eol < 0 ? text.length : eol; continue; }
    if (ch === '"' || ch === '!' || ch === '+' || ch === '{') {
      const end = text.indexOf(ch === '{' ? '}' : ch, i + 1);
      if (end < 0) return undefined;
      i = end + 1;
      continue;
    }
    const field = rest.match(/^\[([A-Za-z]):[^\]]*\]/);
    if (field) {
      if (field[1] === 'V' || field[1] === 'K' || field[1] === 'M' || field[1] === 'L') return undefined;
      i += field[0].length;
      continue;
    }
    if (/^\[\d/.test(rest)) return undefined;
    const line = rest.match(BAR_LINE);
    if (line) {
      if (/[:\d]/.test(line[0])) return undefined;
      close(i);
      i += line[0].length;
      start = i;
      continue;
    }
    if (/^\s*[A-Za-z]:/.test(rest) && (i === 0 || text[i - 1] === '\n')) return undefined;
    if (ch === 'Z' || ch === 'X') return undefined;
    if (!/\s/.test(ch)) content = true;
    i++;
  }
  close(text.length);
  return { head, bars };
}

/** The marks a bar carries that are not notes: dynamics, hairpins, chord symbols. */
function barMarks(text: string): string[] {
  return text.match(/![^!]*!|\+[^+]*\+|"[^"]*"/g) ?? [];
}

/** Replaces bars of a voice's text with new contents, keeping each bar's marks and the layout around them. */
function replaceBars(text: string, bars: VoiceBar[], replace: Map<number, string>): string {
  let result = text;
  for (const [index, contents] of [...replace].sort((a, b) => b[0] - a[0])) {
    const bar = bars[index];
    const old = text.slice(bar.start, bar.end);
    const lead = old.match(/^\s*/)![0];
    const trail = old.match(/\s*$/)![0];
    const marks = barMarks(old);
    result = result.slice(0, bar.start) + lead + [...marks, contents].join(' ') + trail + result.slice(bar.end);
  }
  return result;
}

// ----- syncing a hand-edited layer -------------------------------------------

export type LayerSync = LayerSyncNote;

export interface SyncResult {
  source?: ScoreSource;
  layers: Record<string, LayerSync>;
}

const ATTRIBUTE_OF: Record<string, string> = { s: 'sound', gain: 'gain' };

/** The voice's V: line with an attribute set; undefined when the voice has no V: line. */
function setAttribute(voice: string, name: string, value: string): string | undefined {
  const lines = voice.split('\n');
  const index = lines.findIndex(line => /^\s*V:/.test(line));
  if (index < 0) return undefined;
  const written = /[\s"]/.test(value) ? `"${value}"` : value;
  const attribute = new RegExp(`(\\s)${name}\\s*=\\s*(?:"[^"]*"|\\S+)`);
  lines[index] = attribute.test(lines[index])
    ? lines[index].replace(attribute, `$1${name}=${written}`)
    : `${lines[index]} ${name}=${written}`;
  return lines.join('\n');
}

/** The value of a call as a V: attribute, or undefined when it is not a plain value. */
function attributeValue(call: Call): string | undefined {
  const quoted = call.args.match(/^["']([^"']*)["']$/);
  if (quoted) return call.name === 's' ? quoted[1] : undefined;
  return Number.isFinite(Number(call.args)) && call.args.trim() ? call.args.trim() : undefined;
}

/** The bars a note list differs in from another: a bar differs when the notes sounding in it do. */
function changedBars(before: TrackNote[], after: TrackNote[], bars: number): number[] {
  const touching = (notes: TrackNote[], bar: number) => notes.filter(note => note.at < bar + 1 - 1e-9 && note.at + note.length > bar + 1e-9);
  const changed: number[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const a = touching(before, bar);
    const b = touching(after, bar);
    if (a.length !== b.length || a.some((note, index) => !sameTiming(note, b[index]))) changed.push(bar);
  }
  return changed;
}

/** Widens a set of bars so no note crosses into or out of a run of them. */
function closeOverTies(bars: number[], notes: TrackNote[][], count: number): number[] {
  const set = new Set(bars);
  let grew = true;
  while (grew) {
    grew = false;
    for (const list of notes) {
      for (const note of list) {
        const first = Math.floor(note.at + 1e-9);
        const last = Math.min(count - 1, Math.ceil(note.at + note.length - 1e-9) - 1);
        const span = Array.from({ length: last - first + 1 }, (_, k) => first + k);
        if (span.some(bar => set.has(bar)) && span.some(bar => !set.has(bar))) {
          span.forEach(bar => set.add(bar));
          grew = true;
        }
      }
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** What the score's text would make of a voice, with the rest of the score as kept. */
function translateVoice(source: ScoreSource, name: string, voice: string, code: string): { code: string; pickup: boolean } | undefined {
  try {
    const abc = composeAbc({ ...source, voices: { ...source.voices, [name]: voice } }, code);
    if (!abc) return undefined;
    const translation = translateAbc(abc);
    const track = translation.tracks.find(item => item.name === name);
    return track ? { code: normalizeGmSampleNames(track.code), pickup: translation.pickup } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How far a value the user left alone may drift when the score is performed
 * again: changed notes reshape the phrase around them by a few hundredths, too
 * little to hear and not something the user set.
 */
export const PERFORMANCE_DRIFT = 0.06;

/**
 * Every per-note value the code plays that the score's translation does not;
 * undefined when one cannot be laid on. With the layer as the score last made
 * it (`previous`), a value the user did not change is kept only when the new
 * performance moves it by more than PERFORMANCE_DRIFT.
 */
function overridesFor(generated: ReadTrack, current: ReadTrack, previous?: ReadTrack): NoteOverride[] | undefined {
  const made = bodyNotes(generated.body);
  const played = bodyNotes(current.body);
  if (made.length !== played.length || made.some((note, index) => !sameTiming(note, played[index]))) return undefined;
  const before = previous ? bodyNotes(previous.body) : [];
  const overrides: NoteOverride[] = [];
  made.forEach((note, index) => {
    for (const field of ENVELOPES) {
      const want = played[index].values[field];
      const have = note.values[field];
      if (want === undefined) {
        if (have !== undefined && !(field === 'clip' && have === 1)) overrides.push({ at: note.at, field, value: field === 'clip' ? 1 : have });
        continue;
      }
      if (have !== undefined && Math.abs(have - want) <= 0.0051) continue;
      const was = before.find(old => Math.abs(old.at - note.at) < 1e-6)?.values[field];
      const untouched = was !== undefined && Math.abs(was - want) <= 0.0051;
      if (untouched && have !== undefined && Math.abs(have - want) <= PERFORMANCE_DRIFT) continue;
      overrides.push({ at: note.at, field, value: want });
    }
  });
  return overrides;
}

/** A score track's code with its overrides laid on; undefined when one cannot be. */
export function applyOverrides(code: string, overrides: NoteOverride[] | undefined): string | undefined {
  return overrides?.length ? setNoteValues(code, overrides) : code;
}

/**
 * Writes a hand edit of one layer back into the score, or says why it cannot.
 * `current` is the layer's code; `source` is the kept score, which this
 * updates in place when the edit is written back.
 */
function syncLayer(source: ScoreSource, name: string, current: string, code: string): LayerSync {
  const generated = source.generated[name];
  const text = normalizeTrack(current);
  // Calls chained on after the score's code, the code untouched otherwise.
  const wrapper = wrapperOf(generated, text);
  if (wrapper === '') return { kind: 'kept' };
  if (wrapper !== undefined && readChain(text)) return { kind: 'wrapped', wrapper };
  const voice = source.voices[name];
  if (!voice) return { kind: 'left', reason: 'drums' };
  const before = readTrack(generated);
  if (!before) return { kind: 'left', reason: 'shape' };
  const after = readTrack(current, before.body.calls.length);
  if (!after) return readTrack(current) ? adoptWhole(source, name, current, code, []) : { kind: 'left', reason: 'shape' };
  if (after.body.calls.some((call, index) => call.name !== before.body.calls[index].name)) return adoptWhole(source, name, current, code, []);

  // Sound, gain and effects onto the V: line.
  let text2 = voice;
  const attributes: string[] = [];
  for (const [index, call] of after.body.calls.entries()) {
    const was = before.body.calls[index];
    if (call.args === was.args) continue;
    const value = attributeValue(call);
    const next = value === undefined ? undefined : setAttribute(text2, ATTRIBUTE_OF[call.name] ?? call.name, value);
    if (next === undefined) return adoptWhole(source, name, current, code, []);
    text2 = next;
    attributes.push(call.name);
  }

  // Notes into the bars that hold them.
  const was = bodyNotes(before.body);
  const now = bodyNotes(after.body);
  const count = Math.max(before.body.bars, after.body.bars);
  let bars = changedBars(was, now, count);
  if (bars.length) {
    const rewritten = rewriteBars(source, name, text2, voice, code, was, now, bars, before.body.bars, after.body.bars);
    if (rewritten === undefined) return adoptWhole(source, name, current, code, bars.map(bar => bar + 1));
    ({ text: text2, bars } = rewritten);
  }

  // The proof: the new score, with its overrides, plays what the code plays.
  const translated = translateVoice(source, name, text2, code);
  const made = translated && readTrack(translated.code);
  if (!made) return adoptWhole(source, name, current, code, bars.map(bar => bar + 1));
  const overrides = overridesFor(made, after, before);
  const laid = overrides && applyOverrides(translated.code, overrides);
  const check = laid && readTrack(laid, made.body.calls.length);
  if (!overrides || !check || !sameBody(check.body, after.body, PERFORMANCE_DRIFT)) return adoptWhole(source, name, current, code, bars.map(bar => bar + 1));

  source.voices[name] = text2;
  source.generated[name] = after.bodyText;
  if (overrides.length) (source.overrides ??= {})[name] = overrides;
  else if (source.overrides) delete source.overrides[name];
  return {
    kind: 'written-back', bars: bars.map(bar => bar + 1), attributes, overrides: overrides.length,
    ...(after.wrapperText && { wrapper: after.wrapperText }),
  };
}

/** The voice's text with the changed bars rewritten from the notes; undefined when a bar-by-bar rewrite cannot hold the change. */
function rewriteBars(source: ScoreSource, name: string, text: string, voice: string, code: string,
  was: TrackNote[], now: TrackNote[], changed: number[], barsBefore: number, barsAfter: number): { text: string; bars: number[] } | undefined {
  if (barsAfter !== barsBefore) return undefined;
  const bars = closeOverTies(changed, [was, now], barsAfter);
  const layout = voiceBarsOf(text);
  if (!layout || layout.bars.length !== barsAfter) return undefined;
  if (bars.includes(0) && translateVoice(source, name, voice, code)?.pickup) return undefined;
  const written = writeBars(now, bars[0], bars.at(-1)! + 1, source.header);
  if (!written) return undefined;
  return { text: replaceBars(text, layout.bars, new Map(bars.map(bar => [bar, written[bar - bars[0]]]))), bars };
}

/** A hand-edited layer the bars of its voice cannot take, written out again as a whole voice; left to the code when even that fails. */
function adoptWhole(source: ScoreSource, name: string, current: string, code: string, bars: number[]): LayerSync {
  const adopted = adoptLayer(source, name, current, code);
  if (!adopted) return { kind: 'left', reason: 'notes' };
  return {
    kind: 'written-back', bars, attributes: [], overrides: adopted.overrides,
    ...(adopted.wrapper && { wrapper: adopted.wrapper }),
  };
}

// ----- taking a layer into the score -----------------------------------------

const MAJOR_KEYS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb'];

/** The major key whose signature leaves the fewest accidentals to write for these notes. */
export function fittingKey(notes: TrackNote[]): string {
  const spelled = notes.flatMap(note => note.pitches).map(pitch => pitch.match(PITCH)).filter(Boolean) as RegExpMatchArray[];
  let best = { key: 'C', cost: Infinity };
  for (const key of MAJOR_KEYS) {
    const signature = keySignature(key);
    const cost = spelled.filter(([, letter, mark]) => (mark === '#' ? 1 : mark === 'b' ? -1 : 0) !== (signature[letter] ?? 0)).length;
    if (cost < best.cost) best = { key, cost };
  }
  return best.key;
}

/** A call written as a V: line attribute: the sound, or a plain number. */
function asAttribute(call: Call): string | undefined {
  const value = attributeValue(call);
  if (value === undefined) return undefined;
  const name = ATTRIBUTE_OF[call.name] ?? call.name;
  return `${name}=${/[\s"]/.test(value) ? `"${value}"` : value}`;
}

/**
 * Takes a layer in the score's shape into the score as a whole voice: its
 * notes written bar by bar, its sound and effects on the V: line, the calls
 * after those kept as its wrapper, and every value the score cannot write as
 * an override. Updates `source` in place; undefined, leaving it alone, when the
 * new voice would not play exactly what the layer plays.
 */
export function adoptLayer(source: ScoreSource, name: string, current: string, code: string): { overrides: number; wrapper: string } | undefined {
  const all = readTrack(current);
  if (!all || layerName(name) !== name) return undefined;
  const simple = all.body.calls.findIndex(call => asAttribute(call) === undefined);
  const track = readTrack(current, simple < 0 ? all.body.calls.length : simple);
  if (!track || track.body.calls[0]?.name !== 's' || track.body.calls[1]?.name !== 'gain') return undefined;
  const bars = writeBars(bodyNotes(track.body), 0, track.body.bars, source.header);
  if (!bars) return undefined;
  const attributes = track.body.calls.map(asAttribute);
  const voice = `V:${name} ${attributes.join(' ')}\n${bars.join(' | ')} |`;
  const translated = translateVoice(source, name, voice, code);
  const made = translated && readTrack(translated.code);
  const overrides = made && overridesFor(made, track);
  const laid = overrides && applyOverrides(translated.code, overrides);
  const check = laid && readTrack(laid, made.body.calls.length);
  if (!overrides || !check || !sameBody(check.body, track.body)) return undefined;
  source.voices[name] = voice;
  source.generated[name] = track.bodyText;
  if (overrides.length) (source.overrides ??= {})[name] = overrides;
  else if (source.overrides) delete source.overrides[name];
  return { overrides: overrides.length, wrapper: track.wrapperText };
}

/** The header of a score begun from code: the meter its top comment states, eighth-note units, the key that fits its notes. */
function headerFor(code: string, layers: string[]): ScoreSource['header'] {
  const meter = headerMeter(code);
  const notes = layers.flatMap(layer => {
    const track = readTrack(layer);
    return track ? bodyNotes(track.body) : [];
  });
  return { M: meter ? `${meter.beats}/${meter.unit}` : '4/4', L: '1/8', K: fittingKey(notes) };
}

/**
 * Brings the kept score up to the code a run starts from. Layers that still
 * read as the score made them are kept; hand edits are written back where the
 * score can hold them; other layers leave the score.
 */
export function syncScore(source: ScoreSource | undefined, code: string): SyncResult {
  const layers: Record<string, LayerSync> = {};
  let present: Map<string, string>;
  try {
    present = new Map(parseScore(code).layers.map(layer => [layer.name, layer.source]));
  } catch {
    return { ...(source && { source }), layers };
  }
  // Layers in the score's shape that no kept score covers (a piece from before
  // scores were kept, or a layer the score could not hold before) are taken in.
  const outside = [...present].filter(([name, text]) => !source?.generated[name] && scoreShaped(text)).map(([name]) => name);
  const next: ScoreSource = source ? structuredClone(source)
    : { header: headerFor(code, outside.map(name => present.get(name)!)), voices: {}, generated: {} };
  for (const name of Object.keys(next.generated)) {
    const current = present.get(name);
    if (current === undefined) {
      forget(next, name);
      continue;
    }
    const result = syncLayer(next, name, current, code);
    layers[name] = result;
    if (result.kind === 'left') forget(next, name);
  }
  for (const name of outside) {
    if (adoptLayer(next, name, present.get(name)!, code)) layers[name] = { kind: 'adopted' };
  }
  for (const name of Object.keys(next.voices)) if (!(name in next.generated)) delete next.voices[name];
  if (next.drums) {
    for (const name of Object.keys(next.drums.voices)) if (!(name in next.generated)) delete next.drums.voices[name];
    if (!Object.keys(next.drums.voices).length) delete next.drums;
  }
  if (next.overrides && !Object.keys(next.overrides).length) delete next.overrides;
  return { ...(Object.keys(next.generated).length && { source: next }), layers };
}

/**
 * A voice's overrides carried over to its rewritten track: those on notes in
 * bars the rewrite left as they were are laid on the new code; the rest are
 * dropped with the bars they were in.
 */
export function carryOverrides(previous: string, code: string, overrides: NoteOverride[] | undefined): { code: string; kept: NoteOverride[]; dropped: number } {
  if (!overrides?.length) return { code, kept: [], dropped: 0 };
  const before = readTrack(previous);
  const after = readTrack(code);
  if (!before || !after) return { code, kept: [], dropped: overrides.length };
  const was = bodyNotes(before.body);
  const now = bodyNotes(after.body);
  const changed = new Set(changedBars(was, now, Math.max(before.body.bars, after.body.bars)));
  const kept = overrides.filter(override => !changed.has(Math.floor(override.at + 1e-9))
    && now.some(note => Math.abs(note.at - override.at) < 1e-6));
  const laid = applyOverrides(code, kept);
  return laid === undefined ? { code, kept: [], dropped: overrides.length } : { code: laid, kept, dropped: overrides.length - kept.length };
}
