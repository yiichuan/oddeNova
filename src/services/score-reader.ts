import { SCORE_READER_PATH, type ScorePage, type ScoreReaderRequest } from '../../shared/score-reader';
import type { WebSource } from './web-search';
import { getAccessToken } from './auth-service';

const SCORE_WORD = /谱|score|sheet|notation|\btabs?\b|简谱|曲谱|五线谱|乐谱|琴谱/i;
const MAX_SCORE_PAGES = 2;

async function call<T>(request: ScoreReaderRequest, signal?: AbortSignal): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error('sign_in_required: no signed-in user in this app');
  signal?.throwIfAborted();
  const response = await fetch(SCORE_READER_PATH, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = await response.json().catch(() => null) as (T & { code?: string; error?: string }) | null;
  if (!response.ok || !body) {
    const reason = [body?.code, body?.error && body.error !== body.code ? body.error : undefined].filter(Boolean).join(': ');
    throw new Error(reason || `Score reader HTTP ${response.status}`);
  }
  return body;
}

export function readScorePage(url: string, signal?: AbortSignal): Promise<ScorePage> {
  return call<ScorePage>({ action: 'page', url }, signal);
}

export async function readScoreImage(input: { url: string; page?: string; focus?: string }, signal?: AbortSignal): Promise<string> {
  const { transcription } = await call<{ transcription: string }>({ action: 'image', ...input }, signal);
  return transcription;
}

function decoded(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

/** The sources whose title or address says they hold a score, best first. */
export function scoreSources(sources: WebSource[]): WebSource[] {
  return sources.filter(source => SCORE_WORD.test(source.title) || SCORE_WORD.test(decoded(source.url))).slice(0, MAX_SCORE_PAGES);
}

/** How one score page read went: the page, or why it gave nothing. */
export interface ScorePageRead {
  source: WebSource;
  durationMs: number;
  page?: ScorePage;
  /** The read failed: the reader's reason. */
  error?: string;
}

/**
 * Reads the score pages among a search's sources; a page that cannot be read,
 * or holds no score, is left out. Every read, including a failed one, is
 * reported to onRead.
 */
export async function readScorePages(sources: WebSource[], signal?: AbortSignal,
  onRead?: (read: ScorePageRead) => void): Promise<ScorePage[]> {
  const pages = await Promise.all(scoreSources(sources).map(async source => {
    const started = performance.now();
    try {
      // The page text serves a read of the page; research keeps what the page offers toward the score.
      const { text: _text, ...page } = await readScorePage(source.url, signal);
      onRead?.({ source, durationMs: performance.now() - started, page });
      return page;
    } catch (error) {
      if (signal?.aborted) return undefined;
      onRead?.({ source, durationMs: performance.now() - started, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  }));
  signal?.throwIfAborted();
  return pages.filter((page): page is ScorePage => Boolean(page && (page.notation || page.images.length)));
}
