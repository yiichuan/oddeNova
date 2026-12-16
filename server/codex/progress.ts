import type { MusicStep } from '../../src/lib/codex-progress';

// The exec wrapper may batch several tools. Recognize known output formats
// locally, never forward shell output or arguments as conversation history.
export function toolSteps(output: unknown): MusicStep[] {
  const parts = Array.isArray(output) ? output.map((p) => p?.text) : [output];
  const text = parts
    .filter((p) => typeof p === 'string')
    .map((part) => {
      try {
        const nested = JSON.parse(part)?.output;
        if (typeof nested === 'string') return nested;
      } catch {
        /* Plain CLI text. */
      }
      return part;
    })
    .join('\n');
  const steps: MusicStep[] = [];
  const add = (action: MusicStep['action']) => steps.push({ type: 'musicStep', action });
  // Only a card has this heading. Foundation notes, the index and CLI
  // help are internal references, not musical actions.
  if (/(?:^|\n)# 风格资料 · [a-z0-9-]+(?:\r?\n|$)/i.test(text)) add('style');
  if (/"total"\s*:\s*\d+,\s*"results"\s*:\s*\[/.test(text)) add('samples');
  if (!/"voices"\s*:/.test(text) && /"warnings"\s*:\s*\[/.test(text) && /"bars"\s*:/.test(text)) add('score');
  const peak = text.match(/"peakDbFS"\s*:\s*(-?\d+(?:\.\d+)?|null)/);
  const clipping = text.match(/"possibleClipping"\s*:\s*(true|false)/);
  if (peak && clipping)
    steps.push({
      type: 'musicStep',
      action: 'analyze',
      peak: peak[1] === 'null' ? undefined : Number(peak[1]),
      clipping: clipping[1] === 'true',
    });
  if (/"exit_code"\s*:\s*[1-9]/.test(text)) add('failed');
  return steps;
}
