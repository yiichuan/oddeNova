import { beforeEach, expect, it, vi } from 'vitest';
import { SESSION_TITLE_LIMIT, sessionTitleLength } from '../../../shared/session-title';
import { generateConversationTitle, sanitizeConversationTitle, type ConversationTitleInput } from '../conversation-title';

const chatOnce = vi.hoisted(() => vi.fn());
vi.mock('../llm-loader', () => ({ chatOnce }));

beforeEach(() => { chatOnce.mockReset(); });

const cases: [ConversationTitleInput, string][] = [
  [{ firstMessage: 'try some music', firstReply: 'Sure, let us start with a warm electric piano.', uiLanguage: 'zh' }, 'Open Jam'],
  [{ firstMessage: '来一段轻松的爵士', firstReply: '好的，先铺一段松弛的爵士和弦。', uiLanguage: 'en' }, '轻松爵士'],
  [{ firstMessage: '请用英文回答', firstReply: 'Sure, here is a bright acoustic groove.', uiLanguage: 'zh' }, 'Bright Acoustic Groove'],
  [{ firstMessage: '', firstReply: '这幅蓝天参考图很适合轻盈的铺底。', attachmentSummary: 'Blue sky gradient', uiLanguage: 'zh' }, '蓝天轻盈铺底'],
  [{ firstMessage: '', firstReply: 'I transcribed your hummed melody in C major.', attachmentSummary: 'take 1: C4 D4 E4', uiLanguage: 'en' }, 'Hummed C Major Melody'],
];

it.each(cases)('names the conversation from first message, first reply and existing attachment summary without replyLanguage', async (input, title) => {
  chatOnce.mockResolvedValueOnce('“' + title + '”');
  await expect(generateConversationTitle(input)).resolves.toBe(title);
  expect(chatOnce).toHaveBeenCalledOnce();
  const [system, data, config] = chatOnce.mock.calls[0];
  expect(system).not.toMatch(/\breplyLanguage\b/i);
  expect(system).toContain('firstReply');
  expect(system).toContain('uiLanguage');
  const payload = JSON.parse(data);
  expect(payload).not.toHaveProperty('replyLanguage');
  if (input.firstMessage) expect(payload.firstMessage).toBe(input.firstMessage);
  if (input.firstReply) expect(payload.firstReply).toBe(input.firstReply);
  if (input.attachmentSummary) expect(payload.attachmentSummary).toBe(input.attachmentSummary);
  expect(payload.uiLanguage).toBe(input.uiLanguage);
  expect(config).toMatchObject({ thinking: 'disabled' });
});

it('rejects empty material before calling the model', async () => {
  await expect(generateConversationTitle({ firstMessage: '  ', uiLanguage: 'zh' })).rejects.toThrow();
  expect(chatOnce).not.toHaveBeenCalled();
});

it('strips wrappers, takes one line, caps length and rejects empty title output', () => {
  expect(sanitizeConversationTitle('标题：《日落》\nMore')).toBe('日落');
  expect(sanitizeConversationTitle('1. Open Jam')).toBe('Open Jam');
  expect(sessionTitleLength(sanitizeConversationTitle('长'.repeat(300)))).toBe(SESSION_TITLE_LIMIT);
  expect(() => sanitizeConversationTitle('Title: ""')).toThrow();
});
