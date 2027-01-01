// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { gridHistory, type GridBinding } from '../../lib/code-editor-grid';
import type { GridSettings } from '../../../shared/session-grid';
import { history, redoDepth, undoDepth, undo } from '@codemirror/commands';
import { musicMap } from '../../lib/track-music';
import { StrudelService } from '../strudel';
import theme from '../../../themes/beta-1.0/theme.en.strudel.js?raw';

function fixture(playing = false) {
  const service = new StrudelService();
  const internal = service as unknown as {
    editorInstance: unknown;
    isAudioInitialized: boolean;
    _state: { code: string; activeCode: string; isPlaying: boolean; isPaused: boolean };
    handleReplUpdateState(state: { code: string; started: boolean; activeCode: string }): void;
    pendingSeekCycle: number;
  };
  const scheduler = { cps: .4, now: () => 8, setCps: vi.fn((cps: number) => { scheduler.cps = cps; }) };
  const state = { activeCode: theme };
  const editor = {
    state: EditorState.create({ doc: theme, extensions: [history()] }),
    dispatch: vi.fn((spec: TransactionSpec | Transaction) => {
      editor.state = 'newDoc' in spec ? spec.state : editor.state.update(spec).state;
      internal.handleReplUpdateState({ code: editor.state.doc.toString(), started: playing, activeCode: state.activeCode });
    }),
  };
  internal.editorInstance = { editor, repl: { scheduler, state } };
  internal.isAudioInitialized = true;
  Object.assign(internal._state, { code: theme, activeCode: theme, isPlaying: playing, isPaused: !playing });
  internal.pendingSeekCycle = 8;
  const from = theme.indexOf('/* @layer');
  service.trackPreview.commit({ queryArc: () => [] }, { oddenovaTracks: {
    sourceCode: theme, stackRange: { from: theme.indexOf('stack('), to: theme.lastIndexOf(')') + 1 },
    tracks: [{ id: 'A', name: 'horizon', sourceRange: { from, to: from + 20 } }, { id: 'B', name: 'control' }],
  } });
  service.trackPreview.toggleSolo('A');
  service.trackPreview.toggleMute('B');
  const generation = service.trackPreview.mappingEpoch;
  const apply = (bpm: number, source = service.code) => service.changeTrackTempo(source, generation, musicMap(source)!, bpm);
  return { service, scheduler, editor, internal, apply, from };
}

describe('track tempo transaction', () => {
  it('orders grid-only effects and tempo edits on the native editor stack', () => {
    const { apply, service, internal, scheduler } = fixture();
    let saved: GridSettings | null = null;
    const save = vi.fn((grid: GridSettings | null) => { saved = grid; });
    const owner: GridBinding = { id: 'A', save };
    const release = service.bindGrid(owner);
    const repl = (internal.editorInstance as { repl: { state: { activeCode: string } } }).repl;
    const view = new EditorView({ doc: theme, extensions: [history(), gridHistory(() => owner),
      EditorView.updateListener.of(update => {
        if (update.docChanged) internal.handleReplUpdateState({
          code: update.state.doc.toString(), started: false, activeCode: repl.state.activeCode,
        });
      })] });
    internal.editorInstance = { editor: view, repl };
    const grid = (n: number, id = 'A') => service.changeGrid(id, service.code, service.trackPreview.mappingEpoch,
      saved, { source: 'a'.repeat(64), n, d: 8 });
    const check = (n: number, rate: number, depth: number) => {
      expect(saved?.n ?? 4).toBe(n);
      expect(scheduler.cps).toBe(rate);
      expect(undoDepth(view.state)).toBe(depth);
      expect(service.getPlaybackPosition()).toBe(8);
      expect(view.state.doc.toString()).toBe(service.code);
    };
    try {
      grid(7, 'B');
      check(4, .4, 0);
      grid(6);
      check(6, .4, 1);
      expect(service.code).toBe(theme);
      expect(scheduler.setCps).not.toHaveBeenCalled();
      expect(apply(120)).toBe(true);
      check(6, .5, 2);
      grid(7);
      check(7, .5, 3);
      expect(service.trackHistory(false, true)).toBe(true);
      expect(service.trackHistory(false)).toBe(true);
      check(6, .5, 2);
      expect(service.trackHistory(false)).toBe(true);
      check(6, .4, 1);
      expect(undo(view)).toBe(true);
      check(4, .4, 0);
      for (let i = 0; i < 3; i++) expect(service.trackHistory(true)).toBe(true);
      check(7, .5, 3);
      expect(service.trackHistory(false)).toBe(true);
      grid(5);
      check(5, .5, 3);
      expect(redoDepth(view.state)).toBe(0);
      release();
      expect(service.trackHistory(false)).toBe(false);
    } finally {
      view.destroy();
    }
  });
  it.each([true,false])('keeps position, transport, identity and isolated editor history, playing=%s', playing => {
    const { service, scheduler, internal, apply, editor, from } = fixture(playing);
    expect(apply(120)).toBe(true);
    expect(scheduler.cps).toBe(.5);
    expect(service.getPlaybackPosition()).toBe(8);
    expect(internal._state).toMatchObject({ isPlaying: playing, isPaused: !playing, activeCode: service.code });
    expect(service.trackPreview.snapshot.soloId).toBe('A');
    expect(service.trackPreview.snapshot.mutedIds.has('B')).toBe(true);
    expect(service.trackPreview.snapshot.tracks[0].sourceRange?.from).toBe(from + 1);
    expect(undoDepth(editor.state)).toBe(1);
    expect(apply(140, theme)).toBe(false);
    expect(apply(140)).toBe(true);
    expect(service.trackHistory(false)).toBe(true);
    expect(scheduler.cps).toBe(.5);
    expect(service.trackHistory(false)).toBe(true);
    expect(service.code).toBe(theme);
    expect(scheduler.cps).toBe(.4);
    expect(service.trackHistory(true)).toBe(true);
    expect(scheduler.cps).toBe(.5);
    expect(undoDepth(editor.state)).toBe(1);
  });
  it.each([true, false])('confirms one 96→117 edit when dispatch throws after committing, playing=%s', playing => {
    const { apply, editor, scheduler, service, internal } = fixture(playing);
    const dispatch = editor.dispatch.getMockImplementation()!;
    const fault = new Error('after dispatch');
    editor.dispatch.mockImplementationOnce(spec => {
      dispatch(spec);
      expect(editor.state.doc.toString()).toContain('setcps(0.4875)');
      throw fault;
    });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(apply(117)).toBe(true);
      expect(warning).toHaveBeenCalledWith(expect.any(String), fault);
    } finally {
      warning.mockRestore();
    }
    const edited = editor.state.doc.toString();
    expect(editor.dispatch).toHaveBeenCalledTimes(1);
    expect(undoDepth(editor.state)).toBe(1);
    expect(service.trackEditRevision).toBe(1);
    expect(service.trackPreview.mappingCode).toBe(edited);
    expect(internal._state).toMatchObject({ activeCode: edited, code: edited, isPaused: !playing, isPlaying: playing });
    expect(scheduler.cps).toBe(.4875);
    expect(service.getPlaybackPosition()).toBe(8);
    expect(service.trackHistory(false)).toBe(true);
    expect(service.code).toBe(theme);
    expect(scheduler.cps).toBe(.4);
    expect(service.trackHistory(false)).toBe(false);
    expect(service.trackHistory(true)).toBe(true);
    expect(service.code).toBe(edited);
    expect(scheduler.cps).toBe(.4875);
    expect(service.trackHistory(true)).toBe(false);
    expect(service.getPlaybackPosition()).toBe(8);
  });

  it('does not undo a newer draft or rate when the original dispatch loses ownership', () => {
    const { apply, editor, scheduler, service } = fixture();
    const dispatch = editor.dispatch.getMockImplementation()!;
    editor.dispatch.mockImplementationOnce(spec => {
      dispatch(spec);
      dispatch({ changes: { from: 0, insert: '// draft' } });
      throw Error('after another edit');
    });
    expect(apply(117)).toBe(false);
    expect(editor.state.doc.toString()).toMatch(/^\/\/ draft/);
    expect(scheduler.cps).toBe(.4875);
    expect(service.trackHistory(false)).toBe(false);
  });

  it('does not touch a replacement session after a stale dispatch', () => {
    const { apply, editor, scheduler, service } = fixture();
    editor.dispatch.mockImplementationOnce(() => {
      service.trackPreview.reset();
      scheduler.cps = .75;
      throw Error('after switch');
    });
    expect(apply(117)).toBe(false);
    expect(scheduler.cps).toBe(.75);
    expect(service.trackPreview.mappingCode).toBeNull();
    expect(undoDepth(editor.state)).toBe(0);
  });

  it('bridges the scheduled lookahead without rewinding on a live rate change', () => {
    const { service, scheduler, apply } = fixture(true);
    let raw = 8;
    Object.assign(scheduler, { lastEnd: 8.1, now: () => raw });
    scheduler.setCps.mockImplementationOnce(rate => { scheduler.cps = rate; raw = 7.9; });
    expect(apply(240)).toBe(true);
    expect(service.getPlaybackPosition()).toBe(8);
    raw = 8;
    expect(service.getPlaybackPosition()).toBeCloseTo(8.05);
    raw = 8.11;
    expect(service.getPlaybackPosition()).toBeCloseTo(8.11);
  });
  it('rolls back a refused or throwing write and a failed scheduler change without history', () => {
    const { apply, scheduler, editor, service } = fixture();
    editor.dispatch.mockImplementationOnce(() => {});
    expect(apply(120)).toBe(false);
    editor.dispatch.mockImplementationOnce(() => { throw Error('refused'); });
    expect(apply(120)).toBe(false);
    scheduler.setCps.mockImplementationOnce(() => { throw Error('busy'); });
    expect(apply(120)).toBe(false);
    expect(scheduler.cps).toBe(.4);
    expect(service.code).toBe(theme);
    expect(undoDepth(editor.state)).toBe(0);
    expect(apply(120)).toBe(true);
  });
  it('refuses draft, stale generation and conflicting scheduler tempo', () => {
    const { apply, internal, scheduler, service, editor } = fixture();
    internal._state.code = 'draft';
    expect(apply(120, theme)).toBe(false);
    internal._state.code = theme;
    scheduler.cps = .8;
    expect(apply(120)).toBe(false);
    scheduler.cps = .4;
    service.trackPreview.reset();
    expect(apply(120)).toBe(false);
    expect(editor.dispatch).not.toHaveBeenCalled();
  });
});
