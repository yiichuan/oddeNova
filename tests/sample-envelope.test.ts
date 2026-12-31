import { describe, expect, it } from 'vitest';
import { envelopeFeatures, measureEnvelope, withoutEnvelopeClaims } from '../scripts/sample-annotations/envelope';
import { measuredEnvelopeText } from '../src/lib/measured-envelope';

const rate = 8000;
/** A 440 Hz tone shaped by `gain(t)`, `length` seconds long. */
function tone(length: number, gain: (t: number) => number, noise = 0) {
  const out = new Float32Array(Math.round(length * rate));
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    out[i] = gain(t) * Math.sin(2 * Math.PI * 440 * t) + noise * (Math.random() * 2 - 1);
  }
  return out;
}
const pluck = (start: number, tau: number) => (t: number) =>
  t < start ? 0 : Math.min(1, (t - start) / 0.002) * Math.exp(-(t - start) / tau);

describe('measured envelope', () => {
  it('measures a plucked note dying away on its own', () => {
    const envelope = measureEnvelope(tone(2, pluck(0.05, 0.2)), rate)!;
    expect(envelope.attackMs).toBeLessThanOrEqual(15);
    expect(envelope.holds).toBe(false);
    expect(envelope.cutOff).toBe(false);
    expect(envelope.events).toBe(1);
    expect(envelope.decaySeconds).toBeGreaterThan(0.8);
    expect(envelope.decaySeconds).toBeLessThan(1.05);
    expect(envelopeFeatures(envelope)).toEqual({ attack: 'sharp', shape: 'decaying', tail: 'medium' });
    expect(measuredEnvelopeText(envelope)).toMatch(/^起音 (<10|10)ms，约 (0\.9|1)s 衰减完$/);
  });

  it('counts a decay into the recording\'s own hiss as dying away', () => {
    const envelope = measureEnvelope(tone(2, pluck(0, 0.1), 0.05), rate)!;
    expect(envelope.decaySeconds).not.toBeNull();
    expect(envelope.decaySeconds).toBeLessThan(0.45);
  });

  it('tells a GM preset that keeps sounding while held from one that dies away', () => {
    const pad = measureEnvelope(tone(8, t => (t < 0.3 ? t / 0.3 : t < 3 ? 1 : t < 3.1 ? (3.1 - t) / 0.1 : 0)), rate, { heldFor: 3 })!;
    expect(pad.holds).toBe(true);
    expect(pad.attackMs).toBeGreaterThan(100);
    expect(envelopeFeatures(pad)).toEqual({ attack: 'gradual', shape: 'held', tail: 'short' });
    expect(measuredEnvelopeText(pad)).toContain('按住时持续发声');

    const piano = measureEnvelope(tone(8, t => (t < 3 ? pluck(0, 0.3)(t) : 0)), rate, { heldFor: 3 })!;
    expect(piano.holds).toBe(false);
    expect(piano.decaySeconds).toBeGreaterThan(1.2);
    expect(envelopeFeatures(piano)).toEqual({ attack: 'sharp', shape: 'decaying', tail: 'medium' });
    expect(measuredEnvelopeText(piano)).toContain('按住也会自然衰减');
  });

  it('marks a file that stops while still loud as cut off', () => {
    const envelope = measureEnvelope(tone(0.5, () => 1), rate)!;
    expect(envelope.cutOff).toBe(true);
    expect(envelopeFeatures(envelope)).toEqual({ attack: 'sharp', shape: 'abrupt_cutoff', tail: 'short' });
  });

  it('marks a long one-shot that holds, then fades, as held', () => {
    const envelope = measureEnvelope(tone(3, t => (t < 2 ? 1 : Math.exp(-(t - 2) / 0.05))), rate)!;
    expect(envelope.holds).toBe(true);
    expect(envelope.heldSeconds).toBeGreaterThan(1.9);
    expect(envelopeFeatures(envelope)).toEqual({ attack: 'sharp', shape: 'held', tail: 'short' });
  });

  it('reads a note that stays up briefly, then rings down for long, as decaying', () => {
    const envelope = measureEnvelope(tone(12, t => (t < 1.5 ? 1 : Math.exp(-(t - 1.5) / 2))), rate)!;
    expect(envelope.heldSeconds).toBeGreaterThan(1.4);
    expect(envelope.holds).toBe(false);
    expect(envelopeFeatures(envelope)).toEqual({ attack: 'sharp', shape: 'decaying', tail: 'long' });
  });

  it('counts the attacks in a loop and leaves its shape varied', () => {
    const hits = [0, 0.25, 0.5, 0.75];
    const envelope = measureEnvelope(tone(1.2, t => Math.max(...hits.map(start => pluck(start, 0.03)(t)))), rate)!;
    expect(envelope.events).toBe(4);
    expect(envelope.lengthSeconds).toBeGreaterThan(0.85);
    expect(envelopeFeatures(envelope)).toEqual({ attack: 'sharp', shape: 'varied', tail: 'varied' });
  });

  it('reads a slow swell as swelling', () => {
    const envelope = measureEnvelope(tone(2, t => t / 2), rate)!;
    expect(envelopeFeatures(envelope).shape).toBe('swelling');
  });

  it('returns null for silence', () => {
    expect(measureEnvelope(new Float32Array(rate), rate)).toBeNull();
  });
});

describe('withoutEnvelopeClaims', () => {
  it('drops clauses about attack, sustain and decay', () => {
    expect(withoutEnvelopeClaims('音色温暖厚实且平滑，起音柔和圆润，具有明显的持续感与较长的自然余韵。'))
      .toBe('音色温暖厚实且平滑。');
    expect(withoutEnvelopeClaims('簧片振动清晰且带有鼻音色彩，长音平稳保持，起振直接而收束干脆。'))
      .toBe('簧片振动清晰且带有鼻音色彩。');
  });
  it('leaves text without such claims, or with nothing else, unchanged', () => {
    expect(withoutEnvelopeClaims('音色明亮，和弦厚实。')).toBe('音色明亮，和弦厚实。');
    expect(withoutEnvelopeClaims('长音平稳持续。')).toBe('长音平稳持续。');
  });
});
