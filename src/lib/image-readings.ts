// What Router had a vision model see in the user's images, for one user
// message. It is saved on that message, so later turns can build on it
// without looking at the images again.

export interface ImageReading {
  /** What the reading looked for. */
  focus: string;
  /** Attachment ids of the images read. */
  images: string[];
  observation: string;
}

/** Earlier readings offered to a later turn: the most recent ones. */
const EARLIER_READINGS_LIMIT = 4;
const MAX_ITEMS = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;

export function isImageReadingList(value: unknown): value is ImageReading[] {
  return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(item => isRecord(item)
    && Object.keys(item).every(key => ['focus', 'images', 'observation'].includes(key))
    && text(item.focus, 2000) && text(item.observation, 20_000)
    && Array.isArray(item.images) && item.images.length <= 10 && item.images.every(id => text(id, 200)));
}

/** The readings of earlier turns, oldest first. */
export function earlierImageReadings(turns: readonly { imageReadings?: ImageReading[] }[] | undefined): ImageReading[] {
  return (turns ?? []).flatMap(turn => turn.imageReadings ?? []).slice(-EARLIER_READINGS_LIMIT);
}
