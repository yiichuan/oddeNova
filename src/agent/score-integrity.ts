// What validate enforces so the code plays exactly what the score says:
//
// - No randomness. Random functions (`sometimes`, `degradeBy`, `choose`,
//   `rand`…) and the random mini-notation `?` and `|` decide at playback which
//   notes or hits sound, so the code no longer matches any score.
// - Score tracks stay as writeScore produced them. A track translated from the
//   ABC score or the drum grid changes only by sending the score again; an edit
//   to its code (an added transform, a hand-changed note) is refused.
// - In a piece with a score, drums are written in the drum grid, not as
//   hand-written Strudel.
//
// Layers that come into the run unchanged are left alone, so older pieces can
// still be edited elsewhere.

import { parseScore } from './parser.js';

export type IntegrityIssue =
  | { kind: 'random'; track?: string; uses: string[] }
  | { kind: 'edited-score-track'; track: string }
  | { kind: 'unscored-drums'; track: string };

const RANDOM_FUNCTIONS = [
  'sometimesBy', 'sometimes', 'often', 'rarely', 'almostNever', 'almostAlways',
  'someCyclesBy', 'someCycles', 'somecyclesBy', 'somecycles',
  'degradeBy', 'degrade', 'undegradeBy', 'unDegradeBy', 'undegrade',
  'shuffle', 'scramble', 'choose', 'chooseWith', 'chooseInWith', 'chooseCycles', 'wchoose', 'wchooseCycles',
  'randcat', 'wrandcat', 'rand', 'rand2', 'irand', 'brand', 'brandBy', 'perlin', 'berlin',
];
const RANDOM_PATTERN = new RegExp(`(?<![\\w$])(${RANDOM_FUNCTIONS.join('|')})(?![\\w$])`, 'g');

const DRUM_SOUND = /^(bd|sd|hh|oh|ch|cp|rim|rs|lt|mt|ht|cr|crash|rd|ride|cb|sh|perc|tb|clap|kick|snare|hat|hihat|tom|808\w*|909\w*)(:\d+)?$/i;

/** Splits code into what is outside string literals (comments removed) and the strings' contents. */
function scan(code: string): { outside: string; strings: string[] } {
  let outside = '';
  const strings: string[] = [];
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') {
      while (i < code.length && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      let text = '';
      while (j < code.length && code[j] !== ch) {
        if (code[j] === '\\') { text += code[j + 1] ?? ''; j += 2; continue; }
        text += code[j++];
      }
      strings.push(text);
      outside += ' "" ';
      i = j + 1;
      continue;
    }
    outside += ch;
    i++;
  }
  return { outside, strings };
}

/** How often each random function and random mini-notation symbol occurs in a piece of code. */
function randomCounts(code: string): Map<string, number> {
  const { outside, strings } = scan(code);
  const counts = new Map<string, number>();
  const add = (use: string, count = 1) => { if (count) counts.set(use, (counts.get(use) ?? 0) + count); };
  for (const match of outside.matchAll(RANDOM_PATTERN)) add(match[1]);
  for (const text of strings) {
    if (text.includes('://')) continue; // a sample URL, not mini-notation
    add('?', text.match(/[\w\]~>)]\?/g)?.length ?? 0);
    add('|', text.match(/\|/g)?.length ?? 0);
  }
  return counts;
}

/** Random functions and random mini-notation in a piece of code. */
export function randomUses(code: string): string[] {
  return [...randomCounts(code).keys()];
}

/** The code outside every layer (tempo, shared let/const, the stack and its chain); the whole code without layers. */
export function sharedCode(code: string): string {
  let shared = code;
  for (const layer of [...parseScore(code).layers].sort((a, b) => b.rawStart - a.rawStart)) {
    shared = shared.slice(0, layer.rawStart) + shared.slice(layer.rawEnd);
  }
  return shared;
}

/** A track's code with comments, the `$:` prefix and layout removed, for comparing two versions. */
export function normalizeTrack(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^\s*_?\$:\s*/, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,]+$/, '')
    .trim();
}

/**
 * What a layer's code chains on after the code its score produced: '' when it
 * is exactly that code, undefined when the score's code itself was changed.
 * Both are normalized (normalizeTrack).
 */
export function wrapperOf(generated: string, text: string): string | undefined {
  if (text === generated) return '';
  if (!text.startsWith(generated)) return undefined;
  const rest = text.slice(generated.length);
  return /^\s*\.[A-Za-z_$]/.test(rest) ? rest.trim() : undefined;
}

/** Whether a track is in the form writeScore produces (ABC voice or drum grid). */
export function scoreShaped(source: string): boolean {
  const text = normalizeTrack(source);
  return /^note\(`[^`]*`\)\.slow\(\d+\) \.velocity\(`/.test(text) || /^s\(`<[^`]*>`\) \.velocity\(`</.test(text);
}

/** Every layer of the code, normalized, by name. */
export function layersByName(code: string): Record<string, string> {
  const layers: Record<string, string> = {};
  for (const layer of parseScore(code).layers) layers[layer.name] = normalizeTrack(layer.source);
  return layers;
}

/** The score-shaped layers of the code, normalized, by name: what a run starts with. */
export function scoreTracksIn(code: string): Record<string, string> {
  const tracks: Record<string, string> = {};
  for (const layer of parseScore(code).layers) {
    if (scoreShaped(layer.source)) tracks[layer.name] = normalizeTrack(layer.source);
  }
  return tracks;
}

function playsDrums(source: string): boolean {
  const { outside, strings } = scan(source);
  if (/\.\s*bank\s*\(/.test(outside)) return true;
  // The first string is the sound pattern of s("…") / sound("…").
  if (!/^\s*(?:s|sound)\s*\(/.test(outside) && !/\.\s*(?:s|sound)\s*\(\s*""/.test(outside)) return false;
  return strings.some(text => text.split(/[^\w:]+/).some(token => DRUM_SOUND.test(token)));
}

export interface IntegrityContext {
  /** Score tracks the code must keep as written: from writeScore this run and the run's starting code. */
  scoreTracks?: Record<string, string>;
  /** Every layer of the run's starting code; unchanged layers are not checked. */
  baselineLayers?: Record<string, string>;
  /**
   * The run's starting code outside its layers. Randomness already there is
   * left alone; only randomness this run adds is refused.
   */
  baselineShared?: string;
}

/** Why the code does not play exactly what its score says, layer by layer. */
export function integrityIssues(code: string, context: IntegrityContext = {}): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];
  const layers = parseScore(code).layers;
  // Code outside the layers is checked too, counting only randomness the run added to it:
  // editing the tempo or another layer does not make older shared code fail.
  const before = randomCounts(context.baselineShared ?? '');
  const added = [...randomCounts(sharedCode(code))].filter(([use, count]) => count > (before.get(use) ?? 0)).map(([use]) => use);
  if (added.length) issues.push({ kind: 'random', uses: added });
  // Drums belong in the drum grid once the piece is written as a score.
  const scored = Object.keys(context.scoreTracks ?? {}).length > 0;
  for (const layer of layers) {
    const text = normalizeTrack(layer.source);
    const expected = context.scoreTracks?.[layer.name];
    if (expected !== undefined) {
      // Calls chained on after the score's code are the code's own, and may change.
      const wrapper = wrapperOf(expected, text);
      if (wrapper === undefined) issues.push({ kind: 'edited-score-track', track: layer.name });
      else if (wrapper) {
        const uses = randomUses(wrapper);
        if (uses.length) issues.push({ kind: 'random', track: layer.name, uses });
      }
      continue;
    }
    if (context.baselineLayers?.[layer.name] === text) continue;
    // A layer the run started with that the score does not cover is the code's to change.
    if (context.scoreTracks && scoreShaped(layer.source) && !(layer.name in (context.baselineLayers ?? {}))) {
      issues.push({ kind: 'edited-score-track', track: layer.name });
      continue;
    }
    const uses = randomUses(layer.source);
    if (uses.length) issues.push({ kind: 'random', track: layer.name, uses });
    if (scored && playsDrums(layer.source)) issues.push({ kind: 'unscored-drums', track: layer.name });
  }
  return issues;
}

export function describeIntegrityIssue(issue: IntegrityIssue, zh: boolean): string {
  switch (issue.kind) {
    case 'random': {
      const where = issue.track ? `@layer ${issue.track}` : (zh ? '共享代码' : 'shared code');
      const list = issue.uses.map(use => (use === '?' || use === '|' ? `mini-notation ${use}` : use)).join(', ');
      return zh
        ? `${where} 用了随机手段（${list}）：播放时由随机决定发不发声、发哪个音，代码就和谱子对不上了。变化要逐小节写出来：有音高的声部写进谱子，鼓写进鼓谱，偶发的加花写在具体的小节上。`
        : `${where} uses randomness (${list}): playback then decides at random which notes or hits sound, so the code no longer matches the score. Write variation out bar by bar: pitched parts in the score, drums in the drum grid, an occasional fill in the bar where it happens.`;
    }
    case 'edited-score-track':
      return zh
        ? `@layer ${issue.track} 是由谱子翻译出的轨道，它的音符或谱子生成的方法被改动了（或者它是照谱子格式手写的）。要改这些，用 writeScore 重新交这个声部的谱子（效果写在 V: 行上，如 room=0.3）。接在谱子生成的代码之后的方法链（如 .late(1/8)）归代码，可以用 editCode 改。`
        : `@layer ${issue.track} is a track translated from the score, and its notes or the calls the score produced were changed (or it was written by hand in the score's format). To change those, send that voice again with writeScore (effects go on its V: line, e.g. room=0.3). Calls chained on after the score's code (such as .late(1/8)) belong to the code and can change through editCode.`;
    case 'unscored-drums':
      return zh
        ? `@layer ${issue.track} 直接用 Strudel 写了鼓：鼓组写进 writeScore 的 drums 鼓谱，由程序翻译成轨道，这样拍号、小节和律动都与谱子对齐并经过检查。`
        : `@layer ${issue.track} writes drums directly in Strudel: put the drums in writeScore's drums grid, which the runtime translates, so meter, bars and groove line up with the score and are checked.`;
  }
}

/** Recognizable pitched patterns and drum hits in a newly added code layer. */
export function needsNotation(source: string): boolean {
  return /\b(?:note|n|chord|freq|scale)\s*\(/.test(scan(source).outside) || playsDrums(source);
}
