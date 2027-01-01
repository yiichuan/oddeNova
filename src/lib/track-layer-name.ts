// Track-panel display name resolution for top-level `stack(...)` layers.
// Priority: explicit `/* @layer NAME */` marker > direct variable identifier
// in source (exact casing and underscores preserved) > parseScore's original
// positional fallback (`layer_0`, `layer_1`, ...).
//
// Kept strictly outside `parseScore()` so AI editing, persistence, export and
// playback provenance are never affected by track-panel display names.
import { parser } from '@lezer/javascript';
import type { ParsedLayer } from '../agent/parser';

type SyntaxNode = ReturnType<typeof parser.parse>['topNode'];

export interface ResolvedTrackLayerName {
  /** Display name shown in the track panel (list, timeline, mute/solo, ARIA). */
  name: string;
  /** True only when `name` came from an unmarked direct variable reference. */
  fromVariable: boolean;
}

const INVALID_IDENTIFIER_CHARS = /[\s*\p{Cc}\p{Zl}\p{Zp}]/u;

function childrenOf(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

function directStackArgumentVariableNames(
  stackCode: string,
  expectedCount: number,
): (string | undefined)[] | null {
  if (!stackCode || expectedCount <= 0) return null;
  const tree = parser.parse(stackCode);
  let hasError = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) hasError = true;
    },
  });
  if (hasError) return null;

  const statements = childrenOf(tree.topNode).filter(
    node => !['LineComment', 'BlockComment', ';'].includes(node.name),
  );
  if (statements.length !== 1 || statements[0].name !== 'ExpressionStatement') return null;

  const expressions = childrenOf(statements[0]).filter(
    node => !['LineComment', 'BlockComment', ';'].includes(node.name),
  );
  if (expressions.length !== 1 || expressions[0].name !== 'CallExpression') return null;

  const call = expressions[0];
  const callee = call.firstChild;
  if (!callee || callee.name !== 'VariableName' || stackCode.slice(callee.from, callee.to) !== 'stack') {
    return null;
  }

  const argList = call.getChild('ArgList');
  if (!argList) return null;
  const args = childrenOf(argList).filter(
    node => !['(', ')', ',', 'BlockComment', 'LineComment'].includes(node.name),
  );
  if (args.length !== expectedCount || args.some(arg => arg.name === 'Spread')) return null;

  return args.map(arg => {
    if (arg.name !== 'VariableName') return undefined;
    const raw = stackCode.slice(arg.from, arg.to);
    if (!raw || INVALID_IDENTIFIER_CHARS.test(raw)) return undefined;
    return raw;
  });
}

/**
 * Resolve track-panel display names for each layer of a top-level `stack(...)`
 * slice. Never renumbers unmarked anonymous layers: any item that is neither
 * explicitly marked nor a direct variable reference keeps the exact `layer_N`
 * already assigned by `parseScore`.
 */
export function resolveStackLayerNames(
  stackCode: string,
  layers: readonly Pick<ParsedLayer, 'name' | 'markerRange'>[],
): ResolvedTrackLayerName[] {
  const variableNames = directStackArgumentVariableNames(stackCode, layers.length);
  return layers.map((layer, index) => {
    if (layer.markerRange) {
      return { name: layer.name, fromVariable: false };
    }
    const variableName = variableNames?.[index];
    if (variableName) {
      return { name: variableName, fromVariable: true };
    }
    return { name: layer.name, fromVariable: false };
  });
}
