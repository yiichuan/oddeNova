import {
  CODEX_TRACE_ID_HEADER,
  HEADER_TIMEOUT_MS,
  awaitWithSignal,
  createTimeoutSignal,
} from '../../shared/codex-stream';
import { getAccessToken } from './auth-service';
import { CodexClientError, CodexStreamError } from './codex-error';

export async function cloudPost(
  route: string,
  body: object,
  signal: AbortSignal,
  options?: { traceId?: string; headerTimeoutMs?: number; uiLanguage?: string; userSignal?: AbortSignal },
) {
  let owner: string | undefined;
  if ('sessionId' in body) {
    const [key] = JSON.parse(String(body.sessionId));
    if (typeof key !== 'string' || !key.startsWith('user:') || !key.slice(5))
      throw new CodexClientError('sign_in_required', { status: 401 });
    owner = key.slice(5);
  }
  const headerTimeoutMs = options?.headerTimeoutMs ?? HEADER_TIMEOUT_MS;
  const authBound = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
    ? createTimeoutSignal(headerTimeoutMs)
    : undefined;
  const authSignals = [signal, options?.userSignal, authBound?.signal].filter((s): s is AbortSignal => Boolean(s));
  let token: string | null;
  try {
    token = await awaitWithSignal(
      getAccessToken(owner),
      authSignals.length ? AbortSignal.any(authSignals) : undefined,
    );
  } catch (error) {
    if (authBound?.signal.aborted && !signal.aborted && !options?.userSignal?.aborted) {
      throw new CodexStreamError('header_timeout', {
        uiLanguage: options?.uiLanguage,
        traceId: options?.traceId,
        reason: 'reply_timeout',
        uncertainOutcome: false,
      });
    }
    throw error;
  } finally {
    authBound?.clear();
  }
  if (!token) return new Response(null, { status: 401 });
  const send = async (action: string, payload: string) => {
    const headerController = new AbortController();
    let headerTimedOut = false;
    const timer = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
      ? setTimeout(() => {
        headerTimedOut = true;
        headerController.abort(new DOMException('Header timeout', 'TimeoutError'));
      }, headerTimeoutMs)
      : undefined;
    try {
      const fetchSignal = timer !== undefined ? AbortSignal.any([signal, headerController.signal]) : signal;
      return await fetch('/api/console?codex=' + action, {
        method: 'POST', signal: fetchSignal, cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          ...(options?.traceId && { [CODEX_TRACE_ID_HEADER]: options.traceId }),
        },
        body: payload,
      });
    } catch (error) {
      if (headerTimedOut && !signal.aborted) {
        throw new CodexStreamError('header_timeout', {
          uiLanguage: options?.uiLanguage,
          traceId: options?.traceId,
          reason: 'reply_timeout',
          uncertainOutcome: false,
        });
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  const json = JSON.stringify(body);
  if (['turn', 'router', 'run', 'run-control'].includes(route)) {
    const bytes = new TextEncoder().encode(json);
    if (bytes.length > 4_000_000) {
      if (bytes.length > 43_000_000) return new Response(null, { status: 413 });
      const id = crypto.randomUUID().replaceAll('-', '');
      const count = Math.ceil(bytes.length / 3_000_000);
      for (let i = 0; i < count; i++) {
        const chunk = bytes.subarray(i * 3_000_000, (i + 1) * 3_000_000);
        let binary = '';
        for (let j = 0; j < chunk.length; j += 32768)
          binary += String.fromCharCode(...chunk.subarray(j, j + 32768));
        const result = await send('chunk', JSON.stringify({ id, i, data: btoa(binary) }));
        if (!result.ok) return result;
      }
      return send(route, JSON.stringify({ parts: { id, count } }));
    }
  }
  return send(route, json);
}
