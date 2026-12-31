// Locates the editable parts of a Strudel score: layers (stack arguments,
// `$:` tracks or a single pattern), `arrange` sections and the tempo call.

import { parse, type CallExpression, type Expression, type Token } from 'acorn';

/** A source span. Layer slots run from their `@layer` marker or first comment to the end of the pattern. */
export interface Span { start: number; end: number }

export interface LayerSlot extends Span {
  id: string;
  label?: string;
  node: Expression;
  kind: 'arg' | 'track' | 'single';
}

export interface SectionSlot extends Span {
  id: string;
  label?: string;
  node: Expression;
  duration: string;
}

export interface ScoreLayout {
  valid: boolean;
  error?: string;
  layers: LayerSlot[];
  sections: SectionSlot[];
  tempos: Expression[];
  /** Whether new layers can be appended: one stack holding every layer, or `$:` tracks only. */
  form?: 'stack' | 'tracks';
  /** Where new shared definitions go: the start of the first statement that holds a layer. */
  tracksStart?: number;
}

const LAYER_MARKER = /\/\*\s*@layer\s+([^*]+?)\s*\*\//;
const LAYER_MARKER_G = new RegExp(LAYER_MARKER.source, 'g');

function namedCall(expression: Expression, name: string): CallExpression | undefined {
  let current = expression;
  while (current.type === 'CallExpression') {
    if (current.callee.type === 'Identifier' && current.callee.name === name) return current;
    if (current.callee.type !== 'MemberExpression' || current.callee.object.type === 'Super') break;
    current = current.callee.object;
  }
}

const skipSpace = (code: string, index: number) => {
  while (index < code.length && /\s/.test(code[index])) index++;
  return index;
};

export function scoreLayout(code: string): ScoreLayout {
  const layers: LayerSlot[] = [];
  const sections: SectionSlot[] = [];
  const tempos: Expression[] = [];
  const tokens: Token[] = [];
  let program;
  try {
    program = parse(code, { ecmaVersion: 'latest', sourceType: 'module', onToken: tokens });
  } catch (error) {
    return { valid: false, error: error instanceof Error ? error.message : String(error), layers, sections, tempos };
  }

  const scanSections = (node: Expression, label?: string) => {
    const arrangement = namedCall(node, 'arrange');
    if (!arrangement) return;
    for (const [index, arg] of arrangement.arguments.entries()) {
      if (arg.type !== 'ArrayExpression' || arg.elements.length !== 2) continue;
      const [duration, pattern] = arg.elements;
      if (!duration || duration.type !== 'Literal' || typeof duration.value !== 'number'
        || duration.value <= 0 || !pattern || pattern.type === 'SpreadElement') continue;
      sections.push({
        id: 'section-' + (sections.length + 1), node: pattern, start: pattern.start, end: pattern.end,
        label: [label, 'arrange ' + (index + 1)].filter(Boolean).join(' / '),
        duration: code.slice(duration.start, duration.end),
      });
    }
  };

  let stacks = 0;
  let stackArgs = 0;
  let tracks = 0;
  let tracksStart: number | undefined;
  let previousEnd = 0;
  for (const statement of program.body) {
    const gapStart = previousEnd;
    const gap = code.slice(gapStart, statement.start);
    previousEnd = statement.end;
    if (statement.type === 'VariableDeclaration') {
      for (const declaration of statement.declarations) {
        if (declaration.init && declaration.id.type === 'Identifier') scanSections(declaration.init, declaration.id.name);
      }
      continue;
    }
    const body = statement.type === 'LabeledStatement' ? statement.body : statement;
    if (body.type !== 'ExpressionStatement') continue;
    const expression = body.expression;
    if (expression.type === 'CallExpression' && expression.callee.type === 'Identifier'
      && ['setcps', 'setcpm'].includes(expression.callee.name) && expression.arguments.length === 1
      && expression.arguments[0].type !== 'SpreadElement') {
      tempos.push(expression.arguments[0]);
    }

    const mix = namedCall(expression, 'stack');
    if (mix && mix.arguments.length && mix.arguments.every(arg => arg.type !== 'SpreadElement')) {
      stacks++;
      tracksStart ??= statement.start;
      // Each argument owns the source from just after its separator (the
      // opening parenthesis or a comma) to the last token before the next
      // separator, so its marker, comments and grouping parentheses go with it.
      const open = tokens.find(token => token.start >= mix.callee.end && token.type.label === '(');
      let separatorEnd = open?.end ?? mix.callee.end;
      for (const [index, arg] of mix.arguments.entries()) {
        const next = mix.arguments[index + 1];
        const limit = next?.start ?? mix.end - 1;
        const owned = tokens.filter(token => token.start >= arg.end && token.end <= limit);
        const comma = owned.find(token => token.type.label === ',');
        const lastToken = [...owned].reverse().find(token => token.type.label !== ',' && (!comma || token.end <= comma.start));
        const end = Math.max(arg.end, lastToken && lastToken.end <= (comma?.start ?? limit) ? lastToken.end : arg.end);
        const start = skipSpace(code, separatorEnd);
        const label = code.slice(start, arg.start).match(LAYER_MARKER)?.[1] ?? (arg.type === 'Identifier' ? arg.name : undefined);
        layers.push({ id: 'layer-' + (layers.length + 1), label, node: arg, kind: 'arg', start: Math.min(start, arg.start), end });
        scanSections(arg, label);
        separatorEnd = comma?.end ?? end;
        stackArgs++;
      }
    } else if (statement.type === 'LabeledStatement' && /^_?\$/.test(statement.label.name)) {
      const marker = [...gap.matchAll(LAYER_MARKER_G)].at(-1);
      const comment = gap.search(/\/[*/]/);
      const start = marker ? gapStart + marker.index : comment >= 0 ? gapStart + comment : statement.start;
      const label = marker?.[1] ?? statement.label.name;
      layers.push({ id: 'layer-' + (layers.length + 1), label, node: expression, kind: 'track', start, end: statement.end });
      tracksStart ??= start;
      tracks++;
      scanSections(expression, label);
    } else {
      scanSections(expression);
    }
  }
  // An unlabelled standalone pattern is a common single-voice score.
  if (!layers.length && !sections.length) {
    const last = program.body.at(-1);
    if (last?.type === 'ExpressionStatement' && !tempos.some(node => node.start >= last.start)) {
      layers.push({ id: 'layer-1', node: last.expression, kind: 'single', start: last.start, end: last.end });
      tracksStart = last.start;
    }
  }
  const form = stacks === 1 && stackArgs === layers.length ? 'stack'
    : !stacks && tracks > 0 && tracks === layers.length ? 'tracks' : undefined;
  return { valid: true, layers, sections, tempos, form, tracksStart };
}

export function describeEditTargets(code: string, previewLength = 260) {
  const score = scoreLayout(code);
  const describe = ({ id, label, node, ...slot }: LayerSlot | SectionSlot) => ({
    id, label, duration: 'duration' in slot ? slot.duration : undefined,
    preview: code.slice(node.start, node.end).slice(0, previewLength),
  });
  return {
    layers: score.layers.map(describe),
    sections: score.sections.map(describe),
    tempoEditable: score.tempos.length === 1,
    canAddLayers: Boolean(score.form),
    canRemoveLayers: Boolean(score.form) && score.layers.length > 1,
  };
}

function isNumber(node: Expression): boolean {
  if (node.type === 'Literal') return typeof node.value === 'number' && Number.isFinite(node.value);
  return node.type === 'UnaryExpression' && ['+', '-'].includes(node.operator) && isNumber(node.argument);
}

export function isTempoNumber(node: Expression): boolean {
  if (node.type === 'BinaryExpression' && ['+', '-', '*', '/'].includes(node.operator)
    && node.left.type !== 'PrivateIdentifier') return isTempoNumber(node.left) && isTempoNumber(node.right);
  return isNumber(node);
}
