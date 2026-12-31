import { describe, expect, it, vi } from 'vitest';
import { inspectSession, inspectSoundCandidates } from '../session-inspection';
import type { createSampleRetriever } from '../sample-retriever';

describe('inspectSoundCandidates', () => {
  it('queries the audition role, keeps only playable candidates, ignores failed groups, and caps at 3', async () => {
    const sampleSearch = vi.fn().mockResolvedValue([
      {
        id: 'audition',
        ok: true,
        candidates: [
          { variantId: 'v1', name: 'oh', playback: 's("oh:0")', category: 'hi-hat', overview: 'a', detail: '' },
          { variantId: 'v-bad', name: 'fx', playback: 's("fx").room(1)', category: 'fx', overview: 'bad', detail: '' },
          { variantId: 'v2', name: 'hh', playback: 's("hh:1")', category: 'hi-hat', overview: 'b', detail: '' },
          { variantId: 'v3', name: 'piano', playback: 'note("c4").s("gm_piano:0")', category: 'keys', overview: 'c', detail: '' },
          { variantId: 'v4', name: 'bass', playback: 's("bass:0")', category: 'bass', overview: 'd', detail: '' },
        ],
      },
      { id: 'failed', ok: false, error: 'timeout' },
    ]);

    const candidates = await inspectSoundCandidates(
      'short airy hi-hat',
      sampleSearch as unknown as ReturnType<typeof createSampleRetriever>,
      true,
    );

    expect(sampleSearch).toHaveBeenCalledWith({
      queries: [{ id: 'audition', query: 'short airy hi-hat', limit: 3 }],
    });
    expect(candidates.map(candidate => candidate.variantId)).toEqual(['v1', 'v2', 'v3']);
  });

  it('returns an empty list when sample search fails', async () => {
    const sampleSearch = vi.fn().mockRejectedValue(new Error('offline'));
    const candidates = await inspectSoundCandidates(
      'warm pad',
      sampleSearch as unknown as ReturnType<typeof createSampleRetriever>,
      false,
    );
    expect(candidates).toEqual([]);
  });
});

describe('inspectSession', () => {
  it('summarizes non-empty code and omits score summary when code is blank', () => {
    const empty = inspectSession('what sounds are here?', { code: '   ', revisionId: 'rev-1' });
    expect(empty.current.score).toBeUndefined();
    expect(empty.previous).toBeUndefined();

    const populated = inspectSession(
      'compare versions',
      { code: 'setcps(0.5)\nstack(/* @layer drums */\ns("bd sd"))', revisionId: 'rev-2' },
      { code: 's("bd")', revisionId: 'rev-1' },
    );
    expect(populated.current.score?.layers.map(layer => layer.name)).toEqual(['drums']);
    expect(populated.previous?.revisionId).toBe('rev-1');
  });
});
