import type { SampleLookup } from '../../music/mcp/samples';
import type { StudioAudition, StudioSound } from '../../shared/studio-audition';

export const auditionOutputSchema = {
  type: 'object', additionalProperties: false, required: ['different', 'recommendations'],
  properties: {
    different: { type: 'boolean' },
    recommendations: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['id', 'reason'],
      properties: { id: { type: 'string' }, reason: { type: 'string' } },
    } },
  },
};

type Picks = ReturnType<SampleLookup['preview']>;

// Only a successful Picker submission authorizes playback. A malformed ranking
// loses the composer's ordering, never the catalog verification.
export function soundPreview(picks: Picks | undefined, answer: string, previous: string[] = []): StudioAudition {
  if (!picks?.verified) return { status: 'unavailable', candidates: [] };
  const byId = new Map(picks.choices.map(({ id, sound, description }) =>
    [id, { variantId: id, sound, description }] as const));
  let candidates: StudioSound[] = [...byId.values()];
  try {
    const result = JSON.parse(answer);
    if (result.different === true) {
      for (const id of previous) byId.delete(id);
      candidates = [...byId.values()];
    }
    if (typeof result.different === 'boolean' && Array.isArray(result.recommendations)) {
      const ranked: StudioSound[] = [];
      const seen = new Set<string>();
      for (const row of result.recommendations) {
        const pick = byId.get(row?.id);
        if (!pick || seen.has(row.id) || typeof row.reason !== 'string' || !row.reason.trim()
          || row.reason.length > 240 || /[{}\r\n]/.test(row.reason)) continue;
        seen.add(row.id);
        ranked.push({ ...pick, reason: row.reason.trim() });
      }
      if (ranked.length || !result.recommendations.length) candidates = ranked;
    }
  } catch { /* Use verified picks in catalog submission order. */ }
  return { status: candidates.length ? 'ready' : 'empty', candidates };
}
