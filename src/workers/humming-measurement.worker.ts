/// <reference lib="webworker" />
import { HUMMING_WAVEFORM_SAMPLE_RATE } from '../lib/humming-waveform';
import { formatHummingEvidence } from '../lib/humming-spectrum';
import { resampleMono } from '../services/humming-audio';

const scope = self as DedicatedWorkerGlobalScope;

scope.addEventListener('message', (event: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => {
  try {
    const { samples, sampleRate } = event.data;
    const mono = resampleMono(samples, sampleRate, HUMMING_WAVEFORM_SAMPLE_RATE);
    scope.postMessage(formatHummingEvidence(mono));
  } catch {
    scope.postMessage({ error: 'invalid_audio' });
  }
});
