// Cutting a mini-notation string into the part one section plays, as text.
//
// The string is read as cycles: a top-level `<a b@2 c!3 …>` gives one child per
// cycle (`@w` holds it for w cycles as one event, `!n` repeats it); any other
// string is one child played every cycle. An alternation inside a child
// (`[0 <2 3> 4]`) advances once each time the child plays, so the cut writes
// the value it has at that cycle. Randomness (`?`, `|`), polymeter (`{…}`) and
// alternations that advance faster or slower than their child (`*`, `/`, or a
// held child) are not cut, except a whole string such as `<a b c d>*2`, read
// as the `<[a b] [c d]>` it plays.

export type MiniCycles =
  | { kind: 'constant' }
  /** One entry per cycle of the alternation's period. */
  | { kind: 'cycles'; slots: Slot[]; nested: boolean };

interface Slot {
  text: string;
  /** Which written child (after `!` expansion) the cycle belongs to. */
  instance: number;
  /** Cycles the child holds (`@w`) and which of them this is. */
  weight: number;
  offset: number;
  atom: boolean;
  /** The child holds alternations of its own, resolved per cycle. */
  nested: boolean;
}

const RANDOM = /[?|{}]/;
const ATOM = /^[^\s[\](),<>]+$/;

/** Whether `child` has any of `chars` outside brackets. */
function atDepthZero(child: string, chars: string): boolean {
  let depth = 0;
  for (const char of child) {
    if (char === '[' || char === '(' || char === '<') depth++;
    else if (char === ']' || char === ')' || char === '>') depth--;
    else if (depth === 0 && chars.includes(char)) return true;
  }
  return false;
}

/** Tokens at depth 0, split on whitespace; null when brackets do not balance. */
function topLevelTokens(body: string): string[] | null {
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of body) {
    if (char === '[' || char === '(' || char === '<') depth++;
    if (char === ']' || char === ')' || char === '>') depth--;
    if (depth < 0) return null;
    if (depth === 0 && /\s/.test(char)) {
      if (current) tokens.push(current);
      current = '';
    } else current += char;
  }
  if (depth !== 0) return null;
  if (current) tokens.push(current);
  return tokens;
}

/**
 * The child with each inner `<a b c>` replaced by its value on the child's
 * `occurrence`-th play; null when an inner alternation cannot be resolved.
 */
function resolveNested(text: string, occurrence: number): string | null {
  let result = text;
  for (let guard = 0; result.includes('<'); guard++) {
    if (guard > 64) return null;
    // Innermost first: an alternation with no `<` inside.
    const match = result.match(/<([^<>]*)>/);
    if (!match) return null;
    const options = topLevelTokens(match[1]);
    if (!options?.length || options.some(option => /[@!]\d*$/.test(option) || option === '_')) return null;
    const picked = options[occurrence % options.length];
    result = result.slice(0, match.index!) + picked + result.slice(match.index! + match[0].length);
  }
  return result;
}

/**
 * A child that holds alternations of its own: each must advance once per play
 * of the child. An alternation sped up or slowed down (`<a b>*2`, `<a b>@2`),
 * or inside a group that is (`[0 <1 2>]*2`), would not; a modifier on one of
 * its options (`<[hh*8] [hh*16]>`) does not matter.
 */
function nestedOk(child: string): boolean {
  const open: { char: string; index: number }[] = [];
  const groups: { char: string; start: number; end: number; modifier: string }[] = [];
  for (let index = 0; index < child.length; index++) {
    const char = child[index];
    if (char === '[' || char === '<' || char === '(') open.push({ char, index });
    else if (char === ']' || char === '>' || char === ')') {
      const group = open.pop();
      if (!group) return false;
      groups.push({ char: group.char, start: group.index, end: index, modifier: child.slice(index + 1).match(/^\s*([*/@!]?)/)![1] });
    }
  }
  if (open.length) return false;
  const changesSpeed = (modifier: string) => modifier === '*' || modifier === '/';
  for (const alternation of groups.filter(group => group.char === '<')) {
    if (alternation.modifier) return false;
    if (groups.some(group => group.start < alternation.start && group.end > alternation.end && changesSpeed(group.modifier))) return false;
  }
  return resolveNested(child, 0) !== null;
}

/**
 * `<a b c d>*2` as the alternation it plays: two values a cycle, so
 * `<[a b] [c d]>`. Only for a whole-string alternation of plain children sped
 * up by a whole number; anything else comes back unchanged.
 */
function expandFastAlternation(text: string): string {
  const match = text.match(/^<(.*)>\s*\*\s*(\d+)$/s);
  if (!match) return text;
  const children = topLevelTokens(match[1]);
  const speed = Number(match[2]);
  if (!children?.length || !(speed >= 2) || children.some(child => /[@!<]/.test(child) || child === '_' || child === '.')) return text;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const cycles = children.length / gcd(children.length, speed);
  if (cycles * speed > 256) return text;
  const steps = Array.from({ length: cycles }, (_, cycle) =>
    `[${Array.from({ length: speed }, (_, step) => children[(cycle * speed + step) % children.length]).join(' ')}]`);
  return `<${steps.join(' ')}>`;
}

/** The cycles a mini-notation string plays, or null when it cannot be cut. */
export function miniCycles(mini: string): MiniCycles | null {
  const text = expandFastAlternation(mini.trim());
  if (RANDOM.test(text)) return null;
  if (!text.includes('<')) return { kind: 'constant' };
  const whole = topLevelTokens(text);
  const tokens = whole?.length === 1 && text.startsWith('<') && text.endsWith('>') ? topLevelTokens(text.slice(1, -1)) : null;
  if (!tokens) {
    // A sequence with alternations inside it: one child, every cycle.
    if (!whole || !nestedOk(text)) return null;
    return { kind: 'cycles', nested: true, slots: [{ text: `[${text}]`, instance: 0, weight: 1, offset: 0, atom: false, nested: true }] };
  }
  if (!tokens.length) return null;
  const slots: Slot[] = [];
  let instance = 0;
  let previous: { text: string; weight: number } | undefined;
  for (const token of tokens) {
    if (token === '.' || token === '_') return null;
    let child = token;
    let weight = 1;
    let repeat = 1;
    if (child === '!') {
      if (!previous) return null;
      child = previous.text;
      weight = previous.weight;
    } else {
      for (let match = child.match(/([@!])(\d+)$/); match; match = child.match(/([@!])(\d+)$/)) {
        const value = Number(match[2]);
        if (!(value >= 1)) return null;
        if (match[1] === '@') weight = value;
        else repeat = value;
        child = child.slice(0, -match[0].length);
      }
      // A top-level `,` stacks voices and `/` slows the child past one cycle.
      if (!child || atDepthZero(child, '@!,/')) return null;
    }
    const nested = child.includes('<');
    // A held child plays a fraction of itself per cycle: its alternations cannot be resolved.
    if (nested && (weight > 1 || !nestedOk(child))) return null;
    const atom = ATOM.test(child);
    for (let copy = 0; copy < repeat; copy++) {
      for (let offset = 0; offset < weight; offset++) slots.push({ text: child, instance, weight, offset, atom, nested });
      instance++;
    }
    previous = { text: child, weight };
  }
  return { kind: 'cycles', slots, nested: slots.some(slot => slot.nested) };
}

export interface SliceOptions {
  /**
   * The string sets a control (gain, lpf, …): its value is read at each note's
   * onset, so a held value and a repeated one are the same and a held value
   * may be cut anywhere.
   */
  control?: boolean;
}

interface Picked { text: string; instance: number; weight: number; offset: number; atom: boolean }

/**
 * The shortest prefix whose repetition starts the whole list (held children
 * kept whole). The section plays from its own first cycle each time, so a
 * period need not divide its length: `<a b c>` over 4 cycles is `a b c a`.
 */
function shortestPeriod(picked: Picked[]): Picked[] {
  const same = (a: Picked, b: Picked) => a.text === b.text && a.weight === b.weight && a.offset === b.offset;
  for (let period = 1; period < picked.length; period++) {
    if (picked[0].offset !== 0 || picked[period].offset !== 0) continue;
    // A held child the section cuts off at its end must be cut there in the period too.
    const tail = picked.at(-1)!;
    if (tail.offset + 1 !== tail.weight && picked[(picked.length - 1) % period].offset + 1 === picked[(picked.length - 1) % period].weight) continue;
    if (picked.every((item, index) => same(item, picked[index % period]))) return picked.slice(0, period);
  }
  return picked;
}

/**
 * The mini-notation playing the absolute cycles [from, to) of `cycles`, as
 * one string that repeats with the section; null when a held child that is not
 * a single value would be cut. A single unchanging child comes back without
 * `<…>`.
 */
export function sliceMini(cycles: MiniCycles, [from, to]: [number, number], options: SliceOptions = {}): string | null {
  if (cycles.kind === 'constant') return null;
  const { slots } = cycles;
  const period = slots.length;
  let picked: Picked[] = [];
  for (let cycle = from; cycle < to; cycle++) {
    const slot = slots[((cycle % period) + period) % period];
    const pass = Math.floor(cycle / period);
    // The child's own alternations advance once per pass of the outer one.
    const text = slot.nested ? resolveNested(slot.text, pass) : slot.text;
    if (text === null) return null;
    picked.push({ text, instance: pass * period + slot.instance, weight: slot.weight, offset: slot.offset, atom: ATOM.test(text) });
  }
  if (!picked.length) return null;
  picked = shortestPeriod(picked);
  // Runs of one held child, then tokens.
  const tokens: { text: string; length: number }[] = [];
  for (let index = 0; index < picked.length;) {
    const slot = picked[index];
    let length = 1;
    while (index + length < picked.length
      && picked[index + length].instance === slot.instance
      && picked[index + length].offset === slot.offset + length) length++;
    const whole = slot.offset === 0 && length === slot.weight;
    if (!whole && !slot.atom && !options.control) return null;
    tokens.push({ text: slot.text, length });
    index += length;
  }
  if (options.control) {
    // Only the value at each cycle matters: merge equal neighbours.
    const merged: { text: string; length: number }[] = [];
    for (const token of tokens) {
      const last = merged.at(-1);
      if (last && last.text === token.text) last.length += token.length;
      else merged.push({ ...token });
    }
    if (merged.length === 1) return unwrap(merged[0].text);
    return `<${merged.map(({ text, length }) => (length > 1 ? `${text}@${length}` : text)).join(' ')}>`;
  }
  // Separate one-cycle children that repeat become `x!n`.
  const written: string[] = [];
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index];
    if (token.length > 1) {
      written.push(`${token.text}@${token.length}`);
      index++;
      continue;
    }
    let count = 1;
    while (index + count < tokens.length && tokens[index + count].length === 1 && tokens[index + count].text === token.text) count++;
    written.push(count > 1 ? `${token.text}!${count}` : token.text);
    index += count;
  }
  if (written.length === 1 && tokens.every(token => token.length === 1)) return unwrap(tokens[0].text);
  return `<${written.join(' ')}>`;
}

/** `[a b]` played alone is just `a b`. */
function unwrap(text: string): string {
  if (!text.startsWith('[') || !text.endsWith(']')) return text;
  const inner = text.slice(1, -1);
  // Only when the brackets are one pair around everything.
  let depth = 0;
  for (let index = 0; index < inner.length; index++) {
    if (inner[index] === '[') depth++;
    if (inner[index] === ']' && --depth < 0) return text;
  }
  return depth === 0 ? inner : text;
}
