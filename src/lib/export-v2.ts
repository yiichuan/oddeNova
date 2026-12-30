// Pure domain logic for Export v2: filename validation, millisecond range
// validation, exact frame counts, export plan generation, and waveform bars.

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
 * Formats integer milliseconds as compact decimal seconds without rounding
 * loss (e.g. `15000` -> `"15"`, `3333` -> `"3.333"`, `1250` -> `"1.25"`).
 */
export function formatSecondsMs(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const whole = Math.floor(safe / 1000);
  const frac = safe % 1000;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

export function defaultTimestampFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `oddeNova_${date}_${time}`;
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
 * Exact decimal-to-integer-milliseconds parser without float rounding drift.
 * Accepts non-negative decimal strings with at most 3 fractional digits.
 */
function parseDecimalSecondsToMs(trimmed: string): number {
  const [intPart = '0', fracPart = ''] = trimmed.split('.');
  const whole = intPart ? Number(intPart) : 0;
  const frac = fracPart ? Number(fracPart.padEnd(3, '0')) : 0;
  return whole * 1000 + frac;
}

export interface RangeValidationResult {
  valid: boolean;
  startMs: number;
  endMs: number;
  durationMs: number;
  whole: boolean;
  issue: string;
  badField: '' | 'start' | 'end';
  incomplete: boolean;
}

export function validateExportRange(
  rawStart: string,
  rawEnd: string,
  totalMs: number,
  lang?: string,
): RangeValidationResult {
  const resolvedLang = lang ?? (isZh() ? 'zh' : 'en');
  let issue = '';
  let badField: '' | 'start' | 'end' = '';
  let incomplete = false;
  let startMs = 0;
  let endMs = totalMs;

  const fields: readonly ['start' | 'end', string, string][] = [
    ['start', t('exportRangeStartLabel', resolvedLang), rawStart],
    ['end', t('exportRangeEndLabel', resolvedLang), rawEnd],
  ];

  for (const [key, label, raw] of fields) {
    const trimmed = raw.trim();
    if (!trimmed) {
      issue = t('exportRangeEmpty', resolvedLang).replace('{field}', label);
      incomplete = true;
    } else if (/^\d*\.$/.test(trimmed)) {
      issue = t('exportRangeIncompleteDecimal', resolvedLang);
      incomplete = true;
    } else if (/^-[\d.]*$/.test(trimmed)) {
      issue = t('exportRangeNegative', resolvedLang).replace('{field}', label);
    } else if (!/^(?:\d+(?:\.\d{1,3})?|\.\d{1,3})$/.test(trimmed)) {
      issue = t('exportRangeInvalidNumber', resolvedLang).replace('{field}', label);
    } else {
      const ms = parseDecimalSecondsToMs(trimmed);
      if (ms > totalMs) {
        issue = t('exportRangeExceedsDuration', resolvedLang)
          .replace('{field}', label)
          .replace('{max}', formatSecondsMs(totalMs));
      } else if (key === 'start') {
        startMs = ms;
      } else {
        endMs = ms;
      }
    }
    if (issue) {
      badField = key;
      break;
    }
  }

  if (!issue && startMs >= endMs) {
    issue = t('exportRangeEndBeforeStart', resolvedLang);
    badField = 'end';
  }

  const valid = !issue;
  return {
    valid,
    startMs,
    endMs,
    durationMs: valid ? endMs - startMs : 0,
    whole: valid && startMs === 0 && endMs === totalMs,
    issue,
    badField,
    incomplete,
  };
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
  whole: boolean;
  stems?: ExportStem[];
  activeTracks?: string[];
  files: ExportReceiptFile[];
}

export interface ExportEvaluation {
  range: RangeValidationResult;
  filename: FilenameValidationResult;
  available: ExportTrackInfo[];
  selected: ExportTrackInfo[];
  valid: boolean;
  mixOK: boolean;
  stemOK: boolean;
}

export function evaluateExportState(params: {
  rawStart: string;
  rawEnd: string;
  totalMs: number;
  filenameInput: string;
  fallbackBase: string;
  workTitle: string | null;
  trackAnalysis: ExportTrackAnalysis;
  selectedTrackIds: readonly string[];
  lang?: string;
}): ExportEvaluation {
  const range = validateExportRange(params.rawStart, params.rawEnd, params.totalMs, params.lang);
  const filename = validateExportFilename(params.filenameInput, params.fallbackBase, params.workTitle, params.lang);
  const available = params.trackAnalysis.available;
  const selectedSet = new Set(params.selectedTrackIds);
  const selected = available.filter(track => selectedSet.has(track.id));
  const valid = range.valid && !filename.error && params.trackAnalysis.mode !== 'silent';
  return {
    range,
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
  const { startMs, endMs, durationMs, whole } = evaluation.range;

  if (kind === 'mix') {
    const downloadName = `${baseName}.${format}`;
    // When external solo/mute overrides restrict which tracks are active
    // beyond what `_$:` already expresses in code, pass activeTracks so
    // offline mix and range preview render the exact same active subset.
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
      whole,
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
      whole,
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
    whole,
    stems,
    files: chosen.map((track, i) => ({
      id: track.id,
      name: `${entryBases[i]}.${format}`,
      durationMs,
      preserveSilence: true,
    })),
  };
}

/**
 * Computes normalized waveform bar heights (`0.06..0.96`) directly from real
 * rendered PCM channels covering `[0, renderedEndMs]` within a piece of length
 * `totalMs`. Bars past `renderedEndMs` stay at a quiet baseline until rendered.
 */
export function extractPcmWaveformBars(
  fullChannels: readonly Float32Array[],
  sampleRate: number,
  totalMs: number,
  barCount = 96,
): number[] {
  if (barCount <= 0) return [];
  const totalFrames = Math.max(1, Math.round((Math.max(1, totalMs) * sampleRate) / 1000));
  const renderedFrames = fullChannels[0]?.length ?? 0;
  if (renderedFrames === 0) return Array.from({ length: barCount }, () => 0.08);

  const peaks = new Float64Array(barCount);
  let maxPeak = 0;
  for (let bar = 0; bar < barCount; bar += 1) {
    const startFrame = Math.floor((bar / barCount) * totalFrames);
    const endFrame = Math.min(renderedFrames, Math.max(startFrame + 1, Math.floor(((bar + 1) / barCount) * totalFrames)));
    if (startFrame >= renderedFrames) continue;
    let peak = 0;
    const span = endFrame - startFrame;
    // Stride large windows so waveform extraction stays instant even for long pieces.
    const step = Math.max(1, Math.floor(span / 256));
    for (let ch = 0; ch < fullChannels.length; ch += 1) {
      const data = fullChannels[ch];
      for (let i = startFrame; i < endFrame; i += step) {
        const amp = Math.abs(data[i]);
        if (amp > peak) peak = amp;
      }
    }
    peaks[bar] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  if (maxPeak <= 1e-6) {
    return Array.from({ length: barCount }, () => 0.08);
  }
  return Array.from(peaks, (peak, bar) => {
    const startFrame = Math.floor((bar / barCount) * totalFrames);
    if (startFrame >= renderedFrames) return 0.08;
    if (peak <= 1e-6) return 0.06;
    const normalized = Math.pow(peak / maxPeak, 0.78);
    return Math.max(0.08, Math.min(0.96, 0.08 + normalized * 0.88));
  });
}

/**
 * Computes normalized waveform bar heights (`0.08..0.96`) across the whole
 * piece from queried layer events, falling back to a subtle deterministic
 * contour when the engine has not evaluated events yet.
 */
export function computeWaveformBars(
  events: ReadonlyMap<string, readonly { begin: number; end: number }[]> | null,
  totalCycles: number,
  barCount = 96,
): number[] {
  if (barCount <= 0) return [];
  if (events && totalCycles > 0) {
    const energy = new Float64Array(barCount);
    let maxEnergy = 0;
    for (const layerEvents of events.values()) {
      for (const ev of layerEvents) {
        const begin = Math.max(0, Math.min(totalCycles, ev.begin));
        const end = Math.max(begin, Math.min(totalCycles, ev.end));
        const startBin = Math.min(barCount - 1, Math.floor((begin / totalCycles) * barCount));
        const endBin = Math.min(barCount - 1, Math.floor((end / totalCycles) * barCount));
        energy[startBin] += 1.0;
        for (let bin = startBin + 1; bin <= endBin; bin += 1) {
          const decay = Math.exp(-0.55 * (bin - startBin));
          energy[bin] += 0.45 * decay;
        }
      }
    }
    for (let i = 0; i < barCount; i += 1) {
      if (energy[i] > maxEnergy) maxEnergy = energy[i];
    }
    if (maxEnergy > 0) {
      return Array.from(energy, (val) => {
        if (val <= 0) return 0.08;
        const normalized = Math.pow(val / maxEnergy, 0.72);
        return Math.max(0.12, Math.min(0.96, 0.1 + normalized * 0.86));
      });
    }
  }

  // Deterministic neutral contour when no pattern events are available yet.
  let seed = 7;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return Array.from({ length: barCount }, (_, i) => {
    const x = (i + 0.5) / barCount;
    const phrase = Math.sin(Math.PI * ((x * 4) % 1));
    const envelope = Math.min(1, x * 12, (1 - x) * 12);
    const val = (0.18 + 0.45 * phrase + 0.25 * nextRand()) * (0.45 + 0.55 * envelope);
    return Math.max(0.08, Math.min(0.92, val));
  });
}
