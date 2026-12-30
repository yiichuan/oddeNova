import {
  CODEX_TRACE_ID_HEADER,
  HEADER_TIMEOUT_MS,
  awaitWithSignal,
  createTimeoutSignal,
  isCachedAccessTokenUsable,
} from '../../shared/codex-stream';
import { getAccessToken } from './auth-service';
import { CodexClientError, CodexStreamError } from './codex-error';

export async function cloudPost(
  route: string,
  body: object,
  signal: AbortSignal,
  options?: {
    traceId?: string;
    headerTimeoutMs?: number;
    uiLanguage?: string;
    userSignal?: AbortSignal;
    preferredToken?: string;
    onToken?: (token: string) => void;
  },
) {
  let owner: string | undefined;
  if ('sessionId' in body) {
    const [key] = JSON.parse(String(body.sessionId));
    if (typeof key !== 'string' || !key.startsWith('user:') || !key.slice(5))
      throw new CodexClientError('sign_in_required', { status: 401 });
    owner = key.slice(5);
  }
  const headerTimeoutMs = options?.headerTimeoutMs ?? HEADER_TIMEOUT_MS;
  const resolveFreshToken = async (): Promise<string | null> => {
    const authBound = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
      ? createTimeoutSignal(headerTimeoutMs)
      : undefined;
    const authSignals = [signal, options?.userSignal, authBound?.signal].filter((s): s is AbortSignal => Boolean(s));
    try {
      const fresh = await awaitWithSignal(
        getAccessToken(owner),
        authSignals.length ? AbortSignal.any(authSignals) : undefined,
      );
      if (fresh) options?.onToken?.(fresh);
      return fresh;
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
  };
  let usedPreferredToken = false;
  let token: string | null;
  if (isCachedAccessTokenUsable(options?.preferredToken)) {
    usedPreferredToken = true;
    token = options!.preferredToken!;
  } else {
    token = await resolveFreshToken();
  }
  if (!token) return new Response(null, { status: 401 });
  const send = async (action: string, payload: string, activeToken = token!): Promise<Response> => {
    const headerController = new AbortController();
    let headerTimedOut = false;
    const timer = headerTimeoutMs > 0 && Number.isFinite(headerTimeoutMs)
      ? setTimeout(() => {
        headerTimedOut = true;
        headerController.abort(new DOMException('Header timeout', 'TimeoutError'));
      }, headerTimeoutMs)
      : undefined;
    let res: Response;
    try {
      const fetchSignal = timer !== undefined ? AbortSignal.any([signal, headerController.signal]) : signal;
      res = await awaitWithSignal(
        fetch('/api/console?codex=' + action, {
          method: 'POST', signal: fetchSignal, cache: 'no-store',
          headers: {
            Authorization: 'Bearer ' + activeToken,
            'Content-Type': 'application/json',
            ...(options?.traceId && { [CODEX_TRACE_ID_HEADER]: options.traceId }),
          },
          body: payload,
        }),
        fetchSignal,
      );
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
    // If a preferred cached token was rejected with 401, refresh once and retry.
    if (res.status === 401 && usedPreferredToken) {
      usedPreferredToken = false;
      const refreshed = await resolveFreshToken();
      if (!refreshed) return res;
      token = refreshed;
      return send(action, payload, refreshed);
    }
    return res;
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
