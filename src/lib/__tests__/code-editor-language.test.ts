// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { EditorView } from '@codemirror/view';
import { history, undo } from '@codemirror/commands';
import { codeEditorDataFolding, dataFoldingField, setAllDataFolds } from '../code-editor-data-folding';
import { setLanguagePreference } from '../language-preferences';

it('translates existing editor widgets without changing document, selection, fold choices or undo history', () => {
  setLanguagePreference('en');
  const doc = 'note(`\nc3 e3\ng3 e3\n`).slow(4)';
  const view = new EditorView({ parent: document.body, doc, extensions: [history(), codeEditorDataFolding] });
  try {
    view.dispatch({ changes: { from: 0, insert: '// edited\n' }, selection: { anchor: 2 } });
    setAllDataFolds(view, true);
    const folded = () => view.dom.querySelector<HTMLButtonElement>('.cm-data-fold')!;
    expect(folded().title).toBe('Expand');
    expect(folded().textContent).toContain('bars');
    setLanguagePreference('zh');
    expect(view.state.field(dataFoldingField).folds[0].summary).toContain('小节');
    expect(folded().title).toBe('展开');
    expect(folded().textContent).toContain('小节');
    setAllDataFolds(view, false);
    setLanguagePreference('en');
    expect(view.dom.querySelector('.cm-data-fold-collapse')?.getAttribute('aria-label')).toBe('Collapse');
    expect(view.state.doc.toString()).toBe('// edited\n' + doc);
    expect(view.state.selection.main.head).toBe(2);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
  } finally {
    view.destroy();
    setLanguagePreference('system');
  }
});
