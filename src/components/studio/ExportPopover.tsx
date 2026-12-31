import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Clock, Layers, Loader2 } from 'lucide-react';
import type { ChatMessage } from '../../hooks/useChat';
import type { ExportParams } from '../../hooks/useExportPopoverController';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useVisualViewportSync } from '../../hooks/useVisualViewport';
import { isZh, t } from '../../lib/i18n';
import { inspectExportTracks } from '../../lib/export-tracks';
import {
  buildExportPlan,
  DEFAULT_EXPORT_FORMAT,
  DEFAULT_EXPORT_SAMPLE_RATE,
  evaluateExportState,
  formatCompactDuration,
  formatDrawerDuration,
  resolveInitialExportFilename,
  resolvePieceExportTiming,
  type ExportFormat,
  type ExportPlan,
  type ExportSampleRate,
} from '../../lib/export-v2';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  SparkleIcon,
  XIcon,
} from '../icons';

export interface GenerateTitleParams {
  code: string;
  sessionTitle?: string;
  messages: ChatMessage[];
  locale: 'zh-CN' | 'en';
}

export interface ExportAnchorPosition {
  right?: number;
  left?: number;
  top?: number;
  bottom?: number;
}

export interface ExportPopoverProps {
  open: boolean;
  onClose: () => void;
  exportState: { status: 'idle' | 'exporting' | 'error'; progress: number; error?: string };
  onResetState: () => void;
  onExport: (p: ExportParams) => Promise<boolean>;
  /** Optional cancel callback for aborting an in-flight export without closing the popover. */
  onCancelExport?: () => void;
  code: string;
  sessionTitle?: string;
  messages: ChatMessage[];
  onGenerateTitle: (p: GenerateTitleParams) => Promise<string>;
  bpm: number;
  placement?: 'above' | 'below';
  /** Trigger element to anchor to (preferred: computes live viewport coordinates and pointer caret). */
  anchorElement?: HTMLElement | null;
  /** Legacy static anchor position fallback when no trigger element is supplied. */
  anchorPosition?: ExportAnchorPosition;
  /** Optional track mute/solo overrides (code-level `_$:` mute is always read automatically). */
  mutedTracks?: readonly string[];
  soloTracks?: readonly string[];
}

type GenerateTitleState = 'idle' | 'loading' | 'error';

interface TitleFormState {
  filename: string;
  fallbackBase: string;
  workTitle: string | null;
  generateTitleState: GenerateTitleState;
  activeGenerateTitleRequest: symbol | null;
}

interface ComputedPosition {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  maxHeight?: number;
  caretSide: 'bottom' | 'top' | null;
  caretLeft: number;
}

function isSameComputedPosition(
  a: ComputedPosition | null,
  b: ComputedPosition,
): boolean {
  return Boolean(
    a
    && a.left === b.left
    && a.right === b.right
    && a.top === b.top
    && a.bottom === b.bottom
    && a.maxHeight === b.maxHeight
    && a.caretSide === b.caretSide
    && a.caretLeft === b.caretLeft,
  );
}

const POPOVER_MARGIN = 12;
const CARET_GAP = 10;
const SHEET_DISMISS_THRESHOLD_PX = 56;
const SHEET_DISMISS_VELOCITY_PX_PER_MS = 0.45;
const SHEET_QUICK_FLICK_MIN_PX = 28;

function formatList(names: readonly string[], zhLang: boolean): string {
  return names.join(zhLang ? '、' : ', ');
}

function estimateInputChars(value: string, placeholder: string): number {
  const sample = value || placeholder || 'oddeNova';
  let units = 0;
  for (const ch of sample) {
    units += /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1.85 : 1;
  }
  return Math.max(3, Math.ceil(units));
}

export function ExportPopover({
  open,
  onClose,
  exportState,
  onResetState,
  onExport,
  onCancelExport,
  code,
  sessionTitle,
  messages,
  onGenerateTitle,
  bpm,
  placement = 'above',
  anchorElement,
  anchorPosition,
  mutedTracks,
  soloTracks,
}: ExportPopoverProps) {
  const isMobile = useIsMobile();
  const zhLang = isZh();
  const lang = zhLang ? 'zh' : 'en';
  const prefsPaneId = useId();
  const nameHintId = useId();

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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [stemsOpen, setStemsOpen] = useState(false);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>(() =>
    trackAnalysis.available.map((track) => track.id),
  );
  const [receipt, setReceipt] = useState<ExportPlan | null>(null);
  const [manifestOpen, setManifestOpen] = useState(false);
  const [pendingKind, setPendingKind] = useState<null | 'mix' | 'stems'>(null);
  const [nameFocused, setNameFocused] = useState(false);
  const [computedPos, setComputedPos] = useState<ComputedPosition | null>(null);

  const popoverRef = useRef<HTMLElement | null>(null);
  const mobileShadeRef = useRef<HTMLDivElement | null>(null);
  const mobileMainRef = useRef<HTMLDivElement | null>(null);
  const filenameInputRef = useRef<HTMLInputElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startY: number;
    startTime: number;
    lastY: number;
  }>({ active: false, pointerId: null, startY: 0, startTime: 0, lastY: 0 });
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const [prevOpenKey, setPrevOpenKey] = useState<string>('');
  const [prevTrackSignature, setPrevTrackSignature] = useState(availableKey);

  useVisualViewportSync(mobileShadeRef, open && isMobile);

  // Reset form cleanly whenever opened or switched to another target (e.g. another chat card).
  const openKey = open ? `${code}\u0001${sessionTitle ?? ''}` : '';
  if (prevOpenKey !== openKey) {
    setPrevOpenKey(openKey);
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
      setSettingsOpen(false);
      setAdvancedOpen(false);
      setStemsOpen(false);
      setSelectedTrackIds(trackAnalysis.available.map((track) => track.id));
      setPrevTrackSignature(availableKey);
      setReceipt(null);
      setManifestOpen(false);
      setPendingKind(null);
      setNameFocused(false);
      setDragOffsetY(0);
      setIsDraggingSheet(false);
      dragStateRef.current = { active: false, pointerId: null, startY: 0, startTime: 0, lastY: 0 };
    } else {
      setTitleForm((current) => ({
        ...current,
        generateTitleState: 'idle',
        activeGenerateTitleRequest: null,
      }));
      setPendingKind(null);
      setNameFocused(false);
      setDragOffsetY(0);
      setIsDraggingSheet(false);
      dragStateRef.current = { active: false, pointerId: null, startY: 0, startTime: 0, lastY: 0 };
    }
  }

  // Keep selected tracks in sync if available tracks change while open.
  if (open && prevTrackSignature !== availableKey) {
    setPrevTrackSignature(availableKey);
    const availableIds = new Set(trackAnalysis.available.map((track) => track.id));
    setSelectedTrackIds((current) => current.filter((id) => availableIds.has(id)));
  }

  const evaluation = useMemo(
    () => evaluateExportState({
      totalMs: timing.totalMs,
      filenameInput: titleForm.filename,
      fallbackBase: titleForm.fallbackBase,
      workTitle: titleForm.workTitle,
      trackAnalysis,
      selectedTrackIds,
      lang,
    }),
    [
      timing.totalMs,
      titleForm.filename,
      titleForm.fallbackBase,
      titleForm.workTitle,
      trackAnalysis,
      selectedTrackIds,
      lang,
    ],
  );

  const isExporting = exportState.status === 'exporting' || pendingKind !== null;
  const isSilent = trackAnalysis.mode === 'silent';
  const hasMultipleTracks = trackAnalysis.tracks.length >= 2 && !isSilent;
  const isRenamed = titleForm.filename.trim() !== '' && titleForm.filename.trim() !== titleForm.fallbackBase;

  // If the piece becomes single-track or silent while stems view is open, fall back cleanly.
  const effectiveStemsOpen = stemsOpen && hasMultipleTracks;

  // Status notice text (matches mockup: silent / muted / solo / export error)
  const statusNotice = exportState.status === 'error' && exportState.error
    ? { text: exportState.error, isError: true }
    : isSilent
      ? { text: t('exportUnmuteFirst'), isError: false }
      : !effectiveStemsOpen && trackAnalysis.mode === 'muted'
        ? { text: t('exportMutedShort').replace('{names}', formatList(trackAnalysis.mutedNames, zhLang)), isError: false }
        : !effectiveStemsOpen && trackAnalysis.mode === 'solo'
          ? { text: t('exportSoloShort').replace('{names}', formatList(trackAnalysis.soloNames, zhLang)), isError: false }
          : null;
  const statusNoticeText = statusNotice?.text ?? '';

  const showNameHint = Boolean(
    evaluation.filename.error
    || titleForm.generateTitleState === 'error'
    || (isRenamed && !isExporting),
  );

  const mixPlan = useMemo(
    () => buildExportPlan('mix', evaluation, { format, sampleRate, trackAnalysis }),
    [evaluation, format, sampleRate, trackAnalysis],
  );
  const stemsPlan = useMemo(
    () => buildExportPlan('stems', evaluation, { format, sampleRate, trackAnalysis }),
    [evaluation, format, sampleRate, trackAnalysis],
  );

  const activeKind: 'mix' | 'stems' = effectiveStemsOpen ? 'stems' : 'mix';
  const activePlan = activeKind === 'stems' ? stemsPlan : mixPlan;

  const clearFeedback = useCallback(() => {
    setReceipt(null);
    setManifestOpen(false);
    if (exportState.status === 'error') onResetState();
  }, [exportState.status, onResetState]);

  const reposition = useCallback(() => {
    if (!open || isMobile || typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popEl = popoverRef.current;
    const popW = popEl?.offsetWidth || Math.min(344, vw - 24);
    const popH = popEl?.offsetHeight || 110;
    const narrow = vw < 820;

    const commitPos = (next: ComputedPosition) => {
      setComputedPos((prev) => (isSameComputedPosition(prev, next) ? prev : next));
    };

    if (narrow) {
      const left = Math.max(POPOVER_MARGIN, Math.round((vw - popW) / 2));
      const maxHeight = Math.max(120, Math.round(vh - POPOVER_MARGIN - 16));
      commitPos({ left, bottom: 16, maxHeight, caretSide: null, caretLeft: 0 });
      return;
    }

    if (anchorElement && anchorElement.isConnected) {
      const rect = anchorElement.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        const anchorCenterX = rect.left + rect.width / 2;
        // Align popover right edge slightly right of anchor (or centered over chat cards),
        // clamped cleanly inside viewport margins.
        const preferredLeft = anchorCenterX > vw * 0.5
          ? rect.right - popW + 32
          : anchorCenterX - popW / 2;
        const left = Math.round(Math.max(POPOVER_MARGIN, Math.min(vw - popW - POPOVER_MARGIN, preferredLeft)));
        const caretLeft = Math.round(Math.max(18, Math.min(popW - 18, anchorCenterX - left)));

        const spaceAbove = rect.top - CARET_GAP - POPOVER_MARGIN;
        const spaceBelow = vh - rect.bottom - CARET_GAP - POPOVER_MARGIN;
        const placeAbove = placement === 'above'
          ? (spaceAbove >= popH || spaceAbove >= spaceBelow)
          : (spaceBelow < popH && spaceAbove > spaceBelow);

        if (placeAbove) {
          // Anchor by CSS `bottom` so any internal height change ("恢复原名", errors,
          // format/stems panes, receipts) expands purely upward in one layout pass
          // with zero 1-frame jump or caret drift.
          const bottom = Math.max(POPOVER_MARGIN, Math.round(vh - rect.top + CARET_GAP));
          const maxHeight = Math.max(120, Math.round(rect.top - CARET_GAP - POPOVER_MARGIN));
          commitPos({ left, bottom, maxHeight, caretSide: 'bottom', caretLeft });
        } else {
          const top = Math.max(POPOVER_MARGIN, Math.round(rect.bottom + CARET_GAP));
          const maxHeight = Math.max(120, Math.round(vh - rect.bottom - CARET_GAP - POPOVER_MARGIN));
          commitPos({ left, top, maxHeight, caretSide: 'top', caretLeft });
        }
        return;
      }
    }

    if (anchorPosition) {
      commitPos({
        left: anchorPosition.left,
        right: anchorPosition.right,
        top: anchorPosition.top,
        bottom: anchorPosition.bottom,
        caretSide: null,
        caretLeft: 0,
      });
      return;
    }

    // Fallback: anchored cleanly without trigger rect.
    if (placement === 'above') {
      commitPos({
        right: 16,
        bottom: 64,
        maxHeight: Math.max(120, Math.round(vh - 64 - POPOVER_MARGIN)),
        caretSide: null,
        caretLeft: 0,
      });
    } else {
      commitPos({
        right: 16,
        top: 48,
        maxHeight: Math.max(120, Math.round(vh - 48 - POPOVER_MARGIN)),
        caretSide: null,
        caretLeft: 0,
      });
    }
  }, [open, isMobile, anchorElement, anchorPosition, placement]);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
  }, [open, reposition, settingsOpen, advancedOpen, effectiveStemsOpen, receipt, manifestOpen, showNameHint, statusNoticeText]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onResize = () => reposition();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    let observer: ResizeObserver | null = null;
    if (popoverRef.current && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => reposition());
      observer.observe(popoverRef.current);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onResize, true);
      observer?.disconnect();
    };
  }, [open, reposition]);

  // Escape closes popover (and cancels any in-flight export via controller's onClose).
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, onClose]);

  const handleGenerateTitle = useCallback(async () => {
    if (isExporting || titleForm.generateTitleState === 'loading') return;
    clearFeedback();
    const requestToken = Symbol('generate-song-title');
    setTitleForm((current) => ({
      ...current,
      generateTitleState: 'loading',
      activeGenerateTitleRequest: requestToken,
    }));
    try {
      const generated = await onGenerateTitle({
        code,
        sessionTitle,
        messages,
        locale: zhLang ? 'zh-CN' : 'en',
      });
      setTitleForm((current) => {
        if (current.activeGenerateTitleRequest !== requestToken) return current;
        return {
          ...current,
          filename: generated,
          generateTitleState: 'idle',
          activeGenerateTitleRequest: null,
        };
      });
      requestAnimationFrame(() => {
        filenameInputRef.current?.focus({ preventScroll: true });
        filenameInputRef.current?.select();
      });
    } catch {
      setTitleForm((current) => {
        if (current.activeGenerateTitleRequest !== requestToken) return current;
        return {
          ...current,
          generateTitleState: 'error',
          activeGenerateTitleRequest: null,
        };
      });
    }
  }, [isExporting, titleForm.generateTitleState, clearFeedback, onGenerateTitle, code, sessionTitle, messages, zhLang]);

  const handleResetFilename = useCallback(() => {
    if (isExporting) return;
    clearFeedback();
    setTitleForm((current) => ({
      ...current,
      filename: current.fallbackBase,
      generateTitleState: 'idle',
      activeGenerateTitleRequest: null,
    }));
  }, [isExporting, clearFeedback]);

  const handleToggleTrack = useCallback((trackId: string, checked: boolean) => {
    if (isExporting) return;
    clearFeedback();
    setSelectedTrackIds((current) => {
      const set = new Set(current);
      if (checked) set.add(trackId);
      else set.delete(trackId);
      return [...set];
    });
  }, [isExporting, clearFeedback]);

  const handleToggleAllTracks = useCallback(() => {
    if (isExporting) return;
    clearFeedback();
    if (evaluation.selected.length === evaluation.available.length) {
      setSelectedTrackIds([]);
    } else {
      setSelectedTrackIds(evaluation.available.map((track) => track.id));
    }
  }, [isExporting, clearFeedback, evaluation.selected.length, evaluation.available]);

  const handleDownload = useCallback(async () => {
    if (isExporting || !activePlan) return;
    clearFeedback();
    setPendingKind(activePlan.kind);
    try {
      const ok = await onExport({
        filename: activePlan.baseName,
        code,
        startMs: activePlan.startMs,
        endMs: activePlan.endMs,
        sampleRate: activePlan.sampleRate,
        format: activePlan.format,
        stems: activePlan.stems,
        activeTracks: activePlan.activeTracks,
      });
      if (ok) {
        setReceipt(activePlan);
        setManifestOpen(false);
      }
    } finally {
      setPendingKind(null);
    }
  }, [isExporting, activePlan, clearFeedback, onExport, code]);

  const handleCancel = useCallback(() => {
    setPendingKind(null);
    if (onCancelExport) {
      onCancelExport();
    } else {
      onClose();
    }
  }, [onCancelExport, onClose]);

  const canStartHeaderDrag = useCallback((target: EventTarget | null) => {
    if (!(target instanceof Element)) return true;
    // Never hijack drags starting inside interactive inputs/buttons or scrollable lists.
    if (target.closest('input, textarea, select, button, summary, label, [data-testid="export-track-list"]')) {
      return false;
    }
    if (mobileMainRef.current && mobileMainRef.current.scrollTop > 0) {
      return false;
    }
    return true;
  }, []);

  const beginSheetDrag = useCallback((clientY: number, pointerId: number | null) => {
    dragStateRef.current = {
      active: true,
      pointerId,
      startY: clientY,
      startTime: Date.now(),
      lastY: clientY,
    };
    setIsDraggingSheet(true);
    setDragOffsetY(0);
  }, []);

  const moveSheetDrag = useCallback((clientY: number) => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.lastY = clientY;
    const dy = Math.max(0, clientY - dragStateRef.current.startY);
    setDragOffsetY(dy);
  }, []);

  const endSheetDrag = useCallback((clientY: number, cancelled = false) => {
    const state = dragStateRef.current;
    if (!state.active) return;
    dragStateRef.current = { active: false, pointerId: null, startY: 0, startTime: 0, lastY: 0 };
    setIsDraggingSheet(false);
    if (cancelled) {
      setDragOffsetY(0);
      return;
    }
    const dy = Math.max(0, clientY - state.startY);
    const elapsed = Math.max(1, Date.now() - state.startTime);
    const velocity = dy / elapsed;
    if (dy > SHEET_DISMISS_THRESHOLD_PX || (dy >= SHEET_QUICK_FLICK_MIN_PX && velocity >= SHEET_DISMISS_VELOCITY_PX_PER_MS)) {
      setDragOffsetY(0);
      onClose();
    } else {
      setDragOffsetY(0);
    }
  }, [onClose]);

  const handleGripPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch { /* ignore capture failure in synthetic test environments */ }
    beginSheetDrag(event.clientY, event.pointerId);
  }, [beginSheetDrag]);

  const handleGripPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    if (dragStateRef.current.pointerId !== null && dragStateRef.current.pointerId !== event.pointerId) return;
    moveSheetDrag(event.clientY);
  }, [moveSheetDrag]);

  const handleGripPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    if (dragStateRef.current.pointerId !== null && dragStateRef.current.pointerId !== event.pointerId) return;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch { /* ignore release failure */ }
    endSheetDrag(event.clientY, false);
  }, [endSheetDrag]);

  const handleGripPointerCancel = useCallback(() => {
    endSheetDrag(dragStateRef.current.startY, true);
  }, [endSheetDrag]);

  const handleHeaderTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) return;
    if (!canStartHeaderDrag(event.target)) return;
    beginSheetDrag(event.touches[0].clientY, null);
  }, [canStartHeaderDrag, beginSheetDrag]);

  const handleHeaderTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active || event.touches.length !== 1) return;
    const dy = event.touches[0].clientY - dragStateRef.current.startY;
    if (dy <= 0) {
      setDragOffsetY(0);
      return;
    }
    moveSheetDrag(event.touches[0].clientY);
  }, [moveSheetDrag]);

  const handleHeaderTouchEnd = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    const touch = event.changedTouches[0];
    endSheetDrag(touch ? touch.clientY : dragStateRef.current.lastY, false);
  }, [endSheetDrag]);

  const handleHeaderTouchCancel = useCallback(() => {
    endSheetDrag(dragStateRef.current.startY, true);
  }, [endSheetDrag]);

  if (!open || typeof document === 'undefined') return null;

  const isGeneratingTitle = titleForm.generateTitleState === 'loading';
  const availableCount = evaluation.available.length;
  const selectedCount = evaluation.selected.length;
  const allSelected = availableCount > 0 && selectedCount === availableCount;
  const durationText = formatDrawerDuration(timing.totalMs, lang);
  const formatUpper = format.toUpperCase();

  const primaryLabel = isExporting
    ? (pendingKind === 'stems' && exportState.progress >= 0.92
      ? t('exportPackingZip')
      : exportState.progress > 0 && exportState.progress < 1
        ? `${t('exportPreparing')} ${Math.round(exportState.progress * 100)}%`
        : t('exportPreparing'))
    : effectiveStemsOpen
      ? (selectedCount > 1
        ? t('exportDownloadZip')
        : selectedCount === 1
          ? t('exportDownloadSelected')
          : t('exportSelectTracksPrompt'))
      : t('exportDownloadSong');

  const inputChars = estimateInputChars(titleForm.filename, titleForm.fallbackBase);
  const popoverStyle: CSSProperties = {
    position: 'fixed',
    ...(computedPos?.left !== undefined ? { left: `${computedPos.left}px` } : {}),
    ...(computedPos?.right !== undefined ? { right: `${computedPos.right}px` } : {}),
    ...(computedPos?.top !== undefined ? { top: `${computedPos.top}px` } : {}),
    ...(computedPos?.bottom !== undefined ? { bottom: `${computedPos.bottom}px` } : {}),
    ...(computedPos?.maxHeight !== undefined ? { maxHeight: `${computedPos.maxHeight}px` } : {}),
  };

  // ── Mobile Bottom Sheet Drawer ─────────────────────────────────────────────
  if (isMobile) {
    const mobileDurationText = formatDrawerDuration(timing.totalMs, lang);
    const mobileSheetStyle: CSSProperties = {
      transform: dragOffsetY > 0 ? `translateY(${dragOffsetY}px)` : undefined,
      transition: isDraggingSheet ? 'none' : 'transform 200ms ease-out',
    };

    return createPortal(
      <div
        ref={mobileShadeRef}
        data-testid="export-popover-backdrop"
        className="export-mobile-shade fixed inset-0 z-[60] flex items-end bg-[var(--color-export-sheet-scrim)]"
        onClick={onClose}
      >
        <section
          ref={popoverRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('exportDownloadMusic')}
          data-testid="export-popover"
          data-export-layout="mobile-sheet"
          className="export-mobile-sheet flex max-h-[93%] w-full flex-col rounded-t-[21px] border-t border-border bg-popover-surface text-[14px] text-text-primary shadow-[0_-6px_30px_rgba(10,24,53,0.09)]"
          style={mobileSheetStyle}
          onClick={(event) => event.stopPropagation()}
        >
          {/* Top drag handle (touch + pointer swipe-down to dismiss) */}
          <div
            data-testid="export-sheet-grip"
            aria-hidden="true"
            onPointerDown={handleGripPointerDown}
            onPointerMove={handleGripPointerMove}
            onPointerUp={handleGripPointerUp}
            onPointerCancel={handleGripPointerCancel}
            onTouchStart={(event) => {
              if (event.touches.length === 1) beginSheetDrag(event.touches[0].clientY, null);
            }}
            onTouchMove={handleHeaderTouchMove}
            onTouchEnd={handleHeaderTouchEnd}
            onTouchCancel={handleHeaderTouchCancel}
            className="grid min-h-[26px] shrink-0 cursor-grab touch-none place-items-center active:cursor-grabbing"
          >
            <span className="h-[4px] w-[36px] rounded-full bg-[var(--color-border-hover)]" />
          </div>

          {/* Scrollable drawer content (expands upward above fixed footer) */}
          <div
            ref={mobileMainRef}
            data-testid="export-mobile-main"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[20px] max-[355px]:px-[15px]"
          >
            {/* Header rows (swipeable downward when not interacting with controls or scrolled) */}
            <div
              onTouchStart={handleHeaderTouchStart}
              onTouchMove={handleHeaderTouchMove}
              onTouchEnd={handleHeaderTouchEnd}
              onTouchCancel={handleHeaderTouchCancel}
            >
              {/* Independent Song Name Row */}
              <div className="-mr-[11px] flex items-center justify-between gap-[4px]">
                <div className="flex min-w-0 flex-1 items-center">
                  <input
                    ref={filenameInputRef}
                    data-testid="export-filename-input"
                    type="text"
                    value={titleForm.filename}
                    disabled={isExporting}
                    autoComplete="off"
                    spellCheck={false}
                    enterKeyHint="done"
                    placeholder={titleForm.fallbackBase}
                    aria-label={t('exportFilenameLabel')}
                    aria-invalid={Boolean(evaluation.filename.error)}
                    aria-describedby={showNameHint ? nameHintId : undefined}
                    title={t('exportRenameHint')}
                    onFocus={(event) => {
                      setNameFocused(true);
                      requestAnimationFrame(() => {
                        event.target.scrollIntoView?.({ block: 'nearest' });
                      });
                    }}
                    onBlur={() => setNameFocused(false)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.currentTarget.blur();
                      }
                    }}
                    onChange={(event) => {
                      clearFeedback();
                      setTitleForm((current) => ({
                        ...current,
                        filename: event.target.value,
                        generateTitleState: 'idle',
                        activeGenerateTitleRequest: null,
                      }));
                    }}
                    style={
                      nameFocused
                        ? undefined
                        : ({
                          width: `min(100%, ${inputChars + 0.5}ch)`,
                          fieldSizing: 'content',
                        } as CSSProperties)
                    }
                    className={`h-[42px] min-w-[3em] max-w-[calc(100%-44px)] flex-1 border-b bg-transparent text-[17px] font-semibold text-text-primary outline-none transition-colors placeholder:text-text-muted disabled:opacity-50 ${
                      nameFocused ? 'text-clip' : 'truncate'
                    } ${
                      evaluation.filename.error
                        ? 'border-error'
                        : 'border-transparent focus:border-brand-accent'
                    }`}
                  />
                  <button
                    type="button"
                    data-testid="export-generate-title"
                    onClick={() => void handleGenerateTitle()}
                    disabled={isExporting || isGeneratingTitle}
                    aria-label={isGeneratingTitle ? t('generatingSongTitle') : t('exportRenameTitle')}
                    title={isGeneratingTitle ? t('generatingSongTitle') : t('exportRenameTitle')}
                    className="inline-flex h-[44px] w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-text-muted transition-colors active:opacity-65 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isGeneratingTitle
                      ? <Loader2 size={17} className="animate-spin" />
                      : <SparkleIcon size={18} />}
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="export-close"
                  onClick={onClose}
                  aria-label={t('exportCloseDialog')}
                  title={t('close')}
                  className="inline-flex h-[44px] w-[44px] shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-text-muted transition-colors active:opacity-65"
                >
                  <XIcon size={21} />
                </button>
              </div>

              {/* Duration + Format Row */}
              <div className="-mt-[3px] flex items-center justify-between gap-[10px]">
                <span
                  data-testid="export-duration"
                  className="inline-flex items-center gap-[6px] whitespace-nowrap text-[14px] tabular-nums text-text-muted"
                >
                  <Clock size={15} className="shrink-0" aria-hidden="true" />
                  <span>{mobileDurationText}</span>
                </span>

                <button
                  type="button"
                  data-testid="export-format-toggle"
                  aria-expanded={settingsOpen}
                  aria-controls={prefsPaneId}
                  title={t('exportSelectFormat')}
                  disabled={isExporting}
                  onClick={() => setSettingsOpen((openState) => !openState)}
                  className={`relative isolate inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-[5px] px-[10px] text-[13px] font-semibold transition-colors before:absolute before:inset-x-0 before:inset-y-[6px] before:-z-10 before:rounded-[8px] before:content-[''] active:opacity-65 disabled:cursor-not-allowed disabled:opacity-45 ${
                    settingsOpen
                      ? 'text-brand-accent before:bg-[var(--color-export-pill-active-bg)]'
                      : 'text-text-secondary before:bg-[var(--color-export-pill)]'
                  }`}
                >
                  <span>{formatUpper}</span>
                  {settingsOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
                </button>
              </div>
            </div>

            {/* Inline filename hint / error / reset */}
            {showNameHint && (
              <div
                id={nameHintId}
                data-testid="export-name-hint"
                aria-live="polite"
                className={`mt-[2px] flex flex-wrap items-center gap-x-[10px] gap-y-[2px] text-[13px] leading-[1.45] ${
                  evaluation.filename.error || titleForm.generateTitleState === 'error'
                    ? 'py-[4px] text-error'
                    : 'text-text-muted'
                }`}
              >
                {evaluation.filename.error ? (
                  <span>{evaluation.filename.error}</span>
                ) : titleForm.generateTitleState === 'error' ? (
                  <span>{t('generateSongTitleFailed')}</span>
                ) : (
                  <button
                    type="button"
                    data-testid="export-reset-name"
                    onClick={handleResetFilename}
                    className="inline-flex min-h-[36px] cursor-pointer items-center font-medium text-brand-accent active:opacity-65"
                  >
                    {t('exportResetName')}
                  </button>
                )}
              </div>
            )}

            {/* Upward-expanding format options and/or stems checklist */}
            {(settingsOpen || effectiveStemsOpen) && (
              <div
                id={prefsPaneId}
                data-testid="export-prefs-pane"
                className="mt-[8px]"
              >
                {settingsOpen && (
                  <div
                    data-testid="export-format-pane"
                    className="border-t border-border pt-[12px]"
                  >
                    <div
                      role="group"
                      aria-label={t('audioFormat')}
                      className="grid grid-cols-3 gap-[10px]"
                    >
                      {(['wav', 'mp3', 'm4a'] as const).map((item) => {
                        const active = format === item;
                        return (
                          <button
                            key={item}
                            type="button"
                            data-testid={`export-format-${item}`}
                            aria-pressed={active}
                            disabled={isExporting}
                            onClick={() => {
                              clearFeedback();
                              setFormat(item);
                            }}
                            className={`h-[46px] cursor-pointer rounded-[8px] text-[14px] font-semibold transition-colors active:opacity-70 disabled:cursor-not-allowed disabled:opacity-45 ${
                              active
                                ? 'bg-brand-accent text-on-accent'
                                : 'bg-[var(--color-export-capsule)] text-text-primary'
                            }`}
                          >
                            {item.toUpperCase()}
                          </button>
                        );
                      })}
                    </div>

                    <details
                      open={advancedOpen}
                      onToggle={(event) => {
                        setAdvancedOpen(event.currentTarget.open);
                      }}
                      className="mt-[4px] text-[13px] text-text-muted"
                    >
                      <summary
                        data-testid="export-more-settings"
                        className="inline-flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-[5px] select-none [&::-webkit-details-marker]:hidden"
                      >
                        <span>{t('exportMoreSettings')}</span>
                        {advancedOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
                      </summary>
                      <div className="mb-[4px] flex items-center justify-between gap-[12px]">
                        <span className="shrink-0 whitespace-nowrap text-text-secondary">{t('sampleRate')}</span>
                        <div
                          role="group"
                          aria-label={t('sampleRate')}
                          className="grid w-[70%] grid-cols-2 gap-[10px]"
                        >
                          {([44100, 48000] as const).map((rate) => {
                            const active = sampleRate === rate;
                            return (
                              <button
                                key={rate}
                                type="button"
                                data-testid={`export-rate-${rate}`}
                                aria-pressed={active}
                                disabled={isExporting}
                                onClick={() => {
                                  clearFeedback();
                                  setSampleRate(rate);
                                }}
                                className={`h-[46px] cursor-pointer rounded-[8px] text-[14px] font-semibold tabular-nums transition-colors active:opacity-70 disabled:cursor-not-allowed disabled:opacity-45 ${
                                  active
                                    ? 'bg-brand-accent text-on-accent'
                                    : 'bg-[var(--color-export-capsule)] text-text-primary'
                                }`}
                              >
                                {rate === 44100 ? '44.1 kHz' : '48 kHz'}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                {effectiveStemsOpen && (
                  <div
                    data-testid="export-stems-pane"
                    className={settingsOpen ? 'mt-[8px] border-t border-border' : 'border-t border-border'}
                  >
                    <div className="flex items-center justify-between text-[13px] text-text-muted">
                      <span data-testid="export-stems-count" className="tabular-nums">
                        {t('exportSelectedCount')
                          .replace('{selected}', String(selectedCount))
                          .replace('{total}', String(availableCount))}
                      </span>
                      {availableCount > 0 && (
                        <button
                          type="button"
                          data-testid="export-toggle-all-tracks"
                          disabled={isExporting}
                          onClick={handleToggleAllTracks}
                          className="inline-flex min-h-[44px] cursor-pointer items-center text-[13px] font-medium text-brand-accent active:opacity-65 disabled:cursor-not-allowed disabled:opacity-45"
                        >
                          {allSelected ? t('exportDeselectAll') : t('exportSelectAll')}
                        </button>
                      )}
                    </div>

                    <div
                      data-testid="export-track-list"
                      className="max-h-[min(33dvh,258px)] overflow-y-auto overscroll-contain"
                    >
                      {trackAnalysis.tracks.map((track) => {
                        const excluded = Boolean(track.excludedReason);
                        const checked = !excluded && selectedTrackIds.includes(track.id);
                        const excludedLabel = track.excludedReason === 'muted'
                          ? t('exportTrackMuted')
                          : track.excludedReason === 'not-solo'
                            ? t('exportTrackNotSolo')
                            : '';
                        return (
                          <label
                            key={track.id}
                            data-testid={`export-track-row-${track.id}`}
                            className={`flex min-h-[46px] items-center gap-[12px] text-[15px] ${
                              excluded
                                ? 'cursor-default text-text-muted opacity-50'
                                : 'cursor-pointer text-text-primary'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={excluded || isExporting}
                              onChange={(event) => handleToggleTrack(track.id, event.target.checked)}
                              className="h-[19px] w-[19px] shrink-0 cursor-pointer accent-[var(--color-brand-accent)] disabled:cursor-default"
                            />
                            <span className="min-w-0 flex-1 truncate">{track.name}</span>
                            {excludedLabel && (
                              <small className="ml-auto shrink-0 text-[13px] text-text-muted">{excludedLabel}</small>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Status / Exception notice */}
            {statusNotice && (
              <div
                role="status"
                data-testid="export-status-notice"
                className={`py-[6px] text-[13px] leading-[1.5] ${
                  statusNotice.isError || isSilent ? 'text-error' : 'text-text-muted'
                }`}
              >
                {statusNotice.text}
              </div>
            )}

            {/* Download receipt & ZIP manifest */}
            {receipt && (
              <section
                role="status"
                aria-live="polite"
                data-testid="export-receipt"
                className="mt-[8px] border-t border-border text-[13px] text-text-primary"
              >
                <div className="flex min-h-[46px] items-center gap-[6px]">
                  <CheckIcon size={16} className="shrink-0 text-brand-accent" />
                  <div className="min-w-0 flex-1 break-words">
                    {t('exportDownloadedRow').replace('{file}', receipt.downloadName)}
                  </div>
                  {receipt.zip && (
                    <button
                      type="button"
                      data-testid="export-manifest-toggle"
                      onClick={() => setManifestOpen((openState) => !openState)}
                      className="inline-flex min-h-[44px] shrink-0 cursor-pointer items-center font-medium text-brand-accent active:opacity-65"
                    >
                      {manifestOpen ? t('exportHideFiles') : t('exportViewFiles')}
                    </button>
                  )}
                </div>
                {receipt.zip && manifestOpen && (
                  <div
                    data-testid="export-manifest-list"
                    className="pb-[8px] text-[12.5px] leading-[2] text-text-muted"
                  >
                    {receipt.files.map((file) => (
                      <div key={file.id} className="flex items-center justify-between gap-[8px]">
                        <span className="min-w-0 break-all font-mono">{file.name}</span>
                        <span className="shrink-0 whitespace-nowrap tabular-nums">
                          {formatCompactDuration(file.durationMs, lang)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>

          {/* Fixed bottom action footer (46px buttons + safe-area bottom inset) */}
          <footer
            data-testid="export-mobile-footer"
            className="flex shrink-0 items-center gap-[10px] px-[20px] pt-[13px] pb-[max(20px,env(safe-area-inset-bottom))] max-[355px]:px-[15px]"
          >
            {isExporting ? (
              <button
                type="button"
                data-testid="export-cancel-btn"
                onClick={handleCancel}
                className="inline-flex h-[46px] flex-1 min-w-0 cursor-pointer items-center justify-center gap-[7px] rounded-[10px] bg-[var(--color-export-capsule)] px-[10px] text-[15px] font-semibold text-text-primary transition-opacity active:opacity-65 max-[355px]:text-[14px]"
              >
                <span>{t('cancel')}</span>
              </button>
            ) : hasMultipleTracks ? (
              <button
                type="button"
                data-testid="export-stems-toggle"
                aria-expanded={effectiveStemsOpen}
                onClick={() => {
                  clearFeedback();
                  setStemsOpen((openState) => !openState);
                  setSettingsOpen(false);
                }}
                className="inline-flex h-[46px] flex-1 min-w-0 cursor-pointer items-center justify-center gap-[7px] rounded-[10px] bg-[var(--color-export-capsule)] px-[8px] text-[15px] font-semibold text-text-primary transition-opacity active:opacity-65 max-[355px]:text-[14px]"
              >
                {effectiveStemsOpen
                  ? <ArrowLeft size={16} className="shrink-0" />
                  : <Layers size={16} className="shrink-0" />}
                <span className="truncate">
                  {effectiveStemsOpen ? t('exportBackToSong') : t('exportDownloadStems')}
                </span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="export-primary-btn"
              disabled={!activePlan || isExporting}
              title={activePlan?.downloadName ?? ''}
              onClick={() => void handleDownload()}
              className="inline-flex h-[46px] flex-1 min-w-0 cursor-pointer items-center justify-center gap-[7px] rounded-[10px] bg-brand-accent px-[8px] text-[15px] font-semibold text-on-accent transition-opacity active:opacity-70 disabled:cursor-not-allowed disabled:opacity-48 max-[355px]:text-[14px]"
            >
              {isExporting
                ? <Loader2 size={16} className="shrink-0 animate-spin" />
                : (!effectiveStemsOpen || selectedCount > 0)
                  ? <DownloadIcon size={16} className="shrink-0" />
                  : null}
              <span className="truncate">{primaryLabel}</span>
            </button>
          </footer>
        </section>
      </div>,
      document.body,
    );
  }

  // ── Desktop Anchored Popover (344px two-row header + equal-width actions) ──

  return createPortal(
    <>
      {/* Transparent backdrop: click outside closes (and aborts if exporting) */}
      <div
        data-testid="export-popover-backdrop"
        className="fixed inset-0 z-40 bg-transparent"
        onClick={onClose}
      />

      <section
        ref={popoverRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('exportDownloadMusic')}
        data-testid="export-popover"
        className="fixed z-50 flex max-h-[calc(100dvh-32px)] w-[min(344px,calc(100vw-24px))] flex-col rounded-[9px] border border-border bg-popover-surface text-[12px] text-text-primary shadow-menu-overlay"
        style={popoverStyle}
        onClick={(event) => event.stopPropagation()}
      >
        {/* Anchored pointer caret on desktop */}
        {computedPos?.caretSide && (
          <span
            aria-hidden="true"
            data-testid="export-popover-caret"
            className={`pointer-events-none absolute h-[9px] w-[9px] rotate-45 bg-popover-surface ${
              computedPos.caretSide === 'bottom'
                ? '-bottom-[5px] rounded-br-[2px] border-r border-b border-border'
                : '-top-[5px] rounded-tl-[2px] border-t border-l border-border'
            }`}
            style={{ left: `${computedPos.caretLeft - 4.5}px` }}
          />
        )}

        {/* Main scrollable body */}
        <div className="min-h-0 overflow-y-auto px-[14px] pt-[10px]">
          {/* Row 1: Editable song name + AI rename sparkle + close */}
          <div className="flex items-center justify-between gap-[6px]">
            <div className="flex min-w-0 flex-1 items-center">
              <input
                ref={filenameInputRef}
                data-testid="export-filename-input"
                type="text"
                value={titleForm.filename}
                disabled={isExporting}
                autoComplete="off"
                spellCheck={false}
                placeholder={titleForm.fallbackBase}
                aria-label={t('exportFilenameLabel')}
                aria-invalid={Boolean(evaluation.filename.error)}
                aria-describedby={showNameHint ? nameHintId : undefined}
                title={titleForm.filename || titleForm.fallbackBase}
                onFocus={() => setNameFocused(true)}
                onBlur={() => setNameFocused(false)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.currentTarget.blur();
                  }
                }}
                onChange={(event) => {
                  clearFeedback();
                  setTitleForm((current) => ({
                    ...current,
                    filename: event.target.value,
                    generateTitleState: 'idle',
                    activeGenerateTitleRequest: null,
                  }));
                }}
                style={
                  nameFocused
                    ? undefined
                    : ({
                      width: 'auto',
                      fieldSizing: 'content',
                    } as CSSProperties)
                }
                className={`h-[29px] min-w-[2.5ch] max-w-[calc(100%-26px)] border-b bg-transparent px-[1px] text-[15px] font-semibold leading-[28px] tracking-normal text-text-primary outline-none transition-colors placeholder:text-text-muted disabled:opacity-50 ${
                  nameFocused ? 'flex-1 text-clip' : 'truncate'
                } ${
                  evaluation.filename.error
                    ? 'border-error'
                    : 'border-transparent hover:border-border-hover focus:border-brand-accent'
                }`}
              />
              <button
                type="button"
                data-testid="export-generate-title"
                onClick={() => void handleGenerateTitle()}
                disabled={isExporting || isGeneratingTitle}
                aria-label={isGeneratingTitle ? t('generatingSongTitle') : t('exportRenameTitle')}
                title={isGeneratingTitle ? t('generatingSongTitle') : t('exportRenameTitle')}
                className="inline-flex h-[28px] w-[24px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-text-muted transition-colors hover:bg-surface-hover hover:text-brand-accent disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isGeneratingTitle
                  ? <Loader2 size={14} className="animate-spin" />
                  : <SparkleIcon size={15} />}
              </button>
            </div>

            <button
              type="button"
              data-testid="export-close"
              onClick={onClose}
              aria-label={t('exportCloseDialog')}
              title={t('close')}
              className="-mr-[4px] inline-flex h-[28px] w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary"
            >
              <XIcon size={18} />
            </button>
          </div>

          {/* Row 2: Clock + duration (left) and format dropdown (right) */}
          <div className="mt-[3px] flex items-center justify-between gap-[8px]">
            <span
              data-testid="export-duration"
              className="inline-flex items-center gap-[5px] pl-[1px] whitespace-nowrap text-[13px] tabular-nums text-text-muted"
            >
              <Clock size={14} className="shrink-0" aria-hidden="true" />
              <span>{durationText}</span>
            </span>

            <button
              type="button"
              data-testid="export-format-toggle"
              aria-expanded={settingsOpen}
              aria-controls={prefsPaneId}
              title={t('exportSelectFormat')}
              disabled={isExporting}
              onClick={() => setSettingsOpen((openState) => !openState)}
              className={`inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-[4px] rounded-[5px] pr-[7px] pl-[9px] text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                settingsOpen
                  ? 'bg-[var(--color-export-pill-active-bg)] text-brand-accent'
                  : 'bg-[var(--color-export-pill)] text-text-secondary hover:bg-[var(--color-export-pill-active-bg)] hover:text-brand-accent'
              }`}
            >
              <span>{formatUpper}</span>
              {settingsOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
            </button>
          </div>

          {/* Inline filename hint / error / reset */}
          {showNameHint && (
            <div
              id={nameHintId}
              data-testid="export-name-hint"
              aria-live="polite"
              className={`mt-[4px] flex flex-wrap items-center gap-x-[8px] gap-y-[2px] text-[11px] leading-[1.45] ${
                evaluation.filename.error || titleForm.generateTitleState === 'error'
                  ? 'text-error'
                  : 'text-text-muted'
              }`}
            >
              {evaluation.filename.error ? (
                <span>{evaluation.filename.error}</span>
              ) : titleForm.generateTitleState === 'error' ? (
                <span>{t('generateSongTitleFailed')}</span>
              ) : (
                <button
                  type="button"
                  data-testid="export-reset-name"
                  onClick={handleResetFilename}
                  className="cursor-pointer font-medium text-brand-accent hover:underline"
                >
                  {t('exportResetName')}
                </button>
              )}
            </div>
          )}

          {/* Expandable middle pane: Format dropdown &/or Stems checklist */}
          {(settingsOpen || effectiveStemsOpen) && (
            <div
              id={prefsPaneId}
              data-testid="export-prefs-pane"
              className="mt-[9px] border-t border-border pt-[9px]"
            >
              {settingsOpen && (
                <div data-testid="export-format-pane">
                  <div
                    role="group"
                    aria-label={t('audioFormat')}
                    className="grid grid-cols-3 gap-[7px]"
                  >
                    {(['wav', 'mp3', 'm4a'] as const).map((item) => {
                      const active = format === item;
                      return (
                        <button
                          key={item}
                          type="button"
                          data-testid={`export-format-${item}`}
                          aria-pressed={active}
                          disabled={isExporting}
                          onClick={() => {
                            clearFeedback();
                            setFormat(item);
                          }}
                          className={`h-[30px] cursor-pointer rounded-[6px] border text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                            active
                              ? 'border-brand-accent bg-brand-accent text-on-accent'
                              : 'border-border bg-[var(--color-export-capsule)] text-text-secondary hover:bg-[var(--color-export-capsule-hover)] hover:text-text-primary'
                          }`}
                        >
                          {item.toUpperCase()}
                        </button>
                      );
                    })}
                  </div>

                  <details
                    open={advancedOpen}
                    onToggle={(event) => {
                      setAdvancedOpen(event.currentTarget.open);
                    }}
                    className="mt-[9px] text-[12px] text-text-muted"
                  >
                    <summary
                      data-testid="export-more-settings"
                      className="inline-flex w-fit cursor-pointer list-none items-center gap-[5px] leading-[24px] select-none hover:text-text-primary [&::-webkit-details-marker]:hidden"
                    >
                      <span>{t('exportMoreSettings')}</span>
                      {advancedOpen ? <ChevronUpIcon size={12} /> : <ChevronDownIcon size={12} />}
                    </summary>
                    <div className="mt-[6px] mb-[2px] flex items-center gap-[12px]">
                      <span className="shrink-0 whitespace-nowrap text-text-secondary">{t('sampleRate')}</span>
                      <div
                        role="group"
                        aria-label={t('sampleRate')}
                        className="grid flex-1 grid-cols-2 gap-[7px]"
                      >
                        {([44100, 48000] as const).map((rate) => {
                          const active = sampleRate === rate;
                          return (
                            <button
                              key={rate}
                              type="button"
                              data-testid={`export-rate-${rate}`}
                              aria-pressed={active}
                              disabled={isExporting}
                              onClick={() => {
                                clearFeedback();
                                setSampleRate(rate);
                              }}
                              className={`h-[30px] cursor-pointer rounded-[6px] border text-[12px] font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                                active
                                  ? 'border-brand-accent bg-brand-accent text-on-accent'
                                  : 'border-border bg-[var(--color-export-capsule)] text-text-secondary hover:bg-[var(--color-export-capsule-hover)] hover:text-text-primary'
                              }`}
                            >
                              {rate === 44100 ? '44.1 kHz' : '48 kHz'}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </details>
                </div>
              )}

              {effectiveStemsOpen && (
                <div
                  data-testid="export-stems-pane"
                  className={settingsOpen ? 'mt-[9px] border-t border-border pt-[8px]' : ''}
                >
                  <div className="mb-[4px] flex items-center justify-between text-[12px] text-text-muted">
                    <span data-testid="export-stems-count" className="tabular-nums">
                      {t('exportSelectedCount')
                        .replace('{selected}', String(selectedCount))
                        .replace('{total}', String(availableCount))}
                    </span>
                    {availableCount > 0 && (
                      <button
                        type="button"
                        data-testid="export-toggle-all-tracks"
                        disabled={isExporting}
                        onClick={handleToggleAllTracks}
                        className="cursor-pointer text-[12px] font-medium text-brand-accent hover:underline disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {allSelected ? t('exportDeselectAll') : t('exportSelectAll')}
                      </button>
                    )}
                  </div>

                  <div
                    data-testid="export-track-list"
                    className="max-h-[min(175px,32dvh)] overflow-y-auto"
                  >
                    {trackAnalysis.tracks.map((track) => {
                      const excluded = Boolean(track.excludedReason);
                      const checked = !excluded && selectedTrackIds.includes(track.id);
                      const excludedLabel = track.excludedReason === 'muted'
                        ? t('exportTrackMuted')
                        : track.excludedReason === 'not-solo'
                          ? t('exportTrackNotSolo')
                          : '';
                      return (
                        <label
                          key={track.id}
                          data-testid={`export-track-row-${track.id}`}
                          className={`mt-[2px] flex min-h-[32px] items-center gap-[9px] rounded-[5px] px-[8px] text-[13px] first:mt-0 ${
                            excluded
                              ? 'cursor-default text-text-muted opacity-75'
                              : 'cursor-pointer text-text-primary hover:bg-surface-hover'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={excluded || isExporting}
                            onChange={(event) => handleToggleTrack(track.id, event.target.checked)}
                            className="h-[14px] w-[14px] shrink-0 cursor-pointer accent-[var(--color-brand-accent)] disabled:cursor-default"
                          />
                          <span className="min-w-0 flex-1 truncate">{track.name}</span>
                          {excludedLabel && (
                            <small className="shrink-0 text-[12px] text-text-muted">{excludedLabel}</small>
                          )}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Status / Exception notice */}
          {statusNotice && (
            <div
              role="status"
              data-testid="export-status-notice"
              className={`mt-[10px] text-[12px] leading-[1.5] ${
                statusNotice.isError ? 'text-error' : 'text-text-muted'
              }`}
            >
              {statusNotice.text}
            </div>
          )}

          {/* Download receipt & ZIP manifest */}
          {receipt && (
            <section
              role="status"
              aria-live="polite"
              data-testid="export-receipt"
              className="mt-[10px] rounded-[8px] border border-[var(--color-export-receipt-border)] bg-[var(--color-export-receipt-bg)] px-[10px] py-[8px] text-[12px] text-[var(--color-export-receipt-text)]"
            >
              <div className="flex items-start gap-[6px] leading-[1.5]">
                <CheckIcon size={15} className="mt-[1px] shrink-0" />
                <div className="min-w-0 flex-1 break-words">
                  {t('exportDownloadedRow').replace('{file}', receipt.downloadName)}
                </div>
                {receipt.zip && (
                  <button
                    type="button"
                    data-testid="export-manifest-toggle"
                    onClick={() => setManifestOpen((openState) => !openState)}
                    className="shrink-0 cursor-pointer font-medium hover:underline"
                  >
                    {manifestOpen ? t('exportHideFiles') : t('exportViewFiles')}
                  </button>
                )}
              </div>
              {receipt.zip && manifestOpen && (
                <div
                  data-testid="export-manifest-list"
                  className="mt-[7px] ml-[21px] border-t border-[var(--color-export-receipt-border)] pt-[6px] text-[11.5px] leading-[1.75]"
                >
                  {receipt.files.map((file) => (
                    <div key={file.id} className="flex items-center justify-between gap-[8px]">
                      <span className="min-w-0 break-all font-mono">{file.name}</span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">
                        {formatCompactDuration(file.durationMs, lang)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Equal-width action footer */}
        <footer className="flex items-center gap-[9px] px-[14px] pt-[11px] pb-[14px]">
          {isExporting ? (
            <button
              type="button"
              data-testid="export-cancel-btn"
              onClick={handleCancel}
              className="inline-flex h-[35px] flex-1 min-w-0 cursor-pointer items-center justify-center gap-[6px] rounded-[6px] border border-border bg-[var(--color-export-capsule)] px-[8px] text-[13px] font-medium text-text-primary transition-colors hover:bg-[var(--color-export-capsule-hover)]"
            >
              <span>{t('cancel')}</span>
            </button>
          ) : hasMultipleTracks ? (
            <button
              type="button"
              data-testid="export-stems-toggle"
              aria-expanded={effectiveStemsOpen}
              onClick={() => {
                clearFeedback();
                setStemsOpen((openState) => !openState);
                setSettingsOpen(false);
              }}
              className="inline-flex h-[35px] flex-1 min-w-0 cursor-pointer items-center justify-center gap-[6px] rounded-[6px] border border-border bg-[var(--color-export-capsule)] px-[6px] text-[13px] font-medium text-text-primary transition-colors hover:bg-[var(--color-export-capsule-hover)]"
            >
              {effectiveStemsOpen
                ? <ArrowLeft size={15} className="shrink-0" />
                : <Layers size={15} className="shrink-0" />}
              <span className="truncate">
                {effectiveStemsOpen ? t('exportBackToSong') : t('exportDownloadStems')}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            data-testid="export-primary-btn"
            disabled={!activePlan || isExporting}
            title={activePlan?.downloadName ?? ''}
            onClick={() => void handleDownload()}
            className="inline-flex h-[35px] flex-1 min-w-0 cursor-pointer items-center justify-center gap-[6px] rounded-[6px] border border-brand-accent bg-brand-accent px-[6px] text-[13px] font-semibold text-on-accent transition-colors hover:border-brand-accent-hover hover:bg-brand-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isExporting
              ? <Loader2 size={15} className="shrink-0 animate-spin" />
              : (!effectiveStemsOpen || selectedCount > 0)
                ? <DownloadIcon size={16} className="shrink-0" />
                : null}
            <span className="truncate">{primaryLabel}</span>
          </button>
        </footer>
      </section>
    </>,
    document.body,
  );
}
