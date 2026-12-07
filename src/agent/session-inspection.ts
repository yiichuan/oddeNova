import { parseScore, summariseScore } from './parser';
import type { SessionVersion } from './router';
import { searchSamples } from './search-samples';
import type { createSampleRetriever } from './sample-retriever';
import { candidateSoundFromPlayback } from '../lib/conversation-sounds';

export async function inspectSoundCandidates(question: string, sampleSearch: ReturnType<typeof createSampleRetriever>, isZh: boolean) {
  const result = await searchSamples({ queries: [{ id: 'audition', query: question }] }, { sampleSearch, isZh });
  const groups = result.data?.results ?? [];
  return groups.flatMap(group => group.ok ? group.candidates : [])
    .filter(candidate => candidateSoundFromPlayback(candidate.playback)).slice(0, 3);
}

const MAX_SOURCE_LENGTH = 24_000;

function inspectVersion(version: SessionVersion) {
  const { code, revisionId } = version;
  const score = code.trim() ? summariseScore(parseScore(code)) : undefined;
  return {
    revisionId,
    // Stated outright: an absent score drops out of the JSON the models read,
    // and a reader left with only the question invents the score it asks about.
    empty: !code.trim(),
    score,
    source: code.slice(0, MAX_SOURCE_LENGTH),
    sourceTruncated: code.length > MAX_SOURCE_LENGTH,
  };
}

export function inspectSession(
  question: string,
  current: SessionVersion,
  previous?: SessionVersion,
) {
  return {
    kind: 'facts' as const,
    question,
    current: inspectVersion(current),
    previous: previous && inspectVersion(previous),
  };
}
