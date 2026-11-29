import { parse, type CallExpression, type Expression, type Node, type Token } from 'acorn';

export const editScopes = ['create', 'rewrite', 'add_layers', 'remove_layers', 'layers', 'section', 'parameter', 'tempo'] as const;
export const scopedParameters = ['gain', 'lpf', 'hpf', 'pan', 'room', 'delay', 'attack', 'release'] as const;

export type EditScope =
  | { kind: 'create' | 'rewrite' | 'add_layers' | 'tempo' }
  | { kind: 'layers' | 'remove_layers' | 'section'; targets: string[] }
  | { kind: 'parameter'; targets: string[]; parameter: typeof scopedParameters[number] };

interface Target {
  id: string;
  label?: string;
  node: Expression;
  duration?: string;
}

const codeSlice = (code: string, node: Node) => code.slice(node.start, node.end);

function namedCall(expression: Expression, name: string): CallExpression | undefined {
  let current = expression;
  while (current.type === 'CallExpression') {
    if (current.callee.type === 'Identifier' && current.callee.name === name) return current;
    if (current.callee.type !== 'MemberExpression' || current.callee.object.type === 'Super') break;
    current = current.callee.object;
  }
}

// A `$:` track's slot runs from its `@layer` marker (or its own first comment)
// to the end of its statement, so adding or removing a track moves the marker too.
interface DollarTrack { start: number; end: number }

const LAYER_MARKER_G = /\/\*\s*@layer\s+([^*]+?)\s*\*\//g;

function lastMarker(text: string) {
  return [...text.matchAll(LAYER_MARKER_G)].at(-1);
}

function describeScore(code: string, tokens?: Token[]) {
  const layers: Target[] = [];
  const dollars: DollarTrack[] = [];
  const sections: Target[] = [];
  const tempos: Expression[] = [];
  let stack: CallExpression | undefined;
  let stackCount = 0;
  let program;
  try {
    program = parse(code, { ecmaVersion: 'latest', sourceType: 'module', onToken: tokens });
  } catch (error) {
    return { valid: false, error: error instanceof Error ? error.message : String(error), layers, sections, tempos, stack, dollars };
  }
  let previousEnd = 0;

  const scanSections = (node: Expression, label?: string) => {
    const arrangement = namedCall(node, 'arrange');
    if (!arrangement) return;
    for (const [index, arg] of arrangement.arguments.entries()) {
      if (arg.type !== 'ArrayExpression' || arg.elements.length !== 2) continue;
      const [duration, pattern] = arg.elements;
      if (!duration || duration.type !== 'Literal' || typeof duration.value !== 'number'
        || duration.value <= 0 || !pattern || pattern.type === 'SpreadElement') continue;
      sections.push({
        id: 'section-' + (sections.length + 1), node: pattern,
        label: [label, 'arrange ' + (index + 1)].filter(Boolean).join(' / '),
        duration: codeSlice(code, duration),
      });
    }
  };

  for (const statement of program.body) {
    const gap = code.slice(previousEnd, statement.start);
    const gapStart = previousEnd;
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
    const tempo = expression.type === 'CallExpression' && expression.callee.type === 'Identifier'
      && ['setcps', 'setcpm'].includes(expression.callee.name) && expression.arguments.length === 1
      ? expression.arguments[0] : undefined;
    if (tempo && tempo.type !== 'SpreadElement') tempos.push(tempo);

    const mix = namedCall(expression, 'stack');
    if (mix && mix.arguments.every(arg => arg.type !== 'SpreadElement')) {
      stack = ++stackCount === 1 ? mix : undefined;
      let cursor = mix.callee.end;
      for (const arg of mix.arguments) {
        const comment = code.slice(cursor, arg.start).match(/\/\*\s*@layer\s+([^*]+?)\s*\*\//);
        const label = comment?.[1] ?? (arg.type === 'Identifier' ? arg.name : undefined);
        layers.push({ id: 'layer-' + (layers.length + 1), label, node: arg });
        scanSections(arg, label);
        cursor = arg.end;
      }
    } else if (statement.type === 'LabeledStatement' && /^_?\$/.test(statement.label.name)) {
      const marker = lastMarker(gap);
      const label = marker?.[1] ?? statement.label.name;
      layers.push({ id: 'layer-' + (layers.length + 1), label, node: expression });
      const comment = gap.search(/\/[*/]/);
      dollars.push({ start: marker ? gapStart + marker.index : comment >= 0 ? gapStart + comment : statement.start, end: statement.end });
      scanSections(expression, label);
    } else {
      scanSections(expression);
    }
  }
  // An unlabelled standalone pattern is a common single-voice score.
  if (!layers.length && !sections.length) {
    const last = program.body.at(-1);
    if (last?.type === 'ExpressionStatement' && !tempos.some(node => node.start >= last.start)) {
      layers.push({ id: 'layer-1', node: last.expression });
    }
  }
  return { valid: true, error: undefined, layers, sections, tempos, stack, dollars };
}

/** True when every layer is a `$:` track and there is no top-level stack. */
function isDollarForm(score: ReturnType<typeof describeScore>) {
  return score.valid && !score.stack && score.dollars.length > 0 && score.dollars.length === score.layers.length;
}

export function describeEditTargets(code: string, previewLength = 260) {
  const score = describeScore(code);
  const describe = ({ id, label, duration, node }: Target) => ({
    id, label, duration, preview: codeSlice(code, node).slice(0, previewLength),
  });
  return {
    layers: score.layers.map(describe),
    sections: score.sections.map(describe),
    tempoEditable: score.tempos.length === 1,
    canAddLayers: isDollarForm(score)
      || Boolean(score.stack?.arguments.length && score.stack.arguments.length === score.layers.length),
    canRemoveLayers: isDollarForm(score) ? score.dollars.length > 1
      : Boolean(score.stack && score.stack.arguments.length > 1 && score.stack.arguments.length === score.layers.length),
  };
}

function stackSource(code: string, score: ReturnType<typeof describeScore>, tokens: Token[]) {
  const stack = score.stack;
  if (!stack || !stack.arguments.length || stack.arguments.length !== score.layers.length) return;
  const open = tokens.find(token => token.start >= stack.callee.end && token.type.label === '(');
  const close = tokens.find(token => token.end === stack.end && token.type.label === ')');
  if (!open || !close || open.end > close.start) return;
  const lastToken = tokens.findLast(token => token.start < close.start && token.end <= close.start);
  if (!lastToken) return;

  // Split on separators between AST arguments. Commas in strings, nested
  // expressions and comments cannot split a layer. Keep its full source,
  // including comments and grouping parentheses outside the AST node span.
  let cursor = open.end;
  const args: string[] = [];
  const commas = tokens.filter(token => token.type.label === ',' && token.start >= open.end && token.end <= close.start);
  let commaIndex = 0;
  let trailing = false;
  for (const [index, arg] of stack.arguments.entries()) {
    const next = stack.arguments[index + 1];
    while (commas[commaIndex] && commas[commaIndex].start < arg.end) commaIndex++;
    const comma = commas[commaIndex];
    const separator = comma && comma.end <= (next?.start ?? close.start) ? comma : undefined;
    if (next && !separator) return;
    args.push(code.slice(cursor, separator?.start ?? lastToken.end));
    cursor = separator?.end ?? lastToken.end;
    trailing = !next && Boolean(separator);
    if (separator) commaIndex++;
  }
  return { prefix: code.slice(0, open.end), suffix: code.slice(close.start), args, trailing, tail: code.slice(cursor, close.start) };
}

/** A scope check's outcome. A rejection says what to restore, so the model can repair the candidate. */
export type ScopeVerdict = { ok: true } | { ok: false; reason: string };

const accept: ScopeVerdict = { ok: true };
const reject = (...parts: (string | undefined)[]): ScopeVerdict => ({ ok: false, reason: parts.filter(Boolean).join(' ') });

const clip = (text: string, length = 120) => text.length > length ? text.slice(0, length) + '…' : text;

/**
 * Points at the first character where the candidate's `after` text departs from
 * the baseline's `before` text. `base` is the offset of `before` in `source`,
 * so the line number refers to the baseline.
 */
function difference(before: string, after: string, base = 0, source = before) {
  let index = 0;
  while (index < before.length && index < after.length && before[index] === after[index]) index++;
  if (index === before.length && index === after.length) return undefined;
  const line = source.slice(0, base + index).split('\n').length;
  const lineAt = (text: string) => {
    const start = text.lastIndexOf('\n', index - 1) + 1;
    const end = text.indexOf('\n', index);
    return text.slice(start, end < 0 ? text.length : end).trim();
  };
  const expected = index < before.length ? JSON.stringify(clip(lineAt(before))) : '(nothing more)';
  const found = index < after.length ? JSON.stringify(clip(lineAt(after))) : '(nothing)';
  return `First difference near baseline line ${line}: expected ${expected}, found ${found}.`;
}

const layerName = (layer: Target | undefined, index: number) =>
  layer?.label ? `${layer.id} (${layer.label})` : layer?.id ?? `layer-${index + 1}`;

function removeLayersValidator(original: string, targets: string[]): (candidate: string) => ScopeVerdict {
  const tokens: Token[] = [];
  const score = describeScore(original, tokens);
  const before = stackSource(original, score, tokens);
  const ids = new Set(targets);
  const invalid = (reason: string) => () => reject('remove_layers cannot apply to this score:', reason);
  if (!before) return invalid('it has no single supported stack(...).');
  if (!ids.size || ids.size !== targets.length) return invalid('the target IDs are empty or repeated.');
  if (ids.size >= before.args.length) return invalid('at least one layer must remain.');
  const retained = score.layers.flatMap(({ id }, index) => ids.has(id) ? [] : [index]);
  if (before.args.length - retained.length !== ids.size) return invalid('some target IDs do not exist.');
  const removedNames = score.layers.filter(({ id }) => ids.has(id)).map(layerName).join(', ');

  return candidate => {
    const tokens: Token[] = [];
    const parsed = describeScore(candidate, tokens);
    if (!parsed.valid) return reject('The candidate does not parse:', parsed.error);
    const after = stackSource(candidate, parsed, tokens);
    if (!after) return reject('Keep the remaining layers as plain arguments of the single existing stack(...).');
    if (after.args.length !== retained.length) {
      return reject(`Remove exactly ${removedNames}: expected ${retained.length} remaining stack layers, found ${after.args.length}.`);
    }
    if (before.prefix !== after.prefix) {
      return reject('Code before the stack (header, tempo, shared definitions) changed; restore it.', difference(before.prefix, after.prefix));
    }
    if (before.suffix !== after.suffix) {
      return reject('Code after the stack\'s closing parenthesis changed; restore it.',
        difference(before.suffix, after.suffix, original.length - before.suffix.length, original));
    }
    const removedLast = retained.at(-1) !== before.args.length - 1;
    if (removedLast ? before.tail.trim() !== after.tail.trim() : before.trailing !== after.trailing || before.tail !== after.tail) {
      return reject('The comments or trailing comma after the last stack layer changed; restore them.');
    }

    for (const [newIndex, oldIndex] of retained.entries()) {
      const trimBefore = (retained[newIndex - 1] ?? -1) !== oldIndex - 1;
      const trimAfter = (retained[newIndex + 1] ?? before.args.length) !== oldIndex + 1;
      const atSeam = (text: string) => {
        if (trimBefore) text = text.trimStart();
        return trimAfter ? text.trimEnd() : text;
      };
      const kept = atSeam(before.args[oldIndex]);
      const found = atSeam(after.args[newIndex]);
      if (kept !== found) {
        return reject(`Remaining layer ${layerName(score.layers[oldIndex], oldIndex)} changed; keep it identical and remove only ${removedNames}.`,
          difference(kept, found, original.indexOf(kept), original));
      }
    }
    return accept;
  };
}

// Blank lines between `$:` tracks are layout, not music.
const withoutBlankLines = (text: string) => text.replace(/\n[ \t]*(?=\n)/g, '').trim();

function removeDollarTracksValidator(original: string, targets: string[]): (candidate: string) => ScopeVerdict {
  const score = describeScore(original);
  const ids = new Set(targets);
  const removed = score.layers.flatMap(({ id }, index) => ids.has(id) ? [score.dollars[index]] : []);
  if (!ids.size || removed.length !== ids.size || ids.size >= score.dollars.length) {
    return () => reject('remove_layers cannot apply: the target IDs are invalid or no track would remain.');
  }
  const removedNames = score.layers.filter(({ id }) => ids.has(id)).map(layerName).join(', ');
  let expected = '';
  let cursor = 0;
  for (const slot of removed) {
    expected += original.slice(cursor, slot.start);
    cursor = slot.end;
  }
  expected = withoutBlankLines(expected + original.slice(cursor));
  return candidate => {
    const found = withoutBlankLines(candidate);
    return found === expected ? accept : reject(
      `Remove only the $: tracks ${removedNames}, with their @layer markers and comments; keep everything else identical.`,
      difference(expected, found),
    );
  };
}

// New `$:` tracks go after the last existing one; everything up to it, and
// whatever followed it (usually nothing), stays as it was.
function addDollarTracksValidator(original: string, before: ReturnType<typeof describeScore>): (candidate: string) => ScopeVerdict {
  const lastEnd = before.dollars[before.dollars.length - 1].end;
  const head = original.slice(0, lastEnd);
  const tail = original.slice(lastEnd).trim();
  return candidate => {
    if (!candidate.startsWith(head)) {
      return reject('Everything up to and including the last existing $: track must stay unchanged; add new tracks only after it.',
        difference(head, candidate.slice(0, head.length + 200)));
    }
    if (!candidate.trimEnd().endsWith(tail)) return reject('Code after the last existing $: track changed; keep it after the new tracks.');
    const after = describeScore(candidate);
    if (!after.valid) return reject('The candidate does not parse:', after.error);
    if (!isDollarForm(after)) return reject('Keep the score in $: form: write each new layer as its own $: track, not inside stack(...).');
    if (after.dollars.length <= before.dollars.length) return reject('Append at least one new $: track after the last existing one.');
    return after.dollars.slice(0, before.dollars.length).every((slot, index) => slot.end === before.dollars[index].end)
      ? accept : reject('An existing $: track changed; keep every existing track identical.');
  };
}

function addStackLayers(original: string, candidate: string, before: ReturnType<typeof describeScore>, after: ReturnType<typeof describeScore>): ScopeVerdict {
  const oldArgs = before.stack?.arguments;
  if (!oldArgs?.length || before.layers.length !== oldArgs.length) {
    return reject('add_layers cannot apply: the current score has no single stack(...) holding every layer.');
  }
  const newArgs = after.stack?.arguments;
  if (!newArgs) {
    return reject('Keep exactly one top-level stack(...) and add the new layers as its arguments;',
      'do not add a second stack, move layers out of it, or write new layers as separate $: statements.');
  }
  if (after.layers.length !== newArgs.length) {
    return reject(`Found ${after.layers.length - newArgs.length} layer(s) outside the stack; add every new layer as a stack argument.`);
  }
  if (newArgs.length <= oldArgs.length) {
    return reject(`Append at least one new layer after the last existing one inside stack(...) (baseline has ${oldArgs.length}, candidate has ${newArgs.length}).`);
  }
  const stackStart = before.stack!.start;
  const oldEnd = oldArgs[oldArgs.length - 1].end;
  if (candidate.slice(0, oldEnd) !== original.slice(0, oldEnd)) {
    const changed = difference(original.slice(0, oldEnd), candidate.slice(0, oldEnd), 0, original)!;
    let index = 0;
    while (original[index] === candidate[index]) index++;
    const layerIndex = oldArgs.findIndex(arg => index < arg.end);
    const where = index < stackStart
      ? 'Code before the stack (header comment, tempo, shared let/const) changed; restore it exactly and put any helpers inside the new layers.'
      : `Existing layer ${layerName(before.layers[layerIndex], layerIndex)} changed; keep every existing layer and its comments byte-for-byte.`;
    return reject(where, changed);
  }
  const moved = oldArgs.findIndex((arg, index) => newArgs[index].start !== arg.start || newArgs[index].end !== arg.end);
  if (moved >= 0) {
    return reject(`Existing layer ${layerName(before.layers[moved], moved)} changed: it was extended or merged with new code.`,
      'End it exactly where the baseline ends it, then add a comma and the new layers.');
  }
  const oldTail = original.slice(oldEnd);
  const newTail = candidate.slice(newArgs[newArgs.length - 1].end);
  if (newTail !== oldTail) {
    return reject(`The code after the last layer must stay exactly ${JSON.stringify(clip(oldTail.trim() || ')'))}`,
      '(the closing parenthesis plus any chained methods or later statements).',
      difference(oldTail, newTail, oldEnd, original));
  }
  return accept;
}

function outsideParts(code: string, ranges: Node[]): { text: string; start: number }[] {
  let cursor = 0;
  return [...ranges].sort((a, b) => a.start - b.start).map(node => {
    const part = { text: code.slice(cursor, node.start), start: cursor };
    cursor = node.end;
    return part;
  }).concat({ text: code.slice(cursor), start: cursor });
}

/** The first protected region that differs between the scores, or undefined when all match. */
function changedOutside(original: string, before: Node[], candidate: string, after: Node[]) {
  const previous = outsideParts(original, before);
  const next = outsideParts(candidate, after);
  for (const [index, part] of previous.entries()) {
    if (part.text !== next[index]?.text) return difference(part.text, next[index]?.text ?? '', part.start, original) ?? '';
  }
}

function isNumber(node: Expression): boolean {
  if (node.type === 'Literal') return typeof node.value === 'number' && Number.isFinite(node.value);
  return node.type === 'UnaryExpression' && ['+', '-'].includes(node.operator) && isNumber(node.argument);
}

function tempoNumber(node: Expression): boolean {
  if (node.type === 'BinaryExpression' && ['+', '-', '*', '/'].includes(node.operator)
    && node.left.type !== 'PrivateIdentifier') return tempoNumber(node.left) && tempoNumber(node.right);
  return isNumber(node);
}

function withoutParameter(code: string, node: Expression, name: string, candidate: boolean) {
  const matching: Node[] = [];
  let current = node;
  while (current.type === 'CallExpression' && current.callee.type === 'MemberExpression'
    && current.callee.object.type !== 'Super') {
    const { object, computed, property } = current.callee;
    if (!computed && property.type === 'Identifier' && property.name === name) {
      const arg = current.arguments[0];
      if (current.optional || current.callee.optional || current.arguments.length !== 1
        || !arg || arg.type === 'SpreadElement' || (candidate && !isNumber(arg))) return null;
      // Drop just this method suffix, keeping its receiver and the rest of the chain.
      matching.push({ type: 'parameter', start: object.end, end: current.end });
    }
    current = object;
  }
  if (matching.length > 1) return null;
  const edit = matching[0];
  return edit
    ? { source: code.slice(node.start, edit.start) + code.slice(edit.end, node.end), offset: edit.start - node.start }
    : { source: codeSlice(code, node), offset: undefined };
}

// Whitespace after the last statement is layout, not music: a candidate that
// only adds or drops a final newline must not read as an out-of-scope edit.
export function createScopeChecker(scope: EditScope, original: string): (candidate: string) => ScopeVerdict {
  const check = scopeChecker(scope, original.trimEnd());
  return candidate => check(candidate.trimEnd());
}

export function createScopeValidator(scope: EditScope, original: string): (candidate: string) => boolean {
  const check = createScopeChecker(scope, original);
  return candidate => check(candidate).ok;
}

function scopeChecker(scope: EditScope, original: string): (candidate: string) => ScopeVerdict {
  if (scope.kind === 'create') {
    return () => original.trim() ? reject('create applies only to an empty score; this session already has code.') : accept;
  }
  if (scope.kind === 'rewrite') return () => original.trim() ? accept : reject('rewrite needs an existing score.');
  const before = describeScore(original);
  if (scope.kind === 'remove_layers') {
    return isDollarForm(before) ? removeDollarTracksValidator(original, scope.targets) : removeLayersValidator(original, scope.targets);
  }
  if (scope.kind === 'add_layers' && isDollarForm(before)) return addDollarTracksValidator(original, before);
  return candidate => {
    const after = describeScore(candidate);
    if (!before.valid) return reject('The current score does not parse, so no scoped edit can be checked.');
    if (!after.valid) return reject('The candidate does not parse:', after.error);
    if (scope.kind === 'add_layers') return addStackLayers(original, candidate, before, after);
    if (scope.kind === 'tempo') {
      if (before.tempos.length !== 1) return reject('tempo cannot apply: the current score has no single setcps/setcpm call.');
      if (after.tempos.length !== 1) return reject(`Keep exactly one setcps(...) or setcpm(...) call (found ${after.tempos.length}).`);
      if (!tempoNumber(after.tempos[0])) return reject('The tempo argument must be a number or simple arithmetic on numbers, such as 132/240.');
      const changed = changedOutside(original, before.tempos, candidate, after.tempos);
      return changed === undefined ? accept : reject('Only the tempo argument may change; restore the rest of the score.', changed);
    }
    if (!('targets' in scope)) return reject(`Unsupported scope ${scope.kind}.`);
    const noun = scope.kind === 'section' ? 'section' : 'layer';
    const previous = scope.kind === 'section' ? before.sections : before.layers;
    const next = scope.kind === 'section' ? after.sections : after.layers;
    if (previous.length !== next.length) {
      return reject(`The ${noun} count changed from ${previous.length} to ${next.length};`,
        `this scope edits the targeted ${noun}s in place without adding, removing or merging any.`);
    }
    const ids = new Set(scope.targets);
    const oldTargets = previous.filter(target => ids.has(target.id));
    const newTargets = next.filter(target => ids.has(target.id));
    if (!ids.size || oldTargets.length !== ids.size || newTargets.length !== ids.size) {
      return reject(`The targets ${scope.targets.join(', ')} do not all exist in the score.`);
    }
    const targetNames = oldTargets.map((target, index) => layerName(target, index)).join(', ');
    const changed = changedOutside(original, oldTargets.map(t => t.node), candidate, newTargets.map(t => t.node));
    if (changed !== undefined) {
      return reject(`Code outside ${targetNames} changed; only the targeted ${noun}${oldTargets.length > 1 ? 's' : ''} may change.`,
        scope.kind === 'section' ? 'Keep each section\'s duration too.' : undefined, changed);
    }
    if (scope.kind !== 'parameter') return accept;
    for (const [index, target] of oldTargets.entries()) {
      const previous = withoutParameter(original, target.node, scope.parameter, false);
      const next = withoutParameter(candidate, newTargets[index].node, scope.parameter, true);
      const name = layerName(target, index);
      if (!next) return reject(`In ${name}, use a single .${scope.parameter}(<number>) call with a plain numeric argument.`);
      if (!previous || previous.source !== next.source
        || (previous.offset !== undefined && next.offset !== undefined && previous.offset !== next.offset)) {
        return reject(`In ${name}, only the .${scope.parameter}(...) value may change; the rest of the layer changed or the call moved.`);
      }
    }
    return accept;
  };
}
