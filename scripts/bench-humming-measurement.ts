/**
 * Local timing of the humming measurement worker's CPU steps: resampling to
 * 12 kHz, per-frame measurement and the CSV the model receives. Decoding,
 * worker start-up, network and model time are not covered.
 *
 *   node --import=tsx/esm scripts/bench-humming-measurement.ts [--frames out.json]
 *
 * --frames writes the measured frames of every case, to compare two versions.
 */
import { writeFileSync } from 'node:fs';
import { resampleMono } from '../src/services/humming-audio';
import { HUMMING_WAVEFORM_SAMPLE_RATE, measureHummingFrames } from '../src/lib/humming-waveform';

const SOURCE_RATE = 48_000;
const RUNS = 5;

function tone(seconds: number, harmonic: number): Float32Array {
  const samples = new Float32Array(SOURCE_RATE * seconds);
  for (let index = 0; index < samples.length; index += 1) {
    const phase = 2 * Math.PI * 220 * index / SOURCE_RATE;
    samples[index] = 0.4 * (Math.sin(phase) + harmonic * Math.sin(2 * phase)) / (1 + harmonic);
  }
  return samples;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

const framesOut = process.argv.includes('--frames') ? process.argv[process.argv.indexOf('--frames') + 1] : undefined;
const dumped: Record<string, unknown> = {};
const rows: string[] = ['| case | resample ms | measure ms | csv ms |', '| --- | ---: | ---: | ---: |'];

for (const seconds of [3, 10, 30]) {
  for (const harmonic of [0, 1.5]) {
    const source = tone(seconds, harmonic);
    const times = { resample: [] as number[], measure: [] as number[], csv: [] as number[] };
    for (let run = 0; run <= RUNS; run += 1) {
      let started = performance.now();
      const mono = resampleMono(source, SOURCE_RATE, HUMMING_WAVEFORM_SAMPLE_RATE);
      const resampled = performance.now();
      const { frames } = measureHummingFrames(mono);
      const measured = performance.now();
      const csv = frames.map(({ time, pitch, level, treble }) =>
        `${Math.round(time * 1000)},${pitch?.toFixed(1) ?? ''},${Math.round(level)},${Math.round(treble)}`).join('\n');
      const joined = performance.now();
      if (run === 0) {
        dumped[`${seconds}s/h${harmonic}`] = { frames, csvLength: csv.length };
        continue; // warm-up
      }
      times.resample.push(resampled - started);
      times.measure.push(measured - resampled);
      times.csv.push(joined - measured);
      started = joined;
    }
    rows.push(`| ${seconds} s, harmonic ${harmonic} | ${median(times.resample).toFixed(2)} | ${median(times.measure).toFixed(2)} | ${median(times.csv).toFixed(2)} |`);
  }
}

console.log(`Node ${process.version} ${process.arch}, ${SOURCE_RATE} Hz mono, median of ${RUNS} runs after one warm-up`);
console.log(rows.join('\n'));
if (framesOut) writeFileSync(framesOut, JSON.stringify(dumped));
