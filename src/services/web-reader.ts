import { WEB_READER_PATH, type WebPage, type WebReaderRequest, type WebSearchAttempt, type WebSearchResponse } from '../../shared/web-reader';
import { getAccessToken } from './auth-service';

async function call<T>(request: WebReaderRequest, signal?: AbortSignal): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error('sign_in_required: no signed-in user in this app');
  signal?.throwIfAborted();
  const response = await fetch(WEB_READER_PATH, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = await response.json().catch(() => null) as (T & { code?: string; error?: string; attempts?: WebSearchAttempt[] }) | null;
  if (!response.ok || !body) {
    const reason = [body?.code, body?.error && body.error !== body.code ? body.error : undefined].filter(Boolean).join(': ');
    throw Object.assign(new Error(reason || `Web reader HTTP ${response.status}`), { status: response.status, attempts: body?.attempts });
  }
  return body;
}

export function readWebPage(url: string, signal?: AbortSignal, allowedUrls?: string[]): Promise<WebPage> {
  return call<WebPage>({ action: 'page', url, allowedUrls }, signal);
}

export function readWebImageWithCache(input: { url: string; page?: string; focus: string; allowedUrls?: string[] }, signal: AbortSignal) {
  return call<{ observation: string; image?: string }>({ action: 'image', ...input, cacheImage: true }, signal);
}

export async function readWebImage(input: { url: string; page?: string; focus: string; allowedUrls?: string[] }, signal?: AbortSignal): Promise<string> {
  const { observation } = await call<{ observation: string }>({ action: 'image', ...input }, signal);
  return observation;
}

export function searchWeb(query: string, allowedDomains: string[], signal?: AbortSignal): Promise<WebSearchResponse> {
  return call<WebSearchResponse>({ action: 'search', query, ...(allowedDomains.length && { allowedDomains }) }, signal);
}
