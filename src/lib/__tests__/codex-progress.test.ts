import { expect, it } from 'vitest';
import { changedPartNotes, draftChanges, musicCommentary, musicStepDetail, readableMusicDetail } from '../codex-progress';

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

it('reports only observed tempo, sound and gain changes, and skips untouched parts', () => {
  const before = 'setcpm(24)\nstack(/* @layer Keys */ note("c4").s("triangle").gain(0.3), /* @layer Pulse */ s("bd"))';
  const after = before.replace('24', '26').replace('triangle', 'sine').replace('0.3', '0.4');
  expect(draftChanges(before, after, true)).toEqual([
    '调整速度 · 96 → 104 BPM', '调整 Keys · 音色 triangle → sine · 增益 0.3 → 0.4',
  ]);
  expect(draftChanges(after, after, false)).toEqual([]);
});

it('keeps musical commentary without announcing knowledge reads from older threads', () => {
  const idea = '我想用快拍、贴地的低音和一条冷色短旋律。';
  expect(musicCommentary(idea + '我会用 composition、score 和 sound-design 技能写谱、选音色，再试听鼓和低音的推进感。')).toBe(idea);
  expect(musicCommentary('I’ll use the score skill. Keep the bass low.')).toBe('Keep the bass low.');
  expect(musicCommentary('读取 .agents/skills/score/SKILL.md。' + idea)).toBe(idea);
  expect(musicCommentary('The composition needs more space.')).toBe('The composition needs more space.');
  expect(musicCommentary('用鼓手的演奏技能丰富这一段。')).toBe('用鼓手的演奏技能丰富这一段。');
});

it('groups new parts and only explains actual changes using the matching score notes', () => {
  const code = 'setcpm(37)\nstack(/* @layer BASS */ note("c2"), /* @layer KICK */ s("bd"))';
  const notes = { BASS: '低音回应底鼓。', KICK: '底鼓保持四拍。', EXTRA: '不存在' };
  expect(draftChanges('', code, true)).toEqual(['加入 2 个声部']);
  expect(changedPartNotes('', code, notes)).toEqual([notes.BASS, notes.KICK]);
  expect(changedPartNotes(code, code.replace('37', '35'), notes)).toEqual([]);
  expect(changedPartNotes(code, code.replace('c2', 'd2'), notes)).toEqual([notes.BASS]);
});
