import { PlaybackTelemetry, type PlaybackSource } from '../lib/playback-telemetry';
import type { AnalyticsContext } from '../lib/analytics-context';
import { useState, useCallback, useEffect, useRef } from 'react';
import { getEngineUnavailableMessage } from '../lib/engine-status';
import { isAbortError } from '../lib/errors';
import { t } from '../lib/i18n';
import {
  strudelService,
  type AudioExportErrorCode,
  type ExportRangePreviewParams,
  type StrudelState,
} from '../services/strudel';
import type { ExportParams } from './useExportPopoverController';
import type { SoundPreviewOptions } from '../lib/sample-preview';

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
  // NOTE: After this returns (success OR error), the underlying audio graph is rebuilt and
  // master volume / LPF are at their defaults. The caller (CodePanel) must re-apply the
  // current UI values via strudelService.setMasterVolume / setMasterLPF.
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

  const playRangePreview = useCallback(
    (params: ExportRangePreviewParams) => strudelService.playRangePreview(params),
    [],
  );

  const stopRangePreview = useCallback(() => {
    strudelService.stopRangePreview();
  }, []);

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
    playRangePreview,
    stopRangePreview,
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
