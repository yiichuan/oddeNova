import { gridEdit, gridTransaction, installGridHistory, type GridBinding } from '../lib/code-editor-grid';
import type { GridSettings } from '../../shared/session-grid';
import { tempoPatch, type MusicMap } from '../lib/track-music';
import { undo, redo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { PlaybackTelemetry, type PlaybackSource } from '../lib/playback-telemetry';
import { analyticsContext, analyticsError, analyticsId } from '../lib/analytics-context';
import { emitTelemetry, markTelemetryError } from '../lib/telemetry';
import { renderOfflineAudio } from '../lib/offline-render';
import { isAbortError, getErrorMessage, waitForRetryDelay } from '../lib/errors';
import { encodeWav16 } from '../lib/wav';
import {
  isolateTracks,
  sanitizeFilenameSegment,
  stemFilenames,
  stripExportExtensions,
  type ExportStem,
} from '../lib/export-tracks';
import { computeExportFrameCount } from '../lib/export-v2';
import { zipFiles } from '../lib/zip';
import { t } from '../lib/i18n';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import { findUnknownSamples } from '../lib/sample-allowlist';
import { findUnknownChords, type VoicingRegistry } from '../lib/chord-symbols';
import { registerSoundfonts } from '../lib/soundfont-loader';
import { FEATURED_SAMPLE_INDEX, loadSampleIndex } from '../lib/sample-index-hosts';
import {
  buildPreviewEvent,
  describeRegisteredSound,
  type RegisteredSoundData,
  type SoundInfo,
  type SoundPreviewOptions,
} from '../lib/sample-preview';
import { trackWavExportCompleted } from '../lib/analytics';
import { installOddenovaSyntaxHighlight } from '../lib/oddenova-syntax-highlight';
import { amberTextTheme } from '../lib/amber-text-theme';
import { emberTextTheme } from '../lib/ember-text-theme';
import { createCodePanelTheme, createThemePainter, type CodePanelTheme } from '../lib/codepanel-theme';
import { createCodePanelDrawContext, type CodePanelDrawContext } from '../lib/codepanel-canvas';
import { createCodePanelAccent, type CodePanelAccent } from '../lib/codepanel-accent';
import { clearPunchcardBlurLayers, registerPunchcardBlur } from '../lib/punchcard-blur';
import { installCodeEditorScrollMargins } from '../lib/code-editor-scroll-margins';
import { installCodeEditorReadOnly, setCodeEditorReadOnly } from '../lib/code-editor-read-only';
import { installCodeEditorDataFolding } from '../lib/code-editor-data-folding';
import { installCodeEditorTooltipBounds } from '../lib/code-editor-tooltip-bounds';
import {
  disposeTrackNavigation,
  installCodeEditorTrackNavigation,
  revealTrackCode,
  type TrackCodeRange,
  type TrackRevealStatus,
} from '../lib/code-editor-track-navigation';
import {
  TrackRenameLedger,
  dispatchTrackRename,
  type RenameVersion,
  type TrackRenameView,
} from '../lib/code-editor-track-rename';
import { buildTrackRename, validateTrackName } from '../lib/track-rename';
import { buildTrackReorder } from '../lib/track-reorder';
import type { AudioSpectrum } from '../lib/audio-intensity';
import { applySeekCycle, seekTargetCycle } from './scheduler-seek';
import { parseScore } from '../agent/parser';
import { analyzeScore, trackExpressions } from '../agent/score-model';
import { TRACK_MARK } from './printing/receipt-tracks';
import type { SoundingLayers } from '../agent/groove';
import { claimTransport } from './transport';
import { TrackPreview, type PreviewHap, type PreviewPattern, type PreviewTrack, type TrackFullSceneRequest, type TrackSceneQueryResult } from './track-preview';
import type { TrackSceneBatch, TrackSceneRequest } from '../lib/track-preview-scene';
import type { TrackClockSample } from '../lib/track-timeline';
import { preferPlaybackAudioSession } from './audio-session';

/**
 * Where an explicit seek came from. The playback progress bar and the track
 * timeline are the two entry points; the viewport and follow logic read this
 * to decide whether a seek re-centres the browsing window or keeps it.
 */
export type SeekSource = 'timeline' | 'progress';

/**
 * Outcome of a track rename. Every failure is explicit — the UI must never
 * optimistically rename and roll back, and `busy` exists so a compile, a
 * playback recovery or an export in flight can refuse the edit cleanly.
 */
export type TrackRenameResult =
  | { status: 'renamed'; name: string }
  | { status: 'unchanged'; name: string }
  | { status: 'invalid-name'; reason: 'empty' | 'too-long' | 'invalid-character' }
  | { status: 'stale-code' | 'unknown-track' | 'unavailable' | 'busy' };

export type TrackReorderResult =
  | { status: 'reordered' }
  | { status: 'unchanged' }
  | { status: 'stale-code' | 'unknown-track' | 'unavailable' | 'busy' };

export type TrackReorderAvailability = 'ready' | 'stale-code' | 'unavailable';

/**
 * Why a discrete transport notification went out. These are the moments a
 * position display must redraw without running a frame loop: an accepted
 * seek, a pause, a stop (position back to 0), a code change that rewound a
 * paused piece, and the pending seek a play actually applied.
 */
export type TransportReason = 'seek' | 'pause' | 'stop' | 'code-change' | 'apply';

export interface TransportEvent {
  revision: number;
  /** The authoritative absolute cycle at the moment of this event. */
  cycle: number;
  /** Present only when this event is an accepted seek, with its entry point. */
  seek: { cycle: number; source: SeekSource } | null;
  reason: TransportReason;
}

type TransportCallback = (event: TransportEvent) => void;

type SafariAudioContextState = AudioContextState | 'interrupted';

type StrudelReplState = {
  code?: string;
  /** The source the sounding pattern was compiled from — the repl's own `activeCode`. */
  activeCode?: string;
  started?: boolean;
  evalError?: Error | unknown;
  /** The repl's own `code !== activeCode` — an edit the running pattern hasn't heard yet. */
  isDirty?: boolean;
};

/**
 * What @strudel/core seeds `code`/`activeCode` with before anything has been
 * evaluated. Nobody can hear it, so it reads here as "no sounding pattern".
 */
const REPL_PLACEHOLDER_CODE = '// LOADING';

/** Just enough of `@strudel/core`'s Pattern to type the methods registered below. */
interface StrudelPattern {
  queryArc: (begin: number, end: number) => { value?: unknown }[];
  onPaint: (painter: (ctx: unknown, time: number) => void) => StrudelPattern;
}

interface StrudelMirrorType {
  /**
   * Upstream has never shipped one (checked against the installed
   * `@strudel/codemirror`: zero occurrences in both source and dist), which is
   * why `teardownEditor` below does the work by hand. Kept optional and still
   * called, so the day upstream adds one it is used.
   */
  dispose?: () => void;
  editor?: {
    dispatch: (transaction: { effects?: unknown }) => void;
    /** CodeMirror's own teardown — the EditorView is a live DOM+state object. */
    destroy?: () => void;
    state: { doc: { toString(): string } };
  };
  /** The frame loop behind the highlight boxes and the painters. */
  drawer?: { stop?: () => void };
  /* Each instance registers these four on `document` in its constructor and
     never removes them (there is no dispose). They are held on the instance,
     so they can be removed by reference — `onStartRepl` above all: it answers
     the `start-repl` event every *other* instance fires when it starts, by
     stopping itself, and a stop is a state change this service listens to. */
  onStartRepl?: EventListener;
  onEvaluateRequest?: EventListener;
  onStopRequest?: EventListener;
  onToggleComment?: EventListener;
  repl: {
    setCode: (code: string) => void;
    stop: () => void;
    scheduler?: {
      started?: boolean;
      cps?: number;
      setCps?: (cps: number) => void;
      now?: () => number;
      pause?: () => void;
      stop?: () => void;
      setCycle?: (cycle: number) => void;
      getTime?: () => number;
      lastBegin?: number;
      lastEnd?: number;
      num_cycles_at_cps_change?: number;
      num_ticks_since_cps_change?: number;
      seconds_at_cps_change?: number;
    };
    state?: { evalError?: unknown; activeCode?: string; isDirty?: boolean };
    [key: string]: unknown;
  };
  setCode: (code: string) => void;
  setAutocompletionEnabled: (enabled: boolean) => void;
  setLineWrappingEnabled: (enabled: boolean) => void;
  changeSetting: (key: 'isTabIndentationEnabled', value: boolean) => void;
  evaluate: (autostart?: boolean) => Promise<void>;
}

interface ExportMeasurements {
  stage: 'prepare' | 'render' | 'encode' | 'download';
  render_ms?: number;
  encode_ms?: number;
  recovery_outcome: 'not_required' | 'success' | 'failed';
}

interface CachedMixRender {
  key: string;
  startMs: number;
  endMs: number;
  sampleRate: number;
  channels: Float32Array[];
  fullChannels: Float32Array[];
  frameCount: number;
}

export type AudioExportErrorCode =
  | 'engine_unavailable'
  | 'invalid_cycle'
  | 'parse_failed'
  | 'track_missing';

export class AudioExportError extends Error {
  readonly code: AudioExportErrorCode;

  constructor(code: AudioExportErrorCode, message: string) {
    super(message);
    this.name = 'AudioExportError';
    this.code = code;
  }
}

export type PlaybackMode = 'loop' | 'once';

const PLAYBACK_MODE_STORAGE_KEY = 'vibe_playback_mode';

function readPlaybackMode(): PlaybackMode {
  try {
    return window.localStorage.getItem(PLAYBACK_MODE_STORAGE_KEY) === 'once' ? 'once' : 'loop';
  } catch {
    return 'loop';
  }
}

export type StrudelState = {
  playbackMode: PlaybackMode;
  code: string;
  isPlaying: boolean;
  isPaused: boolean;
  error: string | null;
  engineReady: boolean;
  engineStatus: 'initializing' | 'ready' | 'failed';
  /**
   * The editor holds an edit the sounding pattern hasn't heard yet — Strudel's
   * own `isDirty` (`code !== activeCode`), which its repl recomputes on every
   * state change. This is what makes the update button worth offering: with
   * the buffer and the playing pattern identical there is nothing to swap.
   */
  isDirty: boolean;
  /**
   * The source the sounding pattern was compiled from — Strudel's own
   * `activeCode`, which only moves when `evaluate()` succeeds. Empty until the
   * first evaluate. `code` is the editor buffer and runs ahead of this on every
   * keystroke; anything describing what is *playing* (the progress bar's
   * duration and playhead) has to read this instead, or an unheard edit would
   * redraw the timeline of a pattern nobody is listening to.
   */
  activeCode: string;
  /**
   * The hued colour latched from the playing piece's own `.color()`, if it set
   * one — null the rest of the time, which is what tells consumers (the
   * playback progress bar, the control bar's particle field) to fall back to
   * the studio's own accent. See `codepanel-accent.ts`.
   */
  accentColor: string | null;
  /**
   * A press of play is preparing the piece and the transport has not started yet.
   */
  isStarting: boolean;
};

type StateCallback = (state: StrudelState) => void;

type PageAudioRecoveryTarget = Pick<Window | Document, 'addEventListener' | 'removeEventListener'>;

type PageAudioRecoveryOptions = {
  getIsPlaying: () => boolean;
  getVisibilityState: () => DocumentVisibilityState;
  // Whether to proactively stop playback when the page is hidden. Mobile OSes
  // suspend the AudioContext for backgrounded tabs, so we stop cleanly and ask
  // the user to resume; desktop keeps audio running in the background, so it
  // should keep playing across tab switches.
  shouldInterruptOnHidden: () => boolean;
  onPlaybackInterrupted: () => void;
  requestUserResume: () => void;
  windowTarget: PageAudioRecoveryTarget;
  documentTarget: PageAudioRecoveryTarget;
};

type PageAudioRecovery = {
  clearResumeIntent: () => void;
  dispose: () => void;
};

type PlaybackRecovery = {
  generation: number;
  targetCycle: number;
};

function isOfflineAudioContext(ctx: BaseAudioContext): boolean {
  return typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
}

function normalizeMonitorVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

// Touch devices (phones, tablets) report a coarse pointer. We use this rather
// than a viewport-width breakpoint because the goal is to detect platforms that
// suspend the AudioContext for backgrounded tabs — that maps to the device
// being touch-driven, not to how wide the window happens to be.
function isTouchDevice(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

// Shape of the spectrum tap that feeds the control bar's loudness reading.
//
// 512 bins is ample resolution for a five-band loudness weighting, and the
// smoothing takes the frame-to-frame jitter off before anything downstream
// sees it. The dB window is deliberately not WebAudio's default -100..-30:
// that floor sits far below the noise of any real mix, which squeezes
// everything audible into the top of the 0..255 range. -80..-20 spreads a
// musical range across the whole byte instead.
/* How far ahead of the audio clock an audition is scheduled. Superdough drops
   anything aimed at the past, and the call itself takes a moment to get there. */
const PREVIEW_LEAD_SECONDS = 0.03;
const WORKLET_PREVIEW_SYNTHS = new Set(['pulse', 'supersaw', 'bytebeat']);
/*
 * How much of a piece is loaded before its transport starts, in seconds of
 * music from where it will start playing.
 *
 * A sound is fetched the first time it is triggered, and the scheduler
 * triggers only 0.1 s ahead of the clock — so a sound that is not in memory
 * yet misses its onset, and superdough drops the note ("still loading")
 * rather than play it late. A piece whose first chord is held for seconds
 * then opens on seconds of silence. Loading the opening first means the first
 * play sounds like every play after it; past this stretch, sounds still load
 * on demand as they always have.
 */
const OPENING_SECONDS = 6;
/** The longest a press waits on that loading before it plays anyway. */
const OPENING_TIMEOUT_MS = 10_000;
/* Distinct sounds loaded per press, at most. Loading is keyed by sound and
   pitch, so a dense opening repeats far fewer than it has notes. */
const OPENING_SOUND_LIMIT = 256;
/* How long to wait for a just-resumed audio clock to start moving. A context
   that reports `running` can hold `currentTime` still for a moment while the
   output device comes up, and notes scheduled against a clock that then jumps
   land in the past. */
const CLOCK_START_TIMEOUT_MS = 500;

const ANALYSER_FFT_SIZE = 512;
const ANALYSER_SMOOTHING = 0.6;
const ANALYSER_MIN_DB = -80;
const ANALYSER_MAX_DB = -20;

// Disconnect a node (optionally from a specific destination), ignoring the
// "node is not connected" error WebAudio throws when it was never wired up.
function safeDisconnect(node: AudioNode, dest?: AudioNode): void {
  try {
    if (dest) node.disconnect(dest);
    else node.disconnect();
  } catch { /* not connected */ }
}

/** Resolve once `ctx.currentTime` has advanced, or after CLOCK_START_TIMEOUT_MS. */
async function waitForClockToMove(ctx: AudioContext): Promise<void> {
  if (isOfflineAudioContext(ctx) || ctx.state !== 'running') return;
  const start = ctx.currentTime;
  const deadline = Date.now() + CLOCK_START_TIMEOUT_MS;
  while (ctx.currentTime <= start && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export async function ensureAudioContextResumed(): Promise<SafariAudioContextState> {
  const { getAudioContext } = await import('superdough');
  const ctx = getAudioContext() as AudioContext & { state: SafariAudioContextState };

  if (isOfflineAudioContext(ctx)) return ctx.state;
  if (ctx.state === 'running' || ctx.state === 'closed') return ctx.state;

  await ctx.resume();
  return ctx.state;
}

export function installPageAudioRecovery(options: PageAudioRecoveryOptions): PageAudioRecovery {
  let shouldResume = false;
  let hasRequestedResume = false;

  const rememberResumeIntent = (): void => {
    if (shouldResume || !options.getIsPlaying()) return;

    shouldResume = true;
    hasRequestedResume = false;
    options.onPlaybackInterrupted();
  };

  const requestResumeIfVisible = (): void => {
    if (!shouldResume || hasRequestedResume || options.getVisibilityState() !== 'visible') return;
    hasRequestedResume = true;
    options.requestUserResume();
  };

  const handleVisibilityChange = (): void => {
    if (options.getVisibilityState() === 'hidden') {
      if (options.shouldInterruptOnHidden()) {
        rememberResumeIntent();
      }
    } else {
      requestResumeIfVisible();
    }
  };

  options.documentTarget.addEventListener('visibilitychange', handleVisibilityChange);
  options.windowTarget.addEventListener('pagehide', rememberResumeIntent);
  options.windowTarget.addEventListener('pageshow', requestResumeIfVisible);
  options.windowTarget.addEventListener('focus', requestResumeIfVisible);

  return {
    clearResumeIntent: () => {
      shouldResume = false;
      hasRequestedResume = false;
    },
    dispose: () => {
      options.documentTarget.removeEventListener('visibilitychange', handleVisibilityChange);
      options.windowTarget.removeEventListener('pagehide', rememberResumeIntent);
      options.windowTarget.removeEventListener('pageshow', requestResumeIfVisible);
      options.windowTarget.removeEventListener('focus', requestResumeIfVisible);
    },
  };
}

export class StrudelService {
  private static _instance: StrudelService | null = null;

  readonly trackPreview = new TrackPreview();

  // Cyclist.now() extrapolates backwards over the already scheduled lookahead
  // with the *new* cps. Bridge that short interval to the first unscheduled
  // cycle, without seeking or replaying any events.
  private rateBridge: { scheduler: object; start: number; raw: number; end: number } | null = null;

  private positionAtRateChange(): number | undefined {
    const scheduler = this.editorInstance?.repl.scheduler;
    const raw = scheduler?.now?.();
    const bridge = this.rateBridge;
    if (!bridge || raw === undefined) return raw;
    if (bridge.scheduler !== scheduler || raw >= bridge.end) {
      this.rateBridge = null;
      return raw;
    }
    return bridge.start + Math.max(0, raw - bridge.raw) * (bridge.end - bridge.start) / (bridge.end - bridge.raw);
  }

  getPlaybackPosition = (): number => {
    const recovery = this.playbackRecovery;
    if (recovery) return recovery.targetCycle;

    const pending = this.pendingSeekCycle;
    if (!this._state.isPlaying) {
      if (Number.isFinite(pending)) return pending as number;
      return this._state.isPaused ? this.lastPlaybackCycle : 0;
    }

    const cycle = this.positionAtRateChange();
    if (Number.isFinite(cycle)) {
      const accepted = this.acceptedSeekCycle;
      if (accepted !== null) {
        // A scheduler whose seek is queued for its next tick still reports the
        // pre-seek cycle here. Hold the accepted target until the scheduler
        // has caught up with it, so the playhead does not jump to the target
        // for one frame and snap back to the old position the next.
        if ((cycle as number) >= accepted - 1e-6) this.acceptedSeekCycle = null;
        else return accepted;
      }
      this.lastPlaybackCycle = cycle as number;
      return cycle as number;
    }
    return this.lastPlaybackCycle;
  };

  /**
   * The only high-frequency read exposed to the track view. It samples the
   * transport clock and tempo, but never touches a Pattern or React state.
   */
  getTrackClock = (): TrackClockSample => ({
    absoluteCycle: this.getPlaybackPosition(),
    cps: this.editorInstance?.repl.scheduler?.cps ?? 0.5,
  });

  /** Start one frozen, cancellable scene query on the preview service. */
  queryTrackScene = (
    request: TrackSceneRequest,
    signal?: AbortSignal,
    onProgress?: (batch: TrackSceneBatch) => void,
  ): Promise<TrackSceneQueryResult> =>
    this.trackPreview.queryTrackScene(request, signal, onProgress);

  ensureFullScene = (request: TrackFullSceneRequest): void => {
    this.trackPreview.ensureFullScene(request);
  };

  prewarmFullScene = (request: TrackFullSceneRequest): void => {
    this.trackPreview.prewarmFullScene(request);
  };

  /**
   * Scroll the editor to a track's compiled source slot and highlight it
   * briefly. The track's range is only trusted while the editor document is
   * byte-for-byte the code that compile ran on — anything else (an unheard
   * edit, an unknown track, a missing view) is reported back so the UI can
   * refuse to scroll to a stale position instead of guessing one.
   */
  revealTrackSource = (trackId: string): TrackRevealStatus => {
    const view = this.editorInstance?.editor;
    if (!view) return 'unavailable';
    const source = this.trackPreview.trackSource(trackId);
    if (!source) return 'unknown-track';
    const doc = view.state.doc.toString();
    if (doc !== source.sourceCode) return 'stale-code';
    const range: TrackCodeRange = source.range;
    if (range.from < 0 || range.to > doc.length || range.from >= range.to) return 'unknown-track';
    revealTrackCode(view, range);
    return 'revealed';
  };

  /** Whether any compile, playback operation or export owns the engine right now. */
  private isRenameBusy(): boolean {
    return this.playPromise !== null
      || this.activePlayGeneration !== null
      || this.playbackRecovery !== null
      || this.trackPreviewPreparation !== null
      || this.compileBusy
      || this.isInitializing
      || !this.isAudioInitialized;
  }

  /** Reordering can happen during playback, but not while another edit or compile is in flight. */
  private isTrackReorderBusy(): boolean {
    return this.playPromise !== null
      || this.activePlayGeneration !== null
      || this.playbackRecovery !== null
      || this.trackPreviewPreparation !== null
      || this.compileBusy
      || this.isInitializing
      || !this.isAudioInitialized;
  }

  getTrackReorderAvailability = (publishedCode: string): TrackReorderAvailability => {
    const view = this.editorInstance?.editor;
    const context = this.trackPreview.renameContext();
    if (!view || !context || !this.isReady) return 'unavailable';
    const editorCode = view.state.doc.toString();
    return editorCode === context.code && publishedCode === context.code ? 'ready' : 'stale-code';
  };

  // Only a confirmed editor transaction advances this revision.
  private editRevision = 0;
  get trackEditRevision(): number { return this.editRevision; }

  private gridOwner?: GridBinding;
  bindGrid = (owner: GridBinding) => {
    this.gridOwner = owner;
    return () => { if (this.gridOwner === owner) this.gridOwner = undefined; };
  };

  changeGrid = (id: string, source: string, generation: number, before: GridSettings | null, after: GridSettings | null) => {
    const view = this.editorInstance?.editor as EditorView | undefined;
    const owner = this.gridOwner;
    if (!owner || owner.id !== id || !view || this.trackPreview.mappingEpoch !== generation ||
        this.trackPreview.mappingCode !== source || this.code !== source || view.state.doc.toString() !== source) return;
    view.dispatch(gridTransaction({ owner, before, after }));
  };

  // Use the live editor history even while its document is hidden. Never
  // dispatch a neighbouring ordinary edit or a different piece's transaction.
  trackHistory = (forward: boolean, probe = false): boolean => {
    const view = this.editorInstance?.editor as EditorView | undefined;
    const source = this.trackPreview.mappingCode;
    if (!view || !source || this.isRenameBusy() || view.state.doc.toString() !== source) return false;
    let applied = false;
    (forward ? redo : undo)({
      state: view.state,
      dispatch: transaction => {
        const grid = gridEdit(transaction);
        if (grid) {
          if (grid.owner !== this.gridOwner) return;
          if (!probe) view.dispatch(transaction);
          applied = true;
          return;
        }
        const next = transaction.newDoc.toString();
        const version = this.renameLedger.match(source, next, this.trackPreview.mappingEpoch);
        if (!version) return;
        if (probe) { applied = true; return; }
        const scheduler = this.editorInstance?.repl.scheduler;
        const previous = scheduler?.cps;
        try {
          if (version.tempoCps !== undefined && !this.setTrackRate(version.tempoCps)) return;
          view.dispatch(transaction);
          applied = view.state.doc.toString() === next;
        } catch {
          applied = view.state.doc.toString() === next;
        } finally {
          if (!applied && version.tempoCps !== undefined && previous) this.setTrackRate(previous);
        }
      },
    });
    return applied;
  };

  // Cyclist changes rate at the next unqueried arc. No pattern replacement,
  // seek, playback restart or sample playbackRate change is involved.
  private setTrackRate(cps: number): boolean {
    const scheduler = this.editorInstance?.repl.scheduler;
    if (!scheduler?.setCps) return false;
    if (scheduler.cps === cps) return true;
    try {
      const end = scheduler.lastEnd;
      const start = this._state.isPlaying ? this.positionAtRateChange() : undefined;
      scheduler.setCps(cps);
      if (scheduler.cps !== cps) return false;
      const raw = start === undefined ? undefined : scheduler.now?.();
      this.rateBridge = start !== undefined && raw !== undefined && end !== undefined && end > raw && end > start
        ? { scheduler, start, raw, end } : null;
      return true;
    } catch {
      return false;
    }
  }

  acceptsTrackRate = (cps: number): boolean => {
    const repl = this.editorInstance?.repl;
    const scheduler = repl?.scheduler;
    if (!scheduler?.setCps || !scheduler.cps) return false;
    // A layout switch can mount a fresh, idle REPL with a placeholder rate.
    return Math.abs(scheduler.cps - cps) <= 1e-8 ||
      (repl?.state?.activeCode === REPL_PLACEHOLDER_CODE
        && !this._state.isPlaying && !this._state.isPaused && !scheduler.started);
  };

  changeTrackTempo = (source: string, generation: number, map: MusicMap, bpm: number): boolean => {
    const editor = this.editorInstance;
    const view = editor?.editor as TrackRenameView | undefined;
    const context = this.trackPreview.renameContext();
    const scheduler = editor?.repl.scheduler;
    if (!editor || !view || !this.isReady || this.isRenameBusy() || !context ||
        generation !== this.trackPreview.mappingEpoch || context.code !== source ||
        this._state.code !== source || view.state.doc.toString() !== source ||
        !scheduler?.cps || !this.acceptsTrackRate(map.cps)) return false;
    const previousRate = scheduler.cps;
    const patch = tempoPatch(source, map, bpm);
    if (!patch || patch.to > context.stackRange.from) return false;
    const delta = patch.insert.length - patch.to;
    const shift = ({ from, to }: { from: number; to: number }) => ({ from: from + delta, to: to + delta });
    const before = { ...context, tempoCps: map.cps };
    const after = {
      code: patch.next, tempoCps: patch.cps, stackRange: shift(context.stackRange),
      tracks: context.tracks.map(track => ({
        ...track,
        sourceRange: track.sourceRange && shift(track.sourceRange),
        markerRange: track.markerRange && shift(track.markerRange),
        nameRange: track.nameRange && shift(track.nameRange),
      })),
    };
    const revision = this.sourceRevision;
    const ownsEdit = () => this.editorInstance === editor && editor.editor === view &&
      editor.repl.scheduler === scheduler && this.sourceRevision === revision &&
      this.trackPreview.mappingEpoch === generation;
    this.renameLedger.begin(editor, after, generation);
    try {
      if (!this.setTrackRate(patch.cps) || !ownsEdit()) return false;
      try {
        dispatchTrackRename(view, { from: patch.from, to: patch.to, insert: patch.insert });
      } catch (error) {
        // A listener can throw after CodeMirror has committed the transaction.
        // Keep the diagnostic and verify the actual result without redispatch.
        console.warn('[strudel] Tempo editor dispatch threw', error);
      }
      if (!ownsEdit() || view.state.doc.toString() !== patch.next || scheduler.cps !== patch.cps) return false;
      if (this.renameLedger.consume(editor, patch.next, generation)) this.applyRenameVersion(after);
      if (!ownsEdit() || this.trackPreview.mappingCode !== patch.next ||
          this._state.code !== patch.next || this._state.activeCode !== patch.next ||
          scheduler.cps !== patch.cps) return false;
      this.renameLedger.record(before, after, generation);
      return true;
    } finally {
      // Clear only our pending entry. Never roll a newer transaction or
      // replacement piece back to the rate saved by this invocation.
      this.renameLedger.consume(editor, patch.next, generation);
      if (ownsEdit() && this.trackPreview.mappingCode === source) this.setTrackRate(previousRate);
    }
  };

  private applyRenameVersion(version: RenameVersion<PreviewTrack[]>): void {
    if (version.tempoCps !== undefined) {
      if (!this.setTrackRate(version.tempoCps)) return;
      const repl = this.editorInstance?.repl.state;
      if (repl) {
        repl.activeCode = version.code;
        repl.isDirty = false;
      }
      this._state = { ...this._state, activeCode: version.code };
    }
    this.editRevision++;
    this.trackPreview.applyRename(version);
    this._state = {
      ...this._state,
      code: version.code,
      isDirty: version.code !== this._state.activeCode,
    };
    this.stateCallbacks.forEach(cb => cb(this._state));
  }

  /**
   * Route a document change that the repl just reported: a track edit
   * transaction's own callback, or an undo/redo that lands exactly on a
   * registered version, syncs names and ranges without touching the
   * transport. Anything else belongs to the ordinary editing path.
   */
  private consumeRenameSync(nextCode: string): boolean {
    const editor = this.editorInstance;
    if (!editor) return false;
    const generation = this.trackPreview.mappingEpoch;
    const pending = this.renameLedger.consume(editor, nextCode, generation);
    if (pending) {
      this.applyRenameVersion(pending);
      return true;
    }
    const restored = this.renameLedger.match(this.trackPreview.mappingCode, nextCode, generation);
    if (restored) {
      this.applyRenameVersion(restored);
      return true;
    }
    return false;
  }

  /**
   * Rename one track by splicing exactly its `@layer` marker in the editor
   * document. No re-evaluation, no transport change, no audition reset: the
   * sounding pattern keeps coming from the compiled source while the preview
   * metadata and the session's saved code move to the mapped version.
   */
  renameTrack = (trackId: string, rawName: string): TrackRenameResult => {
    const editor = this.editorInstance;
    const view = editor?.editor as TrackRenameView | undefined;
    if (!editor || !view || !this.isReady) return { status: 'unavailable' };
    if (this.isRenameBusy()) return { status: 'busy' };
    const context = this.trackPreview.renameContext();
    if (!context) return { status: 'unavailable' };

    const doc = view.state.doc.toString();
    // The rename is only trusted against the version the mapping was last
    // confirmed on — never against a document carrying unheard edits.
    if (doc !== context.code) return { status: 'stale-code' };
    const track = context.tracks.find(t => t.id === trackId);
    if (!track) return { status: 'unknown-track' };

    if (rawName.trim() === track.name) return { status: 'unchanged', name: track.name };
    const validated = validateTrackName(rawName);
    if ('reason' in validated) return { status: 'invalid-name', reason: validated.reason };

    const built = buildTrackRename(
      { code: doc, tracks: context.tracks, stackRange: context.stackRange },
      trackId,
      validated.name,
    );
    if (built.status !== 'ok') {
      return built.status === 'invalid-name' ? built : { status: built.status };
    }

    const beforeVersion: RenameVersion<PreviewTrack[]> = { code: doc, tracks: [...context.tracks], stackRange: context.stackRange };
    const afterVersion: RenameVersion<PreviewTrack[]> = { code: built.nextCode, tracks: built.tracks, stackRange: built.stackRange };
    this.renameLedger.begin(editor, afterVersion, this.trackPreview.mappingEpoch);
    try {
      dispatchTrackRename(view, built.patch);
    } catch {
      this.renameLedger.abort();
      return { status: 'unavailable' };
    }
    if (view.state.doc.toString() !== built.nextCode) {
      this.renameLedger.abort();
      return { status: 'unavailable' };
    }
    // A wired editor already applied the version from inside its own update
    // callback; editors without that wiring get the same treatment here.
    if (this.renameLedger.pendingActive()) {
      this.renameLedger.abort();
      this.applyRenameVersion(afterVersion);
    }
    this.renameLedger.record(beforeVersion, afterVersion, this.trackPreview.mappingEpoch);
    return { status: 'renamed', name: validated.name };
  };

  /**
   * Reorder one track by moving the top-level stack argument in the editor.
   * The edit does not evaluate the code or touch the transport; the next
   * explicit play compiles the reordered source.
   */
  reorderTrack = (trackId: string, targetIndex: number): TrackReorderResult => {
    const editor = this.editorInstance;
    const view = editor?.editor as TrackRenameView | undefined;
    if (!editor || !view || !this.isReady) return { status: 'unavailable' };
    if (this.isTrackReorderBusy()) return { status: 'busy' };
    const context = this.trackPreview.renameContext();
    if (!context) return { status: 'unavailable' };

    const doc = view.state.doc.toString();
    if (doc !== context.code) return { status: 'stale-code' };
    const built = buildTrackReorder(
      { code: doc, tracks: context.tracks, stackRange: context.stackRange },
      trackId,
      targetIndex,
    );
    if (built.status !== 'ok') return built;

    const beforeVersion: RenameVersion<PreviewTrack[]> = {
      code: doc,
      tracks: [...context.tracks],
      stackRange: context.stackRange,
    };
    const afterVersion: RenameVersion<PreviewTrack[]> = {
      code: built.nextCode,
      tracks: built.tracks,
      stackRange: built.stackRange,
    };
    this.renameLedger.begin(editor, afterVersion, this.trackPreview.mappingEpoch);
    try {
      dispatchTrackRename(view, built.patch);
    } catch {
      this.renameLedger.abort();
      return { status: 'unavailable' };
    }
    if (view.state.doc.toString() !== built.nextCode) {
      this.renameLedger.abort();
      return { status: 'unavailable' };
    }
    if (this.renameLedger.pendingActive()) {
      this.renameLedger.abort();
      this.applyRenameVersion(afterVersion);
    }
    this.renameLedger.record(beforeVersion, afterVersion, this.trackPreview.mappingEpoch);
    return { status: 'reordered' };
  };

  private transportCallbacks: TransportCallback[] = [];
  private transportEvent: TransportEvent = { revision: 0, cycle: 0, seek: null, reason: 'apply' };
  // A seek the running scheduler accepted. While the scheduler has not yet
  // ticked up to it (a worker-based scheduler applies a seek on its next tick
  // message), the public position reflects the accepted target instead of the
  // stale read — otherwise the UI would show the target once and then flash
  // back to the old cycle.
  private acceptedSeekCycle: number | null = null;

  onTransportChange = (cb: TransportCallback): (() => void) => {
    this.transportCallbacks.push(cb);
    cb(this.transportEvent);
    return () => {
      this.transportCallbacks = this.transportCallbacks.filter(c => c !== cb);
    };
  };

  get transportSnapshot(): TransportEvent {
    return this.transportEvent;
  }

  private publishTransport(reason: TransportReason, cycle: number, seek: TransportEvent['seek'] = null): void {
    this.transportEvent = { revision: this.transportEvent.revision + 1, cycle, seek, reason };
    this.transportCallbacks.forEach(cb => cb(this.transportEvent));
  }

  private editorInstance: StrudelMirrorType | null = null;
  private containerElement: HTMLElement | null = null;
  private panelTheme: CodePanelTheme | null = null;
  private panelCanvas: CodePanelDrawContext | null = null;
  private panelAccent: CodePanelAccent | null = null;
  private autocompletionEnabled = false;
  private lineWrappingEnabled = false;
  private isAudioInitialized = false;
  private isInitializing = false;
  /**
   * Which editor generation is allowed to speak.
   *
   * Every `StrudelMirror` this service builds holds a `onUpdateState` closure
   * pointing back here, and nothing upstream ever takes that away. A replaced
   * instance that is still alive can therefore still write this service's
   * state — see `teardownEditor` for why one can survive at all. Bumped as the
   * new instance is built; callbacks carrying an older number are ignored.
   */
  private editorGeneration = 0;

  // Video mode: drive the Strudel scheduler clock from postMessage frame time
  // instead of AudioContext.currentTime, so mini-notation highlights work in
  // Remotion headless render without any WebAudio / sample loading.
  private readonly _isVideoMode: boolean = (() => {
    try { return window.self !== window.top; } catch { return true; }
  })();
  private _videoTime = 0;
  // [video] Remotion updates this value per frame via postMessage, replacing AudioContext.currentTime to drive highlighting
  setVideoTime = (t: number): void => { this._videoTime = t; };

  private masterLpfNode: BiquadFilterNode | null = null;
  private masterChainReady = false;
  private masterChainSettingUp = false;
  // The spectrum tap. Held here rather than rebuilt per read: an AnalyserNode
  // is a live graph node, and `sampleAudioSpectrum` is called from animation
  // frames.
  private analyserNode: AnalyserNode | null = null;
  private analyserBins: Uint8Array<ArrayBuffer> | null = null;
  private analyserSource: AudioNode | null = null;
  // Captured during prebake so the sampler can stay synchronous — an
  // `await import('superdough')` per frame would make it useless for driving
  // animation.
  private audioAccess: {
    getAudioContext: () => BaseAudioContext;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getSuperdoughAudioController: () => any;
  } | null = null;
  // Live monitor volume (0..1) is applied ONLY to live playback output —
  // never baked into offline renders or shared render cache keys.
  private currentMasterVolume = 1;
  // Live master LPF frequency is mirrored so offline renders reproduce tonal filtering.
  private currentMasterLpfHz = 20000;
  private cachedMixRender: CachedMixRender | null = null;
  private activeOfflineTask: Promise<void> = Promise.resolve();
  private pendingSeekCycle: number | null = null;
  private lastPlaybackCycle = 0;
  private playbackGeneration = 0;
  private activePlayGeneration: number | null = null;
  private playbackRecovery: PlaybackRecovery | null = null;
  private playPromise: Promise<boolean> | null = null;
  private queuedPlayPromise: Promise<boolean> | null = null;
  private queuedPlayRequest: {
    source: PlaybackSource;
    context: ReturnType<typeof analyticsContext>;
    signal?: AbortSignal;
  } | null = null;
  private stalePlayEditor: StrudelMirrorType | null = null;
  private editorCallbackToken: object | null = null;
  private sourceRevision = 0;
  private trackPreviewPreparation: { code: string; promise: Promise<void> } | null = null;
  // Set while a compile the rename path must wait out is running (live update,
  // WAV export) — playback operations already have their own guards.
  private compileBusy = false;
  // Trusted rename conversions for the current compile generation: the
  // transaction in flight plus the undo/redo history of confirmed renames.
  private renameLedger = new TrackRenameLedger<PreviewTrack[]>();
  /* Set when the pending seek was asked for by name (`seekToCycle`), so the
     progress bar hears about it once it lands; a rewind or a resume does not. */
  private announcePendingSeek = false;
  private seekListeners = new Set<(cycle: number) => void>();
  private singlePlaybackEnd: number | null = null;
  private singlePlaybackTimer: ReturnType<typeof setInterval> | undefined;
  private isOnboardingPlayback = false;
  private pageAudioRecovery: PageAudioRecovery | null = null;
  private _state: StrudelState = {
    playbackMode: readPlaybackMode(),
    code: '',
    activeCode: '',
    isPlaying: false,
    isPaused: false,
    error: null,
    engineReady: false,
    engineStatus: 'initializing',
    accentColor: null,
    isDirty: false,
    isStarting: false,
  };

  private stateCallbacks: StateCallback[] = [];

  static instance(): StrudelService {
    if (!StrudelService._instance) {
      StrudelService._instance = new StrudelService();
    }
    return StrudelService._instance;
  }

  constructor() {
    if (!this._isVideoMode && typeof window !== 'undefined' && typeof document !== 'undefined') {
      this.pageAudioRecovery = installPageAudioRecovery({
        getIsPlaying: () => this._state.isPlaying,
        getVisibilityState: () => document.visibilityState,
        shouldInterruptOnHidden: isTouchDevice,
        onPlaybackInterrupted: () => {
          this.invalidatePlaybackOperation();
          this.editorInstance?.repl.stop();
          this.pendingSeekCycle = null;
          this.lastPlaybackCycle = 0;
          this.notify({ isPlaying: false, isPaused: false });
        },
        requestUserResume: () => this.notify({ error: t('clickToResume'), isPlaying: false, isPaused: false }),
        windowTarget: window,
        documentTarget: document,
      });
    }
  }

  onStateChange(cb: StateCallback): () => void {
    this.stateCallbacks.push(cb);
    cb(this._state);
    return () => {
      this.stateCallbacks = this.stateCallbacks.filter(c => c !== cb);
    };
  }

  private readonly playbackTelemetry = new PlaybackTelemetry();
  private engineAttempt = { started: 0, context: analyticsContext(null), source: 'initial' };
  private engineFailureCode?: string;

  private notify(partial: Partial<StrudelState>): void {
    const previous = this._state;
    this._state = { ...this._state, ...partial };
    if (
      previous.isPlaying !== this._state.isPlaying ||
      previous.activeCode !== this._state.activeCode ||
      previous.playbackMode !== this._state.playbackMode
    ) {
      this.syncSinglePlayback();
    }
    this.playbackTelemetry.observe(previous, this._state);
    if (partial.engineStatus && partial.engineStatus !== previous.engineStatus && partial.engineStatus !== 'initializing') {
      emitTelemetry('engine_initialization_finished', {
        source: this.engineAttempt.source,
        outcome: partial.engineStatus === 'ready' ? 'success' : 'failed',
        error_code: partial.engineStatus === 'failed' ? this.engineFailureCode : undefined,
        duration_ms: Math.round(performance.now() - this.engineAttempt.started),
      }, this.engineAttempt.context);
    }
    this.stateCallbacks.forEach(cb => cb(this._state));
  }

  get isReady(): boolean {
    return this.isAudioInitialized && !!this.editorInstance;
  }

  get code(): string {
    return this._state.code;
  }

  /**
   * Read the document that is actually mounted in CodeMirror. The service
   * state is intentionally not a fallback here: it can be updated before a
   * replacement editor has committed its document, which is not enough to
   * confirm what the user can see.
   */
  getDisplayedCode = (): string | undefined => {
    try {
      const doc = this.editorInstance?.editor?.state?.doc;
      return doc?.toString();
    } catch {
      // A view can be torn down between reading the instance and its state.
      return undefined;
    }
  };

  setAutocompletionEnabled(enabled: boolean): void {
    this.autocompletionEnabled = enabled;
    this.editorInstance?.setAutocompletionEnabled(enabled);
  }

  setLineWrappingEnabled(enabled: boolean): void {
    this.lineWrappingEnabled = enabled;
    this.editorInstance?.setLineWrappingEnabled(enabled);
  }

  private prebake = async (): Promise<void> => {
    try {
      const { evalScope, Pattern, reify, noteToMidi, valueToMidi } = await import('@strudel/core');
      const { initAudioOnFirstClick, registerSynthSounds, samples, aliasBank, getAudioContext, getSuperdoughAudioController } = await import('superdough');

      preferPlaybackAudioSession();
      initAudioOnFirstClick();

      const loadModules = evalScope(
        import('@strudel/core'),
        import('@strudel/codemirror'),
        import('@strudel/draw'),
        import('@strudel/mini'),
        import('@strudel/tonal'),
        import('@strudel/webaudio'),
      );

      if (this._isVideoMode) {
        // Video/headless render: only load pattern evaluation modules.
        // Skip WebAudio init and remote sample downloads — they freeze the
        // Remotion headless Chrome page and are not needed for screenshot rendering.
        await loadModules;
      } else {
        await Promise.all([
          loadModules,
          registerSynthSounds(),
          loadSampleIndex(samples, '/sample-index/dirt-samples.json'),
          samples(FEATURED_SAMPLE_INDEX),
          loadSampleIndex(samples, '/sample-index/tidal-drum-machines.json'),
          loadSampleIndex(samples, '/sample-index/piano.json'),
          loadSampleIndex(samples, '/sample-index/vcsl.json'),
          loadSampleIndex(samples, '/sample-index/mridangam.json'),
        ]);
        await loadSampleIndex(samples, '/sample-index/uzu-drumkit.json');
        await aliasBank('/sample-index/tidal-drum-machines-alias.json');
        registerSoundfonts();
        (window as unknown as Record<string, unknown>).getAudioContext = getAudioContext;
        (window as unknown as Record<string, unknown>).getSuperdoughAudioController = getSuperdoughAudioController;
        this.audioAccess = { getAudioContext, getSuperdoughAudioController };
        (window as unknown as Record<string, unknown>).recordLive = (sec: number, name?: string) =>
          this.recordLive(sec, name);
        // `public/animation/galaxy-ascii.html` runs same-origin in the viz
        // pane's iframe and already reaches across `window.parent` for
        // `getAudioContext`/`getSuperdoughAudioController` above — this is the
        // same channel, for the same reason: no postMessage round trip needed
        // when the two windows can call straight into each other. Read live
        // (not captured once) since the accent latches and resets over a
        // single piece's playback, long after this assignment runs.
        (window as unknown as Record<string, unknown>).getStrudelAccentColor = () => this._state.accentColor;
      }

      const { getPunchcardPainter } = await import('@strudel/draw');
      registerPunchcardBlur(Pattern.prototype, getPunchcardPainter);

      // Register .piano() pattern method (from strudel packages/repl/prebake.mjs)
      const maxPan = noteToMidi('C8');
      const panwidth = (pan: number, width: number) => pan * width + (1 - width) / 2;
      if (!Pattern.prototype.piano) {
        Pattern.prototype.piano = function () {
          return this.fmap((v: Record<string, unknown>) => ({ ...v, clip: v['clip'] ?? 1 }))
            .s('piano')
            .release(0.1)
            .fmap((value: Record<string, unknown>) => {
              const midi = valueToMidi(value);
              const pan = panwidth(Math.min(Math.round(midi) / maxPan, 1), 0.5);
              return { ...value, pan: ((value['pan'] as number) || 1) * pan };
            });
        };
      }

      // Register .theme() — strudel.cc has it, no published @strudel package
      // does, and a piece pasted from there dies at eval with
      // "arrange(...).theme is not a function" before a note sounds.
      //
      // Assigned to the prototype rather than declared with `register()`: that
      // would patternify the argument into the hap structure, making the theme
      // name part of the music. `punchcard` and `pianoroll` sidestep it the
      // same way.
      if (!Pattern.prototype.theme) {
        const applyTheme = (name: string) => this.panelTheme?.apply(name);
        Pattern.prototype.theme = function (this: StrudelPattern, themePattern: unknown) {
          return this.onPaint(createThemePainter(reify(themePattern), applyTheme));
        };
      }

      this.isAudioInitialized = true;
      this.notify({ engineReady: true, engineStatus: 'ready', error: null });
    } catch (error) {
      console.error('[strudel] Audio engine initialization failed', error);
      this.isAudioInitialized = false;
      this.engineFailureCode = analyticsError(error).error_code;
      this.notify({ engineReady: false, engineStatus: 'failed', error: t('engineFailedRetry') });
      throw error;
    }
  };

  /**
   * Take a replaced editor out of the world.
   *
   * `StrudelMirror` has no teardown of its own, and none of what it owns is
   * anchored to the DOM node React removes: the Cyclist's clock keeps ticking,
   * keeps querying the pattern, and keeps triggering voices through the one
   * shared superdough output. So a replaced instance goes on *sounding* — and,
   * because it is still listening on `document`, answers the `start-repl` the
   * next instance fires when it starts by stopping itself, which reports
   * `started: false` back into this service through its own still-live
   * `onUpdateState`. That is how the transport came to be playing while the
   * studio bar and the reading's widgets showed a play button: the sound was
   * the new engine's, and the state was the old engine's last word.
   *
   * Every step is optional-called: the fakes in the tests implement only the
   * parts of `StrudelMirror` the case under test needs.
   */
  private teardownEditor(instance: StrudelMirrorType): void {
    // Silence first, so nothing is left sounding with no transport to reach it.
    try { instance.repl?.stop?.(); } catch { /* already gone */ }
    try { instance.drawer?.stop?.(); } catch { /* never started */ }

    if (typeof document !== 'undefined') {
      const listeners: [string, EventListener | undefined][] = [
        ['start-repl', instance.onStartRepl],
        ['repl-evaluate', instance.onEvaluateRequest],
        ['repl-stop', instance.onStopRequest],
        ['repl-toggle-comment', instance.onToggleComment],
      ];
      for (const [type, listener] of listeners) {
        if (listener) document.removeEventListener(type, listener);
      }
    }

    if (instance.editor) disposeTrackNavigation(instance.editor);
    try { instance.editor?.destroy?.(); } catch { /* view already detached */ }
    instance.dispose?.();
  }

  attach = async (container: HTMLElement): Promise<void> => {
    if (this.containerElement === container && this.editorInstance) return;
    if (this.isInitializing) return;

    this.editorCallbackToken = null;
    // A new editor instance invalidates every registered rename transaction.
    this.renameLedger.clear();
    if (this._state.engineStatus !== 'initializing' || this.engineAttempt.started === 0) {
      this.engineAttempt = { started: performance.now(), context: analyticsContext(null), source: 'initial' };
    }
    this.containerElement = container;
    this.isInitializing = true;
    this.notify({ engineReady: false, engineStatus: 'initializing', error: null });
    try {
      const { StrudelMirror, compartments, themes } = await import('@strudel/codemirror');
      const availableThemes = {
        ...themes,
        amberText: amberTextTheme,
        emberText: emberTextTheme,
      };
      const { transpiler } = await import('@strudel/transpiler');
      cachedTranspiler = transpiler;
      const { getDrawContext } = await import('@strudel/draw');

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let defaultOutput: any;
      let getTimeFn: () => number;

      if (this._isVideoMode) {
        // [video] Remotion headless render: disable audio output, use frame time instead of AudioContext clock
        defaultOutput = async () => {};
        getTimeFn = () => this._videoTime;
      } else {
        const { webaudioOutput } = await import('@strudel/webaudio');
        const { getAudioContext } = await import('superdough');
        defaultOutput = (hap: StrudelHap, deadline: number, duration: number, cps: number, time: number) => {
          // Cyclist sends events ahead of the audio clock. Drop the next
          // pass's onsets even before the transport reaches the stop point.
          if (this.singlePlaybackEnd !== null && Number(hap.whole?.begin) >= this.singlePlaybackEnd) return;
          return webaudioOutput(hap, deadline, duration, cps, time);
        };
        getTimeFn = () => getAudioContext().currentTime;
      }

      const currentCode = this._state.code;

      if (this.editorInstance) {
        // Before the view goes away, while it can still take a transaction:
        // otherwise a theme left over from the last piece keeps its custom
        // properties on the old panel.
        this.panelTheme?.reset();
        this.panelTheme = null;
        // Torn down *before* the generation is bumped below, deliberately: the
        // stop this performs is the last thing the outgoing engine has to say,
        // it is true (the sound really is ending), and nothing else would put
        // the transport state back to stopped for the silent engine replacing
        // it.
        this.teardownEditor(this.editorInstance);
        this.editorInstance = null;
      }

      // Stops tracking the outgoing panel's size — `innerHTML = ''` below
      // removes the canvas as a DOM node either way, but not the ResizeObserver
      // watching it.
      this.panelCanvas?.dispose();

      this.containerElement.innerHTML = '';

      this.panelCanvas = createCodePanelDrawContext({ panel: this.containerElement, getDrawContext });
      this.panelAccent = createCodePanelAccent((color) => this.notify({ accentColor: color }));

      // strudel.cc's own value — was [0, -2], which nothing here had ever
      // exercised. It only matters once a piece registers a painter:
      // `.punchcard()`, `.pianoroll()`, and now `.theme()`. `afterEval` forces
      // the Drawer's own drawTime to [0, 0] otherwise (codemirror dist:
      // `pattern.getPainters().length ? this.drawTime : [0, 0]`), so a piece
      // with no painter never read this value, which is why [0, -2] went
      // unnoticed. Once a painter *is* registered, this feeds the Drawer's
      // `ve()`, which turns it into the `cycles`/`playhead` those painters
      // draw with. [0, -2] computed to `cycles: -2, playhead: 0` — an
      // inverted, zero-width window — which is what made a piece calling
      // `.punchcard()` render as flickering blocks pinned to one edge instead
      // of scrolling. [-2, 2] computes to `cycles: 4, playhead: 0.5`: two
      // cycles of trailing history, two of lookahead, centred — the window
      // strudel.cc's own painters scroll through.
      const drawTime: [number, number] = [-2, 2];
      const editorCallbackToken = {};
      this.editorCallbackToken = editorCallbackToken;
      const isCurrentEditorCallback = () => this.editorCallbackToken === editorCallbackToken;

      // From here only the instance about to be built may write this service's
      // state; anything still holding an older number is talking about an
      // engine that no longer exists.
      const generation = ++this.editorGeneration;
      let hadIsolatedPunchcard = false;

      const editor = new StrudelMirror({
        root: this.containerElement,
        initialCode: currentCode,
        transpiler: (code: string, options: Parameters<typeof transpiler>[1]) => {
          const result = transpiler(code, options);
          if (!isCurrentEditorCallback()) return result;
          return { ...this.trackPreview.prepare(code, result), sourceRevision: this.sourceRevision };
        },
        afterEval: ({ pattern, meta }: { pattern: PreviewPattern; meta?: Parameters<TrackPreview['commit']>[1] & { sourceRevision?: number } }) => {
          if (!isCurrentEditorCallback()) return;
          // setCode can replace a work while safeEval is still resolving.
          if (meta?.sourceRevision !== undefined && meta.sourceRevision !== this.sourceRevision) return;
          const previous = this.trackPreview.mappingEpoch;
          this.trackPreview.commit(pattern, meta);
          // A committed compile rebuilds the mapping from the new source:
          // pending renames and old-generation history must not leak into it.
          if (previous !== this.trackPreview.mappingEpoch) this.renameLedger.clear();
        },
        defaultOutput: (hap: PreviewHap, deadline: number, duration: number, cps: number, time: number) => {
          if (!isCurrentEditorCallback()) return;
          if (this.trackPreview.isAudible(hap)) return defaultOutput(hap, deadline, duration, cps, time);
        },
        getTime: getTimeFn,
        drawTime,
        drawContext: this.panelCanvas.context, // scoped to the panel — see codepanel-canvas.ts
        // Runs every frame during playback with the Drawer's own visibleHaps,
        // whether or not the piece registers a painter. Replicates upstream's
        // default `draw()` (`painters.forEach(p => p(drawContext, time, haps,
        // drawTime))` — codemirror dist) so `.punchcard()` etc. keep working,
        // and piggybacks the accent-colour sampling on the same frame instead
        // of a second, redundant animation loop — see codepanel-accent.ts.
        onDraw: (haps: unknown[], time: number, painters?: ((...args: unknown[]) => void)[]) => {
          if (generation !== this.editorGeneration) return;
          const hasIsolatedPunchcard = Boolean(painters?.some((paint) =>
            (paint as ((...args: unknown[]) => void) & { __oddenovaIsolatedPunchcard?: boolean })
              .__oddenovaIsolatedPunchcard,
          ));
          if (hasIsolatedPunchcard && !hadIsolatedPunchcard) {
            // A previously unblurred punchcard drew directly onto this canvas.
            // Clear that one-time legacy frame before the isolated layer takes over.
            const canvas = this.panelCanvas?.context.canvas;
            if (canvas) this.panelCanvas?.context.clearRect(0, 0, canvas.width, canvas.height);
          }
          hadIsolatedPunchcard = hasIsolatedPunchcard;
          if (this.containerElement) clearPunchcardBlurLayers(this.containerElement);
          painters?.forEach((paint) => paint(this.panelCanvas?.context, time, haps, drawTime));
          this.panelAccent?.sample(haps as Parameters<CodePanelAccent['sample']>[0], time);
        },
        onUpdateState: (state: StrudelReplState) => {
          if (generation !== this.editorGeneration || !isCurrentEditorCallback()) return;
          this.handleReplUpdateState(state);
        },
        onError: (error: Error) => {
          if (generation !== this.editorGeneration || !isCurrentEditorCallback()) return;
          markTelemetryError(error);
          this.notify({ error: error.message });
        },
        prebake: this.prebake,
      });
      this.editorInstance = editor;
      editor.setAutocompletionEnabled(this.autocompletionEnabled);
      editor.setLineWrappingEnabled(this.lineWrappingEnabled);
      editor.changeSetting('isTabIndentationEnabled', true);
      if (editor.editor) {
        installOddenovaSyntaxHighlight(editor.editor, compartments.theme);
        // `.theme()` and the default highlight share one compartment, so the
        // two have to agree on who holds it — hence the same pair of arguments.
        this.panelTheme = createCodePanelTheme({
          editor: editor.editor,
          themeCompartment: compartments.theme,
          themes: availableThemes,
        });
        installCodeEditorScrollMargins(editor.editor);
        installCodeEditorReadOnly(editor.editor);
        // Long note / velocity / release runs fold into one-line summaries;
        // the text itself is untouched — see code-editor-data-folding.ts.
        installCodeEditorDataFolding(editor.editor);
        // Keeps the completion popup inside the editor instead of under the
        // control bar — see code-editor-tooltip-bounds.ts.
        installCodeEditorTooltipBounds(editor.editor);
        // Track-name → code navigation: highlight + scrollIntoView, cleared on
        // edit or after ~1.2s — see code-editor-track-navigation.ts.
        installCodeEditorTrackNavigation(editor.editor);
        installGridHistory(editor.editor, () => this.editorInstance === editor ? this.gridOwner : undefined);
      }

      // Sync REPL internal state with initial code
      this.editorInstance?.repl.setCode(currentCode);
    } catch (error) {
      console.error('[strudel] Audio engine attachment failed', error);
      this.isAudioInitialized = false;
      this.engineFailureCode = analyticsError(error).error_code;
      this.notify({ engineReady: false, engineStatus: 'failed', error: t('engineFailedRetry') });
      throw error;
    } finally {
      this.isInitializing = false;
    }
    // engineReady is set by prebake() after all modules load
  };

  /**
   * The repl's own state callback, one level below the editor callback guard:
   * the single place editor documents turn into service state. A stop or edit
   * can invalidate an evaluate that is already in flight — its scheduler
   * callback may still arrive after the caller has moved on, and must not
   * resurrect playback or overwrite the current editor state.
   */
  private handleReplUpdateState(state: StrudelReplState): void {
    if (this.stalePlayEditor === this.editorInstance) {
      if (state.started) {
        const scheduler = this.editorInstance?.repl.scheduler;
        if (typeof scheduler?.stop === 'function') scheduler.stop();
        else this.editorInstance?.repl.stop();
      }
      return;
    }
    const evalError = state.evalError;
    const error = evalError ? getErrorMessage(evalError) : null;
    const nextCode = state.code ?? this._state.code;
    const didCodeChange = nextCode !== this._state.code;
    // A rename transaction (or its undo/redo) reports itself here with the
    // exact registered text: sync names and keep the transport and pause
    // state exactly as they are. Every other edit rewinds.
    const trackEditApplied = didCodeChange ? this.consumeRenameSync(nextCode) : false;
    if (didCodeChange && !trackEditApplied) this.rewindOnCodeChange(state.started ?? false);
    const replActiveCode = trackEditApplied ? this._state.activeCode : state.activeCode;
    const nextActiveCode =
      typeof replActiveCode !== 'string' || replActiveCode === REPL_PLACEHOLDER_CODE
        ? this._state.activeCode
        : replActiveCode;
    this.notify({
      code: nextCode,
      activeCode: nextActiveCode,
      isPlaying: state.started ?? false,
      isStarting: !state.started && this._state.isStarting,
      isPaused: trackEditApplied ? this._state.isPaused : didCodeChange || state.started ? false : this._state.isPaused,
      isDirty: trackEditApplied ? nextCode !== nextActiveCode : state.isDirty ?? false,
      error,
    });
  }

  private setupMasterChain = async (): Promise<void> => {
    if (this.masterChainReady || this.masterChainSettingUp) return;
    this.masterChainSettingUp = true;
    try {
      const { getAudioContext, getSuperdoughAudioController } = await import('superdough');
      const ctx = getAudioContext();
      if (isOfflineAudioContext(ctx)) {
        this.masterChainSettingUp = false;
        return;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const controller = getSuperdoughAudioController() as any;
      const destGain: GainNode = controller.output.destinationGain;

      if (destGain.gain && 'value' in destGain.gain) {
        destGain.gain.value = normalizeMonitorVolume(this.currentMasterVolume);
      }

      const lpfNode = ctx.createBiquadFilter();
      lpfNode.type = 'lowpass';
      lpfNode.frequency.value = this.currentMasterLpfHz;
      this.masterLpfNode = lpfNode;

      safeDisconnect(destGain, ctx.destination);
      destGain.connect(lpfNode);
      lpfNode.connect(ctx.destination);
      this.masterChainReady = true;
    } catch {
      this.masterChainSettingUp = false;
    }
  };

  private rebuildMasterChain = async (): Promise<void> => {
    this.masterChainReady = false;
    this.masterChainSettingUp = false;
    this.masterLpfNode = null;
    await this.setupMasterChain();
  };

  private resetLiveAudioGraph = async (): Promise<void> => {
    const {
      getAudioContext,
      setAudioContext,
      setSuperdoughAudioController,
      getSuperdoughAudioController,
      clearNodePools,
      resetGlobalEffects,
      initAudio,
    } = await import('superdough');

    const currentCtx = getAudioContext() as AudioContext & { state: SafariAudioContextState };
    this.editorInstance?.repl.stop();

    if (!isOfflineAudioContext(currentCtx) && currentCtx.state !== 'closed' && typeof currentCtx.close === 'function') {
      try { await currentCtx.close(); } catch { /* Safari may reject close while interrupted */ }
    }

    setAudioContext(null);
    setSuperdoughAudioController(null);
    clearNodePools();
    resetGlobalEffects();
    registerSoundfonts();

    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).getAudioContext = getAudioContext;
      (window as unknown as Record<string, unknown>).getSuperdoughAudioController = getSuperdoughAudioController;
    }

    const nextCtx = getAudioContext() as AudioContext & { state: SafariAudioContextState };
    if (!isOfflineAudioContext(nextCtx) && nextCtx.state !== 'running') {
      await nextCtx.resume();
    }

    await initAudio({ maxPolyphony: 128, multiChannelOrbits: false });
    await this.rebuildMasterChain();
    await this.setMasterVolume(this.currentMasterVolume);
    await this.setMasterLPF(this.currentMasterLpfHz);
  };

  /**
   * Bring the shared audio graph up for whoever is about to play. The context,
   * the master chain and the sample banks belong to this module even when the
   * scheduler asking for them does not — superdough is one audio backend, and
   * a second one is not a thing this app can have.
   */
  prepareAudioForPlayback = async (): Promise<void> => {
    await this.ensurePlayableAudioGraph();
    void this.setupMasterChain();
  };

  /**
   * What the audition page needs to know about each name before it is
   * pressed: whether it takes a note, and how many recordings `n` can pick
   * between. Read off superdough's own sound map, so it describes what is
   * actually registered rather than what the allowlist expects. A name the
   * map does not hold comes back absent.
   */
  describeSounds = async (names: readonly string[]): Promise<Record<string, SoundInfo>> => {
    const { soundMap } = await import('superdough');
    const registered = soundMap.get() as Record<string, { data?: RegisteredSoundData } | undefined>;
    const described: Record<string, SoundInfo> = {};
    for (const name of names) {
      const info = describeRegisteredSound(registered[name.toLowerCase()]?.data, name);
      if (info) described[name] = info;
    }
    return described;
  };

  /* Sound, variant and pitch combinations whose audio has already been fetched. */
  private warmedPreviews = new Set<string>();
  private auditionWorkletsReady = new WeakSet<BaseAudioContext>();

  /**
   * Sound one name once, now — the audition page's press. Straight to
   * superdough, the way a single hap would be: no pattern, no scheduler, and
   * so no claim on the transport, which stays with whatever owns it.
   *
   * Superdough schedules against the time it is handed and only then waits for
   * the audio to download, so a sound heard for the first time would start
   * late and come in with its head already cut off. The first press of each
   * recording therefore triggers it once silently, which resolves only once
   * the audio is in, and then plays it for real against a fresh clock.
   */
  previewSound = async (
    name: string,
    options: SoundPreviewOptions = {},
  ): Promise<void> => {
    options.signal?.throwIfAborted();
    if (!this.isAudioInitialized) throw new Error(t('engineStarting'));
    await this.prepareAudioForPlayback();
    const { superdough, getAudioContext, getSound, loadWorklets } = await import('superdough');
    const data = getSound(name)?.data;
    const info = describeRegisteredSound(data, name);
    if (options.exact && (!info || (options.variant ?? 0) >= info.variants)) {
      throw new Error(t('auditionUnavailable'));
    }
    const play = buildPreviewEvent(name, info, options);

    if (data?.type === 'synth' && WORKLET_PREVIEW_SYNTHS.has(name.toLowerCase())) {
      const context = getAudioContext();
      if (!this.auditionWorkletsReady.has(context)) {
        await loadWorklets();
        this.auditionWorkletsReady.add(context);
      }
      // Oscillators are generated on demand and have no sample to prefetch.
      options.signal?.throwIfAborted();
      await superdough(play.value, getAudioContext().currentTime + PREVIEW_LEAD_SECONDS, play.duration);
      return;
    }

    const key = `${name}:${play.value.n ?? ''}:${play.value.note ?? ''}`;
    if (!this.warmedPreviews.has(key)) {
      options.signal?.throwIfAborted();
      await superdough({ ...play.value, gain: 0 }, getAudioContext().currentTime + PREVIEW_LEAD_SECONDS, play.duration);
      this.warmedPreviews.add(key);
    }
    options.signal?.throwIfAborted();
    await superdough(play.value, getAudioContext().currentTime + PREVIEW_LEAD_SECONDS, play.duration);
  };

  /**
   * A chord, as `previewSound` plays a note: every note at once on `name`.
   * Only the first note joins the audition cut group, so it still silences
   * the last audition without the chord's own notes cutting one another.
   */
  previewChord = async (
    name: string,
    options: { variant?: number; notes: readonly string[] },
  ): Promise<void> => {
    if (!this.isAudioInitialized) throw new Error(t('engineStarting'));
    if (!options.notes.length) return;
    await this.prepareAudioForPlayback();
    const { superdough, getAudioContext, getSound } = await import('superdough');
    const info = describeRegisteredSound(getSound(name)?.data, name);
    const events = options.notes.map((note, index) => {
      const event = buildPreviewEvent(name, info, { variant: options.variant, note });
      if (index > 0) delete (event.value as { cut?: number }).cut;
      return event;
    });
    const key = `${name}:${events[0].value.n ?? ''}:chord`;
    if (!this.warmedPreviews.has(key)) {
      await Promise.all(events.map(event =>
        superdough({ ...event.value, gain: 0 }, getAudioContext().currentTime + PREVIEW_LEAD_SECONDS, event.duration)));
      this.warmedPreviews.add(key);
    }
    const at = getAudioContext().currentTime + PREVIEW_LEAD_SECONDS;
    await Promise.all(events.map(event => superdough(event.value, at, event.duration)));
  };

  private ensurePlayableAudioGraph = async (): Promise<void> => {
    if (this._isVideoMode) return;

    const { getAudioContext } = await import('superdough');
    const ctx = getAudioContext() as AudioContext & { state: SafariAudioContextState };
    if (isOfflineAudioContext(ctx)) return;

    if (ctx.state === 'closed') {
      await this.resetLiveAudioGraph();
      return;
    }

    try {
      await ensureAudioContextResumed();
    } catch {
      await this.resetLiveAudioGraph();
      return;
    }

    const resumedCtx = getAudioContext() as AudioContext & { state: SafariAudioContextState };
    if (!isOfflineAudioContext(resumedCtx) && resumedCtx.state !== 'running') {
      await this.resetLiveAudioGraph();
    }
  };

  private isLikelyAudioGraphError(error: unknown): boolean {
    const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
    return /AudioContext|AudioNode|InvalidAccessError|interrupted|suspended|closed/i.test(message);
  }

  setMasterVolume = async (value: number): Promise<void> => {
    const clamped = normalizeMonitorVolume(value);
    this.currentMasterVolume = clamped;
    const { getAudioContext, getSuperdoughAudioController } = await import('superdough');
    if (isOfflineAudioContext(getAudioContext())) return;
    await this.setupMasterChain();
    const liveCtx = getAudioContext();
    if (isOfflineAudioContext(liveCtx)) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const controller = getSuperdoughAudioController() as any;
    const destGain: GainNode | undefined = controller?.output?.destinationGain;
    if (destGain?.gain) {
      if (typeof destGain.gain.setTargetAtTime === 'function') {
        destGain.gain.setTargetAtTime(clamped, liveCtx.currentTime ?? 0, 0.05);
      } else {
        destGain.gain.value = clamped;
      }
    }
  };

  setMasterLPF = async (freq: number): Promise<void> => {
    this.currentMasterLpfHz = freq;
    const { getAudioContext } = await import('superdough');
    if (isOfflineAudioContext(getAudioContext())) return;
    await this.setupMasterChain();
    const liveCtx = getAudioContext();
    if (isOfflineAudioContext(liveCtx)) return;
    if (this.masterLpfNode?.frequency) {
      if (typeof this.masterLpfNode.frequency.setTargetAtTime === 'function') {
        this.masterLpfNode.frequency.setTargetAtTime(freq, liveCtx.currentTime ?? 0, 0.01);
      } else {
        this.masterLpfNode.frequency.value = freq;
      }
    }
  };

  /**
   * The node the tap listens to: the last one before the speakers.
   *
   * The master LPF when the chain is up, so closing the filter reads as the
   * music getting duller and quieter rather than as nothing having happened;
   * the destination gain before that, which also means muting reads as silence.
   */
  private analyserSourceNode(): AudioNode | null {
    if (this.masterLpfNode) return this.masterLpfNode;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const controller = this.audioAccess?.getSuperdoughAudioController() as any;
    return (controller?.output?.destinationGain as AudioNode | undefined) ?? null;
  }

  /**
   * The tap, built on first use and re-tapped whenever the graph underneath it
   * changes — a WAV export replaces the whole AudioContext, and rebuilding the
   * master chain replaces the node we were listening to. An analyser left
   * attached to either would keep returning silence forever.
   */
  private ensureAnalyser(): AnalyserNode | null {
    const access = this.audioAccess;
    if (!access) return null;

    try {
      const ctx = access.getAudioContext();
      if (this._isVideoMode || isOfflineAudioContext(ctx)) return null;
      if (this.analyserNode && this.analyserNode.context !== ctx) {
        this.analyserNode = null;
        this.analyserBins = null;
        this.analyserSource = null;
      }

      const source = this.analyserSourceNode();
      if (!source) return null;
      if (this.analyserNode && this.analyserSource === source) return this.analyserNode;

      if (this.analyserSource && this.analyserNode) {
        safeDisconnect(this.analyserSource, this.analyserNode);
      }

      const analyser = this.analyserNode ?? ctx.createAnalyser();
      analyser.fftSize = ANALYSER_FFT_SIZE;
      analyser.smoothingTimeConstant = ANALYSER_SMOOTHING;
      analyser.minDecibels = ANALYSER_MIN_DB;
      analyser.maxDecibels = ANALYSER_MAX_DB;
      // An analyser is a pass-through sink: nothing is connected downstream of
      // it, so the tap cannot colour or duplicate what reaches the speakers.
      source.connect(analyser);

      this.analyserNode = analyser;
      this.analyserSource = source;
      this.analyserBins = new Uint8Array(analyser.frequencyBinCount);
      return analyser;
    } catch {
      return null;
    }
  }

  /**
   * One frequency frame off the end of the live chain, or null while there is
   * nothing to listen to — before the engine has loaded, during a WAV export,
   * or in video mode.
   *
   * The returned bins are a buffer this service reuses, so read them before the
   * next call rather than holding on to them.
   */
  sampleAudioSpectrum = (): AudioSpectrum | null => {
    const analyser = this.ensureAnalyser();
    const bins = this.analyserBins;
    if (!analyser || !bins) return null;
    if ((analyser.context as AudioContext).state === 'closed') return null;

    analyser.getByteFrequencyData(bins);
    return { bins, nyquistHz: analyser.context.sampleRate / 2 };
  };

  setTempo = (bpm: number): void => {
    const cps = parseFloat(Math.max(0.05, Math.min(8, bpm / 240)).toFixed(6));
    const replacement = `setcps(${cps})`;

    // Surgical CodeMirror dispatch: replace only the tempo call so that
    // miniLocation decorations (the white position boxes) survive unchanged.
    // Full setCode() replaces the whole document and clears all decorations.
    // The parser finds the call in whichever form the code says it —
    // setcps(0.5), setcps(104/60/4), setcpm(120/4) — so a hand-written setcpm
    // is replaced, not left below a new setcps line where it would override it.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cmView = (this.editorInstance as any)?.editor as {
      state: { doc: { toString(): string } };
      dispatch: (tr: object) => void;
    } | undefined;

    if (cmView) {
      const code = cmView.state.doc.toString();
      const match = parseScore(code).setcpsMatch;
      if (match) {
        cmView.dispatch({ changes: { from: match.start, to: match.end, insert: replacement } });
      } else {
        cmView.dispatch({ changes: { from: 0, to: 0, insert: replacement + '\n' } });
      }
      // The EditorView's updateListener already synced editorInstance.code and repl.setCode.
      // Sync our internal _state so agent tools and history see the right code.
      this._state = { ...this._state, code: cmView.state.doc.toString() };
      this.stateCallbacks.forEach(cb => cb(this._state));
    } else {
      // Engine not yet mounted — patch internal state only (no editor to update)
      const code = this._state.code;
      const match = parseScore(code).setcpsMatch;
      const patched = match
        ? code.slice(0, match.start) + replacement + code.slice(match.end)
        : replacement + '\n' + code;
      if (patched !== code) this.notify({ code: patched });
    }

    // setcps is registered globally by @strudel/core via evalScope — apply immediately
    (window as unknown as Record<string, ((v: number) => void) | undefined>).setcps?.(cps);
  };

  /**
   * Turn the typist away without turning the program away — see
   * `code-editor-read-only.ts`. Used while the reading has an older take in the
   * window; `setCode` keeps working through it.
   */
  setReadOnly = (on: boolean): void => {
    const view = this.editorInstance?.editor;
    if (view) setCodeEditorReadOnly(view, on);
  };

  setCode = (code: string): void => {
    const didChange = code !== this._state.code;
    let invalidatedPlay = false;
    if (didChange) {
      if (this.activePlayGeneration !== null) {
        this.invalidatePlaybackOperation();
        invalidatedPlay = true;
      }
      this.sourceRevision++;
      this.trackPreviewPreparation = null;
      // A wholesale code replacement ends the current mapping generation:
      // no pending rename and no old history may act on the new document.
      this.renameLedger.clear();
      if (this._state.isPlaying) this.trackPreview.clearSolo();
      else this.trackPreview.reset();
      this.rewindOnCodeChange(this._state.isPlaying);
      // A different piece arrived; it does not inherit the last one's look.
      this.panelTheme?.reset();
      this.panelCanvas?.clear();
      this.panelAccent?.reset();
    }
    this._state = {
      ...this._state,
      code,
      ...(didChange ? { isPaused: false } : {}),
      ...(invalidatedPlay
        ? { isPlaying: false, isPaused: false, isDirty: code !== this._state.activeCode }
        : {}),
    };
    if (invalidatedPlay) this.stateCallbacks.forEach(cb => cb(this._state));
    if (this.editorInstance) {
      // Skip the full-document replace when content is unchanged — a redundant
      // setCode clears all CodeMirror decorations (miniLocation highlight boxes)
      // and shows up as a visible flash
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const cmView = (this.editorInstance as any)?.editor as { state: { doc: { toString(): string } } } | undefined;
      if (cmView?.state.doc.toString() !== code) this.editorInstance.setCode(code);
      if (invalidatedPlay) this.stopStalePlay(this.editorInstance);
    }
  };

  /**
   * Compile the current editor buffer for the track view without starting the
   * scheduler. Strudel's `evaluate(false)` still runs the exact same
   * transpiler/REPL path as playback, but leaves the transport stopped while
   * `afterEval` supplies TrackPreview with the queryable pattern.
   */
  prepareTrackPreview = async (): Promise<void> => {
    const code = this._state.code.trim();
    const editor = this.editorInstance;
    if (!code || !editor || this.trackPreview.snapshot.status !== 'idle') return;

    if (this.trackPreviewPreparation?.code === code) {
      await this.trackPreviewPreparation.promise;
      return;
    }

    const revision = this.sourceRevision;
    const promise = Promise.resolve().then(() => {
      if (editor === this.editorInstance && revision === this.sourceRevision) return editor.evaluate(false);
    });
    this.trackPreviewPreparation = { code, promise };
    try {
      await promise;
    } finally {
      if (this.trackPreviewPreparation?.promise === promise) this.trackPreviewPreparation = null;
    }
  };

  get playbackMode(): PlaybackMode {
    return this._state.playbackMode;
  }

  togglePlaybackMode = (): void => {
    const playbackMode = this.playbackMode === 'loop' ? 'once' : 'loop';
    try {
      window.localStorage.setItem(PLAYBACK_MODE_STORAGE_KEY, playbackMode);
    } catch {
      // The current page can still switch modes when storage is unavailable.
    }
    this.notify({ playbackMode });
  };

  private syncSinglePlayback(cycle = this.pendingSeekCycle ?? this.getPlaybackCycle() ?? this.lastPlaybackCycle): void {
    const code = this._state.activeCode || this._state.code;
    if (!this._state.isPlaying || this._state.playbackMode === 'loop' || this.isOnboardingPlayback || !code.trim()) {
      this.singlePlaybackEnd = null;
      clearInterval(this.singlePlaybackTimer);
      this.singlePlaybackTimer = undefined;
      return;
    }

    const loopCycles = getStrudelLoopCycles(code) || 1;
    this.singlePlaybackEnd = (Math.floor(cycle / loopCycles) + 1) * loopCycles;
    this.singlePlaybackTimer ??= setInterval(() => {
      const playhead = this.getPlaybackCycle();
      if (this.singlePlaybackEnd !== null && playhead !== null && playhead >= this.singlePlaybackEnd) {
        this.stop();
      }
    }, 25);
  }

  /**
   * Put the playhead on an absolute cycle, however far into the piece that is.
   * The playback progress bar normalizes its own progress against the
   * estimated loop first (`seekPlayback` below); the track timeline and time
   * keys in replies submit targets in the same absolute domain — a seek in a
   * later pass must not be folded back into the first one, and a target of L
   * (the piece's own end boundary) reaches the service as L and reads back per
   * the projection rules.
   *
   * Publishing the accepted position and refreshing the preview happen only
   * on success — a rejected seek must not announce itself as located.
   */
  seekToCycle = (cycle: number, source: SeekSource = 'progress'): boolean => {
    if (!Number.isFinite(cycle) || cycle < 0) return false;
    this.rateBridge = null;

    if (this.playbackRecovery) {
      // The user can scrub while evaluate() is still starting. Keep the latest
      // target in the pending slot so the post-evaluate application cannot put
      // the paused position back over it.
      this.pendingSeekCycle = cycle;
      this.announcePendingSeek = true;
      this.playbackRecovery.targetCycle = cycle;
      this.lastPlaybackCycle = cycle;
      if (applySeekCycle(this.editorInstance?.repl.scheduler, cycle)) {
        this.pendingSeekCycle = null;
        this.announcePendingSeek = false;
        this.syncSinglePlayback(cycle);
        this.announceSeek(cycle);
      }
      this.publishTransport('seek', cycle, { cycle, source });
      this.trackPreview.refresh();
      return true;
    }

    if (!this._state.isPlaying) {
      this.pendingSeekCycle = cycle;
      this.announcePendingSeek = true;
      this.lastPlaybackCycle = cycle;
      this.publishTransport('seek', cycle, { cycle, source });
      this.trackPreview.refresh();
      return true;
    }

    const applied = applySeekCycle(this.editorInstance?.repl.scheduler, cycle);
    if (applied) {
      this.acceptedSeekCycle = cycle;
      this.lastPlaybackCycle = cycle;
      this.syncSinglePlayback(cycle);
      this.announceSeek(cycle);
      this.publishTransport('seek', cycle, { cycle, source });
      this.trackPreview.refresh();
    }
    return applied;
  };

  onSeek = (listener: (cycle: number) => void): (() => void) => {
    this.seekListeners.add(listener);
    return () => { this.seekListeners.delete(listener); };
  };

  private announceSeek(cycle: number): void {
    for (const listener of this.seekListeners) listener(cycle);
  }

  seekPlayback = (progress: number, loopCycles: number): boolean => {
    const targetCycle = seekTargetCycle(progress, loopCycles);
    if (targetCycle === null) return false;
    const seeked = this.seekToCycle(targetCycle, 'progress');
    if (seeked && !this._state.isPlaying) {
      this.announcePendingSeek = false;
    }
    if (seeked && this._state.isPlaying && this.singlePlaybackEnd !== null) {
      this.singlePlaybackEnd = loopCycles;
    }
    return seeked;
  };

  /**
   * A code change rewinds the piece — except while it plays.
   *
   * Editing the code clears `isPaused` and drops the progress bar back to
   * 0:00, so the transport has to agree. It does not on its own: `pause()`
   * leaves the Cyclist's cycle bookkeeping intact (that is what makes a resume
   * pick up mid-piece), so a paused edit followed by play would carry on from
   * the pre-edit playhead while the bar reads zero. Queued as a pending seek
   * rather than applied here because the scheduler only takes one after
   * `play()`'s `evaluate()`.
   *
   * While playing, the playhead is deliberately kept: `update()` swaps the new
   * pattern in at the next cycle boundary so an edit lands on the beat.
   */
  private rewindOnCodeChange(isStarted: boolean): void {
    this.pendingSeekCycle = isStarted ? null : 0;
    this.announcePendingSeek = false;
    if (!isStarted) {
      this.lastPlaybackCycle = 0;
      this.acceptedSeekCycle = null;
      this.publishTransport('code-change', 0);
    }
  }

  private applyPendingSeek(): boolean {
    const targetCycle = this.pendingSeekCycle;
    if (targetCycle === null) return true;
    if (!applySeekCycle(this.editorInstance?.repl.scheduler, targetCycle)) return false;
    this.pendingSeekCycle = null;
    this.lastPlaybackCycle = targetCycle;
    this.syncSinglePlayback(targetCycle);
    const announce = this.announcePendingSeek;
    this.announcePendingSeek = false;
    if (announce) queueMicrotask(() => this.announceSeek(targetCycle));
    this.publishTransport('apply', targetCycle);
    return true;
  }

  private preparePendingSeekForPlayback(editor: StrudelMirrorType): void {
    const targetCycle = this.pendingSeekCycle;
    if (targetCycle === null) return;
    if (applySeekCycle(editor.repl.scheduler, targetCycle, { resetClock: true })) {
      this.pendingSeekCycle = null;
      this.lastPlaybackCycle = targetCycle;
      const announce = this.announcePendingSeek;
      this.announcePendingSeek = false;
      if (announce) queueMicrotask(() => this.announceSeek(targetCycle));
    }
  }

  private isCurrentPlay(generation: number, editor: StrudelMirrorType): boolean {
    return this.playbackGeneration === generation
      && this.activePlayGeneration === generation
      && this.editorInstance === editor;
  }

  private invalidatePlaybackOperation(): void {
    this.rateBridge = null;
    this.playbackGeneration += 1;
    if (this._state.isStarting) this.notify({ isStarting: false });
    this.queuedPlayRequest = null;
    if (this.activePlayGeneration !== null) {
      this.stalePlayEditor = this.editorInstance;
      this.activePlayGeneration = null;
    }
    this.playbackRecovery = null;
  }

  private finishPlayOperation(generation: number, promise: Promise<boolean>): void {
    if (this.playPromise === promise) this.playPromise = null;
    if (this.activePlayGeneration === generation) this.activePlayGeneration = null;
    if (this.playbackRecovery?.generation === generation) this.playbackRecovery = null;
    if (!this.playPromise) this.stalePlayEditor = null;
  }

  private stopStalePlay(editor: StrudelMirrorType): void {
    if (this.editorInstance !== editor || this.stalePlayEditor !== editor) return;
    if (typeof editor.repl.scheduler?.stop === 'function') editor.repl.scheduler.stop();
    else editor.repl.stop();
  }

  private evaluationFailed(editor: StrudelMirrorType): boolean {
    return Boolean(editor.repl.state?.evalError || this._state.error);
  }

  private preserveRecoveryTarget(): void {
    const targetCycle = this.playbackRecovery?.targetCycle;
    if (Number.isFinite(targetCycle)) {
      this.pendingSeekCycle = targetCycle as number;
      this.lastPlaybackCycle = targetCycle as number;
    }
    this.playbackRecovery = null;
  }

  /**
   * The sounding playhead in cycles from the top of the piece, or null while
   * nothing plays. The scheduler's own clock — the same reading `pause()`
   * keeps — so it counts music heard, not time since a press.
   */
  getPlaybackCycle = (): number | null => {
    const scheduler = this.editorInstance?.repl.scheduler;
    if (!scheduler || !this._state.isPlaying) return null;
    const cycle = this.positionAtRateChange();
    return Number.isFinite(cycle) ? Math.max(0, cycle as number) : null;
  };

  pause = (): boolean => {
    const scheduler = this.editorInstance?.repl.scheduler;
    if (!scheduler || !this._state.isPlaying) return false;
    this.playbackTelemetry.finish('paused');

    const currentCycle = this.getPlaybackPosition();
    if (Number.isFinite(currentCycle)) {
      this.pendingSeekCycle = currentCycle;
      this.lastPlaybackCycle = currentCycle;
    }
    this.announcePendingSeek = false;
    this.invalidatePlaybackOperation();

    // The scheduler synchronously reports started=false. Publish the pause
    // intent first so consumers never observe an intermediate stopped state.
    this.notify({ isPlaying: false, isPaused: true });
    this.publishTransport('pause', Number.isFinite(currentCycle) ? currentCycle : 0);
    if (typeof scheduler.pause === 'function') scheduler.pause();
    else if (typeof scheduler.stop === 'function') scheduler.stop();
    else this.editorInstance?.repl.stop();

    // `scheduler.pause()` runs `setStarted(false)`, which stops the Drawer, so
    // the painter cannot put this back by itself — and cannot fight it either.
    // `play()` re-evaluates on resume, so the painter returns with the sound.
    this.panelTheme?.reset();
    // Stopping the Drawer leaves whatever it last painted frozen on screen —
    // see the rationale on `CodePanelDrawContext.clear`. Erased on pause, not
    // just on stop, so a paused piece's punchcard doesn't sit there static.
    this.panelCanvas?.clear();
    // The accent is a playback-only read: paused is not playing, so it steps
    // back to the studio's own orange until `play()` resumes and re-latches.
    this.panelAccent?.reset();

    return true;
  };

  /**
   * Read the transport back off the scheduler and make the state agree.
   * A successful evaluate may not trigger Cyclist's onToggle when its
   * scheduler was already running, so explicitly reconcile the public state.
   */
  private syncTransportState(): void {
    const started = this.editorInstance?.repl.scheduler?.started;
    const playing = typeof started === 'boolean' ? started : true;
    if (playing === this._state.isPlaying && !(playing && this._state.isPaused)) return;
    this.notify({
      isPlaying: playing,
      isPaused: playing ? false : this._state.isPaused,
      isStarting: playing ? false : this._state.isStarting,
    });
  }

  private startPlayOperation = (
    source: PlaybackSource,
    context: ReturnType<typeof analyticsContext>,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    const generation = ++this.playbackGeneration;
    const promise = this.runPlay(generation, source, context, signal);
    this.playPromise = promise;
    void promise.then(
      () => this.finishPlayOperation(generation, promise),
      () => this.finishPlayOperation(generation, promise),
    );
    return promise;
  };

  private continueQueuedPlay = (): Promise<boolean> => {
    this.queuedPlayPromise = null;
    const next = this.queuedPlayRequest;
    if (!next) return Promise.resolve(false);
    this.queuedPlayRequest = null;
    if (next.signal?.aborted) return Promise.resolve(false);
    return this.startPlayOperation(next.source, next.context, next.signal);
  };

  play = (
    source: PlaybackSource = 'manual',
    context = analyticsContext(undefined, undefined, this.code),
    signal?: AbortSignal,
  ): Promise<boolean> => {
    if (signal?.aborted) return Promise.resolve(false);
    if (!this.playPromise) return this.startPlayOperation(source, context, signal);
    if (this.activePlayGeneration !== null) return this.playPromise;

    // Stop/code-change invalidation leaves the old evaluate promise alive until
    // its own cleanup finishes. Queue a new request behind it so the two
    // operations never share scheduler callbacks or stale stop handling.
    this.queuedPlayRequest = { source, context, signal };
    if (!this.queuedPlayPromise) {
      const previous = this.playPromise;
      this.queuedPlayPromise = previous.then(
        this.continueQueuedPlay,
        this.continueQueuedPlay,
      );
    }
    return this.queuedPlayPromise;
  };

  private async runPlay(
    generation: number,
    source: PlaybackSource,
    context: ReturnType<typeof analyticsContext>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    const playback = this.playbackTelemetry.request(source, context);
    const editor = this.editorInstance;
    if (!editor) {
      this.playbackTelemetry.finish('startup_failed', playback, undefined, 'engine_unavailable');
      throw new Error('Engine not initialized');
    }
    this.activePlayGeneration = generation;
    this.playbackRecovery = {
      generation,
      targetCycle: this.pendingSeekCycle ?? 0,
    };
    const wasOnboardingPlayback = this.isOnboardingPlayback;
    this.isOnboardingPlayback = source === 'onboarding';
    if (this.isOnboardingPlayback !== wasOnboardingPlayback) this.syncSinglePlayback();
    // One transport at a time: a featured audition stops here.
    claimTransport('studio', this.stop);
    // Hand the panel back to oddeNova's palette before evaluating, so the code
    // about to run decides the look from scratch: `.theme()` may have been
    // edited out in the editor, which `setCode` never sees. If it is still
    // there, the painter repaints on the first frame — which is also how a
    // resume from `pause()` gets its theme back. Same reasoning for the
    // canvas: cleared here so a piece with no painter starts from blank
    // rather than the last thing pause() left frozen on screen.
    this.panelTheme?.reset();
    this.panelCanvas?.clear();
    // Same reasoning again: the accent re-latches from scratch on the first
    // frame this evaluate() produces, rather than carrying over a colour a
    // piece that changed since the last play() may no longer set.
    this.panelAccent?.reset();
    const isCurrent = () => this.isCurrentPlay(generation, editor) && !signal?.aborted;
    const abort = () => {
      if (this.playbackGeneration === generation) this.stop();
    };
    signal?.addEventListener('abort', abort, { once: true });
    this.notify({ error: null, isStarting: !this._state.isPlaying });
    try {
      await this.ensurePlayableAudioGraph();
      if (!isCurrent()) {
        this.stopStalePlay(editor);
        return false;
      }
      await this.loadOpening();
      // Stopped, or pressed again, while the opening loaded.
      if (!isCurrent()) {
        this.stopStalePlay(editor);
        return false;
      }
      // A paused Cyclist retains Zyklus's phase. Rebase it before evaluate()
      // starts the scheduler so a long pause cannot be replayed as overdue
      // ticks. A successfully applied target is consumed here; a seek received
      // during this await creates a new pending target for the post-evaluate
      // pass, so the latest user action still wins.
      this.preparePendingSeekForPlayback(editor);
      await editor.evaluate();
      if (!isCurrent()) {
        this.stopStalePlay(editor);
        return false;
      }
      if (this.evaluationFailed(editor)) {
        this.preserveRecoveryTarget();
        this.playbackTelemetry.finish('startup_failed', playback);
        return false;
      }
      this.applyPendingSeek();
      this.playbackRecovery = null;
      this.syncTransportState();
      if (this._state.isPlaying) this.playbackTelemetry.start(playback);
      else this.playbackTelemetry.finish('startup_failed', playback);
      this.pageAudioRecovery?.clearResumeIntent();
      void this.setupMasterChain();
      return this._state.isPlaying;
    } catch (error) {
      if (!isCurrent()) {
        this.stopStalePlay(editor);
        return false;
      }
      if (this.isLikelyAudioGraphError(error)) {
        try {
          await this.resetLiveAudioGraph();
          if (!isCurrent()) {
            this.stopStalePlay(editor);
            return false;
          }
          this.preparePendingSeekForPlayback(editor);
          await editor.evaluate();
          if (!isCurrent()) {
            this.stopStalePlay(editor);
            return false;
          }
          if (this.evaluationFailed(editor)) {
            this.preserveRecoveryTarget();
            this.playbackTelemetry.finish('startup_failed', playback);
            return false;
          }
          this.applyPendingSeek();
          this.playbackRecovery = null;
          this.syncTransportState();
          if (this._state.isPlaying) this.playbackTelemetry.start(playback);
          else this.playbackTelemetry.finish('startup_failed', playback);
          this.pageAudioRecovery?.clearResumeIntent();
          void this.setupMasterChain();
          return this._state.isPlaying;
        } catch (retryError) {
          if (!isCurrent()) {
            this.stopStalePlay(editor);
            return false;
          }
          this.preserveRecoveryTarget();
          const message = getErrorMessage(retryError);
          this.notify({ error: message });
          this.playbackTelemetry.finish('startup_failed', playback, retryError);
          throw retryError;
        }
      }
      this.preserveRecoveryTarget();
      const message = getErrorMessage(error);
      this.notify({ error: message });
      this.playbackTelemetry.finish('startup_failed', playback, error);
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (this.playbackGeneration === generation && this._state.isStarting) {
        this.notify({ isStarting: false });
      }
    }
  }

  /**
   * Load the sounds a piece opens with before its transport starts.
   *
   * Compiles the editor's code without starting it, asks the pattern for the
   * first OPENING_SECONDS from where playback will begin, and triggers each
   * distinct sound in it once, silently, through superdough itself — the same
   * path a real note takes, so whatever it loads (sample, soundfont, reverb)
   * lands in the caches the real notes will read. Then waits for the audio
   * clock to be moving, so the first notes are not scheduled against a clock
   * that is about to jump.
   *
   * Never throws and never waits past OPENING_TIMEOUT_MS: a piece that plays
   * late is still better than a press that does nothing. Skipped while a piece
   * is already sounding — compiling would swap the new pattern in under it.
   */
  private loadOpening = async (): Promise<void> => {
    if (this._isVideoMode) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const repl = this.editorInstance?.repl as any;
    if (typeof repl?.evaluate !== 'function' || repl.scheduler?.started) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.triggerOpeningSilently(repl),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, OPENING_TIMEOUT_MS); }),
      ]);
    } catch {
      // A piece that fails to compile fails again, out loud, in evaluate().
    } finally {
      clearTimeout(timer);
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private triggerOpeningSilently = async (repl: any): Promise<void> => {
    // What evaluate() will compile: StrudelMirror's own buffer.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const code: string | undefined = (this.editorInstance as any)?.code ?? this._state.code;
    if (!code) return;
    await repl.evaluate(code, false);
    const pattern = repl.scheduler?.pattern;
    const cps: number = repl.scheduler?.cps ?? 0.5;
    if (!pattern) return;

    const begin = this.pendingSeekCycle ?? 0;
    const haps = pattern.queryArc(begin, begin + OPENING_SECONDS * cps, { _cps: cps });
    const sounds = new Map<string, Record<string, unknown>>();
    for (const hap of haps) {
      if (sounds.size >= OPENING_SOUND_LIMIT) break;
      if (!hap.hasOnset?.()) continue;
      hap.ensureObjectValue?.();
      const value = hap.value as Record<string, unknown>;
      if (!value || typeof value !== 'object') continue;
      const key = [value.bank, value.s, value.n, value.note ?? value.freq].join('|');
      if (!sounds.has(key)) sounds.set(key, value);
    }

    const { superdough, getAudioContext } = await import('superdough');
    const ctx = getAudioContext() as AudioContext;
    await Promise.all([...sounds.values()].map(async (value) => {
      try {
        // Silent by its gain; a note that only finishes loading after its
        // onset is dropped by superdough, which is just as silent.
        await superdough({ ...value, gain: 0, postgain: 0 }, ctx.currentTime + 0.05, 0.05, cps);
      } catch { /* an unknown sound fails again, and is reported, at play */ }
    }));

    await waitForClockToMove(ctx);
  };

  /**
   * Strudel's own live update — what Ctrl+Enter does in its REPL.
   *
   * `StrudelMirror.evaluate()` on a running scheduler hands the newly compiled
   * pattern to `setPattern(pattern, autostart)`, which swaps it in at the next
   * cycle boundary instead of restarting the transport. So an edit made while
   * a piece plays lands on the beat, with no pause/replay and no lost
   * playhead. Nothing here re-implements that: the whole job is calling the
   * engine's own evaluate while it is still started.
   *
   * A no-op when nothing is playing — there is no running pattern to swap
   * into, and `evaluate()` would silently start the transport instead, which
   * is `play()`'s job.
   */
  update = async (): Promise<void> => {
    if (!this.editorInstance || !this._state.isPlaying || this.playPromise) return;
    // Same reasoning as play(): the code about to run decides the look from
    // scratch, so a `.theme()` or `.color()` the user just edited out stops
    // applying. Both re-latch on the next painted frame, and the Drawer never
    // stopped, so that frame is ~16ms away.
    //
    // Unlike play() the canvas is deliberately *not* cleared: the Drawer is
    // still running, so wiping it would throw away the punchcard's trailing
    // history mid-flight for no reason — a stop/pause has to clear because
    // nothing would repaint after it, an update does not.
    this.panelTheme?.reset();
    this.panelAccent?.reset();
    this.notify({ error: null });
    // Eval failures surface through onUpdateState's `evalError`, which is why
    // this doesn't try to catch them: the pattern that is already playing
    // keeps playing, and the error lands in the panel's error banner.
    this.compileBusy = true;
    try {
      await this.editorInstance.evaluate();
    } finally {
      this.compileBusy = false;
    }
  };

  stop = (): void => {
    this.playbackTelemetry.finish('stopped');
    this.invalidatePlaybackOperation();
    this.trackPreview.clearSolo();
    if (this._state.isStarting) this.notify({ isStarting: false });
    this.pageAudioRecovery?.clearResumeIntent();
    this.pendingSeekCycle = null;
    this.announcePendingSeek = false;
    this.lastPlaybackCycle = 0;
    this.acceptedSeekCycle = null;
    // The Drawer stops with the transport, so the painter cannot undo its own
    // work.
    this.panelTheme?.reset();
    this.panelCanvas?.clear();
    this.panelAccent?.reset();
    this.editorInstance?.repl.stop();
    this.notify({ isPlaying: false, isPaused: false });
    // Stopping and seeking back to a cycle are independent events: the
    // notification carries the rewind to 0 without touching the pending-seek
    // slot, so a seek that arrives after stop survives it.
    this.publishTransport('stop', 0);
  };

  scrollCodeToBottom = (): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scrollDOM = ((this.editorInstance as any)?.editor as any)?.scrollDOM as HTMLElement | undefined;
    if (scrollDOM) {
      scrollDOM.scrollTop = scrollDOM.scrollHeight - scrollDOM.clientHeight;
    }
  };

  /**
   * Scroll `from..to` into view, near the top of the editor, without touching
   * the selection — pointing at a layer by its place in the text, which moves
   * with every edit, rather than by a line number that does not.
   */
  scrollCodeRangeIntoView = (from: number, to: number): void => {
    const view = this.editorInstance?.editor as {
      lineBlockAt?: (pos: number) => { top: number; bottom: number };
      scrollDOM?: HTMLElement;
    } | undefined;
    if (!view?.lineBlockAt || !view.scrollDOM) return;
    const top = view.lineBlockAt(from).top;
    const bottom = view.lineBlockAt(to).bottom;
    const scroller = view.scrollDOM;
    // Already wholly on screen: leave the reader's view where it is.
    if (top >= scroller.scrollTop && bottom <= scroller.scrollTop + scroller.clientHeight) return;
    scroller.scrollTop = Math.max(0, top - 24);
  };

  /**
   * Ease the editor up (or down) just far enough that the line holding `from`
   * is on screen with a little room above it; nothing when it already is.
   * Gentle at both ends — a scroll the reader is meant to follow.
   */
  scrollCodePositionIntoViewEased = (from: number, durationMs: number): void => {
    const view = this.editorInstance?.editor as {
      lineBlockAt?: (pos: number) => { top: number; bottom: number };
      scrollDOM?: HTMLElement;
    } | undefined;
    if (!view?.lineBlockAt || !view.scrollDOM) return;
    const scroller = view.scrollDOM;
    const top = view.lineBlockAt(from).top;
    if (top >= scroller.scrollTop && top < scroller.scrollTop + scroller.clientHeight) return;
    const startPos = scroller.scrollTop;
    const endPos = Math.max(0, top - 24);
    const startTime = performance.now();
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      scroller.scrollTop = startPos + (endPos - startPos) * ease(t);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  /**
   * Where `from..to` sits on screen — the lines' own box, clipped to the
   * editor's visible area — or null when none of it is showing. Lets a
   * spotlight hug a layer rather than the whole panel.
   */
  getCodeRangeRect = (from: number, to: number): { left: number; top: number; width: number; height: number } | null => {
    const view = this.editorInstance?.editor as {
      coordsAtPos?: (pos: number, side?: -1 | 1) => { top: number; bottom: number; right: number } | null;
      state?: { doc: { lineAt: (pos: number) => { number: number; to: number }; line: (n: number) => { to: number } } };
      contentDOM?: HTMLElement;
      scrollDOM?: HTMLElement;
    } | undefined;
    if (!view?.coordsAtPos || !view.state || !view.contentDOM || !view.scrollDOM) return null;
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to);
    if (!start || !end) return null;
    const content = view.contentDOM.getBoundingClientRect();
    const visible = view.scrollDOM.getBoundingClientRect();
    const top = Math.max(start.top, visible.top);
    const bottom = Math.min(end.bottom, visible.bottom);
    if (bottom <= top) return null;
    // As wide as the longest line in the range, not the whole editor: the
    // right edge follows the text. A line scrolled out of the rendered
    // viewport has no coordinates and is skipped.
    const { doc } = view.state;
    let textRight = content.left;
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) {
      const lineEnd = view.coordsAtPos(doc.line(n).to, -1);
      if (lineEnd) textRight = Math.max(textRight, lineEnd.right);
    }
    const right = Math.min(textRight > content.left ? textRight + 8 : content.right, content.right, visible.right);
    return { left: content.left, top, width: right - content.left, height: bottom - top };
  };

  scrollCodeToPosition = (scrollTop: number): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scrollDOM = ((this.editorInstance as any)?.editor as any)?.scrollDOM as HTMLElement | undefined;
    if (scrollDOM) {
      scrollDOM.scrollTop = scrollTop;
    }
  };

  /** `inOut` starts and lands gently — for a scroll the reader is meant to follow. */
  scrollCodeToBottomEased = (durationMs: number, easing: 'out' | 'inOut' = 'out'): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scrollDOM = ((this.editorInstance as any)?.editor as any)?.scrollDOM as HTMLElement | undefined;
    if (!scrollDOM) return;
    const startPos = scrollDOM.scrollTop;
    const endPos = scrollDOM.scrollHeight - scrollDOM.clientHeight;
    if (endPos <= startPos) return;
    const startTime = performance.now();
    const ease = easing === 'inOut'
      ? (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
      : (t: number) => 1 - Math.pow(1 - t, 3);
    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      scrollDOM.scrollTop = startPos + (endPos - startPos) * ease(t);
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  // [video] Scroll start position for the frame-driven scroll below; only touched in video mode
  private scrollProgressStart: number | null = null;

  // [video] Frame-driven variant of scrollCodeToBottomEased, only used by Remotion video
  // rendering (VIDEO_SCROLL_PROGRESS message) — never called during normal app usage.
  // Remotion pushes an eased progress (0..1) every frame so the scroll is tied to video
  // time instead of wall-clock time (wall-clock animations get compressed during headless render)
  scrollCodeToBottomProgress = (progress: number): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scrollDOM = ((this.editorInstance as any)?.editor as any)?.scrollDOM as HTMLElement | undefined;
    if (!scrollDOM) return;
    if (this.scrollProgressStart === null) {
      this.scrollProgressStart = scrollDOM.scrollTop;
    }
    const endPos = scrollDOM.scrollHeight - scrollDOM.clientHeight;
    scrollDOM.scrollTop = this.scrollProgressStart + (endPos - this.scrollProgressStart) * progress;
    if (progress >= 1) this.scrollProgressStart = null;
  };

  triggerFadeIn = (): void => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const scrollDOM = ((this.editorInstance as any)?.editor as any)?.scrollDOM as HTMLElement | undefined;
    if (!scrollDOM) return;
    scrollDOM.classList.remove('video-fade-in');
    // force reflow so re-adding the class restarts the animation
    void scrollDOM.offsetWidth;
    scrollDOM.classList.add('video-fade-in');
    const onEnd = () => {
      scrollDOM.classList.remove('video-fade-in');
      scrollDOM.removeEventListener('animationend', onEnd);
    };
    scrollDOM.addEventListener('animationend', onEnd);
  };

  private mixRenderCacheKey(
    code: string,
    startMs: number,
    endMs: number,
    sampleRate: number,
    activeTracks?: readonly string[],
    masterLpfHz = this.currentMasterLpfHz,
  ): string {
    return JSON.stringify({
      code,
      startMs,
      endMs,
      sampleRate,
      activeTracks: activeTracks?.length ? [...activeTracks] : null,
      masterLpfHz,
    });
  }

  private runSerializedOfflineTask<T>(task: () => Promise<T>): Promise<T> {
    const run = this.activeOfflineTask.catch(() => {}).then(task);
    this.activeOfflineTask = run.then(() => undefined, () => undefined);
    return run;
  }

  private renderOfflineJobs = async (params: {
    code?: string;
    startMs?: number;
    endMs?: number;
    beginCycle?: number;
    endCycle?: number;
    sampleRate: number;
    stems?: ExportStem[];
    activeTracks?: string[];
    masterLpfHz?: number;
    format?: 'wav' | 'mp3' | 'm4a';
    onJobProgress?: (jobIndex: number, jobCount: number, progress: number) => void;
    signal?: AbortSignal;
  }, measurements: ExportMeasurements): Promise<{
    channels: Float32Array[];
    fullChannels: Float32Array[];
    frameCount: number;
    sampleRate: number;
  }[]> => {
    const {
      code: overrideCode,
      startMs,
      endMs,
      beginCycle: rawBeginCycle,
      endCycle: rawEndCycle,
      sampleRate,
      stems,
      activeTracks,
      masterLpfHz = this.currentMasterLpfHz,
      format = 'wav',
      onJobProgress,
      signal,
    } = params;
    const useMsRange = startMs !== undefined && endMs !== undefined;
    signal?.throwIfAborted();
    if (!this.editorInstance) throw new AudioExportError('engine_unavailable', 'Engine not initialized');
    if (useMsRange) {
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) {
        throw new AudioExportError('invalid_cycle', t('cycleError'));
      }
    } else if (rawBeginCycle === undefined || rawEndCycle === undefined || rawEndCycle <= rawBeginCycle) {
      throw new AudioExportError('invalid_cycle', t('cycleError'));
    }

    this.editorInstance.repl.stop();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const editorCode: string = (this.editorInstance as any).code ?? this._state.code;
    const useCustomCode = typeof overrideCode === 'string' && overrideCode.trim().length > 0 && overrideCode !== editorCode;
    const code: string = useCustomCode ? overrideCode : editorCode;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let pattern: any;
    let cps: number;
    this.compileBusy = true;
    try {
      if (useCustomCode) {
        const compiled = await compileCodeForExport(code);
        signal?.throwIfAborted();
        pattern = compiled.pattern;
        cps = compiled.cps;
      } else {
        // evaluate() defaults to autostart=true which kicks the scheduler back on
        // (the user sees playback resume the moment they click Export). We just
        // need the pattern compiled, not played — pass false.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (this.editorInstance as any).evaluate(false);
        signal?.throwIfAborted();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const replAny = this.editorInstance.repl as any;
        pattern = replAny.scheduler?.pattern;
        cps = replAny.scheduler?.cps ?? 0.5;
        if (!pattern) throw new AudioExportError('parse_failed', 'Code failed to parse — cannot export');
      }
    } finally {
      this.compileBusy = false;
    }

    const startFrame = useMsRange ? Math.round((startMs * sampleRate) / 1000) : 0;
    const endFrame = useMsRange ? Math.round((endMs * sampleRate) / 1000) : 0;
    const targetFrames = useMsRange
      ? computeExportFrameCount(startMs, endMs, sampleRate)
      : Math.max(1, Math.round(((rawEndCycle! - rawBeginCycle!) / cps) * sampleRate));
    // For non-zero millisecond trims, render continuously from 0 to endFrame
    // so notes and reverb/delay tails starting before startMs carry across the
    // cut point, then slice [startFrame, endFrame) with exact frame alignment.
    const renderBeginCycle = useMsRange ? 0 : rawBeginCycle!;
    const renderEndCycle = useMsRange ? (endMs / 1000) * cps : rawEndCycle!;
    const renderFrames = useMsRange ? Math.max(1, endFrame) : targetFrames;

    // What to render, one file each: the whole piece (or active subset), or every chosen stem.
    const jobs: { isStem: boolean; pattern: QueryablePattern }[] = [];
    if (stems?.length) {
      for (const stem of stems) {
        jobs.push({ isStem: true, pattern: await compileTracks(code, stem.tracks) });
        signal?.throwIfAborted();
      }
    } else if (activeTracks?.length) {
      jobs.push({ isStem: true, pattern: await compileTracks(code, activeTracks) });
      signal?.throwIfAborted();
    } else {
      jobs.push({ isStem: false, pattern });
    }

    let jobIndex = 0;

    // We inline the offline render (rather than calling @strudel/webaudio's
    // renderPatternAudio) so we can splice the same master Gain + LPF chain that
    // the live path uses — keeping exported audio audibly identical to playback.
    // IMPORTANT: import everything from the bundled `superdough` entry only.
    const {
      superdough,
      getAudioContext,
      setAudioContext,
      setSuperdoughAudioController,
      getSuperdoughAudioController,
      initAudio,
      resetGlobalEffects,
      errorLogger,
      clearNodePools,
    } = await import('superdough');
    signal?.throwIfAborted();

    let renderingCtx: OfflineAudioContext | null = null;
    let progressTimer: ReturnType<typeof setInterval> | null = null;
    if (onJobProgress) {
      progressTimer = setInterval(() => {
        try {
          const ctx = renderingCtx;
          if (ctx) {
            const total = ctx.length / ctx.sampleRate;
            const p = total > 0 ? ctx.currentTime / total : 0;
            try {
              onJobProgress(jobIndex, jobs.length, Math.max(0, Math.min(1, p)) * (format === 'wav' ? 1 : 0.85));
            } catch { /* user callback must not crash polling */ }
          }
        } catch { /* ignore polling errors */ }
      }, 100);
    }

    try {
      const liveCtx = getAudioContext();
      if (!isOfflineAudioContext(liveCtx) && liveCtx.state !== 'closed') {
        try {
          await liveCtx.close();
        } catch (error) {
          if (!(error instanceof DOMException && error.name === 'InvalidStateError'
            && /closed/i.test(error.message))) throw error;
        }
      }
      signal?.throwIfAborted();

      const results: {
        channels: Float32Array[];
        fullChannels: Float32Array[];
        frameCount: number;
        sampleRate: number;
      }[] = [];

      for (; jobIndex < jobs.length; jobIndex += 1) {
        const job = jobs[jobIndex];
        signal?.throwIfAborted();
        clearNodePools();

        const offlineCtx = new OfflineAudioContext(2, renderFrames, sampleRate);
        renderingCtx = offlineCtx;
        setAudioContext(offlineCtx);
        setSuperdoughAudioController(null);
        await initAudio({ maxPolyphony: 1024, multiChannelOrbits: false });
        signal?.throwIfAborted();

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const controller = getSuperdoughAudioController() as any;
        const destGain: GainNode | undefined = controller?.output?.destinationGain;
        if (destGain) {
          if (destGain.gain && 'value' in destGain.gain) {
            destGain.gain.value = 1;
          }
          safeDisconnect(destGain, offlineCtx.destination);
          const masterGain = offlineCtx.createGain();
          // Offline export and preview-source rendering are decoupled from live monitor
          // volume/mute: deliverables always render at unity (1.0) master gain.
          masterGain.gain.value = 1;
          const lpf = offlineCtx.createBiquadFilter();
          lpf.type = 'lowpass';
          lpf.frequency.value = masterLpfHz;
          destGain.connect(masterGain);
          masterGain.connect(lpf);
          lpf.connect(offlineCtx.destination);
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const controllerForWait = getSuperdoughAudioController() as any;
        const waitForReverbReady = async (): Promise<void> => {
          const deadline = Date.now() + 5000;
          while (true) {
            signal?.throwIfAborted();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const orbits: Record<string, any> = controllerForWait?.nodes ?? {};
            const reverbs = Object.values(orbits)
              .map((o) => o?.reverbNode)
              .filter(Boolean);
            if (reverbs.length === 0) return;
            const status = reverbs.map((n) => ({
              hasBuffer: !!n.buffer,
              len: n.buffer?.length ?? 0,
              channels: n.buffer?.numberOfChannels ?? 0,
              duration: n.duration,
            }));
            const ready = reverbs.every((n) => n.buffer && n.buffer.length > 0);
            if (ready) return;
            if (Date.now() > deadline) {
              console.warn('[exportAudio] reverb wait timed out, rendering anyway:', status);
              return;
            }
            await waitForRetryDelay(20, signal);
          }
        };

        const scheduleDucking = (from: number, to: number) => {
          for (const hap of pattern.queryArc(from, to, { _cps: cps })) {
            const value = hap.value;
            if (!hap.hasOnset() || value?.duckorbit == null) continue;
            const onsetCycle = hap.whole.begin.valueOf();
            if (useMsRange && onsetCycle >= renderEndCycle - 1e-9) continue;
            const targets = [value.duckorbit].flat();
            if (!targets.some((orbit) => controllerForWait?.nodes?.[orbit])) continue;
            try {
              controllerForWait.duck(
                value.duckorbit,
                (onsetCycle - renderBeginCycle) / cps,
                value.duckonset,
                value.duckattack,
                value.duckdepth,
              );
            } catch (err) {
              errorLogger(err, 'webaudio');
            }
          }
        };

        let scheduled = 0;
        const schedule = async (from: number, to: number) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const haps = (job.pattern as any)
            .queryArc(from, to, { _cps: cps })
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .sort((a: any, b: any) => a.whole.begin.valueOf() - b.whole.begin.valueOf());
          for (const hap of haps) {
            if (++scheduled % 64 === 0) await waitForRetryDelay(0, signal);
            signal?.throwIfAborted();
            if (hap.hasOnset()) {
              const onsetCycle = hap.whole.begin.valueOf();
              // Strict end cut: never trigger a new onset at or past the end boundary.
              if (useMsRange && onsetCycle >= renderEndCycle - 1e-9) continue;
              try {
                hap.ensureObjectValue();
                const onsetSec = (onsetCycle - renderBeginCycle) / cps;
                await superdough(
                  job.isStem ? { ...hap.value, duckorbit: undefined } : hap.value,
                  onsetSec,
                  hap.duration / cps,
                  cps,
                  onsetSec,
                );
              } catch (err) {
                errorLogger(err, 'webaudio');
              }
            }
          }
          if (job.isStem) scheduleDucking(from, to);
          await waitForReverbReady();
        };

        measurements.stage = 'render';
        const renderStarted = performance.now();
        const renderedBuffer = await renderOfflineAudio(
          offlineCtx,
          { beginCycle: renderBeginCycle, endCycle: renderEndCycle, cps, schedule },
          signal,
        );
        signal?.throwIfAborted();
        renderingCtx = null;
        measurements.render_ms = (measurements.render_ms ?? 0) + Math.round(performance.now() - renderStarted);
        const sliced = sliceAudioBufferChannels(renderedBuffer, startFrame, endFrame, useMsRange);
        results.push({ ...sliced, sampleRate: renderedBuffer.sampleRate || sampleRate });
      }
      return results;
    } finally {
      if (progressTimer !== null) clearInterval(progressTimer);
      try {
        setAudioContext(null);
        setSuperdoughAudioController(null);
        resetGlobalEffects();
        clearNodePools();
        await this.rebuildMasterChain();
        registerSoundfonts();
        (window as unknown as Record<string, unknown>).getAudioContext = getAudioContext;
        (window as unknown as Record<string, unknown>).getSuperdoughAudioController = getSuperdoughAudioController;
        measurements.recovery_outcome = 'success';
      } catch {
        measurements.recovery_outcome = 'failed';
      }
    }
  };

  exportAudio = async (params: Parameters<StrudelService['renderExport']>[0]): Promise<void> => {
    const context = analyticsContext(undefined, undefined, params.code ?? this.code);
    const cycleLength = params.startMs !== undefined && params.endMs !== undefined
      ? (params.endMs - params.startMs) / 1000
      : (params.endCycle ?? 0) - (params.beginCycle ?? 0);
    const base = {
      operation_id: analyticsId(),
      format: params.format ?? 'wav',
      sample_rate: params.sampleRate,
      cycle_length: cycleLength,
    };
    const started = performance.now();
    const measurements: ExportMeasurements = { stage: 'prepare', recovery_outcome: 'not_required' };
    emitTelemetry('audio_export_started', base, context);
    try {
      await this.renderExport(params, measurements);
      emitTelemetry('audio_export_finished', {
        ...base, outcome: 'success', duration_ms: Math.round(performance.now() - started),
        render_ms: measurements.render_ms, encode_ms: measurements.encode_ms,
        recovery_outcome: measurements.recovery_outcome,
      }, context);
    } catch (error) {
      markTelemetryError(error);
      const cancelled = isAbortError(error, params.signal);
      emitTelemetry('audio_export_finished', {
        ...base, outcome: cancelled ? 'cancelled' : 'failed', duration_ms: Math.round(performance.now() - started),
        render_ms: measurements.render_ms, encode_ms: measurements.encode_ms,
        recovery_outcome: measurements.recovery_outcome,
        ...(cancelled ? {} : { failure_stage: measurements.stage, error_code: analyticsError(error).error_code }),
      }, context);
      throw error;
    }
  };

  private renderExport = async (params: {
    filename: string;
    code?: string;
    startMs?: number;
    endMs?: number;
    beginCycle?: number;
    endCycle?: number;
    sampleRate: number;
    format?: 'wav' | 'mp3' | 'm4a';
    /** Export these parts of the piece, one file each, instead of the whole. */
    stems?: ExportStem[];
    /** Optional active-track subset for mix export (e.g. solo/mute overrides). */
    activeTracks?: string[];
    onProgress?: (progress: number) => void;
    signal?: AbortSignal;
  }, measurements: ExportMeasurements): Promise<void> => {
    const {
      filename,
      code: overrideCode,
      startMs,
      endMs,
      beginCycle,
      endCycle,
      sampleRate,
      format = 'wav',
      stems,
      activeTracks,
      onProgress,
      signal,
    } = params;
    const useMsRange = startMs !== undefined && endMs !== undefined;
    signal?.throwIfAborted();
    if (!this.editorInstance) throw new AudioExportError('engine_unavailable', 'Engine not initialized');
    if (useMsRange) {
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) {
        throw new AudioExportError('invalid_cycle', t('cycleError'));
      }
    } else if (beginCycle === undefined || endCycle === undefined || endCycle <= beginCycle) {
      throw new AudioExportError('invalid_cycle', t('cycleError'));
    }

    // Wait for any in-flight offline context recovery before starting the next export.
    await this.activeOfflineTask.catch(() => {});
    signal?.throwIfAborted();

    const encode = async (
      channels: Float32Array[],
      bufferSampleRate: number,
      jobIndex: number,
      jobCount: number,
    ): Promise<Blob> => {
      measurements.stage = 'encode';
      const encodeStarted = performance.now();
      const bufferLike = channelsToAudioBufferLike(channels, bufferSampleRate);
      const onEncodeProgress = (p: number) => onProgress?.((jobIndex + 0.85 + p * 0.15) / jobCount);
      let blob: Blob;
      if (format === 'm4a') {
        const { audioBufferToM4a } = await import('../lib/m4a-export');
        signal?.throwIfAborted();
        blob = await audioBufferToM4a(bufferLike, onEncodeProgress, signal);
      } else if (format === 'mp3') {
        const { audioBufferToMp3 } = await import('../lib/mp3-export');
        signal?.throwIfAborted();
        blob = await audioBufferToMp3(bufferLike, onEncodeProgress, signal);
      } else {
        blob = new Blob([encodeWav16(channels, bufferSampleRate)], { type: 'audio/wav' });
      }
      signal?.throwIfAborted();
      measurements.encode_ms = (measurements.encode_ms ?? 0) + Math.round(performance.now() - encodeStarted);
      return blob;
    };

    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const editorCode: string = (this.editorInstance as any).code ?? this._state.code;
      const code: string = typeof overrideCode === 'string' && overrideCode.trim().length > 0
        ? overrideCode
        : editorCode;
      const isMix = !stems?.length;
      const renderLpfHz = this.currentMasterLpfHz;
      const cacheKey = useMsRange && isMix
        ? this.mixRenderCacheKey(code, startMs, endMs, sampleRate, activeTracks, renderLpfHz)
        : null;

      const blobs: Blob[] = [];
      if (cacheKey && this.cachedMixRender?.key === cacheKey) {
        const cached = this.cachedMixRender;
        onProgress?.(format === 'wav' ? 0.5 : 0.85);
        blobs.push(await encode(cached.channels, cached.sampleRate, 0, 1));
      } else {
        const renderedJobs = await this.runSerializedOfflineTask(() => this.renderOfflineJobs({
          code: overrideCode,
          startMs,
          endMs,
          beginCycle,
          endCycle,
          sampleRate,
          stems,
          activeTracks,
          masterLpfHz: renderLpfHz,
          format,
          onJobProgress: onProgress
            ? (idx, total, p) => onProgress((idx + p) / total)
            : undefined,
          signal,
        }, measurements));

        if (cacheKey && renderedJobs.length === 1) {
          this.cachedMixRender = {
            key: cacheKey,
            startMs: startMs!,
            endMs: endMs!,
            sampleRate: renderedJobs[0].sampleRate,
            channels: renderedJobs[0].channels,
            fullChannels: renderedJobs[0].fullChannels,
            frameCount: renderedJobs[0].frameCount,
          };
        }

        for (let i = 0; i < renderedJobs.length; i += 1) {
          blobs.push(await encode(renderedJobs[i].channels, renderedJobs[i].sampleRate, i, renderedJobs.length));
        }
      }

      const baseName = sanitizeFilenameSegment(stripExportExtensions(filename)) || 'oddeNova';
      const hasExplicitStemNames = Boolean(stems?.length && stems.every(stem => Boolean(stem.filename)));
      const names = stems?.length
        ? hasExplicitStemNames
          ? stems.map(stem => sanitizeFilenameSegment(stem.filename!) || stem.name)
          : stemFilenames(baseName, stems.map(({ name }) => name))
        : [baseName];

      if (blobs.length === 1) {
        measurements.stage = 'download';
        downloadBlob(blobs[0], `${names[0]}.${format}`);
      } else {
        // One archive: browsers block or prompt for a run of separate downloads.
        const archive = await zipFiles(blobs.map((blob, index) => ({ name: `${names[index]}.${format}`, blob })), signal);
        measurements.stage = 'download';
        downloadBlob(archive, `${baseName}.zip`);
      }
      if (format === 'wav') trackWavExportCompleted();
    } finally {
      try { if (!signal?.aborted) onProgress?.(1); } catch { /* user callback must not crash recovery */ }
    }
    // Note: rebuildMasterChain restores currentMasterVolume and currentMasterLpfHz on the live graph; calling hooks may still sync UI values if needed.
  };

  /**
   * Record the currently-playing live audio for `durationSec` seconds and download
   * it as a WAV. Tap point is identical to what reaches `ctx.destination` (after
   * master Gain + master LPF), so the recording captures exactly what the user
   * hears — making it directly comparable with the offline `exportAudio` output.
   *
   * Usage from devtools console:
   *   await window.recordLive(8, 'live')   // record 8 seconds → live.wav
   *
   * The caller is responsible for starting playback (`play()`) before invoking
   * this; recording starts immediately and runs in real time.
   */
  recordLive = async (durationSec: number, filename = 'live'): Promise<void> => {
    if (durationSec <= 0) throw new Error('durationSec must be > 0');
    await this.setupMasterChain();
    const { getAudioContext, getSuperdoughAudioController } = await import('superdough');
    const ctx = getAudioContext();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const controller = getSuperdoughAudioController() as any;
    const destGain: AudioNode | undefined = controller?.output?.destinationGain;
    // Prefer tapping after the master LPF (closest to ctx.destination); fall back
    // to destinationGain if the master chain isn't wired for some reason.
    const tap: AudioNode | undefined = this.masterLpfNode ?? destGain;
    if (!tap) throw new Error('No audio chain to record from');

    // ScriptProcessorNode is deprecated but universally supported and avoids
    // AudioWorklet boilerplate. 4096-sample blocks ≈ ~85ms @ 48kHz — fine for
    // a debug recorder.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sp = (ctx as any).createScriptProcessor(4096, 2, 2) as ScriptProcessorNode;
    const leftChunks: Float32Array[] = [];
    const rightChunks: Float32Array[] = [];
    sp.onaudioprocess = (e: AudioProcessingEvent) => {
      // Copy because the underlying buffer is reused across callbacks.
      leftChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      rightChunks.push(new Float32Array(e.inputBuffer.getChannelData(1)));
    };
    // Pass SP through a muted gain into destination so it actually fires (a SP
    // with no downstream connection won't process). Gain=0 keeps output silent.
    const muteGain = ctx.createGain();
    muteGain.gain.value = 0;
    tap.connect(sp);
    sp.connect(muteGain);
    muteGain.connect(ctx.destination);

    await new Promise((r) => setTimeout(r, durationSec * 1000));

    safeDisconnect(tap, sp);
    safeDisconnect(sp);
    safeDisconnect(muteGain);

    const totalLen = leftChunks.reduce((acc, c) => acc + c.length, 0);
    const left = new Float32Array(totalLen);
    const right = new Float32Array(totalLen);
    let off = 0;
    for (let i = 0; i < leftChunks.length; i++) {
      left.set(leftChunks[i], off);
      right.set(rightChunks[i], off);
      off += leftChunks[i].length;
    }
    const wav = encodeWav16([left, right], ctx.sampleRate);
    downloadWav(wav, filename);
  };

  clearError = (): void => {
    this.notify({ error: null });
  };

  reinit = async (): Promise<void> => {
    this.cachedMixRender = null;
    this.engineAttempt = { started: performance.now(), context: analyticsContext(null), source: 'reinitialize' };
    if (!this.containerElement) return;
    this.invalidatePlaybackOperation();
    this.editorCallbackToken = null;
    this.renameLedger.clear();
    this.isAudioInitialized = false;
    this.isInitializing = false;
    if (this.editorInstance) {
      this.teardownEditor(this.editorInstance);
      this.editorInstance = null;
    }
    this.notify({ engineReady: false, engineStatus: 'initializing', error: null });
    await this.attach(this.containerElement);
  };
}

export const strudelService = StrudelService.instance();


function sliceAudioBufferChannels(
  buffer: AudioBuffer,
  startFrame: number,
  endFrame: number,
  exactLength: boolean,
): { fullChannels: Float32Array[]; channels: Float32Array[]; frameCount: number } {
  const fullChannels: Float32Array[] = [];
  for (let i = 0; i < buffer.numberOfChannels; i += 1) {
    fullChannels.push(buffer.getChannelData(i));
  }
  if (!exactLength) {
    return { fullChannels, channels: fullChannels, frameCount: fullChannels[0]?.length ?? 0 };
  }
  const targetFrames = Math.max(1, endFrame - startFrame);
  const channels = fullChannels.map((ch) => {
    if (startFrame === 0 && ch.length === targetFrames) {
      return ch.slice();
    }
    if (ch.length >= endFrame) {
      return ch.slice(startFrame, endFrame);
    }
    const out = new Float32Array(targetFrames);
    if (startFrame < ch.length) {
      const available = Math.min(targetFrames, ch.length - startFrame);
      out.set(ch.subarray(startFrame, startFrame + available), 0);
    }
    return out;
  });
  return {
    fullChannels: fullChannels.map((ch) => ch.slice()),
    channels,
    frameCount: targetFrames,
  };
}

function channelsToAudioBufferLike(channels: Float32Array[], sampleRate: number): AudioBuffer {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0]?.length ?? 0,
    getChannelData: (index: number) => channels[index],
  } as unknown as AudioBuffer;
}

function downloadWav(ab: ArrayBuffer, filename: string): void {
  downloadBlob(new Blob([ab], { type: 'audio/wav' }), `${filename.replace(AUDIO_EXTENSION, '')}.wav`);
}

const AUDIO_EXTENSION = /\.(wav|mp3|m4a)$/i;

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}


// --- Code normalization ---

/**
 * Collapses newlines inside single/double-quoted string literals.
 * LLM sometimes writes multi-line strings with regular quotes, which causes
 * "Unterminated string constant" in both our validator and Strudel's evaluator.
 * Template literals (backticks) are left untouched.
 */
export function normalizeCode(code: string): string {
  let result = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    // Line comment — copy until newline, skip string processing
    if (ch === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      if (end === -1) { result += code.slice(i); break; }
      result += code.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // Block comment — copy verbatim
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      if (end === -1) { result += code.slice(i); break; }
      result += code.slice(i, end + 2);
      i = end + 2;
      continue;
    }
    // Template literal — copy verbatim (already supports multiline)
    if (ch === '`') {
      result += ch;
      i++;
      while (i < code.length) {
        const c = code[i];
        result += c;
        i++;
        if (c === '\\') { result += code[i] ?? ''; i++; continue; }
        if (c === '`') break;
      }
      continue;
    }
    // Single or double quoted string — collapse inner newlines
    if (ch === '"' || ch === "'") {
      result += ch;
      i++;
      while (i < code.length) {
        const c = code[i];
        if (c === '\\') {
          result += c + (code[i + 1] ?? '');
          i += 2;
          continue;
        }
        if (c === '\r' || c === '\n') {
          result += ' ';
          i++;
          if (c === '\r' && code[i] === '\n') i++;
          continue;
        }
        result += c;
        i++;
        if (c === ch) break;
      }
      continue;
    }
    result += ch;
    i++;
  }
  return result;
}

// Cached after first attach() so validation and playback share the same transpiler.
let cachedTranspiler: ((code: string, opts?: object) => { output: string }) | null = null;

type ValidationResult = { ok: true } | { ok: false; error: string; kind: 'syntax' | 'runtime' };

const PASS_THROUGH = new Set([
  'undefined', 'NaN', 'Infinity', 'globalThis', 'window', 'self',
  'console', 'Math', 'Number', 'String', 'Array', 'Object', 'JSON',
  'Boolean', 'Symbol', 'Date', 'RegExp', 'Promise',
]);

function stripUIDecorations(code: string): string {
  return code
    .replace(/\._scope\(\)/g, '')
    .replace(/\._pianoroll\(\{[^}]*\}\)/g, '')
    .replace(/\._pianoroll\(\)/g, '');
}

// Small scanner helpers for validators that need to inspect method arguments
// without treating comments or unrelated string literals as executable code.
function readQuotedString(source: string, start: number): { value: string; end: number } | null {
  const quote = source[start];
  if (quote !== '"' && quote !== "'") return null;
  let value = '';
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      value += ch + (source[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (ch === quote) return { value, end: i + 1 };
    value += ch;
    i++;
  }
  return null;
}

function skipStringOrComment(source: string, start: number): number | null {
  const ch = source[start];
  if (ch === '/' && source[start + 1] === '/') {
    const end = source.indexOf('\n', start + 2);
    return end === -1 ? source.length : end + 1;
  }
  if (ch === '/' && source[start + 1] === '*') {
    const end = source.indexOf('*/', start + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (ch !== '"' && ch !== "'" && ch !== '`') return null;

  let i = start + 1;
  while (i < source.length) {
    const c = source[i];
    i++;
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === ch) break;
  }
  return i;
}

function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0;
  let i = openIndex;
  while (i < source.length) {
    const skipped = skipStringOrComment(source, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }

    if (source[i] === '(') depth++;
    if (source[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

function skipWhitespaceAndComments(source: string, start: number): number {
  let i = start;
  while (i < source.length) {
    if (/\s/.test(source[i] ?? '')) {
      i++;
      continue;
    }
    const skipped = skipStringOrComment(source, i);
    if (skipped !== null && source[i] === '/') {
      i = skipped;
      continue;
    }
    return i;
  }
  return i;
}

// Strudel's .arp() accepts a mini-notation pattern of numeric chord-tone
// indices. A named mode like .arp("pinkyup") is syntactically valid JS, so the
// proxy dry-run below cannot catch it; it only fails later when Strudel queries
// the pattern and tries to index the collected chord haps with a non-number.
function findInvalidArpArguments(code: string): string[] {
  const invalid: string[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i + 2);
      i = end === -1 ? code.length : end + 1;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < code.length) {
        const c = code[i];
        i++;
        if (c === '\\') i++;
        if (c === quote) break;
      }
      continue;
    }
    // Match only actual method calls. This avoids flagging names such as
    // ".arpeggio" while still allowing whitespace before the opening paren.
    if (code.startsWith('.arp', i) && !/[A-Za-z0-9_$]/.test(code[i + 4] ?? '')) {
      let j = i + 4;
      while (/\s/.test(code[j] ?? '')) j++;
      if (code[j] !== '(') {
        i++;
        continue;
      }
      j++;
      while (/\s/.test(code[j] ?? '')) j++;
      const parsed = readQuotedString(code, j);
      if (parsed && /[A-Za-z_]/.test(parsed.value)) {
        invalid.push(parsed.value);
      }
      i = parsed?.end ?? j + 1;
      continue;
    }
    i++;
  }
  return invalid;
}

// .voicing() expects chord events. note("<Cm7 ...>").dict(...).voicing() is
// valid JavaScript and passes the proxy dry-run, but Strudel later sees no
// chord field on the haps and throws: [voicing]: unknown chord "undefined".
function hasNoteVoicingChain(code: string): boolean {
  let i = 0;
  while (i < code.length) {
    const skipped = skipStringOrComment(code, i);
    if (skipped !== null) {
      i = skipped;
      continue;
    }

    const prev = code[i - 1] ?? '';
    const next = code[i + 4] ?? '';
    if (
      !code.startsWith('note', i) ||
      /[A-Za-z0-9_$]/.test(prev) ||
      prev === '.' ||
      /[A-Za-z0-9_$]/.test(next)
    ) {
      i++;
      continue;
    }

    let j = skipWhitespaceAndComments(code, i + 4);
    if (code[j] !== '(') {
      i++;
      continue;
    }
    const close = findMatchingParen(code, j);
    if (close === -1) return false;
    j = close + 1;

    while (j < code.length) {
      j = skipWhitespaceAndComments(code, j);
      if (code[j] !== '.') break;
      j++;

      const nameStart = j;
      while (/[A-Za-z0-9_$]/.test(code[j] ?? '')) j++;
      const methodName = code.slice(nameStart, j);
      const argsStart = skipWhitespaceAndComments(code, j);
      if (methodName === 'voicing' && code[argsStart] === '(') return true;
      if (code[argsStart] !== '(') break;

      const argsEnd = findMatchingParen(code, argsStart);
      if (argsEnd === -1) return false;
      j = argsEnd + 1;
    }

    i = j;
  }
  return false;
}

// --- Code validation (no audio engine needed) ---

export async function validateCodeRuntime(code: string): Promise<ValidationResult> {
  const clean = normalizeCode(stripUIDecorations(code));
  if (!clean.trim()) return { ok: false, error: t('emptyCode'), kind: 'syntax' };

  // Proxy dry-run (caller guarantees the engine is ready — see App.tsx handleInstruction guard)
  // Both tempo forms: setcpm retunes the live scheduler just as setcps does,
  // and a dry run must not.
  const stripped = clean.replace(/^\s*setcp[sm]\([^)]*\)\s*;?\s*$/gm, '');

  const proxy = new Proxy({}, {
    has() { return true; },
    get(_t, key) {
      if (typeof key === 'symbol') return (globalThis as Record<symbol, unknown>)[key as unknown as symbol];
      const k = key as string;
      if (k === 'samples') return async () => {};
      const v = (globalThis as Record<string, unknown>)[k];
      if (v === undefined && !PASS_THROUGH.has(k)) {
        throw new ReferenceError(`${k} is not defined`);
      }
      return v;
    },
  });

  try {
    const transpiler = cachedTranspiler ?? (await import('@strudel/transpiler')).transpiler;
    cachedTranspiler = transpiler;
    // The player uses the transpiler's output with the same `{ ... }` and async
    // wrappers supplied by @strudel/core. Keep mini parsing for the dedicated
    // validateCodeTranspiler check, but execute the exact transformed JS here.
    const { output } = transpiler(stripped, { id: undefined, emitMiniLocations: false });
    // The transpiler rewrites named voices such as `$flute: pattern` to
    // `pattern.p('$flute')`. The real REPL injects `.p()` immediately before
    // evaluation, but validation runs outside that REPL closure. Supply the
    // side-effect-free part of the same contract while dry-running, then put
    // back any live REPL method so validation cannot register scheduler voices.
    const { Pattern } = await import('@strudel/core');
    const livePatternMethod = Object.getOwnPropertyDescriptor(Pattern.prototype, 'p');
    Object.defineProperty(Pattern.prototype, 'p', {
      configurable: true,
      writable: true,
      value(this: unknown) { return this; },
    });
    try {
      await new Function('__s__', `with (__s__) {\nreturn (async () => {\n${output}\n})()\n}`)(proxy);
    } finally {
      if (livePatternMethod) {
        Object.defineProperty(Pattern.prototype, 'p', livePatternMethod);
      } else {
        delete Pattern.prototype.p;
      }
    }
    // Check for hallucinated sample names after syntax/runtime validation passes.
    const unknownSamples = findUnknownSamples(code);
    if (unknownSamples.length > 0) {
      const quoted = unknownSamples.map((s) => `"${s}"`).join(', ');
      return {
        ok: false,
        kind: 'runtime',
        error: `Unknown sample name(s): ${quoted}. Use names and playback returned by searchSamples, sounds already in the code, or the built-in synths and drum names in the cheat sheet.`,
      };
    }
    // Catch Strudel API misuse that is syntactically valid but crashes during
    // pattern query, before it reaches live playback.
    const invalidArpArgs = findInvalidArpArguments(code);
    if (invalidArpArgs.length > 0) {
      const quoted = invalidArpArgs.map((s) => `"${s}"`).join(', ');
      return {
        ok: false,
        kind: 'runtime',
        error: `Invalid .arp() argument(s): ${quoted}. Strudel .arp() selects chord tones by numeric indices only, e.g. .arp("0 1 2 3") or .arp("3 2 1 0"); named modes such as "pinkyup" are not supported.`,
      };
    }
    // A chord name the dictionary lacks only logs `unknown chord` and goes silent.
    const { voicingRegistry } = await import('@strudel/tonal');
    const unknownChords = findUnknownChords(code, voicingRegistry as VoicingRegistry);
    if (unknownChords.length > 0) {
      const listed = unknownChords
        .map(({ chord, dictionary, suggestion }) => `"${chord}" (${dictionary}${suggestion ? `, write "${suggestion}"` : ''})`)
        .join(', ');
      return {
        ok: false,
        kind: 'runtime',
        error: `Unknown chord name(s) for .voicing(): ${listed}. These events would be silent. Use only chord names Strudel's dictionaries define: roots are uppercase (C, Db, F#); iReal symbols include ^7 or M7 (major 7, not maj7), -7 or m7 (minor 7), 7, h7 or m7b5 (half-diminished), o7 (diminished 7, not dim7), sus and 7sus (not sus4), add9, 69 (strudelDocs: voicing).`,
      };
    }
    // note(...).voicing() has no chord field, so Strudel later reports unknown chord "undefined".
    if (hasNoteVoicingChain(code)) {
      return {
        ok: false,
        kind: 'runtime',
        error: 'Use chord(...) before .voicing(); note(...) produces note events, so Strudel sees no chord field and crashes with unknown chord "undefined".',
      };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: getErrorMessage(e), kind: 'runtime' };
  }
}

/** One audible event of a layer, in cycles. */
export interface LayerEvent { begin: number; end: number }

/**
 * Compiles each `stack(...)` layer on its own and queries the events it really
 * produces over [0, cycles). Code before the stack (shared `const`s) and any chain
 * after it (`stack(...).mask(...)`) come along, so a layer sounds exactly as it does
 * inside the piece. Nothing plays and the live tempo is untouched: tempo calls are
 * removed and `samples`/`.p()` are inert. Events silenced by a gain of zero are
 * dropped; `mask` already removes its own. Keyed by layer name, or `''` for code
 * without a stack. Needs the engine's evalScope to have run (the studio is up).
 */
export async function queryLayerEvents(code: string, cycles: number): Promise<Map<string, LayerEvent[]>> {
  const clean = cleanForQuery(code);
  const score = parseScore(clean);
  // `$:` tracks register through `.p()`; one evaluation yields them in order.
  if (score.shape === 'tracks' && !score.hasStack) {
    const tracks = analyzeScore(clean).tracks.map(({ name, muted }) => ({ name, muted }));
    return queryEvents([{ name: '', code: clean, tracks }], cycles, noKey);
  }
  const slots = score.hasStack && score.layers.length > 0
    ? score.layers.map(layer => ({
      name: layer.name,
      code: clean.slice(0, score.stackArgsStart) + layer.source + clean.slice(score.stackArgsEnd),
    }))
    : [{ name: '', code: clean }];
  return queryEvents(slots, cycles, noKey);
}

const noKey = () => undefined;

/**
 * Like `queryLayerEvents`, for code whose tracks are marked with
 * `__track('name', pattern)` (see receipt-tracks): one evaluation, each event
 * filed under the innermost mark around it. Unmarked events are left out.
 */
export async function queryTrackEvents(instrumented: string, cycles: number): Promise<Map<string, LayerEvent[]>> {
  const events = await queryEvents([{ name: '', code: cleanForQuery(instrumented) }], cycles, value => {
    const track = value && typeof value === 'object' ? (value as Record<string, unknown>)[TRACK_MARK] : undefined;
    return typeof track === 'string' ? track : null;
  });
  events.delete('');
  return events;
}

const cleanForQuery = (code: string) =>
  normalizeCode(stripUIDecorations(code)).replace(/^\s*setcp[sm]\([^)]*\)\s*;?\s*$/gm, '');

export type TrackViewComparison =
  | { ok: true }
  | { ok: false; kind: 'names'; missing: string[]; extra: string[] }
  | { ok: false; kind: 'events'; track: string; cycle: number };

const SIGNATURE_FIELDS = ['s', 'bank', 'n', 'note', 'freq', 'gain', 'velocity'] as const;

/** Wraps each track expression in `__track(name, …)` so its events carry the name. */
function instrumentTracks(code: string): { code: string; names: string[]; tracks?: { name: string; muted: boolean }[] } | null {
  const model = analyzeScore(code);
  if (model.shape !== 'tracks' && model.shape !== 'sections') return null;
  let instrumented = code;
  for (const { name, expression } of [...trackExpressions(model)].sort((a, b) => b.expression.start - a.expression.start)) {
    instrumented = instrumented.slice(0, expression.start)
      // Single quotes: the transpiler turns double-quoted strings into mini-notation.
      + `${TRACK_MARK}('${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}', ` + instrumented.slice(expression.start, expression.end) + ')'
      + instrumented.slice(expression.end);
  }
  return {
    code: cleanForQuery(instrumented),
    names: model.tracks.filter(track => !track.muted).map(track => track.name),
    tracks: model.trackForm === 'dollar' ? model.tracks.map(({ name, muted }) => ({ name, muted })) : undefined,
  };
}

/** Each track's onsets as comparable keys (time span, sound, pitch, gain), by @layer name. */
export type TrackSignatures = Map<string, { begin: number; key: string }[]>;

/**
 * Queries a track or section view's per-track onsets over [0, cycles); null
 * when it has no tracks. `cuts` are where the views being compared regroup the
 * music (section starts), and `spans` limits the query (see QueryWindows).
 */
export async function queryTrackSignatures(code: string, cycles: number, windows: QueryWindows = {}): Promise<TrackSignatures | null> {
  const instrumented = instrumentTracks(code);
  if (!instrumented) return null;
  const byTrack: TrackSignatures = new Map(instrumented.names.map(name => [name, []]));
  await forEachOnset([{ name: '', code: instrumented.code, tracks: instrumented.tracks }], cycles, (_part, hap) => {
    const value = hap.value && typeof hap.value === 'object' ? hap.value as Record<string, unknown> : {};
    const track = value[TRACK_MARK];
    if (typeof track !== 'string') return;
    const span = hap.whole ?? hap.part;
    const begin = Number(span.begin.valueOf());
    const fields = SIGNATURE_FIELDS.map(field => String(value[field] ?? ''));
    const key = [begin.toFixed(6), Number(span.end.valueOf()).toFixed(6), ...fields].join('|');
    if (!byTrack.has(track)) byTrack.set(track, []);
    byTrack.get(track)!.push({ begin, key });
  }, windows);
  return byTrack;
}

/**
 * Regrouping a track on whole cycles (arrange, ribbon) cuts any event that
 * crosses a cut: one shifted past a cycle line by `.late()`/`.nudge()` keeps
 * its onset but ends at the cut, and leaves a stub under CUT_STUB cycles at
 * the start of the next stretch. Neither is a musical change, so the
 * comparison allows exactly these two differences.
 */
const CUT_STUB = 1 / 64;
const onCycleLine = (time: number) => Math.abs(time - Math.round(time)) < 1e-6;

/**
 * Compares two views' signatures track by track. A track that is silent may be
 * left out of one view; any track that sounds must sound the same in both,
 * apart from the cuts at cycle lines described above.
 */
export function compareTrackSignatures(tracks: TrackSignatures, sections: TrackSignatures): TrackViewComparison {
  const sounding = (map: TrackSignatures) => [...map].filter(([, events]) => events.length).map(([name]) => name);
  const missing = sounding(tracks).filter(name => !sections.has(name));
  const extra = sounding(sections).filter(name => !tracks.has(name));
  if (missing.length || extra.length) return { ok: false, kind: 'names', missing, extra };
  // An onset and its fields, without the end; the end is matched separately.
  const parse = ({ begin, key }: { begin: number; key: string }) => {
    const [, endText, ...fields] = key.split('|');
    return { begin, end: Number(endText), onset: [begin.toFixed(6), ...fields].join('|') };
  };
  const stub = (event: { begin: number; end: number }) => onCycleLine(event.begin) && event.end - event.begin < CUT_STUB;
  const sameEnd = (a: number, b: number) => Math.abs(a - b) < 1e-6
    || ((onCycleLine(a) || onCycleLine(b)) && Math.abs(a - b) < CUT_STUB);
  let first: { track: string; cycle: number } | undefined;
  for (const name of new Set([...tracks.keys(), ...sections.keys()])) {
    const events = (tracks.get(name) ?? []).map(parse);
    const other = (sections.get(name) ?? []).map(parse).filter(event => !stub(event));
    const left = new Map<string, number[]>();
    for (const event of events) left.set(event.onset, [...(left.get(event.onset) ?? []), event.end]);
    const unmatched: number[] = [];
    for (const event of other) {
      const ends = left.get(event.onset) ?? [];
      const index = ends.findIndex(end => sameEnd(end, event.end));
      if (index >= 0) ends.splice(index, 1);
      else unmatched.push(event.begin);
    }
    for (const event of events) {
      const ends = left.get(event.onset);
      if (!ends?.length) continue;
      // An original stub at a cycle line may be cut away in the other view.
      if (!stub(event)) unmatched.push(event.begin);
      ends.splice(0, 1);
    }
    if (!unmatched.length) continue;
    const cycle = Math.floor(Math.min(...unmatched));
    if (!first || cycle < first.cycle) first = { track: name, cycle };
  }
  return first ? { ok: false, kind: 'events', ...first } : { ok: true };
}

/**
 * Checks that the section view plays the same music as the track view: both
 * are queried over [0, cycles) and each sounding `@layer` track's onsets (time
 * span, sound, pitch, gain) must match. Reports the first differing track and
 * cycle. Needs the engine's evalScope to have run.
 */
export async function compareTrackViews(trackCode: string, sectionCode: string, cycles: number, windows: QueryWindows = {}): Promise<TrackViewComparison> {
  const tracks = await queryTrackSignatures(trackCode, cycles, windows);
  const sections = await queryTrackSignatures(sectionCode, cycles, windows);
  if (!tracks || !sections) return { ok: false, kind: 'names', missing: [], extra: [] };
  return compareTrackSignatures(tracks, sections);
}

export interface TrackInspection {
  track: string;
  /** Onsets over the inspected cycles. */
  events: number;
  /** The first cycle that sounds, as note / n / sound per onset, e.g. `c4 e4 g4`. */
  preview: string;
  /** Onsets whose pitch falls back to superdough's default: a synth or GM sound with n but no note/freq. */
  pitchless: number;
  /** Distinct sound + variant index pairs played by this track (with bank prefix applied). */
  sounds?: { sound: string; variant: number }[];
  /** Onsets whose gain is not a number. */
  nanGain: number;
  /** Onset times in cycles, in query order (capped), for rhythm checks such as swing. */
  onsets?: number[];
  /** Pitched events (note or freq): onset, sounding length in cycles after clip/legato, release in seconds. */
  notes?: { begin: number; length: number; release: number }[];
}

const INSPECT_EVENT_CAP = 512;

const PITCHED_SYNTHS = new Set(['sine', 'sin', 'sawtooth', 'saw', 'square', 'sqr', 'triangle', 'tri', 'supersaw', 'pulse']);

/**
 * Per-track facts the dry run cannot see as errors: tracks that never sound,
 * synth/GM events with no pitch (superdough then plays a fixed default note),
 * NaN gain, and a one-line preview of the first sounding cycle. Needs the
 * engine's evalScope to have run.
 */
export async function inspectTracks(code: string, cycles: number): Promise<TrackInspection[]> {
  const instrumented = instrumentTracks(code);
  const slot = instrumented
    ? { name: '', code: instrumented.code, tracks: instrumented.tracks }
    : { name: 'main', code: cleanForQuery(code) };
  const names = instrumented ? instrumented.names : ['main'];
  const stats = new Map<string, TrackInspection & { firstCycle?: number; tokens: { begin: number; text: string }[]; soundKeys: Set<string> }>(
    names.map(track => [track, { track, events: 0, preview: '', pitchless: 0, nanGain: 0, tokens: [], onsets: [], notes: [], sounds: [], soundKeys: new Set() }]),
  );
  await forEachOnset([slot], cycles, (part, hap) => {
    const value = hap.value && typeof hap.value === 'object' ? hap.value as Record<string, unknown> : { value: hap.value };
    const track = instrumented ? value[TRACK_MARK] : part;
    if (typeof track !== 'string' || !stats.has(track)) return;
    const entry = stats.get(track)!;
    const begin = Number((hap.whole ?? hap.part).begin.valueOf());
    entry.events++;
    const sound = typeof value.s === 'string' ? value.s : undefined;
    if (sound) {
      const name = value.bank ? `${value.bank}_${sound}` : sound;
      const variant = Number(value.n ?? 0);
      const key = `${name.toLowerCase()}:${variant}`;
      if (!entry.soundKeys.has(key)) {
        entry.soundKeys.add(key);
        entry.sounds!.push({ sound: name, variant });
      }
    }
    if (value.note === undefined && value.freq === undefined && value.n !== undefined
      && sound && (PITCHED_SYNTHS.has(sound) || sound.startsWith('gm_'))) entry.pitchless++;
    if (value.gain !== undefined && Number.isNaN(Number(value.gain))) entry.nanGain++;
    if (entry.onsets!.length < INSPECT_EVENT_CAP) entry.onsets!.push(begin);
    if ((value.note !== undefined || value.freq !== undefined) && hap.whole && entry.notes!.length < INSPECT_EVENT_CAP) {
      // Strudel's own rule: an explicit duration, else the whole span, times clip (legato is the same control).
      const span = typeof value.duration === 'number' ? value.duration : Number(hap.whole.end.valueOf()) - begin;
      const clip = typeof value.clip === 'number' ? value.clip : typeof value.legato === 'number' ? value.legato : 1;
      const release = typeof value.release === 'number' ? value.release : 0;
      entry.notes!.push({ begin, length: span * clip, release });
    }
    const cycle = Math.floor(begin);
    entry.firstCycle ??= cycle;
    if (cycle === entry.firstCycle && entry.tokens.length < 16) {
      entry.tokens.push({ begin, text: String(value.note ?? value.freq ?? value.n ?? sound ?? value.value ?? '?') });
    }
  });
  return [...stats.values()].map(({ tokens, firstCycle, soundKeys: _, ...entry }) => ({
    ...entry,
    preview: tokens.length
      ? `${firstCycle ? `cycle ${firstCycle}: ` : ''}${tokens.sort((a, b) => a.begin - b.begin).map(token => token.text).join(' ')}`
      : '',
  }));
}

/**
 * Every audible onset of each track over [0, cycles), in cycles: the pitch of
 * a pitched event as a MIDI number, the sound of the rest. The agent reads the
 * piece's groove from this when it writes a voice against layers it did not
 * write in this run.
 */
export async function soundingEvents(code: string, cycles: number): Promise<SoundingLayers> {
  const instrumented = instrumentTracks(code);
  const slot = instrumented
    ? { name: '', code: instrumented.code, tracks: instrumented.tracks }
    : { name: 'main', code: cleanForQuery(code) };
  const { noteToMidi, freqToMidi } = await import('@strudel/core');
  const layers: SoundingLayers = Object.fromEntries((instrumented ? instrumented.names : ['main']).map(name => [name, []]));
  await forEachOnset([slot], cycles, (part, hap) => {
    const value = hap.value && typeof hap.value === 'object' ? hap.value as Record<string, unknown> : { value: hap.value };
    const track = instrumented ? value[TRACK_MARK] : part;
    if (typeof track !== 'string' || !layers[track]) return;
    const span = hap.whole ?? hap.part;
    const begin = Number(span.begin.valueOf());
    const end = Number(span.end.valueOf());
    let midi: number | undefined;
    try {
      if (typeof value.note === 'number') midi = value.note;
      else if (typeof value.note === 'string') midi = noteToMidi(value.note);
      else if (typeof value.freq === 'number') midi = Math.round(freqToMidi(value.freq));
    } catch { midi = undefined; }
    const sound = typeof value.s === 'string' ? value.s : undefined;
    const factor = (key: string) => (typeof value[key] === 'number' && Number.isFinite(value[key]) ? value[key] as number : 1);
    const level = factor('gain') * factor('velocity') * factor('postgain');
    layers[track].push({ begin, end, level, ...(midi !== undefined && Number.isFinite(midi) && { midi }), ...(sound && { sound }) });
  });
  for (const events of Object.values(layers)) events.sort((a, b) => a.begin - b.begin);
  return layers;
}

/** Marks every event of `pattern` with `name`, unless an inner mark already did. */
function markTrack(name: string, pattern: { withValue?: (f: (value: unknown) => unknown) => unknown }) {
  if (!pattern || typeof pattern.withValue !== 'function') return pattern;
  return pattern.withValue(value => (value && typeof value === 'object' && !(TRACK_MARK in value)
    ? { ...value, [TRACK_MARK]: name }
    : value));
}

/**
 * Where to query: `spans` limits the query to those stretches (default
 * [0, cycles)); `cuts` breaks it at those times (see forEachOnset).
 */
export interface QueryWindows {
  cuts?: number[];
  spans?: [number, number][];
  /**
   * Continuous signals (`sine`, `perlin`, `rand`, …) hold one value. For
   * comparing two groupings of the same music where a signal may restart with
   * a section: what must match is the notes, sounds and levels, not where a
   * slow modulation happens to be.
   */
  steady?: boolean;
}

const STEADY_SIGNALS = ['sine', 'cosine', 'saw', 'isaw', 'tri', 'square', 'perlin', 'rand'];
const STEADY_BIPOLAR = ['sine2', 'cosine2', 'saw2', 'isaw2', 'tri2', 'square2', 'rand2'];

function queryWindows(cycles: number, { cuts = [], spans = [[0, cycles]] }: Pick<QueryWindows, 'cuts' | 'spans'>): [number, number][] {
  const windows: [number, number][] = [];
  for (const [from, to] of spans) {
    const start = Math.max(0, from);
    const end = Math.min(cycles, to);
    if (!(end > start)) continue;
    const edges = [...new Set([start, ...cuts.filter(cut => cut > start && cut < end), end])].sort((a, b) => a - b);
    edges.slice(1).forEach((edge, index) => windows.push([edges[index], edge]));
  }
  return windows;
}

type QuerySlot = { name: string; code: string; tracks?: { name: string; muted: boolean }[] };
type QueryablePattern = { queryArc?: (begin: number, end: number) => StrudelHap[] };

/**
 * Evaluates each slot with tempo calls, `samples` and `.p()` made inert, and
 * hands every audible onset over [0, cycles) to `visit` with its part's name.
 * A slot with `tracks` is a `$:` script: each `$:` registers one pattern
 * through `.p()`, in source order, and muted tracks are left out.
 */
// forEachOnset swaps Pattern.prototype.p for the duration of a query; two
// overlapping queries would restore each other's stand-in as the live method.
let onsetQueue: Promise<unknown> = Promise.resolve();

function forEachOnset(
  slots: QuerySlot[],
  cycles: number,
  visit: (part: string, hap: StrudelHap) => void,
  options: QueryWindows = {},
): Promise<void> {
  return queueEvaluation(() => queryOnsets(slots, cycles, visit, options));
}

function queueEvaluation<T>(task: () => Promise<T>): Promise<T> {
  const run = onsetQueue.then(task);
  onsetQueue = run.catch(() => undefined);
  return run;
}

/**
 * Runs a script the way the REPL does, but against `scope` instead of the live
 * engine: `.p()` (what `$:` becomes) only collects, in source order. Call it
 * through `queueEvaluation`.
 */
async function evaluateOutsideRepl(
  code: string,
  scope: object,
): Promise<{ returned: unknown; registered: { id: string; pattern: unknown }[] }> {
  const { Pattern } = await import('@strudel/core');
  const transpiler = cachedTranspiler ?? (await import('@strudel/transpiler')).transpiler;
  cachedTranspiler = transpiler;
  const livePatternMethod = Object.getOwnPropertyDescriptor(Pattern.prototype, 'p');
  const registered: { id: string; pattern: unknown }[] = [];
  Object.defineProperty(Pattern.prototype, 'p', {
    configurable: true,
    writable: true,
    value(this: unknown, id: unknown) { registered.push({ id: String(id), pattern: this }); return this; },
  });
  try {
    const { output } = transpiler(code, { id: undefined, emitMiniLocations: false });
    const returned = await new Function('__s__', `with (__s__) {\nreturn (async () => {\n${output}\n})()\n}`)(scope);
    return { returned, registered };
  } finally {
    if (livePatternMethod) Object.defineProperty(Pattern.prototype, 'p', livePatternMethod);
    else delete Pattern.prototype.p;
  }
}

/**
 * Compiles an explicit Strudel script outside the live REPL so historical chat
 * cards can export their exact version without overwriting the editor buffer.
 */
export async function compileCodeForExport(code: string): Promise<{ pattern: QueryablePattern; cps: number }> {
  const { stack } = await import('@strudel/core');
  type Transform = (pattern: unknown) => unknown;
  const allTransforms: Transform[] = [];
  let eachTransform: Transform | undefined;
  let capturedCps: number | undefined;
  const globalRecord = globalThis as Record<string | symbol, unknown>;
  const overrides: Record<string, unknown> = {
    hush: () => {},
    setcps: (val: unknown) => {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) capturedCps = n;
    },
    setcpm: (val: unknown) => {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) capturedCps = n / 60;
    },
    all: (transform: Transform) => { allTransforms.push(transform); },
    each: (transform: Transform) => { eachTransform = transform; },
    samples: async (...args: unknown[]) => {
      const globalSamples = globalRecord.samples;
      if (typeof globalSamples === 'function') {
        try {
          await (globalSamples as (...a: unknown[]) => unknown)(...args);
        } catch { /* sample pack fetch errors should not abort offline compilation */ }
      }
    },
  };
  const scope = new Proxy({}, {
    has() { return true; },
    get(_t, key) {
      if (typeof key === 'string' && Object.hasOwn(overrides, key)) return overrides[key];
      return globalRecord[key];
    },
  });
  const prepared = normalizeCode(stripUIDecorations(code));
  let evaluated: { returned: unknown; registered: { id: string; pattern: unknown }[] };
  try {
    evaluated = await queueEvaluation(() => evaluateOutsideRepl(prepared, scope));
  } catch (error) {
    if (error instanceof AudioExportError) throw error;
    throw new AudioExportError('parse_failed', 'Code failed to parse — cannot export');
  }
  const { returned, registered } = evaluated;
  const sounding = registered.filter(({ id }) => !id.startsWith('_') && !id.endsWith('_')).map(({ pattern }) => pattern);
  let pattern: unknown = registered.length
    ? stack(...sounding.map(item => (eachTransform ? eachTransform(item) : item)))
    : eachTransform ? eachTransform(returned) : returned;
  for (const transform of allTransforms) pattern = transform(pattern);
  if (typeof (pattern as QueryablePattern | undefined)?.queryArc !== 'function') {
    throw new AudioExportError('parse_failed', 'Code failed to parse — cannot export');
  }
  const fallbackCps = parseScore(prepared).cps;
  const cps = capturedCps ?? (fallbackCps != null && fallbackCps > 0 ? fallbackCps : 0.5);
  return { pattern: pattern as QueryablePattern, cps };
}

/**
 * The pattern of some tracks as they play inside the piece, for exporting them
 * without the rest. Compiled outside the REPL, whose `code` is the editor's: evaluating
 * the isolated script there would show and save it as the user's piece.
 */
export async function compileTracks(code: string, tracks: readonly string[]): Promise<QueryablePattern> {
  const isolated = isolateTracks(code, tracks);
  if (isolated === null) throw new AudioExportError('track_missing', t('exportTrackMissing'));
  const { stack } = await import('@strudel/core');
  type Transform = (pattern: unknown) => unknown;
  const allTransforms: Transform[] = [];
  let eachTransform: Transform | undefined;
  const overrides: Record<string, unknown> = {
    samples: async () => {},
    setcps: () => {},
    setcpm: () => {},
    all: (transform: Transform) => { allTransforms.push(transform); },
    each: (transform: Transform) => { eachTransform = transform; },
  };
  const scope = new Proxy({}, {
    has() { return true; },
    get(_t, key) {
      if (typeof key === 'string' && Object.hasOwn(overrides, key)) return overrides[key];
      return (globalThis as Record<string | symbol, unknown>)[key];
    },
  });
  const { returned, registered } = await queueEvaluation(() => evaluateOutsideRepl(cleanForQuery(isolated), scope));
  // The REPL's own assembly: `_$:` is muted, `each` runs per track, `all` on the sum.
  const sounding = registered.filter(({ id }) => !id.startsWith('_') && !id.endsWith('_')).map(({ pattern }) => pattern);
  let pattern: unknown = registered.length
    ? stack(...sounding.map(item => (eachTransform ? eachTransform(item) : item)))
    : eachTransform ? eachTransform(returned) : returned;
  for (const transform of allTransforms) pattern = transform(pattern);
  if (typeof (pattern as QueryablePattern | undefined)?.queryArc !== 'function') throw new AudioExportError('track_missing', t('exportTrackMissing'));
  return pattern as QueryablePattern;
}

async function queryOnsets(
  slots: QuerySlot[],
  cycles: number,
  visit: (part: string, hap: StrudelHap) => void,
  options: QueryWindows,
): Promise<void> {
  const windows = queryWindows(cycles, options);
  const inert = new Set(['samples', 'setcps', 'setcpm', 'hush']);
  const { signal } = await import('@strudel/core');
  const steady = new Map<string, unknown>(options.steady
    ? [...STEADY_SIGNALS.map(name => [name, signal(() => 0.5)] as const), ...STEADY_BIPOLAR.map(name => [name, signal(() => 0)] as const)]
    : []);
  const scope = new Proxy({}, {
    has() { return true; },
    get(_t, key) {
      if (typeof key === 'symbol') return (globalThis as Record<symbol, unknown>)[key as unknown as symbol];
      if (inert.has(key)) return async () => {};
      if (key === TRACK_MARK) return markTrack;
      if (steady.has(key)) return steady.get(key);
      return (globalThis as Record<string, unknown>)[key];
    },
  });
  for (const slot of slots) {
    const { returned, registered } = await evaluateOutsideRepl(slot.code, scope);
    const parts = slot.tracks
      ? slot.tracks.flatMap((track, index) => {
        if (index >= registered.length) throw new Error(`Track ${track.name} did not register a pattern`);
        return track.muted ? [] : [{ name: track.name, pattern: registered[index].pattern as QueryablePattern }];
      })
      : [{ name: slot.name, pattern: returned as QueryablePattern }];
    for (const { name, pattern } of parts) {
      if (!pattern || typeof pattern.queryArc !== 'function') throw new Error(`Layer ${name || 'main'} is not a pattern`);
      // A continuous signal (`sine`, `perlin`) used as a patterned argument is
      // sampled at the start of each query, so where queries begin changes
      // the events. Callers comparing two groupings of the same music pass
      // the cuts between them; both are then queried in the same pieces.
      for (const [from, to] of windows) for (const hap of pattern.queryArc(from, to)) {
        if (hap.hasOnset && !hap.hasOnset()) continue;
        const value = hap.value;
        if (value && typeof value === 'object') {
          const { gain, velocity, postgain } = value as Record<string, unknown>;
          if (gain === 0 || velocity === 0 || postgain === 0) continue;
        }
        visit(name, hap);
      }
    }
  }
}

/**
 * Collects each slot's onsets over [0, cycles). `keyOf` files an event under
 * another name than its part's (`null` drops it; `undefined` keeps the part's name).
 */
async function queryEvents(
  slots: QuerySlot[],
  cycles: number,
  keyOf: (value: unknown) => string | null | undefined,
): Promise<Map<string, LayerEvent[]>> {
  const result = new Map<string, LayerEvent[]>();
  if (keyOf === noKey) {
    for (const slot of slots) {
      for (const name of slot.tracks ? slot.tracks.map(track => track.name) : [slot.name]) result.set(name, []);
    }
  }
  await forEachOnset(slots, cycles, (part, hap) => {
    const key = keyOf(hap.value);
    if (key === null) return;
    const name = key ?? part;
    const span = hap.whole ?? hap.part;
    if (!result.has(name)) result.set(name, []);
    result.get(name)!.push({ begin: Number(span.begin.valueOf()), end: Number(span.end.valueOf()) });
  });
  return result;
}

interface StrudelHap {
  hasOnset?: () => boolean;
  value: unknown;
  whole?: { begin: { valueOf(): number }; end: { valueOf(): number } };
  part: { begin: { valueOf(): number }; end: { valueOf(): number } };
}

// Runs the Strudel transpiler to catch mini-notation parse errors that the
// Proxy dry-run cannot see (e.g. unclosed brackets in "bd [sd").
// Returns ok:true when the transpiler is not yet loaded (first run before attach).
export function validateCodeTranspiler(code: string): { ok: boolean; error?: string } {
  if (!cachedTranspiler) return { ok: true };
  const clean = stripUIDecorations(code);
  try {
    cachedTranspiler(clean);
    return { ok: true };
  } catch (e) {
    const msg = getErrorMessage(e);
    // Only surface errors explicitly from the mini-notation parser (prefixed with
    // "[mini]" by mini2ast). Other transpiler errors (acorn JS parse issues,
    // unregistered plugins, etc.) may be false positives — let them pass through.
    if (msg.startsWith('[mini]')) {
      return { ok: false, error: msg };
    }
    return { ok: true };
  }
}
