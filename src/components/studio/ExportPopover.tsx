import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Layers, Loader2, Scissors, SlidersHorizontal } from 'lucide-react';
import type { ChatMessage } from '../../hooks/useChat';
import type { ExportParams } from '../../hooks/useExportPopoverController';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isZh, t } from '../../lib/i18n';
import { inspectExportTracks, orderedStemFilenames } from '../../lib/export-tracks';
import {
  buildExportPlan,
  computeWaveformBars,
  DEFAULT_EXPORT_FORMAT,
  DEFAULT_EXPORT_SAMPLE_RATE,
  evaluateExportState,
  extractPcmWaveformBars,
  formatSampleRate,
  formatSecondsMs,
  resolveInitialExportFilename,
  resolvePieceExportTiming,
  type ExportFormat,
  type ExportPlan,
  type ExportSampleRate,
} from '../../lib/export-v2';
import {
  strudelService,
  type ExportRangePreviewParams,
  type ExportRangePreviewResult,
} from '../../services/strudel';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  SparkleIcon,
  XIcon,
} from '../icons';

export interface GenerateTitleParams {
  code: string;
  sessionTitle?: string;
  messages: ChatMessage[];
  locale: 'zh-CN' | 'en';
}

export interface ExportPopoverProps {
  open: boolean;
  onClose: () => void;
  exportState: { status: 'idle' | 'exporting' | 'error'; progress: number; error?: string };
  onResetState: () => void;
  onExport: (p: ExportParams) => Promise<boolean>;
  code: string;
  sessionTitle?: string;
  messages: ChatMessage[];
  onGenerateTitle: (p: GenerateTitleParams) => Promise<string>;
  bpm: number;
  placement?: 'above' | 'below';
  anchorPosition?: { right: number; top?: number; bottom?: number };
  /** Optional track mute/solo overrides (code-level `_$:` mute is always read automatically). */
  mutedTracks?: readonly string[];
  soloTracks?: readonly string[];
  /** Optional preview hooks; default to strudelService's shared offline-buffer preview. */
  onPreviewRange?: (params: ExportRangePreviewParams) => Promise<ExportRangePreviewResult | null>;
  onStopPreview?: () => void;
}

type GenerateTitleState = 'idle' | 'loading' | 'error';
type PreviewStatus = 'idle' | 'preparing' | 'playing' | 'paused';

interface TitleFormState {
  filename: string;
  fallbackBase: string;
  workTitle: string | null;
  generateTitleState: GenerateTitleState;
  activeGenerateTitleRequest: symbol | null;
}

interface WaveDragState {
  edge: '' | 'start' | 'end';
  anchorMs: number;
  startX: number;
  moved: boolean;
}

const WAVE_BAR_COUNT = 96;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function percent(value: number, total: number): string {
  if (total <= 0) return '0%';
  return `${clamp((100 * value) / total, 0, 100)}%`;
}

function buildWavePath(bars: readonly number[]): string {
  let d = '';
  for (let i = 0; i < bars.length; i += 1) {
    const h = clamp(bars[i], 0.05, 0.96) * 46;
    const x = (i * 3 + 1.5).toFixed(1);
    d += `M${x} ${(50 - h).toFixed(2)}v${(2 * h).toFixed(2)}`;
  }
  return d;
}

function formatList(names: readonly string[], zhLang: boolean): string {
  return names.join(zhLang ? '、' : ', ');
}

export function ExportPopover({
  open,
  onClose,
  exportState,
  onResetState,
  onExport,
  code,
  sessionTitle,
  messages,
  onGenerateTitle,
  bpm,
  placement = 'below',
  anchorPosition,
  mutedTracks,
  soloTracks,
  onPreviewRange,
  onStopPreview,
}: ExportPopoverProps) {
  const isMobile = useIsMobile();
  const zhLang = isZh();
  const lang = zhLang ? 'zh' : 'en';

  const timing = useMemo(() => resolvePieceExportTiming(code, bpm), [code, bpm]);
  const trackAnalysis = useMemo(
    () => inspectExportTracks(code, { mutedTracks, soloTracks }),
    [code, mutedTracks, soloTracks],
  );
  const availableKey = useMemo(
    () => trackAnalysis.available.map((track) => track.id).join('\u0000'),
    [trackAnalysis.available],
  );

  const [titleForm, setTitleForm] = useState<TitleFormState>(() => {
    const resolved = resolveInitialExportFilename(sessionTitle);
    return {
      filename: resolved.initialName,
      fallbackBase: resolved.fallbackBase,
      workTitle: resolved.workTitle,
      generateTitleState: 'idle',
      activeGenerateTitleRequest: null,
    };
  });
  const [format, setFormat] = useState<ExportFormat>(DEFAULT_EXPORT_FORMAT);
  const [sampleRate, setSampleRate] = useState<ExportSampleRate>(DEFAULT_EXPORT_SAMPLE_RATE);
  const [expanded, setExpanded] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [rawStart, setRawStart] = useState('0');
  const [rawEnd, setRawEnd] = useState(() => formatSecondsMs(timing.totalMs));
  const [lastValidRange, setLastValidRange] = useState({ startMs: 0, endMs: timing.totalMs });
  const [focusedField, setFocusedField] = useState<'' | 'start' | 'end'>('');
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>(() =>
    trackAnalysis.available.map((track) => track.id),
  );
  const [receipt, setReceipt] = useState<ExportPlan | null>(null);
  const [manifestOpen, setManifestOpen] = useState(false);
  const [pendingKind, setPendingKind] = useState<null | 'mix' | 'stems'>(null);

  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>('idle');
  const [previewComplete, setPreviewComplete] = useState(false);
  const [regionPosMs, setRegionPosMs] = useState(0);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [pcmWaveform, setPcmWaveform] = useState<number[] | null>(null);

  const waveRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<WaveDragState | null>(null);
  const previewGenRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);
  const startInputRef = useRef<HTMLInputElement | null>(null);
  const endInputRef = useRef<HTMLInputElement | null>(null);
  const filenameInputRef = useRef<HTMLInputElement | null>(null);
  const [prevOpen, setPrevOpen] = useState(false);
  const [prevTrackSignature, setPrevTrackSignature] = useState(availableKey);

  const runPreviewRange = onPreviewRange ?? strudelService.playRangePreview;
  const runStopPreview = onStopPreview ?? strudelService.stopRangePreview;

  const invalidatePreview = useCallback((clearPcm = false) => {
    previewGenRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    runStopPreview?.();
    setPreviewStatus('idle');
    setPreviewComplete(false);
    setRegionPosMs(0);
    setPreviewError(null);
    if (clearPcm) setPcmWaveform(null);
  }, [runStopPreview]);

  // Reset form state cleanly on every open/close transition.
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      const resolved = resolveInitialExportFilename(sessionTitle);
      setTitleForm({
        filename: resolved.initialName,
        fallbackBase: resolved.fallbackBase,
        workTitle: resolved.workTitle,
        generateTitleState: 'idle',
        activeGenerateTitleRequest: null,
      });
      setFormat(DEFAULT_EXPORT_FORMAT);
      setSampleRate(DEFAULT_EXPORT_SAMPLE_RATE);
      setExpanded(false);
      setPrefsOpen(false);
      setRawStart('0');
      setRawEnd(formatSecondsMs(timing.totalMs));
      setLastValidRange({ startMs: 0, endMs: timing.totalMs });
      setFocusedField('');
      setSelectedTrackIds(trackAnalysis.available.map((track) => track.id));
      setPrevTrackSignature(availableKey);
      setReceipt(null);
      setManifestOpen(false);
      setPendingKind(null);
      setPreviewStatus('idle');
      setPreviewComplete(false);
      setRegionPosMs(0);
      setPreviewError(null);

      // Reuse already-cached PCM waveform if available (instant memory read; never triggers offline render).
      const activeSubset = trackAnalysis.mode === 'solo' || trackAnalysis.mode === 'muted'
        ? trackAnalysis.available.map((track) => track.name)
        : undefined;
      const cached = strudelService.getCachedMixWaveform?.({
        code,
        startMs: 0,
        endMs: timing.totalMs,
        sampleRate: DEFAULT_EXPORT_SAMPLE_RATE,
        activeTracks: activeSubset,
      });
      setPcmWaveform(
        cached ? extractPcmWaveformBars(cached.fullChannels, cached.sampleRate, timing.totalMs, WAVE_BAR_COUNT) : null,
      );
    } else {
      setTitleForm((current) => ({
        ...current,
        generateTitleState: 'idle',
        activeGenerateTitleRequest: null,
      }));
      setPendingKind(null);
    }
  }

  // Keep selected tracks in sync if available tracks change while open (drop gone tracks, preserve user selection).
  if (open && prevTrackSignature !== availableKey) {
    setPrevTrackSignature(availableKey);
    const availableIds = new Set(trackAnalysis.available.map((track) => track.id));
    setSelectedTrackIds((current) => current.filter((id) => availableIds.has(id)));
  }

  // Always stop & invalidate any in-flight preview when closing or unmounting.
  useEffect(() => {
    if (!open) {
      previewGenRef.current += 1;
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      runStopPreview?.();
      return;
    }
    return () => {
      previewGenRef.current += 1;
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      runStopPreview?.();
    };
  }, [open, runStopPreview]);

  // Invalidate in-flight preview if code or mute/solo changes while dialog is open.
  const activeTrackSignature = `${code}\u0001${trackAnalysis.mode}\u0001${availableKey}`;
  const prevActiveSigRef = useRef(activeTrackSignature);
  useEffect(() => {
    if (prevActiveSigRef.current !== activeTrackSignature) {
      prevActiveSigRef.current = activeTrackSignature;
      if (open) invalidatePreview(true);
    }
  }, [activeTrackSignature, open, invalidatePreview]);

  const evaluation = useMemo(
    () => evaluateExportState({
      rawStart,
      rawEnd,
      totalMs: timing.totalMs,
      filenameInput: titleForm.filename,
      fallbackBase: titleForm.fallbackBase,
      workTitle: titleForm.workTitle,
      trackAnalysis,
      selectedTrackIds,
      lang,
    }),
    [
      rawStart,
      rawEnd,
      timing.totalMs,
      titleForm.filename,
      titleForm.fallbackBase,
      titleForm.workTitle,
      trackAnalysis,
      selectedTrackIds,
      lang,
    ],
  );

  // Remember the latest valid range so waveform handles stay positioned smoothly during edits.
  const activeStartMs = evaluation.range.valid ? evaluation.range.startMs : lastValidRange.startMs;
  const activeEndMs = evaluation.range.valid ? evaluation.range.endMs : lastValidRange.endMs;
  useEffect(() => {
    if (evaluation.range.valid) {
      setLastValidRange({ startMs: evaluation.range.startMs, endMs: evaluation.range.endMs });
    }
  }, [evaluation.range.valid, evaluation.range.startMs, evaluation.range.endMs]);

  const isExporting = exportState.status === 'exporting' || pendingKind !== null;
  const isEditingIncomplete = evaluation.range.incomplete && focusedField === evaluation.range.badField;

  const mixPlan = useMemo(
    () => buildExportPlan('mix', evaluation, { format, sampleRate, trackAnalysis }),
    [evaluation, format, sampleRate, trackAnalysis],
  );
  const stemsPlan = useMemo(
    () => buildExportPlan('stems', evaluation, { format, sampleRate, trackAnalysis }),
    [evaluation, format, sampleRate, trackAnalysis],
  );

  const fallbackWavePath = useMemo(
    () => buildWavePath(computeWaveformBars(null, timing.totalCycles, WAVE_BAR_COUNT)),
    [timing.totalCycles],
  );
  const wavePath = useMemo(
    () => (pcmWaveform ? buildWavePath(pcmWaveform) : fallbackWavePath),
    [pcmWaveform, fallbackWavePath],
  );

  const handleCloseSafe = useCallback(() => {
    invalidatePreview(false);
    onClose();
  }, [invalidatePreview, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleCloseSafe();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleCloseSafe]);

  const setEdgeMs = useCallback((edge: 'start' | 'end', nextMs: number) => {
    invalidatePreview(false);
    setReceipt(null);
    setManifestOpen(false);
    const bounded = edge === 'start'
      ? clamp(Math.round(nextMs), 0, Math.max(0, activeEndMs - 1))
      : clamp(Math.round(nextMs), Math.min(timing.totalMs, activeStartMs + 1), timing.totalMs);
    if (edge === 'start') {
      setRawStart(formatSecondsMs(bounded));
      setLastValidRange({ startMs: bounded, endMs: activeEndMs });
    } else {
      setRawEnd(formatSecondsMs(bounded));
      setLastValidRange({ startMs: activeStartMs, endMs: bounded });
    }
  }, [activeEndMs, activeStartMs, invalidatePreview, timing.totalMs]);

  const pointerToMs = useCallback((clientX: number): number => {
    const rect = waveRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return clamp(Math.round(((clientX - rect.left) / rect.width) * timing.totalMs), 0, timing.totalMs);
  }, [timing.totalMs]);

  const handleWavePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isExporting) return;
    const target = event.target as HTMLElement | null;
    const edge = (target?.closest('[data-edge]')?.getAttribute('data-edge') ?? '') as '' | 'start' | 'end';
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      edge,
      anchorMs: pointerToMs(event.clientX),
      startX: event.clientX,
      moved: false,
    };
  }, [isExporting, pointerToMs]);

  const handleWavePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.moved && Math.abs(event.clientX - drag.startX) < 3) return;
    drag.moved = true;
    const pos = pointerToMs(event.clientX);
    if (drag.edge) {
      setEdgeMs(drag.edge, pos);
    } else {
      invalidatePreview(false);
      setReceipt(null);
      setManifestOpen(false);
      const low = Math.min(drag.anchorMs, pos);
      const high = Math.max(low + 1, Math.max(drag.anchorMs, pos));
      const clampedHigh = Math.min(timing.totalMs, high);
      const clampedLow = Math.min(low, Math.max(0, clampedHigh - 1));
      setRawStart(formatSecondsMs(clampedLow));
      setRawEnd(formatSecondsMs(clampedHigh));
      setLastValidRange({ startMs: clampedLow, endMs: clampedHigh });
    }
  }, [invalidatePreview, pointerToMs, setEdgeMs, timing.totalMs]);

  const handleWavePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.edge || drag.moved || !evaluation.range.valid) return;
    const clicked = pointerToMs(event.clientX);
    const nextPos = clamp(clicked - evaluation.range.startMs, 0, Math.max(0, evaluation.range.durationMs - 1));
    setPreviewComplete(false);
    setRegionPosMs(nextPos);
  }, [evaluation.range.durationMs, evaluation.range.startMs, evaluation.range.valid, pointerToMs]);

  const handleHandleKeyDown = useCallback((edge: 'start' | 'end', event: KeyboardEvent<HTMLButtonElement>) => {
    if (isExporting) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const step = event.shiftKey ? 100 : 1;
    const current = edge === 'start' ? activeStartMs : activeEndMs;
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? timing.totalMs
        : current + (event.key === 'ArrowRight' ? step : -step);
    setEdgeMs(edge, next);
  }, [activeEndMs, activeStartMs, isExporting, setEdgeMs, timing.totalMs]);

  const handleTogglePreview = useCallback(async () => {
    if (isExporting || !evaluation.range.valid || trackAnalysis.mode === 'silent') return;

    if (previewStatus === 'preparing') {
      invalidatePreview(false);
      return;
    }
    if (previewStatus === 'playing') {
      previewGenRef.current += 1;
      runStopPreview?.();
      setPreviewStatus('paused');
      return;
    }

    const { startMs, endMs, durationMs } = evaluation.range;
    const startOffset = previewComplete || regionPosMs >= durationMs ? 0 : regionPosMs;
    const generation = ++previewGenRef.current;
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    setPreviewStatus('preparing');
    setPreviewError(null);
    setPreviewComplete(false);
    setRegionPosMs(startOffset);

    const activeTracks = trackAnalysis.mode === 'solo' || trackAnalysis.mode === 'muted'
      ? evaluation.available.map((track) => track.name)
      : undefined;

    try {
      const result = runPreviewRange
        ? await runPreviewRange({
          startMs,
          endMs,
          sampleRate,
          offsetMs: startOffset,
          activeTracks,
          signal: controller.signal,
          onProgress: (posMs) => {
            if (previewGenRef.current === generation) {
              setRegionPosMs(clamp(posMs, 0, durationMs));
            }
          },
          onEnded: () => {
            if (previewGenRef.current === generation) {
              setPreviewStatus('idle');
              setPreviewComplete(true);
              setRegionPosMs(durationMs);
            }
          },
        })
        : null;
      if (previewGenRef.current !== generation || controller.signal.aborted || !result) {
        return;
      }
      setPcmWaveform(extractPcmWaveformBars(result.fullChannels, result.sampleRate, timing.totalMs, WAVE_BAR_COUNT));
      setPreviewStatus('playing');
    } catch (error) {
      if (previewGenRef.current !== generation || controller.signal.aborted) return;
      console.error('[export] Failed to prepare clip preview', error);
      setPreviewStatus('idle');
      setPreviewError(t('exportPreviewFailed'));
    } finally {
      if (previewAbortRef.current === controller) previewAbortRef.current = null;
    }
  }, [
    evaluation.available,
    evaluation.range,
    invalidatePreview,
    isExporting,
    previewComplete,
    previewStatus,
    regionPosMs,
    runPreviewRange,
    runStopPreview,
    sampleRate,
    timing.totalMs,
    trackAnalysis.mode,
  ]);

  const handleDownload = useCallback(async (kind: 'mix' | 'stems') => {
    const plan = kind === 'mix' ? mixPlan : stemsPlan;
    if (!plan || isExporting) return;

    invalidatePreview(false);
    setReceipt(null);
    setManifestOpen(false);
    setPendingKind(kind);

    try {
      const ok = await onExport({
        filename: plan.baseName,
        startMs: plan.startMs,
        endMs: plan.endMs,
        sampleRate: plan.sampleRate,
        format: plan.format,
        ...(plan.stems && { stems: plan.stems }),
        ...(plan.activeTracks && { activeTracks: plan.activeTracks }),
      });
      if (ok) {
        setReceipt(plan);
        setManifestOpen(false);
        if (kind === 'mix') {
          const cached = strudelService.getCachedMixWaveform?.({
            code,
            startMs: plan.startMs,
            endMs: plan.endMs,
            sampleRate: plan.sampleRate,
            activeTracks: plan.activeTracks,
          });
          if (cached) {
            setPcmWaveform(extractPcmWaveformBars(cached.fullChannels, cached.sampleRate, timing.totalMs, WAVE_BAR_COUNT));
          }
        }
      }
    } finally {
      setPendingKind(null);
    }
  }, [code, invalidatePreview, isExporting, mixPlan, onExport, stemsPlan, timing.totalMs]);

  const handleGenerateTitle = useCallback(async () => {
    const requestId = Symbol('generateTitleRequest');
    setTitleForm((current) => ({
      ...current,
      generateTitleState: 'loading',
      activeGenerateTitleRequest: requestId,
    }));
    try {
      const title = await onGenerateTitle({
        code,
        sessionTitle,
        messages,
        locale: zhLang ? 'zh-CN' : 'en',
      });
      setTitleForm((current) => {
        if (current.activeGenerateTitleRequest !== requestId) return current;
        return {
          ...current,
          filename: title,
          generateTitleState: 'idle',
          activeGenerateTitleRequest: null,
        };
      });
      setReceipt(null);
      setManifestOpen(false);
    } catch (error) {
      console.error('[export] Failed to generate song title', error);
      setTitleForm((current) => {
        if (current.activeGenerateTitleRequest !== requestId) return current;
        return {
          ...current,
          generateTitleState: 'error',
          activeGenerateTitleRequest: null,
        };
      });
    }
  }, [code, messages, onGenerateTitle, sessionTitle, zhLang]);

  const handleFilenameChange = useCallback((value: string) => {
    setTitleForm((current) => ({
      ...current,
      filename: value,
      generateTitleState: 'idle',
      activeGenerateTitleRequest: null,
    }));
    setReceipt(null);
    setManifestOpen(false);
  }, []);

  const handleRestoreFilename = useCallback(() => {
    setTitleForm((current) => ({
      ...current,
      filename: current.fallbackBase,
      generateTitleState: 'idle',
      activeGenerateTitleRequest: null,
    }));
    setReceipt(null);
    setManifestOpen(false);
    filenameInputRef.current?.focus();
  }, []);

  const handleToggleTrim = useCallback(() => {
    invalidatePreview(false);
    setExpanded((current) => {
      const next = !current;
      if (next) {
        setPrefsOpen(false);
        requestAnimationFrame(() => {
          const target = evaluation.range.badField === 'start' ? startInputRef.current : endInputRef.current;
          target?.focus();
          target?.select();
        });
      }
      return next;
    });
  }, [evaluation.range.badField, invalidatePreview]);

  const handleTogglePrefs = useCallback(() => {
    invalidatePreview(false);
    setPrefsOpen((current) => {
      const next = !current;
      if (next) setExpanded(false);
      return next;
    });
  }, [invalidatePreview]);

  const handleRestoreFull = useCallback(() => {
    invalidatePreview(false);
    setReceipt(null);
    setManifestOpen(false);
    setExpanded(false);
    setRawStart('0');
    setRawEnd(formatSecondsMs(timing.totalMs));
    setLastValidRange({ startMs: 0, endMs: timing.totalMs });
  }, [invalidatePreview, timing.totalMs]);

  const handleToggleTrack = useCallback((trackId: string) => {
    setSelectedTrackIds((current) => (
      current.includes(trackId)
        ? current.filter((id) => id !== trackId)
        : [...current, trackId]
    ));
    setReceipt(null);
    setManifestOpen(false);
  }, []);

  const handleToggleAllTracks = useCallback(() => {
    const allSelected = evaluation.selected.length === evaluation.available.length;
    setSelectedTrackIds(allSelected ? [] : evaluation.available.map((track) => track.id));
    setReceipt(null);
    setManifestOpen(false);
  }, [evaluation.available, evaluation.selected.length]);

  const handleFormatChange = useCallback((nextFormat: ExportFormat) => {
    setFormat(nextFormat);
    setReceipt(null);
    setManifestOpen(false);
  }, []);

  const handleSampleRateChange = useCallback((nextRate: ExportSampleRate) => {
    if (nextRate === sampleRate) return;
    invalidatePreview(true);
    setSampleRate(nextRate);
    setReceipt(null);
    setManifestOpen(false);
  }, [invalidatePreview, sampleRate]);

  if (!open) return null;

  const selectedCount = evaluation.selected.length;
  const availableCount = evaluation.available.length;
  const allSelected = availableCount > 0 && selectedCount === availableCount;
  const formatUpper = format.toUpperCase();
  const multiStemPreviewNames = selectedCount > 1
    ? new Map(
      evaluation.selected.map((track, idx) => [
        track.id,
        `${orderedStemFilenames(evaluation.selected)[idx]}.${format}`,
      ]),
    )
    : null;

  // Build contextual notices (flat, all-muted, muted, solo, no-selection, single-selected).
  const warningNotices: string[] = [];
  if (trackAnalysis.mode === 'flat') warningNotices.push(t('exportNoticeFlat'));
  if (trackAnalysis.mode === 'silent') warningNotices.push(t('exportNoticeAllMuted'));
  if (trackAnalysis.mode === 'muted') {
    warningNotices.push(t('exportNoticeMuted').replace('{names}', formatList(trackAnalysis.mutedNames, zhLang)));
  }
  if (trackAnalysis.mode === 'solo') {
    warningNotices.push(t('exportNoticeSolo').replace('{names}', formatList(trackAnalysis.soloNames, zhLang)));
  }
  if (availableCount > 0 && selectedCount === 0) {
    warningNotices.push(t('exportNoticeNoSelection'));
  }
  const showSingleSelectionInfo = warningNotices.length === 0
    && selectedCount === 1
    && availableCount > 1
    && !prefsOpen;

  const stemDetail = trackAnalysis.mode === 'flat'
    ? t('exportStemUnavailable')
    : selectedCount === 0
      ? t('exportStemNone')
      : selectedCount === 1
        ? t('exportStemOne').replace('{format}', formatUpper)
        : t('exportStemZip').replace('{count}', String(selectedCount));

  const generateTitleLabel = titleForm.generateTitleState === 'loading'
    ? t('generatingSongTitle')
    : t('generateSongTitle');

  const previewButtonLabel = previewStatus === 'preparing'
    ? t('exportPreparingPreview')
    : previewStatus === 'playing'
      ? t('exportPausePreview')
      : previewComplete
        ? t('exportReplayPreview')
        : regionPosMs > 0
          ? t('exportResumePreview')
          : t('exportPreviewClip');

  const showNeedle = previewStatus === 'playing' || previewStatus === 'paused' || regionPosMs > 0;
  const playheadMs = activeStartMs + regionPosMs;
  const rangeSummary = isEditingIncomplete
    ? <span className="text-text-muted font-normal">{t('exportTotalDurationPending')}</span>
    : !evaluation.range.valid
      ? <span className="text-error font-normal">{t('exportCheckTime')}</span>
      : expanded
        ? <span>{t('exportTotalDuration').replace('{duration}', formatSecondsMs(evaluation.range.durationMs))}</span>
        : evaluation.range.whole
          ? (
            <span>
              {t('exportFullPiece')}{' '}
              <span className="text-text-muted font-normal">
                · {formatSecondsMs(timing.totalMs)} {t('exportSecondsUnit')}
              </span>
            </span>
          )
          : (
            <span>
              {formatSecondsMs(evaluation.range.startMs)}–{formatSecondsMs(evaluation.range.endMs)} {t('exportSecondsUnit')}{' '}
              <span className="text-text-muted font-normal">
                · {t('exportTotalDuration').replace('{duration}', formatSecondsMs(evaluation.range.durationMs))}
              </span>
            </span>
          );

  const waveStyle = {
    '--l': percent(activeStartMs, timing.totalMs),
    '--r': percent(activeEndMs, timing.totalMs),
    '--head': percent(playheadMs, timing.totalMs),
  } as CSSProperties;

  const panelContent = (
    <div
      className="flex max-h-[inherit] flex-col overflow-hidden"
      style={{ fontFamily: "'ABeeZee', system-ui, -apple-system, sans-serif" }}
    >
      {/* Header */}
      <header className="flex flex-none items-center gap-2.5 px-5 pt-4 pb-3">
        <h2 id="export-v2-title" className="text-[16px] font-semibold tracking-[0.01em] text-text-primary">
          {t('exportAudio')}
        </h2>
        <button
          type="button"
          id="export-prefs-toggle"
          onClick={handleTogglePrefs}
          disabled={isExporting}
          aria-expanded={prefsOpen}
          aria-controls="export-prefs-pane"
          title={`${formatUpper} · ${formatSampleRate(sampleRate)}`}
          className={`ml-auto inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
            prefsOpen
              ? 'bg-surface-selected text-brand-accent'
              : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
          }`}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          <span>{t('exportFormatAndTracks')}</span>
          {prefsOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
        </button>
        <span className="h-3.5 w-px bg-border" aria-hidden="true" />
        <button
          type="button"
          onClick={handleCloseSafe}
          aria-label={t('exportCloseDialog')}
          title={t('exportCloseDialog')}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
        >
          <XIcon size={16} />
        </button>
      </header>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-0.5">
        {/* Filename row */}
        <div className="grid grid-cols-[52px_minmax(0,1fr)] items-center gap-2">
          <label htmlFor="export-filename" className="text-[13px] font-medium text-text-secondary">
            {t('filename')}
          </label>
          <div
            className={`flex h-9 min-w-0 items-center rounded-[8px] border bg-auth-field transition-colors focus-within:border-brand-accent ${
              evaluation.filename.error ? 'border-error' : 'border-border hover:border-border-hover'
            }`}
          >
            <input
              ref={filenameInputRef}
              id="export-filename"
              type="text"
              value={titleForm.filename}
              disabled={isExporting}
              placeholder={titleForm.fallbackBase}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(evaluation.filename.error)}
              aria-describedby="export-name-hint"
              onChange={(event) => handleFilenameChange(event.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent pl-2.5 pr-1 text-[13px] text-text-primary outline-none placeholder:text-text-muted disabled:opacity-60"
            />
            <button
              type="button"
              onClick={() => void handleGenerateTitle()}
              disabled={isExporting || titleForm.generateTitleState === 'loading'}
              aria-label={generateTitleLabel}
              title={generateTitleLabel}
              className={`mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-brand-accent disabled:cursor-not-allowed disabled:opacity-45 ${
                titleForm.generateTitleState === 'loading' ? 'animate-pulse' : ''
              }`}
            >
              <SparkleIcon size={15} />
            </button>
          </div>
        </div>

        {/* Filename inline hint / error */}
        <div
          id="export-name-hint"
          aria-live="polite"
          className={`mt-1.5 ml-[60px] flex items-start gap-2 text-[12px] leading-snug ${
            evaluation.filename.error || titleForm.generateTitleState === 'error'
              ? 'text-error'
              : 'text-text-muted'
          }`}
        >
          {(evaluation.filename.error || titleForm.generateTitleState === 'error' || evaluation.filename.info) && (
            <span className="min-w-0 flex-1 break-words">
              {evaluation.filename.error
                ?? (titleForm.generateTitleState === 'error' ? t('generateSongTitleFailed') : evaluation.filename.info)}
            </span>
          )}
          {titleForm.filename !== titleForm.fallbackBase && !isExporting && (
            <button
              type="button"
              onClick={handleRestoreFilename}
              className="ml-auto shrink-0 text-[12px] font-medium text-brand-accent hover:underline"
            >
              {t('exportRestoreFilename')}
            </button>
          )}
        </div>

        {/* Range row */}
        <div className="mt-3 grid min-h-8 grid-cols-[52px_minmax(0,1fr)] items-center gap-2">
          <span className="text-[13px] font-medium text-text-secondary">{t('exportRange')}</span>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px] font-medium tabular-nums text-text-primary" data-testid="export-range-summary">
              {rangeSummary}
            </div>
            <div className="flex items-center gap-1.5">
              {(expanded || !evaluation.range.whole) && (
                <button
                  type="button"
                  onClick={handleRestoreFull}
                  disabled={isExporting}
                  className="rounded-[6px] px-2 py-1 text-[12px] text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {t('exportRestoreFull')}
                </button>
              )}
              <button
                type="button"
                id="export-trim-toggle"
                onClick={handleToggleTrim}
                disabled={isExporting}
                aria-expanded={expanded}
                aria-controls="export-trim-region"
                className="inline-flex h-7 items-center gap-1 rounded-[6px] px-2 text-[12px] font-medium text-brand-accent transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {expanded ? (
                  <>
                    <span>{t('exportCollapse')}</span>
                    <ChevronUpIcon size={13} />
                  </>
                ) : (
                  <>
                    <Scissors size={13} aria-hidden="true" />
                    <span>{evaluation.range.whole ? t('exportTrimClip') : t('exportAdjustClip')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Trim Region */}
        {expanded && (
          <section
            id="export-trim-region"
            aria-label={t('exportTrimClip')}
            className="mt-3 space-y-3"
          >
            <div className="flex items-center gap-2">
              <label
                className={`flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-[7px] border bg-auth-field px-2.5 text-[12px] text-text-muted transition-colors focus-within:border-brand-accent ${
                  !evaluation.range.valid && !isEditingIncomplete && evaluation.range.badField === 'start'
                    ? 'border-error'
                    : 'border-border'
                }`}
              >
                <span className="shrink-0">{t('exportFrom')}</span>
                <input
                  ref={startInputRef}
                  id="export-start-sec"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={18}
                  value={rawStart}
                  disabled={isExporting}
                  aria-label={t('exportRangeStartLabel')}
                  aria-invalid={!evaluation.range.valid && !isEditingIncomplete && evaluation.range.badField === 'start'}
                  aria-describedby="export-range-issue"
                  onFocus={() => setFocusedField('start')}
                  onBlur={() => setFocusedField((current) => (current === 'start' ? '' : current))}
                  onChange={(event) => {
                    invalidatePreview(false);
                    setReceipt(null);
                    setManifestOpen(false);
                    setRawStart(event.target.value);
                  }}
                  className="h-full min-w-[28px] flex-1 bg-transparent text-right font-mono text-[13px] text-text-primary outline-none disabled:opacity-60"
                />
                <span className="shrink-0 text-[11px]">{t('exportSecondsUnit')}</span>
              </label>

              <label
                className={`flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-[7px] border bg-auth-field px-2.5 text-[12px] text-text-muted transition-colors focus-within:border-brand-accent ${
                  !evaluation.range.valid && !isEditingIncomplete && evaluation.range.badField === 'end'
                    ? 'border-error'
                    : 'border-border'
                }`}
              >
                <span className="shrink-0">{t('exportTo')}</span>
                <input
                  ref={endInputRef}
                  id="export-end-sec"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={18}
                  value={rawEnd}
                  disabled={isExporting}
                  aria-label={t('exportRangeEndLabel')}
                  aria-invalid={!evaluation.range.valid && !isEditingIncomplete && evaluation.range.badField === 'end'}
                  aria-describedby="export-range-issue"
                  onFocus={() => setFocusedField('end')}
                  onBlur={() => setFocusedField((current) => (current === 'end' ? '' : current))}
                  onChange={(event) => {
                    invalidatePreview(false);
                    setReceipt(null);
                    setManifestOpen(false);
                    setRawEnd(event.target.value);
                  }}
                  className="h-full min-w-[28px] flex-1 bg-transparent text-right font-mono text-[13px] text-text-primary outline-none disabled:opacity-60"
                />
                <span className="shrink-0 text-[11px]">{t('exportSecondsUnit')}</span>
              </label>

              <button
                type="button"
                data-testid="export-preview-button"
                onClick={() => void handleTogglePreview()}
                disabled={!evaluation.range.valid || isExporting || trackAnalysis.mode === 'silent'}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-[7px] border border-brand-accent/35 bg-brand-accent/12 px-3 text-[12px] font-medium text-brand-accent transition-colors hover:bg-brand-accent/20 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {previewStatus === 'preparing' ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : previewStatus === 'playing' ? (
                  <PauseIcon size={13} />
                ) : (
                  <PlayIcon size={13} />
                )}
                <span>{previewButtonLabel}</span>
              </button>
            </div>

            {/* Waveform Scrubber */}
            <div className="select-none px-1">
              <div
                ref={waveRef}
                data-testid="export-waveform"
                data-waveform-source={pcmWaveform ? 'pcm' : 'placeholder'}
                style={waveStyle}
                onPointerDown={handleWavePointerDown}
                onPointerMove={handleWavePointerMove}
                onPointerUp={handleWavePointerUp}
                onPointerCancel={() => { dragRef.current = null; }}
                className="relative h-[54px] cursor-crosshair touch-none rounded-[4px] border border-border bg-auth-field"
              >
                {/* Active selection highlight */}
                <div
                  className={`pointer-events-none absolute inset-y-0 border-y border-brand-accent/55 bg-brand-accent/12 ${
                    !evaluation.range.valid ? 'opacity-20' : ''
                  }`}
                  style={{ left: 'var(--l)', right: 'calc(100% - var(--r))' }}
                />
                {/* Center line */}
                <div className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-border/80" />
                {/* Base muted bars */}
                <svg
                  viewBox={`0 0 ${WAVE_BAR_COUNT * 3} 100`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full text-text-muted/45"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                >
                  <path d={wavePath} />
                </svg>
                {/* Highlighted bars inside [start, end] */}
                <div
                  className={`pointer-events-none absolute inset-0 ${!evaluation.range.valid ? 'opacity-20' : ''}`}
                  style={{ clipPath: 'inset(0 calc(100% - var(--r)) 0 var(--l))' }}
                >
                  <svg
                    viewBox={`0 0 ${WAVE_BAR_COUNT * 3} 100`}
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    className="h-full w-full text-brand-accent"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                  >
                    <path d={wavePath} />
                  </svg>
                </div>
                {/* Playhead needle */}
                {showNeedle && (
                  <div
                    data-testid="export-preview-needle"
                    className="pointer-events-none absolute inset-y-0 z-10 w-[1.5px] bg-text-primary"
                    style={{ left: 'var(--head)' }}
                  />
                )}
                {/* Draggable start / end handles */}
                {(['start', 'end'] as const).map((edge) => {
                  const valMs = edge === 'start' ? activeStartMs : activeEndMs;
                  const label = edge === 'start' ? t('exportWaveStartHandle') : t('exportWaveEndHandle');
                  return (
                    <button
                      key={edge}
                      type="button"
                      data-edge={edge}
                      role="slider"
                      disabled={isExporting}
                      aria-label={label}
                      aria-valuemin={0}
                      aria-valuemax={Number(formatSecondsMs(timing.totalMs))}
                      aria-valuenow={Number(formatSecondsMs(valMs))}
                      aria-valuetext={`${formatSecondsMs(valMs)} ${t('exportSecondsUnit')}`}
                      title={t('exportWaveHandleTip')}
                      onKeyDown={(event) => handleHandleKeyDown(edge, event)}
                      style={{ left: edge === 'start' ? 'var(--l)' : 'var(--r)' }}
                      className={`absolute inset-y-0 z-20 flex w-3.5 -translate-x-1/2 cursor-ew-resize items-center justify-center focus-visible:outline-2 focus-visible:outline-brand-accent ${
                        !evaluation.range.valid ? 'opacity-25' : ''
                      }`}
                    >
                      <span className="absolute inset-y-0 w-[2px] bg-brand-accent" />
                      <span className="relative h-5 w-2.5 rounded-[3px] bg-brand-accent shadow-sm" />
                    </button>
                  );
                })}
              </div>

              {/* Ruler */}
              <div className="relative mt-1 flex h-4 items-center justify-between text-[11px] tabular-nums text-text-muted">
                <span>0</span>
                <span>{formatSecondsMs(Math.round(timing.totalMs / 3))}</span>
                <span>{formatSecondsMs(Math.round((timing.totalMs * 2) / 3))}</span>
                <span>
                  {showNeedle
                    ? `${formatSecondsMs(Math.floor(playheadMs))} ${t('exportSecondsUnit')}`
                    : `${formatSecondsMs(timing.totalMs)} ${t('exportSecondsUnit')}`}
                </span>
              </div>
            </div>
          </section>
        )}

        {/* Inline range error or preview error */}
        {((!evaluation.range.valid && !isEditingIncomplete) || previewError) && (
          <div id="export-range-issue" role="status" className="mt-2 text-[12px] leading-snug text-error">
            {!evaluation.range.valid && !isEditingIncomplete ? evaluation.range.issue : previewError}
          </div>
        )}

        {/* Collapsible Format & Tracks Preferences */}
        {prefsOpen && (
          <div id="export-prefs-pane" className="mt-3 border-t border-border pt-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_144px]">
              <div>
                <span className="mb-1.5 block text-[12px] font-medium text-text-secondary">{t('audioFormat')}</span>
                <div className="flex gap-1 rounded-[7px] bg-auth-field p-0.5" role="group" aria-label={t('audioFormat')}>
                  {(['wav', 'mp3', 'm4a'] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      disabled={isExporting}
                      aria-pressed={format === value}
                      onClick={() => handleFormatChange(value)}
                      className={`h-7 flex-1 rounded-[5px] text-[12px] font-medium transition-colors ${
                        format === value
                          ? 'bg-popover-surface text-brand-accent shadow-sm'
                          : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {value.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="mb-1.5 block text-[12px] font-medium text-text-secondary">{t('sampleRate')}</span>
                <div className="flex gap-1 rounded-[7px] bg-auth-field p-0.5" role="group" aria-label={t('sampleRate')}>
                  {([44100, 48000] as const).map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      disabled={isExporting}
                      aria-pressed={sampleRate === rate}
                      onClick={() => handleSampleRateChange(rate)}
                      className={`h-7 flex-1 rounded-[5px] px-1.5 text-[12px] font-medium transition-colors ${
                        sampleRate === rate
                          ? 'bg-popover-surface text-brand-accent shadow-sm'
                          : 'text-text-secondary hover:text-text-primary'
                      }`}
                    >
                      {formatSampleRate(rate)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Flat Track List (default all available tracks selected) */}
            {trackAnalysis.tracks.length > 0 && (
              <div className="mt-4">
                <div className="mb-1.5 flex items-center gap-2 text-[12px]">
                  <strong className="font-semibold text-text-primary">{t('exportStemsContent')}</strong>
                  <span className="text-text-muted">
                    {t('exportStemsCount')
                      .replace('{selected}', String(selectedCount))
                      .replace('{total}', String(availableCount))}
                  </span>
                  {availableCount > 0 && (
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={handleToggleAllTracks}
                      className="ml-auto font-medium text-brand-accent hover:underline disabled:opacity-45"
                    >
                      {allSelected ? t('exportClearSelection') : t('exportSelectAll')}
                    </button>
                  )}
                </div>
                <div
                  role="group"
                  aria-label={t('exportStemsContent')}
                  className="max-h-[160px] divide-y divide-border overflow-y-auto rounded-[8px] border border-border bg-auth-field"
                >
                  {trackAnalysis.tracks.map((track) => {
                    const excluded = track.excludedReason !== '';
                    const isChecked = !excluded && selectedTrackIds.includes(track.id);
                    const outputLabel = track.excludedReason === 'muted'
                      ? t('exportTrackMuted')
                      : track.excludedReason === 'not-solo'
                        ? t('exportTrackNotSolo')
                        : !isChecked
                          ? t('exportTrackUnselected')
                          : selectedCount === 1
                            ? (stemsPlan?.downloadName ?? t('exportTrackSingleFile').replace('{format}', formatUpper))
                            : (multiStemPreviewNames?.get(track.id) ?? `${String(track.index).padStart(2, '0')}_${track.name}.${format}`);
                    return (
                      <label
                        key={track.id}
                        className={`flex min-h-9 items-center gap-2.5 px-2.5 py-1.5 text-[13px] ${
                          excluded
                            ? 'cursor-default text-text-muted'
                            : 'cursor-pointer text-text-primary hover:bg-surface-hover'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          disabled={excluded || isExporting}
                          aria-label={track.name}
                          onChange={() => handleToggleTrack(track.id)}
                          className="h-3.5 w-3.5 shrink-0 accent-brand-accent"
                        />
                        <span className="min-w-0 truncate">
                          {track.name}
                          {track.solo ? t('exportTrackSoloTag') : ''}
                        </span>
                        <span
                          title={outputLabel}
                          className={`ml-auto max-w-[52%] truncate text-[11.5px] ${
                            excluded ? 'text-text-muted' : 'font-mono text-text-secondary'
                          }`}
                        >
                          {outputLabel}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-text-muted">
                  {selectedCount > 1
                    ? t('exportStemsMultiNote')
                    : selectedCount === 1
                      ? t('exportStemsSingleNote').replace('{format}', formatUpper)
                      : t('exportStemsNoneNote')}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Contextual Track / Mute / Solo / Flat Notice */}
        {(warningNotices.length > 0 || showSingleSelectionInfo) && (
          <div
            role="status"
            data-testid="export-track-notice"
            className={`mt-3 flex items-start gap-2 rounded-[7px] px-2.5 py-2 text-[12px] leading-relaxed ${
              showSingleSelectionInfo
                ? 'bg-brand-accent/10 text-text-secondary'
                : 'bg-warning/15 text-text-primary'
            }`}
          >
            {showSingleSelectionInfo ? (
              <Layers size={14} className="mt-0.5 shrink-0 text-brand-accent" aria-hidden="true" />
            ) : (
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">
              {showSingleSelectionInfo
                ? t('exportNoticeSingleSelected').replace('{name}', evaluation.selected[0].name)
                : warningNotices.join(' ')}
            </span>
            {availableCount > 0 && !prefsOpen && (selectedCount === 0 || showSingleSelectionInfo) && (
              <button
                type="button"
                onClick={handleTogglePrefs}
                className="ml-auto shrink-0 font-medium text-brand-accent hover:underline"
              >
                {selectedCount === 0 ? t('exportPickTracks') : t('exportAdjustTracks')}
              </button>
            )}
          </div>
        )}

        {/* Exporting progress bar */}
        {exportState.status === 'exporting' && (
          <div className="mt-3 space-y-2 rounded-[8px] border border-border bg-auth-field p-2.5">
            <div className="flex items-center justify-between text-[12px] text-text-secondary">
              <span>{t('rendering')} {Math.round(exportState.progress * 100)}%</span>
              <button
                type="button"
                onClick={handleCloseSafe}
                className="rounded-[5px] border border-border px-2 py-0.5 text-[11px] text-text-secondary hover:text-text-primary"
              >
                {t('cancel')}
              </button>
            </div>
            <div className="h-[3px] w-full overflow-hidden rounded-full bg-border">
              <div
                className="h-full bg-brand-accent transition-[width] duration-100 ease-linear"
                style={{ width: `${Math.round(exportState.progress * 100)}%` }}
              />
            </div>
          </div>
        )}

        {/* Export error banner */}
        {exportState.status === 'error' && (
          <div role="alert" className="mt-3 flex items-start gap-2 rounded-[8px] border border-error/40 bg-error/10 p-2.5 text-[12px] text-error">
            <span className="min-w-0 flex-1 break-words">{exportState.error || t('exportFailed')}</span>
            <button
              type="button"
              onClick={onResetState}
              className="shrink-0 font-medium underline"
            >
              {t('close')}
            </button>
          </div>
        )}

        {/* Receipt banner after successful download */}
        {receipt && exportState.status === 'idle' && (
          <section
            data-testid="export-receipt"
            role="status"
            aria-live="polite"
            className="mt-3 rounded-[8px] border border-success/35 bg-success/10 px-3 py-2.5 text-[12px] text-text-primary"
          >
            <div className="flex items-start gap-2">
              <CheckIcon size={15} className="mt-0.5 shrink-0 text-success" />
              <div className="min-w-0 flex-1">
                <strong className="block break-all text-[13px] font-semibold">
                  {t('exportDownloadedTitle').replace('{file}', receipt.downloadName)}
                </strong>
                <p className="mt-0.5 text-text-secondary">
                  {(receipt.whole
                    ? t('exportFullPiece')
                    : `${formatSecondsMs(receipt.startMs)}–${formatSecondsMs(receipt.endMs)} ${t('exportSecondsUnit')}`)}
                  {' · '}
                  {receipt.zip
                    ? t('exportReceiptZip')
                      .replace('{count}', String(receipt.files.length))
                      .replace('{duration}', formatSecondsMs(receipt.durationMs))
                    : receipt.kind === 'mix'
                      ? t('exportReceiptMix').replace('{duration}', formatSecondsMs(receipt.durationMs))
                      : t('exportReceiptSingleStem')
                        .replace('{name}', receipt.files[0].id)
                        .replace('{duration}', formatSecondsMs(receipt.durationMs))}
                  {' · '}
                  {receipt.format.toUpperCase()}
                  {' · '}
                  {formatSampleRate(receipt.sampleRate)}
                </p>
              </div>
              {receipt.zip && (
                <button
                  type="button"
                  aria-expanded={manifestOpen}
                  onClick={() => setManifestOpen((current) => !current)}
                  className="inline-flex shrink-0 items-center gap-0.5 font-medium text-brand-accent hover:underline"
                >
                  <span>{manifestOpen ? t('exportHideManifest') : t('exportShowManifest')}</span>
                  {manifestOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
                </button>
              )}
            </div>
            {receipt.zip && manifestOpen && (
              <div className="mt-2 border-t border-success/25 pt-2 pl-5 text-[11.5px] text-text-secondary">
                {receipt.files.map((file) => (
                  <div key={file.name} className="flex items-center justify-between gap-2 py-0.5">
                    <code className="truncate font-mono text-text-primary">{file.name}</code>
                    <span className="shrink-0 tabular-nums">
                      {formatSecondsMs(file.durationMs)} {t('exportSecondsUnit')}
                    </span>
                  </div>
                ))}
                <p className="mt-1 text-text-muted">{t('exportManifestLeadingSilence')}</p>
              </div>
            )}
          </section>
        )}
      </div>

      {/* Footer: Direct Download Mix + Download Stems */}
      <footer className="flex-none border-t border-border bg-auth-field/60 px-5 py-3.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            data-testid="export-mix-button"
            disabled={!evaluation.mixOK || isExporting}
            title={
              mixPlan
                ? `${mixPlan.downloadName} · ${formatSecondsMs(mixPlan.durationMs)} ${t('exportSecondsUnit')} · ${formatSampleRate(sampleRate)}`
                : evaluation.filename.error || evaluation.range.issue || warningNotices.at(-1) || ''
            }
            onClick={() => void handleDownload('mix')}
            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[8px] bg-brand-accent px-3 text-[13px] font-semibold text-on-accent transition-colors hover:bg-brand-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {pendingKind === 'mix' ? (
              <>
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                <span>{t('exportPreparingMix')}</span>
              </>
            ) : (
              <>
                <DownloadIcon size={15} />
                <span className="inline-flex items-baseline gap-1.5">
                  <span>{t('exportDownloadMix')}</span>
                  <span className="text-[11.5px] font-normal opacity-85">· {formatUpper}</span>
                </span>
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="export-stems-button"
            disabled={!evaluation.stemOK || isExporting}
            title={
              stemsPlan
                ? `${stemsPlan.downloadName} · ${formatSecondsMs(stemsPlan.durationMs)} ${t('exportSecondsUnit')} · ${formatSampleRate(sampleRate)}`
                : evaluation.filename.error || evaluation.range.issue || warningNotices.at(-1) || ''
            }
            onClick={() => void handleDownload('stems')}
            className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[8px] border border-brand-accent/45 bg-brand-accent/10 px-3 text-[13px] font-semibold text-brand-accent transition-colors hover:bg-brand-accent/18 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {pendingKind === 'stems' ? (
              <>
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                <span>{selectedCount > 1 ? t('exportPackingZip') : t('exportPreparingStems')}</span>
              </>
            ) : (
              <>
                <Layers size={15} aria-hidden="true" />
                <span className="inline-flex items-baseline gap-1.5">
                  <span>{t('exportDownloadStems')}</span>
                  <span className="text-[11.5px] font-normal opacity-85">· {stemDetail}</span>
                </span>
              </>
            )}
          </button>
        </div>
      </footer>
    </div>
  );

  if (isMobile) {
    const dialog = (
      <div
        data-testid="export-dialog-mobile"
        className="fixed inset-0 z-[60] flex items-center justify-center px-4 py-4"
        onClick={handleCloseSafe}
      >
        <div className="absolute inset-0 bg-[var(--color-overlay-backdrop)] backdrop-blur-[6px]" />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-v2-title"
          className="relative flex max-h-[calc(100dvh-32px)] w-full max-w-[440px] flex-col overflow-hidden rounded-[12px] border border-border bg-popover-surface shadow-dialog-overlay"
          onClick={(event) => event.stopPropagation()}
        >
          {panelContent}
        </div>
      </div>
    );
    return typeof document !== 'undefined' ? createPortal(dialog, document.body) : dialog;
  }

  // Desktop popover: anchored cleanly inside the viewport without ever clipping past top/bottom edges.
  const desktopStyle: CSSProperties | undefined = anchorPosition
    ? {
      right: Math.max(0, anchorPosition.right),
      ...(anchorPosition.bottom !== undefined
        ? {
          bottom: Math.max(12, anchorPosition.bottom),
          maxHeight: `calc(100dvh - ${Math.max(12, anchorPosition.bottom) + 16}px)`,
        }
        : anchorPosition.top !== undefined
          ? {
            top: Math.max(0, anchorPosition.top),
            maxHeight: `calc(100dvh - ${Math.max(0, anchorPosition.top) + 16}px)`,
          }
          : {}),
    }
    : undefined;

  const desktopPopover = (
    <>
      <div className="fixed inset-0 z-40" onClick={handleCloseSafe} />
      <div
        data-testid="export-popover"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-v2-title"
        className={`right-0 z-50 flex max-h-[calc(100dvh-84px)] w-[min(456px,calc(100vw-24px))] flex-col overflow-hidden rounded-[12px] border border-border bg-popover-surface shadow-menu-overlay ${
          anchorPosition ? 'fixed' : 'absolute'
        } ${!anchorPosition && (placement === 'above' ? 'bottom-[calc(100%+8px)]' : 'top-full mt-2')}`}
        style={desktopStyle}
        onClick={(event) => event.stopPropagation()}
      >
        {panelContent}
      </div>
    </>
  );

  if (anchorPosition && typeof document !== 'undefined') {
    return createPortal(desktopPopover, document.body);
  }

  return desktopPopover;
}
