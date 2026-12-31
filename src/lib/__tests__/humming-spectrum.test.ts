import { expect, it } from 'vitest';
import { formatHummingEvidence } from '../humming-spectrum';
import { HUMMING_WAVEFORM_SAMPLE_RATE } from '../humming-waveform';

it('reports a fundamental separately from a louder harmonic', () => {
  const rate = HUMMING_WAVEFORM_SAMPLE_RATE;
  const samples = Float32Array.from({ length: rate / 5 }, (_, index) => {
    const phase = 2 * Math.PI * 220 * index / rate;
    return 0.3 * Math.sin(phase) + 0.45 * Math.sin(2 * phase);
  });
  const { framesCsv, spectraCsv } = formatHummingEvidence(samples);
  const [time, pitch, periodicity, rms, , highBand] = framesCsv.split('\n')[10].split(',');
  const [, peaks] = spectraCsv.split('\n')[10].split(',');
  expect(time).toBe('0.10');
  expect(Number(pitch)).toBeCloseTo(220, 0);
  expect(Number(periodicity)).toBeGreaterThan(0.95);
  expect(Number(highBand)).toBeLessThan(Number(rms));
  const [strongest, fundamental] = peaks.split(' ');
  expect(strongest).toBe('440:0');
  expect(fundamental).toMatch(/^220:-\d+$/);
  expect(peaks.split(' ').length).toBeLessThanOrEqual(6);
});

it('leaves pitch and peaks blank during silence', () => {
  expect(formatHummingEvidence(new Float32Array(120))).toEqual({ framesCsv: '0.00,,,-120,-120,-120', onsetsCsv: '', spectraCsv: '0.00,' });
});

it('provides an onset candidate when the same note is repeated', () => {
  const rate = HUMMING_WAVEFORM_SAMPLE_RATE;
  const samples = Float32Array.from({ length: rate / 2 }, (_, index) => {
    const time = index / rate;
    const attack = time < 0.25 ? time : time - 0.25;
    const envelope = 0.03 + 0.35 * Math.min(attack / 0.015, 1) * Math.exp(-attack * 12);
    return envelope * Math.sin(2 * Math.PI * 220 * time);
  });
  const { onsetsCsv } = formatHummingEvidence(samples);
  const starts = onsetsCsv.split('\n').map(row => Number(row.split(',')[0]));
  expect(starts.some(time => time >= 0.25 && time <= 0.28)).toBe(true);
});
