export const SCORE_READER_PATH = '/api/official/v1/tools/score-reader';

/** An image on a web page that may be a page of a score. */
export interface ScoreImage {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
  /** What a look at the image found it to be: the piece, the part, which page of the score. */
  about?: string;
}

/** What a web page offers toward a score: notation written as text and images that may be score pages. */
export interface ScorePage {
  url: string;
  title: string;
  /** Lines that read as jianpu, ABC or tablature, in page order. */
  notation?: string;
  /** Likely score images, in page order (a multi-page score keeps its page order). */
  images: ScoreImage[];
  /** What the look at the images noticed about them as a whole, such as more pages announced than shown. */
  imageNote?: string;
  /** The page's text in order, images marked [image n]; returned by a read, not kept with research. */
  text?: string;
}

export type ScoreReaderRequest =
  | { action: 'page'; url: string }
  | { action: 'image'; url: string; page?: string; focus?: string };

export interface ScoreImageReading {
  transcription: string;
}
