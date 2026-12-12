import { beforeAll, describe, expect, it } from 'vitest';
import { exportableTracks } from '../../lib/export-tracks';
import { compileTracks } from '../strudel';

const STACK = `setcpm(120/4)
let form = "<0@2 1@2>"
stack(
  /* @layer KICK */
  s("bd*4"),
  /* @layer BASS */
  note("<c2 eb2>*2").s("sawtooth").mask(form),
  /* @layer LEAD */
  note("c4 e4").s("triangle")
)`;
const DOLLAR = `setcpm(120/4)
/* @layer KICK */
$: s("bd*4")
/* @layer PAD */
_$: note("c3").s("sine")
/* @layer BASS */
$: note("<c2 eb2>*2").s("sawtooth")`;
const SECTIONS = `let verse = stack(
  /* @layer KICK */
  s("bd*4"),
  /* @layer BASS */
  note("c2").s("sawtooth")
)
let chorus = stack(
  /* @layer KICK */
  s("bd*8"),
  /* @layer LEAD */
  note("c5").s("triangle")
)
arrange([1, verse], [2, chorus], [1, verse])`;

type Hap = { whole: { begin: { valueOf(): number } }; value: Record<string, unknown>; hasOnset: () => boolean };

describe('compileTracks', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  async function events(code: string, track: string) {
    const pattern = await compileTracks(code, [track]);
    return (pattern.queryArc!(0, 4) as unknown as Hap[]).filter(hap => hap.hasOnset());
  }
  const label = (hap: Hap) => `${Number(hap.whole.begin.valueOf())} ${hap.value.s} ${hap.value.note ?? ''}`;

  // Onsets of the whole piece over four cycles, counted by hand from the code.
  it.each([
    ['stack', STACK, { KICK: ['bd', 16], BASS: ['sawtooth', 4], LEAD: ['triangle', 8] }],
    ['$:', DOLLAR, { KICK: ['bd', 16], BASS: ['sawtooth', 8] }],
    ['arrange', SECTIONS, { KICK: ['bd', 24], BASS: ['sawtooth', 2], LEAD: ['triangle', 2] }],
  ] as const)('gives each %s track exactly its own events (B1)', async (_form, code, expected) => {
    expect(exportableTracks(code)).toEqual(Object.keys(expected));
    for (const [track, [sound, count]] of Object.entries(expected)) {
      const found = await events(code, track);
      expect(new Set(found.map(hap => hap.value.s))).toEqual(new Set([sound]));
      expect(new Set(found.map(label)).size).toBe(count);
      expect(found).toHaveLength(count);
    }
  });

  it('keeps whole-piece processing (B2)', async () => {
    const found = await events(`${STACK}.room(.2)`, 'BASS');
    expect(found.every(hap => hap.value.room === 0.2)).toBe(true);
  });

  it('applies all() to a $: track (B3)', async () => {
    const found = await events(`${DOLLAR}\nall(x => x.room(.3))`, 'KICK');
    expect(found).toHaveLength(16);
    expect(found.every(hap => hap.value.room === 0.3)).toBe(true);
  });

  it('puts the live .p() back, also after a failure (B4)', async () => {
    const { Pattern } = await import('@strudel/core');
    const live = function (this: unknown) { return this; };
    Pattern.prototype.p = live;
    try {
      await compileTracks(DOLLAR, ['KICK']);
      expect(Pattern.prototype.p).toBe(live);
      await expect(compileTracks(DOLLAR.replace('s("bd*4")', 'nope("bd")'), ['KICK'])).rejects.toThrow();
      expect(Pattern.prototype.p).toBe(live);
    } finally {
      delete Pattern.prototype.p;
    }
  });
});
