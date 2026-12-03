/**
 * A style card: an industry practitioner's reading of the style, written as
 * composition knowledge the composer studies before writing the score — a
 * starting point, not a template. It speaks only in musical terms (rhythm,
 * harmony, voicing, instrumentation and the character of each sound), never in
 * code, playback parameters or this app's sample names. Markdown under fixed
 * `###` headings (see STYLE_CARD_SECTIONS).
 */
export type StyleCardContent = string;

/**
 * An exemplar score for a style: a short, good piece the composer studies for
 * technique (how the motif grows, how harmony and groove land on the score),
 * never copies note for note.
 */
export interface StyleExemplar {
  /** A short title, e.g. "雨夜电钢 8 小节". */
  title: string;
  /**
   * What to learn from it, in a few lines: the motif (contour and rhythm), what
   * each phrase or section does with it (repeat, sequence, vary, fragment,
   * recap…), the harmony and its pacing, how the groove and accompaniment sit.
   */
  notes: string;
  /** The complete ABC score, in the same dialect writeScore accepts. */
  abc: string;
}

export interface StyleEntry {
  id: string;
  /** Display name, Chinese / English. */
  name: string;
  /** Words a brief might use for this style, to help pick the card. */
  aliases: string[];
}

/** Every card has these sections, in this order. */
export const STYLE_CARD_SECTIONS = [
  '身份', '动笔前定下', '速度与律动', '和声', '旋律', '低音与伴奏',
  '鼓与打击乐', '配器', '曲式与能量', '可借与标记', '反模式',
] as const;
