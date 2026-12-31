import { describe, expect, it } from 'vitest';
import { previewEffectFolds, sliceTokens } from '../live-code-folds';

const ROWS = [
  'note(`',
  '  c3 e3',
  '`).slow(2)',
  '  .velocity(`',
  '  0.5 0.6',
  '  0.7',
  '`.slow(2))',
  '  .s("piano")',
];

describe('previewEffectFolds', () => {
  it('folds effect runs to one row, keeping the text around the literal', () => {
    const folds = previewEffectFolds(ROWS, false);
    expect([...folds.keys()]).toEqual([3]);
    expect(folds.get(3)).toMatchObject({ head: 3, last: 6, prefixEnd: 12, suffixStart: 1, summary: '2 bars · 0.5–0.7' });
    expect(ROWS[3].slice(0, 12)).toBe('  .velocity(');
    expect(ROWS[6].slice(1)).toBe('.slow(2))');
  });

  it('folds a run still being streamed to the last row that has arrived', () => {
    const folds = previewEffectFolds(ROWS.slice(0, 5), false);
    expect(folds.get(3)).toMatchObject({ head: 3, last: 4, suffixStart: ROWS[4].length, summary: '1 lines · 0.5–0.6' });
  });

  it('leaves note runs open', () => {
    expect(previewEffectFolds(ROWS.slice(0, 3), false).size).toBe(0);
  });
});

describe('sliceTokens', () => {
  it('cuts highlighted tokens at columns', () => {
    const tokens = [{ text: '  .' }, { text: 'velocity', color: 'x' }, { text: '(`' }];
    expect(sliceTokens(tokens, 0, 12)).toEqual([{ text: '  .' }, { text: 'velocity', color: 'x' }, { text: '(' }]);
    expect(sliceTokens(tokens, 5)).toEqual([{ text: 'locity', color: 'x' }, { text: '(`' }]);
  });
});
