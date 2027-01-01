// @vitest-environment happy-dom
// Integration checks for the rename transaction against the real CodeMirror
// build: the repl callback order (dispatch → updateListener → repl.setCode →
// service state), the isolated undo boundary, undo/redo walking registered
// versions, and decoration ranges moving with the change the way the mini
// location highlighter maps them.
import { EditorState, StateField } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { history, redo, undo } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrudelService } from '../../services/strudel';
import type { PreviewTrack } from '../../services/track-preview';
import { installCodeEditorTrackNavigation, type TrackRevealView } from '../code-editor-track-navigation';

const CODE = 'stack(\n  /* @layer 鼓组 */ s("bd*4"),\n  /* @layer 贝斯 */ note("c2")\n)';
const MARKER_0 = '/* @layer 鼓组 */';
const MARKER_1 = '/* @layer 贝斯 */';

vi.mock('../../lib/soundfont-loader', () => ({ registerSoundfonts: vi.fn() }));
vi.mock('../../lib/analytics', () => ({ trackWavExportCompleted: vi.fn() }));

// A decoration field over the second track's slot, mirroring how the mini
// location highlighter holds ranges that must survive unrelated edits.
const track2From = CODE.indexOf(MARKER_1);
const track2To = CODE.length - 1;
const miniLocationField = StateField.define<DecorationSet>({
  create: () => Decoration.set([Decoration.mark({ class: 'mini-location' }).range(track2From, track2To)]),
  update: (value, tr) => (tr.docChanged ? value.map(tr.changes) : value),
  provide: (field) => EditorView.decorations.from(field),
});
type DecorationSet = ReturnType<typeof Decoration.set>;

let holder: HTMLDivElement;
beforeEach(() => {
  holder = document.createElement('div');
  document.body.append(holder);
});
afterEach(() => {
  holder.remove();
});

function makeHarness() {
  const service = new StrudelService();
  const mutable = service as unknown as {
    _state: { code: string; activeCode: string; isPlaying: boolean; isPaused: boolean; isDirty: boolean };
    isAudioInitialized: boolean;
    editorInstance: unknown;
    handleReplUpdateState: (state: { code?: string; activeCode?: string; started?: boolean; isDirty?: boolean }) => void;
  };
  mutable.isAudioInitialized = true;
  mutable._state.code = CODE;

  const repl = {
    setCode: (next: string) => {
      mutable.handleReplUpdateState({ code: next, started: mutable._state.isPlaying, isDirty: true });
    },
    stop: vi.fn(),
    scheduler: { setCycle: vi.fn(), now: () => 0 },
  };
  const view = new EditorView({
    state: EditorState.create({
      doc: CODE,
      extensions: [
        history(),
        miniLocationField,
        EditorView.updateListener.of((tr) => {
          if (tr.docChanged) repl.setCode(view.state.doc.toString());
        }),
      ],
    }),
    parent: holder,
  });
  mutable.editorInstance = { editor: view, repl };

  const marker0 = CODE.indexOf(MARKER_0);
  const marker1 = CODE.indexOf(MARKER_1);
  service.trackPreview.commit({ queryArc: () => [] }, {
    oddenovaTracks: {
      tracks: [
        {
          id: '1:0', name: '鼓组', colorKey: '鼓组',
          sourceRange: { from: marker0, to: marker0 + MARKER_0.length + ' s("bd*4")'.length },
          markerRange: { from: marker0, to: marker0 + MARKER_0.length },
          nameRange: { from: marker0 + 10, to: marker0 + 12 },
        },
        {
          id: '1:1', name: '贝斯', colorKey: '贝斯',
          sourceRange: { from: marker1, to: CODE.indexOf('\n)', marker1) },
          markerRange: { from: marker1, to: marker1 + MARKER_1.length },
          nameRange: { from: marker1 + 10, to: marker1 + 12 },
        },
      ],
      sourceCode: CODE,
      stackRange: { from: 0, to: CODE.length },
    },
  });
  const transportEvents: string[] = [];
  service.onTransportChange(event => transportEvents.push(event.reason));
  return { service, view, mutable, transportEvents };
}

function miniLocationRange(view: EditorView): { from: number; to: number } {
  const cursor = view.state.field(miniLocationField).iter();
  return { from: cursor.from, to: cursor.to };
}

describe('track rename editor integration', () => {
  it('renames through one dispatch, keeps the transport still, and maps decorations', () => {
    const { service, view, mutable, transportEvents } = makeHarness();
    mutable._state.isPaused = true;

    const result = service.renameTrack('1:0', '主鼓组变长了');

    expect(result).toEqual({ status: 'renamed', name: '主鼓组变长了' });
    const renamed = CODE.replace('鼓组', '主鼓组变长了');
    expect(view.state.doc.toString()).toBe(renamed);
    expect(mutable._state.code).toBe(renamed);
    expect(mutable._state.isPaused).toBe(true);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['主鼓组变长了', '贝斯']);
    expect(service.trackPreview.trackSource('1:1')?.sourceCode).toBe(renamed);
    expect(transportEvents).toEqual(['apply']);

    // The decoration over the second track shifted by the rename's length
    // delta, exactly the mapping the mini location highlighter relies on.
    const delta = renamed.length - CODE.length;
    const range = miniLocationRange(view);
    expect(range.from).toBe(track2From + delta);
    expect(range.to).toBe(track2To + delta);
    expect(view.dom.querySelector('.mini-location')?.textContent).toContain('note("c2")');
  });

  it('undo and redo step over the isolated rename boundary and re-sync the names', () => {
    const { service, view, mutable } = makeHarness();

    service.renameTrack('1:0', '主鼓');
    expect(view.state.doc.toString()).toBe(CODE.replace('鼓组', '主鼓'));

    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(CODE);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['鼓组', '贝斯']);
    expect(mutable._state.code).toBe(CODE);

    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(CODE.replace('鼓组', '主鼓'));
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['主鼓', '贝斯']);
  });

  it('keeps a rename and a following manual edit as separate undo entries', () => {
    const { service, view, mutable } = makeHarness();

    service.renameTrack('1:0', '主鼓');
    view.dispatch({ changes: { from: 0, to: 0, insert: '// 头部说明\n' } });
    const withEdit = view.state.doc.toString();
    expect(withEdit).not.toBe(CODE);

    // The first undo reverts only the manual edit; the rename's own entry
    // follows as an isolated step.
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(CODE.replace('鼓组', '主鼓'));
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['主鼓', '贝斯']);
    expect(mutable._state.code).toBe(CODE.replace('鼓组', '主鼓'));

    // The second undo reverts the rename itself and re-syncs the names.
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(CODE);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['鼓组', '贝斯']);
  });

  it('walks two consecutive renames back and forth one step at a time', () => {
    const { service, view } = makeHarness();

    service.renameTrack('1:0', '主鼓');
    service.renameTrack('1:1', '低音');
    const bothRenamed = view.state.doc.toString();

    undo(view);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['主鼓', '贝斯']);
    undo(view);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['鼓组', '贝斯']);
    redo(view);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['主鼓', '贝斯']);
    redo(view);
    expect(service.trackPreview.snapshot.tracks.map(t => t.name)).toEqual(['主鼓', '低音']);
    expect(view.state.doc.toString()).toBe(bothRenamed);
  });

  it('refuses a rename once an ordinary edit has drifted the document', () => {
    const { service, view } = makeHarness();

    service.renameTrack('1:0', '主鼓');
    view.dispatch({ changes: { from: 0, to: 0, insert: '// note\n' } });

    expect(service.renameTrack('1:1', '低音')).toEqual({ status: 'stale-code' });
    expect(view.state.doc.toString()).toBe('// note\n' + CODE.replace('鼓组', '主鼓'));
  });
});

describe('track reorder editor integration', () => {
  it('reorders as one undo step and keeps playback plus the per-track mix attached to the layers', () => {
    const { service, view, mutable, transportEvents } = makeHarness();
    mutable._state.isPlaying = true;
    service.trackPreview.toggleMute('1:0');
    service.trackPreview.toggleSolo('1:1');

    expect(service.reorderTrack('1:0', 1)).toEqual({ status: 'reordered' });
    const reordered = 'stack(\n  /* @layer 贝斯 */ note("c2"),\n  /* @layer 鼓组 */ s("bd*4")\n)';
    expect(view.state.doc.toString()).toBe(reordered);
    expect(mutable._state.code).toBe(reordered);
    expect(mutable._state.isPlaying).toBe(true);
    expect(service.trackPreview.snapshot.tracks.map(track => [track.id, track.name])).toEqual([
      ['1:1', '贝斯'],
      ['1:0', '鼓组'],
    ]);
    expect(service.trackPreview.snapshot.soloId).toBe('1:1');
    expect(service.trackPreview.snapshot.mutedIds).toEqual(new Set(['1:0']));
    expect(transportEvents).toEqual(['apply']);

    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(CODE);
    expect(service.trackPreview.snapshot.tracks.map(track => [track.id, track.name])).toEqual([
      ['1:0', '鼓组'],
      ['1:1', '贝斯'],
    ]);
    expect(service.trackPreview.snapshot.soloId).toBe('1:1');
    expect(service.trackPreview.snapshot.mutedIds).toEqual(new Set(['1:0']));

    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(reordered);
    expect(service.trackPreview.snapshot.tracks.map(track => track.id)).toEqual(['1:1', '1:0']);
    expect(service.trackPreview.snapshot.soloId).toBe('1:1');
    expect(service.trackPreview.snapshot.mutedIds).toEqual(new Set(['1:0']));
    expect(transportEvents).toEqual(['apply']);
  });

  it('refuses to reorder after an uncompiled manual edit', () => {
    const { service, view } = makeHarness();
    view.dispatch({ changes: { from: 0, to: 0, insert: '// manual edit\n' } });

    expect(service.reorderTrack('1:0', 1)).toEqual({ status: 'stale-code' });
    expect(view.state.doc.toString()).toBe('// manual edit\n' + CODE);
  });

  it('keeps the reordered IDs, colors, Solo, and Mute when the exact mapped source is compiled next', () => {
    const { service, mutable } = makeHarness();
    service.trackPreview.toggleMute('1:0');
    service.trackPreview.toggleSolo('1:1');
    expect(service.reorderTrack('1:0', 1)).toEqual({ status: 'reordered' });

    const reorderedCode = service.trackPreview.mappingCode!;
    const reorderedTracks = service.trackPreview.snapshot.tracks;
    const generation = service.trackPreview.previewGeneration;
    const prepared = service.trackPreview.prepare(reorderedCode, {
      output: reorderedCode,
      oddenovaTracks: { tracks: [] as PreviewTrack[], reusePreviewContent: false },
    });
    expect(prepared.oddenovaTracks?.reusePreviewContent).toBe(true);
    expect(prepared.oddenovaTracks?.tracks.map(track => [track.id, track.colorKey])).toEqual(
      reorderedTracks.map(track => [track.id, track.colorKey]),
    );

    service.trackPreview.commit({ queryArc: () => [] }, prepared);
    expect(service.trackPreview.previewGeneration).toBe(generation);
    expect(service.trackPreview.snapshot.tracks.map(track => track.id)).toEqual(['1:1', '1:0']);
    expect(service.trackPreview.snapshot.soloId).toBe('1:1');
    expect(service.trackPreview.snapshot.mutedIds).toEqual(new Set(['1:0']));
    expect(mutable._state.isPlaying).toBe(false);
  });
});

describe('variable-named track rename, reveal, mute/solo, and undo integration', () => {
  const DUMMY_CODE = [
    'const click_a = s("bd"), click_b = s("hh");',
    'stack(',
    '  /* @layer Kit_Top */ click_a,',
    '  click_b,',
    '  s("cp"),',
    '  click_b',
    ')',
  ].join('\n');

  function makePreparedHarness() {
    const service = new StrudelService();
    const mutable = service as unknown as {
      _state: { code: string; activeCode: string; isPlaying: boolean; isPaused: boolean; isDirty: boolean };
      isAudioInitialized: boolean;
      editorInstance: unknown;
      handleReplUpdateState: (state: { code?: string; activeCode?: string; started?: boolean; isDirty?: boolean }) => void;
    };
    mutable.isAudioInitialized = true;
    mutable._state.code = DUMMY_CODE;

    const repl = {
      setCode: (next: string) => {
        mutable.handleReplUpdateState({ code: next, started: mutable._state.isPlaying, isDirty: true });
      },
      stop: vi.fn(),
      scheduler: { setCycle: vi.fn(), now: () => 0 },
    };
    const view = new EditorView({
      state: EditorState.create({
        doc: DUMMY_CODE,
        extensions: [
          history(),
          EditorView.updateListener.of((tr) => {
            if (tr.docChanged) repl.setCode(view.state.doc.toString());
          }),
        ],
      }),
      parent: holder,
    });
    installCodeEditorTrackNavigation(view as unknown as TrackRevealView);
    mutable.editorInstance = { editor: view, repl };

    const prepared = service.trackPreview.prepare(DUMMY_CODE, {
      output: DUMMY_CODE,
      oddenovaTracks: { tracks: [] as PreviewTrack[], reusePreviewContent: false },
    });
    service.trackPreview.commit({ queryArc: () => [] }, prepared);
    return { service, view, mutable };
  }

  it('reveals distinct duplicate variable slots, renames, preserves solo/mute, and restores on undo', () => {
    const { service, view } = makePreparedHarness();
    const tracks = service.trackPreview.snapshot.tracks;
    expect(tracks.map(track => track.name)).toEqual(['Kit_Top', 'click_b', 'layer_1', 'click_b']);
    expect(tracks.map(track => track.id)).toEqual(['1:0', '1:1', '1:2', '1:3']);

    // Distinct source reveal for duplicate variable slots.
    const slot1 = service.trackPreview.trackSource('1:1')!;
    const slot3 = service.trackPreview.trackSource('1:3')!;
    expect(slot1.range).not.toEqual(slot3.range);
    expect(DUMMY_CODE.slice(slot1.range.from, slot1.range.to)).toBe('click_b');
    expect(DUMMY_CODE.slice(slot3.range.from, slot3.range.to)).toBe('click_b');
    expect(service.revealTrackSource('1:3')).toBe('revealed');
    expect(view.dom.querySelector('.code-editor-track-highlight')?.textContent).toBe('click_b');

    // Submitting the current variable display name is a no-op and does not rewrite the source.
    expect(service.renameTrack('1:1', 'click_b')).toEqual({ status: 'unchanged', name: 'click_b' });
    expect(view.state.doc.toString()).toBe(DUMMY_CODE);

    // Solo/mute stay attached to track IDs across rename and undo.
    service.trackPreview.toggleMute('1:1');
    service.trackPreview.toggleSolo('1:3');

    expect(service.renameTrack('1:3', 'click_b_tail')).toEqual({ status: 'renamed', name: 'click_b_tail' });
    const renamedDoc = view.state.doc.toString();
    expect(renamedDoc).toContain('  click_b,\n  s("cp"),\n  /* @layer click_b_tail */ click_b');
    expect(service.trackPreview.snapshot.tracks.map(track => track.name)).toEqual([
      'Kit_Top', 'click_b', 'layer_1', 'click_b_tail',
    ]);
    expect(service.trackPreview.snapshot.mutedIds).toEqual(new Set(['1:1']));
    expect(service.trackPreview.snapshot.soloId).toBe('1:3');
    expect(service.revealTrackSource('1:3')).toBe('revealed');

    // Undo restores the original code and restores the variable display name without breaking solo/mute.
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(DUMMY_CODE);
    expect(service.trackPreview.snapshot.tracks.map(track => track.name)).toEqual([
      'Kit_Top', 'click_b', 'layer_1', 'click_b',
    ]);
    expect(service.trackPreview.snapshot.tracks[3].markerRange).toBeUndefined();
    expect(service.trackPreview.snapshot.mutedIds).toEqual(new Set(['1:1']));
    expect(service.trackPreview.snapshot.soloId).toBe('1:3');
    expect(service.revealTrackSource('1:3')).toBe('revealed');

    // Redo steps back to the renamed state cleanly.
    expect(redo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(renamedDoc);
    expect(service.trackPreview.snapshot.tracks.map(track => track.name)).toEqual([
      'Kit_Top', 'click_b', 'layer_1', 'click_b_tail',
    ]);

    // Clearing solo/mute restores full mix cleanly.
    service.trackPreview.clearSolo();
    expect(service.trackPreview.snapshot.soloId).toBeNull();
    expect(service.trackPreview.snapshot.mutedIds.size).toBe(0);
  });
});

it('shares the live history across section controls and direct editor undo', () => {
  const { service, view, transportEvents } = makeHarness();
  expect(service.renameTrack('1:1', '主贝斯').status).toBe('renamed');
  const renamed = view.state.doc.toString();
  expect(service.reorderTrack('1:1', 0).status).toBe('reordered');
  const moved = view.state.doc.toString();
  expect(service.trackHistory(false)).toBe(true);
  expect(view.state.doc.toString()).toBe(renamed);
  expect(undo(view)).toBe(true);
  expect(view.state.doc.toString()).toBe(CODE);
  expect(service.trackHistory(true)).toBe(true);
  expect(redo(view)).toBe(true);
  expect(view.state.doc.toString()).toBe(moved);
  expect(transportEvents).toEqual(['apply']);
});

it('rejects a failed editor dispatch without publishing or consuming history', () => {
  const { service, view } = makeHarness();
  const before = service.trackPreview.snapshot;
  vi.spyOn(view, 'dispatch').mockImplementationOnce(() => { throw new Error('write failed'); });
  expect(service.renameTrack('1:1', '主贝斯').status).toBe('unavailable');
  expect(view.state.doc.toString()).toBe(CODE);
  expect(service.trackPreview.snapshot).toBe(before);
  expect(undo(view)).toBe(false);
  expect(service.renameTrack('1:1', '主贝斯').status).toBe('renamed');
});
