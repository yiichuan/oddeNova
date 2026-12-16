import { describe, expect, it } from 'vitest';
import { resampleMono } from '../humming-audio';

// The resampler before its filter taps were cached per sub-sample offset.
function referenceResample(source: Float32Array, sourceRate: number, targetRate: number): Float32Array {
  const radius = 16;
  const sinc = (value: number) => Math.abs(value) < 1e-8 ? 1 : Math.sin(Math.PI * value) / (Math.PI * value);
  const output = new Float32Array(Math.max(1, Math.round(source.length * targetRate / sourceRate)));
  const ratio = sourceRate / targetRate;
  const cutoff = Math.min(1, targetRate / sourceRate) * 0.94;
  for (let outputIndex = 0; outputIndex < output.length; outputIndex += 1) {
    const center = outputIndex * ratio;
    let weighted = 0;
    let weightTotal = 0;
    for (let index = Math.max(0, Math.floor(center) - radius + 1); index <= Math.min(source.length - 1, Math.floor(center) + radius); index += 1) {
      const position = Math.abs(index - center) / radius;
      if (position >= 1) continue;
      const weight = cutoff * sinc(cutoff * (index - center)) * (0.5 + 0.5 * Math.cos(Math.PI * position));
      weighted += source[index] * weight;
      weightTotal += weight;
    }
    output[outputIndex] = weightTotal === 0 ? 0 : weighted / weightTotal;
  }
  return output;
}

describe('resampleMono', () => {
  it.each([48_000, 44_100, 22_050, 8_000, 47_999.5])('matches the per-output filter from %d Hz', sourceRate => {
    const source = Float32Array.from({ length: Math.round(sourceRate * 0.2) }, (_value, index) =>
      0.4 * Math.sin(2 * Math.PI * 233 * index / sourceRate) + 0.1 * Math.sin(2 * Math.PI * 3100 * index / sourceRate));
    const expected = referenceResample(source, sourceRate, 12_000);
    const actual = resampleMono(source, sourceRate, 12_000);
    expect(actual).toHaveLength(expected.length);
    expect(Math.max(...actual.map((value, index) => Math.abs(value - expected[index])))).toBeLessThan(1e-6);
  });
});
