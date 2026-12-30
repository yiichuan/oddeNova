import { getAccessToken } from './auth-service';
import { CodexClientError } from './codex-error';

export async function cloudPost(route: string, body: object, signal: AbortSignal) {
  let owner: string | undefined;
  if ('sessionId' in body) {
    const [key] = JSON.parse(String(body.sessionId));
    if (typeof key !== 'string' || !key.startsWith('user:') || !key.slice(5))
      throw new CodexClientError('sign_in_required', { status: 401 });
    owner = key.slice(5);
  }
  const token = await getAccessToken(owner);
  if (!token) return new Response(null, { status: 401 });
  const send = (action: string, payload: string) => fetch('/api/console?codex=' + action, {
    method: 'POST', signal, cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: payload,
  });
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
