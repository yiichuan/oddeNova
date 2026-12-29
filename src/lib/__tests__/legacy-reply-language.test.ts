import { describe, expect, it, vi } from 'vitest';
import {
  createReplyLanguageHeaderFilter,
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
    ['leading newline before header', '\nreplyLanguage: en\nHi', 'Hi'],
    ['leading 97 spaces before header', ' '.repeat(97) + 'replyLanguage: en\nHi', 'Hi'],
    ['leading 8193 spaces before header', ' '.repeat(8193) + 'replyLanguage: en\nHi', 'Hi'],
    ['97-char header line with 80 trailing spaces', 'replyLanguage: en' + ' '.repeat(80) + '\nHi', 'Hi'],
    ['header-only EOF with 80 trailing spaces', 'replyLanguage: en' + ' '.repeat(80), ''],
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
    ['leading newline before normal prose', '\nHello'],
    ['leading spaces before normal prose', '   Hello'],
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

describe('createReplyLanguageHeaderFilter', () => {
  const runChunks = (chunks: string[]): string => {
    const emitted: string[] = [];
    const filter = createReplyLanguageHeaderFilter(delta => emitted.push(delta));
    for (const chunk of chunks) filter.push(chunk);
    filter.flush();
    return emitted.join('');
  };

  it('passes normal opening chunks through immediately with zero buffering delay', () => {
    for (const firstChunk of ['T', 'Hi', '烟', 'Try dawn or sunset.', '你好，先听一段钢琴。', 'Rhythm feels tight.']) {
      const emitted: string[] = [];
      const filter = createReplyLanguageHeaderFilter(delta => emitted.push(delta));
      filter.push(firstChunk);
      expect(emitted).toEqual([firstChunk]);
      filter.push(' More text.');
      filter.flush();
      expect(emitted).toEqual([firstChunk, ' More text.']);
    }
  });

  it('suppresses split protocol header chunks across arbitrary boundaries without flashing', () => {
    const emitted: string[] = [];
    const filter = createReplyLanguageHeaderFilter(delta => emitted.push(delta));
    filter.push('reply');
    filter.push('Language:');
    filter.push(' en\n');
    expect(emitted).toEqual([]);
    filter.push('Try dawn or sunset.');
    expect(emitted).toEqual(['Try dawn or sunset.']);
    filter.flush();
    expect(emitted).toEqual(['Try dawn or sunset.']);
  });

  it('suppresses consecutive double lines, full-width colon, split CRLF and blank lines', () => {
    const emitted: string[] = [];
    const filter = createReplyLanguageHeaderFilter(delta => emitted.push(delta));
    for (const chunk of ['  replyLanguage: zh\r', '\n', 'replyLanguage', '：en-US\r\n\r\n', 'Hello!']) {
      filter.push(chunk);
    }
    filter.flush();
    expect(emitted.join('')).toBe('Hello!');
  });

  it('emits nothing for header-only EOF streams', () => {
    const emitted: string[] = [];
    const filter = createReplyLanguageHeaderFilter(delta => emitted.push(delta));
    filter.push('reply');
    filter.push('Language: en');
    filter.flush();
    expect(emitted).toEqual([]);
  });

  it('flushes non-protocol text starting with replyLanguage without losing characters and keeps mid-prose mentions intact', () => {
    const emittedNonProtocol: string[] = [];
    const filterA = createReplyLanguageHeaderFilter(delta => emittedNonProtocol.push(delta));
    filterA.push('reply');
    filterA.push('Language: en is a legacy header.\nNext line.');
    filterA.flush();
    expect(emittedNonProtocol.join('')).toBe('replyLanguage: en is a legacy header.\nNext line.');

    const emittedMidProse: string[] = [];
    const filterB = createReplyLanguageHeaderFilter(delta => emittedMidProse.push(delta));
    filterB.push('Hello\nreplyLanguage: en\nWorld');
    filterB.flush();
    expect(emittedMidProse.join('')).toBe('Hello\nreplyLanguage: en\nWorld');
  });

  it('handles leading newline and >96 spaces before protocol header identically to final stripping without losing normal leading whitespace', () => {
    for (const chunks of [
      ['\n', 'replyLanguage: en\n', 'Hi'],
      [' '.repeat(97), 'replyLanguage: en\n', 'Hi'],
      [' '.repeat(97), 'reply', 'Language:', ' en\n', 'Hi'],
      ['\r\n\n', 'replyLanguage: zh\r\n', 'replyLanguage：en-US\n', 'Hi'],
    ]) {
      const emitted: string[] = [];
      const filter = createReplyLanguageHeaderFilter(delta => emitted.push(delta));
      for (const chunk of chunks) filter.push(chunk);
      filter.flush();
      expect(emitted).toEqual(['Hi']);
      expect(stripLegacyReplyLanguageHeader(chunks.join(''))).toBe('Hi');
    }

    const normalLeading: string[] = [];
    const normalFilter = createReplyLanguageHeaderFilter(delta => normalLeading.push(delta));
    normalFilter.push('\n');
    normalFilter.push('Hi');
    normalFilter.flush();
    expect(normalLeading).toEqual(['\nHi']);

    const headerOnlyAfterWs: string[] = [];
    const eofFilter = createReplyLanguageHeaderFilter(delta => headerOnlyAfterWs.push(delta));
    eofFilter.push('\n');
    eofFilter.push('replyLanguage: en');
    eofFilter.flush();
    expect(headerOnlyAfterWs).toEqual([]);
  });

  it('handles 8193 leading spaces and 97-char trailing-space header lines identically across single, boundary, and 1-char splits', () => {
    const leading8193 = ' '.repeat(8193) + 'replyLanguage: en\nHi';
    expect(stripLegacyReplyLanguageHeader(leading8193)).toBe('Hi');
    expect(runChunks([leading8193])).toBe('Hi');
    expect(runChunks([' '.repeat(8193), 'replyLanguage: en\n', 'Hi'])).toBe('Hi');
    expect(runChunks([...leading8193])).toBe('Hi');

    const trailing80 = 'replyLanguage: en' + ' '.repeat(80) + '\nHi';
    expect(stripLegacyReplyLanguageHeader(trailing80)).toBe('Hi');
    expect(runChunks([trailing80])).toBe('Hi');
    expect(runChunks(['replyLanguage: en' + ' '.repeat(80), '\nHi'])).toBe('Hi');
    expect(runChunks([...trailing80])).toBe('Hi');

    // Alternating whitespace that exceeds the RLE run limit still matches single-chunk stripping identically.
    const alternatingOverflow = ' \t'.repeat(140) + 'replyLanguage: en\nHi';
    const expectedOverflow = stripLegacyReplyLanguageHeader(alternatingOverflow);
    expect(runChunks([' \t'.repeat(140), 'replyLanguage: en\n', 'Hi'])).toBe(expectedOverflow);
    expect(runChunks([...alternatingOverflow])).toBe(expectedOverflow);
  });

  it('is chunk-split invariant across all 1-cut, 2-cut, and 1-char splits for representative inputs', () => {
    const cases: Array<[string, string]> = [
      ['replyLanguage: en\nHi', 'Hi'],
      ['replyLanguage: zh\r\n\r\nreplyLanguage：en-US\n  Hi', '  Hi'],
      ['\n  replyLanguage  :  zh-Hant-TW   \nHi', 'Hi'],
      ['replyLanguage: en' + ' '.repeat(24) + '\r\nHi', 'Hi'],
      ['replyLanguage：ja\n烟雨江南', '烟雨江南'],
      ['replyLanguage: ', 'replyLanguage: '],
      ['replyLanguage: en-1\nHi', 'replyLanguage: en-1\nHi'],
      ['replyLanguage: en extra\nHi', 'replyLanguage: en extra\nHi'],
      ['replyLanguage: en\r', 'replyLanguage: en\r'],
      ['replyLanguage: en\rHi', 'replyLanguage: en\rHi'],
      ['\n  Hi there', '\n  Hi there'],
      ['Hello\nreplyLanguage: en\nWorld', 'Hello\nreplyLanguage: en\nWorld'],
      ['  replyLanguage: en   ', ''],
      ['replyLanguage: en\n\n', ''],
      ['replyLanguage: en\n   replyLanguage: ', '   replyLanguage: '],
    ];

    for (const [input, expected] of cases) {
      expect(stripLegacyReplyLanguageHeader(input)).toBe(expected);
      expect(runChunks([...input])).toBe(expected);

      // Every 1-cut split.
      for (let i = 1; i < input.length; i++) {
        expect(runChunks([input.slice(0, i), input.slice(i)])).toBe(expected);
      }

      // Every 2-cut split.
      for (let i = 1; i < input.length - 1; i++) {
        for (let j = i + 1; j < input.length; j++) {
          expect(runChunks([input.slice(0, i), input.slice(i, j), input.slice(j)])).toBe(expected);
        }
      }
    }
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

  it('sanitizes assistant messages and strips legacy replyLanguage keys in normalizeSession even on the no-inputMode branch without mutating stored records', () => {
    const dirtyAssistantWithLegacyKey = {
      ...dirtyAssistant,
      replyLanguage: 'en',
    };
    const stored = {
      id: 's-no-input-mode',
      title: 'Legacy Session',
      code: '',
      messages: [legacyUser, dirtyAssistantWithLegacyKey],
      createdAt: 1,
      updatedAt: 2,
    };
    const normalized = normalizeSession(stored as unknown as Session);
    expect(normalized.inputMode).toBeUndefined();
    expect(normalized.messages[0].content).toBe('replyLanguage: zh\n帮我看看');
    expect(normalized.messages[1].content).toBe('已为你编好主旋律。');
    expect('replyLanguage' in normalized.messages[0]).toBe(false);
    expect('replyLanguage' in normalized.messages[1]).toBe(false);
    // Original stored objects are untouched.
    expect(dirtyAssistantWithLegacyKey.content).toContain('replyLanguage: en');
    expect(dirtyAssistantWithLegacyKey.replyLanguage).toBe('en');
    expect(legacyUser.replyLanguage).toBe('zh-CN');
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

    const noticeAssistant: ChatMessage = {
      id: 'a-notice',
      role: 'assistant',
      content: 'Interrupted',
      systemNotice: 'interrupted',
      timestamp: 3,
    };
    expect(isSafeChatMessageTransfer(noticeAssistant)).toBe(true);
    expect(projectChatMessageForTransfer(noticeAssistant).systemNotice).toBe('interrupted');
    expect(isSafeChatMessageTransfer({ ...noticeAssistant, role: 'user' })).toBe(false);
    expect(isSafeChatMessageTransfer({ ...noticeAssistant, systemNotice: 'unknownKey' })).toBe(false);

    const playbackFailedAssistant: ChatMessage = {
      id: 'a-playback-failed',
      role: 'assistant',
      content: '已调低鼓声。\n\n修改已保存，播放失败。',
      playbackFailedNotice: true,
      timestamp: 4,
    };
    expect(isSafeChatMessageTransfer(playbackFailedAssistant)).toBe(true);
    expect(projectChatMessageForTransfer(playbackFailedAssistant).playbackFailedNotice).toBe(true);
    expect(isSafeChatMessageTransfer({ ...playbackFailedAssistant, role: 'user' })).toBe(false);
    expect(isSafeChatMessageTransfer({ ...playbackFailedAssistant, playbackFailedNotice: false })).toBe(false);
  });
});
