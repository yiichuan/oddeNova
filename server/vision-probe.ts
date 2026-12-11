import { callVision, VisionError } from './official-vision.js';
import type { ProbeResult } from './model-probe.js';
import { visionProbeImage } from './vision-probe-image.js';

export async function probeVision(model: string, providers?: string[]): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const answer = await callVision({
      fallback: false, model, providers, maxTokens: 512, timeoutMs: 35_000,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: visionProbeImage } },
        { type: 'text', text: 'What color is the small square at the top left? Answer in English with only the color.' },
      ] }],
    });
    const ok = /\bblue\b/i.test(answer);
    return { ok, durationMs: Date.now() - started, rounds: [], answer: answer.slice(0, 200),
      ...(!ok && { error: 'The model did not read the test image correctly' }) };
  } catch (error) {
    return { ok: false, durationMs: Date.now() - started, rounds: [],
      error: error instanceof VisionError ? error.reason : 'Vision test failed' };
  }
}
