/**
 * Where a Strudel script's long data runs are, and a one-line summary of each.
 *
 * A generated piece is mostly data: each layer carries its notes, then its
 * velocities, then its releases, each a multi-line template literal as long as
 * the others. The structure a reader is after — layers, sounds, the effect
 * chain — is a few lines between them. The editor folds those runs out of the
 * way (`code-editor-data-folding.ts`); this module only reads the text, so it
 * has no CodeMirror in it and is tested on its own.
 *
 * A fold is a multi-line template literal passed straight to a call —
 * `note(\`…\`)`, `.velocity(\`…\`)`. It spans the literal, backticks included.
 * Its key (`EP.velocity#0`) names it by layer and method rather than by
 * offset, so a fold the reader opened stays open when the agent rewrites the
 * script around it.
 */

export type DataFoldKind = 'notes' | 'values' | 'pattern';

/** `content` is what is played (notes, drum steps); `effect` is how (velocity, release…). */
export type DataFoldRole = 'content' | 'effect';

export interface DataFold {
  /** Offset of the opening backtick. */
  from: number;
  /** Offset just past the closing backtick. */
  to: number;
  /** `layer.method#n`: stable across rewrites of the script. */
  key: string;
  method: string;
  layer: string | null;
  kind: DataFoldKind;
  role: DataFoldRole;
  /** False while the literal is still being written (no closing backtick yet). */
  closed: boolean;
  /**
   * Whether the fold starts collapsed before the reader touches it: always for
   * effect runs, and for content runs once they are long.
   */
  defaultCollapsed: boolean;
  summary: string;
}

/** What is played; every other method's run is how it is played. */
const CONTENT_METHODS = new Set(['note', 'n', 's', 'sound', 'chord', 'arrange']);

/**
 * A content run folds once it is long by either measure: rows on screen
 * (source lines, a long line counted as the rows it wraps to) or events.
 * A short riff stays open; a verse-length run of chords folds.
 */
const LONG_CONTENT_ROWS = 6;
const LONG_CONTENT_EVENTS = 48;
const CHARS_PER_ROW = 64;

/** Parameters where 0 means "silent here" rather than a value worth ranging. */
const ZERO_IS_REST = new Set(['velocity', 'vel', 'gain', 'postgain']);

const LAYER_MARKER_RE = /^\/\*\s*@layer\s+([^*]+?)\s*\*\//;
const SLOW_AFTER_RE = /^\s*\)?\s*\.slow\(\s*(\d+(?:\.\d+)?)\s*\)/;
const NOTE_NAME_RE = /^([a-gA-G])(#|b|s|f)*(-?\d+)?$/;
const NUMBER_RE = /^-?(?:\d+\.?\d*|\.\d+)$/;
const REST_TOKENS = new Set(['~', '-', '_', '.']);
const PITCH_CLASS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export function findDataFolds(code: string, zh = false): DataFold[] {
  const folds: DataFold[] = [];
  const seen = new Map<string, number>();
  let layer: string | null = null;
  let i = 0;

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const end = code.indexOf('\n', i);
      i = end === -1 ? code.length : end;
    } else if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      const marker = LAYER_MARKER_RE.exec(code.slice(i, stop));
      if (marker) layer = marker[1];
      i = stop;
    } else if (ch === '"' || ch === "'") {
      i = skipQuoted(code, i);
    } else if (ch === '`') {
      const end = skipTemplate(code, i);
      const closed = end <= code.length && code[end - 1] === '`' && end - 1 > i;
      const body = code.slice(i + 1, closed ? end - 1 : end);
      const method = body.includes('\n') ? callNameBefore(code, i) : null;
      if (method) {
        const base = `${layer ?? ''}.${method}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        const bars = SLOW_AFTER_RE.exec(code.slice(end, end + 40));
        const { kind, summary, events } = summarize(body, method, bars ? Number(bars[1]) : null, zh);
        const role: DataFoldRole = CONTENT_METHODS.has(method) ? 'content' : 'effect';
        folds.push({
          from: i,
          to: end,
          key: `${base}#${n}`,
          method,
          layer,
          kind,
          role,
          closed,
          defaultCollapsed: role === 'effect' || isLong(body, events),
          summary,
        });
      }
      i = end;
    } else {
      i++;
    }
  }
  return folds;
}

function isLong(body: string, events: number): boolean {
  const rows = body.split('\n')
    .filter((line) => line.trim())
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARS_PER_ROW)), 0);
  return rows >= LONG_CONTENT_ROWS || events >= LONG_CONTENT_EVENTS;
}

function skipQuoted(code: string, start: number): number {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length && code[i] !== quote && code[i] !== '\n') {
    i += code[i] === '\\' ? 2 : 1;
  }
  return Math.min(i + 1, code.length);
}

/** Returns the offset just past the closing backtick, or the end of code if it is still open. */
function skipTemplate(code: string, start: number): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') return i + 1;
    if (ch === '$' && code[i + 1] === '{') {
      let depth = 1;
      i += 2;
      while (i < code.length && depth > 0) {
        if (code[i] === '{') depth++;
        else if (code[i] === '}') depth--;
        i++;
      }
      continue;
    }
    i++;
  }
  return code.length;
}

/** `note(` + backtick → `note`; anything else (an assignment, a nested expression) → null. */
function callNameBefore(code: string, backtick: number): string | null {
  let i = backtick - 1;
  while (i >= 0 && /\s/.test(code[i])) i--;
  if (code[i] !== '(') return null;
  i--;
  while (i >= 0 && /\s/.test(code[i])) i--;
  const end = i + 1;
  while (i >= 0 && /[\w$]/.test(code[i])) i--;
  const name = code.slice(i + 1, end);
  return name && !/^\d/.test(name) ? name : null;
}

function summarize(
  body: string,
  method: string,
  bars: number | null,
  zh: boolean,
): { kind: DataFoldKind; summary: string; events: number } {
  const tokens = body
    .split(/[\s[\]<>{}(),|]+/)
    .map((token) => token.replace(/[@!*/?:].*$/, ''))
    .filter((token) => token && !REST_TOKENS.has(token));

  const numbers: number[] = [];
  const midis: number[] = [];
  for (const token of tokens) {
    if (NUMBER_RE.test(token)) numbers.push(Number(token));
    else {
      const midi = noteToMidi(token);
      if (midi !== null) midis.push(midi);
    }
  }

  const lines = body.split('\n').filter((line) => line.trim()).length;
  const span = bars !== null ? (zh ? `${formatNumber(bars)} 小节` : `${formatNumber(bars)} bars`)
    : (zh ? `${lines} 行` : `${lines} lines`);

  if (midis.length && midis.length >= numbers.length) {
    const low = Math.min(...midis);
    const high = Math.max(...midis);
    const count = zh ? `${midis.length} 个音` : `${midis.length} notes`;
    const range = low === high ? midiToName(low) : `${midiToName(low)}–${midiToName(high)}`;
    return { kind: 'notes', summary: [span, count, range].join(' · '), events: midis.length };
  }

  if (numbers.length && numbers.length === tokens.length) {
    const ranged = ZERO_IS_REST.has(method) && numbers.some((n) => n !== 0)
      ? numbers.filter((n) => n !== 0)
      : numbers;
    const low = Math.min(...ranged);
    const high = Math.max(...ranged);
    const range = low === high ? formatNumber(low) : `${formatNumber(low)}–${formatNumber(high)}`;
    return { kind: 'values', summary: [span, range].join(' · '), events: numbers.length };
  }

  const count = zh ? `${tokens.length} 步` : `${tokens.length} steps`;
  return { kind: 'pattern', summary: [span, count].join(' · '), events: tokens.length };
}

function noteToMidi(token: string): number | null {
  const match = NOTE_NAME_RE.exec(token);
  if (!match) return null;
  const accidentals = token.slice(1).replace(/-?\d+$/, '');
  let offset = 0;
  for (const mark of accidentals) offset += mark === '#' || mark === 's' ? 1 : -1;
  // Strudel reads a note name with no octave as octave 3.
  const octave = match[3] === undefined ? 3 : Number(match[3]);
  return (octave + 1) * 12 + PITCH_CLASS[match[1].toLowerCase()] + offset;
}

function midiToName(midi: number): string {
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}
