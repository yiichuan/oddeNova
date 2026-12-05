// Style knowledge for the session agent: one card per style and the style's
// exemplar scores, served by the styleGuide tool. The tool imports this module
// on first use, so the text stays out of the main bundle.

import { MAX_STYLES_PER_LOOKUP, STYLE_CATALOG } from './catalog';
import type { StyleCardContent, StyleExemplar } from './types';

import cityPopCard from './cards/city-pop';

import cityPopExemplars from './exemplars/city-pop';

export const STYLE_CARDS: Record<string, StyleCardContent> = {
  'city-pop': cityPopCard,
};

export const STYLE_EXEMPLARS: Record<string, StyleExemplar[]> = {
  'city-pop': cityPopExemplars,
};

export interface StyleLookup {
  id: string;
  name: string;
  card: string;
  /** Present only when the style has exemplar scores. */
  exemplars?: StyleExemplar[];
}

export type StyleLookupResult =
  | { ok: true; styles: StyleLookup[]; truncated: boolean }
  | { ok: false; unknown: string[] };

/** Cards and exemplars for the requested style ids, in the order asked, without duplicates. */
export function lookupStyles(ids: string[]): StyleLookupResult {
  const wanted = [...new Set(ids.map(id => id.trim().toLowerCase()).filter(Boolean))];
  const unknown = wanted.filter(id => !STYLE_CARDS[id]);
  if (unknown.length) return { ok: false, unknown };
  const styles = wanted.slice(0, MAX_STYLES_PER_LOOKUP).map(id => {
    const entry = STYLE_CATALOG.find(style => style.id === id)!;
    const exemplars = STYLE_EXEMPLARS[id].filter(exemplar => exemplar.abc.trim());
    return { id, name: entry.name, card: STYLE_CARDS[id], ...(exemplars.length ? { exemplars } : {}) };
  });
  return { ok: true, styles, truncated: wanted.length > MAX_STYLES_PER_LOOKUP };
}
