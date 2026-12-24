import { expect, it } from 'vitest';
import { replyLanguage } from '../reply-language';

it.each([
  ['Make a song inspired by 江南', 'en'],
  ['中国风, please make it a bit softer', 'en'],
  ['Can you arrange “我想要你给我写一首歌” for piano?', 'en'],
  ['加点 lo-fi hip hop drums', 'zh'],
  ['Lo-fi hip hop，帮我把速度调慢', 'zh'],
  ['请参考 https://example.org/music/add/more/bass', 'zh'],
  ['用 "Can you feel the love tonight" 的风格', 'zh'],
  ['《江南》', 'zh'],
  ['Please 帮我写一首轻快的歌', 'zh'],
  ['请 make a song inspired by 江南', 'en'],
  ['120 BPM', 'en'],
])('uses the request language for %s regardless of browser locale', (text, expected) => {
  expect(replyLanguage(text, 'zh')).toBe(expected);
  expect(replyLanguage(text, 'en')).toBe(expected);
});

it.each(['', '123 🎧', 'https://example.org/music', '音乐 music'])('falls back to the UI language for %s', text => {
  expect(replyLanguage(text, 'zh')).toBe('zh');
  expect(replyLanguage(text, 'en')).toBe('en');
});
