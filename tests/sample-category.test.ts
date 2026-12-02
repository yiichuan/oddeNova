import { describe, expect, it } from 'vitest';
import { categoryFor } from '../scripts/sample-annotations/catalog';

describe('categoryFor VCSL instruments', () => {
  it('groups pianos and organs as keyboards rather than by their Hornbostel–Sachs family', () => {
    expect(categoryFor('vcsl', 'steinway', 'Chordophones/Zithers/Grand%20Piano,%20Steinway%20B/A0.wav')).toEqual({
      category: '钢琴 piano', categoryEvidence: 'VCSL directory: Chordophones/Zithers/Grand Piano, Steinway B', articulation: null,
    });
    expect(categoryFor('vcsl', 'pipeorgan_loud', 'Aerophones/Edge-blown Aerophones/Pipe Organ/Loud/C2.wav').category).toBe('风琴 Organ');
  });

  it('keeps the family for other instruments', () => {
    expect(categoryFor('vcsl', 'harp', 'Chordophones/Composite Chordophones/Concert Harp/C4.wav').category).toBe('弦乐 strings · Concert Harp');
    expect(categoryFor('vcsl', 'recorder_alto_sus', 'Aerophones/Edge-blown Aerophones/Baroque Alto Recorder/Sustain/C5.wav'))
      .toMatchObject({ category: '管乐 winds · Baroque Alto Recorder', articulation: 'Sustain' });
  });
});
