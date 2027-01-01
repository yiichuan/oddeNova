import { describe, expect, it } from 'vitest';
import {
  buildExportPlan,
  computeExportFrameCount,
  DEFAULT_EXPORT_FORMAT,
  DEFAULT_EXPORT_SAMPLE_RATE,
  evaluateExportState,
  formatCompactDuration,
  formatDrawerDuration,
  formatSampleRate,
  formatSecondsMs,
  resolveCardExportTitle,
  resolveInitialExportFilename,
  resolvePieceExportTiming,
  validateExportFilename,
} from '../export-v2';
import { formatPlaybackTime, getStrudelLoopDurationSeconds } from '../strudel-timing';
import { t } from '../i18n';
import { inspectExportTracks } from '../export-tracks';

const PIANO_15S = `setcps(1 / 3)
stack(
  /* @layer RH */
  note("<c4 d4 e4 f4 g4>").s("piano"),
  /* @layer LH */
  note("<c3 g2 a2 f2 g2>").s("piano")
)`;

const PIECE_55_385S = `setcpm(16.25)
stack(
  /* @layer RH */
  note("c4 d4 e4 f4").slow(15).s("piano"),
  /* @layer LH */
  note("c3 g2 a2 f2").slow(15).s("piano")
)`;

describe('export-v2 defaults, timing, and formatting', () => {
  it('defaults to WAV at 48 kHz', () => {
    expect(DEFAULT_EXPORT_FORMAT).toBe('wav');
    expect(DEFAULT_EXPORT_SAMPLE_RATE).toBe(48000);
    expect(formatSampleRate(48000)).toBe('48 kHz');
    expect(formatSampleRate(44100)).toBe('44.1 kHz');
  });

  it('resolves exact 15000 ms for a 15-second piece and exact 55385 ms for a 55.385-second piece', () => {
    const timing = resolvePieceExportTiming(PIANO_15S, 80);
    expect(timing.totalMs).toBe(15000);
    expect(timing.totalSeconds).toBe(15);
    expect(timing.totalCycles).toBe(5);

    const fractionalTiming = resolvePieceExportTiming(PIECE_55_385S, 120);
    expect(fractionalTiming.totalCycles).toBe(15);
    expect(fractionalTiming.totalMs).toBe(55385);
    expect(fractionalTiming.totalSeconds).toBeCloseTo(55.3846153846, 6);
    expect(formatPlaybackTime(getStrudelLoopDurationSeconds(PIECE_55_385S))).toBe('00:55');
    expect(formatDrawerDuration(fractionalTiming.totalSeconds * 1000, 'zh')).toBe('55 秒');
    expect(formatDrawerDuration(fractionalTiming.totalSeconds * 1000, 'en')).toBe('55s');
  });

  it('computes exact sample frame counts for whole-piece durations', () => {
    expect(computeExportFrameCount(0, 15000, 48000)).toBe(720000);
    expect(computeExportFrameCount(0, 10000, 44100)).toBe(441000);
    expect(computeExportFrameCount(0, 15375, 48000)).toBe(738000);
    expect(computeExportFrameCount(0, 55385, 48000)).toBe(2658480);
  });

  it('formats durations as whole seconds matching playback progress bar rounding without decimals', () => {
    // Low-level ms formatter still formats decimal milliseconds cleanly
    expect(formatSecondsMs(0)).toBe('0');
    expect(formatSecondsMs(15000)).toBe('15');
    expect(formatSecondsMs(15375)).toBe('15.375');
    expect(formatSecondsMs(50000)).toBe('50');

    // UI duration formatters drop fractional seconds and match formatPlaybackTime (Math.floor)
    expect(formatCompactDuration(15000, 'zh')).toBe('15 秒');
    expect(formatCompactDuration(15375, 'zh')).toBe('15 秒');
    expect(formatCompactDuration(55385, 'zh')).toBe('55 秒');
    expect(formatCompactDuration(15000, 'en')).toBe('15s');
    expect(formatCompactDuration(15375, 'en')).toBe('15s');
    expect(formatCompactDuration(55385, 'en')).toBe('55s');

    // Drawer / popover duration matches playback progress bar strictly across <1s, <60s, and >=60s boundaries
    expect(formatDrawerDuration(0, 'zh')).toBe('0 秒');
    expect(formatDrawerDuration(0, 'en')).toBe('0s');
    expect(formatDrawerDuration(400, 'zh')).toBe('0 秒');
    expect(formatDrawerDuration(400, 'en')).toBe('0s');
    expect(formatDrawerDuration(999, 'zh')).toBe('0 秒');
    expect(formatDrawerDuration(1000, 'zh')).toBe('1 秒');
    expect(formatDrawerDuration(1000, 'en')).toBe('1s');
    expect(formatDrawerDuration(-500, 'zh')).toBe('0 秒');
    expect(formatDrawerDuration(Number.NaN, 'en')).toBe('0s');
    expect(formatDrawerDuration(15000, 'zh')).toBe('15 秒');
    expect(formatDrawerDuration(15375, 'en')).toBe('15s');
    expect(formatDrawerDuration(55385, 'zh')).toBe('55 秒');
    expect(formatDrawerDuration(55385, 'en')).toBe('55s');
    expect(formatDrawerDuration(59999, 'zh')).toBe('59 秒');
    expect(formatDrawerDuration(59999.6, 'en')).toBe('59s');
    expect(formatDrawerDuration(60000, 'zh')).toBe('1 分');
    expect(formatDrawerDuration(60000, 'en')).toBe('1m');
    expect(formatDrawerDuration(60999, 'zh')).toBe('1 分');
    expect(formatDrawerDuration(60999, 'en')).toBe('1m');
    expect(formatDrawerDuration(80000, 'zh')).toBe('1 分 20 秒');
    expect(formatDrawerDuration(80000, 'en')).toBe('1m 20s');
    expect(formatDrawerDuration(80600, 'zh')).toBe('1 分 20 秒');
    expect(formatDrawerDuration(80999, 'en')).toBe('1m 20s');

    // Cross-check parity with formatPlaybackTime across key fractional durations
    for (const [sec, expectedBar, expectedZh, expectedEn] of [
      [0.4, '00:00', '0 秒', '0s'],
      [15.375, '00:15', '15 秒', '15s'],
      [55.3846153846, '00:55', '55 秒', '55s'],
      [59.9996, '00:59', '59 秒', '59s'],
      [60.999, '01:00', '1 分', '1m'],
      [80.6, '01:20', '1 分 20 秒', '1m 20s'],
      [125.999, '02:05', '2 分 5 秒', '2m 5s'],
    ] as const) {
      expect(formatPlaybackTime(sec)).toBe(expectedBar);
      expect(formatDrawerDuration(sec * 1000, 'zh')).toBe(expectedZh);
      expect(formatDrawerDuration(sec * 1000, 'en')).toBe(expectedEn);
    }
  });
});

describe('export-v2 filename and card title resolution', () => {
  it('prefers structured card score title over session title and ignores generic new-session titles', () => {
    expect(resolveCardExportTitle('初雨', '雨间翻页')).toBe('初雨');
    expect(resolveCardExportTitle('  ', '雨间翻页')).toBe('雨间翻页');
    expect(resolveCardExportTitle(undefined, t('newSessionTitle', 'zh'))).toBeUndefined();
    expect(resolveCardExportTitle(undefined, t('newSessionTitle', 'en'))).toBeUndefined();
  });

  it('prefills real session titles and falls back for blank/default session titles', () => {
    const titled = resolveInitialExportFilename('雨间翻页');
    expect(titled).toEqual({ initialName: '雨间翻页', workTitle: '雨间翻页', fallbackBase: '雨间翻页' });

    const generic = resolveInitialExportFilename('新会话', new Date(2026, 11, 30, 9, 5, 3));
    expect(generic.workTitle).toBeNull();
    expect(generic.initialName).toBe('oddeNova_20261230_090503');
  });

  it('strips typed extensions, flags illegal characters, and leaves original title untouched without extra rename notice', () => {
    expect(validateExportFilename('雨间翻页 · 旁白版', '雨间翻页', '雨间翻页', 'zh')).toEqual({
      base: '雨间翻页 · 旁白版',
    });
    expect(validateExportFilename('Morning sketch (v2)', 'Morning sketch', 'Morning sketch', 'en')).toEqual({
      base: 'Morning sketch (v2)',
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

describe('export-v2 whole-piece plan generation', () => {
  it('builds mix, single-stem direct audio, and multi-stem equal-length ZIP plans for full duration', () => {
    const trackAnalysis = inspectExportTracks(PIANO_15S);
    const singleEval = evaluateExportState({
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
    expect(singlePlan?.startMs).toBe(0);
    expect(singlePlan?.endMs).toBe(15000);
    expect(singlePlan?.stems).toEqual([{ name: 'RH', tracks: ['RH'], filename: '雨间翻页_RH' }]);

    const multiEval = evaluateExportState({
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
    expect(mixPlan?.startMs).toBe(0);
    expect(mixPlan?.endMs).toBe(15000);
    expect(zipPlan?.zip).toBe(true);
    expect(zipPlan?.downloadName).toBe('雨间翻页.zip');
    expect(zipPlan?.files.map((f) => f.name)).toEqual(['01_RH.m4a', '02_LH.m4a']);
    expect(zipPlan?.files.every((f) => f.durationMs === 15000 && f.preserveSilence)).toBe(true);

    // Fractional 55.385s piece preserves exact 55385ms in mix and stems export plans
    const fracTiming = resolvePieceExportTiming(PIECE_55_385S, 120);
    const fracAnalysis = inspectExportTracks(PIECE_55_385S);
    const fracEval = evaluateExportState({
      totalMs: fracTiming.totalMs,
      filenameInput: '雨间翻页',
      fallbackBase: '雨间翻页',
      workTitle: '雨间翻页',
      trackAnalysis: fracAnalysis,
      selectedTrackIds: ['RH', 'LH'],
      lang: 'zh',
    });
    const fracMixPlan = buildExportPlan('mix', fracEval, {
      format: 'wav',
      sampleRate: 48000,
      trackAnalysis: fracAnalysis,
    });
    expect(fracMixPlan?.endMs).toBe(55385);
    expect(fracMixPlan?.durationMs).toBe(55385);
  });

  it('blocks mix and stem plans when all tracks are muted (_$:)', () => {
    const allMuted = `setcps(0.5)\n_$: note("c4").s("piano")\n_$: note("c3").s("piano")`;
    const trackAnalysis = inspectExportTracks(allMuted);
    expect(trackAnalysis.mode).toBe('silent');
    const evaluation = evaluateExportState({
      totalMs: 4000,
      filenameInput: 'silent',
      fallbackBase: 'silent',
      workTitle: 'silent',
      trackAnalysis,
      selectedTrackIds: [],
      lang: 'en',
    });
    expect(evaluation.mixOK).toBe(false);
    expect(evaluation.stemOK).toBe(false);
    expect(buildExportPlan('mix', evaluation, { format: 'wav', sampleRate: 48000, trackAnalysis })).toBeNull();
  });
});
