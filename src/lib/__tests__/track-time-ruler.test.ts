import { describe, expect, it } from 'vitest';
import { getPlaybackTimeline } from '../strudel-timing';
import { preciseTime, secondsPerCycle, timeRulerTicks } from '../track-time-ruler';

describe('track time ruler', () => {
  const scale = (code: string) => secondsPerCycle(getPlaybackTimeline(code, '', false, false));
  it('uses the player default, fixed tempo arithmetic and only the adopted code', () => {
    expect(scale('s("~") // setcps(variable)')).toBe(2);
    expect(scale('setcpm(120/4)\ns("~")')).toBe(2);
    expect(scale('setcps(1/3)\ns("~")')).toBe(3);
    expect(secondsPerCycle(getPlaybackTimeline('setcps(1)', 'setcps(0.4)\ns("~")', false, true))).toBe(2.5);
  });
  it.each(['', 'setcps(rate)\ns("~")', 'setcps(1)\nsetcpm(20)\ns("~")', 's("~").cps("<1 2>")'])(
    'does not infer seconds from duration alone for %s', code => expect(scale(code)).toBeNull(),
  );
  it.each([[5, 15, 0.4], [32, 80, 0.075]])('keeps absolute time for a %i cycle piece', (cycles, duration, fraction) => {
    const ratio = duration / cycles;
    expect(preciseTime(fraction * cycles * ratio)).toBe('00:06');
    const ticks = timeRulerTicks(0, cycles, cycles, 400, ratio, duration);
    expect(ticks.major[0]).toBe(0);
    expect(ticks.major.every(cycle => (cycles - cycle) * 400 / cycles >= 88)).toBe(true);
    expect(ticks.minor.length).toBeGreaterThan(ticks.major.length);
  });
  it('preserves the origin across scroll and changes precision only on zoom', () => {
    const labels = (start: number) => timeRulerTicks(start, start + 2, 2, 400, 1, 70.735).major.map(n => preciseTime(n));
    expect(labels(6.1)).toEqual(['00:06.5', '00:07', '00:07.5', '00:08']);
    expect(labels(59)).toContain('01:00');
    expect(preciseTime(59.9999)).toBe('01:00');
    expect(preciseTime(70.735)).toBe('01:10.735');
  });
});
