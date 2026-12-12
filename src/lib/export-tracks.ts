// Which tracks of a piece can be exported on their own, and the code that
// plays only some of them. Tracks come from the score model, so every way of
// writing a piece it recognises works: `stack(...)`, `$:` and `arrange(...)`.

import { analyzeScore, trackExpressions, type ScoreModel } from '../agent/score-model';

/** One exported file: its name and the tracks mixed into it. */
export interface ExportStem {
  name: string;
  tracks: string[];
}

function separableTracks(model: ScoreModel): string[] {
  if (model.shape !== 'tracks' && model.shape !== 'sections') return [];
  // `hush()` clears the tracks registered before it, so the list would be wrong.
  if (model.replCalls.some(call => call.name === 'hush')) return [];
  // A section that is not a stack plays music no track accounts for, and that
  // music would sound in every exported track.
  if (model.sections.some(section => section.trackNames.length === 0 && section.name !== 'silence')) return [];
  return [...new Set(model.tracks.filter(track => !track.muted).map(track => track.name))];
}

/** Names of the tracks that can be exported separately, in source order; empty when there are none. */
export function exportableTracks(code: string): string[] {
  return separableTracks(analyzeScore(code));
}

/**
 * The same piece with every track but `names` replaced by `silence`. Tempo,
 * shared bindings and whole-piece processing stay, so the tracks sound as they
 * do in the mix. Null when the piece lacks any of them.
 */
export function isolateTracks(code: string, names: readonly string[]): string | null {
  const model = analyzeScore(code);
  const available = separableTracks(model);
  if (!names.length || names.some(name => !available.includes(name))) return null;
  // A section used twice in the arrangement lists its tracks twice.
  const silenced = new Map(trackExpressions(model)
    .filter(track => !names.includes(track.name))
    .map(({ expression }) => [expression.start, expression.end]));
  let isolated = code;
  for (const [start, end] of [...silenced].sort(([a], [b]) => b - a)) {
    isolated = `${isolated.slice(0, start)}silence${isolated.slice(end)}`;
  }
  return isolated;
}

/** One file name per stem (no extension): `song - KICK`. Safe on every OS and unique in the set. */
export function stemFilenames(filename: string, stems: readonly string[]): string[] {
  const used = new Set<string>();
  return stems.map(stem => {
    // eslint-disable-next-line no-control-regex
    const name = `${filename} - ${stem}`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
    let unique = name;
    for (let suffix = 2; used.has(unique.toLowerCase()); suffix++) unique = `${name} ${suffix}`;
    used.add(unique.toLowerCase());
    return unique;
  });
}
