import { strudelNoteName } from './note-voice';
import { normalizeGmSampleNames } from './sample-allowlist';
import { loadSampleCatalog } from './sample-search';

export const CANDIDATE_SOUND_PREFIX = 'sample:';
export const CANDIDATE_LABEL_MAX_LENGTH = 48;
export const CANDIDATE_ID_MAX_LENGTH = 128;
/** Max interior characters inside `{label@sample:id}` (between `{` and `}`). */
export const CANDIDATE_MARKER_MAX_INNER_LENGTH =
  CANDIDATE_LABEL_MAX_LENGTH + 1 + CANDIDATE_SOUND_PREFIX.length + CANDIDATE_ID_MAX_LENGTH;

/** Target syntax inside a voice marker (`sample:<id>`), permissive enough to strip malformed model IDs. */
export const CANDIDATE_SOUND_TARGET_SOURCE = `${CANDIDATE_SOUND_PREFIX}[^{}@\\s]{1,${CANDIDATE_ID_MAX_LENGTH}}`;

// Keep these references in the message so replay and follow-up turns see the same candidate.
const candidateSoundMarker = new RegExp(
  `\\{([^{}@\\n]{1,${CANDIDATE_LABEL_MAX_LENGTH}})@${CANDIDATE_SOUND_PREFIX}([^{}@\\s]{1,${CANDIDATE_ID_MAX_LENGTH}})\\}`,
  'g',
);
const validCandidateSoundId = new RegExp(`^[\\w-]{1,${CANDIDATE_ID_MAX_LENGTH}}$`);

export function isValidCandidateSoundId(id: string): boolean {
  return validCandidateSoundId.test(id);
}

export function extractCandidateSoundId(target: string): string | null {
  return target.startsWith(CANDIDATE_SOUND_PREFIX) ? target.slice(CANDIDATE_SOUND_PREFIX.length) : null;
}

export function hasCandidateSoundMarker(text: string): boolean {
  candidateSoundMarker.lastIndex = 0;
  return candidateSoundMarker.test(text);
}

export function candidateSoundIds(text: string): string[] {
  return Array.from(text.matchAll(candidateSoundMarker), m => m[2]).filter(isValidCandidateSoundId);
}

export function containsCandidateSoundId(text: string, id: string): boolean {
  for (const match of text.matchAll(candidateSoundMarker)) {
    if (match[2] === id) return true;
  }
  return false;
}

export function keepCandidateSoundMarkers(
  text: string,
  allowed?: ReadonlySet<string> | ReadonlyMap<string, string>,
): string {
  return text.replace(candidateSoundMarker, (marker, label: string, id: string) => {
    if (!allowed) return label.trim();
    if ('get' in allowed) {
      const resolved = allowed.get(id);
      return resolved ? `{${label}@${CANDIDATE_SOUND_PREFIX}${resolved}}` : label.trim();
    }
    return allowed.has(id) ? marker : label.trim();
  });
}

/** Replace current-turn candidate variantIds with short handles (`c1`, `c2`, ...) for the model. */
export function aliasSoundCandidates<T extends { variantId: string }>(candidates: readonly T[]): {
  candidates: T[];
  resolveIds: Map<string, string>;
} {
  const resolveIds = new Map<string, string>();
  const aliased = candidates.map((candidate, index) => {
    const handle = `c${index + 1}`;
    resolveIds.set(handle, candidate.variantId);
    // Also accept the real variantId in case the model echoes it verbatim.
    resolveIds.set(candidate.variantId, candidate.variantId);
    return { ...candidate, variantId: handle };
  });
  return { candidates: aliased, resolveIds };
}

/**
 * Compact `{label@sample:<id>}` markers in assistant history messages into short handles (`s1`, `s2`, ...)
 * so the Router does not have to copy long hashes when returning `sampleCandidateId`.
 */
export function aliasHistoryCandidateSounds<T extends { role: string; content?: unknown }>(
  history: readonly T[],
): {
  history: T[];
  resolveId: (id: string) => string | undefined;
} {
  const realToHandle = new Map<string, string>();
  const handleToReal = new Map<string, string>();
  const aliased = history.map(message => {
    if (message.role !== 'assistant' || typeof message.content !== 'string') return message;
    const content = message.content.replace(candidateSoundMarker, (_marker, label: string, id: string) => {
      let handle = realToHandle.get(id);
      if (!handle) {
        handle = `s${realToHandle.size + 1}`;
        realToHandle.set(id, handle);
        handleToReal.set(handle, id);
      }
      return `{${label}@${CANDIDATE_SOUND_PREFIX}${handle}}`;
    });
    return content === message.content ? message : { ...message, content };
  });
  return {
    history: aliased,
    resolveId: id => handleToReal.get(id) ?? (realToHandle.has(id) ? id : undefined),
  };
}

export interface CandidateSound {
  sound: string;
  variant?: number;
  note?: string;
  playback: string;
}

export interface PlayedSound {
  sound: string;
  variant: number;
}

export function formatScoreVoiceSound(candidate: Pick<CandidateSound, 'sound' | 'variant'>): string {
  return candidate.variant === undefined ? candidate.sound : `${candidate.sound}:${candidate.variant}`;
}

export function matchesCandidateSound(
  played: PlayedSound,
  candidate: Pick<CandidateSound, 'sound' | 'variant'>,
): boolean {
  return normalizeGmSampleNames(played.sound.toLowerCase()) === normalizeGmSampleNames(candidate.sound.toLowerCase())
    && played.variant === (candidate.variant ?? 0);
}

export function candidateSoundFromPlayback(playback: string): CandidateSound | null {
  // Catalog playback either names a one-shot/preset or plays a pitched recording at its root.
  const match = /^(?:note\("([A-Ga-g][#bs♯♭]?-?\d)"\)\.)?s\("([\w-]+)(?::(\d+))?"\)$/.exec(playback);
  if (!match) return null;
  const [, note, sound, variant] = match;
  return { sound, ...(variant !== undefined && { variant: Number(variant) }),
    ...(note && { note: strudelNoteName(note.replace('s', '#')) }), playback };
}

let index: Promise<Map<string, CandidateSound>> | undefined;

export async function findCandidateSound(id: string): Promise<CandidateSound | undefined> {
  index ??= loadSampleCatalog().then(catalog => {
    const sounds = new Map<string, CandidateSound>();
    for (const sample of catalog.samples) {
      for (const variant of sample.variants) {
        const sound = candidateSoundFromPlayback(variant.playback);
        if (sound) sounds.set(variant.id, sound);
      }
    }
    return sounds;
  }).catch(error => { index = undefined; throw error; });
  const sounds = await index;
  const legacyPrefix = /^([a-f0-9]{12})[a-f0-9]{52}$/.exec(id)?.[1];
  return sounds.get(id) ?? (legacyPrefix ? sounds.get(legacyPrefix) : undefined);
}
