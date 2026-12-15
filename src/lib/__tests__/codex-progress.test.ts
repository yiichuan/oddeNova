import { expect, it } from 'vitest';
import { musicStepDetail, readableMusicDetail } from '../codex-progress';

it('explains the duration of a loop independently of the amount rendered', () => {
  const step = { type: 'musicStep', cycles: 32, seconds: 91.4 } as const;
  expect(musicStepDetail({ ...step, action: 'validate' }, true)).toBe('循环一遍约需 1 分 31 秒。');
  expect(musicStepDetail({ ...step, action: 'inspect', tracks: 10 }, true)).toBe(
    '识别出 10 条音轨，循环一遍约需 1 分 31 秒。',
  );
  expect(musicStepDetail({ ...step, action: 'render', seconds: 55 }, true)).toBe(
    '从曲首生成了 55 秒的音频。',
  );
  expect(musicStepDetail({ ...step, action: 'listen', start: 45, seconds: 8 }, true)).toBe(
    '截取了 0:45–0:53 的片段，时长 8 秒。',
  );
  expect(musicStepDetail({ ...step, action: 'listen', start: 58, seconds: 6 }, false)).toContain('0:58–1:04');
});

it('explains saved measurements without changing unrelated content', () => {
  expect(readableMusicDetail('nova-validate', '32 个周期 · 91.4 秒')).toBe('循环一遍约需 1 分 31 秒。');
  expect(readableMusicDetail('nova-inspect', '10 条音轨 · 1 个周期 · 2.9 秒')).toBe(
    '识别出 10 条音轨，循环一遍约需 3 秒。',
  );
  expect(readableMusicDetail('nova-render', '55 秒')).toBe('从曲首生成了 55 秒的音频。');
  expect(readableMusicDetail('nova-listen', '45–53 秒')).toContain('0:45–0:53');
  expect(readableMusicDetail('nova-validate', '32 cycles · 91.4 s')).toBe('One loop lasts about 1 min 31 s.');
  expect(readableMusicDetail('other', '55 秒')).toBe('55 秒');
  expect(readableMusicDetail('nova-render', '已有说明')).toBe('已有说明');
});
