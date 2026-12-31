import { beforeAll, describe, expect, it } from 'vitest';
import { describePlacement, describeSounding, lowestAtDownbeats, mergeDownbeats, type SoundingLayers } from '../groove';
import { soundingEvents } from '../../services/strudel';

// Bar 1 of a four-on-the-floor groove with a syncopated bass, in cycles (one cycle = one bar).
const groove: SoundingLayers = {
  KICK: [0, 0.1875, 0.25, 0.5, 0.75].map(begin => ({ begin, end: begin + 0.0625, sound: 'bd' })),
  BASS: [
    { begin: 0, end: 0.125, midi: 45 },
    { begin: 0.6875, end: 0.75, midi: 45 },
    { begin: 0.75, end: 1, midi: 52 },
  ],
};

describe('the existing groove, bar by bar', () => {
  it('shows each layer as a step grid, pitches for pitched layers and x for drums', () => {
    const view = describeSounding(groove, 1, 4, false)!;
    expect(view).toContain('KICK (unpitched, 4 steps per beat)');
    expect(view).toContain('  1| x..x x... x... x...');
    expect(view).toContain('BASS (pitched, 4 steps per beat)');
    expect(view).toContain('  1| A2 - . . / . . . . / . . . A2 / E3 - - -');
  });

  it('writes a repeated bar as % and says when onsets fall between steps', () => {
    const loop: SoundingLayers = { HAT: [0, 0.5, 1, 1.5].map(begin => ({ begin, end: begin + 0.1, sound: 'hh' })) };
    expect(describeSounding(loop, 2, 4, false)).toContain('  1| x . x .\n  2| %');
    const odd: SoundingLayers = { PERC: [{ begin: 0.1, end: 0.2, sound: 'rim' }] };
    expect(describeSounding(odd, 1, 4, true)).toContain('有些起音不在格上');
  });

  it('finds the lowest note at each downbeat across pitched layers, and keeps the lower of two', () => {
    const layers: SoundingLayers = {
      BASS: [{ begin: 0, end: 1, midi: 45 }, { begin: 1.5, end: 2, midi: 41 }],
      LEAD: [{ begin: 0, end: 0.5, midi: 69 }, { begin: 1, end: 1.25, midi: 70 }],
    };
    expect(lowestAtDownbeats(layers, 2)).toEqual(['A2', 'A#4']);
    expect(mergeDownbeats(['A4', 'Bb4'], ['A2', null])).toEqual(['A2', 'Bb4']);
  });
});

describe('where a lead sits in the groove', () => {
  it('counts onsets on the beat, the off-beat and sixteenths, and those shared with each layer', () => {
    const fact = describePlacement('LEAD', [0, 0.25, 0.375, 0.6875], groove, 4, false)!;
    expect(fact).toContain("LEAD's 4 onsets: on the beat 2, off-beat eighths 1, sixteenths 1");
    expect(fact).toContain('KICK (on the beat 4, off-beat eighths 0, sixteenths 1): together 2');
    expect(fact).toContain('BASS (on the beat 2, off-beat eighths 0, sixteenths 1): together 2');
  });
});

describe('querying a piece in the real Strudel engine', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('reads each layer\'s onsets with pitches and sounds, one bar per cycle', async () => {
    const code = 'setcpm(30)\nstack(\n  /* @layer BASS */\n  note("a2 ~ e3 ~").s("sawtooth"),\n  /* @layer KICK */\n  s("bd*4")\n)';
    const layers = await soundingEvents(code, 2);
    expect(layers.BASS.map(event => [event.begin, event.midi])).toEqual([[0, 45], [0.5, 52], [1, 45], [1.5, 52]]);
    expect(layers.KICK.filter(event => event.begin < 1).map(event => event.sound)).toEqual(['bd', 'bd', 'bd', 'bd']);
  });
});
