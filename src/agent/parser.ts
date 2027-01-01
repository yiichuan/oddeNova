// Strudel code structural parser — the adapter the rest of the app still reads.
// Track-view code (`/* @layer NAME */ $: pattern`, see score-model.ts) reports
// each `$:` statement as a layer, so per-layer consumers work on both views.
// Recognises the tempo call (`setcps(N)`, or `setcpm(N)` read as N/60 cps) and
// `stack(...)` calls, splitting the stack args into
// individually addressable layers. Layers may be tagged with an inline
// `/* @layer NAME */` marker; otherwise they get auto-names like `layer_0`.

import { analyzeScore, dedentSource, type ScoreShape } from './score-model.js';

/** A half-open UTF-16 code-unit range, relative to the text parseScore ran on. */
export interface ParsedRange {
  from: number;
  to: number;
}

export interface ParsedLayer {
  name: string;
  source: string;       // layer expression text without the @layer marker, trimmed
  rawStart: number;     // absolute index in code where this layer's slot begins
  rawEnd: number;       // absolute index (exclusive) where this layer's slot ends
  envelope?: string;    // arrangement-scale envelope summary (e.g. "mask/16 gain/16"); undefined if none
  /** The whole `/* @layer NAME *&#47;` comment at the slot's start; undefined for auto-named layers. */
  markerRange?: ParsedRange;
  /** Just the name characters inside the marker comment; undefined for auto-named layers. */
  nameRange?: ParsedRange;
}

export interface ParsedScore {
  raw: string;
  /** How the code is written; see score-model.ts. */
  shape: ScoreShape;
  cps: number | null;
  bpm: number | null;
  /** Span of the tempo call — `setcps(...)` or `setcpm(...)`, whichever the code uses. */
  setcpsMatch: { start: number; end: number } | null;
  hasStack: boolean;
  stackStart: number;       // index of 'stack' word
  stackArgsStart: number;   // index right after '('
  stackArgsEnd: number;     // index of matching ')'
  layers: ParsedLayer[];
}

// Layer names come from the model and are not charset-restricted (hyphens,
// CJK, spaces all occur in practice) — accept anything up to the closing */.
const LAYER_MARKER_RE = /^\s*\/\*\s*@layer\s+([^*]+?)\s*\*\//;

// Matches a `.method("...<INNER>[/N]...")` call: captures the method name, the
// angle-bracket INNER, and an optional trailing /N window. The window itself
// comes from either form: `<...>/N` (slowed alternation) or `<...@a ...@b>`
// (weighted span). A bare `<a b>` (no /N, no @) alternates every cycle
// (micro-variation) and is deliberately excluded.
const ENVELOPE_RE =
  /\.?(mask|gain|lpf|hpf|bank|note|struct|n|s)\s*\(\s*["'`][^"'`]*?<([^<>]*)>\s*(?:\/\s*(\d+(?:\.\d+)?))?/g;

// Sum the cycle span of an @-weighted alternation like `0@4 1@24 0@4` (= 32).
// Returns null when there are no @ weights (so a bare `<a b>` is excluded).
function sumAngleWeights(inner: string): number | null {
  const weights = inner.match(/@\s*(\d+(?:\.\d+)?)/g);
  if (!weights) return null;
  return weights.reduce((sum, w) => sum + parseFloat(w.replace(/[@\s]/g, '')), 0);
}

// Summarise a layer's arrangement-scale envelope as a language-neutral "role/N"
// list (e.g. "mask/16 s/8"). Conservative and side-effect free: returns
// undefined on no match and never throws.
function extractEnvelope(source: string): string | undefined {
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  ENVELOPE_RE.lastIndex = 0;
  while ((m = ENVELOPE_RE.exec(source)) !== null) {
    const [, role, inner, slashN] = m;
    const window = slashN ? parseFloat(slashN) : sumAngleWeights(inner);
    if (window != null) seen.add(`${role}/${window}`);
  }
  return seen.size > 0 ? [...seen].join(' ') : undefined;
}

export function parseScore(code: string): ParsedScore {
  const result: ParsedScore = {
    raw: code,
    shape: 'single',
    cps: null,
    bpm: null,
    setcpsMatch: null,
    hasStack: false,
    stackStart: -1,
    stackArgsStart: -1,
    stackArgsEnd: -1,
    layers: [],
  };
  if (!code || !code.trim()) return result;

  const setcps = findSetcps(code);
  if (setcps) {
    result.cps = setcps.cps;
    // One cycle is one bar. The top comment's meter gives the beats in it, so
    // the tempo follows the code even after a hand edit; an older comment
    // states only the BPM, and code without one counts four beats to the bar.
    const meter = headerMeter(code);
    result.bpm = Math.round(meter ? setcps.cps * 60 * beatsPerBar(meter) : headerBpm(code) ?? setcps.cps * 240);
    result.setcpsMatch = { start: setcps.start, end: setcps.end };
  }

  const model = analyzeScore(code);
  result.shape = model.shape;
  if (model.trackForm === 'dollar') {
    result.layers = model.tracks.map(track => {
      const source = dedentSource(code.slice(track.expression.start, track.expression.end));
      return {
        name: track.name,
        source,
        rawStart: track.span.start,
        rawEnd: track.span.end,
        envelope: extractEnvelope(source),
      };
    });
    return result;
  }

  const stackIdx = findTopLevelKeyword(code, 'stack');
  if (stackIdx >= 0) {
    const openParen = code.indexOf('(', stackIdx + 'stack'.length);
    if (openParen > 0) {
      const closeIdx = findMatchingClose(code, openParen);
      if (closeIdx > 0) {
        result.hasStack = true;
        result.stackStart = stackIdx;
        result.stackArgsStart = openParen + 1;
        result.stackArgsEnd = closeIdx;

        const argsText = code.slice(result.stackArgsStart, result.stackArgsEnd);
        const spans = splitTopLevelCommas(argsText);
        let autoIdx = 0;
        for (const span of spans) {
          const argText = argsText.slice(span.start, span.end);
          if (!argText.trim()) continue;
          const marker = argText.match(LAYER_MARKER_RE);
          let name: string;
          let sourceText: string;
          let markerRange: ParsedRange | undefined;
          let nameRange: ParsedRange | undefined;
          if (marker) {
            name = marker[1];
            sourceText = argText.slice(marker[0].length);
            // Pinpoint the comment and the name inside the matched prefix so a
            // rename can splice exactly the name characters and nothing else.
            const base = result.stackArgsStart + span.start;
            const open = marker[0].indexOf('/*');
            const keyword = marker[0].indexOf('@layer', open + 2);
            let nameStart = keyword + '@layer'.length;
            while (/\s/.test(marker[0][nameStart] ?? '')) nameStart++;
            const nameEnd = nameStart + name.length;
            const close = marker[0].indexOf('*/', nameEnd);
            markerRange = { from: base + open, to: base + close + '*/'.length };
            nameRange = { from: base + nameStart, to: base + nameEnd };
          } else {
            name = `layer_${autoIdx++}`;
            sourceText = argText;
          }
          if (!sourceText.trim()) continue;
          const dedented = dedentSource(sourceText);
          result.layers.push({
            name,
            source: dedented,
            rawStart: result.stackArgsStart + span.start,
            rawEnd: result.stackArgsStart + span.end,
            envelope: extractEnvelope(dedented),
            markerRange,
            nameRange,
          });
        }
      }
    }
  }

  return result;
}

interface ScanState {
  inString: string | null;
  inLineComment: boolean;
  inBlockComment: boolean;
}

function newScanState(): ScanState {
  return { inString: null, inLineComment: false, inBlockComment: false };
}

// Updates state and returns true if char i is "ordinary code" (not in a
// string or comment). Caller may skip extra chars by returning the new
// position via the optional `skip` value (returned as 0 normally).
function step(code: string, i: number, st: ScanState): number {
  const ch = code[i];
  const prev = i > 0 ? code[i - 1] : '';
  if (st.inLineComment) {
    if (ch === '\n') st.inLineComment = false;
    return 0;
  }
  if (st.inBlockComment) {
    if (ch === '/' && prev === '*') st.inBlockComment = false;
    return 0;
  }
  if (st.inString) {
    if (ch === '\\') return 1;
    if (ch === st.inString) st.inString = null;
    return 0;
  }
  if (ch === '"' || ch === "'" || ch === '`') {
    st.inString = ch;
    return 0;
  }
  if (ch === '/' && code[i + 1] === '/') {
    st.inLineComment = true;
    return 1;
  }
  if (ch === '/' && code[i + 1] === '*') {
    st.inBlockComment = true;
    return 1;
  }
  return -1; // signal "ordinary char, caller can act on it"
}

function findTopLevelKeyword(code: string, keyword: string): number {
  let depth = 0;
  const st = newScanState();
  for (let i = 0; i < code.length; i++) {
    const skip = step(code, i, st);
    if (skip > 0) {
      i += skip;
      continue;
    }
    if (skip === 0) continue;
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      continue;
    }
    if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      continue;
    }
    if (depth === 0 && code.slice(i, i + keyword.length) === keyword) {
      const before = i > 0 ? code[i - 1] : '';
      const after = code[i + keyword.length];
      const isWordBefore = /[A-Za-z0-9_$]/.test(before);
      const isWordAfter = /[A-Za-z0-9_$]/.test(after || '');
      if (!isWordBefore && !isWordAfter) {
        return i;
      }
    }
  }
  return -1;
}

function findMatchingClose(code: string, openIdx: number): number {
  let depth = 0;
  const st = newScanState();
  for (let i = openIdx; i < code.length; i++) {
    const skip = step(code, i, st);
    if (skip > 0) {
      i += skip;
      continue;
    }
    if (skip === 0) continue;
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(text: string, includeTrailing = true): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let depth = 0;
  const st = newScanState();
  let segStart = 0;
  for (let i = 0; i < text.length; i++) {
    const skip = step(text, i, st);
    if (skip > 0) {
      i += skip;
      continue;
    }
    if (skip === 0) continue;
    const ch = text[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      spans.push({ start: segStart, end: i });
      segStart = i + 1;
    }
  }
  if (includeTrailing && segStart < text.length) spans.push({ start: segStart, end: text.length });
  return spans;
}

/** Start offsets of each track slot: its `@layer` marker line, else its `$:` line. */
function trackSlotStarts(code: string): number[] {
  const lines = [...code.matchAll(/^[ \t]*(\/\*\s*@layer\b|_?\$\s*:)/gm)];
  const starts: number[] = [];
  let pendingMarker: number | undefined;
  for (const line of lines) {
    if (line[1].startsWith('/*')) {
      pendingMarker ??= line.index;
    } else {
      starts.push(pendingMarker ?? line.index);
      pendingMarker = undefined;
    }
  }
  if (pendingMarker !== undefined) starts.push(pendingMarker);
  return starts;
}

/**
 * Preview only tempo and stack arguments that have reached a delimiter. In the
 * track view a track is complete once the next one has started.
 */
export function completedDraftPrefix(code: string): string {
  if (/^[ \t]*_?\$\s*:/m.test(code)) {
    const starts = trackSlotStarts(code);
    if (starts.length > 1) return code.slice(0, starts.at(-1)).trimEnd();
    const tempo = findSetcps(code);
    return tempo && tempo.end <= starts[0] ? code.slice(0, tempo.end) : '';
  }
  const stack = findTopLevelKeyword(code, 'stack');
  const open = stack < 0 ? -1 : code.indexOf('(', stack + 'stack'.length);
  if (open >= 0) {
    const close = findMatchingClose(code, open);
    if (close >= 0) return code.slice(0, close + 1);
    const layer = splitTopLevelCommas(code.slice(open + 1), false).at(-1);
    if (layer) return code.slice(0, open + layer.end + 2);
  }
  const tempo = findSetcps(code);
  return tempo ? code.slice(0, tempo.end) : '';
}

// The first top-level tempo call. `setcpm(N)` is Strudel's per-minute form of
// `setcps(N / 60)` (its own docs: `setcpm(140/4)` is 140 BPM in 4/4), so it is
// read back as cps and every BPM shown or computed from it agrees.
const TEMPO_CALLS: Record<string, number> = { setcps: 1, setcpm: 1 / 60 };

function findSetcps(code: string): { cps: number; start: number; end: number } | null {
  const st = newScanState();
  for (let i = 0; i < code.length; i++) {
    const skip = step(code, i, st);
    if (skip > 0) {
      i += skip;
      continue;
    }
    if (skip === 0) continue;
    const name = code.slice(i, i + 6);
    const scale = Object.hasOwn(TEMPO_CALLS, name) ? TEMPO_CALLS[name] : undefined;
    if (scale !== undefined) {
      const before = i > 0 ? code[i - 1] : '';
      const after = code[i + 6];
      if (/[A-Za-z0-9_$]/.test(before)) continue;
      if (after !== '(' && !/\s/.test(after || '')) continue;
      const open = code.indexOf('(', i + 6);
      if (open < 0) continue;
      const close = findMatchingClose(code, open);
      if (close < 0) continue;
      const inner = code.slice(open + 1, close).trim();
      const num = evalArithmetic(inner);
      if (num === null || isNaN(num)) continue;
      return { cps: num * scale, start: i, end: close + 1 };
    }
  }
  return null;
}

/** Evaluate a numeric-only arithmetic expression, e.g. "100/240". Returns null for anything else. */
function evalArithmetic(expr: string): number | null {
  if (!/^[0-9+\-*/.()\s]+$/.test(expr)) return null;
  try {
    const result = Function(`"use strict"; return (${expr});`)();
    return typeof result === 'number' ? result : null;
  } catch {
    return null;
  }
}

// Helpers used by tools.ts -----------------------------------------------------

export interface Meter { beats: number; unit: number }

/** Beats per bar as a player counts them: dotted quarters in compound meter (6/8, 9/8, 12/8). */
export function beatsPerBar(meter: Meter): number {
  return meter.unit === 8 && meter.beats % 3 === 0 && meter.beats > 3 ? meter.beats / 3 : meter.beats;
}

/** The top comment of a written score: title, tempo in the meter's beat, and meter. */
export function codeTopComment(title: string | undefined, cpm: number, meter: Meter): string {
  const bpm = Math.round(cpm * beatsPerBar(meter) * 10) / 10;
  return `// ${title ? `${title} | ` : ''}BPM: ${bpm} | ${meter.beats}/${meter.unit}`;
}

const topLine = (code: string) => code.trimStart().split('\n')[0] ?? '';

/** The tempo the top comment states (`// TITLE | BPM: 84`), in the score's own beat. */
export function headerBpm(code: string): number | undefined {
  const match = /BPM:\s*(\d+(?:\.\d+)?)/i.exec(topLine(code));
  const bpm = match ? Number(match[1]) : NaN;
  return Number.isFinite(bpm) && bpm > 0 ? bpm : undefined;
}

/** The meter the top comment states (`// TITLE | BPM: 84 | 5/4`). */
export function headerMeter(code: string): Meter | undefined {
  const line = topLine(code);
  if (!/^\/\/.*BPM:/i.test(line)) return undefined;
  const match = /\|\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(line);
  const meter = match ? { beats: Number(match[1]), unit: Number(match[2]) } : undefined;
  return meter && meter.beats > 0 && meter.unit > 0 ? meter : undefined;
}

export function bpmToCps(bpm: number): number {
  return Math.max(0.05, Math.min(8, bpm / 240));
}

export function summariseScore(score: ParsedScore): {
  bpm: number | null;
  layers: { name: string; preview: string; envelope?: string }[];
} {
  return {
    bpm: score.bpm,
    layers: score.layers.map((l) => ({
      name: l.name,
      preview: l.source.length > 80 ? l.source.slice(0, 77) + '...' : l.source,
      envelope: l.envelope,
    })),
  };
}
