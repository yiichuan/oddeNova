import { strudelNoteName } from './note-voice';
import { loadSampleCatalog } from './sample-search';

// Keep these references in the message so replay and follow-up turns see the same candidate.
export const candidateSoundMarker = /\{([^{}@\n]{1,48})@sample:([^{}@\s]{1,128})\}/g;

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
