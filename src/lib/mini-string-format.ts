// Lays out long mini-notation strings so a committed score stays readable in
// the code panel. Strudel reads double-quoted strings and plain backtick
// strings alike as mini-notation, and only backticks may span lines, so a
// string that needs several lines becomes a backtick string.

/**
 * Columns a code line may use before its mini-notation is wrapped. The code
 * panel's width follows the window (the conversation column takes a quarter of
 * it by default); in its 13px ABeeZee a score averages about 8.5px a column, so
 * 90 columns fill the default panel from a 1280px window up. A panel dragged
 * narrower scrolls sideways.
 */
export const MINI_LINE_WIDTH = 90;

const OPEN = '[<{(';
const CLOSE = ']>})';

/** Splits mini-notation on spaces outside brackets. */
function topLevelTokens(text: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch)) depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) tokens.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

/** The index of the bracket closing the one at `start`, or -1. */
function matchingClose(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (OPEN.includes(text[i])) depth++;
    else if (CLOSE.includes(text[i]) && --depth === 0) return i;
  }
  return -1;
}

/** Fills lines up to `limit` columns; a token wider than that gets a line of its own. */
function fill(tokens: string[], limit: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const token of tokens) {
    if (line && line.length + 1 + token.length > limit) {
      lines.push(line);
      line = token;
    } else {
      line = line ? `${line} ${token}` : token;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Packs tokens into as few lines as fit in `width`, with the lines as even in
 * length as possible, so a wrapped group does not end on a short stub.
 */
export function pack(tokens: string[], width: number): string[] {
  const fewest = fill(tokens, width);
  const total = tokens.join(' ').length;
  for (let limit = Math.ceil(total / fewest.length); limit < width; limit++) {
    const lines = fill(tokens, limit);
    if (lines.length <= fewest.length) return lines;
  }
  return fewest;
}

/**
 * Splits off an enclosing `<…>` or `[…]`, which may carry a short modifier
 * such as `/4` or `*2`, so its elements can be laid out inside it.
 */
function unwrap(text: string): { prefix: string; inner: string; suffix: string } {
  const close = text[0] === '<' || text[0] === '[' ? matchingClose(text, 0) : -1;
  if (close > 0 && /^\S*$/.test(text.slice(close + 1))) {
    return { prefix: text[0], inner: text.slice(1, close), suffix: text.slice(close) };
  }
  return { prefix: '', inner: text, suffix: '' };
}

/** Whether the content has more than one element to put on separate lines. */
function splittable(content: string): boolean {
  return topLevelTokens(unwrap(content.trim()).inner).length > 1;
}

/**
 * Lays out one string's mini-notation as a backtick string opening at `column`.
 * Line groups the author wrote stay together; a group too wide is packed again.
 * Continuation lines align with the first element inside the enclosing bracket.
 */
function layout(content: string, column: number, width: number, after = 0): string {
  const trimmed = content.trim();
  const { prefix, inner, suffix } = unwrap(trimmed);
  const align = column + 1 + prefix.length;
  const room = Math.max(16, width - align - 1);
  const groups = inner.split('\n').map(group => topLevelTokens(group)).filter(tokens => tokens.length > 0);
  let lines = groups.flatMap(tokens => pack(tokens, room));
  // The last line also carries the closing bracket and the code after the string.
  if (lines.length && lines.at(-1)!.length + suffix.length + after > room) {
    const last = topLevelTokens(lines.at(-1)!);
    lines = [...lines.slice(0, -1), ...pack(last, Math.max(16, room - suffix.length - after))];
  }
  if (lines.length === 0) return `\`${trimmed}\``;
  const indent = ' '.repeat(align);
  return '`' + prefix + lines.map((line, i) => (i === 0 ? line : indent + line)).join('\n') + suffix + '`';
}

/**
 * Wraps mini-notation strings that run past `width` columns, and turns
 * double-quoted strings written across lines into aligned backtick strings.
 * Strings with escapes, backticks or `${` are left as they are, as are
 * comments, single-quoted strings and strings that already fit.
 */
export function wrapMiniStrings(code: string, width = MINI_LINE_WIDTH): string {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '/' && (code[i + 1] === '/' || code[i + 1] === '*')) {
      const end = code[i + 1] === '/' ? code.indexOf('\n', i) : code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : code[i + 1] === '/' ? end : end + 2;
      out += code.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === '`' || ch === "'") {
      let j = i + 1;
      while (j < code.length && code[j] !== ch) j += code[j] === '\\' ? 2 : 1;
      const literal = code.slice(i, j + 1);
      const content = code.slice(i + 1, j);
      i = j + 1;
      const lineStart = out.lastIndexOf('\n') + 1;
      const column = out.length - lineStart;
      const lineEnd = code.indexOf('\n', i);
      const rest = code.slice(i, lineEnd === -1 ? code.length : lineEnd);
      const multiline = content.includes('\n');
      const tooWide = !multiline && column + literal.length + rest.trimEnd().length > width;
      const eligible = ch !== "'" && j < code.length && !/[\\`]|\$\{/.test(content)
        && (ch === '"' ? multiline || tooWide : tooWide);
      if (eligible && splittable(content)) {
        out += layout(content, column, width, rest.trimEnd().length);
      } else {
        out += literal;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
