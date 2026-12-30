// Which tracks of a piece can be exported on their own, and the code that
// plays only some of them. Tracks come from the score model, so every way of
// writing a piece it recognises works: `stack(...)`, `$:` and `arrange(...)`.

import { analyzeScore, trackExpressions, type ScoreModel } from '../agent/score-model';

/** One exported file: its name, the tracks mixed into it, and an optional explicit filename stem (no extension). */
export interface ExportStem {
  name: string;
  tracks: string[];
  filename?: string;
}

export type ExportTrackExclusion = '' | 'muted' | 'not-solo';

export interface ExportTrackInfo {
  id: string;
  name: string;
  /** 1-based position in source order, used for ordered ZIP stem numbering. */
  index: number;
  muted: boolean;
  solo: boolean;
  excludedReason: ExportTrackExclusion;
}

export type ExportTrackMode = 'normal' | 'muted' | 'solo' | 'flat' | 'silent';

export interface ExportTrackAnalysis {
  mode: ExportTrackMode;
  tracks: ExportTrackInfo[];
  available: ExportTrackInfo[];
  mutedNames: string[];
  soloNames: string[];
}

export interface ExportTrackOptions {
  mutedTracks?: readonly string[];
  soloTracks?: readonly string[];
}

function isSeparableModel(model: ScoreModel): boolean {
  if (model.shape !== 'tracks' && model.shape !== 'sections') return false;
  // `hush()` clears the tracks registered before it, so the list would be wrong.
  if (model.replCalls.some(call => call.name === 'hush')) return false;
  // A section that is not a stack plays music no track accounts for, and that
  // music would sound in every exported track.
  if (model.sections.some(section => section.trackNames.length === 0 && section.name !== 'silence')) return false;
  return model.tracks.length > 0;
}

function separableTracks(model: ScoreModel): string[] {
  if (!isSeparableModel(model)) return [];
  return [...new Set(model.tracks.filter(track => !track.muted).map(track => track.name))];
}

/**
 * Inspects a piece's tracks together with code-level (`_$:`) mute state and
 * optional external mute/solo overrides.
 */
export function inspectExportTracks(code: string, options?: ExportTrackOptions): ExportTrackAnalysis {
  const model = analyzeScore(code);
  if (!isSeparableModel(model)) {
    return { mode: 'flat', tracks: [], available: [], mutedNames: [], soloNames: [] };
  }

  const externalMuted = new Set(options?.mutedTracks ?? []);
  const externalSolo = new Set(options?.soloTracks ?? []);

  // Deduplicate tracks in source order; a track is muted in code only when
  // every occurrence of it is muted (or it is externally muted).
  const byName = new Map<string, { name: string; mutedInCode: boolean }>();
  for (const track of model.tracks) {
    const existing = byName.get(track.name);
    if (!existing) {
      byName.set(track.name, { name: track.name, mutedInCode: track.muted });
    } else {
      existing.mutedInCode = existing.mutedInCode && track.muted;
    }
  }

  const unique = [...byName.values()];
  if (unique.length === 0) {
    return { mode: 'flat', tracks: [], available: [], mutedNames: [], soloNames: [] };
  }

  const effectiveSolo = new Set(
    unique
      .filter(track => externalSolo.has(track.name) && !(track.mutedInCode || externalMuted.has(track.name)))
      .map(track => track.name),
  );
  const hasSolo = effectiveSolo.size > 0;

  const tracks: ExportTrackInfo[] = unique.map((track, i) => {
    const muted = track.mutedInCode || externalMuted.has(track.name);
    const solo = hasSolo && effectiveSolo.has(track.name);
    const excludedReason: ExportTrackExclusion = muted
      ? 'muted'
      : hasSolo && !solo
        ? 'not-solo'
        : '';
    return {
      id: track.name,
      name: track.name,
      index: i + 1,
      muted,
      solo,
      excludedReason,
    };
  });

  const available = tracks.filter(track => track.excludedReason === '');
  const mutedNames = tracks.filter(track => track.muted).map(track => track.name);
  const soloNames = tracks.filter(track => track.solo).map(track => track.name);

  if (available.length === 0) {
    return { mode: 'silent', tracks, available, mutedNames, soloNames };
  }
  if (hasSolo) {
    return { mode: 'solo', tracks, available, mutedNames, soloNames };
  }
  if (mutedNames.length > 0) {
    return { mode: 'muted', tracks, available, mutedNames, soloNames };
  }
  // A single unmuted track is the whole piece — nothing to split into stems.
  if (tracks.length <= 1) {
    return { mode: 'flat', tracks: [], available: [], mutedNames: [], soloNames: [] };
  }
  return { mode: 'normal', tracks, available, mutedNames, soloNames };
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

/** Replaces OS-illegal filename characters while preserving Unicode (including CJK). */
export function sanitizeFilenameSegment(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.+$/, '').trim();
}

/** Strips repeated trailing export extensions such as `.wav`, `.mp3`, `.m4a`, `.zip`. */
export function stripExportExtensions(value: string): string {
  return value.trim().replace(/(?:\s*\.(?:wav|mp3|m4a|zip))+$/i, '').trim();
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

/** Ordered ZIP stem filenames (no extension): `01_RH`, `02_LH`, safe and deduplicated. */
export function orderedStemFilenames(tracks: readonly { index: number; name: string }[]): string[] {
  const used = new Set<string>();
  return tracks.map(({ index, name }) => {
    const prefix = String(index).padStart(2, '0');
    const safeTrack = sanitizeFilenameSegment(name) || `track_${prefix}`;
    const base = `${prefix}_${safeTrack}`;
    let unique = base;
    for (let suffix = 2; used.has(unique.toLowerCase()); suffix++) unique = `${base}_${suffix}`;
    used.add(unique.toLowerCase());
    return unique;
  });
}

/** Direct single-stem filename (no extension): `{base}_{track}`, safe on every OS. */
export function singleStemFilename(baseName: string, trackName: string): string {
  const safeBase = sanitizeFilenameSegment(baseName) || 'oddeNova';
  const safeTrack = sanitizeFilenameSegment(trackName) || 'track';
  return `${safeBase}_${safeTrack}`;
}
