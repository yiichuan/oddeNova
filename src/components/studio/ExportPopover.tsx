import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Layers, Loader2 } from 'lucide-react';
import type { ChatMessage } from '../../hooks/useChat';
import type { ExportParams } from '../../hooks/useExportPopoverController';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isZh, t } from '../../lib/i18n';
import { inspectExportTracks } from '../../lib/export-tracks';
import {
  buildExportPlan,
  DEFAULT_EXPORT_FORMAT,
  DEFAULT_EXPORT_SAMPLE_RATE,
  evaluateExportState,
  formatCompactDuration,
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
  caretSide: 'bottom' | 'top' | null;
  caretLeft: number;
}

const POPOVER_MARGIN = 12;
const CARET_GAP = 10;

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
  const filenameInputRef = useRef<HTMLInputElement | null>(null);
  const [prevOpenKey, setPrevOpenKey] = useState<string>('');
  const [prevTrackSignature, setPrevTrackSignature] = useState(availableKey);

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
    } else {
      setTitleForm((current) => ({
        ...current,
        generateTitleState: 'idle',
        activeGenerateTitleRequest: null,
      }));
      setPendingKind(null);
      setNameFocused(false);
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

  // If the piece becomes single-track or silent while stems view is open, fall back cleanly.
  const effectiveStemsOpen = stemsOpen && hasMultipleTracks;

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
    if (!open || typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popEl = popoverRef.current;
    const popW = popEl?.offsetWidth || Math.min(304, vw - 24);
    const popH = popEl?.offsetHeight || 110;
    const narrow = isMobile || vw < 820;

    if (narrow) {
      const left = Math.max(POPOVER_MARGIN, Math.round((vw - popW) / 2));
      const top = Math.max(POPOVER_MARGIN, Math.round(vh - popH - 16));
      setComputedPos({ left, top, caretSide: null, caretLeft: 0 });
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
          const top = Math.max(POPOVER_MARGIN, Math.round(rect.top - CARET_GAP - popH));
          setComputedPos({ left, top, caretSide: 'bottom', caretLeft });
        } else {
          const top = Math.min(vh - popH - POPOVER_MARGIN, Math.round(rect.bottom + CARET_GAP));
          setComputedPos({ left, top: Math.max(POPOVER_MARGIN, top), caretSide: 'top', caretLeft });
        }
        return;
      }
    }

    if (anchorPosition) {
      setComputedPos({
        left: anchorPosition.left,
        right: anchorPosition.right,
        top: anchorPosition.top,
        bottom: anchorPosition.bottom,
        caretSide: null,
        caretLeft: 0,
      });
      return;
    }

    // Fallback: top-right anchored cleanly.
    setComputedPos({
      right: 16,
      top: placement === 'above' ? Math.max(POPOVER_MARGIN, vh - popH - 64) : 48,
      caretSide: null,
      caretLeft: 0,
    });
  }, [open, isMobile, anchorElement, anchorPosition, placement]);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
  }, [open, reposition, settingsOpen, advancedOpen, effectiveStemsOpen, receipt, manifestOpen, evaluation.filename.error]);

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

  if (!open || typeof document === 'undefined') return null;

  const isGeneratingTitle = titleForm.generateTitleState === 'loading';
  const isRenamed = titleForm.filename.trim() !== '' && titleForm.filename.trim() !== titleForm.fallbackBase;
  const availableCount = evaluation.available.length;
  const selectedCount = evaluation.selected.length;
  const allSelected = availableCount > 0 && selectedCount === availableCount;
  const durationText = formatCompactDuration(timing.totalMs, lang);
  const formatUpper = format.toUpperCase();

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
    width: 'min(304px, calc(100vw - 24px))',
    maxHeight: 'calc(100dvh - 32px)',
    ...(computedPos?.left !== undefined ? { left: `${computedPos.left}px` } : {}),
    ...(computedPos?.right !== undefined ? { right: `${computedPos.right}px` } : {}),
    ...(computedPos?.top !== undefined ? { top: `${computedPos.top}px` } : {}),
    ...(computedPos?.bottom !== undefined ? { bottom: `${computedPos.bottom}px` } : {}),
  };

  const actionHeightClass = isMobile ? 'h-[38px] text-[13px]' : 'h-[33px] text-[12px]';
  const showNameHint = Boolean(
    evaluation.filename.error
    || titleForm.generateTitleState === 'error'
    || (isRenamed && !isExporting),
  );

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
        className="fixed z-50 flex flex-col rounded-[9px] border border-border bg-popover-surface text-[12px] text-text-primary shadow-menu-overlay"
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
        <div className="min-h-0 overflow-y-auto px-[12px] pt-[11px]">
          {/* Row 1: Editable song name + sparkle + duration + format dropdown + close */}
          <div className="flex items-center gap-[6px]">
            <div className="flex min-w-0 flex-1 items-center gap-[5px]">
              <div
                className={`flex min-w-0 items-center ${
                  nameFocused ? 'flex-1' : 'flex-[0_1_auto]'
                }`}
              >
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
                  title={t('exportRenameHint')}
                  onFocus={() => setNameFocused(true)}
                  onBlur={() => setNameFocused(false)}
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
                  className={`h-[29px] min-w-[2.5ch] max-w-[calc(100%-24px)] flex-1 truncate border-b bg-transparent px-[1px] text-[15px] font-semibold leading-[28px] tracking-[0.01em] text-text-primary outline-none transition-colors placeholder:text-text-muted disabled:opacity-50 ${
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

              <span
                data-testid="export-duration"
                className={`shrink-0 whitespace-nowrap text-[12px] tabular-nums text-text-muted ${
                  nameFocused ? 'max-[310px]:hidden' : ''
                }`}
              >
                {durationText}
              </span>

              <button
                type="button"
                data-testid="export-format-toggle"
                aria-expanded={settingsOpen}
                aria-controls={prefsPaneId}
                title={t('exportSelectFormat')}
                disabled={isExporting}
                onClick={() => setSettingsOpen((openState) => !openState)}
                className={`ml-auto inline-flex h-[28px] shrink-0 cursor-pointer items-center gap-[4px] rounded-[5px] pr-[7px] pl-[9px] text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  settingsOpen
                    ? 'bg-[var(--color-export-pill-active-bg)] text-brand-accent'
                    : 'bg-[var(--color-export-pill)] text-text-secondary hover:bg-[var(--color-export-pill-active-bg)] hover:text-brand-accent'
                }`}
              >
                <span>{formatUpper}</span>
                {settingsOpen ? <ChevronUpIcon size={13} /> : <ChevronDownIcon size={13} />}
              </button>
            </div>

            <button
              type="button"
              data-testid="export-close"
              onClick={onClose}
              aria-label={t('exportCloseDialog')}
              title={t('close')}
              className="-mr-[4px] -ml-[1px] inline-flex h-[28px] w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-text-muted transition-colors hover:bg-surface-hover hover:text-text-primary"
            >
              <XIcon size={17} />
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
                <>
                  <button
                    type="button"
                    data-testid="export-reset-name"
                    onClick={handleResetFilename}
                    className="cursor-pointer font-medium text-brand-accent hover:underline"
                  >
                    {t('exportResetName')}
                  </button>
                  {evaluation.filename.info && (
                    <span className="min-w-0 truncate">{evaluation.filename.info}</span>
                  )}
                </>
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

        {/* Row 2: Compact action footer */}
        <footer className="flex items-center gap-[8px] px-[12px] pt-[10px] pb-[12px]">
          {isExporting ? (
            <button
              type="button"
              data-testid="export-cancel-btn"
              onClick={handleCancel}
              className={`inline-flex flex-1 min-w-0 cursor-pointer items-center justify-center gap-[6px] rounded-[6px] border border-border bg-[var(--color-export-capsule)] px-[8px] font-medium text-text-primary transition-colors hover:bg-[var(--color-export-capsule-hover)] ${actionHeightClass}`}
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
              className={`inline-flex flex-1 min-w-0 cursor-pointer items-center justify-center gap-[6px] rounded-[6px] border border-border bg-[var(--color-export-capsule)] px-[6px] font-medium text-text-primary transition-colors hover:bg-[var(--color-export-capsule-hover)] ${actionHeightClass}`}
            >
              {effectiveStemsOpen
                ? <ArrowLeft size={14} className="shrink-0" />
                : <Layers size={14} className="shrink-0" />}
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
            className={`inline-flex flex-1 min-w-0 cursor-pointer items-center justify-center gap-[6px] rounded-[6px] border border-brand-accent bg-brand-accent px-[6px] font-semibold text-on-accent transition-colors hover:border-brand-accent-hover hover:bg-brand-accent-hover disabled:cursor-not-allowed disabled:opacity-45 ${actionHeightClass}`}
          >
            {isExporting
              ? <Loader2 size={14} className="shrink-0 animate-spin" />
              : (!effectiveStemsOpen || selectedCount > 0)
                ? <DownloadIcon size={15} className="shrink-0" />
                : null}
            <span className="truncate">{primaryLabel}</span>
          </button>
        </footer>
      </section>
    </>,
    document.body,
  );
}
