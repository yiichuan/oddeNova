import { afterEach, expect, it, vi } from 'vitest';
import { Response } from 'undici';
import { serve } from '../music/runtime/host';
import * as samples from '../server/local-vcsl';

afterEach(() => { vi.restoreAllMocks(); });

it('stops a failed render and skips only the same VCSL file across render hosts in one turn', async () => {
  const upstream = vi.spyOn(samples, 'fetchLocalSample')
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockImplementation(async () => new Response('RIFF'));
  const failures = new Map<string, string>();
  for (const attempt of [1, 2, 3]) {
    const host = await serve(attempt === 3 ? undefined : failures);
    try {
      const get = (path: string) => fetch(new URL('/api/vcsl?path=' + path, host.url));
      const response = await get('Keys/C6.wav');
      if (attempt < 3) {
        expect(response.status).toBe(502);
        expect((await host.sampleFailure).message).toContain('C6.wav: HTTP 502');
        expect(upstream).toHaveBeenCalledTimes(1);
        if (attempt === 2) expect(await (await get('Other/C6.wav')).text()).toBe('RIFF');
      } else {
        expect(await response.text()).toBe('RIFF');
        expect(upstream).toHaveBeenCalledTimes(3);
      }
    } finally { host.close(); }
  }
});

it('cuts off a stalled sample download and reports the filename', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  vi.spyOn(samples, 'fetchLocalSample').mockImplementation(async (_url, _options, signal) => {
    deadline.abort();
    signal!.throwIfAborted();
    return new Response('unreachable');
  });
  const host = await serve();
  try {
    const result = await fetch(new URL('/api/vcsl?path=Keys/C5.wav', host.url));
    expect(result.status).toBe(502);
    expect(timeout).toHaveBeenCalledWith(12_000);
    expect((await host.sampleFailure).message).toContain('C5.wav: timeout');
  } finally { host.close(); }
});
