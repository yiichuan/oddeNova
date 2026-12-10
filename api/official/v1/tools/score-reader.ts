import type { IncomingMessage, ServerResponse } from 'node:http';
import { authenticateUser } from '../../../../server/session-utils.js';
import { officialGlanceModel, readScoreImage, readScorePage, ScoreReaderError } from '../../../../server/score-reader.js';
import { readConsoleSettings, takeOpenRouterRequest } from '../../../../server/console-store.js';
import { openRouterLimits } from '../../../../server/official-model-route.js';
import { VisionError } from '../../../../server/official-vision.js';
import { resolveOfficialApiKey } from '../../../../server/official-api-key.js';

export const config = { api: { bodyParser: false }, maxDuration: 120 };

const MAX_BODY_BYTES = 8 * 1024;
const PAGE_TIMEOUT_MS = 60_000;
const IMAGE_TIMEOUT_MS = 100_000;

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new ScoreReaderError('body_too_large');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

/** Reads a score page (its notation text and score images) or one score image, for a signed-in user. */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, body: unknown) => {
    if (res.destroyed || res.writableEnded) return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(JSON.stringify(body));
  };

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(405, { code: 'method_not_allowed' });
  }

  const cancel = new AbortController();
  const onClose = () => cancel.abort();
  res.once('close', onClose);
  let phase = 'authenticate';
  try {
    const auth = await authenticateUser(req);
    if (!auth) return send(401, { code: 'sign_in_required' });

    phase = 'read_body';
    const body = await readBody(req) as Record<string, unknown> | null;
    const url = text(body?.url, 2000);
    if (!url) return send(400, { code: 'invalid_url' });

    if (body?.action === 'page') {
      phase = 'read_page';
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
      // The page's score images are found by DeepSeek looking at them, on the official key the conversation uses.
      const officialKey = resolveOfficialApiKey();
      return send(200, await readScorePage(url, signal, officialKey ? officialGlanceModel(officialKey) : undefined));
    }
    if (body?.action === 'image') {
      phase = 'read_image';
      const settings = await readConsoleSettings().catch(() => undefined);
      if (!await takeOpenRouterRequest(auth.user.id, openRouterLimits(settings).dailyRequests)) {
        return send(429, { code: 'vision_limit_reached' });
      }
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(IMAGE_TIMEOUT_MS)]);
      const transcription = await readScoreImage({
        url,
        page: text(body.page, 2000),
        focus: text(body.focus, 600),
        settings,
        signal,
      });
      return send(200, { transcription });
    }
    send(400, { code: 'invalid_action' });
  } catch (error) {
    if (cancel.signal.aborted) return;
    if (error instanceof VisionError) return send(error.status === 429 ? 429 : 502, { code: 'vision_failed' });
    if (error instanceof ScoreReaderError) return send(error.code === 'vision_failed' ? 502 : 422, { code: error.code, error: error.message });
    if (error instanceof DOMException && error.name === 'TimeoutError') return send(504, { code: 'timeout' });
    // A network failure's own code (a connect timeout, a refused or reset connection) says why the page could not be reached.
    const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
    const reason = typeof cause === 'string' ? cause : error instanceof Error ? error.name : 'unknown';
    console.warn('[score-reader] Request failed', { phase, reason });
    if (phase === 'authenticate') return send(503, { code: 'session_check_failed' });
    if (phase === 'read_body') return send(400, { code: 'invalid_body' });
    send(502, { code: 'fetch_failed', error: reason });
  } finally {
    res.removeListener('close', onClose);
  }
}
