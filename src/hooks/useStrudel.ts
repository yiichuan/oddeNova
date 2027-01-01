import { PlaybackTelemetry, type PlaybackSource } from '../lib/playback-telemetry';
import type { AnalyticsContext } from '../lib/analytics-context';
import { useState, useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { getEngineUnavailableMessage } from '../lib/engine-status';
import { isAbortError } from '../lib/errors';
import { t } from '../lib/i18n';
import {
  strudelService,
  type AudioExportErrorCode,
  type StrudelState,
  type TransportEvent,
} from '../services/strudel';
import type { ExportParams } from './useExportPopoverController';
import type { SoundPreviewOptions } from '../lib/sample-preview';

// Both views read the singleton scheduler. It can advance between two RAF
// callbacks in the same paint, especially on short loops. Share just that
// sample, never a seek, pause, or other non-frame read.
let frameSample: { time: number; revision: number; clock: ReturnType<typeof strudelService.getTrackClock> } | undefined;
function readTrackClock(time?: number) {
  if (time === undefined) return strudelService.getTrackClock();
  const revision = strudelService.transportSnapshot.revision;
  if (frameSample?.time !== time || frameSample.revision !== revision) {
    frameSample = { time, revision, clock: strudelService.getTrackClock() };
  }
  return frameSample.clock;
}

function readPlaybackPosition(time?: number) {
  return time === undefined ? strudelService.getPlaybackPosition() : readTrackClock(time).absoluteCycle;
}

const EXPORT_ERROR_CODE_KEYS: Readonly<Record<AudioExportErrorCode, string>> = {
  engine_unavailable: 'engineStarting',
  invalid_cycle: 'cycleError',
  parse_failed: 'exportParseFailed',
  track_missing: 'exportTrackMissing',
};

function mapExportErrorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && Object.hasOwn(EXPORT_ERROR_CODE_KEYS, code)) {
      return t(EXPORT_ERROR_CODE_KEYS[code as AudioExportErrorCode]);
    }
  }
  if (error instanceof Error) {
    if (error.message === t('cycleError')) return t('cycleError');
    if (error.message === t('exportTrackMissing')) return t('exportTrackMissing');
  }
  return t('exportFailed');
}

const MAX_HISTORY = 50;
const subscribeToStrudelState = (listener: () => void) => strudelService.onStateChange(listener);
const unavailablePlayback = new PlaybackTelemetry();

export function useStrudel() {
  const [state, setState] = useState<StrudelState>(() => ({
    playbackMode: strudelService.playbackMode,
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
  }));

  const historyRef = useRef<string[]>([]);
  const [historyLen, setHistoryLen] = useState(0);

  const exportActive = useRef(false);
  const [exportState, setExportState] = useState<{
    status: 'idle' | 'exporting' | 'error';
    progress: number;
    error?: string;
  }>({ status: 'idle', progress: 0 });

  useEffect(() => {
    const unsub = strudelService.onStateChange(setState);
    return unsub;
  }, []);

  const setRoot = useCallback((el: HTMLDivElement) => {
    void strudelService.attach(el).catch(() => {});
  }, []);

  // play(code?) — if code provided, set it first then evaluate. `startCycle`
  // starts the piece that far in rather than where it was left.
  const play = useCallback(async (
    code?: string, source: PlaybackSource = 'manual', context?: AnalyticsContext, signal?: AbortSignal,
    startCycle?: number,
  ) => {
    if (signal?.aborted) return false;
    if (!strudelService.isReady) {
      const attempt = unavailablePlayback.request(source, context);
      unavailablePlayback.finish('startup_failed', attempt, undefined, 'engine_unavailable');
      setState(s => ({
        ...s,
        error: getEngineUnavailableMessage(s.engineStatus) ?? t('engineStarting'),
      }));
      return false;
    }
    try {
      const currentCode = strudelService.code;
      if (code !== undefined && code !== currentCode) {
        strudelService.setCode(code);
      }
      if (startCycle !== undefined) strudelService.seekToCycle(startCycle);
      if (currentCode) {
        historyRef.current.push(currentCode);
        if (historyRef.current.length > MAX_HISTORY) historyRef.current.shift();
        setHistoryLen(historyRef.current.length);
      }
      const playing = await strudelService.play(source, context, signal);
      return signal ? playing : true;
    } catch {
      return false;
    }
  }, []);

  const stop = useCallback(() => {
    strudelService.stop();
  }, []);

  const pause = useCallback(() => {
    strudelService.pause();
  }, []);

  // Hot-swap the running pattern with whatever is in the editor now, without
  // stopping the transport. See `strudelService.update`.
  const update = useCallback(async () => {
    try {
      await strudelService.update();
      return true;
    } catch {
      return false;
    }
  }, []);

  const setCode = useCallback((code: string) => {
    strudelService.setCode(code);
  }, []);

  const getDisplayedCode = useCallback(() => strudelService.getDisplayedCode(), []);

  const setReadOnly = useCallback((on: boolean) => {
    strudelService.setReadOnly(on);
  }, []);

  const setError = useCallback((error: string | null) => {
    setState(s => ({ ...s, error }));
  }, []);

  const reinit = useCallback(() => strudelService.reinit(), []);

  const undo = useCallback(async () => {
    const prev = historyRef.current.pop();
    setHistoryLen(historyRef.current.length);
    if (prev) {
      strudelService.setCode(prev);
      await strudelService.play();
    } else {
      strudelService.stop();
      strudelService.setCode('');
    }
  }, []);

  const canUndo = historyLen > 0 || state.code !== '';

  // Export the current pattern to WAV, MP3, or M4A.
  // strudelService restores the latest live master volume and LPF automatically when
  // rebuilding the live audio graph in finally — callers must not write back stale values.
  const exportAudio = useCallback(
    async (params: ExportParams): Promise<boolean> => {
      if (exportActive.current) return false;
      exportActive.current = true;
      setExportState({ status: 'exporting', progress: 0 });
      try {
        await strudelService.exportAudio({
          ...params,
          onProgress: (p) => {
            if (!params.signal?.aborted) setExportState((s) => ({ ...s, progress: p }));
          },
        });
        params.signal?.throwIfAborted();
        setExportState((s) => ({ ...s, progress: 1 }));
        return true;
      } catch (e) {
        if (isAbortError(e, params.signal)) {
          setExportState({ status: 'idle', progress: 0 });
          return false;
        }
        console.error('[audio export] failed', e);
        setExportState({ status: 'error', progress: 0, error: mapExportErrorMessage(e) });
        return false;
      } finally {
        exportActive.current = false;
      }
    },
    [],
  );

  const previewSound = useCallback(
    (name: string, options?: SoundPreviewOptions) => strudelService.previewSound(name, options),
    [],
  );

  const previewChord = useCallback(
    (name: string, options: { variant?: number; notes: readonly string[] }) => strudelService.previewChord(name, options),
    [],
  );

  const describeSounds = useCallback(
    (names: readonly string[]) => strudelService.describeSounds(names),
    [],
  );

  const resetExportState = useCallback(() => {
    setExportState({ status: 'idle', progress: 0 });
  }, []);

  return {
    code: state.code,
    currentCode: state.code,
    trackEditRevision: strudelService.trackEditRevision,
    trackHistory: strudelService.trackHistory,
    bindGrid: strudelService.bindGrid,
    activeCode: state.activeCode,
    isPlaying: state.isPlaying,
    playbackMode: state.playbackMode,
    togglePlaybackMode: strudelService.togglePlaybackMode,
    isPaused: state.isPaused,
    isStarting: state.isStarting,
    engineReady: state.engineReady,
    engineStatus: state.engineStatus,
    accentColor: state.accentColor,
    isDirty: state.isDirty,
    error: state.error,
    canUndo,
    setRoot,
    play,
    pause,
    update,
    stop,
    getPlaybackPosition: readPlaybackPosition,
    getTrackClock: strudelService.getTrackClock,
    seekPlayback: strudelService.seekPlayback,
    setCode,
    getDisplayedCode,
    setReadOnly,
    setError,
    undo,
    init: stop, // no-op; engine initializes on first attach
    reinit,
    exportState,
    exportAudio,
    resetExportState,
    previewSound,
    previewChord,
    describeSounds,
    scrollCodeToBottom: () => strudelService.scrollCodeToBottom(),
    scrollCodeToPosition: (pos: number) => strudelService.scrollCodeToPosition(pos),
    scrollCodeRangeIntoView: (from: number, to: number) => strudelService.scrollCodeRangeIntoView(from, to),
    scrollCodePositionIntoViewEased: (from: number, ms: number) => strudelService.scrollCodePositionIntoViewEased(from, ms),
    getCodeRangeRect: (from: number, to: number) => strudelService.getCodeRangeRect(from, to),
    getPlaybackCycle: () => strudelService.getPlaybackCycle(),
    seekToCycle: (cycle: number) => strudelService.seekToCycle(cycle),
    scrollCodeToBottomEased: (ms: number, easing?: 'out' | 'inOut') => strudelService.scrollCodeToBottomEased(ms, easing),
    // [video] Frame-driven scroll for Remotion rendering (VIDEO_SCROLL_PROGRESS); unused in normal app flow
    scrollCodeToBottomProgress: (p: number) => strudelService.scrollCodeToBottomProgress(p),
    triggerFadeIn: () => strudelService.triggerFadeIn(),
    // [video] Allow App.tsx's postMessage handler to inject Remotion frame time into the Strudel scheduler, driving the highlight box
    setVideoTime: (t: number) => strudelService.setVideoTime(t),
  };
}

/**
 * The latest discrete transport event, re-read only when the service publishes
 * a new one. Frame-level positions never come through here — consumers sample
 * `getPlaybackPosition` locally for those; these notifications are for the
 * one redraw a seek, pause, stop or code rewind needs.
 */
export function useTransportEvent(): TransportEvent {
  return useSyncExternalStore(
    strudelService.onTransportChange,
    () => strudelService.transportSnapshot,
  );
}

/** Just the transport notification revision, for consumers that only redraw. */
export function useTransportRevision(): number {
  return useSyncExternalStore(
    strudelService.onTransportChange,
    () => strudelService.transportSnapshot.revision,
  );
}

/** Keeps animation-frame data out of App's shared playback state. */
export function useStrudelTracks(scopeKey: string) {  const preview = strudelService.trackPreview;
  const snapshot = useSyncExternalStore(preview.subscribe, () => preview.snapshot);
  const fullScene = useSyncExternalStore(preview.subscribeFullScene, () => preview.fullSceneSnapshot);
  const publishedCode = useSyncExternalStore(subscribeToStrudelState, () => strudelService.code);
  const previousScope = useRef(scopeKey);
  useEffect(() => {
    if (previousScope.current !== scopeKey) preview.reset();
    previousScope.current = scopeKey;
  }, [preview, scopeKey]);
  return {
    ...snapshot,
    /**
     * The clock-only read is stable across re-renders. TrackPanel samples it
     * from its own RAF without subscribing App to frame-level transport state.
    */
    getClock: readTrackClock,
    fullScene,
    ensureFullScene: strudelService.ensureFullScene,
    prewarmFullScene: strudelService.prewarmFullScene,
    previewGeneration: preview.previewGeneration,
    mappingCode: preview.mappingCode,
    mappingEpoch: preview.mappingEpoch,
    publishedCode,
    acceptsTrackRate: strudelService.acceptsTrackRate,
    changeTrackTempo: strudelService.changeTrackTempo,
    changeGrid: strudelService.changeGrid,
    history: strudelService.trackHistory,
    prepareTrackPreview: strudelService.prepareTrackPreview,
    toggleSolo: preview.toggleSolo,
    toggleMute: preview.toggleMute,
    /** Restores the full mix (drops solo and mutes) when leaving audition. */
    clearMix: preview.clearSolo,
    /** Absolute-cycle seek from the track timeline; returns false when refused. */
    seekToCycle: strudelService.seekToCycle,
    /** Scrolls the editor to a track's source slot, or reports why it cannot. */
    revealTrackSource: strudelService.revealTrackSource,
    /** Renames a track by splicing its @layer marker; returns an explicit result. */
    renameTrack: strudelService.renameTrack,
    /** Reorders the top-level stack without evaluating or moving the transport. */
    reorderTrack: strudelService.reorderTrack,
    trackReorderAvailability: strudelService.getTrackReorderAvailability(publishedCode),
  };
}
