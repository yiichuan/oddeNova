import { beforeAll, describe, expect, it } from 'vitest';
import { inspectTracks } from '../strudel';
import { articulationRatio, swingIsFlat } from '../../agent/performance-warnings';
import { matchesCandidateSound } from '../../lib/conversation-sounds';

const CPS = 90 / 240;

// The lead as first written: one eighth per note, rests between, clip below 1, swung though every note is off-beat.
const DOTTED = `setcpm(90/4)
stack(
  /* @layer LEAD */
  note("<[~ a3 ~ c4 ~ d4 ~ ~] [~ d4 ~ f4 ~ e4 ~ ~] [~ e4 ~ g4 ~ a4 ~ g4] [~ e4 ~ c#4 ~ a3 ~ ~]>")
    .s("triangle")
    .clip(0.7)
    .swingBy(0.35, 4)
)`;

// The same lead phrased: long and short notes, pickups across the bar line, legato with a tail.
const PHRASED = `setcpm(90/4)
stack(
  /* @layer LEAD */
  note("<[~@3 a3 c4 d4@2 f4] [e4@3 d4 c4@2 ~ a3] [c4@2 e4 g4 a4@3 g4] [e4@2 c#4@2 a3@4]>")
    .s("triangle")
    .legato(1.05)
    .release(0.4)
    .swingBy(1/3, 4)
)`;

describe('inspectTracks articulation with the real Strudel engine', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('distinguishes the auditioned hi-hat variant from a bare hh in actual Strudel events', async () => {
    const selected = { sound: 'hh', variant: 1, playback: 's("hh:1")' };
    for (const [source, matches] of [['hh', false], ['hh:0', false], ['hh:1', true]] as const) {
      const [hat] = await inspectTracks(`stack(/* @layer HAT */ s("<[${source} ~ ${source} ~]>"))`, 2);
      expect(Boolean(hat.sounds?.some(played => matchesCandidateSound(played, selected)))).toBe(matches);
    }
  });

  it('reads a dotted, off-beat lead as staccato with flat swing', async () => {
    const [lead] = await inspectTracks(DOTTED, 4);
    expect(articulationRatio(lead.notes!, CPS)).toBeLessThan(0.5);
    expect(swingIsFlat(lead.onsets!, 4)).toBe(true);
  });

  it('reads the phrased lead as connected and swung', async () => {
    const [lead] = await inspectTracks(PHRASED, 4);
    expect(articulationRatio(lead.notes!, CPS)).toBe(1);
    expect(swingIsFlat(lead.onsets!, 4)).toBe(false);
  });
});
