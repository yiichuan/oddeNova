import { parseScore } from '../agent/parser';

const DEFAULT_CPS = 0.5;

// Chained calls that change how many cycles a pattern needs before repeating.
// `slow`/`fast` scale the whole chain they sit on; the others gate a variation
// every N cycles, so they only need to divide the loop.
const CYCLE_CALL_RE =
  /\b(slow|fast|every|chunk|chunkBack|iter|iterBack)\s*\(\s*(\d+(?:\.\d+)?)\s*[,)]/g;

// Continuous signals. A `.slow(20)` on one of these stretches an LFO, not the
// arrangement: it is bounded, it varies smoothly, and nothing about it lands on
// a beat, so the point where its phase realigns is not a place the music can be
// heard repeating. Their periods are also picked for feel (4, 6, 20) with no
// relation to the phrase grid, so folding them into the loop length multiplies
// it out to nonsense — a filter sweep is the reason a piece would claim to be
// 88 minutes long. Structure comes from patterns; these only ride on top.
const SIGNAL_ROOTS = new Set([
  'sine',
  'sine2',
  'cosine',
  'cosine2',
  'saw',
  'saw2',
  'isaw',
  'isaw2',
  'tri',
  'tri2',
  'itri',
  'square',
  'square2',
  'isquare',
  'pulse',
  'perlin',
  'rand',
  'irand',
  'brand',
  'brandBy',
  'signal',
  'time',
  'envL',
  'envLR',
  'envR',
]);

/** Longest finite positive display span, with a one-cycle fallback. */
function maxSpan(periods: number[]): number {
  const valid = periods.filter((period) => Number.isFinite(period) && period > 0);
  if (valid.length === 0) return 1;
  return Math.max(...valid);
}

interface ScannedCode {
  /** Contents of every string literal, comments excluded. */
  strings: string[];
  /** String literals with their source positions, used to inspect method calls. */
  literals: { start: number; value: string }[];
  /** The code with string bodies and comments blanked out, brackets intact. */
  masked: string;
}

function scanCode(code: string): ScannedCode {
  const strings: string[] = [];
  const literals: { start: number; value: string }[] = [];
  let masked = '';
  let quote: '"' | "'" | '`' | null = null;
  let value = '';
  let stringStart = -1;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < code.length; index += 1) {
    const character = code[index];
    const next = code[index + 1];

    if (inLineComment) {
      masked += character === '\n' ? '\n' : ' ';
      if (character === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      masked += ' ';
      if (character === '*' && next === '/') {
        masked += ' ';
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (character === '\\' && index + 1 < code.length) {
        value += character + code[index + 1];
        masked += '  ';
        index += 1;
      } else if (character === quote) {
        strings.push(value);
        literals.push({ start: stringStart, value });
        value = '';
        stringStart = -1;
        quote = null;
        masked += ' ';
      } else {
        value += character;
        masked += character === '\n' ? '\n' : ' ';
      }
      continue;
    }
    if (character === '/' && next === '/') {
      inLineComment = true;
      masked += '  ';
      index += 1;
    } else if (character === '/' && next === '*') {
      inBlockComment = true;
      masked += '  ';
      index += 1;
    } else if (character === '"' || character === "'" || character === '`') {
      quote = character;
      stringStart = index;
      masked += ' ';
    } else {
      masked += character;
    }
  }

  return { strings, literals, masked };
}

/** Remove the tempo declaration, which describes rate rather than structure. */
function withoutTempoDeclaration(code: string): string {
  const tempo = parseScore(code).setcpsMatch;
  return tempo ? code.slice(0, tempo.start) + code.slice(tempo.end) : code;
}

/** Return string arguments belonging directly to a chained method such as `.mask("...")`. */
function methodStringValues(scanned: ScannedCode, method: string): string[] {
  const call = new RegExp(`\\.${method}\\s*\\(\\s*$`);
  return scanned.literals
    .filter((literal) => call.test(scanned.masked.slice(0, literal.start)))
    .map((literal) => literal.value);
}

/** Whether a mask explicitly describes a multi-cycle arrangement window. */
function hasExplicitWindowSyntax(text: string): boolean {
  return /<[^<>]*(?:@|!)[^<>]*>/.test(text) || /<[^<>]*>\s*\/\s*\d+(?:\.\d+)?/.test(text);
}

/** Paren nesting depth in front of every character of `masked`. */
function parenDepths(masked: string): number[] {
  const depths: number[] = [];
  let depth = 0;
  for (const character of masked) {
    depths.push(depth);
    if (character === '(') depth += 1;
    else if (character === ')') depth = Math.max(0, depth - 1);
  }
  return depths;
}

/**
 * Name the call chain that ends at `index` is built on: for
 * `.lpf(sine.range(200, 800).slow(6))` the `slow` sits on `sine`. Walks left
 * over balanced parens to the start of the sub-expression, so a nested chain
 * resolves to its own root rather than to the layer's.
 */
function chainRootBefore(masked: string, index: number): string {
  let depth = 0;
  let start = index - 1;
  while (start >= 0) {
    const character = masked[start];
    if (character === ')') {
      depth += 1;
    } else if (character === '(') {
      if (depth === 0) break;
      depth -= 1;
    } else if (depth === 0 && (character === ',' || character === ';')) {
      break;
    }
    start -= 1;
  }
  return /^\s*([A-Za-z_$][\w$]*)/.exec(masked.slice(start + 1, index))?.[1] ?? '';
}

/**
 * Split mini-notation into steps: on whitespace outside any bracket group, and
 * on the boundary between two steps written with none. `[a b][c d]` is two
 * steps and so is `-@16[a b]*2@16`, and reading either as one step keeps only
 * the last weight in it — which is how a 56-cycle melody came out as 37.
 *
 * A bracket only starts a step when what precedes it is a finished step rather
 * than an operator still waiting for its argument: `bd*[2 3]` and `bd*<2 3>`
 * are one step. Euclid's parens always attach, so `(` never splits.
 */
function topLevelTokens(value: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let current = '';

  for (const character of value) {
    if ('([{<'.includes(character)) {
      if (depth === 0 && '[{<'.includes(character) && /[\])>}\w.~-]$/.test(current)) {
        tokens.push(current);
        current = '';
      }
      depth += 1;
    } else if (')]}>'.includes(character)) {
      depth = Math.max(0, depth - 1);
    }

    if (/\s/.test(character) && depth === 0) {
      if (current) tokens.push(current);
      current = '';
    } else {
      current += character;
    }
  }
  if (current) tokens.push(current);

  return tokens;
}

/**
 * How many cycles one alternation slot occupies: `a` is 1, `a!3` repeats the
 * slot 3 times, `a@4` stretches it over 4, and bare `!`/`_` extend the
 * previous slot by one.
 */
function tokenCycles(token: string): number {
  if (token === '!' || token === '_') return 1;

  let depth = 0;
  let replicate = 1;
  let elongate = 1;

  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if ('([{<'.includes(character)) {
      depth += 1;
    } else if (')]}>'.includes(character)) {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && (character === '!' || character === '@')) {
      const amount = /^(\d+(?:\.\d+)?)/.exec(token.slice(index + 1))?.[1];
      if (character === '!') replicate = amount ? Number(amount) : 2;
      else if (amount) elongate = Number(amount);
    }
  }

  return replicate * elongate;
}

/**
 * Cycle span of every top-level `<...>` alternation in a mini-notation string.
 * A bare `<a b c>` takes one cycle per slot; a trailing `/N` slows the whole
 * alternation (so `<a b>/16` runs for 32 cycles) and `*N` speeds it up.
 * Nested alternations advance once per pass of their parent, so their spans
 * multiply.
 */
function alternationCycles(text: string): number[] {
  const spans: number[] = [];
  let depth = 0;
  let start = -1;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '<') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (character === '>') {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && start >= 0) {
        const inner = text.slice(start + 1, index);
        const tokens = topLevelTokens(inner);
        const slots = tokens.reduce((sum, token) => sum + tokenCycles(token), 0);
        // An alternation sitting in a slot that spans more than one cycle has
        // room to run its course inside it — it is detail within that section,
        // exactly as an alternation inside an `arrange` section is, and folding
        // it into the form is what reported a two-minute cover as 20 days. One
        // in a single-cycle slot has nowhere to go but across passes of its
        // parent, so that one still multiplies.
        const nested = tokens.flatMap((token) =>
          (tokenCycles(token) === 1 ? alternationCycles(token) : []),
        );
        let cycles = Math.max(1, slots) * maxSpan(nested);

        const operator = /^\s*([/*])\s*(\d+(?:\.\d+)?)/.exec(text.slice(index + 1));
        if (operator) {
          const amount = Number(operator[2]);
          if (amount > 0) cycles = operator[1] === '/' ? cycles * amount : cycles / amount;
        }

        spans.push(cycles);
        start = -1;
      }
    }
  }

  return spans;
}

/**
 * Sum of the weights of the `[N, pattern]` sections an `arrange(` holds, or
 * null if it holds none. `start` is the index just inside its parenthesis.
 */
function arrangeSectionSum(masked: string, start: number): number | null {
  let depth = 0;
  let total = 0;
  let sections = 0;

  for (let index = start; index < masked.length; index += 1) {
    const character = masked[index];
    if ('([{'.includes(character)) {
      if (depth === 0 && character === '[') {
        const weight = /^\s*(\d+(?:\.\d+)?)\s*,/.exec(masked.slice(index + 1));
        if (weight) {
          total += Number(weight[1]);
          sections += 1;
        }
      }
      depth += 1;
    } else if (')]}'.includes(character)) {
      // The paren that closes the arrange call itself.
      if (character === ')' && depth === 0) break;
      depth -= 1;
    }
  }

  return sections > 0 ? total : null;
}

/** Top-level argument ranges for the call whose parenthesis opens before `start`. */
function callArgumentRanges(masked: string, start: number): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  let depth = 0;
  let argumentStart = start;

  for (let index = start; index < masked.length; index += 1) {
    const character = masked[index];
    if ('([{'.includes(character)) {
      depth += 1;
    } else if (')]}'.includes(character)) {
      // The paren that closes the call itself.
      if (character === ')' && depth === 0) {
        if (masked.slice(argumentStart, index).trim()) {
          ranges.push({ start: argumentStart, end: index });
        }
        break;
      }
      depth = Math.max(0, depth - 1);
    } else if (character === ',' && depth === 0) {
      if (masked.slice(argumentStart, index).trim()) {
        ranges.push({ start: argumentStart, end: index });
      }
      argumentStart = index + 1;
      continue;
    }
  }

  return ranges;
}

/**
 * `cat(a, b, c)` — and its spelt-out name `slowcat` — gives each argument a
 * whole cycle and starts again at the top, so the number of arguments is the
 * pattern's period. Written one phrase to a line it reads as a list and is easy
 * to miss as structure: a melody of sixteen `cat` slots runs sixteen cycles
 * however short each slot's own notation is, and counting it as one is what
 * reports a 33-second tune as an 8-second one. `fastcat`/`seq` squeeze their
 * arguments into a single cycle instead, and change nothing.
 */
function catCycles(code: string, masked: string): PositionedPeriod[] {
  const call = /\b(?:slow)?cat\s*\(/g;
  const spans: PositionedPeriod[] = [];
  let match: RegExpExecArray | null;

  while ((match = call.exec(masked)) !== null) {
    const ranges = callArgumentRanges(masked, match.index + match[0].length);
    if (ranges.length > 1) {
      const argumentSpan = maxSpan(
        ranges.map((range) => segmentCycles(code.slice(range.start, range.end))),
      );
      spans.push({ at: match.index, cycles: ranges.length * argumentSpan });
    }
  }

  return spans;
}

/**
 * `arrange([8, verse], [8, chorus], ...)` plays its sections one after another
 * and starts over when they are done, so their combined length is the piece —
 * the form, not a period to fold in with everything else.
 *
 * The longest one wins: a sub-arrangement built into a single voice
 * (`arrange([3, held], [1, turnaround])`) sits inside a section of the
 * arrangement that carries it. Nothing else is folded in either, because the
 * alternations inside a section are detail within it; LCM-ing them with the
 * form is what turns a two-and-a-half minute cover into ten.
 */
function arrangeCycles(masked: string): number | null {
  const call = /\barrange\s*\(/g;
  let longest: number | null = null;
  let match: RegExpExecArray | null;

  while ((match = call.exec(masked)) !== null) {
    const total = arrangeSectionSum(masked, match.index + match[0].length);
    if (total !== null && total > 0 && (longest === null || total > longest)) longest = total;
  }

  return longest;
}

/**
 * Several weighted masks with the same span are an explicit form in layered
 * compositions: the masks describe when sections enter and leave, while the
 * notes inside those sections may intentionally have unrelated phrase lengths.
 * Require at least two matching windows so a short rhythmic mask is not
 * mistaken for the length of the whole piece.
 */
function consistentMaskArrangementCycles(segments: string[]): number | null {
  const spans = segments.flatMap((segment) => {
    const scanned = scanCode(segment);
    return methodStringValues(scanned, 'mask').flatMap((text) => {
      if (!hasExplicitWindowSyntax(text)) return [];
      const periods = alternationCycles(text);
      return periods.length === 1 ? periods : [];
    });
  }).filter((period) => Number.isFinite(period) && period > 1);

  if (spans.length < 2) return null;
  const unique = new Set(spans);
  return unique.size === 1 ? spans[0] : null;
}

/**
 * The statements of a script written in the `$name:` idiom, each one a voice,
 * plus whatever sits before and between them (setcps, shared bindings, a
 * trailing `all(...)`). Null when the script names fewer than two, since there
 * is then nothing to keep apart.
 *
 * Every voice is its own pattern: a `.slow(2)` at the end of one stretches that
 * voice and no other. Read as a single expression their scalings compound
 * instead — Megalovania's four voices each ending in `.slow(2)` multiplied a
 * 32-cycle loop out to 512, an eight-and-a-half minute claim on half a minute
 * of music. `parseScore` only splits a script that says `stack(...)`, and these
 * scripts don't.
 *
 * Found in the masked code so a `$` inside a string or a comment names nothing,
 * and taken only at paren depth 0, which is where a statement can start.
 */
function voiceSegments(code: string, masked: string): string[] | null {
  // `_$:` is a muted voice: still its own statement, so still its own segment.
  const declaration = /^[ \t]*_?\$(?:[A-Za-z_$][\w$]*)?[ \t]*:/gm;
  const depths = parenDepths(masked);
  const starts: number[] = [];
  let match: RegExpExecArray | null;

  while ((match = declaration.exec(masked)) !== null) {
    if (depths[match.index] === 0) starts.push(match.index);
  }
  if (starts.length < 2) return null;

  const prefix = code.slice(0, starts[0]);
  const segments = scanCode(withoutTempoDeclaration(prefix)).masked.trim() ? [prefix] : [];
  for (let index = 0; index < starts.length; index += 1) {
    segments.push(code.slice(starts[index], starts[index + 1] ?? code.length));
  }

  return segments;
}

/**
 * Split declarations that live beside a top-level stack. Each binding is an
 * independent pattern candidate, so its chain scaling must not leak into the
 * next binding. Strings, comments, and declarations inside nested scopes have
 * already been masked or sit above depth zero and therefore cannot split it.
 */
function topLevelBindingSegments(code: string): string[] {
  const { masked } = scanCode(code);
  const depths: number[] = [];
  let depth = 0;
  for (const character of masked) {
    depths.push(depth);
    if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) depth = Math.max(0, depth - 1);
  }

  const declaration = /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=/g;
  const starts: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(masked)) !== null) {
    const previous = match.index > 0 ? masked[match.index - 1] : '';
    if (depths[match.index] === 0 && !/[\w$.]/.test(previous)) starts.push(match.index);
  }

  if (starts.length === 0) {
    return masked.trim() ? [code] : [];
  }

  const boundaries = [...new Set([0, ...starts, code.length])].sort((a, b) => a - b);
  const segments: string[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const segment = code.slice(boundaries[index], boundaries[index + 1]);
    if (scanCode(segment).masked.trim()) segments.push(segment);
  }
  return segments;
}

/** A period found at a position in the source, so later scaling can tell what it applies to. */
interface PositionedPeriod {
  at: number;
  cycles: number;
}

interface SegmentTiming {
  /** Longest period written in the expression, each scaled by the `slow`/`fast` calls after it. */
  span: number;
  /** Product of every `slow`/`fast` on the expression's own chain: what the chain's root is stretched by. */
  scale: number;
}

/**
 * Timing found inside one expression that does not contain a top-level stack.
 *
 * A `slow`/`fast` on the chain stretches what is to its left and nothing after
 * it: in `s("rain").slow(8).gain("<.4@8 .1@24 .4@8>")` the sample takes 8
 * cycles but the gain timeline still takes 40. Scaling the whole chain read
 * that as 320 cycles, a nine-minute claim on a 69-second piece.
 */
function flatSegmentTiming(segment: string): SegmentTiming {
  const { literals, masked } = scanCode(segment);
  const periods: PositionedPeriod[] = [];
  for (const literal of literals) {
    for (const cycles of alternationCycles(literal.value)) periods.push({ at: literal.start, cycles });
  }
  periods.push(...catCycles(segment, masked));

  const depths = parenDepths(masked);
  const scalers: PositionedPeriod[] = [];
  let match: RegExpExecArray | null;
  CYCLE_CALL_RE.lastIndex = 0;
  while ((match = CYCLE_CALL_RE.exec(masked)) !== null) {
    const [, name, rawAmount] = match;
    const amount = Number(rawAmount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    if (name !== 'slow' && name !== 'fast') {
      periods.push({ at: match.index, cycles: amount });
      continue;
    }
    // An LFO's period is texture, not form — it never becomes the loop.
    if (SIGNAL_ROOTS.has(chainRootBefore(masked, match.index))) continue;

    // Only a call on the layer's own chain rescales it; a nested one (say a
    // `fast` inside `every`) just has to fit the loop.
    if (depths[match.index] === 0) {
      scalers.push({ at: match.index, cycles: name === 'slow' ? amount : 1 / amount });
    } else if (name === 'slow') {
      periods.push({ at: match.index, cycles: amount });
    }
  }

  const scaleAfter = (at: number) => scalers.reduce((scale, scaler) => (scaler.at > at ? scale * scaler.cycles : scale), 1);
  const span = periods.length > 0 ? maxSpan(periods.map(period => period.cycles * scaleAfter(period.at))) : 0;
  return { span, scale: scaleAfter(-1) };
}

/** Cycles one independent expression (a stack layer, voice, or nested argument) displays. */
function segmentCycles(segment: string): number {
  if (!segment.trim()) return 0;

  const parsed = parseScore(segment);
  if (parsed.hasStack && parsed.layers.length > 0) {
    const layerSources = parsed.layers.map((layer) => layer.source);
    const explicitMaskSpan = consistentMaskArrangementCycles(layerSources);
    const layerSpan = explicitMaskSpan ?? maxSpan(layerSources.map(segmentCycles));

    // A chain after the stack belongs to the combined pattern. Apply its time
    // scaling once, after the independently parallel children have merged.
    const suffix = segment.slice(parsed.stackArgsEnd + 1);
    const outerTiming = flatSegmentTiming(suffix);
    const stackSpan = Math.max(layerSpan * outerTiming.scale, outerTiming.span);

    // Bindings before the stack are independent candidates, not children of
    // the stack's outer chain. Empty prefixes contribute nothing.
    const prefix = segment.slice(0, parsed.stackStart);
    const structuralPrefix = withoutTempoDeclaration(prefix);
    const prefixSegments = topLevelBindingSegments(structuralPrefix);
    const prefixSpan = prefixSegments.length > 0
      ? maxSpan(prefixSegments.map(segmentCycles))
      : 0;
    const cycles = Math.max(stackSpan, prefixSpan);
    return cycles > 0 ? Math.round(cycles * 1000) / 1000 : 1;
  }

  // With no written period the root is one cycle stretched by the chain; with
  // one, the root still counts once a slow has stretched it past a cycle.
  const { span, scale } = flatSegmentTiming(segment);
  const cycles = span > 0 ? Math.max(span, scale > 1 ? scale : 0) : scale;
  return cycles > 0 ? Math.round(cycles * 1000) / 1000 : 1;
}

/**
 * Estimates the display span in cycles. Independent patterns use their
 * longest structural span; explicit arrangements retain their serial length.
 */
export function getStrudelLoopCycles(code: string): number {
  const { masked } = scanCode(code);

  const arranged = arrangeCycles(masked);
  if (arranged !== null) return arranged;

  const voices = voiceSegments(code, masked);
  if (voices !== null) return maxSpan(voices.map(segmentCycles));

  return segmentCycles(code);
}

export function getStrudelLoopDurationSeconds(code: string): number {
  if (!code.trim()) return 0;
  const parsedCps = parseScore(code).cps;
  const cps = parsedCps != null && parsedCps > 0 ? parsedCps : DEFAULT_CPS;
  return getStrudelLoopCycles(code) / cps;
}

/**
 * The code's own setcps tempo, or null when the tempo is not statically
 * known. The playback timeline separately accounts for inherited tempo.
 */
export function getStrudelCps(code: string): number | null {
  if (!code.trim()) return null;
  const cps = parseScore(code).cps;
  return cps !== null && Number.isFinite(cps) && cps > 0 ? cps : null;
}

/**
 * Everything the playback bar and the track timeline agree on: which code the
 * transport is actually running, how long its loop is, and where a real
 * absolute cycle sits inside that finite range.
 */
export interface PlaybackTimeline {
  /** The code the transport measures: activeCode while sounding, else the buffer. */
  code: string;
  /** Estimated loop length in cycles; 0 when no usable range exists. */
  loopCycles: number;
  /** The loop's duration in seconds, 0 alongside a zero loopCycles. */
  durationSeconds: number;
  /** The code's own setcps tempo, or null when statically unknown. */
  estimatedCps: number | null;
}

/**
 * The one timeline source for the playback bar and the track view. While a
 * piece sounds (or is paused mid-piece) the transport runs `activeCode`; an
 * unheard edit must not restretch what is playing. Stopped, the buffer is the
 * piece — its duration previews what play would start. Empty code or an
 * invalid estimate yields `loopCycles: 0`: no timeline, never an unbounded one.
 */
export function getPlaybackTimeline(
  code: string,
  activeCode: string,
  isPlaying: boolean,
  isPaused: boolean,
  inheritedCps = DEFAULT_CPS,
): PlaybackTimeline {
  const selected = (isPlaying || isPaused) && activeCode ? activeCode : code;
  const timeline: PlaybackTimeline = {
    code: selected,
    loopCycles: 0,
    durationSeconds: 0,
    estimatedCps: getStrudelCps(selected),
  };
  if (!selected.trim()) return timeline;
  const loopCycles = getStrudelLoopCycles(selected);
  if (!Number.isFinite(loopCycles) || loopCycles <= 0) return timeline;
  const fallback = Number.isFinite(inheritedCps) && inheritedCps > 0 ? inheritedCps : DEFAULT_CPS;
  return {
    ...timeline,
    loopCycles,
    durationSeconds: loopCycles / (timeline.estimatedCps ?? fallback),
  };
}

/** Non-negative modulo: a wrapped playhead never lands left of the origin. */
export function positiveModulo(value: number, divisor: number): number {
  // Adding a full loop to an already positive remainder can lose enough
  // precision to display the previous second (2.4 cycles of a 32-cycle loop).
  const remainder = value % divisor;
  return remainder < 0 ? remainder + divisor : remainder || 0;
}

/** Where an absolute cycle sits on the finite [0, L] timeline. */
export interface PlaybackProjection {
  /** Position on the finite timeline, always inside [0, L]. */
  displayNow: number;
  /** Absolute start of the current pass through the loop. */
  loopOffset: number;
}

/**
 * Project an absolute transport cycle onto the finite loop range the playback
 * bar and track view share. A running transport wraps each pass back onto
 * [0, L); a stopped or paused transport that sits exactly on the loop end
 * keeps it — that is a deliberate endpoint (the bar shows 100%), while a
 * paused position of 2L is the start of the next pass and reads as 0. Invalid
 * or negative positions clamp to the origin.
 */
export function projectPlaybackCycle(absoluteNow: number, loopCycles: number, isPlaying: boolean): PlaybackProjection {
  if (!Number.isFinite(absoluteNow) || absoluteNow <= 0
    || !Number.isFinite(loopCycles) || loopCycles <= 0) {
    return { displayNow: 0, loopOffset: 0 };
  }
  if (!isPlaying && absoluteNow === loopCycles) {
    return { displayNow: loopCycles, loopOffset: 0 };
  }
  const clamped = Math.max(0, absoluteNow);
  return {
    displayNow: positiveModulo(clamped, loopCycles),
    loopOffset: Math.floor(clamped / loopCycles) * loopCycles,
  };
}

export function getPlaybackWholeSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  // A position projected through a fractional duration can be a few ULPs
  // below its whole second. Compensate only for floating-point noise.
  return Math.max(0, Math.floor(seconds + seconds * Number.EPSILON * 4));
}

export function formatPlaybackTime(seconds: number): string {
  const wholeSeconds = getPlaybackWholeSeconds(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = wholeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}
