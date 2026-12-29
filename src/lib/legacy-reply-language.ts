// Pure, idempotent projection and streaming filter for cleaning up legacy or
// abnormal assistant text that starts with standalone `replyLanguage: <tag>`
// protocol lines. Never mutates stored records and never touches normal prose.
const LEADING_WHITESPACE = /^[ \t\r\n]+/;

const LEADING_REPLY_LANGUAGE_LINE =
  /^[ \t]*replyLanguage[ \t]*[:：][ \t]*[a-z]{2,3}(?:-[a-z0-9]{2,8})*[ \t]*(?:\r?\n|$)/i;

const LEADING_REPLY_LANGUAGE_LINE_WITH_NEWLINE =
  /^[ \t]*replyLanguage[ \t]*[:：][ \t]*[a-z]{2,3}(?:-[a-z0-9]{2,8})*[ \t]*\r?\n/i;

const LEADING_BLANK_LINE = /^[ \t]*\r?\n/;
const REPLY_LANGUAGE_KEY = 'replylanguage';
const STREAM_PREFIX_LIMIT = 96;
const MAX_LEADING_WHITESPACE = 8192;

function stripLeadingBlankLines(text: string): string {
  let current = text;
  while (LEADING_BLANK_LINE.test(current)) {
    current = current.replace(LEADING_BLANK_LINE, '');
  }
  return current;
}

export function stripLegacyReplyLanguageHeader(text: string): string {
  let current = text;
  let matched = false;
  while (true) {
    const candidate = current.replace(LEADING_WHITESPACE, '');
    const match = LEADING_REPLY_LANGUAGE_LINE.exec(candidate);
    if (!match) break;
    matched = true;
    current = stripLeadingBlankLines(candidate.slice(match[0].length));
  }
  return matched ? current : text;
}

/**
 * Returns true only while `buffer` (starting at a non-whitespace character and
 * containing no `\n` yet) can still grow into a standalone `replyLanguage: <tag>\r?\n`
 * line. Any normal opening character (e.g. Chinese text or "Try...") returns
 * false immediately so callers pass it through with zero latency.
 */
function canBeLeadingHeaderPrefix(buffer: string): boolean {
  if (!buffer) return true;
  if (buffer.length <= REPLY_LANGUAGE_KEY.length) {
    return REPLY_LANGUAGE_KEY.startsWith(buffer.toLowerCase());
  }
  if (buffer.slice(0, REPLY_LANGUAGE_KEY.length).toLowerCase() !== REPLY_LANGUAGE_KEY) {
    return false;
  }
  let afterKey = buffer.slice(REPLY_LANGUAGE_KEY.length).replace(/^[ \t]+/, '');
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
 * protocol lines (even after leading newlines or spaces) across arbitrary chunk
 * splits without delaying normal prose.
 */
export function createReplyLanguageHeaderFilter(onDelta: (delta: string) => void) {
  let mode: 'leading_whitespace' | 'header_candidate' | 'passthrough' = 'leading_whitespace';
  let leadingWhitespace = '';
  let buffer = '';
  let strippedAny = false;

  const emitPassthrough = (text: string) => {
    mode = 'passthrough';
    leadingWhitespace = '';
    buffer = '';
    if (text) onDelta(text);
  };

  const pendingPrefix = () => (strippedAny ? stripLeadingBlankLines(leadingWhitespace) : leadingWhitespace);

  const processCandidate = () => {
    while (mode === 'header_candidate') {
      if (!buffer) {
        mode = 'leading_whitespace';
        return;
      }

      const completeLine = LEADING_REPLY_LANGUAGE_LINE_WITH_NEWLINE.exec(buffer);
      if (completeLine) {
        strippedAny = true;
        leadingWhitespace = '';
        const rest = buffer.slice(completeLine[0].length);
        buffer = '';
        mode = 'leading_whitespace';
        if (rest) feedLeadingWhitespace(rest);
        return;
      }

      if (
        buffer.includes('\n')
        || buffer.length > STREAM_PREFIX_LIMIT
        || !canBeLeadingHeaderPrefix(buffer)
      ) {
        emitPassthrough(pendingPrefix() + buffer);
        return;
      }

      return;
    }
  };

  const feedLeadingWhitespace = (chunk: string) => {
    const firstNonWs = chunk.search(/\S/);
    if (firstNonWs === -1) {
      if (leadingWhitespace.length + chunk.length > MAX_LEADING_WHITESPACE) {
        emitPassthrough(pendingPrefix() + chunk);
        return;
      }
      leadingWhitespace += chunk;
      return;
    }
    if (firstNonWs > 0) {
      leadingWhitespace += chunk.slice(0, firstNonWs);
    }
    buffer = chunk.slice(firstNonWs);
    mode = 'header_candidate';
    processCandidate();
  };

  return {
    push(delta: string) {
      if (!delta) return;
      if (mode === 'passthrough') {
        onDelta(delta);
        return;
      }
      if (mode === 'leading_whitespace') {
        feedLeadingWhitespace(delta);
        return;
      }
      buffer += delta;
      processCandidate();
    },
    flush() {
      if (mode === 'passthrough') return;
      const combined = leadingWhitespace + buffer;
      leadingWhitespace = '';
      buffer = '';
      mode = 'passthrough';
      if (!combined) return;
      const cleaned = strippedAny
        ? stripLeadingBlankLines(stripLegacyReplyLanguageHeader(combined))
        : stripLegacyReplyLanguageHeader(combined);
      if (cleaned) onDelta(cleaned);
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
