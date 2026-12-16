import { HUMMING_RECORDING_LIMIT_SECONDS } from '../types/humming';

export const HUMMING_SAMPLE_RATE = 22_050;
const SINC_RADIUS = 16;

export interface DecodedHummingRecording {
  samples: Float32Array;
  sampleRate: number;
}

function sinc(value: number): number {
  if (Math.abs(value) < 1e-8) return 1;
  const angle = Math.PI * value;
  return Math.sin(angle) / angle;
}

function downmixToMono(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels === 1) return buffer.getChannelData(0).slice();
  const mono = new Float32Array(buffer.length);
  const channels = Array.from(
    { length: buffer.numberOfChannels },
    (_value, index) => buffer.getChannelData(index),
  );
  for (const channel of channels) {
    for (let index = 0; index < mono.length; index += 1) {
      mono[index] += channel[index] / channels.length;
    }
  }
  return mono;
}

function greatestCommonDivisor(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

// Distinct sub-sample offsets to cache taps for; past this many the rates
// share too little structure and each output computes its own taps.
const MAX_CACHED_PHASES = 4096;

/** Windowed-sinc resampler with an anti-alias low-pass for downsampling. */
export function resampleMono(
  source: Float32Array,
  sourceRate: number,
  targetRate = HUMMING_SAMPLE_RATE,
): Float32Array {
  if (!Number.isFinite(sourceRate) || sourceRate <= 0 || source.length === 0) {
    throw new Error('invalid_audio_samples');
  }
  if (sourceRate === targetRate) return source.slice();

  const outputLength = Math.max(1, Math.round(source.length * targetRate / sourceRate));
  const output = new Float32Array(outputLength);
  const ratio = sourceRate / targetRate;
  const cutoff = Math.min(1, targetRate / sourceRate) * 0.94;
  const taps = SINC_RADIUS * 2;
  const weightAt = (distance: number) => {
    const windowPosition = Math.abs(distance) / SINC_RADIUS;
    if (windowPosition >= 1) return 0;
    const window = 0.5 + 0.5 * Math.cos(Math.PI * windowPosition);
    return cutoff * sinc(cutoff * distance) * window;
  };

  // With integer rates the output positions repeat their sub-sample offset
  // every `phases` outputs, advancing by `stride` source samples, so the
  // filter taps are computed once per offset.
  const divisor = Number.isInteger(sourceRate) && Number.isInteger(targetRate)
    ? greatestCommonDivisor(sourceRate, targetRate)
    : 0;
  const phases = divisor ? targetRate / divisor : Infinity;
  const stride = sourceRate / divisor;
  const cached = phases <= MAX_CACHED_PHASES ? new Float64Array(phases * taps) : undefined;
  const phaseBases = cached ? new Int32Array(phases) : undefined;
  if (cached && phaseBases) {
    for (let phase = 0; phase < phases; phase += 1) {
      const center = phase * sourceRate / targetRate;
      phaseBases[phase] = Math.floor(center) - SINC_RADIUS + 1;
      for (let tap = 0; tap < taps; tap += 1) cached[phase * taps + tap] = weightAt(phaseBases[phase] + tap - center);
    }
  }

  for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
    const center = outputIndex * ratio;
    const phase = cached ? outputIndex % phases : 0;
    const base = cached && phaseBases
      ? (outputIndex - phase) / phases * stride + phaseBases[phase]
      : Math.floor(center) - SINC_RADIUS + 1;
    const first = Math.max(0, base);
    const last = Math.min(source.length - 1, base + taps - 1);
    const offset = phase * taps - base;
    let weighted = 0;
    let weightTotal = 0;

    for (let sourceIndex = first; sourceIndex <= last; sourceIndex += 1) {
      const weight = cached ? cached[offset + sourceIndex] : weightAt(sourceIndex - center);
      weighted += source[sourceIndex] * weight;
      weightTotal += weight;
    }
    output[outputIndex] = weightTotal === 0 ? 0 : weighted / weightTotal;
  }

  return output;
}

export async function decodeHummingRecording(blob: Blob): Promise<DecodedHummingRecording> {
  if (blob.size === 0) throw new Error('empty_recording');
  if (blob.size > 12 * 1024 * 1024) throw new Error('recording_too_large');

  const audioContext = (await import('superdough')).getAudioContext() as AudioContext;
  const decoded = await audioContext.decodeAudioData(await blob.arrayBuffer());
  if (decoded.duration <= 0 || decoded.duration > HUMMING_RECORDING_LIMIT_SECONDS + 1) {
    throw new Error('invalid_recording_duration');
  }
  // Keep the CPU-heavy resampling work off the UI thread. Decoding needs the
  // app's existing AudioContext, while the worker handles the pure PCM step.
  return {
    samples: downmixToMono(decoded),
    sampleRate: decoded.sampleRate,
  };
}
