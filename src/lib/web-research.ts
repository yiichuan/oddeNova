// Saved findings from older turns can still carry their original page metadata.
interface LegacyScorePage {
  url: string;
  title: string;
  notation?: string;
  images: { url: string; alt?: string; width?: number; height?: number; about?: string }[];
  imageNote?: string;
}

// What Router looked up on the web for one user message. It is saved on that
// message, so later turns can still build on it.

export interface WebSource {
  title: string;
  url: string;
}

export interface WebResearch {
  query: string;
  answer: string;
  sources: WebSource[];
  /** Score pages among the sources, read for their notation text and score images. */
  scorePages?: LegacyScorePage[];
}

/** Earlier research offered to a later turn: the most recent searches. */
const EARLIER_RESEARCH_LIMIT = 4;
const MAX_TEXT = 12_000;
const MAX_ITEMS = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown, max = MAX_TEXT) => typeof value === 'string' && value.length <= max;
const optionalText = (value: unknown, max?: number) => value === undefined || text(value, max);
const optionalSize = (value: unknown) => value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0);
const httpUrl = (value: unknown) => text(value, 2000) && /^https?:\/\//i.test(value as string);

function keys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

/** A score image found on the web, shown beside the step that found or read it. */
export interface WebImage {
  url: string;
  /** What the image was found to be, such as the piece and which page. */
  title?: string;
}

export function isWebImages(value: unknown): value is WebImage[] {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(image => isRecord(image)
    && keys(image, ['url', 'title']) && httpUrl(image.url) && optionalText(image.title, 500));
}

export function isWebSources(value: unknown): value is WebSource[] {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(source => isRecord(source)
    && keys(source, ['title', 'url']) && text(source.title, 500) && httpUrl(source.url));
}

function isLegacyScorePage(value: unknown): value is LegacyScorePage {
  return isRecord(value) && keys(value, ['url', 'title', 'notation', 'images', 'imageNote'])
    && httpUrl(value.url) && text(value.title, 500) && optionalText(value.notation) && optionalText(value.imageNote, 1000)
    && Array.isArray(value.images) && value.images.length <= MAX_ITEMS
    && value.images.every(image => isRecord(image) && keys(image, ['url', 'alt', 'width', 'height', 'about'])
      && httpUrl(image.url) && optionalText(image.alt, 500) && optionalSize(image.width) && optionalSize(image.height)
      && optionalText(image.about, 500));
}

export function isWebResearchList(value: unknown): value is WebResearch[] {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(item => isRecord(item)
    && keys(item, ['query', 'answer', 'sources', 'scorePages'])
    && text(item.query, 1000) && text(item.answer) && isWebSources(item.sources)
    && (item.scorePages === undefined || (Array.isArray(item.scorePages) && item.scorePages.length <= MAX_ITEMS
      && item.scorePages.every(isLegacyScorePage))));
}

/** The research of earlier turns, oldest first, keeping the latest search of each query. */
export function earlierWebResearch(turns: readonly { webResearch?: WebResearch[] }[] | undefined): WebResearch[] {
  const all = (turns ?? []).flatMap(turn => turn.webResearch ?? []);
  const latest = all.filter((item, index) => !all.slice(index + 1).some(later => later.query === item.query));
  return latest.slice(-EARLIER_RESEARCH_LIMIT);
}
