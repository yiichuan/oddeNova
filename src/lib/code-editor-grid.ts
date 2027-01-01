import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { StateEffect, type Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { GridSettings } from '../../shared/session-grid';

export interface GridBinding {
  id: string;
  save: (settings: GridSettings | null) => void;
}

type GridEdit = {
  owner: GridBinding;
  before: GridSettings | null;
  after: GridSettings | null;
};

const change = StateEffect.define<GridEdit>();

export function gridEdit(transaction: Transaction) {
  return transaction.effects.find(effect => effect.is(change))?.value;
}

// CodeMirror records an effect-only transaction without any document change.
// Its native Cmd-Z, the track buttons and the read-only projection share it.
export function gridHistory(active: () => GridBinding | undefined) {
  return [
    invertedEffects.of(transaction => {
      const edit = gridEdit(transaction);
      return edit ? [change.of({ owner: edit.owner, before: edit.after, after: edit.before })] : [];
    }),
    EditorView.updateListener.of(update => {
      for (const tr of update.transactions) {
        const edit = gridEdit(tr);
        if (edit && active() === edit.owner) edit.owner.save(edit.after);
      }
    }),
  ];
}

export function installGridHistory(view: EditorView, active: () => GridBinding | undefined) {
  view.dispatch({ effects: StateEffect.appendConfig.of(gridHistory(active)) });
}

export function gridTransaction(edit: GridEdit) {
  return { effects: change.of(edit), annotations: isolateHistory.of('full') };
}
