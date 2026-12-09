import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { findDataFolds } from '../code-data-folds';
import { dataFoldingField } from '../code-editor-data-folding';

const PIECE = `setcpm(19.5)
stack(
  /* @layer EP */
  note(\`
    [D3,F3,G3,Bb4]@8  ~@2 [D3,F3,G3,Bb4]@3
    ~@2 [Bb3,D3,F3,Ab4]@3 ~
  \`).slow(16)
    .velocity(\`
    0.64@8  0@2 0.58@3
    0@2 0.77@3 0
  \`.slow(16))
    .s("gm_epiano1:1")
    .gain(0.78),

  /* @layer HOOK */
  note(\`
    ~@2 G4@2 F4@4
    Eb4@2 ~
  \`).slow(8)
    .pan(\`
    0 0.5
    1
  \`),
  s("bd sd")
)`;

describe('findDataFolds', () => {
  const folds = findDataFolds(PIECE);

  it('finds multi-line template literals passed to calls, keyed by layer and method', () => {
    expect(folds.map((f) => f.key)).toEqual(['EP.note#0', 'EP.velocity#0', 'HOOK.note#0', 'HOOK.pan#0']);
    for (const fold of folds) {
      expect(PIECE[fold.from]).toBe('`');
      expect(PIECE[fold.to - 1]).toBe('`');
    }
  });

  it('folds effect runs by default and keeps short note runs open', () => {
    expect(folds.map((f) => f.role)).toEqual(['content', 'effect', 'content', 'effect']);
    expect(folds.map((f) => f.defaultCollapsed)).toEqual([false, true, false, true]);
  });

  it('folds a content run once it is long in rows or in events', () => {
    const rows = Array.from({ length: 6 }, () => '    c3 e3').join('\n');
    expect(findDataFolds(`note(\`\n${rows}\n\`)`)[0].defaultCollapsed).toBe(true);
    const dense = Array.from({ length: 48 }, () => 'c3').join(' ');
    expect(findDataFolds(`note(\`\n${dense}\n\`)`)[0].defaultCollapsed).toBe(true);
    expect(findDataFolds('note(`\nc3 e3 g3\nb3\n`)')[0].defaultCollapsed).toBe(false);
  });

  it('marks a literal still being written as not closed', () => {
    const [fold] = findDataFolds('note(`c3\n`)\n  .velocity(`\n  0.5 0.6\n  0.7');
    expect(fold.closed).toBe(true);
    const [, open] = findDataFolds('note(`c3\n`)\n  .velocity(`\n  0.5 0.6\n  0.7');
    expect(open).toMatchObject({ method: 'velocity', closed: false, summary: '2 lines · 0.5–0.7' });
  });

  it('summarizes notes with bars, count and range', () => {
    expect(folds[0].kind).toBe('notes');
    expect(folds[0].summary).toBe('16 bars · 12 notes · D3–Bb4');
    expect(findDataFolds(PIECE, true)[0].summary).toBe('16 小节 · 12 个音 · D3–Bb4');
  });

  it('ranges velocities without the zeros that stand for silence, but keeps a zero pan', () => {
    expect(folds[1]).toMatchObject({ kind: 'values', summary: '16 bars · 0.58–0.77' });
    expect(folds[3]).toMatchObject({ kind: 'values', summary: '2 lines · 0–1' });
  });

  it('ignores single-line strings, backticks in comments and template literals not passed to a call', () => {
    const code = '// `\nconst x = `a\nb`;\nnote(`c3 e3`)\n/* `x\ny` */ s("bd\\"")';
    expect(findDataFolds(code)).toEqual([]);
  });
});

describe('dataFoldingField', () => {
  const make = () => EditorState.create({ doc: PIECE, extensions: [dataFoldingField] });
  const collapsedKeys = (state: EditorState) => {
    const keys: number[] = [];
    const iter = state.field(dataFoldingField).decorations.iter();
    for (; iter.value; iter.next()) if (iter.from < iter.to) keys.push(iter.from);
    return keys;
  };

  it('never folds a literal that is still open', () => {
    const state = EditorState.create({ doc: 'note(`c3\n`)\n  .velocity(`\n  0.5\n', extensions: [dataFoldingField] });
    expect(state.field(dataFoldingField).folds.map((f) => f.method)).toEqual(['note']);
  });

  it('collapses the default-folded runs', () => {
    const state = make();
    const folds = state.field(dataFoldingField).folds;
    expect(collapsedKeys(state)).toEqual([folds[1].from, folds[3].from]);
  });

  it('opens a folded run when the selection lands inside it, and keeps it open across a full rewrite', () => {
    let state = make();
    const velocity = state.field(dataFoldingField).folds[1];
    state = state.update({ selection: { anchor: velocity.from + 3 } }).state;
    expect(collapsedKeys(state)).not.toContain(velocity.from);

    // The agent replaces the whole script, with the velocity run moved.
    const rewritten = `// new header\n${PIECE}`;
    state = state.update({ changes: { from: 0, to: state.doc.length, insert: rewritten } }).state;
    const moved = state.field(dataFoldingField).folds.find((f) => f.key === 'EP.velocity#0')!;
    expect(moved.from).toBe(velocity.from + '// new header\n'.length);
    expect(collapsedKeys(state)).not.toContain(moved.from);
    const pan = state.field(dataFoldingField).folds.find((f) => f.key === 'HOOK.pan#0')!;
    expect(collapsedKeys(state)).toContain(pan.from);
  });
});
