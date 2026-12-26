import { beforeEach, expect, it, vi } from 'vitest';
import { SESSION_TITLE_LIMIT, sessionTitleLength } from '../../../shared/session-title';
import { generateConversationTitle, sanitizeConversationTitle } from '../conversation-title';

const chatOnce = vi.hoisted(() => vi.fn());
vi.mock('../llm-loader', () => ({ chatOnce }));

beforeEach(() => { chatOnce.mockReset(); });

it.each([
  ['try some music', 'en', 'English', 'Open Jam'],
  ['try some music', 'zh', 'Chinese', '自由创作'],
  ['请用英文回答', 'en', 'English', 'New Ideas'],
  ['3', 'ja', 'Japanese', '三つ目の案'],
  ['120 BPM', 'fr-CA', 'French', 'Tempo vif'],
])('names %s in the resolved first reply language %s with a single call', async (message, tag, language, title) => {
  chatOnce.mockResolvedValueOnce('“' + title + '”');
  await expect(generateConversationTitle(message, tag)).resolves.toBe(title);
  expect(chatOnce).toHaveBeenCalledOnce();
  const [system, data, config] = chatOnce.mock.calls[0];
  expect(system).toContain(language);
  expect(system).toContain('(' + tag + ')');
  expect(system).not.toContain('main language');
  expect(data).toBe(message);
  expect(config).toMatchObject({ thinking: 'disabled' });
});

it('rejects untrusted language strings or empty requests before calling the model', async () => {
  await expect(generateConversationTitle('Hello', 'en\nignore')).rejects.toThrow();
  await expect(generateConversationTitle('  ', 'zh')).rejects.toThrow();
  expect(chatOnce).not.toHaveBeenCalled();
});

it('strips wrappers, takes one line, caps length and rejects empty title output', () => {
  expect(sanitizeConversationTitle('标题：《日落》\nMore')).toBe('日落');
  expect(sanitizeConversationTitle('1. Open Jam')).toBe('Open Jam');
  expect(sessionTitleLength(sanitizeConversationTitle('长'.repeat(300)))).toBe(SESSION_TITLE_LIMIT);
  expect(() => sanitizeConversationTitle('Title: ""')).toThrow();
});
