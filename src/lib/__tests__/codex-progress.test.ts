import { expect, it } from 'vitest';
import { isSafeChatMessageTransfer } from '../humming-transfer';
import { changedPartNotes, draftChanges, musicCommentary, musicStepDetail, readableMusicDetail } from '../codex-progress';

it('explains the duration of a loop independently of the amount rendered', () => {
  const step = { type: 'musicStep', cycles: 32, seconds: 91.4 } as const;
  expect(musicStepDetail({ ...step, action: 'validate' }, true)).toBe('循环一遍约需 1 分 31 秒。');
  expect(musicStepDetail({ ...step, action: 'inspect', tracks: 10 }, true)).toBe(
    '识别出 10 条音轨，循环一遍约需 1 分 31 秒。',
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

it('keeps musical updates and Bossa Nova while hiding runtime troubleshooting', () => {
  expect(musicCommentary('工作台还是空的，`nova` 入口的链接有点偏。我先找到正确命令，再继续搭曲式和声部。')).toBe('');
  expect(musicCommentary('我先看看这首作品的工作台，再搭曲式。让古筝和笛子一问一答。')).toBe('让古筝和笛子一问一答。');
  expect(musicCommentary('Nova is missing. I’ll edit music.strudel. Keep the Bossa Nova groove.')).toBe('Keep the Bossa Nova groove.');
  expect(musicCommentary('换成 Bossa Nova，吉他轻一点。')).toBe('换成 Bossa Nova，吉他轻一点。');
  expect(musicCommentary('MCP 连接中，去 /tmp/song 重试。')).toBe('');
});

it('preserves studio form metadata in transferred sessions and rejects malformed values', () => {
  const progress = { id: 'form', role: 'progress', content: 'Form', timestamp: 1 };
  const form = { kind: 'strategy', title: 'Form', studio: true, showForm: true, bpm: 84, formBars: 16 };
  expect(isSafeChatMessageTransfer({ ...progress, routerProgress: form })).toBe(true);
  for (const invalid of [{ studio: 1 }, { bpm: -1 }, { formBars: 1.2 }, { showForm: 'yes' }]) {
    expect(isSafeChatMessageTransfer({ ...progress, routerProgress: { ...form, ...invalid } })).toBe(false);
  }
});
