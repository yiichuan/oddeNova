import { HUMMING_WAVEFORM_SAMPLE_RATE, measureHummingFrames } from './humming-waveform';

export { HUMMING_EVIDENCE_COLUMNS } from '../../shared/humming-evidence';
const RATE = HUMMING_WAVEFORM_SAMPLE_RATE;
const WINDOW_SIZE = Math.round(RATE * 0.064);
const FFT_SIZE = 1024;
const PEAK_LIMIT = 6;
const BIN_HZ = RATE / FFT_SIZE;
const HIGH_BAND_START = Math.ceil(1500 / BIN_HZ);

function powerDb(power: number): number {
  return 10 * Math.log10(Math.max(1e-12, power));
}

/** Format the waveform measurements consumed by the transcription model. */
export function formatHummingEvidence(samples: Float32Array) {
  const { frames } = measureHummingFrames(samples);
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  const power = new Float64Array(FFT_SIZE / 2 + 1);
  const window = Float64Array.from({ length: WINDOW_SIZE },
    (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / (WINDOW_SIZE - 1)));
  const windowPower = window.reduce((sum, weight) => sum + weight * weight, 0);
  const reversed = new Uint16Array(FFT_SIZE);
  for (let index = 1; index < FFT_SIZE; index += 1) {
    reversed[index] = (reversed[index >> 1] >> 1) | ((index & 1) * (FFT_SIZE / 2));
  }
  const cos = Float64Array.from({ length: FFT_SIZE / 2 }, (_, index) => Math.cos(2 * Math.PI * index / FFT_SIZE));
  const sin = Float64Array.from({ length: FFT_SIZE / 2 }, (_, index) => -Math.sin(2 * Math.PI * index / FFT_SIZE));

  // Short-frame energy rises retain attack timing even when the spectrum
  // window straddles two sounds.
  const rises = frames.map((frame, index) => {
    const previous = frames[Math.max(0, index - 3)];
    return Math.max(0, Math.min(frame.treble - previous.treble, frame.level - previous.level + 6));
  });
  const onsetsCsv = rises.flatMap((rise, index) =>
    rise >= 5 && rise >= (rises[index - 1] ?? 0) && rise > (rises[index + 1] ?? 0)
      ? [`${frames[index].time.toFixed(2)},${Math.round(rise)}`]
      : []).join('\n');

  const spectra: string[] = [];
  const framesCsv = frames.map(({ time, pitch, periodicity, level, treble }) => {
    const start = Math.round(time * RATE - WINDOW_SIZE / 2);
    real.fill(0);
    imaginary.fill(0);
    for (let index = 0; index < WINDOW_SIZE; index += 1) {
      real[reversed[index]] = (samples[start + index] ?? 0) * window[index];
    }
    for (let size = 2; size <= FFT_SIZE; size *= 2) {
      const half = size / 2;
      const stride = FFT_SIZE / size;
      for (let left = 0; left < FFT_SIZE; left += size) {
        for (let offset = 0; offset < half; offset += 1) {
          const even = left + offset;
          const odd = even + half;
          const angle = offset * stride;
          const re = real[odd] * cos[angle] - imaginary[odd] * sin[angle];
          const im = real[odd] * sin[angle] + imaginary[odd] * cos[angle];
          real[odd] = real[even] - re;
          imaginary[odd] = imaginary[even] - im;
          real[even] += re;
          imaginary[even] += im;
        }
      }
    }

    let highPower = 0;
    let strongest = 0;
    for (let bin = 1; bin < power.length; bin += 1) {
      const energy = real[bin] ** 2 + imaginary[bin] ** 2;
      power[bin] = energy;
      if (bin >= HIGH_BAND_START) highPower += energy * (bin === FFT_SIZE / 2 ? 1 : 2);
      if (bin >= 3 && bin < FFT_SIZE / 2) strongest = Math.max(strongest, energy);
    }
    power[0] = real[0] ** 2;
    // Keep peaks within 45 dB of the strongest and exclude very low-frequency rumble.
    const bins: number[] = [];
    const minimumPower = Math.max(1e-12, strongest * 10 ** (-45 / 10));
    for (let bin = 3; bin < FFT_SIZE / 2; bin += 1) {
      if (power[bin] > minimumPower && power[bin] > power[bin - 1] && power[bin] >= power[bin + 1]) bins.push(bin);
    }
    const peaks = bins.sort((a, b) => power[b] - power[a]).slice(0, PEAK_LIMIT).map(bin => {
      const left = powerDb(power[bin - 1]);
      const middle = powerDb(power[bin]);
      const right = powerDb(power[bin + 1]);
      const shift = 0.5 * (left - right) / (left - 2 * middle + right);
      const amplitude = middle - 0.25 * (left - right) * shift;
      return `${Math.round((bin + shift) * BIN_HZ)}:${Math.min(0, Math.round(amplitude - powerDb(strongest)))}`;
    });
    const f0 = pitch === null ? '' : (440 * 2 ** ((pitch - 69) / 12)).toFixed(1);
    const highBand = Math.round(powerDb(highPower / (FFT_SIZE * windowPower)));
    const timeSeconds = time.toFixed(2);
    spectra.push(`${timeSeconds},${peaks.join(' ')}`);
    return `${timeSeconds},${f0},${periodicity?.toFixed(2) ?? ''},${Math.round(level)},${Math.round(treble)},${highBand}`;
  }).join('\n');
  return { framesCsv, onsetsCsv, spectraCsv: spectra.join('\n') };
}
