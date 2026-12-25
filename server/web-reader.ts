import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch, type Response as UndiciResponse } from 'undici';
import { runOfficialVision, VISION_SYSTEM_PROMPT } from './official-vision.js';
import type { ConsoleSettings } from './console-store.js';
import { normalizeWebUrl, type WebPage } from '../shared/web-reader.js';

// Reads public web pages and inspects their images on request.
// Every fetch goes to a public http(s) host only, with size and time limits.

const MAX_REDIRECTS = 4;
const MAX_HTML_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export class WebReaderError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
  }
}

function requireAllowedUrl(url: string, allowedUrls?: ReadonlySet<string>): void {
  if (allowedUrls && !allowedUrls.has(normalizeWebUrl(url) ?? '')) {
    throw new WebReaderError('url_not_in_message', 'Only links supplied in the current user message can be read');
  }
}

// ----- Public-address guard -------------------------------------------------

function ipv4Blocked(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19));
}

export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return ipv4Blocked(ip);
  if (family !== 6) return true;
  const lower = ip.toLowerCase();
  const mappedDecimal = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mappedDecimal) return ipv4Blocked(mappedDecimal[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    return ipv4Blocked(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  return lower === '::' || lower === '::1'
    || /^f[cd]/.test(lower) // unique local
    || /^fe[89ab]/.test(lower) // link-local
    || /^ff/.test(lower) // multicast
    || lower.startsWith('64:ff9b:') || lower.startsWith('2001:db8:');
}

function parsePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebReaderError('invalid_url');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new WebReaderError('invalid_url');
  }
  if (url.port && url.port !== '80' && url.port !== '443') throw new WebReaderError('invalid_url');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) throw new WebReaderError('blocked_host');
  return url;
}

async function resolvePublicAddresses(host: string): Promise<LookupAddress[]> {
  const family = isIP(host);
  if (family) {
    if (isBlockedAddress(host)) throw new WebReaderError('blocked_host');
    return [{ address: host, family }];
  }
  const addresses = await lookup(host, { all: true }).catch(() => [] as LookupAddress[]);
  if (!addresses.length) throw new WebReaderError('host_not_found');
  if (addresses.some(entry => isBlockedAddress(entry.address))) throw new WebReaderError('blocked_host');
  return addresses;
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  const url = parsePublicUrl(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  await resolvePublicAddresses(host);
  return url;
}

/** Resolves a hostname once and rejects private/reserved targets before a socket connects. */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  resolvePublicAddresses(hostname).then(
    addresses => {
      const family = typeof options === 'number' ? options : options?.family;
      const filtered = family === 4 || family === 6
        ? addresses.filter(entry => entry.family === family)
        : addresses;
      if (!filtered.length) {
        callback(new WebReaderError('host_not_found'), '', 0);
        return;
      }
      if (typeof options === 'object' && options?.all) {
        (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, filtered);
      } else {
        callback(null, filtered[0].address, filtered[0].family);
      }
    },
    error => {
      callback(error instanceof Error ? error : new WebReaderError('host_not_found'), '', 0);
    },
  );
};

const publicAgent = new Agent({
  connect: { lookup: publicLookup },
});

async function readLimited(response: UndiciResponse, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) throw new WebReaderError('too_large');
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
    size += chunk.length;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new WebReaderError('too_large');
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** Fetches a public URL, validating DNS at connect time on every hop to prevent rebinding. */
export async function fetchPublic(raw: string, options: {
  accept: string;
  referer?: string;
  allowedUrls?: ReadonlySet<string>;
  maxBytes: number;
  signal: AbortSignal;
}): Promise<{ url: URL; contentType: string; bytes: Uint8Array; cacheable: boolean }> {
  let url = parsePublicUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    requireAllowedUrl(url.href, options.allowedUrls);
    let response: UndiciResponse;
    try {
      response = await undiciFetch(url, {
        dispatcher: publicAgent,
        redirect: 'manual',
        signal: options.signal,
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: options.accept,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...(options.referer ? { Referer: options.referer } : {}),
        },
      });
    } catch (error) {
      const cause = (error as { cause?: unknown } | undefined)?.cause;
      if (cause instanceof WebReaderError) throw cause;
      throw error;
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined);
      url = parsePublicUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new WebReaderError('fetch_failed', `HTTP ${response.status}`);
    }
    return {
      url,
      cacheable: !/\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') ?? ''),
      contentType: response.headers.get('content-type') ?? '',
      bytes: await readLimited(response, options.maxBytes),
    };
  }
  throw new WebReaderError('too_many_redirects');
}

// ----- HTML -----------------------------------------------------------------

function charsetOf(contentType: string, head: string): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  return (fromHeader || fromMeta || 'utf-8').toLowerCase();
}

export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  try {
    return new TextDecoder(charsetOf(contentType, head)).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", middot: '·', ndash: '–', mdash: '—' };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function attributesOf(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attributes[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attributes;
}

function pageText(html: string): string {
  return decodeEntities(html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|pre|section|article|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/\r/g, '')
    .replace(/[ \t\u3000]+/g, ' ');
}


/** An image on a page as a reader meets it: where it is, what it says of itself and the words around it. */
const MAX_PAGE_IMAGES = 24;
const MAX_PAGE_TEXT = 8000;
const CONTEXT_CHARS = 80;

function plain(html: string): string {
  return pageText(html).replace(/\s+/g, ' ').trim();
}

/**
 * The page as a reader sees it: its text in order, with each image that could
 * be inspected marked [image n] where it stands.
 */
export function readablePage(html: string, pageUrl: URL): { text: string; images: WebPage['images'] } {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|head|title)\b[\s\S]*?<\/\1>/gi, '');
  const images: WebPage['images'] = [];
  const seen = new Set<string>();
  const tags = [...body.matchAll(/<img\b[^>]*>/gi)];
  const marked: string[] = [];
  let last = 0;
  tags.forEach((match, index) => {
    const start = match.index ?? 0;
    marked.push(body.slice(last, start));
    last = start + match[0].length;
    if (images.length >= MAX_PAGE_IMAGES) return;
    const attributes = attributesOf(match[0]);
    const source = attributes['data-original'] || attributes['data-src'] || attributes['data-lazy-src']
      || attributes['data-actualsrc'] || attributes['data-url'] || attributes.src;
    if (!source || /^data:/i.test(source)) return;
    let url: URL;
    try {
      url = new URL(source, pageUrl);
    } catch {
      return;
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || /\.svg(\?|$)/i.test(url.pathname) || seen.has(url.href)) return;
    seen.add(url.href);
    // A link wrapping the image: the nearest <a href> opened before it and not yet closed.
    const lead = body.slice(Math.max(0, start - 600), start);
    const open = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>(?![\s\S]*<\/a>)[\s\S]*$/i.exec(lead)?.[1];
    let link: string | undefined;
    if (open && !/^(#|javascript:)/i.test(open)) {
      try {
        link = new URL(decodeEntities(open), pageUrl).href;
      } catch {
        link = undefined;
      }
    }
    const before = plain(body.slice(tags[index - 1] ? (tags[index - 1].index ?? 0) + tags[index - 1][0].length : 0, start)).slice(-CONTEXT_CHARS);
    const after = plain(body.slice(last, tags[index + 1]?.index ?? body.length)).slice(0, CONTEXT_CHARS);
    const alt = attributes.alt?.trim() || attributes.title?.trim() || undefined;
    const number = images.length + 1;
    images.push({ number, url: url.href, ...(alt && { alt }), ...(link && link !== url.href && { link }),
      ...(before && { before }), ...(after && { after }) });
    marked.push(`\n[image ${number}]\n`);
  });
  marked.push(body.slice(last));
  const text = pageText(marked.join('')).split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  return { text: text.length > MAX_PAGE_TEXT ? `${text.slice(0, MAX_PAGE_TEXT)}\n…` : text, images };
}

function imageType(bytes: Uint8Array, contentType: string): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return /^image\/(jpeg|png|gif|webp)/i.test(contentType) ? contentType.split(';')[0] : undefined;
}

export async function readWebPage(raw: string, signal: AbortSignal, allowedUrls?: ReadonlySet<string>): Promise<WebPage> {
  const { url, contentType, bytes } = await fetchPublic(raw, {
    accept: 'text/html,application/xhtml+xml,text/plain,image/*;q=0.8',
    maxBytes: MAX_HTML_BYTES,
    signal,
    allowedUrls,
  });
  if (imageType(bytes, contentType)) return { url: url.href, title: '', text: '', images: [{ number: 1, url: url.href }] };
  if (contentType && !/html|xml|text\/plain/i.test(contentType)) throw new WebReaderError('not_html');
  const html = decodeHtml(bytes, contentType);
  const title = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
    ?? /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? '').slice(0, 200);
  return { url: url.href, title, ...readablePage(html, url) };
}

export async function readWebImage(input: {
  cacheImage?: (data: string) => void;
  url: string;
  page?: string;
  focus: string;
  allowedUrls?: ReadonlySet<string>;
  settings?: ConsoleSettings;
  signal: AbortSignal;
}): Promise<string> {
  requireAllowedUrl(input.url, input.allowedUrls);
  let referer: string | undefined;
  if (input.page) {
    requireAllowedUrl(input.page, input.allowedUrls);
    try {
      referer = (await assertPublicUrl(input.page)).href;
    } catch {
      referer = undefined;
    }
  }
  const { contentType, bytes, cacheable } = await fetchPublic(input.url, {
    accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8', referer, maxBytes: MAX_IMAGE_BYTES, signal: input.signal,
    allowedUrls: input.allowedUrls,
  });
  const type = imageType(bytes, contentType);
  if (!type) throw new WebReaderError('not_image');
  const data = `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
  if (cacheable && bytes.length <= 2 * 1024 * 1024) input.cacheImage?.(data);
  return runOfficialVision({
    role: 'image', settings: input.settings, signal: input.signal, maxTokens: 8192,
    messages: [{ role: 'system', content: VISION_SYSTEM_PROMPT }, { role: 'user', content: [
      { type: 'image_url', image_url: { url: data } },
      { type: 'text', text: input.focus },
    ] }],
  });
}
