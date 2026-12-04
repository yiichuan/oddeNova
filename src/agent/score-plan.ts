// The composition plan that comes with a score (writeScore's `plan`): the motif,
// the section table with what each section does with the motif, and the
// harmony bar by bar. The composer writes it before the notes, top down.
//
// Checks here compare the score with its own plan — section lengths, the
// harmony grid's length, the bass on each downbeat against the planned chord.
// They never judge the music itself.

export const DEVELOPMENTS = [
  'repeat', 'sequence', 'extend', 'contract', 'fragment', 'vary', 'augment', 'counterpoint', 'new', 'recap',
] as const;

export type Development = typeof DEVELOPMENTS[number];

export interface PlanSection {
  name: string;
  bars: number;
  energy: number;
  development: Development;
  note?: string;
}

export interface ScorePlan {
  motif: { contour: string; rhythm: string; character?: string };
  sections: PlanSection[];
  /** One cell per bar, e.g. "| Am | F | C G | E7 |"; a cell may hold two chords, "-" or "N.C." holds none. */
  harmony: string;
}

export class PlanError extends Error {}

const text = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());

/** Reads the plan argument, or explains what is missing. */
export function parsePlan(raw: unknown): ScorePlan {
  if (!raw || typeof raw !== 'object') throw new PlanError('plan must be an object with motif, sections and harmony.');
  const { motif, sections, harmony } = raw as Record<string, unknown>;
  const m = motif as Record<string, unknown> | undefined;
  if (!m || !text(m.contour) || !text(m.rhythm)) throw new PlanError('plan.motif needs contour and rhythm.');
  if (!Array.isArray(sections) || !sections.length) throw new PlanError('plan.sections needs at least one section.');
  const parsed = sections.map((section, index): PlanSection => {
    const s = (section ?? {}) as Record<string, unknown>;
    const where = `plan.sections[${index}]`;
    if (!text(s.name)) throw new PlanError(`${where} needs a name.`);
    if (!Number.isInteger(s.bars) || (s.bars as number) < 1) throw new PlanError(`${where} (${s.name}): bars must be a whole number of bars.`);
    if (typeof s.energy !== 'number' || s.energy < 0 || s.energy > 10) throw new PlanError(`${where} (${s.name}): energy must be 0–10.`);
    if (!DEVELOPMENTS.includes(s.development as Development)) {
      throw new PlanError(`${where} (${s.name}): development must be one of ${DEVELOPMENTS.join(', ')}.`);
    }
    return {
      name: (s.name as string).trim(), bars: s.bars as number, energy: s.energy, development: s.development as Development,
      ...(text(s.note) ? { note: s.note.trim() } : {}),
    };
  });
  if (!text(harmony)) throw new PlanError('plan.harmony needs the chords bar by bar, e.g. "| Am | F | C G | E7 |".');
  return {
    motif: { contour: (m.contour as string).trim(), rhythm: (m.rhythm as string).trim(), ...(text(m.character) ? { character: m.character.trim() } : {}) },
    sections: parsed,
    harmony: harmony.trim(),
  };
}

/** The harmony grid's cells, one per bar. */
export function harmonyCells(harmony: string): string[] {
  return harmony.split('|').map(cell => cell.trim()).filter(Boolean);
}

const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function pitchClass(name: string): number | undefined {
  const match = name.match(/^([A-G])(#|b)?/);
  if (!match) return undefined;
  return (LETTER[match[1]] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0) + 12) % 12;
}

/**
 * The pitch classes a bass may sit on under a chord symbol: root, third, fifth,
 * sixth or seventh as the symbol spells them, or its slash bass. Undefined when
 * the symbol cannot be read (it is then not checked).
 */
export function bassTones(symbol: string): Set<number> | undefined {
  const match = symbol.match(/^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/);
  if (!match) return undefined;
  const root = pitchClass(match[1])!;
  const quality = match[2];
  if (match[3]) return new Set([pitchClass(match[3])!]);
  const minor = /^(m(?!aj)|min|-)/.test(quality);
  const diminished = /^(dim|°|o)|m7b5|ø/.test(quality);
  const augmented = /^(aug|\+)|#5/.test(quality);
  const intervals = [0];
  if (/sus2/.test(quality)) intervals.push(2);
  else if (/sus/.test(quality)) intervals.push(5);
  else intervals.push(minor || diminished ? 3 : 4);
  intervals.push(diminished || /b5/.test(quality) ? 6 : augmented ? 8 : 7);
  // An added tone (add9) brings no seventh with it.
  const stacked = quality.replace(/add\d+/g, '');
  if (/6/.test(stacked)) intervals.push(9);
  if (/maj|M7|Δ/.test(stacked)) intervals.push(11);
  else if (/dim7|°7|o7/.test(stacked)) intervals.push(9);
  else if (/7|9|11|13|ø/.test(stacked)) intervals.push(10);
  return new Set(intervals.map(interval => (root + interval) % 12));
}

/**
 * Every pitch class a chord symbol spells: its triad, sixth or seventh,
 * written extensions and alterations (9, 11, 13, b9, #11…) and its slash
 * bass. Undefined when the symbol cannot be read.
 */
export function chordTones(symbol: string): Set<number> | undefined {
  const match = symbol.match(/^([A-G](?:#|b)?)([^/]*)(?:\/([A-G](?:#|b)?))?$/);
  if (!match) return undefined;
  const tones = bassTones(`${match[1]}${match[2]}`);
  if (!tones) return undefined;
  const root = pitchClass(match[1])!;
  const quality = match[2];
  const extensions: [RegExp, number][] = [
    [/(?<![#b])9/, 2], [/b9/, 1], [/#9/, 3], [/(?<![#b])11/, 5], [/#11/, 6], [/(?<![#b])13/, 9], [/b13/, 8],
  ];
  for (const [pattern, interval] of extensions) if (pattern.test(quality)) tones.add((root + interval) % 12);
  // An eleventh or thirteenth chord holds its ninth; a ninth chord its seventh, unless it says add9.
  if (/(?<![#b])(11|13)/.test(quality) && !/[#b]9/.test(quality)) tones.add((root + 2) % 12);
  // A ninth chord also holds its seventh unless the symbol says add9.
  if (/(?<!add)(?<![#b])(9|11|13)/.test(quality) && !/maj|M7|Δ|6/.test(quality)) tones.add((root + 10) % 12);
  if (match[3]) tones.add(pitchClass(match[3])!);
  return tones;
}

export interface PlanCheckInput {
  /** Bars in the translated score, a pickup counted as bar 1. */
  bars: number;
  /** Whether the score starts with a pickup bar. */
  pickup: boolean;
  /** The lowest note sounding at the start of each bar, or null under a rest. */
  bassAtDownbeats: (string | null)[];
}

/** Where the score and its plan disagree: bar counts, the harmony grid, the bass on downbeats. */
export function checkPlan(plan: ScorePlan, score: PlanCheckInput, zh: boolean): string[] {
  const warnings: string[] = [];
  const matches = (count: number) => count === score.bars || (score.pickup && count === score.bars - 1);
  const planned = plan.sections.reduce((sum, section) => sum + section.bars, 0);
  if (!matches(planned)) {
    warnings.push(zh
      ? `plan 的段落共 ${planned} 小节，谱子有 ${score.bars} 小节：改谱子或段落表，让两者一致。`
      : `The plan's sections add up to ${planned} bars but the score has ${score.bars}: make them agree.`);
  }
  const cells = harmonyCells(plan.harmony);
  if (!matches(cells.length)) {
    warnings.push(zh
      ? `plan.harmony 有 ${cells.length} 格，谱子有 ${score.bars} 小节：每小节一格（一小节两个和弦写在同一格里）。`
      : `plan.harmony has ${cells.length} cells but the score has ${score.bars} bars: one cell per bar (two chords in a bar share a cell).`);
    return warnings;
  }
  // With a pickup the grid may leave it out; then cell 0 is the first full bar.
  const offset = cells.length === score.bars ? 0 : 1;
  const mismatches: string[] = [];
  cells.forEach((cell, index) => {
    const chord = cell.split(/\s+/)[0];
    if (chord === '-' || /^n\.?c\.?$/i.test(chord)) return;
    const tones = bassTones(chord);
    const bass = score.bassAtDownbeats[index + offset];
    if (!tones || !bass) return;
    if (!tones.has(pitchClass(bass)!)) mismatches.push(`${index + offset + 1}: ${chord} / ${bass}`);
  });
  if (mismatches.length) {
    warnings.push(zh
      ? `这些小节强拍上的最低音不是计划和弦的音（小节: 和弦 / 低音）：${mismatches.join('；')}。是转位就在 plan 里写成分数和弦（如 C/E），否则改低音或改计划。`
      : `The lowest note on these downbeats is not in the planned chord (bar: chord / bass): ${mismatches.join('; ')}. For an inversion write a slash chord in the plan (e.g. C/E); otherwise fix the bass or the plan.`);
  }
  return warnings;
}

/**
 * The musical decisions of a written score, for Router's progress messages:
 * key, meter and tempo from the ABC header, the motif, the section table, the
 * voices with their sounds, and the opening harmony. It stands in for a
 * reasoning trace, so Router can describe what was decided without one.
 */
export function describePlanDecisions(plan: ScorePlan, abc: string): string {
  const header = (field: string) => new RegExp(`^${field}:\\s*(.+)$`, 'm').exec(abc)?.[1].trim();
  const basics = [
    header('K') && `key ${header('K')}`,
    header('M') && `meter ${header('M')}`,
    header('Q') && `tempo ${header('Q')}`,
    `${plan.sections.reduce((sum, section) => sum + section.bars, 0)} bars`,
  ].filter(Boolean).join(', ');
  const motif = [plan.motif.contour, plan.motif.rhythm, plan.motif.character].filter(Boolean).join('; ');
  const sections = plan.sections
    .map(s => `${s.name} (${s.bars} bars, energy ${s.energy}, ${s.development}${s.note ? `: ${s.note}` : ''})`)
    .join(' → ');
  const voices = [...abc.matchAll(/^V:\s*(\S+)([^\n]*)$/gm)]
    .map(([, id, rest]) => {
      const sound = /\bsound=(\S+)/.exec(rest)?.[1];
      const name = /\bname="([^"]*)"/.exec(rest)?.[1];
      return `${id}${sound ? ` on ${sound}` : ''}${name ? ` (${name})` : ''}`;
    });
  const cells = plan.harmony.split('|').map(cell => cell.trim()).filter(Boolean);
  const harmony = cells.slice(0, 16).join(' | ') + (cells.length > 16 ? ` | … (${cells.length} bars)` : '');
  return [
    `Score: ${basics}.`,
    `Motif: ${motif}.`,
    `Sections: ${sections}.`,
    ...(voices.length ? [`Voices: ${voices.join(', ')}.`] : []),
    `Harmony: | ${harmony} |`,
  ].join('\n').slice(0, 1800);
}
