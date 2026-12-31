/**
 * The effect runs of a script being written, as the live preview shows them.
 *
 * While the agent writes, how each layer is played (`.velocity(…)`,
 * `.release(…)`) is shown as its one-line summary from the start, so the
 * notes being written are what the reader watches. A run still being streamed
 * (no closing backtick yet) folds to the end of what has arrived, and its
 * summary grows with it. The notes stay open; the long ones fold when the
 * editor takes over (`code-editor-data-folding.ts`).
 */

import { findDataFolds, type DataFoldKind } from '../../lib/code-data-folds';

export interface PreviewFold {
  /** Row the run starts on; it is drawn as prefix + summary + suffix. */
  head: number;
  /** Row the run ends on; rows after head through this one are not drawn. */
  last: number;
  /** Column of the opening backtick in the head row. */
  prefixEnd: number;
  /** Column just past the closing backtick in the last row. */
  suffixStart: number;
  summary: string;
  kind: DataFoldKind;
}

export function previewEffectFolds(rows: string[], zh: boolean): Map<number, PreviewFold> {
  const starts: number[] = [];
  let offset = 0;
  for (const row of rows) {
    starts.push(offset);
    offset += row.length + 1;
  }
  const lineAt = (position: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= position) low = mid;
      else high = mid - 1;
    }
    return low;
  };

  const folds = new Map<number, PreviewFold>();
  for (const fold of findDataFolds(rows.join('\n'), zh)) {
    if (fold.role !== 'effect') continue;
    const head = lineAt(fold.from);
    const last = fold.closed ? lineAt(fold.to - 1) : rows.length - 1;
    if (last === head) continue;
    folds.set(head, {
      head,
      last,
      prefixEnd: fold.from - starts[head],
      suffixStart: fold.closed ? fold.to - starts[last] : rows[last].length,
      summary: fold.summary,
      kind: fold.kind,
    });
  }
  return folds;
}

/** The part of a highlighted line between two columns. */
export function sliceTokens<T extends { text: string }>(tokens: T[], from: number, to = Infinity): T[] {
  const out: T[] = [];
  let column = 0;
  for (const token of tokens) {
    const start = column;
    const end = column + token.text.length;
    column = end;
    if (end <= from || start >= to) continue;
    const text = token.text.slice(Math.max(0, from - start), Math.min(token.text.length, to - start));
    if (text) out.push({ ...token, text });
  }
  return out;
}
