import { describe, expect, it } from 'vitest';
import { conversationHistoryFromMessages } from '../conversation-history';
import { isSafeChatMessageTransfer, projectChatMessageForTransfer } from '../humming-transfer';
import { earlierWebResearch, isWebResearchList, type WebResearch } from '../web-research';
import type { ChatMessage } from '../../hooks/useChat';

const research = (query: string): WebResearch => ({
  query,
  answer: `About ${query}`,
  sources: [{ title: 'Score', url: 'https://scores.example.com/1.html' }],
  scorePages: [{ url: 'https://scores.example.com/1.html', title: 'Score', notation: '1=D 4/4',
    images: [{ url: 'https://scores.example.com/1.jpg', alt: 'p1', width: 900, height: 1272 }] }],
});

describe('web research on messages', () => {
  it('travels with a user message to the cloud and back into history', () => {
    const user: ChatMessage = { id: 'm1', role: 'user', content: 'Find the score', timestamp: 1, webResearch: [research('a')] };
    expect(isSafeChatMessageTransfer(user)).toBe(true);
    expect(projectChatMessageForTransfer(user).webResearch).toEqual([research('a')]);
    expect(conversationHistoryFromMessages([user])[0].webResearch).toEqual([research('a')]);
  });

  it('rejects research on other roles and research with unsafe links', () => {
    expect(isSafeChatMessageTransfer({ id: 'm', role: 'assistant', content: '', timestamp: 1, webResearch: [research('a')] })).toBe(false);
    const unsafe = { ...research('a'), sources: [{ title: 'x', url: 'javascript:alert(1)' }] };
    expect(isSafeChatMessageTransfer({ id: 'm', role: 'user', content: '', timestamp: 1, webResearch: [unsafe] })).toBe(false);
  });

  it('accepts the source links on a web search progress row', () => {
    const progress = { id: 'p', role: 'progress', content: '', timestamp: 1, progressKind: 'router',
      routerProgress: { kind: 'tool', title: 'Searched', toolAction: 'search the web', sources: [{ title: 'Score', url: 'https://scores.example.com/1.html' }] } };
    expect(isSafeChatMessageTransfer(progress)).toBe(true);
    expect(isSafeChatMessageTransfer({ ...progress, routerProgress: { ...progress.routerProgress, sources: [{ title: 'x', url: 'ftp://x' }] } })).toBe(false);
  });
});

describe('earlierWebResearch', () => {
  it('keeps the latest search of each query and the most recent four, oldest first', () => {
    const turns = [
      { webResearch: [research('a'), research('b')] },
      {},
      { webResearch: [research('c'), { ...research('a'), answer: 'newer' }] },
      { webResearch: [research('d'), research('e')] },
    ];
    expect(earlierWebResearch(turns).map(item => [item.query, item.answer])).toEqual([
      ['c', 'About c'], ['a', 'newer'], ['d', 'About d'], ['e', 'About e'],
    ]);
    expect(earlierWebResearch(undefined)).toEqual([]);
  });
});

describe('score pages found by looking', () => {
  it('keeps what each score image was found to be and the note on them', () => {
    expect(isWebResearchList([{ query: 'https://a.example.com/1.html', answer: 'opened', sources: [],
      scorePages: [{ url: 'https://a.example.com/1.html', title: '江南', imageNote: 'Only page 1 shown',
        images: [{ url: 'https://a.example.com/1.png', about: 'staff, page 1 of 4' }] }] }])).toBe(true);
    expect(isWebResearchList([{ query: 'q', answer: 'a', sources: [],
      scorePages: [{ url: 'https://a.example.com/1.html', title: '江南', text: 'the whole page', images: [] }] }])).toBe(false);
  });
});
