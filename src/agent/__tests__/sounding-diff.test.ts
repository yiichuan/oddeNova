import { describe, expect, it } from 'vitest';
import type { SoundingEvent } from '../groove';
import { midi } from '../score-readout';
import { describeSoundingChanges } from '../sounding-diff';

const FRACTION: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75 };

/** Bars written as the readout writes them ("D5 F5 D5:½ z:½"), as sounding events in 4/4. */
function events(bars: string[], level = 0.7): SoundingEvent[] {
  const result: SoundingEvent[] = [];
  bars.forEach((bar, index) => {
    let beat = 0;
    for (const token of bar.split(' ')) {
      const [name, length = '1'] = token.split(':');
      const whole = length.match(/^\d+/)?.[0] ?? '';
      const beats = Number(whole || 0) + (FRACTION[length.slice(whole.length)] ?? 0);
      if (name !== 'z') {
        result.push({ begin: index + beat / 4, end: index + (beat + beats) / 4, midi: midi(name), level });
      }
      beat += beats;
    }
  });
  return result;
}

// The right hand of the trace: fifteen bars, then the same with a two-bar prelude in front,
// re-copied with five Eb5 written an octave low.
const OLD = [
  'D5:2 F5:2 D5:½ C5:½ Bb4', 'C5 Bb4:½ A4:½ Bb4:2', 'G4 Bb4 Eb5 D5', 'C5:2 A4 C5', 'z D5:½ D5:½ D5:½ D5:½ D5:½ D5:½',
  'D5:½ Eb5:½ D5:½ Eb5:½ F5:½ Eb5:½ D5:½ Bb4:½', 'Bb4:½ C5:1½ z:½ Eb5:½ D5:½ C5:½', 'Bb4:½ A4:½ Bb4:½ C5:½ D5:½ C5:½ Bb4:½ C5:½',
  'C5:½ A4:1½ z Bb4:½ F4:½', 'G4 G4:2 z:½ Bb4:½', 'Bb4 F5:2 z:½ Bb4:½', 'Eb5:½ D5:½ Eb5:½ D5:½ F5:½ Eb5:½ D5:½ Bb4:½',
  'Bb4:½ C5:1½ z Bb4:½ C5:½', 'G4 Bb4 C5 Eb5', 'D5:2 Bb4:2',
];
const PRELUDE = ['z:½ G4:½ A4:½ Bb4:½ F5:1½ D5:½', 'Bb4:1½ G4:2½'];
const NEW = [...PRELUDE, ...OLD.map(bar => bar.replace(/Eb5/g, 'Eb4'))];

describe('describeSoundingChanges', () => {
  it('lines up bars moved by an inserted prelude and names only the bars that changed', () => {
    const text = describeSoundingChanges({ RH: events(OLD) }, { RH: events(NEW) }, 15, 17, 4, true)!;
    expect(text).toContain('旧第 1–15 小节整体后移 2 小节，对应新第 3–17 小节');
    expect(text).toContain('新增：第 1–2 小节');
    expect(text).toContain('变化的小节（5）');
    expect(text).toContain('RH 旧第 3 → 新第 5 小节: G4 A#4 D#5 D5 → G4 A#4 D#4 D5');
    expect(text).not.toContain('旧第 1 → 新第 3 小节');
  });

  it('says so when nothing that plays changed', () => {
    expect(describeSoundingChanges({ RH: events(OLD) }, { RH: events(OLD) }, 15, 15, 4, true)).toBe('改前改后实际发出的声音没有变化。');
    expect(describeSoundingChanges({ RH: events(OLD) }, { RH: events([...PRELUDE, ...OLD]) }, 15, 17, 4, false))
      .toContain('Every other bar sounds as before.');
  });

  it('marks bars whose notes stayed but whose loudness changed', () => {
    const louder = events(OLD).map(event => (event.begin >= 4 && event.begin < 5 ? { ...event, level: 0.9 } : event));
    expect(describeSoundingChanges({ RH: events(OLD) }, { RH: louder }, 15, 15, 4, true)).toContain('RH 第 5 小节：音不变，力度不同');
  });

  it('does not report loudness nudged by a few hundredths', () => {
    // trace-12: the same four bars performed again inside a longer piece.
    const nudged = events(OLD).map((event, index) => ({ ...event, level: 0.7 + (index % 2 ? 0.03 : -0.03) }));
    expect(describeSoundingChanges({ RH: events(OLD) }, { RH: nudged }, 15, 15, 4, true)).toBe('改前改后实际发出的声音没有变化。');
  });

  it('says the layers already there are unchanged when only new layers came in', () => {
    // trace-12 and 13: drums or a left hand added under an untouched part.
    const text = describeSoundingChanges({ RH: events(OLD) }, { RH: events(OLD), LH: events(['Bb2:4']) }, 15, 15, 4, true);
    expect(text).toBe('新声部 LH。\n原有音层的声音与改前相同。');
  });

  it('reports removed bars, new layers and silent layers', () => {
    const text = describeSoundingChanges(
      { RH: events(OLD), LH: events(['Bb2:4']) },
      { RH: events(OLD.slice(2)), PAD: events(['D4:4']) },
      15, 13, 4, true,
    )!;
    expect(text).toContain('旧第 3–15 小节整体前移 2 小节');
    expect(text).toContain('删去：旧第 1–2 小节');
    expect(text).toContain('新声部 PAD');
    expect(text).toContain('声部 LH 不再发声');
  });

  it('has nothing to compare against an empty draft', () => {
    expect(describeSoundingChanges({}, { RH: events(OLD) }, 1, 15, 4, true)).toBeUndefined();
  });

  it('caps the list of changed bars', () => {
    const many = Array.from({ length: 60 }, () => 'C4:4');
    const text = describeSoundingChanges({ RH: events(many) }, { RH: events(many.map(() => 'D4:4')) }, 60, 60, 4, true)!;
    expect(text).toContain('变化的小节（60）');
    expect(text).toContain('……另有 20 处未列出');
  });
});
