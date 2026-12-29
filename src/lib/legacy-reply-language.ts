// Pure, idempotent projection and char-by-char DFA streaming filter for
// cleaning up legacy or abnormal assistant text that starts with standalone
// `replyLanguage: <tag>` protocol lines. Never mutates stored records and never
// touches normal prose.
const REPLY_LANGUAGE_KEY = 'replylanguage';
const MAX_WS_RUNS = 128;
const MAX_TAG_LENGTH = 32;

interface WhitespaceRun {
  ch: string;
  count: number;
}

type FilterState =
  | 'leading_ws'
  | 'key'
  | 'before_colon'
  | 'after_colon'
  | 'tag'
  | 'after_tag_ws'
  | 'after_cr'
  | 'passthrough';

function isLeadingWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isHorizontalWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t';
}

function isAsciiLetter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlphaNum(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function matchesAsciiLower(ch: string, expectedLower: string): boolean {
  const code = ch.charCodeAt(0);
  const lower = code >= 65 && code <= 90 ? code + 32 : code;
  return lower === expectedLower.charCodeAt(0);
}

function wouldOverflowRuns(runs: WhitespaceRun[], ch: string): boolean {
  if (runs.length < MAX_WS_RUNS) return false;
  return runs[runs.length - 1].ch !== ch;
}

function appendRun(runs: WhitespaceRun[], ch: string): void {
  const last = runs[runs.length - 1];
  if (last && last.ch === ch) {
    last.count += 1;
  } else {
    runs.push({ ch, count: 1 });
  }
}

function materializeRuns(runs: WhitespaceRun[]): string {
  let out = '';
  for (let i = 0; i < runs.length; i++) {
    out += runs[i].ch.repeat(runs[i].count);
  }
  return out;
}

function isBlankLinePrefix(runs: WhitespaceRun[]): boolean {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (run.ch === ' ' || run.ch === '\t') continue;
    if (run.ch === '\r' && run.count === 1 && i === runs.length - 1) return true;
    return false;
  }
  return true;
}

/**
 * Chunk-split-invariant, char-by-char DFA streaming gate with bounded RLE
 * whitespace buffering. Suppresses leading standalone `replyLanguage: <tag>`
 * protocol lines across arbitrary chunk splits without delaying normal prose.
 */
export function createReplyLanguageHeaderFilter(onDelta: (delta: string) => void) {
  let state: FilterState = 'leading_ws';
  let strippedAny = false;
  let leadingWs: WhitespaceRun[] = [];
  let keyText = '';
  let beforeColonWs: WhitespaceRun[] = [];
  let colonChar = '';
  let afterColonWs: WhitespaceRun[] = [];
  let tagText = '';
  let inSubtag = false;
  let segmentLen = 0;
  let afterTagWs: WhitespaceRun[] = [];
  let sawCr = false;

  const resetHeaderBuffers = () => {
    leadingWs = [];
    keyText = '';
    beforeColonWs = [];
    colonChar = '';
    afterColonWs = [];
    tagText = '';
    inSubtag = false;
    segmentLen = 0;
    afterTagWs = [];
    sawCr = false;
  };

  const isTagComplete = (): boolean => (
    inSubtag
      ? segmentLen >= 2 && segmentLen <= 8
      : segmentLen >= 2 && segmentLen <= 3
  );

  const materializePending = (): string => (
    materializeRuns(leadingWs)
    + keyText
    + materializeRuns(beforeColonWs)
    + colonChar
    + materializeRuns(afterColonWs)
    + tagText
    + materializeRuns(afterTagWs)
    + (sawCr ? '\r' : '')
  );

  const failToPassthrough = (): string => {
    const pending = materializePending();
    resetHeaderBuffers();
    state = 'passthrough';
    return pending;
  };

  const acceptHeaderLine = (): null => {
    strippedAny = true;
    resetHeaderBuffers();
    state = 'leading_ws';
    return null;
  };

  // Advances by one character. Returns `null` while still inside the header
  // gate, or the buffered prefix preceding `ch` when switching to passthrough.
  const step = (ch: string): string | null => {
    switch (state) {
      case 'leading_ws': {
        if (isLeadingWhitespace(ch)) {
          if (strippedAny && ch === '\n' && isBlankLinePrefix(leadingWs)) {
            leadingWs = [];
            return null;
          }
          if (wouldOverflowRuns(leadingWs, ch)) {
            return failToPassthrough();
          }
          appendRun(leadingWs, ch);
          return null;
        }
        if (ch === 'r' || ch === 'R') {
          keyText = ch;
          state = 'key';
          return null;
        }
        return failToPassthrough();
      }

      case 'key': {
        if (matchesAsciiLower(ch, REPLY_LANGUAGE_KEY[keyText.length])) {
          keyText += ch;
          if (keyText.length === REPLY_LANGUAGE_KEY.length) {
            state = 'before_colon';
          }
          return null;
        }
        return failToPassthrough();
      }

      case 'before_colon': {
        if (isHorizontalWhitespace(ch)) {
          if (wouldOverflowRuns(beforeColonWs, ch)) {
            return failToPassthrough();
          }
          appendRun(beforeColonWs, ch);
          return null;
        }
        if (ch === ':' || ch === '：') {
          colonChar = ch;
          state = 'after_colon';
          return null;
        }
        return failToPassthrough();
      }

      case 'after_colon': {
        if (isHorizontalWhitespace(ch)) {
          if (wouldOverflowRuns(afterColonWs, ch)) {
            return failToPassthrough();
          }
          appendRun(afterColonWs, ch);
          return null;
        }
        if (isAsciiLetter(ch)) {
          tagText = ch;
          inSubtag = false;
          segmentLen = 1;
          state = 'tag';
          return null;
        }
        return failToPassthrough();
      }

      case 'tag': {
        if (!inSubtag) {
          if (isAsciiLetter(ch) && segmentLen < 3 && tagText.length < MAX_TAG_LENGTH) {
            tagText += ch;
            segmentLen += 1;
            return null;
          }
        } else if (isAsciiAlphaNum(ch) && segmentLen < 8 && tagText.length < MAX_TAG_LENGTH) {
          tagText += ch;
          segmentLen += 1;
          return null;
        }

        if (ch === '-' && isTagComplete() && tagText.length < MAX_TAG_LENGTH) {
          tagText += '-';
          inSubtag = true;
          segmentLen = 0;
          return null;
        }
        if (isTagComplete()) {
          if (isHorizontalWhitespace(ch)) {
            appendRun(afterTagWs, ch);
            state = 'after_tag_ws';
            return null;
          }
          if (ch === '\r') {
            sawCr = true;
            state = 'after_cr';
            return null;
          }
          if (ch === '\n') {
            return acceptHeaderLine();
          }
        }
        return failToPassthrough();
      }

      case 'after_tag_ws': {
        if (isHorizontalWhitespace(ch)) {
          if (wouldOverflowRuns(afterTagWs, ch)) {
            return failToPassthrough();
          }
          appendRun(afterTagWs, ch);
          return null;
        }
        if (ch === '\r') {
          sawCr = true;
          state = 'after_cr';
          return null;
        }
        if (ch === '\n') {
          return acceptHeaderLine();
        }
        return failToPassthrough();
      }

      case 'after_cr': {
        if (ch === '\n') {
          return acceptHeaderLine();
        }
        return failToPassthrough();
      }

      case 'passthrough':
        return '';
    }
  };

  return {
    push(delta: string) {
      if (!delta) return;
      if (state === 'passthrough') {
        onDelta(delta);
        return;
      }
      for (let i = 0; i < delta.length; i++) {
        const flushedBefore = step(delta[i]);
        if (flushedBefore !== null) {
          const tail = i === 0 ? delta : delta.slice(i);
          const output = flushedBefore ? flushedBefore + tail : tail;
          if (output) onDelta(output);
          return;
        }
      }
    },
    flush() {
      if (state === 'passthrough') return;
      if ((state === 'tag' && isTagComplete()) || state === 'after_tag_ws') {
        resetHeaderBuffers();
        state = 'passthrough';
        return;
      }
      const pending = failToPassthrough();
      if (pending) onDelta(pending);
    },
  };
}

export function stripLegacyReplyLanguageHeader(text: string): string {
  if (!text) return text;
  let result = '';
  const filter = createReplyLanguageHeaderFilter((delta) => {
    result = result ? result + delta : delta;
  });
  filter.push(text);
  filter.flush();
  return result;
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
