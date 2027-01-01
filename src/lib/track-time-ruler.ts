import { tokenizer } from 'acorn';
import { formatPlaybackTime, type PlaybackTimeline } from './strudel-timing';

/** The bar projects cycles onto its unrounded duration. Only use that
 * projection for a fixed tempo or the player's implicit default. */
export function secondsPerCycle(timeline?: PlaybackTimeline | null): number | null {
  if (!timeline?.code.trim() || !(timeline.loopCycles > 0) || !(timeline.durationSeconds > 0)) return null;
  const scale = timeline.durationSeconds / timeline.loopCycles;
  if (!Number.isFinite(scale)) return null;
  // parseScore returns the first arithmetic tempo call. Reject extra calls,
  // dynamic arguments and tempo patterns, ignoring comments and string data.
  let setters = 0;
  try {
    for (const token of tokenizer(timeline.code, { ecmaVersion: 'latest' })) {
      if (token.type.label !== 'name') continue;
      const name = timeline.code.slice(token.start, token.end);
      if (name === 'cps' || name === 'cpm') return null;
      if (name === 'setcps' || name === 'setcpm') setters++;
    }
  } catch {
    return null;
  }
  if (!setters && timeline.estimatedCps === null) return scale;
  return setters === 1 && timeline.estimatedCps !== null && Math.abs(timeline.estimatedCps * scale - 1) < 1e-8
    ? scale : null;
}

export function preciseTime(seconds: number, digits = 3): string {
  const unit = 10 ** digits;
  const value = Math.round(seconds * unit);
  const fraction = String(value % unit).padStart(digits, '0').replace(/0+$/, '');
  return formatPlaybackTime(value / unit) + (fraction ? '.' + fraction : '');
}

const steps = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
  1, 2, 3, 5, 10, 15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600,
];

/** Return cycle positions, so the time marks ride the same scene transform as
 * the notes. Width and span refer to the viewport, even during prefetch. */
export function timeRulerTicks(begin: number, end: number, span: number, width: number, scale: number, duration: number) {
  const major: number[] = [];
  const minor: number[] = [];
  const px = width / (scale * span);
  if (!(px > 0 && Number.isFinite(px))) return { major, minor };
  const labelWidth = formatPlaybackTime(duration).length * 8;
  const step = steps.find(s => s * px >= labelWidth + 8 + (s < 1 ? 8 * (1 + Math.ceil(-Math.log10(s))) : 0))
    ?? Math.ceil((labelWidth + 8) / px / 3600) * 3600;
  const divisions = [10, 5, 4, 3, 2, 1].find(n => step * px / n >= 9 && Number.isInteger(step * 1000 / n)) ?? 1;
  const interval = step / divisions;
  // Bound work by screen width even if a malformed range loses integer precision.
  const start = Math.max(0, Math.ceil(begin * scale / interval - 1e-8));
  const count = Math.min(Math.ceil(width * 3 / 9) + 2, Math.ceil((end - begin) * scale / interval) + 1);
  for (let i = 0; i < count; i++) {
    const index = start + i;
    const seconds = index * interval;
    if (seconds >= Math.min(end * scale, duration) - 1e-9) break;
    const cycle = seconds / scale;
    minor.push(cycle);
    if (index % divisions) continue;
    // Labels start on the mark. The true endpoint faces inward and wins ties.
    const room = (duration - seconds) * px;
    if (room >= 8 + labelWidth + preciseTime(seconds).length * 8) {
      major.push(cycle);
    }
  }
  return { major, minor };
}
