import { describe, expect, it } from 'vitest';
import { fontEnvelope, scheduleFontEnvelope } from '../soundfont-loader';

/** Records the automation a gain receives. */
function fakeGain() {
  const calls: Array<[string, number, number]> = [];
  const param = {
    setValueAtTime: (value: number, at: number) => { calls.push(['set', value, at]); return param; },
    linearRampToValueAtTime: (value: number, at: number) => { calls.push(['ramp', value, at]); return param; },
  };
  return { param: param as unknown as AudioParam, calls };
}

describe('soundfont envelope', () => {
  it('fades a zone marked ahdsr the way WebAudioFont does', () => {
    const points = fontEnvelope({ ahdsr: true })!;
    const { param, calls } = fakeGain();
    scheduleFontEnvelope(param, points, 10);
    expect(calls).toEqual([['set', 1, 10], ['ramp', 1, 10.5], ['ramp', 0.5, 12], ['ramp', 0, 15]]);
  });

  it('holds a zone without ahdsr steady', () => {
    expect(fontEnvelope({ ahdsr: false })).toBeNull();
    expect(fontEnvelope({})).toBeNull();
  });

  it('uses a zone\'s own envelope points when it has them', () => {
    const own = [{ duration: 0, volume: 0.8 }, { duration: 2, volume: 0.2 }];
    const { param, calls } = fakeGain();
    scheduleFontEnvelope(param, fontEnvelope({ ahdsr: own })!, 0);
    expect(calls).toEqual([['set', 0.8, 0], ['ramp', 0.2, 2]]);
  });
});
