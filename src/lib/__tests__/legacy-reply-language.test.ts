import { describe, expect, it, vi } from 'vitest';
import {
  sanitizeLegacyMessage,
  sanitizeLegacyMessages,
  stripLegacyReplyLanguageHeader,
} from '../legacy-reply-language';
import { normalizeSession } from '../session-storage';
import { conversationHistoryFromMessages } from '../conversation-history';
import { isSafeChatMessageTransfer, projectChatMessageForTransfer } from '../humming-transfer';
import { runReplay } from '../../hooks/useReplay';
import { fetchShare } from '../../services/share';
import { getCloudSession } from '../../services/cloud-session-repository';
import type { ChatMessage } from '../../hooks/useChat';
import type { Session } from '../../hooks/useSessions';

vi.mock('../../services/auth-service', () => ({
  getAccessToken: vi.fn(async () => 'test-token'),
}));

describe('stripLegacyReplyLanguageHeader', () => {
  it.each([
    ['single LF line', 'replyLanguage: zh\n你好！', '你好！'],
    ['single CRLF line with region tag', 'replyLanguage: zh-CN\r\n你好！', '你好！'],
    ['full-width colon and optional spaces', '  replyLanguage ： en-US  \nHello there.', 'Hello there.'],
    ['consecutive double lines', 'replyLanguage: zh\nreplyLanguage: en-US\nHello!', 'Hello!'],
    ['consecutive double lines with blank line and CRLF', 'replyLanguage: zh-Hans\r\n\r\nreplyLanguage：ja\r\nこんにちは', 'こんにちは'],
    ['header-only EOF without newline', 'replyLanguage: en', ''],
    ['header-only EOF with trailing newline', 'replyLanguage: zh-Hant-TW\r\n', ''],
    ['case-insensitive header', 'REPLYLANGUAGE: fr-CA\nBonjour', 'Bonjour'],
  ])('strips %s idempotently', (_name, input, expected) => {
    const once = stripLegacyReplyLanguageHeader(input);
    expect(once).toBe(expected);
    expect(stripLegacyReplyLanguageHeader(once)).toBe(expected);
  });

  it.each([
    ['normal prose', '这里是一段轻快的钢琴旋律。'],
    ['header in middle of prose', 'Hello\nreplyLanguage: en\nWorld'],
    ['non-standalone prose on first line', 'replyLanguage: en was an old protocol line.'],
    ['invalid tag text', 'replyLanguage: not a tag\nAnswer'],
    ['empty value', 'replyLanguage:\nAnswer'],
    ['numeric value', 'replyLanguage: 123\nAnswer'],
  ])('never damages %s', (_name, text) => {
    expect(stripLegacyReplyLanguageHeader(text)).toBe(text);
  });

  it('sanitizes only assistant messages and leaves user messages untouched', () => {
    const user: ChatMessage = { id: 'u1', role: 'user', content: 'replyLanguage: en\nWhy did this appear?', timestamp: 1 };
    const assistant: ChatMessage = { id: 'a1', role: 'assistant', content: 'replyLanguage: zh-CN\n已经修复了。', timestamp: 2 };
    const cleaned = sanitizeLegacyMessages([user, assistant]);
    expect(cleaned[0]).toBe(user);
    expect(cleaned[1].content).toBe('已经修复了。');
    expect(sanitizeLegacyMessage(cleaned[1])).toBe(cleaned[1]);
    expect(sanitizeLegacyMessages(cleaned)).toBe(cleaned);
  });
});

describe('legacy dirty header projection and field compatibility across read entry points', () => {
  const dirtyAssistant: ChatMessage = {
    id: 'a-legacy',
    role: 'assistant',
    content: 'replyLanguage: en\nreplyLanguage：zh-CN\r\n已为你编好主旋律。',
    timestamp: 2,
  };
  const legacyUser = {
    id: 'u-legacy',
    role: 'user' as const,
    content: 'replyLanguage: zh\n帮我看看',
    replyLanguage: 'zh-CN',
    timestamp: 1,
  };

  it('sanitizes assistant messages in normalizeSession even on the no-inputMode branch without mutating stored records', () => {
    const stored = {
      id: 's-no-input-mode',
      title: 'Legacy Session',
      code: '',
      messages: [legacyUser, dirtyAssistant],
      createdAt: 1,
      updatedAt: 2,
    };
    const normalized = normalizeSession(stored as unknown as Session);
    expect(normalized.inputMode).toBeUndefined();
    expect(normalized.messages[0].content).toBe('replyLanguage: zh\n帮我看看');
    expect(normalized.messages[1].content).toBe('已为你编好主旋律。');
    // Original stored object is untouched.
    expect(dirtyAssistant.content).toContain('replyLanguage: en');
  });

  it('sanitizes assistant messages in conversationHistoryFromMessages', () => {
    const history = conversationHistoryFromMessages([legacyUser as ChatMessage, dirtyAssistant]);
    expect(history).toEqual([
      { role: 'user', content: 'replyLanguage: zh\n帮我看看' },
      { role: 'assistant', content: '已为你编好主旋律。' },
    ]);
  });

  it('sanitizes assistant messages in replay', async () => {
    vi.useFakeTimers();
    try {
      const appended: ChatMessage[] = [];
      const running = runReplay([dirtyAssistant], {
        onAppendMessage: (msg) => appended.push(msg),
        onSetInputText: vi.fn(),
        onPlay: vi.fn(),
      });
      await vi.runAllTimersAsync();
      await running;
      expect(appended).toHaveLength(1);
      expect(appended[0].content).toBe('已为你编好主旋律。');
    } finally {
      vi.useRealTimers();
    }
  });

  it('sanitizes assistant messages in fetchShare and getCloudSession', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          version: 1,
          title: 'Shared',
          code: '',
          messages: [legacyUser, dirtyAssistant],
          sharedAt: 10,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          session: {
            id: 'cloud-1',
            title: 'Cloud',
            code: '',
            messages: [legacyUser, dirtyAssistant],
            createdAt: 1,
            updatedAt: 2,
          },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const share = await fetchShare('share-1');
      expect(share.messages[1].content).toBe('已为你编好主旋律。');
      const cloud = await getCloudSession('cloud-1', 'user-1');
      expect(cloud.messages[1].content).toBe('已为你编好主旋律。');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts legacy persisted replyLanguage fields on transfer while dropping them and stripping dirty headers', () => {
    expect(isSafeChatMessageTransfer(legacyUser)).toBe(true);
    expect(isSafeChatMessageTransfer({ ...legacyUser, replyLanguage: 123 })).toBe(false);
    const projectedUser = projectChatMessageForTransfer(legacyUser as ChatMessage);
    expect('replyLanguage' in projectedUser).toBe(false);
    const projectedAssistant = projectChatMessageForTransfer(dirtyAssistant);
    expect(projectedAssistant.content).toBe('已为你编好主旋律。');
  });
});
