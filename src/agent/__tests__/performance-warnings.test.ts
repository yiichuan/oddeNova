import { describe, expect, it } from 'vitest';
import { articulationRatio, flatSwingWarning, staccatoWarning, swingIsFlat, swingSlices } from '../performance-warnings';

const eighths = (steps: number[], length: number, release = 0) =>
  steps.map(step => ({ begin: step / 8, length, release }));

describe('articulationRatio', () => {
  it('measures how much of the gap to the next note a line sounds', () => {
    // A note on every other eighth, each sounding 70% of an eighth: 0.35 of the gap.
    expect(articulationRatio(eighths([1, 3, 5, 7, 9, 11], 0.7 / 8), 0.5)).toBeCloseTo(0.35);
    // Legato: each note lasts until the next.
    expect(articulationRatio(eighths([0, 1, 2, 3, 4, 5], 1 / 8), 0.5)).toBe(1);
  });

  it('counts the release tail and treats a chord as one onset', () => {
    // 0.1 cycle of note plus 0.3 s release at 0.5 cps = 0.25 cycle, a full quarter.
    expect(articulationRatio(eighths([0, 2, 4, 6, 8], 0.1, 0.3), 0.5)).toBe(1);
    const chord = [0, 2, 4, 6, 8].flatMap(step => [
      { begin: step / 8, length: 0.02, release: 0 },
      { begin: step / 8, length: 0.25, release: 0 },
    ]);
    expect(articulationRatio(chord, 0.5)).toBe(1);
  });

  it('does not judge a line with too few successive notes', () => {
    expect(articulationRatio(eighths([0, 4], 0.05), 0.5)).toBeUndefined();
  });
});

describe('swing checks', () => {
  it('reads the slice count from swingBy or swing', () => {
    expect(swingSlices('note("c d").swingBy(0.35, 4).gain(1)')).toBe(4);
    expect(swingSlices('s("hh*16").swing(8)')).toBe(8);
    expect(swingSlices('s("hh*8")')).toBeUndefined();
  });

  it('flags a line whose onsets all sit in one half of each slice', () => {
    // Off-beat eighths only, swung as eighths: every note just moves later.
    expect(swingIsFlat([1, 3, 5, 7, 9].map(step => step / 8 + 0.04), 4)).toBe(true);
    // On- and off-beats: swing makes long-short pairs.
    expect(swingIsFlat([0, 1, 2, 3, 4, 5].map(step => step / 8), 4)).toBe(false);
  });

  it('names the track in both languages', () => {
    expect(staccatoWarning('LEAD', 0.35, true)).toMatch(/^@layer LEAD: .*35%/);
    expect(flatSwingWarning('LEAD', 4, false)).toMatch(/^@layer LEAD: .*1\/4 cycle/);
  });
});
