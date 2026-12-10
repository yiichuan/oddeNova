import { callVision, VisionError, type VisionRole } from './official-vision.js';
import type { ProbeResult } from './model-probe.js';
import { visionProbeImage } from './vision-probe-image.js';

export async function probeVision(role: VisionRole, model: string, fallback: boolean, providers?: string[]): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const answer = await callVision({
      fallback, model, providers, maxTokens: 512, timeoutMs: 35_000,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: visionProbeImage } },
        { type: 'text', text: role === 'score'
          ? 'Transcribe the four numbered notes between the two bar lines. Reply with the four digits only, separated by spaces.'
          : 'What color is the small square at the top left? Answer in English with only the color.' },
      ] }],
    });
    const ok = role === 'score' ? answer.replace(/[\s,|.-]/g, '') === '3526' : /\bblue\b/i.test(answer);
    return { ok, durationMs: Date.now() - started, rounds: [], answer: answer.slice(0, 200),
      ...(!ok && { error: 'The model did not read the test image correctly' }) };
  } catch (error) {
    return { ok: false, durationMs: Date.now() - started, rounds: [],
      error: error instanceof VisionError ? error.reason : 'Vision test failed' };
  }
}
