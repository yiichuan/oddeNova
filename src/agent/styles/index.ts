// Style knowledge for the session agent: one card per style and the style's
// exemplar scores, served by the styleGuide tool. The tool imports this module
// on first use, so the text stays out of the main bundle.

import { MAX_STYLES_PER_LOOKUP, STYLE_CATALOG } from './catalog';
import type { StyleCardContent, StyleExemplar } from './types';

import ambientCard from './cards/ambient';
import bossaNovaCard from './cards/bossa-nova';
import chineseStyleCard from './cards/chinese-style';
import chiptuneCard from './cards/chiptune';
import cinematicCard from './cards/cinematic';
import cityPopCard from './cards/city-pop';
import classicalPianoCard from './cards/classical-piano';
import folkCard from './cards/folk';
import hiphopTrapCard from './cards/hiphop-trap';
import houseCard from './cards/house';
import jazzCard from './cards/jazz';
import lofiCard from './cards/lofi';
import popCard from './cards/pop';
import rnbSoulCard from './cards/rnb-soul';
import rockCard from './cards/rock';
import synthwaveCard from './cards/synthwave';
import technoCard from './cards/techno';

import ambientExemplars from './exemplars/ambient';
import bossaNovaExemplars from './exemplars/bossa-nova';
import chineseStyleExemplars from './exemplars/chinese-style';
import chiptuneExemplars from './exemplars/chiptune';
import cinematicExemplars from './exemplars/cinematic';
import cityPopExemplars from './exemplars/city-pop';
import classicalPianoExemplars from './exemplars/classical-piano';
import folkExemplars from './exemplars/folk';
import hiphopTrapExemplars from './exemplars/hiphop-trap';
import houseExemplars from './exemplars/house';
import jazzExemplars from './exemplars/jazz';
import lofiExemplars from './exemplars/lofi';
import popExemplars from './exemplars/pop';
import rnbSoulExemplars from './exemplars/rnb-soul';
import rockExemplars from './exemplars/rock';
import synthwaveExemplars from './exemplars/synthwave';
import technoExemplars from './exemplars/techno';

export const STYLE_CARDS: Record<string, StyleCardContent> = {
  'lofi': lofiCard,
  'jazz': jazzCard,
  'bossa-nova': bossaNovaCard,
  'city-pop': cityPopCard,
  'rnb-soul': rnbSoulCard,
  'classical-piano': classicalPianoCard,
  'folk': folkCard,
  'chinese-style': chineseStyleCard,
  'cinematic': cinematicCard,
  'ambient': ambientCard,
  'house': houseCard,
  'techno': technoCard,
  'hiphop-trap': hiphopTrapCard,
  'synthwave': synthwaveCard,
  'pop': popCard,
  'rock': rockCard,
  'chiptune': chiptuneCard,
};

export const STYLE_EXEMPLARS: Record<string, StyleExemplar[]> = {
  'lofi': lofiExemplars,
  'jazz': jazzExemplars,
  'bossa-nova': bossaNovaExemplars,
  'city-pop': cityPopExemplars,
  'rnb-soul': rnbSoulExemplars,
  'classical-piano': classicalPianoExemplars,
  'folk': folkExemplars,
  'chinese-style': chineseStyleExemplars,
  'cinematic': cinematicExemplars,
  'ambient': ambientExemplars,
  'house': houseExemplars,
  'techno': technoExemplars,
  'hiphop-trap': hiphopTrapExemplars,
  'synthwave': synthwaveExemplars,
  'pop': popExemplars,
  'rock': rockExemplars,
  'chiptune': chiptuneExemplars,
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
