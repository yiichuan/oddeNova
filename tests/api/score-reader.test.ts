import { describe, expect, it, vi } from 'vitest';

const dnsLookupMock = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
vi.mock('../../src/services/auth-service', () => ({ getAccessToken: async () => 'token' }));
vi.mock('node:dns/promises', () => ({ lookup: (...args: unknown[]) => dnsLookupMock(...args) }));
vi.mock('undici', async importOriginal => {
  const actual = await importOriginal<typeof import('undici')>();
  return {
    ...actual,
    fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
  };
});
import {
  assertPublicUrl, extractScorePage, fetchPublic, imageSize, isBlockedAddress, nextInSeries, notationText, officialGlanceModel, parseGlance, publicLookup, readablePage, readScorePage, ScoreReaderError,
} from '../../server/score-reader';
import { readScorePages, scoreSources } from '../../src/services/score-reader';

const PAGE = new URL('https://scores.example.com/qupu/1.html');

describe('extractScorePage', () => {
  it('keeps the article score images in page order and drops logos, thumbnails and QR codes', () => {
    const html = `<html><head><meta charset="utf-8"><title>周杰伦《青花瓷》古筝简谱及伴奏_曲谱大全</title></head><body>
      <img src="/skin/images/logo.jpg" alt="曲谱网" width="280" height="70"/>
      <img alt="周杰伦《青花瓷》古筝简谱及伴奏" src="/uploads/allimg/240604/a.jpg" style="width: 900px; height: 1272px;" />
      <img alt="周杰伦《青花瓷》古筝简谱及伴奏" data-original="/uploads/allimg/240604/b.jpg" src="/loading.gif" style="width: 900px; height: 1272px;" />
      <img src="/skin/images/follow-weixin.jpg">
      <img src="/uploads/allimg/220816/c-lp.jpg" class="thumbnail" alt="《行者》古筝简谱">
      <img src="/skin/images/qrcode.png" width="140" height="140" alt="微信二维码"/>
    </body></html>`;
    const page = extractScorePage(html, PAGE);
    expect(page.title).toBe('周杰伦《青花瓷》古筝简谱及伴奏_曲谱大全');
    expect(page.images.map(image => image.url)).toEqual([
      'https://scores.example.com/uploads/allimg/240604/a.jpg',
      'https://scores.example.com/uploads/allimg/240604/b.jpg',
    ]);
    expect(page.images[0]).toMatchObject({ width: 900, height: 1272 });
    expect(page.notation).toBeUndefined();
  });
});

describe('scoreImages on a site whose captions share its boilerplate', () => {
  it('keeps this song\'s pages and drops the sidebar\'s other songs', () => {
    const lazy = (file: string, alt: string) => `<img class="lazyload" data-src="https://pic.example.com/${file}.jpg" src="data:image/gif;base64,R0lGOD" alt="${alt}">`;
    const html = `<title>青花瓷_通俗唱法乐谱_词曲:方文山 周杰伦_曲谱查询网</title>
      <img src="https://img.example.com/a.jpg" alt="青花瓷" /><img src="https://img.example.com/b.jpg" alt="青花瓷" />
      ${lazy('x1', '英雄_通俗唱法乐谱_词曲:李萌 程大兆')}${lazy('x2', '心里有爱就要说_通俗唱法乐谱_词曲:朝阳 阿罗')}
      ${lazy('x3', '想念的泪水_通俗唱法乐谱_词曲:袁晨光 郑连叶')}${lazy('x4', '眺望_通俗唱法乐谱_词曲:韩雪丽 南风')}`;
    expect(extractScorePage(html, PAGE).images.map(image => image.url)).toEqual(['https://img.example.com/a.jpg', 'https://img.example.com/b.jpg']);
  });
});

describe('notationText', () => {
  it('keeps jianpu lines with their key line and lyrics, and ABC bodies', () => {
    const text = [
      '发布于 2024-06-04 14:01 电话 2328585623',
      '1=A 4/4',
      '5 5 3 2 | 3 6, - 0 | 2 3 5 3 | 2 - - 0 |',
      '素胚勾勒出青花笔锋浓转淡',
      '5 5 3 2 | 3 5, - 0 | 2 3 5 2 | 1 - - 0 |',
      '相关推荐',
      '更多曲谱请关注本站',
      'X:1',
      'K:C',
      'CDEF GABc|',
    ].join('\n');
    expect(notationText(text)).toBe([
      '1=A 4/4',
      '5 5 3 2 | 3 6, - 0 | 2 3 5 3 | 2 - - 0 |',
      '素胚勾勒出青花笔锋浓转淡',
      '5 5 3 2 | 3 5, - 0 | 2 3 5 2 | 1 - - 0 |',
      'X:1',
      'K:C',
      'CDEF GABc|',
    ].join('\n'));
  });

  it('finds no notation in dates, times and phone numbers', () => {
    expect(notationText('2024-06-04 14:01\n2328585623\n电话 138 0013 8000')).toBeUndefined();
  });
});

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
      if (url.endsWith('/rebind')) throw new TypeError('fetch failed', { cause: new ScoreReaderError('blocked_host') });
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

describe('scoreSources', () => {
  it('picks the sources that say they hold a score, at most two', () => {
    const sources = [
      { title: '青花瓷 - 百度百科', url: 'https://baike.example.com/item/qinghuaci' },
      { title: '周杰伦《青花瓷》古筝简谱', url: 'https://a.example.com/1.html' },
      { title: 'Blue and White Porcelain sheet music', url: 'https://b.example.com/2' },
      { title: '青花瓷吉他谱', url: 'https://c.example.com/3' },
    ];
    expect(scoreSources(sources).map(source => source.url)).toEqual(['https://a.example.com/1.html', 'https://b.example.com/2']);
  });
});

describe('readScorePages', () => {
  it('reports every read, a failed one with its reason', async () => {
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => JSON.parse(init.body).url.includes('/ok')
      ? new Response(JSON.stringify({ url: 'https://a.example.com/ok', title: '简谱', images: [{ url: 'https://a.example.com/1.jpg' }] }))
      : new Response(JSON.stringify({ code: 'fetch_failed', error: 'UND_ERR_CONNECT_TIMEOUT' }), { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    const reads: unknown[] = [];
    const pages = await readScorePages([
      { title: '青花瓷简谱', url: 'https://a.example.com/ok' },
      { title: '青花瓷乐谱', url: 'https://b.example.com/down' },
    ], undefined, read => reads.push(read));
    vi.unstubAllGlobals();
    expect(pages.map(page => page.url)).toEqual(['https://a.example.com/ok']);
    expect(reads).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: { title: '青花瓷简谱', url: 'https://a.example.com/ok' }, page: expect.objectContaining({ title: '简谱' }) }),
      expect.objectContaining({ source: { title: '青花瓷乐谱', url: 'https://b.example.com/down' }, error: 'fetch_failed: UND_ERR_CONNECT_TIMEOUT' }),
    ]));
  });
});

/** A PNG header of the given size, enough for its type and dimensions to be read. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe('readablePage', () => {
  it('reads the page in order with each content image marked where it stands, with the words around it', () => {
    const html = `<head><title>江南-林俊杰</title></head><script>var x = '<img src="/no.png">';</script>
      <h1>江南-林俊杰</h1><img src="/pianomusic/1-small.jpg">
      <div class="MusicDiv"><a href="#" onClick="Show(1)"><img src="/pianomusic/1-w-b-1.png"></a><div>五线谱 4张</div></div>
      <a href="/Login"><img src="/img/user.png" class="avatar"></a><img src="/Login/verify" alt="点击刷新验证码">
      <img src="/icon/share.svg"><img src="/ad.png" width="120" height="60">`;
    const page = readablePage(html, new URL('https://piano.example.com/Piano-1.html'));
    expect(page.images.map(image => image.url)).toEqual([
      'https://piano.example.com/pianomusic/1-small.jpg', 'https://piano.example.com/pianomusic/1-w-b-1.png',
    ]);
    expect(page.images[1]).toMatchObject({ number: 2, after: '五线谱 4张' });
    expect(page.text).toBe('江南-林俊杰\n[image 1]\n[image 2]\n五线谱 4张');
  });
});

describe('image files', () => {
  it('reads PNG, GIF and JPEG sizes from their headers', () => {
    expect(imageSize(png(2500, 3400))).toEqual({ width: 2500, height: 3400 });
    expect(imageSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x20, 0x00]))).toEqual({ width: 16, height: 32 });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x0d, 0x48, 0x09, 0xc4, 0x03]);
    expect(imageSize(jpeg)).toEqual({ width: 2500, height: 3400 });
  });

  it('finds the next page of a numbered series', () => {
    expect(nextInSeries('https://a.example.com/m/0005710-w-b-1.png')).toBe('https://a.example.com/m/0005710-w-b-2.png');
    expect(nextInSeries('https://a.example.com/p_09.jpg')).toBe('https://a.example.com/p_10.jpg');
    expect(nextInSeries('https://a.example.com/2024.jpg')).toBeUndefined();
    expect(nextInSeries('https://a.example.com/cover.jpg')).toBeUndefined();
  });

  it('reads the glance answer leniently', () => {
    expect(parseGlance('```json\n{"scores":[{"image":2,"kind":"staff","about":"page 1"},{"image":"x"}],"note":"4 pages"}\n```'))
      .toEqual({ scores: [{ image: 2, kind: 'staff', about: 'page 1' }], note: '4 pages' });
    expect(parseGlance('no json')).toEqual({ scores: [] });
  });
});

describe('readScorePage with a vision model', () => {
  it('keeps the images the model sees as score pages and follows their numbered series', async () => {
    const html = `<title>江南-林俊杰</title><img src="/m/1-small.jpg"><img src="/m/1-w-b-1.png"><div>五线谱 3张</div>`;
    const vision: unknown[] = [];
    const fetchMock = vi.fn(async (input: URL | string, init?: { body?: string }) => {
      const url = String(input);
      if (url.includes('api.deepseek.com')) {
        vision.push(JSON.parse(init!.body!));
        return Response.json({ choices: [{ message: { content: '{"scores":[{"image":2,"kind":"staff","about":"江南, page 1 of 3"}],"note":"Only page 1 shown"}' } }] });
      }
      if (url.endsWith('.html')) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      if (/-w-b-[123]\.png$/.test(url) || url.endsWith('-small.jpg')) return new Response(png(2500, 3400), { headers: { 'content-type': 'image/png' } });
      return new Response('<html>not found</html>', { headers: { 'content-type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const page = await readScorePage('https://piano.example.com/Piano-1.html', AbortSignal.timeout(5000), officialGlanceModel('k'));
      expect(vision[0]).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' } });
      expect(page.images.map(image => [image.url.split('/').pop(), image.about])).toEqual([
        ['1-w-b-1.png', '江南, page 1 of 3'],
        ['1-w-b-2.png', 'page 2 of the series that starts with 1-w-b-1.png'],
        ['1-w-b-3.png', 'page 3 of the series that starts with 1-w-b-1.png'],
      ]);
      expect(page.imageNote).toBe('Only page 1 shown');
      expect(page.text).toContain('[image 2]\n五线谱 3张');
      const content = JSON.stringify((vision[0] as { messages: unknown[] }).messages[1]);
      expect(content).toContain('Image 2 · 2500×3400');
      expect(content).toContain('after it: 五线谱 3张');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('falls back to captions and sizes when the look fails', async () => {
    const html = `<title>青花瓷简谱</title><img alt="青花瓷简谱" src="/a.jpg" width="900" height="1272">`;
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => String(input).includes('openrouter.ai')
      ? new Response('busy', { status: 500 })
      : String(input).endsWith('.html') ? new Response(html, { headers: { 'content-type': 'text/html' } })
        : new Response(png(900, 1272), { headers: { 'content-type': 'image/png' } })));
    try {
      const page = await readScorePage('https://piano.example.com/1.html', AbortSignal.timeout(5000), { apiKey: 'k' });
      expect(page.images.map(image => image.url)).toEqual(['https://piano.example.com/a.jpg']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
