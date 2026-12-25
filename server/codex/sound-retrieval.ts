import { data, pickerCatalog } from '../../music/mcp/samples';
import type { AuditionRequest } from '../../shared/studio-audition';
import { STYLE_CATALOG } from '../../src/agent/styles/catalog';
import { candidateSoundFromPlayback, formatScoreVoiceSound } from '../../src/lib/conversation-sounds';
import { midiOf } from '../../src/lib/note-voice';
import type { SearchCatalog } from '../../src/lib/sample-search';

function playable(playback: string) {
  const candidate = candidateSoundFromPlayback(playback);
  return candidate && formatScoreVoiceSound(candidate);
}

async function previousSounds(ids: string[]) {
  if (!ids.length) return [];
  const wanted = new Set(ids.map(id => id.length === 64 ? id.slice(0, 12) : id));
  const sounds = new Map<string, string>();
  for (const sample of (await data<SearchCatalog>('catalog')).samples) {
    for (const variant of sample.variants) {
      if (!wanted.has(variant.id)) continue;
      const sound = playable(variant.playback);
      if (sound) sounds.set(variant.id, sound);
    }
  }
  return [...wanted].map(id => sounds.get(id));
}

// Share the immutable guide and file evidence, never a turn's opened IDs.
export async function openAudition(request: AuditionRequest) {
  const [catalog, previous] = await Promise.all([pickerCatalog(), previousSounds(request.previous)]);
  const { query } = request;
  const style = STYLE_CATALOG.find(s => [s.id, ...s.aliases, ...s.name.split(' / ')]
    .some(name => name.toLowerCase() === query.style?.toLowerCase()));
  const lookup = catalog.startLookup(style);
  const excluded = new Set(query.different ? previous : []);
  const pitch = midiOf(query.register ?? '');
  const target = Number.isFinite(pitch) ? pitch : request.targetMidi ?? 60;
  const allowed = new Map<string, { variantId: string; sound: string }>();
  const reads: { names: string[]; midi: number; added: number }[] = [];
  const opened = new Set<string>();

  function read(args: { names?: unknown; pitch?: unknown }) {
    const { names, pitch } = args;
    if (!Array.isArray(names) || !names.length || names.some(n => typeof n !== 'string'))
      return 'Expected names from the guide.';
    const midi = pitch === undefined ? target : typeof pitch === 'string' ? midiOf(pitch) : NaN;
    if (!Number.isFinite(midi)) return 'Expected a pitch such as C3.';
    const before = allowed.size;
    const lines: string[] = [];
    for (const name of new Set<string>(names)) {
      const group = lookup.filesFor(name);
      if (!group) {
        lines.push('Unknown name: ' + name);
        continue;
      }
      opened.add(name);
      // Select a recording for each playable preset, preserving every preset.
      const representatives = new Map<string, { distance: number; entry: typeof group.rows[number] }>();
      for (const entry of group.rows) {
        const v = entry.row.variant;
        const sound = playable(v.playback);
        if (!sound || excluded.has(sound)) continue;
        const note = midiOf(v.rootNote ?? '');
        const distance = Number.isFinite(note) ? Math.abs(note - midi) : Infinity;
        const current = representatives.get(sound);
        if (!current || distance < current.distance) representatives.set(sound, { distance, entry });
      }
      lines.push(group.heading);
      const start = lines.length;
      for (const [sound, { entry }] of representatives) {
        if (allowed.has(entry.id)) continue;
        allowed.set(entry.id, { variantId: entry.row.variant.id, sound });
        lines.push(entry.text);
      }
      if (lines.length === start) lines.push(representatives.size ? 'Already opened at this pitch.' : 'No eligible sounds.');
    }
    if (!before && allowed.size) lines.unshift(lookup.legend);
    reads.push({ names, midi, added: allowed.size - before });
    lines.push('Opened: ' + JSON.stringify([...opened]));
    return lines.join('\n');
  }
  return { guide: catalog.guide, genreMatches: lookup.genreMatches, previous, allowed, reads, read };
}
