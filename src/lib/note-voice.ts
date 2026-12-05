import { parseScore } from '../agent/parser';

/**
 * Which instrument a note named in a reply should be heard on: the layer of the
 * piece that plays that note, as its `.s()` / `.sound()` names it.
 *
 * A reply that says "旋律停在 F#4" means the melody's F#4, so the layer whose
 * notes include that exact pitch wins; then one that has the pitch in another
 * octave; then the first layer that plays notes at all. A layer with notes and
 * no sound plays Strudel's default synth.
 *
 * A reply can also name the layer outright — `{B4@pad}`, `{钢琴@piano}` (see
 * music-text.tsx) — and then that layer's sound is used, with no guessing.
 */

export interface NoteVoice {
  sound: string;
  variant?: number;
}

const DEFAULT_SYNTH = 'triangle';
const STEPS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const NOTE_TOKEN = /(?<![A-Za-z])([A-Ga-g])([#bs♯♭]{0,2})(-1|\d)(?![\w#])/g;
const NOTE_CALL = /\b(?:note|n)\(\s*(["'`])([\s\S]*?)\1/g;
// `.s("gm_piano")` on a pitched layer; a drum layer starts with `s(\`…\`)` itself.
const SOUND_CALL = /(?<![\w$])(?:s|sound)\(\s*(["'`])([\s\S]*?)\1/;
const BANK_CALL = /\.bank\(\s*(["'`])([\s\S]*?)\1/;

/** MIDI number of a note name such as `F#4`, `eb3` or `Cs5`; NaN if it is not one. */
export function midiOf(name: string): number {
  const match = /^([A-Ga-g])([#bs♯♭]{0,2})(-1|\d)$/.exec(name.trim());
  if (!match) return NaN;
  const [, letter, accidentals, octave] = match;
  let semitone = STEPS[letter.toLowerCase()];
  for (const accidental of accidentals) semitone += accidental === 'b' || accidental === '♭' ? -1 : 1;
  return (Number(octave) + 1) * 12 + semitone;
}

/** The spelling Strudel takes: lower case, `#` and `b`. */
export function strudelNoteName(name: string): string {
  return name.trim().replace(/♯/g, '#').replace(/♭/g, 'b').toLowerCase();
}

export function notesIn(source: string): number[] {
  const notes: number[] = [];
  for (const [, , mini] of source.matchAll(NOTE_CALL)) {
    for (const token of mini.matchAll(NOTE_TOKEN)) {
      const midi = midiOf(token[1] + token[2] + token[3]);
      if (Number.isFinite(midi)) notes.push(midi);
    }
  }
  return notes;
}

/** The sound a layer plays, as superdough names it: a bank prefixes the sample (`RolandTR808_bd`). */
export function voiceIn(source: string): NoteVoice {
  const mini = SOUND_CALL.exec(source)?.[2];
  const first = mini?.match(/[A-Za-z][\w-]*(?::\d+)?/)?.[0];
  if (!first) return { sound: DEFAULT_SYNTH };
  const [name, variant] = first.split(':');
  const bank = BANK_CALL.exec(source)?.[2].match(/[A-Za-z][\w-]*/)?.[0];
  const sound = bank ? `${bank}_${name}` : name;
  return variant === undefined ? { sound } : { sound, variant: Number(variant) };
}

/**
 * The layer a reply tagged a note or instrument with: by its `@layer` name,
 * else by the sound it plays (`gm_piano`, `bd`, `RolandTR808_bd`). Null when
 * the piece has no such layer.
 */
export function layerNamed(code: string, ref: string): { voice: NoteVoice; notes: number[] } | null {
  const wanted = ref.trim().toLowerCase();
  if (!wanted) return null;
  const layers = parseScore(code).layers.map(layer => ({ name: layer.name, source: layer.source, voice: voiceIn(layer.source) }));
  const soundOf = (voice: NoteVoice) => [voice.sound, voice.sound.replace(/^[^_]+_/, '')].map(name => name.toLowerCase());
  const layer = layers.find(candidate => candidate.name.toLowerCase() === wanted)
    ?? layers.find(candidate => SOUND_CALL.test(candidate.source) && soundOf(candidate.voice).includes(wanted.replace(/:\d+$/, '')));
  return layer ? { voice: layer.voice, notes: notesIn(layer.source) } : null;
}

/** An instrument named in a reply: its layer's sound, on a note from the middle of what that layer plays. */
export function soundForLayer(code: string, ref: string): (NoteVoice & { note?: string }) | null {
  const layer = layerNamed(code, ref);
  if (!layer) return null;
  if (!layer.notes.length) return layer.voice;
  const sorted = [...layer.notes].sort((a, b) => a - b);
  return { ...layer.voice, note: noteNameOf(sorted[Math.floor(sorted.length / 2)]) };
}

export function voiceForNote(code: string, note: string, layerRef?: string): NoteVoice {
  const tagged = layerRef ? layerNamed(code, layerRef) : null;
  if (tagged) return tagged.voice;
  const target = midiOf(note);
  const score = parseScore(code);
  const sources = score.layers.length ? score.layers.map(layer => layer.source) : [code];
  const playing = sources
    .map(source => ({ source, notes: notesIn(source) }))
    .filter(layer => layer.notes.length > 0);
  const chosen = playing.find(layer => layer.notes.includes(target))
    ?? playing.find(layer => layer.notes.some(midi => (midi - target) % 12 === 0))
    ?? playing[0];
  return chosen ? voiceIn(chosen.source) : { sound: DEFAULT_SYNTH };
}

// Intervals above the root, by the chord-name suffix a reply writes.
const QUALITIES: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8],
  sus: [0, 5, 7], sus2: [0, 2, 7], sus4: [0, 5, 7],
  6: [0, 4, 7, 9], m6: [0, 3, 7, 9], min6: [0, 3, 7, 9],
  7: [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], min7: [0, 3, 7, 10], dim7: [0, 3, 6, 9], aug7: [0, 4, 8, 10],
  9: [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], min9: [0, 3, 7, 10, 14],
  11: [0, 7, 10, 14, 17], m11: [0, 3, 7, 10, 14, 17], maj11: [0, 4, 7, 11, 14, 17],
  13: [0, 4, 10, 14, 21], m13: [0, 3, 7, 10, 14, 21], maj13: [0, 4, 7, 11, 14, 21],
  maj: [0, 4, 7], maj6: [0, 4, 7, 9],
  add2: [0, 2, 4, 7], add4: [0, 4, 5, 7], add6: [0, 4, 7, 9], add9: [0, 4, 7, 14], add11: [0, 4, 7, 17], add13: [0, 4, 7, 21],
};

const CHORD_NAME = /^([A-G])([#b♯♭]{0,2})([a-z0-9]*)(?:\/([A-G])([#b♯♭]{0,2}))?$/;

/** MIDI notes of a chord name such as `Dadd9`, `F#m7` or `G/B`, rooted around C3; empty if it is not one. */
export function chordNotes(name: string): number[] {
  const match = CHORD_NAME.exec(name.trim());
  if (!match) return [];
  const [, letter, accidentals, quality, bassLetter, bassAccidentals] = match;
  const intervals = QUALITIES[quality];
  if (!intervals) return [];
  const root = midiOf(`${letter}${accidentals}3`);
  const notes = intervals.map(interval => root + interval);
  if (bassLetter) {
    let bass = midiOf(`${bassLetter}${bassAccidentals ?? ''}2`);
    while (bass + 12 < root) bass += 12;
    notes.unshift(bass);
  }
  return notes;
}

const NAMES = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];

/** Strudel's spelling of a MIDI note. */
export function noteNameOf(midi: number): string {
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

/**
 * The instrument a chord named in a reply should be heard on: the layer that
 * plays chords (stacked notes, `chord()`, `.voicing()`), preferring the one
 * whose notes share most of this chord's pitch classes; else the first layer
 * that plays notes.
 */
export function voiceForChord(code: string, notes: number[]): NoteVoice {
  const classes = new Set(notes.map(midi => ((midi % 12) + 12) % 12));
  const score = parseScore(code);
  const sources = score.layers.length ? score.layers.map(layer => layer.source) : [code];
  let best: { source: string; rank: number } | null = null;
  for (const source of sources) {
    const layerNotes = notesIn(source);
    const chordal = /\bchord\(|\.voicing\(|\[[^\]]*,[^\]]*\]/.test(source);
    if (!layerNotes.length && !chordal) continue;
    const shared = new Set(layerNotes.map(midi => ((midi % 12) + 12) % 12).filter(pc => classes.has(pc))).size;
    const rank = (chordal ? 100 : 0) + shared;
    if (!best || rank > best.rank) best = { source, rank };
  }
  return best ? voiceIn(best.source) : { sound: DEFAULT_SYNTH };
}
