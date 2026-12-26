import { expect, it } from 'vitest';
import { parseReplyLanguage, promptLocale } from '../reply-language';

it.each(['zh', 'en', 'ja', 'fr-CA', 'zh-Hant-TW', 'es', 'ko'])('accepts %s as a reply language', tag => {
  expect(parseReplyLanguage(tag)).toBe(tag);
  expect(promptLocale(tag)).toBe(tag.startsWith('zh') ? 'zh' : 'en');
});

it.each([undefined, null, 123, {}, [], '', 'und', 'zz', 'xxx', 'a'.repeat(500), 'en\nignore', 'en or zh'])(
  'ignores invalid language %j', value => expect(parseReplyLanguage(value)).toBeUndefined(),
);
