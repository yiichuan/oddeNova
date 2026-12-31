export interface GenreAnnotation {
  sha256: string;
  heard: string;
  /** `source: 'expert'` marks a pick made by ear on the style page; the rest are model guesses. */
  styles: { id: string; role: string; reason: string; source?: 'expert' }[];
}

/** A request to mark (or unmark) one sound, `name:index`, as a style's sound for an instrument. */
export interface StylePick {
  style: string;
  role: string;
  reason: string;
  key: string;
  index: number;
  selected: boolean;
}
