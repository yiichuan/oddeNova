// Pure domain logic for Export v2: filename validation, exact frame counts,
// whole-piece timing, chat-card title resolution, and export plan generation.

import { parseScore } from '../agent/parser';
import { getStrudelLoopCycles, getStrudelLoopDurationSeconds } from './strudel-timing';
import {
  orderedStemFilenames,
  sanitizeFilenameSegment,
  singleStemFilename,
  stripExportExtensions,
  type ExportStem,
  type ExportTrackAnalysis,
  type ExportTrackInfo,
} from './export-tracks';
import { isNewSessionTitle, isZh, t } from './i18n';

export type ExportFormat = 'wav' | 'mp3' | 'm4a';
export type ExportSampleRate = 44100 | 48000;

export const DEFAULT_EXPORT_FORMAT: ExportFormat = 'wav';
export const DEFAULT_EXPORT_SAMPLE_RATE: ExportSampleRate = 48000;
export const FALLBACK_EXPORT_CYCLES = 4;
const DEFAULT_CPS = 0.5;

export function formatSampleRate(rate: number): string {
  return rate === 44100 ? '44.1 kHz' : '48 kHz';
}

/**
 * Formats integer milliseconds as compact decimal seconds without trailing
 * zeros (e.g. `15000` -> `"15"`, `15375` -> `"15.375"`, `50000` -> `"50"`).
 */
export function formatSecondsMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const whole = Math.floor(safe / 1000);
  const frac = safe % 1000;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

/** Formats duration with unit for the compact desktop popover header and receipt manifest. */
export function formatCompactDuration(ms: number, lang?: string): string {
  const zhLang = lang ? lang === 'zh' : isZh();
  const value = formatSecondsMs(ms);
  return zhLang ? `${value} 秒` : `${value}s`;
}

/**
 * Formats duration for the mobile bottom sheet meta row: uses minutes + seconds
 * when >= 60s (e.g. `80000` -> `"1 分 20 秒"` / `"1m 20s"`), and exact compact
 * seconds below 60s (e.g. `15000` -> `"15 秒"` / `"15s"`, `15375` -> `"15.375 秒"`).
 */
export function formatDrawerDuration(ms: number, lang?: string): string {
  const zhLang = lang ? lang === 'zh' : isZh();
  const safe = Math.max(0, Math.round(ms));
  if (safe < 60000) return formatCompactDuration(safe, lang);
  const totalSec = Math.round(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (zhLang) {
    return secs === 0 ? `${mins} 分` : `${mins} 分 ${secs} 秒`;
  }
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

export function defaultTimestampFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `oddeNova_${date}_${time}`;
}

/**
 * Resolves the song title for a chat music/revision card: prefers the card's
 * structured score title (`scoreSource.header.T`) when present, otherwise falls
 * back to the session title.
 */
export function resolveCardExportTitle(
  scoreTitle?: string | null,
  sessionTitle?: string | null,
): string | undefined {
  const cardTitle = scoreTitle?.trim();
  if (cardTitle && !isNewSessionTitle(cardTitle)) return cardTitle;
  const fallback = sessionTitle?.trim();
  if (fallback && !isNewSessionTitle(fallback)) return fallback;
  return undefined;
}

/**
 * Returns the initial prefilled filename for the export popover.
 * Prefills the current work's title when it is a real title, sanitized for OS
 * filenames; otherwise falls back to a timestamped default.
 */
export function resolveInitialExportFilename(sessionTitle?: string, now = new Date()): {
  initialName: string;
  workTitle: string | null;
  fallbackBase: string;
} {
  const trimmed = sessionTitle?.trim() ?? '';
  if (trimmed && !isNewSessionTitle(trimmed)) {
    const clean = sanitizeFilenameSegment(stripExportExtensions(trimmed));
    if (clean) {
      return { initialName: clean, workTitle: trimmed, fallbackBase: clean };
    }
  }
  const fallback = defaultTimestampFilename(now);
  return { initialName: fallback, workTitle: null, fallbackBase: fallback };
}

export interface PieceExportTiming {
  totalMs: number;
  totalCycles: number;
  cps: number;
}

/**
 * Reads the whole-piece duration in exact integer milliseconds from code
 * (matching the transport bar's loop duration estimate).
 */
export function resolvePieceExportTiming(code: string, bpm: number): PieceExportTiming {
  const trimmed = code.trim();
  const parsedCps = trimmed ? parseScore(trimmed).cps : null;
  const fallbackCps = bpm > 0 ? bpm / 240 : DEFAULT_CPS;
  const cps = parsedCps != null && parsedCps > 0 ? parsedCps : fallbackCps;
  if (!trimmed) {
    const totalCycles = FALLBACK_EXPORT_CYCLES;
    return { totalMs: Math.max(1000, Math.round((totalCycles / cps) * 1000)), totalCycles, cps };
  }
  const loopCycles = getStrudelLoopCycles(trimmed);
  const loopSeconds = getStrudelLoopDurationSeconds(trimmed);
  if (loopCycles > 0 && loopSeconds > 0) {
    return {
      totalMs: Math.max(1, Math.round(loopSeconds * 1000)),
      totalCycles: loopCycles,
      cps: loopCycles / loopSeconds,
    };
  }
  const totalCycles = FALLBACK_EXPORT_CYCLES;
  return { totalMs: Math.max(1000, Math.round((totalCycles / cps) * 1000)), totalCycles, cps };
}

export interface FilenameValidationResult {
  base?: string;
  info?: string;
  error?: string;
}

export function validateExportFilename(
  text: string,
  fallbackBase: string,
  workTitle: string | null,
  lang?: string,
): FilenameValidationResult {
  const zhLang = lang ? lang === 'zh' : isZh();
  const typed = text.trim();
  const clean = stripExportExtensions(typed);

  if (!typed) {
    const info = workTitle
      ? t('exportFilenameEmptyUsesWork', zhLang ? 'zh' : 'en').replace('{title}', workTitle)
      : t('exportFilenameEmptyUsesDefault', zhLang ? 'zh' : 'en').replace('{name}', fallbackBase);
    return { base: fallbackBase, info };
  }
  if (!clean || /^\.+$/.test(clean)) {
    return { error: t('exportFilenameMissingBeforeExt', zhLang ? 'zh' : 'en') };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\u0000-\u001F]/.test(clean)) {
    return { error: t('exportFilenameIllegalChars', zhLang ? 'zh' : 'en') };
  }
  if (clean.endsWith('.')) {
    return { error: t('exportFilenameTrailingDot', zhLang ? 'zh' : 'en') };
  }
  if (clean !== typed) {
    return { base: clean, info: t('exportFilenameExtAutoHint', zhLang ? 'zh' : 'en') };
  }
  if (clean !== fallbackBase) {
    const info = workTitle
      ? t('exportFilenameOnlyAffectsDownloadWithTitle', zhLang ? 'zh' : 'en').replace('{title}', workTitle)
      : t('exportFilenameOnlyAffectsDownload', zhLang ? 'zh' : 'en');
    return { base: clean, info };
  }
  return { base: clean };
}

/**
 * Exact PCM sample frame count for an offline export window.
 * For example: `0` to `10000` ms at `48000` Hz yields `480000` frames exactly.
 */
export function computeExportFrameCount(startMs: number, endMs: number, sampleRate: number): number {
  const durationMs = Math.max(0, endMs - startMs);
  return Math.max(1, Math.round((durationMs * sampleRate) / 1000));
}

export interface ExportReceiptFile {
  id: string;
  name: string;
  durationMs: number;
  preserveSilence: boolean;
}

export interface ExportPlan {
  kind: 'mix' | 'stems';
  downloadName: string;
  baseName: string;
  zip: boolean;
  format: ExportFormat;
  sampleRate: ExportSampleRate;
  startMs: number;
  endMs: number;
  durationMs: number;
  stems?: ExportStem[];
  activeTracks?: string[];
  files: ExportReceiptFile[];
}

export interface ExportEvaluation {
  durationMs: number;
  filename: FilenameValidationResult;
  available: ExportTrackInfo[];
  selected: ExportTrackInfo[];
  valid: boolean;
  mixOK: boolean;
  stemOK: boolean;
}

export function evaluateExportState(params: {
  totalMs: number;
  filenameInput: string;
  fallbackBase: string;
  workTitle: string | null;
  trackAnalysis: ExportTrackAnalysis;
  selectedTrackIds: readonly string[];
  lang?: string;
}): ExportEvaluation {
  const filename = validateExportFilename(params.filenameInput, params.fallbackBase, params.workTitle, params.lang);
  const available = params.trackAnalysis.available;
  const selectedSet = new Set(params.selectedTrackIds);
  const selected = available.filter(track => selectedSet.has(track.id));
  const durationMs = Math.max(1, Math.round(params.totalMs));
  const valid = !filename.error && params.trackAnalysis.mode !== 'silent';
  return {
    durationMs,
    filename,
    available,
    selected,
    valid,
    mixOK: valid,
    stemOK: valid && selected.length > 0,
  };
}

export function buildExportPlan(
  kind: 'mix' | 'stems',
  evaluation: ExportEvaluation,
  options: {
    format: ExportFormat;
    sampleRate: ExportSampleRate;
    trackAnalysis: ExportTrackAnalysis;
  },
): ExportPlan | null {
  if (kind === 'mix' ? !evaluation.mixOK : !evaluation.stemOK) return null;
  const baseName = evaluation.filename.base;
  if (!baseName) return null;
  const { format, sampleRate, trackAnalysis } = options;
  const startMs = 0;
  const endMs = evaluation.durationMs;
  const durationMs = evaluation.durationMs;

  if (kind === 'mix') {
    const downloadName = `${baseName}.${format}`;
    // When external solo/mute overrides restrict which tracks are active
    // beyond what `_$:` already expresses in code, pass activeTracks so
    // offline mix renders the exact same active subset.
    const needsActiveSubset = trackAnalysis.mode === 'solo' || trackAnalysis.mode === 'muted';
    const activeTracks = needsActiveSubset ? evaluation.available.map(track => track.name) : undefined;
    return {
      kind,
      downloadName,
      baseName,
      zip: false,
      format,
      sampleRate,
      startMs,
      endMs,
      durationMs,
      ...(activeTracks && { activeTracks }),
      files: [{ id: 'mix', name: downloadName, durationMs, preserveSilence: false }],
    };
  }

  const chosen = evaluation.selected;
  const zip = chosen.length > 1;
  if (!zip) {
    const only = chosen[0];
    const stemBase = singleStemFilename(baseName, only.name);
    const downloadName = `${stemBase}.${format}`;
    return {
      kind,
      downloadName,
      baseName,
      zip: false,
      format,
      sampleRate,
      startMs,
      endMs,
      durationMs,
      stems: [{ name: only.name, tracks: [only.name], filename: stemBase }],
      files: [{ id: only.id, name: downloadName, durationMs, preserveSilence: true }],
    };
  }

  const entryBases = orderedStemFilenames(chosen);
  const stems: ExportStem[] = chosen.map((track, i) => ({
    name: track.name,
    tracks: [track.name],
    filename: entryBases[i],
  }));
  return {
    kind,
    downloadName: `${baseName}.zip`,
    baseName,
    zip: true,
    format,
    sampleRate,
    startMs,
    endMs,
    durationMs,
    stems,
    files: chosen.map((track, i) => ({
      id: track.id,
      name: `${entryBases[i]}.${format}`,
      durationMs,
      preserveSilence: true,
    })),
  };
}
