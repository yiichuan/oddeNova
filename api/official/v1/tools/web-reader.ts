import type { IncomingMessage, ServerResponse } from 'node:http';
import { authenticateUser } from '../../../../server/session-utils.js';
import { readWebImage, readWebPage, WebReaderError } from '../../../../server/web-reader.js';
import { readConsoleSettings, takeOpenRouterRequest } from '../../../../server/console-store.js';
import { openRouterLimits } from '../../../../server/official-model-route.js';
import { searchWeb, SearchFailure } from '../../../../server/web-search.js';
import { normalizeWebUrl, searchDomains } from '../../../../shared/web-reader.js';
import { VisionError } from '../../../../server/official-vision.js';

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
    if (size > MAX_BODY_BYTES) throw new WebReaderError('body_too_large');
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

function readAllowedUrls(value: unknown): ReadonlySet<string> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new WebReaderError('invalid_allowed_urls');
  const normalized = new Set<string>();
  for (const item of value) {
    const url = typeof item === 'string' ? normalizeWebUrl(item) : undefined;
    if (!url) throw new WebReaderError('invalid_allowed_urls');
    normalized.add(url);
  }
  return normalized;
}

/** Searches or reads web content for a signed-in user. */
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
    if (body?.action === 'search') {
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      const allowedDomains = searchDomains(body.allowedDomains);
      if (!query || query.length > 1000 || !allowedDomains) return send(400, { code: 'invalid_search' });
      phase = 'search';
      const found = await searchWeb({
        query, allowedDomains, signal: cancel.signal,
        takePrimaryRequest: async () => {
          const settings = await readConsoleSettings().catch(() => undefined);
          cancel.signal.throwIfAborted();
          return takeOpenRouterRequest(auth.user.id, openRouterLimits(settings).dailyRequests);
        },
      });
      if (!cancel.signal.aborted) send(200, found);
      return;
    }

    const url = text(body?.url, 2000);
    if (!url) return send(400, { code: 'invalid_url' });
    const allowedUrls = readAllowedUrls(body?.allowedUrls);

    if (body?.action === 'page') {
      phase = 'read_page';
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
      return send(200, await readWebPage(url, signal, allowedUrls));
    }
    if (body?.action === 'image') {
      phase = 'read_image';
      const focus = text(body.focus, 1200);
      if (!focus) return send(400, { code: 'missing_focus' });
      const settings = await readConsoleSettings().catch(() => undefined);
      if (!await takeOpenRouterRequest(auth.user.id, openRouterLimits(settings).dailyRequests)) {
        return send(429, { code: 'vision_limit_reached' });
      }
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(IMAGE_TIMEOUT_MS)]);
      const cacheImage = body.cacheImage === true && (await import('../../../../server/model-console.js')).consoleAdmins().has(auth.user.id);
      let image: string | undefined;
      const observation = await readWebImage({
        ...(cacheImage && { cacheImage: (data: string) => { image = data; } }),
        url,
        page: text(body.page, 2000),
        focus,
        allowedUrls,
        settings,
        signal,
      });
      return send(200, { observation, ...(image && { image }) });
    }
    send(400, { code: 'invalid_action' });
  } catch (error) {
    if (cancel.signal.aborted) return;
    if (error instanceof SearchFailure) return send(error.status, { code: error.code, attempts: error.attempts });
    if (error instanceof VisionError) return send(error.status === 429 ? 429 : 502, { code: 'vision_failed' });
    if (error instanceof WebReaderError) return send(422, { code: error.code, error: error.message });
    if (error instanceof DOMException && error.name === 'TimeoutError') return send(504, { code: 'timeout' });
    // A network failure's own code (a connect timeout, a refused or reset connection) says why the page could not be reached.
    const cause = (error as { cause?: { code?: unknown } } | undefined)?.cause?.code;
    const reason = typeof cause === 'string' ? cause : error instanceof Error ? error.name : 'unknown';
    console.warn('[web-reader] Request failed', { phase, reason });
    if (phase === 'authenticate') return send(503, { code: 'session_check_failed' });
    if (phase === 'read_body') return send(400, { code: 'invalid_body' });
    send(502, { code: 'fetch_failed', error: reason });
  } finally {
    res.removeListener('close', onClose);
  }
}
