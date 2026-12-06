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

export function containsCandidateSoundId(text: string, id: string): boolean {
  for (const match of text.matchAll(candidateSoundMarker)) {
    if (match[2] === id) return true;
  }
  return false;
}

export function keepCandidateSoundMarkers(text: string, allowed?: ReadonlySet<string>): string {
  return text.replace(candidateSoundMarker, (marker, label: string, id: string) =>
    allowed?.has(id) ? marker : label.trim());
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
  return (await index).get(id);
}
