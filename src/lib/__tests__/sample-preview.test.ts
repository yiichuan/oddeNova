import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUDITION_CUT_GROUP, BYTEBEAT_PRESET_COUNT, buildPreviewEvent, describeRegisteredSound } from '../sample-preview';
// @ts-expect-error The GM registry is a plain JS module.
import gmFonts from '../gm-fonts.js';

describe('describeRegisteredSound', () => {
  it('采样文件夹：按文件数计版本', () => {
    expect(describeRegisteredSound({ type: 'sample', samples: ['a.wav', 'b.wav', 'c.wav'] }))
      .toEqual({ kind: 'sample', variants: 3 });
  });

  it('按音高录制的采样：需要音符', () => {
    expect(describeRegisteredSound({ type: 'sample', samples: { C4: 'c4.mp3', A4: 'a4.mp3' } }))
      .toEqual({ kind: 'pitched', variants: 1 });
  });

  it('音色库与合成器：需要音符', () => {
    expect(describeRegisteredSound({ type: 'soundfont' })).toEqual({ kind: 'pitched', variants: 1 });
    expect(describeRegisteredSound({ type: 'synth' })).toEqual({ kind: 'pitched', variants: 1 });
  });

  it('bytebeat：预设数与目录中的所有候选下标一致', () => {
    const info = describeRegisteredSound({ type: 'synth' }, 'bytebeat');
    expect(info).toEqual({ kind: 'pitched', variants: BYTEBEAT_PRESET_COUNT });
    const catalog = JSON.parse(readFileSync(resolve(process.cwd(), 'public/sample-annotations/catalog.json'), 'utf8')) as {
      samples: Array<{ key: string; variants: Array<{ index: number }> }>;
    };
    const bytebeat = catalog.samples.find(sample => sample.key === 'bytebeat');
    expect(bytebeat?.variants.map(variant => variant.index)).toEqual(
      Array.from({ length: BYTEBEAT_PRESET_COUNT }, (_, index) => index),
    );
  });

  it('未注册的名字返回 null', () => {
    expect(describeRegisteredSound(undefined)).toBeNull();
  });
});

describe('buildPreviewEvent', () => {
  it('GM halo：八个版本都能用相同的音高单独试听', () => {
    const name = 'gm_pad_halo';
    const info = describeRegisteredSound({ type: 'soundfont', fonts: gmFonts[name] });
    expect(info).toEqual({ kind: 'pitched', variants: 8 });
    for (let variant = 0; variant < 8; variant++) {
      expect(buildPreviewEvent(name, info, { variant }).value)
        .toMatchObject({ s: name, note: 'c4', n: variant });
    }
  });

  it('采样：带版本号，并截断在固定时长内', () => {
    const { value, duration } = buildPreviewEvent('bd', { kind: 'sample', variants: 4 }, { variant: 2 });
    expect(value).toMatchObject({ s: 'bd', n: 2, clip: 1, cut: AUDITION_CUT_GROUP });
    expect(value).not.toHaveProperty('note');
    expect(duration).toBeGreaterThan(0);
  });

  it('采样：版本号超出范围时回绕', () => {
    expect(buildPreviewEvent('bd', { kind: 'sample', variants: 4 }, { variant: 5 }).value.n).toBe(1);
  });

  it('有音高的声音：带音符，默认 c4', () => {
    expect(buildPreviewEvent('gm_piano', { kind: 'pitched', variants: 1 }).value)
      .toMatchObject({ s: 'gm_piano', note: 'c4' });
    expect(buildPreviewEvent('gm_acoustic_bass', { kind: 'pitched', variants: 1 }, { note: 'c2' }).value.note)
      .toBe('c2');
  });

  it('每次返回新对象（superdough 会写入 value）', () => {
    const info = { kind: 'sample' as const, variants: 1 };
    expect(buildPreviewEvent('bd', info).value).not.toBe(buildPreviewEvent('bd', info).value);
  });
});
