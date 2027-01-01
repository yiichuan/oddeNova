import { hash } from 'fast-sha256';
import { beatsPerBar, parseScore, type ParsedScore } from '../agent/parser';
import { normalizeTrack } from '../agent/score-integrity';
import type { ScoreSource } from '../agent/score-source-schema';
import en from '../../themes/beta-1.0/theme.en.strudel.js?raw';
import zh from '../../themes/beta-1.0/theme.zh.strudel.js?raw';
import { secondsPerCycle } from './track-time-ruler';

export type Signature = { n: number; d: number };
export type SourceVersion = { code?: string; scoreSource?: ScoreSource };
export type MusicMap = {
  meter: Signature;
  quarters: number;
  bpm: number;
  cps: number;
  theme: boolean;
  assumed?: boolean;
  identity: string;
  blocked?: 'unsafe';
};

export function signature(value?: string): Signature | null {
  const match = value?.trim().match(/^([1-9]|[12]\d|3[0-2])\/(2|4|8|16)$/);
  return match ? { n: +match[1], d: +match[2] } : null;
}

export function validBpm(value: string) {
  return /^\d+(\.\d{1,2})?$/.test(value) && +value >= 20 && +value <= 400;
}

// Only a leading, unconditional setter may be replaced. Compare complete
// layer expressions (including duplicates), ignoring only layer labels,
// their order and the tempo fields that this control itself can change.
function identity(score: ParsedScore) {
  const { raw, setcpsMatch: call, stackStart, stackArgsEnd, layers } = score;
  if (!call || !score.hasStack || !layers.length || call.end > stackStart ||
      raw.slice(0, call.start).replace(/^\s*\/\/.*$/gm, '').trim() ||
      raw.slice(call.end, stackStart).replace(/[\s;]/g, '') ||
      raw.slice(stackArgsEnd + 1).replace(/[\s;]/g, '')) return null;
  return JSON.stringify([
    raw.slice(0, call.start).replace(/\bBPM:\s*\d+(?:\.\d+)?/, 'BPM: #').trim(),
    layers.map(l => l.source).sort(),
  ]);
}

const themes = new Set([en, zh].map(code => identity(parseScore(code))));
function fixedTempo(code: string) {
  const score = parseScore(code);
  const cps = score.cps;
  if (!cps || !Number.isFinite(cps) || cps <= 0 ||
      !secondsPerCycle({ code, estimatedCps: cps, loopCycles: 1, durationSeconds: 1 / cps })) return null;
  return { score, cps };
}

export function musicMap(code: string, versions: readonly SourceVersion[] = []): MusicMap | null {
  const tempo = fixedTempo(code);
  if (!tempo) return null;
  const { score, cps } = tempo;
  const id = identity(score);
  if (!id) return null;
  const theme = themes.has(id);
  if (theme) {
    // Only this release and its own tempo transactions qualify. A matching
    // title, marker list or stale BPM comment alone never establishes time.
    const header = code.slice(0, score.setcpsMatch!.start).match(/\bBPM:\s*(\d+(?:\.\d+)?)/);
    if (!header || !validBpm(header[1]) || Math.abs(+header[1] - cps * 240) > 1e-8) return null;
  }
  let assumed = false;
  let meter: Signature | null = theme ? { n: 4, d: 4 } : null;
  for (const version of versions) {
    const source = version.scoreSource;
    if (!source || !version.code) continue;
    const original = parseScore(version.code);
    if (identity(original) !== id) continue;
    const written = source.header.M ?? source.drums?.meter;
    // The ABC translator pads bars to one whole note when M: is absent.
    // Expose this as a correctable default, never a detected signature.
    const defaulted = written === undefined && Object.keys(source.voices).length > 0;
    const m = signature(defaulted || written === 'C' ? '4/4' : written === 'C|' ? '2/2' : written);
    assumed ||= defaulted;
    if (!m || (source.header.M && source.drums?.meter && source.header.M !== source.drums.meter)
      || (meter && (meter.n !== m.n || meter.d !== m.d))) return null;
    // writeScore translates one complete bar per cycle, padding pickups.
    // A stale or partially detached score cannot establish that mapping.
    if (!original.layers.every(l => source.generated[l.name] === normalizeTrack(l.source))) return null;
    // A different setter on a score version is only trusted when it is the
    // exact prefix our isolated tempo transaction would have produced.
    if (original.cps !== cps) {
      const quarterBpm = +(cps * 60 * (4 * m.n / m.d)).toFixed(2);
      if (!validBpm(String(quarterBpm)) || !original.setcpsMatch || !score.setcpsMatch ||
          code.slice(0, score.setcpsMatch.end) !== tempoPrefix(original, m, quarterBpm / (60 * (4 * m.n / m.d)))) return null;
    }
    const q = source.header.Q?.trim();
    if (q) {
      const match = q.match(/^(?:(\d+)\/(\d+)\s*=\s*)?(\d+(?:\.\d+)?)$/);
      if (!match || !original.cps || (match[2] && !+match[2])) return null;
      const quarterBpm = +match[3] * (match[1] ? 4 * +match[1] / +match[2] : 1);
      if (Math.abs(original.cps * 60 - quarterBpm / (4 * m.n / m.d)) > 0.00051) return null;
    }
    meter = m;
  }
  if (!meter) return null;
  const quarters = 4 * meter.n / meter.d;
  const bpm = +(cps * 60 * quarters).toFixed(2);
  // Sample fitting and tempo-dependent pitch cannot be retimed safely.
  const unsafe = !validBpm(String(bpm)) || /\b(?:loopAt|splice|fit|hurry|getCps|timeToCycles)\s*\(/i.test(code);
  return { meter, quarters, bpm, cps, theme, assumed, identity: id, blocked: unsafe ? 'unsafe' : undefined };
}

// The verified source already excludes tempo, order and layer labels.
// Include the original timing convention, never the user-selected grid.
export function gridSource(map: MusicMap): string {
  const bytes = new TextEncoder().encode(JSON.stringify([map.identity, map.meter.n, map.meter.d]));
  return Array.from(hash(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function tempoPrefix(score: ParsedScore, meter: Signature, cps: number) {
  const prefix = score.raw.slice(0, score.setcpsMatch!.start);
  const headerBpm = cps * 60 * beatsPerBar({ beats: meter.n, unit: meter.d });
  const header = prefix.replace(/\bBPM:\s*\d+(?:\.\d+)?/, 'BPM: ' + +headerBpm.toFixed(2));
  return header + 'setcps(' + cps + ')';
}

export function tempoPatch(code: string, map: MusicMap, bpm: number) {
  const score = parseScore(code);
  const call = score.setcpsMatch;
  if (!call || map.blocked || identity(score) !== map.identity || score.cps !== map.cps ||
      !validBpm(String(bpm)) || bpm === map.bpm) return null;
  const cps = bpm / (60 * map.quarters);
  const insert = tempoPrefix(score, map.meter, cps);
  return { from: 0, to: call.end, insert, cps, next: insert + code.slice(call.end) };
}

export function musicTicks(start: number, end: number, span: number, width: number, quarters: number, meter: Signature) {
  const minor: number[] = [], major: number[] = [], groups: number[] = [], bars: number[] = [];
  const labels = new Map<number, string>();
  const beat = 4 / (meter.d * quarters), bar = meter.n * beat;
  const px = width / span * beat;
  if (!(px > 0 && Number.isFinite(px) && end > start && Number.isFinite(end))) return { minor, major, groups, bars, labels };
  const labelWidth = Math.max(36, String(Math.ceil(end / bar) + 1).length * 8 + 8);
  let skip = 1;
  while (px * meter.n * skip < labelWidth) skip *= 2;
  const step = px * meter.n < 9 ? skip : 1;
  for (let i = Math.max(0, Math.floor(start / bar / step) * step); i * bar < end - 1e-9; i += step) {
    for (let j = 0; j < meter.n; j++) {
      const cycle = (i * meter.n + j) * beat;
      if (cycle < start - 1e-9 || cycle >= end - 1e-9) continue;
      const group = meter.n === 6 && meter.d === 8 && j === 3;
      if (j && px < (group ? 4 : 10)) continue;
      if (!j) bars.push(cycle);
      else if (group) groups.push(cycle);
      else minor.push(cycle);
      if (!j && !(i % skip)) labels.set(cycle, String(i + 1));
      if (j && px >= Math.max(39, (String(i + 1).length + 1 + String(meter.n).length) * 8 + 6))
        labels.set(cycle, (i + 1) + '.' + (j + 1));
      if (labels.has(cycle)) major.push(cycle);
    }
  }
  return { minor, major, groups, bars, labels };
}
