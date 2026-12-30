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
  formatWholeSeconds,
  resolveInitialExportFilename,
  resolvePieceExportTiming,
  resolveWholeSecondEndMs,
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

  it('formats whole seconds and ruler ticks cleanly for long, non-integer, and short durations', () => {
    expect(formatSecondsMs(0)).toBe('0');
    expect(formatSecondsMs(15000)).toBe('15');
    expect(formatWholeSeconds(70735)).toBe('71');
    expect(formatWholeSeconds(15400)).toBe('15');
    expect(formatWholeSeconds(15600)).toBe('16');
    expect(formatDurationSeconds(400)).toBe('1');
    expect(displayTotalSeconds(70735)).toBe(71);
    expect(displayTotalSeconds(15400)).toBe(15);
    expect(displayTotalSeconds(15600)).toBe(16);
    expect(displayTotalSeconds(400)).toBe(1);
    expect(displayTotalSeconds(800)).toBe(1);
    expect(displayTotalSeconds(1500)).toBe(2);
    expect(displayTotalSeconds(3200)).toBe(3);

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

describe('export-v2 whole-second range validation and true tail preservation', () => {
  it('accepts whole seconds for interior cuts and preserves exact millisecond frame alignment', () => {
    const res = validateExportRange('0', '10', 15000, 'zh');
    expect(res.valid).toBe(true);
    expect(res.startSec).toBe(0);
    expect(res.endSec).toBe(10);
    expect(res.displayDurationSec).toBe(10);
    expect(res.startMs).toBe(0);
    expect(res.endMs).toBe(10000);
    expect(res.durationMs).toBe(10000);
    expect(res.whole).toBe(false);
    expect(computeExportFrameCount(res.startMs, res.endMs, 48000)).toBe(480000);

    const mid = validateExportRange('3', '10', 15000, 'zh');
    expect(mid.valid).toBe(true);
    expect(mid.startMs).toBe(3000);
    expect(mid.endMs).toBe(10000);
    expect(mid.durationMs).toBe(7000);
    expect(mid.displayDurationSec).toBe(7);
  });

  it('preserves exact true audio tail for non-integer durations without truncating or padding silence', () => {
    // 70.735s displays as 71s; end=71 MUST resolve to exact 70735ms (never 71000ms)
    const full71 = validateExportRange('0', '71', 70735, 'zh');
    expect(full71.valid).toBe(true);
    expect(full71.whole).toBe(true);
    expect(full71.startMs).toBe(0);
    expect(full71.endMs).toBe(70735);
    expect(full71.durationMs).toBe(70735);
    expect(full71.displayDurationSec).toBe(71);

    const tail71 = validateExportRange('10', '71', 70735, 'zh');
    expect(tail71.valid).toBe(true);
    expect(tail71.whole).toBe(false);
    expect(tail71.startMs).toBe(10000);
    expect(tail71.endMs).toBe(70735);
    expect(tail71.durationMs).toBe(60735);
    expect(resolveWholeSecondEndMs(70, 70735)).toBe(70000);
    expect(resolveWholeSecondEndMs(71, 70735)).toBe(70735);

    // 15.4s displays as 15s; end=15 MUST preserve the trailing 400ms (15400ms, never truncated to 15000ms)
    const full154 = validateExportRange('0', '15', 15400, 'zh');
    expect(full154.valid).toBe(true);
    expect(full154.whole).toBe(true);
    expect(full154.endMs).toBe(15400);
    const tail154 = validateExportRange('14', '15', 15400, 'zh');
    expect(tail154.valid).toBe(true);
    expect(tail154.startMs).toBe(14000);
    expect(tail154.endMs).toBe(15400);
    expect(tail154.durationMs).toBe(1400);

    // 15.6s displays as 16s; end=16 MUST stay at exact 15600ms (never padded to 16000ms)
    const full156 = validateExportRange('0', '16', 15600, 'zh');
    expect(full156.valid).toBe(true);
    expect(full156.whole).toBe(true);
    expect(full156.endMs).toBe(15600);
    const tail156 = validateExportRange('15', '16', 15600, 'zh');
    expect(tail156.valid).toBe(true);
    expect(tail156.startMs).toBe(15000);
    expect(tail156.endMs).toBe(15600);
    expect(tail156.durationMs).toBe(600);
    expect(validateExportRange('0', '15', 15600, 'zh').endMs).toBe(15000);
  });

  it('handles short clips (0.4s, 0.8s, 1.5s, 3.2s) without 0–0 deadlock, truncation, or silence padding', () => {
    for (const [totalMs, expectedMaxSec] of [[400, 1], [800, 1], [1500, 2], [3200, 3]] as const) {
      const full = validateExportRange('0', String(expectedMaxSec), totalMs, 'zh');
      expect(full.valid).toBe(true);
      expect(full.whole).toBe(true);
      expect(full.startMs).toBe(0);
      expect(full.endMs).toBe(totalMs);
      expect(full.durationMs).toBe(totalMs);
      expect(full.displayMaxSec).toBe(expectedMaxSec);
      expect(full.displayDurationSec).toBe(expectedMaxSec);
    }

    // 1.5s interior split: 0–1 -> 0..1000ms, 1–2 -> 1000..1500ms
    const firstSec = validateExportRange('0', '1', 1500, 'en');
    expect(firstSec.valid).toBe(true);
    expect(firstSec.startMs).toBe(0);
    expect(firstSec.endMs).toBe(1000);
    const lastHalf = validateExportRange('1', '2', 1500, 'en');
    expect(lastHalf.valid).toBe(true);
    expect(lastHalf.startMs).toBe(1000);
    expect(lastHalf.endMs).toBe(1500);
  });

  it('rejects decimals, negative, exceeding max whole second, inverted, empty, and non-numeric inputs', () => {
    expect(validateExportRange('3.333', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('0', '10.5', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('1.', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('-1', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('0', '18', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('0', '72', 70735, 'zh').valid).toBe(false);
    expect(validateExportRange('10', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('12', '8', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('', '10', 15000, 'zh').valid).toBe(false);
    expect(validateExportRange('abc', '10', 15000, 'zh').valid).toBe(false);
  });
});

describe('export-v2 plan generation and PCM waveform extraction', () => {
  it('builds single-stem direct audio plan and multi-stem ZIP plan with shared whole-second trim range', () => {
    const trackAnalysis = inspectExportTracks(PIANO_15S);
    const singleEval = evaluateExportState({
      rawStart: '3',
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
    expect(singlePlan?.startMs).toBe(3000);
    expect(singlePlan?.endMs).toBe(10000);
    expect(singlePlan?.stems).toEqual([{ name: 'RH', tracks: ['RH'], filename: '雨间翻页_RH' }]);

    const multiEval = evaluateExportState({
      rawStart: '3',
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
    expect(mixPlan?.startMs).toBe(3000);
    expect(mixPlan?.endMs).toBe(10000);
    expect(zipPlan?.zip).toBe(true);
    expect(zipPlan?.downloadName).toBe('雨间翻页.zip');
    expect(zipPlan?.files.map((f) => f.name)).toEqual(['01_RH.m4a', '02_LH.m4a']);
    expect(zipPlan?.files.every((f) => f.durationMs === 7000 && f.preserveSilence)).toBe(true);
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
