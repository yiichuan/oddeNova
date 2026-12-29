// Pure, idempotent projection helper for cleaning up legacy assistant text
// that started with one or more standalone `replyLanguage: <tag>` protocol lines.
// Never mutates stored records and never touches normal prose.
const LEADING_REPLY_LANGUAGE_LINE =
  /^[ \t]*replyLanguage[ \t]*[:：][ \t]*[a-z]{2,3}(?:-[a-z0-9]{2,8})*[ \t]*(?:\r?\n|$)/i;

const LEADING_BLANK_LINE = /^[ \t]*\r?\n/;

export function stripLegacyReplyLanguageHeader(text: string): string {
  let current = text;
  let matched = false;
  while (true) {
    const match = LEADING_REPLY_LANGUAGE_LINE.exec(current);
    if (!match) break;
    matched = true;
    current = current.slice(match[0].length);
    while (LEADING_BLANK_LINE.test(current)) {
      current = current.replace(LEADING_BLANK_LINE, '');
    }
  }
  return matched ? current : text;
}

export function sanitizeLegacyMessage<T extends { role: string; content: string }>(message: T): T {
  if (message.role !== 'assistant') return message;
  const cleaned = stripLegacyReplyLanguageHeader(message.content);
  return cleaned === message.content ? message : { ...message, content: cleaned };
}

export function sanitizeLegacyMessages<T extends { role: string; content: string }>(messages: T[]): T[] {
  let changed = false;
  const next = messages.map((message) => {
    const cleaned = sanitizeLegacyMessage(message);
    if (cleaned !== message) changed = true;
    return cleaned;
  });
  return changed ? next : messages;
}
