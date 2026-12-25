// The composition plan that comes with a score (writeScore's `plan`). Two
// shapes are accepted while the prompt versions that teach them are compared
// (after that A/B one of them goes):
//
// - sections: the motif, the section table with what each section does with
//   the motif (energy, development), the harmony bar by bar and, when the piece
//   has a leading line, that line's outline — its structural notes, bar by bar.
// - form: the composer's decisions in their own words — the sections or
//   phrases with their lengths, optionally the harmony bar by bar, and
//   optionally the lead voice with the notes the composer wants checked.
//
// Both are read into one ScorePlan. Checks here compare the score with its own
// plan — section lengths, the harmony grid's length, the bass on each downbeat
// against the planned chord, the lead voice against the notes it names. They
// never judge the music itself.

import type { ScoreNote } from './abc-score.js';
import { layerName } from './abc-score.js';
import { midi } from './score-readout.js';

export const DEVELOPMENTS = [
  'repeat', 'sequence', 'extend', 'contract', 'fragment', 'vary', 'augment', 'counterpoint', 'new', 'recap',
] as const;

export type Development = typeof DEVELOPMENTS[number];

export interface PlanSection {
  name: string;
  bars: number;
  /** The form shape: what the section does, in the composer's words. */
  about?: string;
  /** The sections shape: energy 0–10, what the section does with the motif, and a note. */
  energy?: number;
  development?: Development;
  note?: string;
}

/** A note the composer wants checked: it sounds in this bar (a pickup counted as bar 1), at this octave. */
export interface PlanAnchor {
  bar: number;
  note: string;
}

export interface PlanLead {
  /** The V: voice that carries the tune. */
  voice: string;
  /** The sections shape: structural notes, one cell per bar with octave, e.g. "| E5 | D5 C5 | B4 | C5 |"; "-" holds none. */
  outline?: string;
  /** The form shape: the notes to check, wherever the composer chose to name them. */
  anchors?: PlanAnchor[];
}

/** The form shape's motif: the voice it sounds in, the bars where it starts (its first statement first) and how many bars it lasts. */
export interface PlanMotifPlacement {
  voice: string;
  bars: number[];
  length: number;
  about?: string;
}

/** The two plan shapes: motif and sections (up to v34), or form (v35). */
export type PlanShape = 'sections' | 'form';

export interface ScorePlan {
  /** Which shape the composer sent. */
  shape: PlanShape;
  motif?: { contour: string; rhythm: string; character?: string };
  /** The sections shape's `sections`, or the form shape's `form`. */
  sections: PlanSection[];
  /** One cell per bar, e.g. "| Am | F | C G | E7 |"; a cell may hold two chords, "-" or "N.C." holds none. Optional in the form shape. */
  harmony?: string;
  /** The sections shape's `melody`, or the form shape's `lead`. */
  melody?: PlanLead;
  /** The form shape's `motif`: where the piece's memorable idea sounds. */
  motifPlacement?: PlanMotifPlacement;
}

export class PlanError extends Error {}

const text = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());
const absent = (value: unknown) => value === undefined || value === null;

const normalizeAccidentals = (value: string) => value.replaceAll('♭', 'b').replaceAll('♯', '#');
const PITCH = /^[A-G](#|b)?\d$/;
const EMPTY_CELL = (cell: string) => cell === '-' || /^n\.?c\.?$/i.test(cell);

function parseMelody(raw: unknown): PlanLead | undefined {
  if (absent(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  if (!text(m.voice) || !text(m.outline)) throw new PlanError('plan.melody needs voice (the V: id that carries the line) and outline.');
  const outline = normalizeAccidentals(m.outline.trim());
  const bad = harmonyCells(outline).flatMap(cell => cell.split(/\s+/)).filter(token => !EMPTY_CELL(token) && !PITCH.test(token));
  if (bad.length) {
    throw new PlanError(`plan.melody.outline: ${bad.slice(0, 3).join(', ')} cannot be read; write pitch names with their octave (E5, Bb4, F#4), one or more per bar, "-" for a bar without one.`);
  }
  return { voice: m.voice.trim(), outline };
}

function parseLead(raw: unknown): PlanLead | undefined {
  if (absent(raw)) return undefined;
  const l = raw as Record<string, unknown>;
  if (!text(l.voice)) throw new PlanError('plan.lead needs voice (the V: id that carries the tune).');
  if (absent(l.anchors)) return { voice: l.voice.trim() };
  if (!Array.isArray(l.anchors)) throw new PlanError('plan.lead.anchors is a list of { bar, note }, e.g. [{ "bar": 6, "note": "A5" }].');
  const anchors = l.anchors.map((anchor, index): PlanAnchor => {
    const a = (anchor ?? {}) as Record<string, unknown>;
    const note = typeof a.note === 'string' ? normalizeAccidentals(a.note.trim()) : '';
    if (!Number.isInteger(a.bar) || (a.bar as number) < 1 || !PITCH.test(note)) {
      throw new PlanError(`plan.lead.anchors[${index}]: write { bar, note } with a whole bar number (a pickup is bar 1) and the note with its octave (E5, Bb4, F#4).`);
    }
    return { bar: a.bar as number, note };
  });
  return { voice: l.voice.trim(), anchors };
}

function parseMotifPlacement(raw: unknown): PlanMotifPlacement | undefined {
  if (absent(raw)) return undefined;
  const m = raw as Record<string, unknown>;
  const bars = Array.isArray(m.bars) ? m.bars : [];
  if (!text(m.voice) || !bars.length || !bars.every(bar => Number.isInteger(bar) && (bar as number) >= 1)) {
    throw new PlanError('plan.motif needs voice (the V: id it sounds in) and bars, the whole bar numbers where it starts, its first statement first, e.g. { "voice": "BASS", "bars": [1, 3, 9] }.');
  }
  if (!absent(m.length) && (!Number.isInteger(m.length) || (m.length as number) < 1)) {
    throw new PlanError('plan.motif.length is how many bars the motif lasts, a whole number.');
  }
  return {
    voice: m.voice.trim(), bars: bars as number[], length: (m.length as number | undefined) ?? 1,
    ...(text(m.about) && { about: m.about.trim() }),
  };
}

/** The sections shape: motif, sections with energy and development, harmony, and an optional melody outline. */
function parseSectionsPlan(raw: Record<string, unknown>): ScorePlan {
  const { motif, sections, harmony, melody } = raw;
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
  const outline = parseMelody(melody);
  return {
    shape: 'sections',
    motif: { contour: (m.contour as string).trim(), rhythm: (m.rhythm as string).trim(), ...(text(m.character) ? { character: m.character.trim() } : {}) },
    sections: parsed,
    harmony: normalizeAccidentals(harmony.trim()),
    ...(outline && { melody: outline }),
  };
}

/** The form shape: form with lengths and the composer's own words, optional harmony, optional lead with anchors. */
export function parseFormPlan(raw: Record<string, unknown>): ScorePlan {
  const { form, harmony, lead, motif } = raw;
  // These fields are independent. Report them together before a caller resends the score.
  const errors: string[] = [];
  const parsed: PlanSection[] = [];
  if (!Array.isArray(form) || !form.length) errors.push('plan.form needs at least one section or phrase.');
  else form.forEach((section, index) => {
    const s = (section ?? {}) as Record<string, unknown>;
    const where = `plan.form[${index}]`;
    if (!text(s.name)) errors.push(`${where} needs a name.`);
    if (!Number.isInteger(s.bars) || (s.bars as number) < 1)
      errors.push(`${where}: bars must be a whole number of bars.`);
    if (text(s.name)) parsed.push({ name: s.name.trim(), bars: s.bars as number, ...(text(s.about) ? { about: s.about.trim() } : {}) });
  });
  if (!absent(harmony) && typeof harmony !== 'string') errors.push('plan.harmony is the chords bar by bar as text, e.g. "| Am | F | C G | E7 |".');
  function collect<T>(parse: () => T) {
    try { return parse(); } catch (error) {
      if (!(error instanceof PlanError)) throw error;
      errors.push(error.message);
    }
  }
  const parsedLead = collect(() => parseLead(lead));
  const placement = collect(() => parseMotifPlacement(motif));
  if (errors.length) throw new PlanError(errors.join('\n'));
  return {
    shape: 'form',
    sections: parsed,
    ...(text(harmony) && { harmony: normalizeAccidentals(harmony.trim()) }),
    ...(parsedLead && { melody: parsedLead }),
    ...(placement && { motifPlacement: placement }),
  };
}

/** Reads the plan argument in either shape, or explains what is missing. */
export function parsePlan(raw: unknown): ScorePlan {
  if (!raw || typeof raw !== 'object') throw new PlanError('plan must be an object.');
  const fields = raw as Record<string, unknown>;
  return absent(fields.form) ? parseSectionsPlan(fields) : parseFormPlan(fields);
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
  /** Every sounding note, timed in bars from the start of bar 1. */
  notes: ScoreNote[];
}

/** The pitches sounding at any point of a bar (0-based), a note held over from the bar before included. */
function soundingIn(notes: ScoreNote[], bar: number): ScoreNote[] {
  return notes.filter(note => note.at < bar + 1 - 1e-6 && note.at + note.length > bar + 1e-6);
}

/** The outline, one cell per bar: bars whose structural notes the voice never sounds, at that octave. */
function checkOutline(lead: PlanLead & { outline: string }, notes: ScoreNote[], score: Omit<PlanCheckInput, 'bassAtDownbeats'>, zh: boolean): string[] {
  const cells = harmonyCells(lead.outline);
  const offset = cells.length === score.bars ? 0 : score.pickup && cells.length === score.bars - 1 ? 1 : undefined;
  if (offset === undefined) {
    return [zh
      ? `plan.melody.outline 有 ${cells.length} 格，谱子有 ${score.bars} 小节：每小节一格。`
      : `plan.melody.outline has ${cells.length} cells but the score has ${score.bars} bars: one cell per bar.`];
  }
  const missed: string[] = [];
  cells.forEach((cell, index) => {
    const bar = index + offset;
    const sounding = soundingIn(notes, bar);
    const heard = new Set(sounding.flatMap(note => note.pitches.map(midi)));
    const wanted = cell.split(/\s+/).filter(token => !EMPTY_CELL(token));
    const missing = wanted.filter(pitch => !heard.has(midi(pitch)));
    if (!missing.length) return;
    const plays = sounding.flatMap(note => note.pitches).join(' ') || (zh ? '休止' : 'rest');
    missed.push(`${bar + 1}: ${missing.join(' ')} / ${plays}`);
  });
  if (!missed.length) return [];
  return [zh
    ? `${lead.voice} 未经过 plan.melody 的骨干音（小节: 骨干音 / 实际音）：${missed.join('；')}。原因可能是八度或音高写错，或旋律已改变走向；若是后者，同时更新骨干音。`
    : `${lead.voice} does not pass through the outline in plan.melody (bar: outline / what plays): ${missed.join('; ')}. Either an octave or pitch is wrong, or the line has changed direction; in the latter case, update the outline too.`];
}

/** The anchors: each named note sounds in its bar, at that octave. */
function checkAnchors(lead: PlanLead & { anchors: PlanAnchor[] }, notes: ScoreNote[], score: Omit<PlanCheckInput, 'bassAtDownbeats'>, zh: boolean): string[] {
  const missed: string[] = [];
  const beyond: string[] = [];
  for (const { bar, note } of lead.anchors) {
    if (bar > score.bars) {
      beyond.push(`${bar}: ${note}`);
      continue;
    }
    const sounding = soundingIn(notes, bar - 1);
    if (sounding.some(played => played.pitches.some(pitch => midi(pitch) === midi(note)))) continue;
    missed.push(`${bar}: ${note} / ${sounding.flatMap(played => played.pitches).join(' ') || (zh ? '休止' : 'rest')}`);
  }
  const warnings: string[] = [];
  if (beyond.length) {
    warnings.push(zh
      ? `plan.lead.anchors 指向谱子之外的小节（谱子有 ${score.bars} 小节，弱起算第 1 小节）：${beyond.join('；')}。`
      : `plan.lead.anchors names bars beyond the score (it has ${score.bars} bars, a pickup counted as bar 1): ${beyond.join('; ')}.`);
  }
  if (missed.length) {
    warnings.push(zh
      ? `${lead.voice} 没有在这些小节发出 plan.lead.anchors 指定的音（小节: 指定音 / 实际音）：${missed.join('；')}。原因可能是八度或音高写错，或你已改了主意；若是后者，同时更新 anchors。`
      : `${lead.voice} does not sound the notes plan.lead.anchors names (bar: named note / what plays): ${missed.join('; ')}. Either an octave or pitch is wrong, or you changed your mind; in the latter case, update the anchors too.`);
  }
  return warnings;
}

/**
 * Where the lead voice misses the notes its plan names: the sections shape's
 * outline, bar by bar, or the form shape's anchors. A note counts when it
 * sounds at any point of the bar, including one held over from the bar before.
 */
export function checkMelody(lead: PlanLead, score: Omit<PlanCheckInput, 'bassAtDownbeats'>, zh: boolean): string[] {
  const field = lead.outline === undefined ? 'plan.lead' : 'plan.melody';
  const voice = layerName(lead.voice);
  const notes = score.notes.filter(note => layerName(note.voice) === voice);
  if (!notes.length) {
    return [zh
      ? `${field} 指向声部 ${lead.voice}，但这次的谱子里没有它：写明承担旋律的 V: 声部。`
      : `${field} names voice ${lead.voice}, which this score does not have: name the V: voice that carries the line.`];
  }
  if (lead.outline !== undefined) return checkOutline({ ...lead, outline: lead.outline }, notes, score, zh);
  return lead.anchors?.length ? checkAnchors({ ...lead, anchors: lead.anchors }, notes, score, zh) : [];
}

const SAME_TIME = 1e-4;

/** A voice's notes starting within `length` bars from a 1-based bar, timed from that bar's start. */
function statement(notes: ScoreNote[], bar: number, length: number) {
  return notes
    .filter(note => note.at >= bar - 1 - SAME_TIME && note.at < bar - 1 + length - SAME_TIME)
    .map(note => ({ at: note.at - (bar - 1), length: note.length, top: Math.max(...note.pitches.map(midi)) }));
}

/**
 * How each later appearance of the motif compares with its first statement:
 * the same notes, the same notes moved by an interval, the same rhythm on
 * other pitches, the same pitches in another rhythm, or something else. It
 * reports what was written; whether to repeat or vary is the composer's call.
 * The last note's length is not compared, since a phrase may end it early or
 * hold it.
 */
export function compareMotif(motif: PlanMotifPlacement, score: Omit<PlanCheckInput, 'bassAtDownbeats'>, zh: boolean): { report?: string; warnings: string[] } {
  const voice = layerName(motif.voice);
  const notes = score.notes.filter(note => layerName(note.voice) === voice && note.pitches.length);
  if (!notes.length) {
    return { warnings: [zh
      ? `plan.motif 指向声部 ${motif.voice}，但这次的谱子里没有它：写明动机所在的 V: 声部。`
      : `plan.motif names voice ${motif.voice}, which this score does not have: name the V: voice the motif sounds in.`] };
  }
  const beyond = motif.bars.filter(bar => bar + motif.length - 1 > score.bars);
  if (beyond.length) {
    return { warnings: [zh
      ? `plan.motif 的小节 ${beyond.join('、')} 加上长度 ${motif.length} 超出了谱子（共 ${score.bars} 小节，弱起算第 1 小节）。`
      : `plan.motif bars ${beyond.join(', ')} with length ${motif.length} run past the score (${score.bars} bars, a pickup counted as bar 1).`] };
  }
  const [first, ...later] = motif.bars;
  const original = statement(notes, first, motif.length);
  if (!original.length) {
    return { warnings: [zh
      ? `plan.motif 说动机在第 ${first} 小节首次出现，但 ${motif.voice} 在那里没有起音。`
      : `plan.motif says the motif is first stated in bar ${first}, but ${motif.voice} starts no note there.`] };
  }
  const describe = (bar: number): string => {
    const take = statement(notes, bar, motif.length);
    if (!take.length) return zh ? `第 ${bar} 小节 没有起音` : `bar ${bar}: no notes`;
    const sameCount = take.length === original.length;
    const sameRhythm = sameCount && take.every((note, i) => Math.abs(note.at - original[i].at) < SAME_TIME
      && (i === take.length - 1 || Math.abs(note.length - original[i].length) < SAME_TIME));
    const shift = sameCount ? take[0].top - original[0].top : NaN;
    const moved = sameCount && take.every((note, i) => note.top - original[i].top === shift);
    const samePitches = sameCount && take.every((note, i) => note.top === original[i].top);
    // The same contour within a semitone per step: a sequence that follows the key rather than an exact transposition.
    const sameContour = sameCount && take.every((note, i) => i === 0
      || Math.abs((note.top - take[i - 1].top) - (original[i].top - original[i - 1].top)) <= 1);
    const what = sameRhythm && moved
      ? shift === 0 ? (zh ? '原样' : 'the same')
        : zh ? `原样整体${shift > 0 ? '上' : '下'}移 ${Math.abs(shift)} 个半音` : `the same, moved ${shift > 0 ? 'up' : 'down'} ${Math.abs(shift)} semitones`
      : sameRhythm && sameContour
        ? zh ? `节奏与轮廓相同，起音${shift > 0 ? '高' : '低'} ${Math.abs(shift)} 个半音` : `same rhythm and contour, starting ${Math.abs(shift)} semitones ${shift > 0 ? 'higher' : 'lower'}`
      : sameRhythm ? (zh ? '节奏相同，音高不同' : 'same rhythm, other pitches')
        : samePitches ? (zh ? '音高相同，节奏不同' : 'same pitches, other rhythm')
          : zh ? `不同（${take.length} 个音，首次出现是 ${original.length} 个）` : `different (${take.length} notes; the first statement has ${original.length})`;
    return zh ? `第 ${bar} 小节 ${what}` : `bar ${bar}: ${what}`;
  };
  const where = zh ? `${motif.voice} 第 ${first} 小节起 ${motif.length} 小节` : `${motif.voice}, ${motif.length} bar${motif.length > 1 ? 's' : ''} from bar ${first}`;
  const report = later.length
    ? (zh ? `动机（${where}）各次出现与首次相比：${later.map(describe).join('；')}。` : `Motif (${where}), each appearance against the first: ${later.map(describe).join('; ')}.`)
    : (zh ? `动机（${where}）在 plan 中只出现一次。` : `Motif (${where}) appears only once in the plan.`);
  return { report, warnings: [] };
}

/** Where the score and its plan disagree: bar counts, the harmony grid, the bass on downbeats, the lead voice. */
export function checkPlan(plan: ScorePlan, score: PlanCheckInput, zh: boolean): string[] {
  const warnings: string[] = [];
  const matches = (count: number) => count === score.bars || (score.pickup && count === score.bars - 1);
  const planned = plan.sections.reduce((sum, section) => sum + section.bars, 0);
  if (!matches(planned)) {
    warnings.push(zh
      ? `plan 的段落共 ${planned} 小节，谱子有 ${score.bars} 小节：改谱子或段落表，让两者一致。`
      : `The plan's ${plan.shape === 'form' ? 'form' : 'sections'} add${plan.shape === 'form' ? 's' : ''} up to ${planned} bars but the score has ${score.bars}: make them agree.`);
  }
  if (plan.harmony !== undefined) warnings.push(...checkHarmony(plan.harmony, score, matches, zh));
  if (plan.melody) warnings.push(...checkMelody(plan.melody, score, zh));
  return warnings;
}

/** The harmony grid against the score: its length, and the lowest note on each downbeat. */
function checkHarmony(harmony: string, score: PlanCheckInput, matches: (count: number) => boolean, zh: boolean): string[] {
  const cells = harmonyCells(harmony);
  if (!matches(cells.length)) {
    return [zh
      ? `plan.harmony 有 ${cells.length} 格，谱子有 ${score.bars} 小节：每小节一格（一小节两个和弦写在同一格里）。`
      : `plan.harmony has ${cells.length} cells but the score has ${score.bars} bars: one cell per bar (two chords in a bar share a cell).`];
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
  if (!mismatches.length) return [];
  return [zh
    ? `这些小节强拍上的最低音不是计划和弦的音（小节: 和弦 / 低音）：${mismatches.join('；')}。是转位就在 plan 里写成分数和弦（如 C/E），否则改低音或改计划。`
    : `The lowest note on these downbeats is not in the planned chord (bar: chord / bass): ${mismatches.join('; ')}. For an inversion write a slash chord in the plan (e.g. C/E); otherwise fix the bass or the plan.`];
}

/**
 * The musical decisions of a written score, for Router's progress messages:
 * key, meter and tempo from the ABC header, the motif (sections shape), the
 * section table, the voices with their sounds, the lead voice and the notes
 * the plan names for it, and the opening harmony. It stands in for a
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
  const motif = plan.motif && [plan.motif.contour, plan.motif.rhythm, plan.motif.character].filter(Boolean).join('; ');
  const sections = plan.sections
    .map(s => {
      const facts = [`${s.bars} bars`, s.energy !== undefined && `energy ${s.energy}`, s.development].filter(Boolean).join(', ');
      const words = s.note ?? s.about;
      return `${s.name} (${facts}${words ? `: ${words}` : ''})`;
    })
    .join(' → ');
  const voices = [...abc.matchAll(/^V:\s*(\S+)([^\n]*)$/gm)]
    .map(([, id, rest]) => {
      const sound = /\bsound=(\S+)/.exec(rest)?.[1];
      const name = /\bname="([^"]*)"/.exec(rest)?.[1];
      return `${id}${sound ? ` on ${sound}` : ''}${name ? ` (${name})` : ''}`;
    });
  const grid = (value: string) => {
    const cells = harmonyCells(value);
    return cells.slice(0, 16).join(' | ') + (cells.length > 16 ? ` | … (${cells.length} bars)` : '');
  };
  const placement = plan.motifPlacement;
  const placementLine = placement
    && `Motif: ${placement.voice}, ${placement.length} bar${placement.length > 1 ? 's' : ''} at bars ${placement.bars.join(', ')}${placement.about ? ` — ${placement.about}` : ''}.`;
  const lead = plan.melody;
  const leadLine = !lead ? undefined
    : lead.outline !== undefined ? `Melody outline (${lead.voice}): | ${grid(lead.outline)} |`
      : `Lead: ${lead.voice}${lead.anchors?.length ? `, ${lead.anchors.map(({ bar, note }) => `${note} in bar ${bar}`).join(', ')}` : ''}.`;
  return [
    `Score: ${basics}.`,
    ...(motif ? [`Motif: ${motif}.`] : []),
    ...(placementLine ? [placementLine] : []),
    `Sections: ${sections}.`,
    ...(voices.length ? [`Voices: ${voices.join(', ')}.`] : []),
    ...(leadLine ? [leadLine] : []),
    ...(plan.harmony !== undefined ? [`Harmony: | ${grid(plan.harmony)} |`] : []),
  ].join('\n').slice(0, 1800);
}
