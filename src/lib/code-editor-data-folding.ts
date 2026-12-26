/**
 * Folds a Strudel script's long data runs into one-line summaries.
 *
 * The text is never changed: what is saved, played, copied and handed to the
 * agent is the script as written. Only the view folds — a collapsed run shows
 * as a summary (`16 bars · 112 notes · D3–D5`), and clicking it opens it.
 * Which runs exist, and what they say, comes from `code-data-folds.ts`.
 *
 * - Default: how it is played (`velocity`, `release`, `gain`…) starts folded;
 *   what is played (`note`, `n`, `s`…) folds once it is long. While the agent
 *   is writing, `LiveCodePreview` shows the effect runs folded and the notes
 *   open, so the long note runs fold at the hand-off to this editor.
 * - The reader's choices are kept by key (`EP.velocity#0`), not by offset, so
 *   they survive the agent replacing the whole script.
 * - A selection that lands inside a folded run — a search hit, a jump to a
 *   position — opens it. Arrow keys step over a folded run as one unit.
 * - An open run has a small control at the end of its first line to fold it
 *   again. Mod-Alt-[ folds every run, Mod-Alt-] opens every run.
 */

import { StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { findDataFolds, type DataFold } from './code-data-folds';
import { isZh, subscribeLanguage } from './language-preferences';

type Mode = 'default' | 'collapsed' | 'expanded';

interface FoldingState {
  folds: DataFold[];
  mode: Mode;
  /** Keys the reader opened, overriding the mode. */
  opened: ReadonlySet<string>;
  /** Keys the reader folded, overriding the mode. */
  closed: ReadonlySet<string>;
  decorations: DecorationSet;
}

const setFold = StateEffect.define<{ key: string; collapsed: boolean }>();
const setAllFolds = StateEffect.define<boolean>();
const refreshLanguage = StateEffect.define<null>();

function isCollapsed(state: Pick<FoldingState, 'mode' | 'opened' | 'closed'>, fold: DataFold): boolean {
  if (state.closed.has(fold.key)) return true;
  if (state.opened.has(fold.key)) return false;
  if (state.mode === 'collapsed') return true;
  if (state.mode === 'expanded') return false;
  return fold.defaultCollapsed;
}

class SummaryWidget extends WidgetType {
  readonly chinese = isZh();
  readonly fold: DataFold;

  constructor(fold: DataFold) {
    super();
    this.fold = fold;
  }

  eq(other: SummaryWidget): boolean {
    return other.chinese === this.chinese && other.fold.key === this.fold.key && other.fold.summary === this.fold.summary;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-data-fold';
    button.dataset.kind = this.fold.kind;
    button.textContent = this.fold.summary;
    button.title = this.chinese ? '展开' : 'Expand';
    button.setAttribute('aria-label', `${button.title} ${this.fold.method}: ${this.fold.summary}`);
    const key = this.fold.key;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      const fold = view.state.field(dataFoldingField).folds.find((f) => f.key === key);
      // The cursor goes to the first note, not after the opening backtick,
      // where it would sit beside the collapse control and take its height.
      view.dispatch({
        effects: setFold.of({ key, collapsed: false }),
        ...(fold ? { selection: { anchor: firstContentOffset(view.state, fold) } } : {}),
      });
      view.focus();
    });
    return button;
  }

  ignoreEvent(): boolean { return true; }
}

class CollapseWidget extends WidgetType {
  readonly chinese = isZh();
  readonly key: string;

  constructor(key: string) {
    super();
    this.key = key;
  }

  eq(other: CollapseWidget): boolean { return other.chinese === this.chinese && other.key === this.key; }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-data-fold-collapse';
    // lucide `arrow-left-to-line`
    button.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5"/><path d="m13 6-6 6 6 6"/><path d="M7 12h14"/></svg>';
    button.title = this.chinese ? '收起' : 'Collapse';
    button.setAttribute('aria-label', button.title);
    const key = this.key;
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', (event) => {
      event.preventDefault();
      const fold = view.state.field(dataFoldingField).folds.find((f) => f.key === key);
      const head = view.state.selection.main.head;
      view.dispatch({
        effects: setFold.of({ key, collapsed: true }),
        // A cursor left inside would reopen the run straight away.
        ...(fold && head > fold.from && head < fold.to ? { selection: { anchor: fold.from } } : {}),
      });
      // Folding is a reading gesture, not an edit: no cursor is left behind.
      view.contentDOM.blur();
    });
    return button;
  }

  ignoreEvent(): boolean { return true; }
}

/** The first non-blank character inside the run, or just past its opening backtick. */
function firstContentOffset(state: EditorState, fold: DataFold): number {
  const body = state.doc.sliceString(fold.from + 1, fold.to - 1);
  const index = body.search(/\S/);
  return fold.from + 1 + (index === -1 ? 0 : index);
}

function buildDecorations(state: Omit<FoldingState, 'decorations'>): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const fold of state.folds) {
    if (isCollapsed(state, fold)) {
      ranges.push(Decoration.replace({ widget: new SummaryWidget(fold) }).range(fold.from, fold.to));
    } else {
      ranges.push(Decoration.widget({ widget: new CollapseWidget(fold.key), side: 1 }).range(fold.from + 1));
    }
  }
  return Decoration.set(ranges, true);
}

/** A literal still missing its closing backtick would swallow the rest of the script. */
function visibleFolds(code: string): DataFold[] {
  return findDataFolds(code, isZh()).filter((fold) => fold.closed);
}

function create(state: EditorState): FoldingState {
  const base = {
    folds: visibleFolds(state.doc.toString()),
    mode: 'default' as Mode,
    opened: new Set<string>(),
    closed: new Set<string>(),
  };
  return { ...base, decorations: buildDecorations(base) };
}

export const dataFoldingField = StateField.define<FoldingState>({
  create,
  update(value, tr) {
    let { folds, mode } = value;
    let opened = value.opened;
    let closed = value.closed;
    let changed = false;

    if (tr.docChanged || tr.effects.some(effect => effect.is(refreshLanguage))) {
      folds = visibleFolds(tr.newDoc.toString());
      changed = true;
    }

    for (const effect of tr.effects) {
      if (effect.is(setAllFolds)) {
        mode = effect.value ? 'collapsed' : 'expanded';
        opened = new Set();
        closed = new Set();
        changed = true;
      } else if (effect.is(setFold)) {
        const { key, collapsed } = effect.value;
        const nextOpened = new Set(opened);
        const nextClosed = new Set(closed);
        (collapsed ? nextClosed : nextOpened).add(key);
        (collapsed ? nextOpened : nextClosed).delete(key);
        opened = nextOpened;
        closed = nextClosed;
        changed = true;
      }
    }

    // A selection placed inside a folded run (search, go-to, a click on an
    // error) opens it, and it stays open after the cursor leaves.
    if (tr.selection) {
      for (const fold of folds) {
        if (!isCollapsed({ mode, opened, closed }, fold)) continue;
        const inside = tr.newSelection.ranges.some((range) =>
          (range.from > fold.from && range.from < fold.to) || (range.to > fold.from && range.to < fold.to));
        if (!inside) continue;
        const nextOpened = new Set(opened);
        nextOpened.add(fold.key);
        const nextClosed = new Set(closed);
        nextClosed.delete(fold.key);
        opened = nextOpened;
        closed = nextClosed;
        changed = true;
      }
    }

    if (!changed) return value;
    const next = { folds, mode, opened, closed };
    return { ...next, decorations: buildDecorations(next) };
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => {
      const value = view.state.field(field);
      const ranges: Range<Decoration>[] = [];
      const iter = value.decorations.iter();
      for (; iter.value; iter.next()) {
        if (iter.from < iter.to) ranges.push(iter.value.range(iter.from, iter.to));
      }
      return Decoration.set(ranges);
    }),
  ],
});

/** Fold (`true`) or open (`false`) every data run, now and in later rewrites. */
export function setAllDataFolds(view: Pick<EditorView, 'dispatch'>, collapsed: boolean): boolean {
  view.dispatch({ effects: setAllFolds.of(collapsed) });
  return true;
}

export const codeEditorDataFolding: Extension = [
  dataFoldingField,
  // Refresh only the decorations. Recreating a view would discard local edits,
  // selections and the user's choice of which runs to keep expanded.
  ViewPlugin.define(view => {
    const unsubscribe = subscribeLanguage(() => view.dispatch({ effects: refreshLanguage.of(null) }));
    return { destroy: unsubscribe };
  }),
  keymap.of([
    { key: 'Mod-Alt-[', run: (view) => setAllDataFolds(view, true) },
    { key: 'Mod-Alt-]', run: (view) => setAllDataFolds(view, false) },
  ]),
];

type EditorViewLike = {
  dispatch: (transaction: { effects: unknown }) => void;
};

export function installCodeEditorDataFolding(editor: EditorViewLike): void {
  editor.dispatch({ effects: StateEffect.appendConfig.of(codeEditorDataFolding) });
}
