import { describe, expect, it, vi } from 'vitest';
import { userWebUrls } from '../../shared/web-reader';

const dnsLookupMock = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
vi.mock('node:dns/promises', () => ({ lookup: (...args: unknown[]) => dnsLookupMock(...args) }));
vi.mock('undici', async importOriginal => {
  const actual = await importOriginal<typeof import('undici')>();
  return {
    ...actual,
    fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
  };
});
import { assertPublicUrl, fetchPublic, isBlockedAddress, publicLookup, readWebPage, WebReaderError } from '../../server/web-reader';

describe('public address guard', () => {
  it('blocks private, loopback, link-local and mapped addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe']) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    expect(isBlockedAddress('93.184.216.34')).toBe(false);
    expect(isBlockedAddress('2606:4700::1111')).toBe(false);
    expect(isBlockedAddress('::ffff:5db8:d822')).toBe(false);
  });

  it('rejects other schemes, credentials, ports and private hosts', async () => {
    for (const url of ['file:///etc/passwd', 'ftp://example.com/a', 'https://user:pw@example.com/', 'http://example.com:8080/', 'http://127.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/']) {
      await expect(assertPublicUrl(url), url).rejects.toThrow();
    }
  });

  it('validates DNS inside publicLookup for single and all-address modes', async () => {
    const runLookup = (host: string, options: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => {
      publicLookup(host, options, (err, address, family) => {
        if (err) reject(err);
        else resolve(options.all ? address : { address, family });
      });
    });

    dnsLookupMock.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);
    await expect(runLookup('scores.example.com')).resolves.toEqual({ address: '93.184.216.34', family: 4 });

    dnsLookupMock.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700::1111', family: 6 },
    ]);
    await expect(runLookup('scores.example.com', { all: true })).resolves.toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700::1111', family: 6 },
    ]);

    dnsLookupMock.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    await expect(runLookup('rebind.example.com')).rejects.toMatchObject({ code: 'blocked_host' });

    dnsLookupMock.mockResolvedValueOnce([]);
    await expect(runLookup('missing.example.com')).rejects.toMatchObject({ code: 'host_not_found' });
  });

  it('fetches via the pinned-lookup dispatcher, blocks private redirects and unwraps lookup errors', async () => {
    dnsLookupMock.mockClear();
    const fetchMock = vi.fn(async (input: URL | string, init?: { dispatcher?: unknown }) => {
      expect(init?.dispatcher).toBeDefined();
      const url = String(input);
      if (url.endsWith('/start')) return new Response(null, { status: 302, headers: { location: 'https://scores.example.com/final' } });
      if (url.endsWith('/to-private')) return new Response(null, { status: 302, headers: { location: 'http://[::ffff:127.0.0.1]/secret' } });
      if (url.endsWith('/rebind')) throw new TypeError('fetch failed', { cause: new WebReaderError('blocked_host') });
      return new Response('ok', { headers: { 'content-type': 'text/plain' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const ok = await fetchPublic('https://scores.example.com/start', {
        accept: 'text/plain',
        maxBytes: 1024,
        signal: AbortSignal.timeout(5000),
      });
      expect(ok.url.href).toBe('https://scores.example.com/final');
      expect(new TextDecoder().decode(ok.bytes)).toBe('ok');
      // DNS lookup is performed only inside the Agent's connect.lookup, never pre-fetched separately.
      expect(dnsLookupMock).not.toHaveBeenCalled();

      await expect(fetchPublic('https://scores.example.com/to-private', {
        accept: 'text/plain',
        maxBytes: 1024,
        signal: AbortSignal.timeout(5000),
      })).rejects.toMatchObject({ code: 'blocked_host' });

      await expect(fetchPublic('https://scores.example.com/rebind', {
        accept: 'text/plain',
        maxBytes: 1024,
        signal: AbortSignal.timeout(5000),
      })).rejects.toMatchObject({ code: 'blocked_host' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});


describe('readWebPage', () => {
  it('returns text and image references in page order without a vision request', async () => {
    const fetchMock = vi.fn(async () => new Response(
      '<title>Music page</title><h1>Page 1</h1><img src="/one.png"><p>Page 2</p><img data-src="/two.png" alt="Page two">',
      { headers: { 'content-type': 'text/html' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const page = await readWebPage('https://music.example.com/p', new AbortController().signal);
      expect(page.title).toBe('Music page');
      expect(page.text).toBe('Page 1\n[image 1]\nPage 2\n[image 2]');
      expect(page.images).toMatchObject([
        { number: 1, url: 'https://music.example.com/one.png' },
        { number: 2, url: 'https://music.example.com/two.png', alt: 'Page two' },
      ]);
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('extracts explicit links while preserving queries, fragments aside, and balanced parentheses', () => {
  expect(userWebUrls('看 [谱子](https://EXAMPLE.org/a_(b)?v=2#bar) 和 <http://example.net/file.png>。nothttps://ignored.net https://user:pw@example.org/private'))
    .toEqual(['https://example.org/a_(b)?v=2', 'http://example.net/file.png']);
});

it('checks every redirect and rejects an unlisted initial URL before fetching', async () => {
  const start = 'https://example.org/start';
  const final = 'https://example.org/final?edition=2';
  const send = vi.fn()
    .mockImplementation((url: URL) => Promise.resolve(url.href === start
      ? new Response(null, { status: 302, headers: { location: '/final?edition=2#top' } })
      : new Response('Final', { headers: { 'content-type': 'text/plain' } })));
  vi.stubGlobal('fetch', send);
  const signal = new AbortController().signal;
  try {
    await expect(readWebPage(start, signal, new Set())).rejects.toMatchObject({ code: 'url_not_in_message' });
    expect(send).not.toHaveBeenCalled();
    await expect(readWebPage(start, signal, new Set([start]))).rejects.toMatchObject({ code: 'url_not_in_message' });
    expect(send).toHaveBeenCalledOnce();
    send.mockClear();
    await expect(readWebPage(start, signal, new Set([start, final]))).resolves.toMatchObject({ text: 'Final' });
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
