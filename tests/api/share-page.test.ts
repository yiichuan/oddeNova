import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/share-page.js';
import { list } from '@vercel/blob';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

vi.mock('@vercel/blob', () => ({
  list: vi.fn(),
}));

const appShell = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta name="description" content="old description" />
    <meta property="og:title" content="old title" />
    <meta property="og:description" content="old og description" />
    <meta property="og:url" content="https://oddenova.com/" />
    <meta property="og:image" content="https://oddenova.com/old.png" />
    <meta name="twitter:title" content="old twitter title" />
    <meta name="twitter:description" content="old twitter description" />
    <meta name="twitter:image" content="https://oddenova.com/old.png" />
    <title>old page title</title>
  </head>
  <body><div id="root"></div></body>
</html>`;

function makeResponse() {
  return {
    statusCode: 0,
    body: '',
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    send(body: string) {
      this.body = body;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
  };
}

describe('share-page handler', () => {
  beforeEach(() => {
    vi.mocked(list).mockReset();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(appShell, { status: 200 })));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders fallback share HTML when blob lookup fails', async () => {
    vi.mocked(list).mockRejectedValue(new Error('missing blob token'));
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { id: 'abc123' },
      headers: { host: 'www.oddenova.com', 'x-forwarded-proto': 'https' },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect(res.body).toContain('property="og:url" content="https://www.oddenova.com/s/abc123"');
    expect(res.body).toContain('property="og:image" content="https://www.oddenova.com/oddenova-og.png?v=c1189f30"');
    expect(res.body).toContain('name="twitter:image" content="https://www.oddenova.com/oddenova-og.png?v=c1189f30"');
    expect(res.body).toContain('content="oddeNova | Vibe Your Music, Live"');
  });

  it.each([
    {
      scenario: 'Chinese title',
      payload: { locale: 'zh-CN', title: '雨夜里的松弛 Lo-fi' },
      lang: 'zh-CN', title: '雨夜里的松弛 Lo-fi',
      description: 'oddeNova 即兴 vibe 音乐，让灵感，自由发声',
    },
    {
      scenario: 'English title with HTML characters',
      payload: { locale: 'en', title: 'Rain & "Night" <Lo-fi>' },
      lang: 'en', title: 'Rain &amp; &quot;Night&quot; &lt;Lo-fi&gt;',
      description: 'oddeNova Plain text → Rich music',
    },
    {
      scenario: 'English share with a blank title',
      payload: { locale: 'en', title: '   ' },
      lang: 'en', title: 'oddeNova | Vibe Your Music, Live',
      description: 'oddeNova Plain text → Rich music',
    },
    {
      scenario: 'legacy share without a locale or title',
      payload: {},
      lang: 'zh-CN', title: 'oddeNova | Vibe Your Music, Live',
      description: 'oddeNova 即兴 vibe 音乐，让灵感，自由发声',
    },
  ])('renders the blob metadata in the returned HTML for $scenario', async ({ payload, lang, title, description }) => {
    const blob = 'https://blob.example/shares/share123.json';
    vi.mocked(list).mockResolvedValue({ blobs: [{ url: blob }] } as never);
    // Older app shells split attributes across lines and omitted the image tags.
    const shell = appShell
      .replaceAll('description" content=', 'description"\n      content=')
      .replace(/<meta [^>]*:image"[^>]*>/g, '');
    const fetchShare = vi.fn(async (input: string | URL | Request) => {
      if (String(input) === blob) {
        return Response.json({ version: 1, code: 's("bd")', messages: [], sharedAt: 1_754_665_200_000, ...payload });
      }
      return new Response(shell, { status: 200 });
    });
    vi.stubGlobal('fetch', fetchShare);
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { id: 'share123' },
      headers: { host: 'www.oddenova.com', 'x-forwarded-proto': 'https' },
    } as never, res as never);

    expect(fetchShare).toHaveBeenCalledWith(blob);
    expect(console.error).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    const head = res.body.split('</head>')[0].replace(/\s+/g, ' ');
    expect(head).toContain(`<html lang="${lang}">`);
    expect(head).toContain(`<title>${title}</title>`);
    expect(head).toContain(`name="description" content="${description}"`);
    expect(head).toContain('property="og:url" content="https://www.oddenova.com/s/share123"');
    for (const [attr, prefix] of [['property', 'og'], ['name', 'twitter']]) {
      expect(head).toContain(`${attr}="${prefix}:title" content="${title}"`);
      expect(head).toContain(`${attr}="${prefix}:description" content="${description}"`);
      expect(head).toContain(`${attr}="${prefix}:image" content="https://www.oddenova.com/oddenova-og.png?v=c1189f30"`);
    }
    expect(head).not.toContain('old ');
  });

  it('does not depend on client src modules at runtime', () => {
    const source = readFileSync(fileURLToPath(new URL('../../api/share-page.ts', import.meta.url)), 'utf8');

    expect(source).not.toContain('../src/');
  });
});
