import { describe, expect, it } from 'vitest';
import {
  buildExportPlan,
  computeExportFrameCount,
  DEFAULT_EXPORT_FORMAT,
  DEFAULT_EXPORT_SAMPLE_RATE,
  evaluateExportState,
  extractPcmWaveformBars,
  formatSecondsMs,
  resolveInitialExportFilename,
  resolvePieceExportTiming,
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

  it('formats milliseconds cleanly without trailing decimal zeros', () => {
    expect(formatSecondsMs(0)).toBe('0');
    expect(formatSecondsMs(15000)).toBe('15');
    expect(formatSecondsMs(3333)).toBe('3.333');
    expect(formatSecondsMs(1250)).toBe('1.25');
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

describe('export-v2 millisecond range validation', () => {
  it('preserves exact millisecond precision including 3.333', () => {
    const res = validateExportRange('3.333', '10.375', 15000, 'zh');
    expect(res.valid).toBe(true);
    expect(res.startMs).toBe(3333);
    expect(res.endMs).toBe(10375);
    expect(res.durationMs).toBe(7042);
    expect(res.whole).toBe(false);
  });

  it('rejects negative, exceeding duration, inverted, empty, non-numeric, and >3 decimal inputs', () => {
    expect(validateExportRange('-0.5', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('0', '18.000', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('10', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('12', '8', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('abc', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('1.2345', '10', 15000, 'zh').valid).toBe(false);
  });
});

describe('export-v2 plan generation and PCM waveform extraction', () => {
  it('builds single-stem direct audio plan and multi-stem ZIP plan with shared trim range', () => {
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
