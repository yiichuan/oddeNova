// Structural model of a Strudel score, built on the acorn AST.
//
// Two ways of writing a piece are recognised (docs/strudel-knowledge-and-
// flexible-format-plan.md §3):
//   - tracks:   the required track view, in one of two forms —
//               `stack`:  one top-level `stack(/* @layer NAME */ ..., ...)`,
//                         optionally followed by whole-piece processing;
//               `dollar`: one `/* @layer NAME */ $: pattern` statement per track;
//               plus tempo and shared `let`/`const` bindings;
//   - sections: the optional section view — sections bound as `stack(...)`
//               values and combined with `arrange([cycles, section], ...)`.
// A lone expression is `single`; anything else is `freeform`, which still
// validates and plays but gets whole-script editing only.

import { parse, type CallExpression, type Comment, type Expression, type ModuleDeclaration, type Node, type Statement } from 'acorn';

export type ScoreShape = 'tracks' | 'sections' | 'single' | 'freeform';
export type TrackForm = 'stack' | 'dollar';

export interface Span { start: number; end: number }

export interface ScoreTrack {
  id: string;
  /** `@layer` name, else the bound variable name, else `layer_N`. */
  name: string;
  /** True when `name` came from code (marker or variable), not auto-numbering. */
  named: boolean;
  /** The track's slot: its `@layer` marker (or first own comment) through the end of its statement. */
  span: Span;
  /** The pattern expression alone (after `$:` for a track statement). */
  expression: Span;
  origin: 'dollar' | 'stack-arg' | 'expression';
  muted: boolean;
}

export interface ScoreSection {
  id: string;
  /** Variable name when the section refers to a binding. */
  name?: string;
  cycles: number;
  startCycle: number;
  span: Span;
  trackNames: string[];
}

export interface ScoreBinding {
  name: string;
  span: Span;
  role: 'section' | 'value';
}

export interface ScoreModel {
  shape: ScoreShape;
  /** Which track-view form; set only when `shape` is `tracks`. */
  trackForm?: TrackForm;
  /** Whole-piece processing chained after the track `stack(...)`, e.g. `.room(.2)`. */
  globalChain?: Span;
  /** The top-level expression holding the tracks in the stack form, chain included. */
  trackContainer?: Span;
  /** `$:` tracks and a top-level expression in the same script (always `freeform`). */
  mixedForms?: boolean;
  /** Every track expression, including repeats of one track across sections. */
  trackOccurrences: { name: string; expression: Span }[];
  /**
   * Several top-level pattern expressions with no `$:`: Strudel plays only the
   * last one, so every earlier one is silent (always `freeform`).
   */
  danglingExpressions?: Span[];
  /** Top-level REPL calls (`all`, `each`, `hush`), which act on every `$:` track. */
  replCalls: { name: string; span: Span }[];
  tempo: { cps: number; span: Span; kind: 'setcps' | 'setcpm' } | null;
  bindings: ScoreBinding[];
  tracks: ScoreTrack[];
  sections: ScoreSection[];
  totalCycles?: number;
}

const LAYER_MARKER = /@layer\s+([^*]+?)\s*$/;
const TRACK_LABELS = new Set(['$', '_$']);

const REPL_CALLS = new Set(['all', 'each', 'hush']);
const SETUP_CALLS = new Set(['samples', 'soundAlias', 'aliasBank']);

function isSetupCall(expression: Expression): boolean {
  const call = expression.type === 'AwaitExpression' ? expression.argument : expression;
  return call.type === 'CallExpression' && call.callee.type === 'Identifier' && SETUP_CALLS.has(call.callee.name);
}

const empty = (shape: ScoreShape): ScoreModel => ({ shape, tempo: null, bindings: [], tracks: [], sections: [], replCalls: [], trackOccurrences: [] });

function replCallOf(statement: Statement | ModuleDeclaration): { name: string; span: Span } | undefined {
  if (statement.type !== 'ExpressionStatement') return undefined;
  const call = statement.expression;
  if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || !REPL_CALLS.has(call.callee.name)) return undefined;
  return { name: call.callee.name, span: { start: call.start, end: call.end } };
}

/** Remove the common leading whitespace from all lines (dedent), then trim. */
export function dedentSource(text: string): string {
  const lines = text.split('\n');
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return text.trim();
  const minIndent = Math.min(...nonEmpty.map((l) => (l.match(/^(\s*)/)?.[1].length ?? 0)));
  return lines.map((l) => l.slice(minIndent)).join('\n').trim();
}

/** Evaluate a numeric-only arithmetic expression, e.g. "100/240". Returns null for anything else. */
function evalArithmetic(expr: string): number | null {
  if (!/^[0-9+\-*/.()\s]+$/.test(expr)) return null;
  try {
    const result = Function(`"use strict"; return (${expr});`)();
    return typeof result === 'number' && Number.isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

/** The call named `name` at the root of a method chain such as `stack(...).room(.3)`. */
function namedCall(expression: Expression, name: string): CallExpression | undefined {
  let current: Expression = expression;
  while (current.type === 'CallExpression') {
    if (current.callee.type === 'Identifier' && current.callee.name === name) return current;
    if (current.callee.type !== 'MemberExpression' || current.callee.object.type === 'Super') break;
    current = current.callee.object;
  }
  return undefined;
}

/** The last `@layer NAME` block comment inside [from, to). */
function markerBetween(comments: Comment[], from: number, to: number): { name: string; start: number } | undefined {
  let found: { name: string; start: number } | undefined;
  for (const comment of comments) {
    if (comment.start < from || comment.end > to || comment.type !== 'Block') continue;
    const match = comment.value.trim().match(LAYER_MARKER);
    if (match) found = { name: match[1], start: comment.start };
  }
  return found;
}

/** Start of the first comment in [from, to), so a track's own description travels with it. */
function firstCommentStart(comments: Comment[], from: number, to: number): number | undefined {
  return comments.find(comment => comment.start >= from && comment.end <= to)?.start;
}

function tempoOf(code: string, statement: Statement | ModuleDeclaration): ScoreModel['tempo'] {
  if (statement.type !== 'ExpressionStatement') return null;
  const call = statement.expression;
  if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.arguments.length !== 1) return null;
  const kind = call.callee.name;
  if (kind !== 'setcps' && kind !== 'setcpm') return null;
  const arg = call.arguments[0];
  const value = evalArithmetic(code.slice(arg.start, arg.end));
  if (value === null) return null;
  return { cps: kind === 'setcpm' ? value / 60 : value, span: { start: call.start, end: call.end }, kind };
}

function stackTracks(
  comments: Comment[],
  stack: CallExpression,
  startIndex: number,
  skip: (arg: Expression) => boolean = () => false,
): ScoreTrack[] {
  const tracks: ScoreTrack[] = [];
  let cursor = stack.callee.end;
  let auto = startIndex;
  for (const arg of stack.arguments) {
    if (arg.type === 'SpreadElement') return [];
    if (skip(arg)) {
      cursor = arg.end;
      continue;
    }
    const marker = markerBetween(comments, cursor, arg.start);
    const name = marker?.name ?? (arg.type === 'Identifier' ? arg.name : `layer_${auto++}`);
    tracks.push({
      id: `track-${startIndex + tracks.length + 1}`,
      name,
      named: Boolean(marker) || arg.type === 'Identifier',
      span: { start: marker?.start ?? arg.start, end: arg.end },
      expression: { start: arg.start, end: arg.end },
      origin: 'stack-arg',
      muted: false,
    });
    cursor = arg.end;
  }
  return tracks;
}

export function analyzeScore(code: string): ScoreModel {
  if (!code.trim()) return empty('single');
  const comments: Comment[] = [];
  let program;
  try {
    program = parse(code, { ecmaVersion: 'latest', sourceType: 'module', onComment: comments });
  } catch {
    return empty('freeform');
  }

  const model = empty('freeform');
  const bindingInits = new Map<string, Expression>();
  const expressions: Expression[] = [];
  let otherStatements = 0;
  let namedLabels = 0;
  let previousEnd = 0;
  let auto = 0;

  for (const statement of program.body) {
    const tempo = tempoOf(code, statement);
    const replCall = replCallOf(statement);
    if (replCall) {
      model.replCalls.push(replCall);
    } else if (tempo) {
      if (!model.tempo) model.tempo = tempo;
    } else if (statement.type === 'VariableDeclaration') {
      for (const declaration of statement.declarations) {
        if (declaration.id.type !== 'Identifier') continue;
        if (declaration.init) bindingInits.set(declaration.id.name, declaration.init);
        model.bindings.push({
          name: declaration.id.name,
          span: { start: declaration.start, end: declaration.end },
          role: 'value',
        });
      }
    } else if (statement.type === 'LabeledStatement') {
      const label = statement.label.name;
      const body = statement.body;
      if (TRACK_LABELS.has(label) && body.type === 'ExpressionStatement') {
        const marker = markerBetween(comments, previousEnd, statement.start);
        const slotStart = marker?.start ?? firstCommentStart(comments, previousEnd, statement.start) ?? statement.start;
        model.tracks.push({
          id: `track-${model.tracks.length + 1}`,
          name: marker?.name ?? `layer_${auto++}`,
          named: Boolean(marker),
          span: { start: slotStart, end: statement.end },
          expression: { start: body.expression.start, end: body.expression.end },
          origin: 'dollar',
          muted: label.startsWith('_'),
        });
      } else {
        namedLabels++;
      }
    } else if (statement.type === 'ExpressionStatement') {
      // Setup calls such as `samples({...})` or `await samples(...)` are not patterns.
      if (!isSetupCall(statement.expression)) expressions.push(statement.expression);
    } else if (statement.type !== 'EmptyStatement') {
      otherStatements++;
    }
    previousEnd = statement.end;
  }

  if (model.tracks.length > 0) {
    if (expressions.length === 0 && otherStatements === 0 && namedLabels === 0) {
      model.shape = 'tracks';
      model.trackForm = 'dollar';
    } else {
      model.mixedForms = expressions.length > 0;
      model.tracks = [];
    }
    return model;
  }
  if (expressions.length > 1) model.danglingExpressions = expressions.map(expression => ({ start: expression.start, end: expression.end }));
  if (namedLabels > 0 || otherStatements > 0 || expressions.length !== 1) return model;

  const root = expressions[0];
  const arrangement = sectionArrangement(root, comments);
  if (arrangement) {
    buildSections(code, comments, model, arrangement, bindingInits);
    return model;
  }
  const stack = namedCall(root, 'stack');
  if (stack) {
    model.tracks = stackTracks(comments, stack, 0);
    if (!model.tracks.length) return model;
    model.shape = 'tracks';
    model.trackForm = 'stack';
    if (root.end > stack.end) model.globalChain = { start: stack.end, end: root.end };
    model.trackContainer = { start: root.start, end: root.end };
    return model;
  }
  model.shape = 'single';
  model.tracks = [{
    id: 'track-1', name: 'layer_0', named: false,
    span: { start: root.start, end: root.end }, expression: { start: root.start, end: root.end },
    origin: 'expression', muted: false,
  }];
  return model;
}

interface Arrangement { arrange: CallExpression; beds: CallExpression | undefined }

/**
 * `arrange(...)`, or `stack(arrange(...), bed...)` with the arrangement as a
 * direct argument. A stack argument with an `@layer` marker is always a track,
 * so a track that uses `arrange` inside keeps its stack in the track view.
 */
function sectionArrangement(root: Expression, comments: Comment[]): Arrangement | undefined {
  const direct = namedCall(root, 'arrange');
  if (direct) return { arrange: direct, beds: undefined };
  const stack = namedCall(root, 'stack');
  if (!stack) return undefined;
  const inner: CallExpression[] = [];
  let cursor = stack.callee.end;
  for (const arg of stack.arguments) {
    if (arg.type === 'SpreadElement') return undefined;
    const arrangement = namedCall(arg, 'arrange');
    if (arrangement && !markerBetween(comments, cursor, arg.start)) inner.push(arrangement);
    cursor = arg.end;
  }
  return inner.length === 1 ? { arrange: inner[0], beds: stack } : undefined;
}

function buildSections(
  code: string,
  comments: Comment[],
  model: ScoreModel,
  { arrange, beds }: Arrangement,
  bindingInits: Map<string, Expression>,
) {
  const trackOrder: ScoreTrack[] = [];
  const seen = new Set<string>();
  const addTracks = (tracks: ScoreTrack[]) => {
    for (const track of tracks) {
      model.trackOccurrences.push({ name: track.name, expression: track.expression });
      if (seen.has(track.name)) continue;
      seen.add(track.name);
      trackOrder.push({ ...track, id: `track-${trackOrder.length + 1}` });
    }
  };

  let startCycle = 0;
  for (const entry of arrange.arguments) {
    if (entry.type !== 'ArrayExpression' || entry.elements.length !== 2) return;
    const [duration, pattern] = entry.elements;
    if (!duration || duration.type === 'SpreadElement' || !pattern || pattern.type === 'SpreadElement') return;
    const cycles = evalArithmetic(code.slice(duration.start, duration.end));
    if (cycles === null || cycles <= 0) return;
    const name = pattern.type === 'Identifier' ? pattern.name : undefined;
    const body = name ? bindingInits.get(name) : pattern;
    const stack = body ? namedCall(body, 'stack') : undefined;
    const tracks = stack ? stackTracks(comments, stack, trackOrder.length) : [];
    addTracks(tracks);
    if (name) {
      const binding = model.bindings.find(candidate => candidate.name === name);
      if (binding) binding.role = 'section';
    }
    model.sections.push({
      id: `section-${model.sections.length + 1}`,
      name,
      cycles,
      startCycle,
      span: { start: entry.start, end: entry.end },
      trackNames: tracks.map(track => track.name),
    });
    startCycle += cycles;
  }

  // Tracks that run under the whole arrangement: `stack(arrange(...), pad)`.
  if (beds) addTracks(stackTracks(comments, beds, trackOrder.length, arg => arg.start === arrange.start));
  model.tracks = trackOrder;
  model.totalCycles = startCycle;
  model.shape = 'sections';
}

/** Track expressions to instrument: every occurrence in sections, else each track once. */
export function trackExpressions(model: ScoreModel): { name: string; expression: Span }[] {
  return model.shape === 'sections' ? model.trackOccurrences : model.tracks;
}

/** The node text of a span. */
export const spanText = (code: string, span: Span | Node) => code.slice(span.start, span.end);

export type TrackViewIssue =
  | { kind: 'mixed-forms' }
  | { kind: 'dangling-expressions'; lines: number[] }
  | { kind: 'repl-call'; name: string; line: number }
  | { kind: 'line-continuation'; track: string; line: number };

const lineOf = (code: string, offset: number) => code.slice(0, offset).split('\n').length;

/**
 * Structural problems in track-view code that Strudel would not report, or
 * that this app cannot yet handle (plan §3.5): `$:` mixed with a top-level
 * expression; several bare top-level patterns, of which only the last plays;
 * `all`/`each`/`hush` (unverified here, and `hush` clears every
 * registered track); and a `$:` track whose later line starts with `(`, `[`
 * or a backtick, which JavaScript silently joins onto the track before it.
 */
export function trackViewIssues(code: string, model = analyzeScore(code)): TrackViewIssue[] {
  const issues: TrackViewIssue[] = [];
  if (model.mixedForms) issues.push({ kind: 'mixed-forms' });
  if (model.danglingExpressions) {
    issues.push({ kind: 'dangling-expressions', lines: model.danglingExpressions.map(span => lineOf(code, span.start)) });
  }
  for (const call of model.replCalls) issues.push({ kind: 'repl-call', name: call.name, line: lineOf(code, call.span.start) });
  if (model.trackForm === 'dollar') {
    for (const track of model.tracks) {
      const text = code.slice(track.expression.start, track.expression.end);
      let offset = track.expression.start;
      for (const [index, line] of text.split('\n').entries()) {
        if (index > 0 && /^\s*[([`]/.test(line)) {
          issues.push({ kind: 'line-continuation', track: track.name, line: lineOf(code, offset) });
          break;
        }
        offset += line.length + 1;
      }
    }
  }
  return issues;
}
