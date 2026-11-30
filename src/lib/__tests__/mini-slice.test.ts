import { describe, expect, it } from 'vitest';
import { miniCycles, sliceMini } from '../mini-slice';

const cut = (mini: string, range: [number, number], control = false) => {
  const cycles = miniCycles(mini);
  if (!cycles) throw new Error(`cannot cut ${mini}`);
  return sliceMini(cycles, range, { control });
};

describe('miniCycles', () => {
  it('reads strings without alternation as constant', () => {
    expect(miniCycles('[~ 1]*4')).toEqual({ kind: 'constant' });
    expect(miniCycles('0.7 1 0.8')).toEqual({ kind: 'constant' });
  });

  it('refuses randomness, polymeter, stacked or slowed children and fast inner alternations', () => {
    for (const mini of ['<a b?>', '<a | b>', '<{a b}%4>', '<a, b>', '<a/2 b>', '<[0 <1 2>]*2>', '<[0 <1 2>]@2 3>', '<[0 [<1 2> 3]/2] 4>']) {
      expect(miniCycles(mini), mini).toBeNull();
    }
  });
});

describe('sliceMini', () => {
  it('reads a sped-up alternation as the values each cycle plays', () => {
    expect(cut('<0.22 0.42 0.28 0.48>*2', [1, 2], true)).toBe('0.28 0.48');
    expect(cut('<0.22 0.42 0.28 0.48>*2', [26, 40], true)).toBe('<[0.22 0.42] [0.28 0.48]>');
    expect(cut('<a b c>*2', [0, 3])).toBe('<[a b] [c a] [b c]>');
    expect(miniCycles('<a@2 b>*2')).toBeNull();
  });

  it('resolves an inner alternation whose options are sped up, once per pass of the outer one', () => {
    const hats = '<[hh*4]!2 <[hh*8] [hh*16]>!2 ~>';
    expect(cut(hats, [2, 4])).toBe('hh*8');
    expect(cut(hats, [7, 9])).toBe('hh*16');
    expect(miniCycles('~ sd ~ <sd [sd*3]>')).toMatchObject({ kind: 'cycles', nested: true });
  });


  it('cuts a control alternation per section and merges held values', () => {
    const gain = '<0.14@2 0.2@2 0.28@2 0.34@8 0.4@10 0.3@6 0.22@2 0.12@2 0@2>';
    expect(cut(gain, [0, 4], true)).toBe('<0.14@2 0.2@2>');
    expect(cut(gain, [8, 24], true)).toBe('<0.34@6 0.4@10>');
    expect(cut('<0@4 0.8@12>', [4, 16], true)).toBe('0.8');
  });

  it('cuts notes child by child, shortening a repeat to its period', () => {
    expect(cut('<[0 2] [0 3] [1 2]>', [1, 2])).toBe('0 3');
    expect(cut('<a b c d>', [4, 16])).toBe('<a b c d>');
    expect(cut('<[0 2]!4 [1 1]>', [0, 4])).toBe('0 2');
    expect(cut('<a b c>', [12, 16])).toBe('<a b c>');
    expect(cut('<0.55 0.6 0.58 0.7>', [26, 40], true)).toBe('<0.58 0.7 0.55 0.6>');
  });

  it('keeps held notes whole and refuses to split a held group', () => {
    expect(cut('<c2@4 d2>', [0, 5])).toBe('<c2@4 d2>');
    expect(cut('<[0 1]@2 5>', [1, 3])).toBeNull();
  });

  it('writes an inner alternation as the value it has on that pass', () => {
    // The child plays once per pass of the outer alternation: 2, 3, 2, …
    expect(cut('<[0 <2 3>] 9>', [0, 4])).toBe('<[0 2] 9 [0 3] 9>');
    expect(cut('0 <2 3> 4', [1, 2])).toBe('0 3 4');
  });
});
