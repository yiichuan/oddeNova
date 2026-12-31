// Measures a sample's loudness contour from its audio, and maps it onto the catalog's envelope
// fields (attack / shape / tail), which the listening model used to judge by ear and often got
// wrong. Loudness is RMS over 20 ms windows every 5 ms, in dB.

import type { ListeningFeatures } from '../../src/lib/sample-search';
import type { MeasuredEnvelope } from '../../src/lib/measured-envelope';

const HOP = 0.005;
const WINDOW = 0.02;
/** How far below the peak a sound counts as gone. */
const GONE_DB = 40;
/** How far below the peak a sound still counts as held. */
const HELD_DB = 6;
const SILENT_DB = -70;
/** A sound holds if, once its attack has settled, it loses less than this many dB per second. */
const HOLD_SLOPE = -2.5;
/** Time after the peak for an attack's overshoot to settle into the body of the sound. */
const SETTLE = 0.3;

/** Moving median over ±50 ms, so a loop-point click or vibrato dip does not read as decay. */
function smooth(levels: number[]): number[] {
  const radius = Math.round(0.05 / HOP);
  return levels.map((_, i) => {
    const window = levels.slice(Math.max(0, i - radius), i + radius + 1).sort((a, b) => a - b);
    return window[window.length >> 1];
  });
}

/** Least-squares slope of `levels[from..to)`, in dB per second. */
function slope(levels: number[], from: number, to: number): number {
  const n = to - from;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = from; i < to; i++) {
    const x = (i - from) * HOP;
    sx += x; sy += levels[i]; sxx += x * x; sxy += x * levels[i];
  }
  return (n * sxy - sx * sy) / (n * sxx - sx * sx);
}

function loudness(samples: Float32Array, sampleRate: number): number[] {
  const hop = Math.max(1, Math.round(HOP * sampleRate));
  const size = Math.max(hop, Math.round(WINDOW * sampleRate));
  const frames: number[] = [];
  for (let start = 0; start < samples.length; start += hop) {
    const end = Math.min(samples.length, start + size);
    let energy = 0;
    for (let i = start; i < end; i++) energy += samples[i] * samples[i];
    frames.push(10 * Math.log10(energy / Math.max(1, end - start) + 1e-14));
  }
  return frames;
}

/** Frames where an attack starts: the first audible frame, then every rise of 12 dB or more over
 *  the quietest of the previous 100 ms that comes within 30 dB of the peak, once the sound before
 *  it had died down by 12 dB. A slow swell is one attack, however much it rises. */
function onsets(levels: number[], peak: number): number[] {
  const first = levels.findIndex(level => level >= peak - GONE_DB);
  if (first < 0) return [];
  const found = [first];
  const lookback = Math.round(0.1 / HOP);
  // Since the last attack: its loudest level so far, and the quietest it has been since then.
  let loudest = levels[first];
  let dip = levels[first];
  for (let i = first + 1; i < levels.length; i++) {
    if (levels[i] >= loudest) { loudest = levels[i]; dip = levels[i]; }
    dip = Math.min(dip, levels[i]);
    if (levels[i] < peak - 30 || levels[i] <= levels[i - 1] || i - found.at(-1)! < Math.round(0.08 / HOP)) continue;
    let low = Infinity;
    for (let j = Math.max(found.at(-1)!, i - lookback); j < i; j++) low = Math.min(low, levels[j]);
    if (loudest - dip >= 12 && levels[i] - low >= 12) {
      found.push(i);
      loudest = dip = levels[i];
    }
  }
  return found;
}

/**
 * The contour of the first sound in the audio (mono samples). With `heldFor`, the audio is a GM
 * audition whose first note is held that many seconds: only that note is measured, and what
 * matters is whether the sound keeps going while held. Returns null for silent audio.
 */
export function measureEnvelope(samples: Float32Array, sampleRate: number, options: { heldFor?: number } = {}): MeasuredEnvelope | null {
  const all = loudness(samples, sampleRate);
  const heldFor = options.heldFor;
  // A GM audition's first note: held, then up to ~0.9 s of release before the next note at 4 s.
  const levels = heldFor === undefined ? all : all.slice(0, Math.round((heldFor + 0.9) / HOP));
  const filePeak = Math.max(...levels);
  if (!Number.isFinite(filePeak) || filePeak < SILENT_DB) return null;

  const starts = onsets(levels, filePeak);
  const onset = starts[0];
  // The first event runs until the next attack (or the end of the audio).
  const eventEnd = starts[1] ?? levels.length;
  const gate = heldFor === undefined ? eventEnd : Math.min(eventEnd, Math.round(heldFor / HOP));
  // The peak is where the sound first comes within 0.5 dB of its loudest, not wherever a held
  // sound happens to read highest.
  let loudest = -Infinity;
  for (let i = onset; i < gate; i++) loudest = Math.max(loudest, levels[i]);
  let peakAt = onset;
  while (peakAt < gate - 1 && levels[peakAt] < loudest - 0.5) peakAt++;
  const peak = loudest;

  const attackEnd = levels.findIndex((level, i) => i >= onset && level >= peak - 6);
  const attackMs = (attackEnd - onset) * HOP * 1000;

  // The quietest the sound gets after its peak, within the event. If it fell a long way, that is
  // its own noise floor in a noisy recording, so a decay into hiss still counts as dying away.
  let floor = Infinity;
  for (let i = peakAt; i < gate; i++) floor = Math.min(floor, levels[i]);
  const gone = floor < peak - 20 ? Math.max(peak - GONE_DB, floor + 3) : peak - GONE_DB;
  let decayEnd = -1;
  for (let i = peakAt; i < gate; i++) if (levels[i] <= gone) { decayEnd = i; break; }
  // The body of the sound: from when the attack has settled until the note is let go (GM), or
  // for up to 1.5 s of a sample file, stopping once it has faded 20 dB from there.
  const body = smooth(levels);
  const settle = Math.min(gate - 1, peakAt + Math.round(SETTLE / HOP));
  const settled = body[settle];
  let bodyEnd = heldFor === undefined ? Math.min(gate, settle + Math.round(1.5 / HOP)) : gate;
  for (let i = settle; i < bodyEnd; i++) if (body[i] < settled - 20) { bodyEnd = i; break; }
  let heldEnd = gate;
  for (let i = settle; i < gate; i++) if (body[i] < settled - HELD_DB) { heldEnd = i; break; }
  const heldSeconds = (heldEnd - peakAt) * HOP;
  const bodySeconds = (bodyEnd - settle) * HOP;
  const steady = bodyEnd - settle > 2 && settled >= peak - 20 && slope(body, settle, bodyEnd) >= HOLD_SLOPE;

  // The sound's length; for a loop or phrase, the whole of it rather than its first hit.
  const several = heldFor === undefined && starts.length > 1;
  let last = onset;
  for (let i = onset; i < (several ? levels.length : eventEnd); i++) if (levels[i] > (several ? filePeak : peak) - GONE_DB) last = i;
  const lengthSeconds = (last - onset + 1) * HOP;

  // Without a held note, the file itself ends the sound: cut off if it stops while still loud.
  const tailFrames = levels.slice(Math.max(onset, levels.length - Math.round(0.03 / HOP)));
  const cutOff = heldFor === undefined && starts.length <= 1 && decayEnd < 0
    && Math.max(...tailFrames) > peak - 25;
  // A sample file holds if it stays up for a good part of its life: a sax note held for 6 s then
  // released holds; a piano that stays near its peak for 2 s and then rings down over 16 s decays.
  const decaySeconds = decayEnd < 0 ? null : (decayEnd - peakAt) * HOP;
  const holds = steady && (heldFor === undefined
    ? bodySeconds >= 0.7 && heldSeconds >= 1 && !cutOff && (decaySeconds === null || heldSeconds >= decaySeconds * 0.35)
    : bodySeconds >= heldFor * 0.5);

  return {
    attackMs: Math.round(attackMs),
    settleDropDb: Math.max(0, Math.round(peak - settled)),
    heldSeconds: Math.round(heldSeconds * 100) / 100,
    holds,
    decaySeconds: decaySeconds === null ? null : Math.round(decaySeconds * 100) / 100,
    lengthSeconds: Math.round(lengthSeconds * 100) / 100,
    cutOff,
    events: Math.max(1, heldFor === undefined ? starts.length : 1),
    ...(heldFor !== undefined && { heldFor }),
  };
}

/** The catalog's attack / shape / tail fields that follow from a measured contour. */
export function envelopeFeatures(envelope: MeasuredEnvelope): ListeningFeatures['envelope'] {
  const attack = envelope.attackMs <= 15 ? 'sharp' : envelope.attackMs <= 80 ? 'rounded' : 'gradual';
  if (envelope.events > 1) return { attack, shape: 'varied', tail: 'varied' };
  const span = (value: number) => (value < 0.3 ? 'short' : value < 1.5 ? 'medium' : 'long');
  // Still rising for most of its length: it swells rather than holds or decays.
  const swelling = envelope.attackMs > 150 && envelope.attackMs / 1000 > envelope.lengthSeconds * 0.4;
  const shape = swelling ? 'swelling' : envelope.holds ? 'held' : envelope.cutOff ? 'abrupt_cutoff' : 'decaying';
  let tail: string;
  if (envelope.cutOff) tail = 'short';
  else if (envelope.holds) {
    // What is left once the hold ends: for a GM note, its release after the key is let go.
    const end = envelope.heldFor ?? envelope.attackMs / 1000 + envelope.heldSeconds;
    tail = span(Math.max(0, envelope.lengthSeconds - end));
  } else tail = span(envelope.decaySeconds ?? envelope.lengthSeconds);
  return { attack, shape, tail };
}

/**
 * Puts a measured contour on a catalog variant. The model's attack / shape / tail are replaced by
 * the measured ones, unless a person has confirmed the variant's features.
 */
export function applyMeasuredEnvelope<T extends { features: ListeningFeatures | null; annotationStatus: string; measuredEnvelope?: MeasuredEnvelope }>(
  variant: T, envelope: MeasuredEnvelope,
): T {
  variant.measuredEnvelope = envelope;
  if (variant.features && variant.annotationStatus !== 'expert_confirmed') {
    variant.features = { ...variant.features, envelope: envelopeFeatures(envelope) };
  }
  return variant;
}

/** Words that make a clause a claim about how a sound starts, sustains or dies away. */
const ENVELOPE_CLAIM = /起音|起振|起奏|音头|瞬态|衰减|保持|持续|延音|余韵|余音|尾音|长音|收束|渐弱|淡出|消失|attack|sustain|decay/i;

/**
 * A GM description without its clauses about attack, sustain and decay. The listening model often
 * gets these wrong even when asked not to judge them, and the measured envelope says it instead.
 * Returns the text unchanged if every clause is such a claim.
 */
export function withoutEnvelopeClaims(text: string): string {
  const clauses = text.split(/[，。；,;.]/).map(clause => clause.trim()).filter(Boolean);
  const kept = clauses.filter(clause => !ENVELOPE_CLAIM.test(clause));
  return kept.length === clauses.length || !kept.length ? text : kept.join('，') + '。';
}
