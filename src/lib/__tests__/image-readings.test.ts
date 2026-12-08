import { describe, expect, it } from 'vitest';
import { earlierImageReadings, isImageReadingList } from '../image-readings';
import { isSafeChatMessageTransfer } from '../humming-transfer';

const reading = { focus: 'Transcribe the melody', images: ['img-1'], observation: 'Bar 1: G4 A4 B4.' };

describe('image readings', () => {
  it('accepts saved readings and rejects other shapes', () => {
    expect(isImageReadingList([reading])).toBe(true);
    expect(isImageReadingList([{ ...reading, extra: 1 }])).toBe(false);
    expect(isImageReadingList([{ ...reading, images: [3] }])).toBe(false);
    expect(isImageReadingList({})).toBe(false);
  });

  it('offers the latest readings of earlier turns', () => {
    const turns = Array.from({ length: 6 }, (_, i) => ({ imageReadings: [{ ...reading, focus: `f${i}` }] }));
    expect(earlierImageReadings(turns).map(item => item.focus)).toEqual(['f2', 'f3', 'f4', 'f5']);
    expect(earlierImageReadings(undefined)).toEqual([]);
  });

  it('syncs readings only on a user message', () => {
    const message = { id: 'm1', role: 'user', content: 'Play this', timestamp: 1, imageReadings: [reading] };
    expect(isSafeChatMessageTransfer(message)).toBe(true);
    expect(isSafeChatMessageTransfer({ ...message, role: 'assistant' })).toBe(false);
  });
});

describe('score images on a synced progress row', () => {
  const row = (images: unknown) => ({ id: 'p1', role: 'progress', content: '', timestamp: 1,
    routerProgress: { kind: 'tool', title: '打开曲谱页面', images } });
  it('syncs http(s) images with their titles and refuses anything else', () => {
    expect(isSafeChatMessageTransfer(row([{ url: 'https://a.example.com/1.png', title: '第 1 页' }]))).toBe(true);
    expect(isSafeChatMessageTransfer(row([{ url: 'data:image/png;base64,AAAA' }]))).toBe(false);
    expect(isSafeChatMessageTransfer(row([{ url: 'https://a.example.com/1.png', extra: 1 }]))).toBe(false);
  });
});
