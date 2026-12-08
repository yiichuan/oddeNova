import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch, type Response as UndiciResponse } from 'undici';
import type { ScoreImage, ScorePage } from '../shared/score-reader.js';

// Reads score pages found on the web: the page's notation text and the images
// that look like score pages, and an image's notes through a vision model.
// Every fetch goes to a public http(s) host only, with size and time limits.

const MAX_REDIRECTS = 4;
const MAX_HTML_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_NOTATION_CHARS = 6000;
const MAX_IMAGES = 8;
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export class ScoreReaderError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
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
    throw new ScoreReaderError('invalid_url');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new ScoreReaderError('invalid_url');
  }
  if (url.port && url.port !== '80' && url.port !== '443') throw new ScoreReaderError('invalid_url');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) throw new ScoreReaderError('blocked_host');
  return url;
}

async function resolvePublicAddresses(host: string): Promise<LookupAddress[]> {
  const family = isIP(host);
  if (family) {
    if (isBlockedAddress(host)) throw new ScoreReaderError('blocked_host');
    return [{ address: host, family }];
  }
  const addresses = await lookup(host, { all: true }).catch(() => [] as LookupAddress[]);
  if (!addresses.length) throw new ScoreReaderError('host_not_found');
  if (addresses.some(entry => isBlockedAddress(entry.address))) throw new ScoreReaderError('blocked_host');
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
        callback(new ScoreReaderError('host_not_found'), '', 0);
        return;
      }
      if (typeof options === 'object' && options?.all) {
        (callback as (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void)(null, filtered);
      } else {
        callback(null, filtered[0].address, filtered[0].family);
      }
    },
    error => {
      callback(error instanceof Error ? error : new ScoreReaderError('host_not_found'), '', 0);
    },
  );
};

const publicAgent = new Agent({
  connect: { lookup: publicLookup },
});

async function readLimited(response: UndiciResponse, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes) throw new ScoreReaderError('too_large');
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
      throw new ScoreReaderError('too_large');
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
  maxBytes: number;
  signal: AbortSignal;
}): Promise<{ url: URL; contentType: string; bytes: Uint8Array }> {
  let url = parsePublicUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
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
      if (cause instanceof ScoreReaderError) throw cause;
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
      throw new ScoreReaderError('fetch_failed', `HTTP ${response.status}`);
    }
    return {
      url,
      contentType: response.headers.get('content-type') ?? '',
      bytes: await readLimited(response, options.maxBytes),
    };
  }
  throw new ScoreReaderError('too_many_redirects');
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

const JIANPU_CHAR = /[0-7\s|\-–—·.,'’()（）_#b♯♭♮^~/:：[\]{}<>]/u;

function looksLikeJianpu(line: string): boolean {
  const digits = (line.match(/[1-7]/g) ?? []).length;
  // Jianpu has no 8 or 9 and separates its notes; dates, times and phone numbers do not read as it.
  if (digits < 6 || /[89]/.test(line) || (line.match(/[\s|]/g) ?? []).length < 3 || /\d{1,2}:\d{2}/.test(line)) return false;
  const chars = Array.from(line.replace(/\s/g, ''));
  const notation = chars.filter(char => JIANPU_CHAR.test(char)).length;
  return notation / chars.length >= 0.75;
}

const ABC_HEADER = /^[XTMLKQVPRCw]:/;
const TAB_LINE = /^[eBGDAEbgda]\s?\|[-\d|hpbrx/\\~ ]{8,}/;
const KEY_LINE = /1\s*=\s*[#b♯♭]?[A-G]|\d\/\d\s*拍|[A-G]调/;

/** Lines that read as notation, with the lyric or label lines between them, in page order. */
export function notationText(text: string): string | undefined {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const notation = lines.map(line => looksLikeJianpu(line) || ABC_HEADER.test(line) || TAB_LINE.test(line));
  // ABC music lines follow its K: header.
  let inAbc = false;
  lines.forEach((line, index) => {
    if (/^K:/.test(line)) inAbc = true;
    else if (inAbc && !ABC_HEADER.test(line)) {
      inAbc = /^[A-Ga-gzxZ^_=[\]|:\d/ ,'"()<>.~!+-]+$/.test(line);
      if (inAbc) notation[index] = true;
    }
  });
  const kept: string[] = [];
  lines.forEach((line, index) => {
    // Lyrics between notation lines and the key or meter line just above them belong to the notation.
    const between = line.length < 120 && notation[index - 1] && notation[index + 1];
    const heading = KEY_LINE.test(line) && line.length < 80 && notation.slice(index + 1, index + 4).some(Boolean);
    if (notation[index] || between || heading) kept.push(line);
  });
  if (kept.filter(looksLikeJianpu).length < 2 && !kept.some(line => /^K:/.test(line)) && !kept.some(line => TAB_LINE.test(line))) return undefined;
  const joined = kept.join('\n');
  return joined.length > MAX_NOTATION_CHARS ? `${joined.slice(0, MAX_NOTATION_CHARS)}\n…` : joined;
}

const NOT_SCORE_IMAGE = /logo|icon|avatar|captcha|verify|qr[-_]?code|\bqr\b|weixin|wechat|follow|banner|share|emoji|loading|blank|spacer|placeholder|sprite|thumb|-lp\.\w+$|-L\.\w+$|\/ads?\//i;
const SCORE_WORD = /谱|score|sheet|notation|tab\b|tabs\b|简谱|曲谱|五线谱|乐谱|琴谱/i;

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function bigrams(text: string): Set<string> {
  const chars = Array.from(text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ''));
  const grams = new Set<string>();
  for (let index = 0; index < chars.length - 1; index++) grams.add(chars[index] + chars[index + 1]);
  return grams;
}

/**
 * How much of a caption is about the page's own subject: the share of its
 * words found in the title, each word weighted down by how many of the page's
 * captions use it. Words every caption shares are site boilerplate (a sidebar
 * of other songs captioned "<song>_通俗唱法乐谱_词曲:…" shares them with the
 * title too), so they say little about which image belongs to this page.
 */
function captionMatch(caption: Set<string>, title: Set<string>, captionsUsing: Map<string, number>): number {
  let total = 0;
  let shared = 0;
  for (const gram of caption) {
    const weight = 1 / Math.max(1, captionsUsing.get(gram) ?? 1);
    total += weight;
    if (title.has(gram)) shared += weight;
  }
  return total ? shared / total : 0;
}

function dimension(attributes: Record<string, string>, name: 'width' | 'height'): number | undefined {
  const direct = Number.parseInt(attributes[name] ?? '', 10);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const styled = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*(\\d+)px`, 'i').exec(attributes.style ?? '')?.[1];
  return styled ? Number(styled) : undefined;
}

/** The page's images that look like pages of the score it is about, in page order. */
export function scoreImages(html: string, pageUrl: URL, title: string): ScoreImage[] {
  const titleGrams = bigrams(title);
  const seen = new Set<string>();
  const found: (ScoreImage & { pathname: string })[] = [];
  const captions = new Set<string>();

  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const attributes = attributesOf(match[0]);
    const alt = attributes.alt?.trim() || attributes.title?.trim() || undefined;
    if (alt) captions.add(alt);
    const source = attributes['data-original'] || attributes['data-src'] || attributes['data-lazy-src']
      || attributes['data-actualsrc'] || attributes['data-url'] || attributes.src;
    if (!source || /^data:/i.test(source)) continue;
    let url: URL;
    try {
      url = new URL(source, pageUrl);
    } catch {
      continue;
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || /\.svg(\?|$)/i.test(url.pathname) || seen.has(url.href)) continue;
    seen.add(url.href);
    const className = attributes.class ?? '';
    if (NOT_SCORE_IMAGE.test(url.pathname) || /thumb|avatar|icon|logo/i.test(className)) continue;
    const width = dimension(attributes, 'width');
    const height = dimension(attributes, 'height');
    if ((width && width < 300) || (height && height < 300)) continue;
    found.push({ url: url.href, pathname: url.pathname, ...(alt && { alt }), ...(width && { width }), ...(height && { height }) });
  }

  // How many distinct captions on the page use each word.
  const captionsUsing = new Map<string, number>();
  for (const caption of captions) for (const gram of bigrams(caption)) captionsUsing.set(gram, (captionsUsing.get(gram) ?? 0) + 1);
  // A score of several pages usually repeats one caption.
  const repeats = new Map<string, number>();
  for (const image of found) if (image.alt) repeats.set(image.alt, (repeats.get(image.alt) ?? 0) + 1);

  const candidates = found.map(({ pathname, ...image }) => {
    let rank = 0;
    if (image.alt) rank += 3 * captionMatch(bigrams(image.alt), titleGrams, captionsUsing);
    if (SCORE_WORD.test(image.alt ?? '') || SCORE_WORD.test(safeDecode(pathname))) rank += 1.5;
    if (image.width && image.height) rank += image.height > image.width ? 1.5 : 0.5;
    if (image.alt && (repeats.get(image.alt) ?? 0) > 1) rank += 1;
    return { ...image, rank };
  });
  const strong = candidates.filter(candidate => candidate.rank >= 3);
  const chosen = strong.length ? strong : candidates.filter(candidate => candidate.rank >= 1.5).sort((a, b) => b.rank - a.rank).slice(0, 3);
  return chosen.slice(0, MAX_IMAGES).map(({ rank: _rank, ...image }) => image);
}

export function extractScorePage(html: string, pageUrl: URL): ScorePage {
  const rawTitle = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ?? '';
  const title = decodeEntities((rawTitle || heading).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 200);
  const headingText = decodeEntities(heading.replace(/<[^>]+>/g, '')).trim();
  const notation = notationText(pageText(html));
  return {
    url: pageUrl.href,
    title,
    ...(notation && { notation }),
    images: scoreImages(html, pageUrl, `${title} ${headingText}`),
  };
}

/** An image on a page as a reader meets it: where it is, what it says of itself and the words around it. */
export interface PageImage {
  /** Its marker in the page text, [image n]. */
  number: number;
  url: string;
  alt?: string;
  /** Where a click on it leads, when it is a link. */
  link?: string;
  /** Text just before and after it on the page. */
  before?: string;
  after?: string;
}

const MAX_PAGE_IMAGES = 24;
const MAX_PAGE_TEXT = 8000;
const CONTEXT_CHARS = 80;

function plain(html: string): string {
  return pageText(html).replace(/\s+/g, ' ').trim();
}

/**
 * The page as a reader sees it: its text in order, with each image that could
 * hold content marked [image n] where it stands. Images that cannot be a score
 * (icons, logos, vector art, ones declared too small) are dropped first.
 */
export function readablePage(html: string, pageUrl: URL): { text: string; images: PageImage[] } {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, '');
  const images: PageImage[] = [];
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
    const width = dimension(attributes, 'width');
    const height = dimension(attributes, 'height');
    if (NOT_SCORE_IMAGE.test(url.pathname) || /avatar|icon|logo/i.test(attributes.class ?? '')
      || (width && width < 300) || (height && height < 300)) return;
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

/** Width and height read from an image file's header. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49) return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (bytes.length >= 30 && bytes[8] === 0x57 && bytes[9] === 0x45) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    if (chunk === 'VP8L') {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') {
      return { width: 1 + (bytes[24] | bytes[25] << 8 | bytes[26] << 16), height: 1 + (bytes[27] | bytes[28] << 8 | bytes[29] << 16) };
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) return undefined;
      const marker = bytes[offset + 1];
      const length = view.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
      }
      offset += 2 + length;
    }
  }
  return undefined;
}

/**
 * The address of the next page in a numbered series of images, such as
 * score-1.png → score-2.png or p_01.jpg → p_02.jpg; undefined when the name ends in no number.
 */
export function nextInSeries(raw: string): string | undefined {
  const url = new URL(raw);
  const match = /^(.*?)(\d+)(\.\w+)$/.exec(url.pathname);
  if (!match || !/[-_.pP/]$/.test(match[1]) || match[2].length > 3) return undefined;
  const next = String(Number(match[2]) + 1).padStart(match[2].length, '0');
  url.pathname = `${match[1]}${next}${match[3]}`;
  return url.href;
}

export const PAGE_GLANCE_PROMPT = `You are looking over the images of a web page the way a musician browsing it would, to find the score it offers.

Each image comes with its number and what the page shows around it. A score image is a page of notated music: staff notation, jianpu, tablature or a chord chart with notes. A cover, a photo of the artist, a landscape, an advertisement, a screenshot of a player or a thumbnail of another song is not, whatever its caption says. A score that is too small or blurred to read note by note is a preview, not a score page.

Answer with JSON only:
{"scores":[{"image":<number>,"kind":"staff|jianpu|tab|chords","about":"<the piece, the part or arrangement, and which page of the score it is, as the image and the page show it>"}],"note":"<anything a reader should know: more pages announced than shown, a different arrangement, a preview only>"}
List score images in the order a player reads them. List none when no image is a readable score page.`;

const GLANCE_IMAGE_LIMIT = 12;
const GLANCE_BYTES_LIMIT = 16 * 1024 * 1024;
const MAX_SERIES_PAGES = 12;

type FetchedImage = { image: PageImage; type: string; bytes: Uint8Array; width?: number; height?: number };

async function fetchImage(url: string, referer: string, signal: AbortSignal, maxBytes = MAX_IMAGE_BYTES) {
  const { contentType, bytes } = await fetchPublic(url, {
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8', referer, maxBytes, signal,
  });
  const type = imageType(bytes, contentType);
  return type ? { type, bytes, ...imageSize(bytes) } : undefined;
}

/** A vision model to call: OpenRouter unless another OpenAI-compatible endpoint is named. */
export interface VisionModel {
  apiKey: string;
  model?: string;
  endpoint?: string;
  /** Extra request fields the endpoint understands, such as DeepSeek's `thinking`. */
  extra?: Record<string, unknown>;
}

/** The page glance: DeepSeek on the official key, the same key the conversation uses. */
export function officialGlanceModel(apiKey: string): VisionModel {
  return { apiKey, endpoint: DEEPSEEK_CHAT_COMPLETIONS_URL, model: 'deepseek-flash', extra: { thinking: { type: 'disabled' } } };
}

async function visionCall(input: VisionModel & { signal: AbortSignal; maxTokens: number;
  system: string; content: unknown[] }): Promise<string> {
  const openRouter = !input.endpoint;
  const request = (model: string) => fetch(input.endpoint ?? OPENROUTER_CHAT_COMPLETIONS_URL, {
    method: 'POST',
    signal: input.signal,
    headers: { Authorization: `Bearer ${input.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model, stream: false, max_tokens: input.maxTokens, ...input.extra,
      messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.content }],
    }),
  });
  const model = input.model?.trim() || FALLBACK_VISION_MODEL;
  let upstream = await request(model);
  if (openRouter && upstream.status === 403 && model !== FALLBACK_VISION_MODEL) {
    await upstream.body?.cancel().catch(() => undefined);
    upstream = await request(FALLBACK_VISION_MODEL);
  }
  if (!upstream.ok) {
    await upstream.body?.cancel().catch(() => undefined);
    throw new ScoreReaderError('vision_failed', `Vision HTTP ${upstream.status}`);
  }
  const payload = await upstream.json().catch(() => null) as { choices?: Array<{ message?: { content?: unknown } }> } | null;
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new ScoreReaderError('vision_failed', 'Vision returned no text');
  return content.trim();
}

/** What the glance answered, read leniently: a fenced or prefixed JSON object. */
export function parseGlance(text: string): { scores: { image: number; kind?: string; about?: string }[]; note?: string } {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!json) return { scores: [] };
  try {
    const parsed = JSON.parse(json) as { scores?: unknown; note?: unknown };
    const scores = Array.isArray(parsed.scores) ? parsed.scores.flatMap(item => {
      const entry = item as { image?: unknown; kind?: unknown; about?: unknown };
      return Number.isInteger(entry.image) ? [{ image: entry.image as number,
        ...(typeof entry.kind === 'string' && { kind: entry.kind.slice(0, 20) }),
        ...(typeof entry.about === 'string' && { about: entry.about.slice(0, 300) }) }] : [];
    }) : [];
    return { scores, ...(typeof parsed.note === 'string' && parsed.note.trim() && { note: parsed.note.trim().slice(0, 500) }) };
  } catch {
    return { scores: [] };
  }
}

/**
 * Finds the score among a page's images by looking at them: a vision model
 * sees the candidates together with the words around each and picks the score
 * pages. A score image named as the first of a numbered series brings the
 * pages after it that the page does not show.
 */
async function glanceScoreImages(page: { url: URL; title: string; images: PageImage[] }, vision: VisionModel,
  signal: AbortSignal): Promise<{ images: ScoreImage[]; note?: string }> {
  const fetched: FetchedImage[] = [];
  let total = 0;
  const results = await Promise.all(page.images.slice(0, GLANCE_IMAGE_LIMIT * 2).map(image =>
    fetchImage(image.url, page.url.href, signal).then(found => found && { image, ...found }).catch(() => undefined)));
  for (const result of results) {
    // Too small to hold a readable page of music.
    if (!result || (result.width && result.width < 300) || (result.height && result.height < 300)) continue;
    if (fetched.length >= GLANCE_IMAGE_LIMIT || total + result.bytes.length > GLANCE_BYTES_LIMIT) break;
    total += result.bytes.length;
    fetched.push(result);
  }
  if (!fetched.length) return { images: [] };

  const content: unknown[] = [{ type: 'text', text: `Page: ${page.title}\n${page.url.href}` }];
  for (const { image, type, bytes, width, height } of fetched) {
    content.push({ type: 'text', text: [`Image ${image.number}`, width && height && `${width}×${height}`,
      image.alt && `caption: ${image.alt}`, image.before && `before it: ${image.before}`,
      image.after && `after it: ${image.after}`, image.link && `links to: ${image.link}`].filter(Boolean).join(' · ') });
    content.push({ type: 'image_url', image_url: { url: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` } });
  }
  const answer = parseGlance(await visionCall({ ...vision, signal, maxTokens: 1500, system: PAGE_GLANCE_PROMPT, content }));

  const images: ScoreImage[] = [];
  const taken = new Set<string>();
  for (const score of answer.scores) {
    const found = fetched.find(item => item.image.number === score.image);
    if (!found || taken.has(found.image.url)) continue;
    taken.add(found.image.url);
    images.push({ url: found.image.url, ...(found.image.alt && { alt: found.image.alt }),
      ...(found.width && { width: found.width }), ...(found.height && { height: found.height }),
      ...(score.about && { about: score.about }) });
  }
  // Later pages of a numbered series the page shows only the first of; each series is followed at once.
  const series = await Promise.all(images.map(async first => {
    const pages: ScoreImage[] = [first];
    let next = /(?:^|[^\d])0*1\.\w+$/.test(new URL(first.url).pathname) ? nextInSeries(first.url) : undefined;
    while (next && !taken.has(next) && pages.length < MAX_SERIES_PAGES) {
      const found = await fetchImage(next, page.url.href, signal).catch(() => undefined);
      if (!found) break;
      pages.push({ url: next, ...(found.width && { width: found.width }), ...(found.height && { height: found.height }),
        about: `page ${pages.length + 1} of the series that starts with ${first.url.split('/').pop()}` });
      next = nextInSeries(next);
    }
    return pages;
  }));
  const seen = new Set<string>();
  const ordered = series.flat().filter(image => !seen.has(image.url) && seen.add(image.url));
  return { images: ordered.slice(0, MAX_SERIES_PAGES), ...(answer.note && { note: answer.note }) };
}

/**
 * Reads a web page: its text with image markers, any notation written as text,
 * and the images that are pages of a score. With a vision model the score
 * images are picked by looking at them; without one, by their captions and sizes.
 */
export async function readScorePage(raw: string, signal: AbortSignal,
  vision?: VisionModel): Promise<ScorePage> {
  const { url, contentType, bytes } = await fetchPublic(raw, {
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
    maxBytes: MAX_HTML_BYTES,
    signal,
  });
  if (contentType && !/html|xml|text\/plain/i.test(contentType)) throw new ScoreReaderError('not_html');
  const html = decodeHtml(bytes, contentType);
  const extracted = extractScorePage(html, url);
  const readable = readablePage(html, url);
  if (!vision || !readable.images.length) return { ...extracted, text: readable.text };
  try {
    const glanced = await glanceScoreImages({ url, title: extracted.title, images: readable.images }, vision, signal);
    return { ...extracted, text: readable.text, images: glanced.images, ...(glanced.note && { imageNote: glanced.note }) };
  } catch (error) {
    signal.throwIfAborted();
    // The page still reads without the glance: fall back to captions and sizes.
    console.warn('[score-reader] Glance failed', error instanceof Error ? error.message : error);
    return { ...extracted, text: readable.text };
  }
}

// ----- Vision ---------------------------------------------------------------

const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';
const FALLBACK_VISION_MODEL = 'qwen/qwen4-max';
const DEEPSEEK_CHAT_COMPLETIONS_URL = 'https://api.deepseek.com/v1/chat/completions';

export const SCORE_READING_PROMPT = `Transcribe the score in the image so that a musician who cannot see it can play it exactly as printed.

First say what the image shows: whether it is a score at all, the notation (jianpu, staff, tablature), the piece and the part or instrument, and which bars it covers, by the printed bar numbers when there are any. Then give the key (for jianpu the "1=" line), the meter and the tempo as printed.

Then every bar in order, one line per bar, numbered as printed, each staff or part on its own lines with its name; the melody first. Write each note as pitch:beats, beats counted in quarter-note beats.
- Jianpu: the digit as printed, with ' after it for each dot above and , for each dot below (5' is one octave up, 5, one octave down); a sharp or flat before it (#4, b7); 0 is a rest. Each underline halves the length, a dot after the digit adds half, and each dash after it adds one beat: "5 - -" is 5:3, a doubly underlined 6 is 6:0.25.
- Staff: scientific pitch names (C4 is middle C) with accidentals as sounding.
Mark ties and slurs with ~ after the note, and put printed lyrics under the bar they belong to. Keep repeat signs, voltas, D.S. and coda marks where they stand.

Mark a note you cannot read with ? and keep the rest of its bar; mark a bar you cannot read as unreadable. Do not guess, smooth over or complete what is not printed. Before answering, count the bars you transcribed against the bars in the image and say which, if any, you left out.`;

function imageType(bytes: Uint8Array, contentType: string): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return /^image\/(jpeg|png|gif|webp)/i.test(contentType) ? contentType.split(';')[0] : undefined;
}

export async function readScoreImage(input: {
  url: string;
  page?: string;
  focus?: string;
  apiKey: string;
  model?: string;
  signal: AbortSignal;
}): Promise<string> {
  let referer: string | undefined;
  if (input.page) {
    try {
      referer = (await assertPublicUrl(input.page)).href;
    } catch {
      referer = undefined;
    }
  }
  const found = await fetchImage(input.url, referer ?? '', input.signal);
  if (!found) throw new ScoreReaderError('not_image');
  return visionCall({ apiKey: input.apiKey, model: input.model, signal: input.signal, maxTokens: 8192,
    system: SCORE_READING_PROMPT, content: [
      { type: 'image_url', image_url: { url: `data:${found.type};base64,${Buffer.from(found.bytes).toString('base64')}` } },
      { type: 'text', text: input.focus?.trim() || 'Transcribe this score.' },
    ] });
}
