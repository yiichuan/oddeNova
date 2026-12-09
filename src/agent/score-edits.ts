// Targeted score edits. Session sends only the source it changes (layers,
// sections, new layers, removals, shared definitions or the tempo) and this
// module splices it into the score, so every layer it does not name keeps its
// exact source instead of being retyped by the model.

import { parse } from 'acorn';
import { isTempoNumber, scoreLayout, type ScoreLayout, type Span } from './score-layout';
import { headerBpm, parseScore } from './parser';

export interface ScoreEdits {
  /** Replacements for whole layers: marker, comment and pattern. */
  layers?: { id: string; code: string }[];
  /** Replacements for the pattern of an `arrange` section; its duration stays. */
  sections?: { id: string; code: string }[];
  /** New layers appended after the existing ones. */
  addLayers?: string[];
  /** Layer IDs to delete. */
  removeLayers?: string[];
  /** New shared `let`/`const`/function declarations placed before the layers. */
  definitions?: string;
  /** New tempo argument, such as `90/240`. */
  tempo?: string;
}

export type EditResult = { ok: true; code: string; changed: string[] } | { ok: false; error: string };

const fail = (error: string): EditResult => ({ ok: false, error });

/** Strips the block's shared indentation and surrounding blank lines. */
function normalizeBlock(code: string): string {
  const lines = code.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  const indent = Math.min(...lines.filter(line => line.trim()).map(line => line.match(/^[ \t]*/)![0].length));
  return lines.map(line => line.slice(Math.min(indent, line.match(/^[ \t]*/)![0].length)).trimEnd()).join('\n');
}

/** The indentation of the line holding `index`. */
function indentAt(code: string, index: number): string {
  const lineStart = code.lastIndexOf('\n', index - 1) + 1;
  return code.slice(lineStart).match(/^[ \t]*/)![0];
}

/** Places a block at a position whose line has `indent`: continuation lines follow that indentation. */
function indentBlock(block: string, indent: string): string {
  return block.split('\n').map((line, index) => index === 0 || !line ? line : indent + line).join('\n');
}

const MARKER = /\/\*\s*@layer\s+[^*]+?\s*\*\//;

interface Splice extends Span { text: string }

function applySplices(code: string, splices: Splice[]): string | undefined {
  const sorted = [...splices].sort((a, b) => b.start - a.start || b.end - a.end);
  for (let index = 1; index < sorted.length; index++) {
    if (sorted[index].end > sorted[index - 1].start) return;
  }
  return sorted.reduce((result, { start, end, text }) => result.slice(0, start) + text + result.slice(end), code);
}

/**
 * Removal spans for the given layers. A layer takes its separator and the
 * whitespace up to the next layer with it; a run of removed layers at the end
 * takes the separator before it instead, so the commas stay balanced.
 */
function removalSpans(code: string, layout: ScoreLayout, remove: Set<string>): Span[] | string {
  const { layers } = layout;
  const separator = (from: number, to: number) => /^[\s,]*$/.test(code.slice(from, to));
  const unseparated = (id: string) => `Code next to ${id} is not a layer separator, so it cannot be removed on its own; use setCode instead.`;
  let tail = layers.length;
  while (tail > 0 && remove.has(layers[tail - 1].id)) tail--;
  const spans: Span[] = [];
  for (const [index, layer] of layers.entries()) {
    if (!remove.has(layer.id) || index >= tail) continue;
    const next = layers[index + 1];
    if (!separator(layer.end, next.start)) return unseparated(layer.id);
    spans.push({ start: layer.start, end: next.start });
  }
  if (tail < layers.length) {
    for (let index = tail; index < layers.length; index++) {
      if (!separator(layers[index - 1].end, layers[index].start)) return unseparated(layers[index].id);
    }
    spans.push({ start: layers[tail - 1].end, end: layers.at(-1)!.end });
  }
  return spans;
}

function definitionsError(definitions: string): string | undefined {
  try {
    const program = parse(definitions, { ecmaVersion: 'latest', sourceType: 'module' });
    if (!program.body.length) return 'definitions is empty.';
    if (program.body.some(statement => statement.type !== 'VariableDeclaration' && statement.type !== 'FunctionDeclaration')) {
      return 'definitions may only hold new let/const/function declarations; put patterns inside layers.';
    }
  } catch (error) {
    return `definitions does not parse: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Applies Session's targeted edits to a score, addressing layers and sections by their current IDs. */
export function applyScoreEdits(code: string, edits: ScoreEdits): EditResult {
  if (!Object.values(edits).some(value => value !== undefined)) return fail('No edit given.');
  const layout = scoreLayout(code);
  if (!layout.valid) return fail(`The current score does not parse (${layout.error}); write it with setCode instead.`);
  if (!layout.layers.length && !layout.sections.length) return fail('The score has no layers or sections to edit; write it with setCode.');
  const splices: Splice[] = [];
  const changed: string[] = [];

  const checkIds = (ids: string[], kind: 'layer' | 'section') => {
    const known = (kind === 'layer' ? layout.layers : layout.sections).map(slot => slot.id);
    const unknown = ids.filter(id => !known.includes(id));
    if (unknown.length) return `Unknown ${kind} ID ${unknown.join(', ')}; current ${kind}s are ${known.join(', ') || 'none'}.`;
    if (new Set(ids).size !== ids.length) return `Each ${kind} ID may appear once.`;
  };

  if (edits.layers) {
    const error = checkIds(edits.layers.map(edit => edit.id), 'layer');
    if (error) return fail(error);
    for (const edit of edits.layers) {
      const slot = layout.layers.find(layer => layer.id === edit.id)!;
      let block = normalizeBlock(edit.code);
      if (slot.kind === 'arg') block = block.replace(/,\s*$/, '');
      if (!block) return fail(`The code for ${edit.id} is empty; use removeLayers to delete a layer.`);
      // Keep the layer's name when the replacement leaves its marker out.
      const marker = code.slice(slot.start, slot.end).match(MARKER)?.[0];
      if (marker && !MARKER.test(block)) block = marker + '\n' + block;
      splices.push({ start: slot.start, end: slot.end, text: indentBlock(block, indentAt(code, slot.start)) });
      changed.push(slot.label ?? slot.id);
    }
  }

  if (edits.sections) {
    const error = checkIds(edits.sections.map(edit => edit.id), 'section');
    if (error) return fail(error);
    for (const edit of edits.sections) {
      const slot = layout.sections.find(section => section.id === edit.id)!;
      const block = normalizeBlock(edit.code).replace(/,\s*$/, '');
      if (!block) return fail(`The code for ${edit.id} is empty.`);
      splices.push({ start: slot.start, end: slot.end, text: indentBlock(block, indentAt(code, slot.start)) });
      changed.push(slot.label ?? slot.id);
    }
  }

  if (edits.removeLayers) {
    const ids = edits.removeLayers;
    const error = checkIds(ids, 'layer');
    if (error) return fail(error);
    if (!ids.length) return fail('removeLayers needs at least one layer ID.');
    if (!layout.form) return fail('Layers can be removed only from one stack(...) or a $: track list; use setCode instead.');
    if (ids.length >= layout.layers.length) return fail('At least one layer must remain; use setCode to replace the whole score.');
    if (edits.layers?.some(edit => ids.includes(edit.id))) return fail('A layer cannot be both replaced and removed.');
    const spans = removalSpans(code, layout, new Set(ids));
    if (typeof spans === 'string') return fail(spans);
    splices.push(...spans.map(span => ({ ...span, text: '' })));
    changed.push(...layout.layers.filter(layer => ids.includes(layer.id)).map(layer => layer.label ?? layer.id));
  }

  if (edits.addLayers) {
    if (!layout.form) return fail('New layers need one stack(...) or a $: track list holding every layer; use setCode instead.');
    const blocks = edits.addLayers.map(normalizeBlock).filter(Boolean);
    if (!blocks.length) return fail('addLayers needs at least one layer.');
    const last = layout.layers.at(-1)!;
    const indent = layout.form === 'stack' ? indentAt(code, last.start) : '';
    const text = blocks.map(block => layout.form === 'stack'
      ? ',\n\n' + indent + indentBlock(block.replace(/,\s*$/, ''), indent)
      : '\n\n' + block).join('');
    splices.push({ start: last.end, end: last.end, text });
  }

  if (edits.definitions !== undefined) {
    const definitions = normalizeBlock(edits.definitions);
    const error = definitionsError(definitions);
    if (error) return fail(error);
    if (layout.tracksStart === undefined) return fail('This score has no layer to place definitions before.');
    splices.push({ start: layout.tracksStart, end: layout.tracksStart, text: definitions + '\n\n' });
  }

  if (edits.tempo !== undefined) {
    if (layout.tempos.length !== 1) return fail('The score has no single setcps(...) or setcpm(...) call to change.');
    const value = edits.tempo.trim();
    let valid = false;
    try {
      const program = parse(`(${value})`, { ecmaVersion: 'latest' });
      const statement = program.body[0];
      valid = program.body.length === 1 && statement.type === 'ExpressionStatement' && isTempoNumber(statement.expression);
    } catch { /* reported below */ }
    if (!valid) return fail('tempo must be a number or simple arithmetic on numbers, such as 132/240.');
    const [node] = layout.tempos;
    splices.push({ start: node.start, end: node.end, text: value });
    changed.push('tempo');
  }

  const spliced = applySplices(code, splices);
  if (spliced === undefined) return fail('Two edits overlap; edit each layer or section once.');
  const result = edits.tempo !== undefined ? rescaleHeaderBpm(code, spliced) : spliced;

  const after = scoreLayout(result);
  if (!after.valid) return fail(`The edited score does not parse: ${after.error}. Check the code you supplied.`);
  const added = edits.addLayers?.length ?? 0;
  const removed = edits.removeLayers?.length ?? 0;
  const expected = layout.layers.length + added - removed;
  if (after.layers.length !== expected) {
    const shape = layout.layers[0]?.kind === 'track'
      ? 'one `$: pattern` statement, preceded by its /* @layer NAME */ marker and comment'
      : 'one pattern expression, preceded by its /* @layer NAME */ marker and comment, with no separating comma';
    return fail(`Expected ${expected} layers after the edit, found ${after.layers.length}. Each layer's code must be ${shape}.`);
  }
  if (added) changed.push(...after.layers.slice(expected - added).map(layer => layer.label ?? layer.id));
  return { ok: true, code: result, changed };
}

/** Keeps the top comment's BPM in step with a tempo change, so it still counts the score's own beats. */
function rescaleHeaderBpm(before: string, after: string): string {
  const stated = headerBpm(before);
  const from = parseScore(before).cps;
  const to = parseScore(after).cps;
  if (stated === undefined || !from || !to) return after;
  const bpm = Math.round(stated * to / from * 100) / 100;
  return after.replace(/(BPM:\s*)\d+(?:\.\d+)?/i, `$1${bpm}`);
}
