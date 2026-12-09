/**
 * Finds the places in a reply that name a *position* in the piece — "第五小节",
 * "九到十二小节", "前四小节", "bars 9–12" — so each can carry a key that jumps
 * the playhead there.
 *
 * Only positional wording counts. A bare count ("16 小节，98 BPM", "每 4 小节一
 *循环", "a four-bar motif") describes a length, not a place, and gets no key.
 * A position past the end of the piece is dropped too: the text is talking
 * about something other than the version it is timed against.
 */

export interface BarReference {
  /** Where the positional expression ends in the text; the key goes here. */
  index: number;
  /** The 1-based bar the expression starts at. */
  bar: number;
}

const DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

const ENGLISH: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, sixteen: 16, twenty: 20,
};

/** Arabic, Chinese (up to 999) or a small English number word; NaN otherwise. */
export function parseCount(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const word = ENGLISH[text.toLowerCase()];
  if (word !== undefined) return word;
  let total = 0;
  let digit: number | null = null;
  for (const char of text) {
    if (char in DIGITS) {
      digit = DIGITS[char];
    } else if (char === '十' || char === '百') {
      total += (digit ?? 1) * (char === '十' ? 10 : 100);
      digit = null;
    } else {
      return NaN;
    }
  }
  return text ? total + (digit ?? 0) : NaN;
}

const zhNumber = '(\\d{1,3}|[零〇一二两三四五六七八九十百]{1,5})';
const enNumber = '(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|sixteen|twenty)';
const dash = '\\s*(?:[-–—~～至到]|to|through|thru)\\s*';
const bars = '(?:bars?|measures?)';

type Rule = { pattern: RegExp; bar: (groups: string[], totalBars: number) => number; last?: (groups: string[]) => number };

const rules: Rule[] = [
  // 第五小节 · 第 9–12 小节 · 第九到第十二小节
  {
    pattern: new RegExp(`第\\s*${zhNumber}\\s*(?:个\\s*)?(?:${dash}(?:第\\s*)?${zhNumber}\\s*(?:个\\s*)?)?小节`, 'g'),
    bar: ([start]) => parseCount(start),
    last: ([start, end]) => parseCount(end ?? start),
  },
  // 九到十二小节 · 9–12 小节
  {
    pattern: new RegExp(`(?<![第\\d零〇一二两三四五六七八九十百])${zhNumber}${dash}${zhNumber}\\s*(?:个\\s*)?小节`, 'g'),
    bar: ([start]) => parseCount(start),
    last: ([, end]) => parseCount(end),
  },
  // 前四小节 · 开头两小节
  {
    pattern: new RegExp(`(?:前|开头的?|起首的?)\\s*${zhNumber}\\s*(?:个\\s*)?小节`, 'g'),
    bar: () => 1,
    last: ([count]) => parseCount(count),
  },
  // 最后两小节 · 后四小节 (not 之后 / 然后 / 以后, which say "after", not "the last")
  {
    pattern: new RegExp(`(?:最后|末尾的?|结尾的?|(?<![之以然随往向而])后)\\s*${zhNumber}\\s*(?:个\\s*)?小节`, 'g'),
    bar: ([count], totalBars) => totalBars - parseCount(count) + 1,
    last: () => Number.POSITIVE_INFINITY,
  },
  // bar 5 · bars 9–12 · measures 3 to 4
  {
    pattern: new RegExp(`\\b${bars}\\s+(\\d{1,3})(?:${dash}(\\d{1,3}))?\\b`, 'gi'),
    bar: ([start]) => parseCount(start),
    last: ([start, end]) => parseCount(end ?? start),
  },
  // the first four bars · the opening bar
  {
    pattern: new RegExp(`\\bthe\\s+(?:first|opening)\\s+(?:${enNumber}\\s+)?${bars}\\b`, 'gi'),
    bar: () => 1,
    last: ([count]) => (count ? parseCount(count) : 1),
  },
  // the last two bars · the final bar
  {
    pattern: new RegExp(`\\bthe\\s+(?:last|final|closing)\\s+(?:${enNumber}\\s+)?${bars}\\b`, 'gi'),
    bar: ([count], totalBars) => totalBars - (count ? parseCount(count) : 1) + 1,
    last: () => Number.POSITIVE_INFINITY,
  },
];

export function findBarReferences(text: string, totalBars: number): BarReference[] {
  if (!(totalBars >= 1)) return [];
  const found: Array<BarReference & { start: number }> = [];
  for (const { pattern, bar, last } of rules) {
    for (const match of text.matchAll(pattern)) {
      const groups = match.slice(1);
      const startBar = bar(groups, totalBars);
      const lastBar = last?.(groups) ?? startBar;
      if (!Number.isInteger(startBar) || startBar < 1 || startBar > totalBars) continue;
      if (Number.isFinite(lastBar) && (Number.isNaN(lastBar) || lastBar < startBar || lastBar > totalBars)) continue;
      found.push({ start: match.index, index: match.index + match[0].length, bar: startBar });
    }
  }
  // Rules can overlap ("第九到十二小节" also contains "九到十二小节"): keep the
  // earliest, longest expression and anything that starts after it ends.
  found.sort((a, b) => a.start - b.start || b.index - a.index);
  const kept: BarReference[] = [];
  let cursor = 0;
  for (const { start, index, bar } of found) {
    if (start < cursor) continue;
    kept.push({ index, bar });
    cursor = index;
  }
  return kept;
}
