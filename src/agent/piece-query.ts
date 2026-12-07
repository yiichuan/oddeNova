// Read-only views of a piece for Router: what the code actually plays, in
// bars, seconds and notes, plus the composer's plan stored with the version.
// Router queries these to answer questions about the piece; the arithmetic
// (bars to seconds, peaks, ranges) is done here, not by the model.
//
// One cycle is one bar. The events come from services/strudel.ts
// soundingEvents(); everything here is pure.

import { parseScore } from './parser';
import type { PieceIntent } from './piece-form';
import { describeSounding, pitchName, pitched, type SoundingEvent, type SoundingLayers } from './groove';

export interface PieceFacts {
  layers: SoundingLayers;
  /** Bars in one pass of the piece. */
  bars: number;
  secondsPerBar: number;
  bpm?: number;
  intent?: PieceIntent;
}

/** Bars read per contour row at most, and bars per notes reading. */
const CONTOUR_ROWS = 64;
const NOTES_BARS = 16;
const EPS = 1e-4;

export function pieceFacts(code: string, layers: SoundingLayers, bars: number, intent?: PieceIntent): PieceFacts {
  const score = parseScore(code);
  const titled = /BPM:\s*([\d.]+)/i.exec(code.split('\n')[0] ?? '');
  const bpm = titled ? Number(titled[1]) : score.bpm ?? undefined;
  return {
    layers,
    bars,
    // One cycle is one bar; Strudel's default is 0.5 cycles per second.
    secondsPerBar: 1 / (score.cps ?? 0.5),
    ...(bpm !== undefined && { bpm }),
    ...(intent && { intent }),
  };
}

export function clock(seconds: number): string {
  const whole = Math.round(Math.max(0, seconds) * 10) / 10;
  const minutes = Math.floor(whole / 60);
  const rest = whole - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`;
}

const barTime = (facts: PieceFacts, from: number, to: number) => `${clock((from - 1) * facts.secondsPerBar)}–${clock(to * facts.secondsPerBar)}`;

/** Bars (from 1) where an event sounds, as ranges like "1-16, 41-128". */
function soundingBars(events: SoundingEvent[], bars: number): string {
  const on = new Array<boolean>(bars).fill(false);
  for (const event of events) {
    for (let bar = Math.max(0, Math.floor(event.begin + EPS)); bar < Math.min(bars, Math.ceil(event.end - EPS)); bar++) on[bar] = true;
  }
  const ranges: string[] = [];
  for (let bar = 0; bar < bars; bar++) {
    if (!on[bar] || (bar > 0 && on[bar - 1])) continue;
    let end = bar;
    while (end + 1 < bars && on[end + 1]) end++;
    ranges.push(end === bar ? `${bar + 1}` : `${bar + 1}-${end + 1}`);
  }
  return ranges.join(', ');
}

function rangeOf(events: SoundingEvent[]): string | undefined {
  const pitches = events.flatMap(event => (event.midi === undefined ? [] : [event.midi]));
  if (!pitches.length) return undefined;
  return `${pitchName(Math.min(...pitches))}–${pitchName(Math.max(...pitches))}`;
}

/** Tempo, length, layers and the composer's plan. */
export function pieceOverview(facts: PieceFacts, zh: boolean): string {
  const lines: string[] = [];
  const total = facts.bars * facts.secondsPerBar;
  lines.push(zh
    ? `${facts.bpm ? `速度 ${facts.bpm} BPM，` : ''}每小节 ${facts.secondsPerBar.toFixed(2)} 秒，共 ${facts.bars} 小节，时长 ${clock(total)}。`
    : `${facts.bpm ? `Tempo ${facts.bpm} BPM, ` : ''}${facts.secondsPerBar.toFixed(2)} s per bar, ${facts.bars} bars, ${clock(total)} long.`);
  lines.push(zh ? '音层（代码实际发出的声音）：' : 'Layers (what the code actually plays):');
  for (const [name, events] of Object.entries(facts.layers)) {
    const heard = events.filter(event => event.begin < facts.bars - EPS);
    if (!heard.length) {
      lines.push(zh ? `- ${name}：不发声` : `- ${name}: silent`);
      continue;
    }
    const sounds = [...new Set(heard.flatMap(event => (event.sound ? [event.sound] : [])))].slice(0, 3);
    const range = pitched(heard) ? rangeOf(heard) : undefined;
    const facts2 = [
      sounds.length && (zh ? `音色 ${sounds.join('、')}` : `sound ${sounds.join(', ')}`),
      range && (zh ? `音域 ${range}` : `range ${range}`),
      zh ? `发声小节 ${soundingBars(heard, facts.bars)}` : `sounds in bars ${soundingBars(heard, facts.bars)}`,
      zh ? `${heard.length} 个音` : `${heard.length} notes`,
    ].filter(Boolean);
    lines.push(`- ${name}${zh ? '：' : ': '}${facts2.join(zh ? '，' : ', ')}`);
  }
  const intent = facts.intent;
  if (intent?.form.length) {
    const planned = intent.form.at(-1)!.to;
    lines.push(zh ? '作曲时计划的段落（表示意图）：' : 'Sections as planned when composed (intent):');
    for (const section of intent.form) {
      lines.push(`- ${section.name} ${section.from}-${section.to} (${barTime(facts, section.from, section.to)})${section.about ? `${zh ? '：' : ': '}${section.about}` : ''}`);
    }
    if (planned !== facts.bars) {
      lines.push(zh
        ? `计划共 ${planned} 小节，代码实际 ${facts.bars} 小节：作品在计划之后改动过，段落位置以实际为准核对。`
        : `The plan has ${planned} bars and the code ${facts.bars}: the piece changed after it was planned; check section positions against what plays.`);
    }
  }
  if (intent?.lead) lines.push(zh ? `主旋律声部：${intent.lead}` : `Lead voice: ${intent.lead}`);
  if (intent?.motif) {
    lines.push(zh
      ? `动机：${intent.motif.voice} 第 ${intent.motif.bars.join('、')} 小节${intent.motif.about ? `，${intent.motif.about}` : ''}`
      : `Motif: ${intent.motif.voice} at bars ${intent.motif.bars.join(', ')}${intent.motif.about ? `; ${intent.motif.about}` : ''}`);
  }
  return lines.join('\n');
}

const clampBar = (facts: PieceFacts, bar: unknown, fallback: number) => {
  const value = typeof bar === 'number' && Number.isFinite(bar) ? Math.round(bar) : fallback;
  return Math.min(facts.bars, Math.max(1, value));
};

const chosen = (facts: PieceFacts, layers: unknown) => {
  const names = Array.isArray(layers) ? layers.filter((name): name is string => typeof name === 'string').map(name => name.toUpperCase()) : [];
  const entries = Object.entries(facts.layers).filter(([name]) => !names.length || names.includes(name.toUpperCase()));
  return Object.fromEntries(entries) as SoundingLayers;
};

/**
 * Bar by bar (or a few bars per row, for long stretches): time, sounding
 * layers, onsets, range, and loudness. Where the music builds, peaks and
 * thins out.
 */
export function pieceContour(facts: PieceFacts, args: { from?: unknown; to?: unknown; layers?: unknown }, zh: boolean): string {
  const from = clampBar(facts, args.from, 1);
  const to = Math.max(from, clampBar(facts, args.to, facts.bars));
  const layers = chosen(facts, args.layers);
  const per = Math.ceil((to - from + 1) / CONTOUR_ROWS);
  const rows: string[] = [zh
    ? `逐${per > 1 ? ` ${per} ` : ''}小节轮廓：小节 | 时间 | 发声的音层 | 起音数 | 音域 | 力度（最大/平均，gain×velocity）`
    : `Contour per ${per > 1 ? `${per} bars` : 'bar'}: bars | time | layers sounding | onsets | range | loudness (peak/mean, gain×velocity)`];
  for (let start = from; start <= to; start += per) {
    const end = Math.min(to, start + per - 1);
    const sounding: string[] = [];
    const inside: SoundingEvent[] = [];
    let onsets = 0;
    for (const [name, events] of Object.entries(layers)) {
      const here = events.filter(event => event.begin < end - EPS && event.end > start - 1 + EPS);
      if (!here.length) continue;
      sounding.push(name);
      inside.push(...here);
      onsets += here.filter(event => event.begin >= start - 1 - EPS).length;
    }
    const levels = inside.flatMap(event => (event.begin >= start - 1 - EPS && event.level !== undefined ? [event.level] : []));
    const loud = levels.length
      ? `${Math.max(...levels).toFixed(2)}/${(levels.reduce((sum, level) => sum + level, 0) / levels.length).toFixed(2)}`
      : '-';
    rows.push([
      start === end ? `${start}` : `${start}-${end}`,
      barTime(facts, start, end),
      sounding.join(' ') || (zh ? '无' : 'none'),
      String(onsets),
      rangeOf(inside) ?? '-',
      loud,
    ].join(' | '));
  }
  return rows.join('\n');
}

/** The notes and hits of a few bars, as step grids. */
export function pieceNotes(facts: PieceFacts, args: { from?: unknown; to?: unknown; layers?: unknown }, zh: boolean): string {
  const from = clampBar(facts, args.from, 1);
  const wanted = clampBar(facts, args.to, from);
  const to = Math.min(Math.max(from, wanted), from + NOTES_BARS - 1);
  const view = describeSounding(chosen(facts, args.layers), to, 4, zh, from - 1);
  const note = to < wanted
    ? (zh ? `\n（一次最多读 ${NOTES_BARS} 小节，读到第 ${to} 小节）` : `\n(at most ${NOTES_BARS} bars per reading; read up to bar ${to})`)
    : '';
  return `${zh ? `第 ${from}-${to} 小节，${barTime(facts, from, to)}。` : `Bars ${from}-${to}, ${barTime(facts, from, to)}.`}\n${view ?? (zh ? '这几个小节不发声。' : 'Nothing sounds in these bars.')}${note}`;
}

/** Bars to times and times to bars. */
export function pieceTime(facts: PieceFacts, args: { bars?: unknown; times?: unknown }, zh: boolean): string {
  const lines: string[] = [];
  const bars = Array.isArray(args.bars) ? args.bars : [];
  for (const bar of bars) {
    if (typeof bar !== 'number' || !Number.isFinite(bar)) continue;
    const at = Math.round(bar);
    lines.push(zh ? `第 ${at} 小节：${barTime(facts, at, at)}` : `Bar ${at}: ${barTime(facts, at, at)}`);
  }
  const times = Array.isArray(args.times) ? args.times : [];
  for (const time of times) {
    const seconds = typeof time === 'number' ? time
      : typeof time === 'string' && /^\d+:\d+(\.\d+)?$/.test(time.trim())
        ? Number(time.split(':')[0]) * 60 + Number(time.split(':')[1])
        : typeof time === 'string' ? Number(time) : NaN;
    if (!Number.isFinite(seconds)) continue;
    const position = seconds / facts.secondsPerBar;
    const bar = Math.floor(position) + 1;
    const beat = Math.floor((position - Math.floor(position)) * 4) + 1;
    lines.push(bar > facts.bars
      ? (zh ? `${clock(seconds)}：已在曲末（共 ${facts.bars} 小节）之后` : `${clock(seconds)}: past the end (${facts.bars} bars)`)
      : (zh ? `${clock(seconds)}：第 ${bar} 小节第 ${beat} 拍` : `${clock(seconds)}: bar ${bar}, beat ${beat}`));
  }
  return lines.join('\n') || (zh ? '没有可换算的小节或时间。' : 'No bars or times to convert.');
}

export const PIECE_READ_TOOLS = ['pieceOverview', 'pieceContour', 'pieceNotes', 'pieceTime'] as const;
export type PieceReadTool = typeof PIECE_READ_TOOLS[number];

export function readPiece(facts: PieceFacts, tool: PieceReadTool, args: Record<string, unknown>, zh: boolean): string {
  switch (tool) {
    case 'pieceOverview': return pieceOverview(facts, zh);
    case 'pieceContour': return pieceContour(facts, args, zh);
    case 'pieceNotes': return pieceNotes(facts, args, zh);
    case 'pieceTime': return pieceTime(facts, args, zh);
  }
}
