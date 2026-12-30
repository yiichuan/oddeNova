import { describe, expect, it } from 'vitest';
import {
  buildExportPlan,
  buildWaveformRulerTicks,
  computeExportFrameCount,
  DEFAULT_EXPORT_FORMAT,
  DEFAULT_EXPORT_SAMPLE_RATE,
  displayTotalSeconds,
  evaluateExportState,
  extractPcmWaveformBars,
  formatDurationSeconds,
  formatSecondsMs,
  formatWholePieceDuration,
  formatWholeSeconds,
  isTrackEndInput,
  resolveInitialExportFilename,
  resolvePieceExportTiming,
  snapDragPositionMs,
  validateExportFilename,
  validateExportRange,
} from '../export-v2';
import { inspectExportTracks } from '../export-tracks';

const PIANO_15S = `setcps(1 / 3)
stack(
  /* @layer RH */
  note("<c4 d4 e4 f4 g4>").s("piano"),
  /* @layer LH */
  note("<c3 g2 a2 f2 g2>").s("piano")
)`;

describe('export-v2 defaults and timing', () => {
  it('defaults to WAV at 48 kHz', () => {
    expect(DEFAULT_EXPORT_FORMAT).toBe('wav');
    expect(DEFAULT_EXPORT_SAMPLE_RATE).toBe(48000);
  });

  it('resolves exact 15000 ms for a 15-second piece', () => {
    const timing = resolvePieceExportTiming(PIANO_15S, 80);
    expect(timing.totalMs).toBe(15000);
    expect(timing.totalCycles).toBe(5);
  });

  it('computes exact 480000 frames for 0–10 s at 48 kHz and exact frames for 3.333 s trims', () => {
    expect(computeExportFrameCount(0, 10000, 48000)).toBe(480000);
    expect(computeExportFrameCount(0, 10000, 44100)).toBe(441000);
    expect(computeExportFrameCount(3333, 10000, 48000)).toBe(320016);
  });

  it('formats whole-piece approximate durations, compact decimals, and whole-second ruler ticks cleanly', () => {
    expect(formatSecondsMs(0)).toBe('0');
    expect(formatSecondsMs(15000)).toBe('15');
    expect(formatSecondsMs(12500)).toBe('12.5');
    expect(formatSecondsMs(3333)).toBe('3.333');
    expect(formatWholeSeconds(70735)).toBe('71');
    expect(formatDurationSeconds(400)).toBe('1');
    expect(displayTotalSeconds(70735)).toBe(71);
    expect(displayTotalSeconds(400)).toBe(1);

    // Whole-piece summary formatting (exact seconds omit "约"/"~"; >= 60s uses min+sec)
    expect(formatWholePieceDuration(70735, 'zh')).toBe('约 1 分 11 秒');
    expect(formatWholePieceDuration(70735, 'en')).toBe('~1m 11s');
    expect(formatWholePieceDuration(80000, 'zh')).toBe('1 分 20 秒');
    expect(formatWholePieceDuration(80000, 'en')).toBe('1m 20s');
    expect(formatWholePieceDuration(60000, 'zh')).toBe('1 分');
    expect(formatWholePieceDuration(60000, 'en')).toBe('1m');
    expect(formatWholePieceDuration(15000, 'zh')).toBe('15 秒');
    expect(formatWholePieceDuration(15000, 'en')).toBe('15s');
    expect(formatWholePieceDuration(15400, 'zh')).toBe('约 15 秒');
    expect(formatWholePieceDuration(15400, 'en')).toBe('~15s');
    expect(formatWholePieceDuration(400, 'zh')).toBe('约 1 秒');
    expect(formatWholePieceDuration(400, 'en')).toBe('~1s');

    expect(isTrackEndInput('曲尾')).toBe(true);
    expect(isTrackEndInput('End')).toBe(true);
    expect(isTrackEndInput('end')).toBe(true);
    expect(isTrackEndInput('71')).toBe(false);

    expect(buildWaveformRulerTicks(80000)).toEqual([0, 20, 40, 60, 80]);
    expect(buildWaveformRulerTicks(70735)).toEqual([0, 18, 36, 53, 71]);
    expect(buildWaveformRulerTicks(15000)).toEqual([0, 4, 8, 11, 15]);
    expect(buildWaveformRulerTicks(3200)).toEqual([0, 1, 2, 3]);
    expect(buildWaveformRulerTicks(1500)).toEqual([0, 1, 2]);
    expect(buildWaveformRulerTicks(800)).toEqual([0, 1]);
    expect(buildWaveformRulerTicks(400)).toEqual([0, 1]);
    for (const ms of [400, 800, 1500, 3200, 15400, 15600, 70735, 80000]) {
      const ticks = buildWaveformRulerTicks(ms);
      expect(ticks.every((tick) => Number.isInteger(tick) && !Number.isNaN(tick))).toBe(true);
      for (let i = 1; i < ticks.length; i += 1) {
        expect(ticks[i]).toBeGreaterThan(ticks[i - 1]);
      }
    }
  });
});

describe('export-v2 filename validation', () => {
  it('prefills real session titles and falls back for blank/default session titles', () => {
    const titled = resolveInitialExportFilename('雨间翻页');
    expect(titled).toEqual({ initialName: '雨间翻页', workTitle: '雨间翻页', fallbackBase: '雨间翻页' });

    const generic = resolveInitialExportFilename('新会话', new Date(2026, 11, 30, 9, 5, 3));
    expect(generic.workTitle).toBeNull();
    expect(generic.initialName).toBe('oddeNova_20261230_090503');
  });

  it('strips typed extensions, flags illegal characters, and leaves original title untouched', () => {
    expect(validateExportFilename('雨间翻页 · 旁白版', '雨间翻页', '雨间翻页', 'zh')).toEqual({
      base: '雨间翻页 · 旁白版',
      info: '只更改下载文件名，作品名仍为《雨间翻页》。',
    });
    expect(validateExportFilename('雨间翻页.wav.zip', '雨间翻页', '雨间翻页', 'zh')).toEqual({
      base: '雨间翻页',
      info: '会按下载内容自动添加扩展名，作品名不变。',
    });
    expect(validateExportFilename('bad/name', '雨间翻页', '雨间翻页', 'zh').error).toBeTruthy();
    expect(validateExportFilename('bad:name', '雨间翻页', '雨间翻页', 'en').error).toBeTruthy();
    expect(validateExportFilename('trailing.', '雨间翻页', '雨间翻页', 'en').error).toBeTruthy();
    expect(validateExportFilename('.wav', '雨间翻页', '雨间翻页', 'en').error).toBeTruthy();
    expect(validateExportFilename('', '雨间翻页', '雨间翻页', 'zh')).toEqual({
      base: '雨间翻页',
      info: '未填写文件名，将使用《雨间翻页》的作品名。',
    });
  });
});

describe('export-v2 hybrid precision (whole-second drag, 0.1s fine-tune, 3-decimal input, true track end)', () => {
  it('accepts whole seconds, 1-decimal (12.5–27.5), and 3-decimal (3.333) inputs without rounding or trailing zeros', () => {
    const first10 = validateExportRange('0', '10', 15000, 'zh');
    expect(first10.valid).toBe(true);
    expect(first10.startMs).toBe(0);
    expect(first10.endMs).toBe(10000);
    expect(first10.endAtTrackEnd).toBe(false);
    expect(computeExportFrameCount(first10.startMs, first10.endMs, 48000)).toBe(480000);

    const halfSec = validateExportRange('12.5', '27.5', 70735, 'zh');
    expect(halfSec.valid).toBe(true);
    expect(halfSec.startMs).toBe(12500);
    expect(halfSec.endMs).toBe(27500);
    expect(halfSec.durationMs).toBe(15000);
    expect(formatSecondsMs(halfSec.startMs)).toBe('12.5');
    expect(formatSecondsMs(halfSec.endMs)).toBe('27.5');

    const threeDec = validateExportRange('3.333', '10', 15000, 'zh');
    expect(threeDec.valid).toBe(true);
    expect(threeDec.startMs).toBe(3333);
    expect(threeDec.endMs).toBe(10000);
    expect(threeDec.durationMs).toBe(6667);
    expect(formatSecondsMs(threeDec.startMs)).toBe('3.333');
    expect(computeExportFrameCount(threeDec.startMs, threeDec.endMs, 48000)).toBe(320016);
  });

  it('snaps drag to 1s by default, 0.1s when fine=true, and preserves exact track end at the right edge', () => {
    // Whole-second default drag
    expect(snapDragPositionMs({
      rawMs: 12420, edge: 'start', fine: false, totalMs: 70735, activeStartMs: 0, activeEndMs: 70735,
    })).toEqual({ ms: 12000, atTrackEnd: false });
    // 0.1s fine drag
    expect(snapDragPositionMs({
      rawMs: 12480, edge: 'start', fine: true, totalMs: 70735, activeStartMs: 0, activeEndMs: 70735,
    })).toEqual({ ms: 12500, atTrackEnd: false });
    expect(snapDragPositionMs({
      rawMs: 27460, edge: 'end', fine: true, totalMs: 70735, activeStartMs: 12500, activeEndMs: 70735,
    })).toEqual({ ms: 27500, atTrackEnd: false });
    // Right edge snaps cleanly to true track end (70735ms)
    expect(snapDragPositionMs({
      rawMs: 70700, edge: 'end', fine: false, totalMs: 70735, activeStartMs: 0, activeEndMs: 70000,
    })).toEqual({ ms: 70735, atTrackEnd: true });
    expect(snapDragPositionMs({
      rawMs: 70735, edge: 'end', fine: true, totalMs: 70735, activeStartMs: 0, activeEndMs: 70000,
    })).toEqual({ ms: 70735, atTrackEnd: true });
  });

  it('preserves exact true audio tail via 曲尾/End sentinel for non-integer and short durations', () => {
    for (const totalMs of [70735, 15400, 15600, 400, 800, 1500, 3200]) {
      const zhFull = validateExportRange('0', '曲尾', totalMs, 'zh');
      expect(zhFull.valid).toBe(true);
      expect(zhFull.whole).toBe(true);
      expect(zhFull.endAtTrackEnd).toBe(true);
      expect(zhFull.startMs).toBe(0);
      expect(zhFull.endMs).toBe(totalMs);
      expect(zhFull.durationMs).toBe(totalMs);

      const enFull = validateExportRange('0', 'End', totalMs, 'en');
      expect(enFull.valid).toBe(true);
      expect(enFull.endAtTrackEnd).toBe(true);
      expect(enFull.endMs).toBe(totalMs);
    }

    // Sub-second trim on 0.4s clip works cleanly via decimal input
    const sub = validateExportRange('0.1', '0.3', 400, 'zh');
    expect(sub.valid).toBe(true);
    expect(sub.startMs).toBe(100);
    expect(sub.endMs).toBe(300);
  });

  it('rejects >3 decimals, negative, out-of-bounds, inverted, empty, and non-numeric inputs', () => {
    expect(validateExportRange('1.2345', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('-0.5', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('0', '71', 70735, 'zh').valid).toBe(false);
    expect(validateExportRange('0', '18', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('10', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('12', '8', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('abc', '10', 15000, 'zh').valid).toBe(false);
  });
});

describe('export-v2 plan generation and PCM waveform extraction', () => {
  it('builds single-stem direct audio plan and multi-stem ZIP plan with shared exact trim range', () => {
    const trackAnalysis = inspectExportTracks(PIANO_15S);
    const singleEval = evaluateExportState({
      rawStart: '3.333',
      rawEnd: '10',
      totalMs: 15000,
      filenameInput: '雨间翻页',
      fallbackBase: '雨间翻页',
      workTitle: '雨间翻页',
      trackAnalysis,
      selectedTrackIds: ['RH'],
      lang: 'zh',
    });
    const singlePlan = buildExportPlan('stems', singleEval, {
      format: 'mp3',
      sampleRate: 44100,
      trackAnalysis,
    });
    expect(singlePlan?.zip).toBe(false);
    expect(singlePlan?.downloadName).toBe('雨间翻页_RH.mp3');
    expect(singlePlan?.startMs).toBe(3333);
    expect(singlePlan?.endMs).toBe(10000);
    expect(singlePlan?.stems).toEqual([{ name: 'RH', tracks: ['RH'], filename: '雨间翻页_RH' }]);

    const multiEval = evaluateExportState({
      rawStart: '3.333',
      rawEnd: '10',
      totalMs: 15000,
      filenameInput: '雨间翻页',
      fallbackBase: '雨间翻页',
      workTitle: '雨间翻页',
      trackAnalysis,
      selectedTrackIds: ['RH', 'LH'],
      lang: 'zh',
    });
    const mixPlan = buildExportPlan('mix', multiEval, {
      format: 'wav',
      sampleRate: 48000,
      trackAnalysis,
    });
    const zipPlan = buildExportPlan('stems', multiEval, {
      format: 'm4a',
      sampleRate: 48000,
      trackAnalysis,
    });
    expect(mixPlan?.downloadName).toBe('雨间翻页.wav');
    expect(mixPlan?.startMs).toBe(3333);
    expect(mixPlan?.endMs).toBe(10000);
    expect(zipPlan?.zip).toBe(true);
    expect(zipPlan?.downloadName).toBe('雨间翻页.zip');
    expect(zipPlan?.files.map((f) => f.name)).toEqual(['01_RH.m4a', '02_LH.m4a']);
    expect(zipPlan?.files.every((f) => f.durationMs === 6667 && f.preserveSilence)).toBe(true);
  });

  it('extracts normalized waveform peaks from real rendered PCM channels', () => {
    const sr = 48000;
    const len = sr * 10;
    const ch = new Float32Array(len);
    // Loud burst in the first half, quiet in the second half.
    for (let i = 0; i < sr * 5; i += 1) ch[i] = 0.8;
    for (let i = sr * 5; i < len; i += 1) ch[i] = 0.1;
    const bars = extractPcmWaveformBars([ch, ch], sr, 15000, 30);
    expect(bars).toHaveLength(30);
    expect(bars[2]).toBeGreaterThan(0.8);
    expect(bars[14]).toBeLessThan(0.4);
    // Unrendered tail (10s..15s) stays at quiet baseline.
    expect(bars[25]).toBe(0.08);
  });
});
