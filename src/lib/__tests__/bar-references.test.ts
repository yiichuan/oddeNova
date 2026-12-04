import { describe, expect, it } from 'vitest';
import { findBarReferences, parseCount } from '../bar-references';

const bars = (text: string, total = 16) => findBarReferences(text, total).map((ref) => ref.bar);
const keyAfter = (text: string, total = 16) =>
  findBarReferences(text, total).map((ref) => text.slice(0, ref.index));

describe('parseCount', () => {
  it('reads arabic, chinese and english numbers', () => {
    expect(parseCount('12')).toBe(12);
    expect(parseCount('五')).toBe(5);
    expect(parseCount('十')).toBe(10);
    expect(parseCount('十二')).toBe(12);
    expect(parseCount('二十四')).toBe(24);
    expect(parseCount('两')).toBe(2);
    expect(parseCount('一百零五')).toBe(105);
    expect(parseCount('Four')).toBe(4);
    expect(parseCount('abc')).toBeNaN();
  });
});

describe('findBarReferences', () => {
  it('finds ordinal bars and places the key right after them', () => {
    const text = '第五小节鼓和贝斯进来';
    expect(bars(text)).toEqual([5]);
    expect(keyAfter(text)).toEqual(['第五小节']);
    expect(bars('从第 9 小节开始')).toEqual([9]);
  });

  it('starts a range at its first bar', () => {
    expect(bars('九到十二小节是抬升')).toEqual([9]);
    expect(bars('第九到第十二小节是抬升')).toEqual([9]);
    expect(bars('第 9–12 小节')).toEqual([9]);
    expect(bars('13-16小节收束')).toEqual([13]);
    expect(keyAfter('九到十二小节是抬升')).toEqual(['九到十二小节']);
  });

  it('maps the opening bars to the start and the last bars to the end', () => {
    expect(bars('前四小节只有电钢的九和弦')).toEqual([1]);
    expect(bars('最后两小节淡出', 16)).toEqual([15]);
    expect(bars('后四小节加入弦乐', 16)).toEqual([13]);
  });

  it('does not treat "after" as "the last"', () => {
    expect(bars('之后四小节保持不变')).toEqual([]);
    expect(bars('然后两小节')).toEqual([]);
  });

  it('ignores lengths that are not positions', () => {
    expect(bars('一共 16 小节，98 BPM')).toEqual([]);
    expect(bars('每 4 小节一个循环')).toEqual([]);
    expect(bars('a four-bar motif over 8 bars')).toEqual([]);
  });

  it('drops positions outside the piece', () => {
    expect(bars('第二十小节', 16)).toEqual([]);
    expect(bars('九到二十小节', 16)).toEqual([]);
    expect(bars('最后二十小节', 16)).toEqual([]);
    expect(bars('第五小节', 0)).toEqual([]);
  });

  it('reads english positions', () => {
    expect(bars('Drums and bass enter at bar 5.')).toEqual([5]);
    expect(bars('Bars 9–12 build the lift.')).toEqual([9]);
    expect(bars('measures 3 to 4')).toEqual([3]);
    expect(bars('The first four bars are just the Rhodes.')).toEqual([1]);
    expect(bars('the last two bars fade out', 16)).toEqual([15]);
    expect(bars('the final bar', 16)).toEqual([16]);
  });

  it('keeps several references in order', () => {
    const text = '前四小节铺垫，第五小节鼓进来，九到十二小节抬升，最后四小节收束';
    expect(bars(text, 16)).toEqual([1, 5, 9, 13]);
  });
});
