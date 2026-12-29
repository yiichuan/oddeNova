// Pure, idempotent projection and streaming filter for cleaning up legacy or
// abnormal assistant text that starts with standalone `replyLanguage: <tag>`
// protocol lines. Never mutates stored records and never touches normal prose.
const LEADING_REPLY_LANGUAGE_LINE =
  /^[ \t]*replyLanguage[ \t]*[:：][ \t]*[a-z]{2,3}(?:-[a-z0-9]{2,8})*[ \t]*(?:\r?\n|$)/i;

const LEADING_REPLY_LANGUAGE_LINE_WITH_NEWLINE =
  /^[ \t]*replyLanguage[ \t]*[:：][ \t]*[a-z]{2,3}(?:-[a-z0-9]{2,8})*[ \t]*\r?\n/i;

const LEADING_BLANK_LINE = /^[ \t]*\r?\n/;
const REPLY_LANGUAGE_KEY = 'replylanguage';
const STREAM_PREFIX_LIMIT = 96;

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

/**
 * Returns true only while `buffer` (containing no `\n` yet) can still grow into
 * a leading standalone `replyLanguage: <tag>\r?\n` line. Any normal non-empty
 * opening character (e.g. Chinese text or "Try...") returns false immediately
 * so callers pass it through with zero latency.
 */
function canBeLeadingHeaderPrefix(buffer: string, allowLeadingBlankLines: boolean): boolean {
  const rest = allowLeadingBlankLines
    ? buffer.replace(/^[ \t\r\n]+/, '')
    : buffer.replace(/^[ \t]+/, '');
  if (!rest) return true;
  if (rest.length <= REPLY_LANGUAGE_KEY.length) {
    return REPLY_LANGUAGE_KEY.startsWith(rest.toLowerCase());
  }
  if (rest.slice(0, REPLY_LANGUAGE_KEY.length).toLowerCase() !== REPLY_LANGUAGE_KEY) {
    return false;
  }
  let afterKey = rest.slice(REPLY_LANGUAGE_KEY.length).replace(/^[ \t]+/, '');
  if (!afterKey) return true;
  if (afterKey[0] !== ':' && afterKey[0] !== '：') return false;
  afterKey = afterKey.slice(1).replace(/^[ \t]+/, '');
  if (!afterKey) return true;
  // Partial or complete BCP 47-like tag (e.g. "e", "zh", "zh-", "zh-CN", "en-US  \r").
  return /^[a-z]{1,3}$/i.test(afterKey)
    || /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*-?$/i.test(afterKey)
    || /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*[ \t]*\r?$/i.test(afterKey);
}

/**
 * Streaming gate that suppresses leading standalone `replyLanguage: <tag>`
 * protocol lines across arbitrary chunk splits without delaying normal prose.
 */
export function createReplyLanguageHeaderFilter(onDelta: (delta: string) => void) {
  let mode: 'leading' | 'passthrough' = 'leading';
  let buffer = '';
  let strippedAny = false;

  return {
    push(delta: string) {
      if (!delta) return;
      if (mode === 'passthrough') {
        onDelta(delta);
        return;
      }
      buffer += delta;
      while (mode === 'leading') {
        if (strippedAny) {
          while (LEADING_BLANK_LINE.test(buffer)) {
            buffer = buffer.replace(LEADING_BLANK_LINE, '');
          }
        }
        if (!buffer) return;

        const completeLine = LEADING_REPLY_LANGUAGE_LINE_WITH_NEWLINE.exec(buffer);
        if (completeLine) {
          strippedAny = true;
          buffer = buffer.slice(completeLine[0].length);
          continue;
        }

        if (
          buffer.includes('\n')
          || buffer.length > STREAM_PREFIX_LIMIT
          || !canBeLeadingHeaderPrefix(buffer, strippedAny)
        ) {
          const toEmit = buffer;
          buffer = '';
          mode = 'passthrough';
          if (toEmit) onDelta(toEmit);
          return;
        }

        return;
      }
    },
    flush() {
      if (mode !== 'leading' || !buffer) return;
      const remaining = stripLegacyReplyLanguageHeader(buffer);
      buffer = '';
      mode = 'passthrough';
      if (remaining) onDelta(remaining);
    },
  };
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
