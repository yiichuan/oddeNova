/**
 * GM Soundfont loader for Strudel.
 * Ported from strudel's packages/soundfonts/fontloader.mjs (codeberg.org/uzu/strudel).
 *
 * Fetches webaudiofontdata JS files from felixroos.github.io and registers each
 * GM instrument via superdough's registerSound(), making gm_* names available
 * in s("...") / .s("...") patterns.
 *
 * Call registerSoundfonts() once in the prebake function.
 */

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — gm-fonts.js is a plain JS ESM file with no type declarations
import gm from './gm-fonts.js';
import { GM_NAME_ALIASES } from './sample-allowlist';
import { noteToMidi, freqToMidi, getSoundIndex } from '@strudel/core';
import {
  getAudioContext,
  onceEnded,
  releaseAudioNode,
} from '@strudel/webaudio';
import {
  registerSound,
  getParamADSR,
  getADSRValues,
  getPitchEnvelope,
  getVibratoOscillator,
} from 'superdough';

const SOUNDFONT_CDN = 'https://felixroos.github.io/webaudiofontdata/sound';

// --------------------------------------------------------------------------
// Font loading — lazy, cached
// --------------------------------------------------------------------------

type FontZone = {
  keyRangeLow: number;
  keyRangeHigh: number;
  originalPitch: number;
  coarseTune: number;
  fineTune: number;
  sampleRate: number;
  loopStart: number;
  loopEnd: number;
  /** The zone's own volume envelope: a list of points, or `true` for the font player's default. */
  ahdsr?: boolean | FontEnvelopePoint[];
  file?: string;
  sample?: string;
  buffer?: AudioBuffer;
};

/** One step of a font envelope: ramp to `volume` (0–1) over `duration` seconds. */
export type FontEnvelopePoint = { duration: number; volume: number };

/**
 * WebAudioFont's envelope for zones marked `ahdsr: true` without their own points: full volume for
 * 0.5 s, down to half by 2 s, silent by 5 s. Plucked, struck and other decaying instruments are
 * marked this way; organs, pads and other sustained ones are not, and hold for as long as the note.
 * Without it a looped sample rings at a constant level however long the note is held.
 */
const DEFAULT_FONT_ENVELOPE: readonly FontEnvelopePoint[] = [
  { duration: 0, volume: 1 },
  { duration: 0.5, volume: 1 },
  { duration: 1.5, volume: 0.5 },
  { duration: 3, volume: 0 },
];

/** The volume envelope a zone asks for, or null if it holds steady while the note is held. */
export function fontEnvelope(zone: Pick<FontZone, 'ahdsr'>): readonly FontEnvelopePoint[] | null {
  if (!zone.ahdsr) return null;
  return Array.isArray(zone.ahdsr) && zone.ahdsr.length > 0 ? zone.ahdsr : DEFAULT_FONT_ENVELOPE;
}

/** Schedules a font envelope on a gain from `time`; the note's own release still ends it. */
export function scheduleFontEnvelope(gain: AudioParam, points: readonly FontEnvelopePoint[], time: number): void {
  let at = time;
  gain.setValueAtTime(points[0].volume, time);
  for (const point of points) {
    if (point.duration <= 0) continue;
    at += point.duration;
    gain.linearRampToValueAtTime(point.volume, at);
  }
}

const loadCache: Record<string, Promise<FontZone[]> | undefined> = {};

async function loadFont(name: string): Promise<FontZone[]> {
  if (loadCache[name]) return loadCache[name]!;
  const load = async (): Promise<FontZone[]> => {
    const url = `${SOUNDFONT_CDN}/${name}.js`;
    const text = await fetch(url).then((r) => r.text());
    const [, data] = text.split('={');
    // Indirect eval (the `(0, eval)` idiom): runs in global scope rather than
    // this function's, which is what lets bundlers minify the surrounding
    // scope freely and stops Rolldown's direct-eval warning. Behaviorally
    // identical here since the parsed object literal never reaches into local
    // variables.
    return (0, eval)('{' + data) as FontZone[];
  };
  loadCache[name] = load();
  return loadCache[name]!;
}

function findZone(preset: FontZone[], pitch: number): FontZone | undefined {
  return preset.find((z) => z.keyRangeLow <= pitch && z.keyRangeHigh + 1 >= pitch);
}

async function getBuffer(zone: FontZone, ac: AudioContext): Promise<AudioBuffer | undefined> {
  if (zone.buffer) return zone.buffer;
  if (zone.file) {
    const datalen = zone.file.length;
    const arraybuffer = new ArrayBuffer(datalen);
    const view = new Uint8Array(arraybuffer);
    const decoded = atob(zone.file);
    for (let i = 0; i < decoded.length; i++) view[i] = decoded.charCodeAt(i);
    return new Promise<AudioBuffer>((resolve) => ac.decodeAudioData(arraybuffer, resolve));
  }
  if (zone.sample) {
    const decoded = atob(zone.sample);
    const buf = ac.createBuffer(1, decoded.length / 2, zone.sampleRate);
    const f32 = buf.getChannelData(0);
    for (let i = 0; i < decoded.length / 2; i++) {
      let b1 = decoded.charCodeAt(i * 2);
      let b2 = decoded.charCodeAt(i * 2 + 1);
      if (b1 < 0) b1 += 256;
      if (b2 < 0) b2 += 256;
      let n = b2 * 256 + b1;
      if (n >= 32768) n -= 65536;
      f32[i] = n / 65536;
    }
    zone.buffer = buf;
    return buf;
  }
  return undefined;
}

const pitchCache: Record<string, Promise<{ buffer: AudioBuffer; zone: FontZone }> | undefined> = {};

async function getFontPitch(
  name: string,
  pitch: number,
  ac: AudioContext,
): Promise<{ buffer: AudioBuffer; zone: FontZone }> {
  const key = `${name}:::${pitch}`;
  if (pitchCache[key]) return pitchCache[key]!;
  const load = async () => {
    const preset = await loadFont(name);
    const zone = findZone(preset, pitch);
    if (!zone) throw new Error(`No soundfont zone for ${name} pitch ${pitch}`);
    const buffer = await getBuffer(zone, ac);
    if (!buffer) throw new Error(`No soundfont buffer for ${name} pitch ${pitch}`);
    return { buffer, zone };
  };
  pitchCache[key] = load();
  return pitchCache[key]!;
}

async function getFontBufferSource(
  name: string,
  value: Record<string, unknown>,
  ac: AudioContext,
): Promise<{ src: AudioBufferSourceNode; zone: FontZone }> {
  const rawNote = value.note;
  let note: string | number;
  if (typeof rawNote === 'string' || typeof rawNote === 'number') {
    note = rawNote;
  } else {
    console.warn('[soundfont-loader] unexpected note type:', typeof rawNote, rawNote, '— falling back to C3');
    note = 'c3';
  }
  const freq = value.freq as number | undefined;
  let midi: number;
  if (freq) {
    midi = freqToMidi(freq);
  } else if (typeof note === 'string') {
    midi = noteToMidi(note);
  } else {
    midi = note;
  }
  const { buffer, zone } = await getFontPitch(name, midi, ac);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const baseDetune = zone.originalPitch - 100.0 * zone.coarseTune - zone.fineTune;
  src.playbackRate.value = Math.pow(2, (100.0 * midi - baseDetune) / 1200.0);
  const loop = zone.loopStart > 1 && zone.loopStart < zone.loopEnd;
  if (loop) {
    src.loop = true;
    src.loopStart = zone.loopStart / zone.sampleRate;
    src.loopEnd = zone.loopEnd / zone.sampleRate;
  }
  return { src, zone };
}

/**
 * Fetch and decode some notes of one GM instrument before they are needed.
 *
 * Loading is otherwise lazy — the first time a note sounds is when its font is
 * fetched — so a piece's opening can arrive late or thin on a first play. A
 * caller timing a listen (the first-run guide's A/B audition) waits on this
 * first, so the seconds it counts are seconds of music rather than of network.
 * Uses the same caches as playback, so nothing is fetched twice.
 */
export async function preloadSoundfontNotes(sound: string, notes: readonly string[]): Promise<void> {
  const canonical = GM_NAME_ALIASES[sound] ?? sound;
  const fonts = (gm as Record<string, string[]>)[canonical];
  if (!fonts?.length) return;
  const ctx = getAudioContext() as AudioContext;
  await Promise.all(notes.map((note) => getFontPitch(fonts[0], noteToMidi(note), ctx)));
}

// --------------------------------------------------------------------------
// Register all GM instruments
// --------------------------------------------------------------------------

// Build the superdough sound handler for a GM instrument backed by `fonts`.
// Shared by both canonical-name and MIDI-alias registration below.
function createGMSoundHandler(fonts: string[]) {
  return async (
    time: number,
    value: Record<string, unknown>,
    onended: () => void,
  ) => {
    const [attack, decay, sustain, release] = getADSRValues([
      value.attack,
      value.decay,
      value.sustain,
      value.release,
    ]);
    const { duration } = value as { duration: number };
    const n = getSoundIndex(value.n, fonts.length);
    const font = fonts[n];
    const ctx = getAudioContext() as AudioContext;
    const { src: bufferSource, zone } = await getFontBufferSource(font, value, ctx);
    bufferSource.start(time);
    const envGain = ctx.createGain();
    // The font's own decay (a piano or pizzicato dies away while held), under the note's ADSR.
    const fontDecay = fontEnvelope(zone);
    let node: AudioNode;
    if (fontDecay) {
      const fontGain = ctx.createGain();
      scheduleFontEnvelope(fontGain.gain, fontDecay, time);
      node = bufferSource.connect(fontGain).connect(envGain);
    } else {
      node = bufferSource.connect(envGain);
    }
    const holdEnd = time + duration;
    getParamADSR(envGain.gain, attack, decay, sustain, release, 0, 0.3, time, holdEnd, 'linear');
    const envEnd = holdEnd + release + 0.01;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vibratoHandle = getVibratoOscillator(bufferSource.detune, value as any, time);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getPitchEnvelope(bufferSource.detune, value as any, time, holdEnd);
    bufferSource.stop(envEnd);
    onceEnded(bufferSource, () => {
      releaseAudioNode(bufferSource);
      vibratoHandle?.stop?.();
      onended();
    });
    return {
      node,
      stop: (_releaseTime: number) => {},
      nodes: { source: [bufferSource], ...vibratoHandle?.nodes },
    };
  };
}

export function registerSoundfonts(): void {
  const entries = Object.entries(gm as Record<string, string[]>);
  for (const [name, fonts] of entries) {
    registerSound(name, createGMSoundHandler(fonts), { type: 'soundfont', prebake: true, fonts });
  }

  // MIDI-standard name aliases → strudel canonical names.
  // The LLM tends to generate these from training data; register them so they
  // play at runtime as a fallback. The committed code itself is normalized to
  // the canonical names (see normalizeGmSampleNames) so it stays portable to
  // vanilla strudel. GM_NAME_ALIASES is the single source of truth.
  const gmMap = gm as Record<string, string[]>;
  for (const [alias, canonical] of Object.entries(GM_NAME_ALIASES)) {
    const fonts = gmMap[canonical];
    if (!fonts) continue;
    registerSound(alias, createGMSoundHandler(fonts), { type: 'soundfont', prebake: true, fonts });
  }
}
