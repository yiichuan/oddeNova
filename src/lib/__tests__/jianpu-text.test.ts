import { describe, expect, it } from 'vitest';
import { describeJianpuReading, formatBeats, readJianpuText, type JianpuBar } from '../jianpu-text';

const bar = (bar: JianpuBar) => bar.notes.map(note => `${note.accidental}${note.degree}${note.octave > 0 ? "'".repeat(note.octave) : ','.repeat(-note.octave)}:${formatBeats(note.beats)}`).join(' ');

// A song's opening as jianpu.space prints it: the score, then the same text again as its source. Placeholder lyrics.
const JIANGNAN = [
  '06,_7,_1_5_-=3_.|1_.6,=---|7,_7,_7,_1_7,5,_6,_|----|',
  'L:啦啦啦啦啦啦啦 啦啦啦啦的啦啦',
  '0_6,_6,_7,_1_5_-=3_.|1_.6,=---|7,_7,_7,_1_2_1_7,_5,_|-_6,.--|',
  'L:嗒嗒嗒嗒嗒嗒嗒嗒 嗒嗒嗒嗒嗒嗒嗒嗒嗒',
  '51_1_-1_6,_|51_1_-_6_5|-_5.--|--01_2_|',
  'L:嘟嘟的嘟嘟 嘟嘟的嘟嘟 的_嘟',
];
const PAGE = [...JIANGNAN, '原始碼：', ...JIANGNAN].join('\n');

describe('readJianpuText', () => {
  it('reads the lengths the marks give, holds included', () => {
    const reading = readJianpuText(PAGE)!;
    const bars = reading.lines.flatMap(line => line.bars);
    expect(bar(bars[0])).toBe('0:1 6,:½ 7,:½ 1:½ 5:¾ 3:¾');
    expect(bar(bars[1])).toBe('1:¾ 6,:3¼');
    expect(bar(bars[7])).toBe('-:½ 6,:3½');
    expect(bar(bars[8])).toBe('5:1 1:½ 1:1½ 1:½ 6,:½');
    expect(bar(bars[9])).toBe('5:1 1:½ 1:1 6:½ 5:1');
    expect(bar(bars[11])).toBe('-:2 0:1 1:½ 2:½');
    expect(reading.beats).toBe(4);
    expect(reading.off).toEqual([]);
  });

  it('pairs each line with its lyric and reads a page printed twice once', () => {
    const reading = readJianpuText(PAGE)!;
    expect(reading.lines.map(line => [line.start, line.lyric])).toEqual([
      [1, '啦啦啦啦啦啦啦 啦啦啦啦的啦啦'], [5, '嗒嗒嗒嗒嗒嗒嗒嗒 嗒嗒嗒嗒嗒嗒嗒嗒嗒'], [9, '嘟嘟的嘟嘟 嘟嘟的嘟嘟 的_嘟'],
    ]);
  });

  it('reads octaves, accidentals and dotted lengths', () => {
    const reading = readJianpuText("1''_#4_b7,,2.3_|5=5=5_6-.|")!;
    expect(reading.lines[0].bars.map(bar)).toEqual(["1'':½ #4:½ b7,,:1 2:1½ 3:½", '5:¼ 5:¼ 5:½ 6:2½']);
  });

  it('marks bars that do not add up, and gives nothing when most do not', () => {
    const reading = readJianpuText('1234|1234|123|1234|')!;
    expect(reading.off).toEqual([3]);
    expect(describeJianpuReading(reading, true)).toContain('1:1 2:1 3:1 ‹3 拍›');
    expect(readJianpuText('1234|123|12|1|')).toBeUndefined();
  });

  it('takes the meter from the page when it gives one', () => {
    expect(readJianpuText('1=D 3/4\n123|1-1|')?.beats).toBe(3);
  });

  it('gives nothing for text that is not jianpu', () => {
    expect(readJianpuText('X:1\nK:C\n|C D E F|G A B c|')).toBeUndefined();
    expect(readJianpuText('e|---3---0---|\nB|---0---1---|')).toBeUndefined();
    expect(readJianpuText('這首歌寫於 2004 年，收錄在專輯裡。')).toBeUndefined();
    expect(readJianpuText('1234|')).toBeUndefined();
  });

  it('writes the reading bar by bar with its lyric', () => {
    const text = describeJianpuReading(readJianpuText(PAGE)!, true);
    expect(text).toContain('每小节 4 拍');
    expect(text).toContain('第 1–4 小节: | 0:1 6,:½ 7,:½ 1:½ 5:¾ 3:¾ | 1:¾ 6,:3¼ |');
    expect(text).toContain('|   啦啦啦啦啦啦啦');
  });

  it('reads a short first bar as a pickup, completed by a short last bar', () => {
    // Chord names above the notes, one beat of pickup.
    const reading = readJianpuText('    C            Em7\n5, | 1.3_ 5.1_ | 7,.3_ 5.5_ |\nL:啦啦啦啦啦啦啦\n2--5, | 1-- |')!;
    expect(reading).toMatchObject({ beats: 4, pickup: 1, off: [] });
    const text = describeJianpuReading(reading, true);
    expect(text).toContain('第 1 小节是弱起，只有 1 拍');
    expect(text).not.toContain('‹');
  });
});
