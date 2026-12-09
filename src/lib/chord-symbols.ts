// Chord symbols that `.voicing()` can voice. Strudel splits a chord into an
// uppercase root (with any sharps/flats) and a symbol, then looks the symbol
// up in the chosen dictionary; a miss only logs `unknown chord` and the event
// goes silent, so a wrong name reads as fine code that drops beats. Only the
// names Strudel itself defines are allowed (no extra aliases), so code plays
// the same here and on strudel.cc.

/** The part of @strudel/tonal's voicingRegistry this module uses. */
export type VoicingRegistry = Record<string, { dictionary: Record<string, unknown> } | undefined>;

export const DEFAULT_CHORD_DICTIONARY = 'ireal';

const CHORD = /^([A-G][b#]*)([^/]*)(?:\/([A-G][b#]*))?$/;

export interface UnknownChord {
  chord: string;
  dictionary: string;
  /** A spelling of the same chord the dictionary has, when one is obvious. */
  suggestion?: string;
}

/** Index after the string literal opening at `start`, or -1. */
function stringEnd(code: string, start: number): number {
  const quote = code[start];
  for (let i = start + 1; i < code.length; i++) {
    if (code[i] === '\\') { i++; continue; }
    if (code[i] === quote) return i + 1;
  }
  return -1;
}

/** Chord tokens of a mini-notation string (operators, rests and brackets removed). */
export function chordTokens(mini: string): string[] {
  return mini
    .replace(/[<>[\]{}(),|]/g, ' ')
    .split(/\s+/)
    .map(token => token.replace(/(?:[!@*?:][\d.]*|\/[\d.]+)+$/, ''))
    .filter(token => token && token !== '~' && token !== '_' && token !== '-' && !/^[\d.]+$/.test(token));
}

function suggest(chord: string, dictionary: Record<string, unknown>): string | undefined {
  const match = chord.match(/^([A-Ga-g][b#]*)(.*)$/);
  if (!match) return undefined;
  const root = match[1][0].toUpperCase() + match[1].slice(1);
  const symbol = match[2].split('/')[0];
  const candidates = [
    symbol,
    symbol.replace(/^(?:maj|Maj|ma|Δ)/, '^'),
    symbol.replace(/^(?:min|mi)/, '-'),
    symbol.replace(/^dim/, 'o'),
    symbol.replace(/^(?:m7b5|ø7?)$/, 'h7'),
    symbol.replace(/sus[24]$/, 'sus'),
    symbol.replace(/^aug/, '+'),
  ];
  const found = candidates.find(candidate => candidate in dictionary);
  return found === undefined ? undefined : root + found;
}

/**
 * Chords written in `chord("...")` / `.chord("...")` that `.voicing()` cannot
 * voice in their dictionary (the nearest following `.dict("...")`, else the
 * default). Nothing is reported for code that never voices chords.
 */
export function findUnknownChords(code: string, registry: VoicingRegistry): UnknownChord[] {
  if (!/\.\s*voicings?\s*\(/.test(code)) return [];
  const calls = [...code.matchAll(/\bchord\s*\(\s*(["'`])/g)];
  const unknown: UnknownChord[] = [];
  const seen = new Set<string>();
  calls.forEach((call, index) => {
    const open = call.index! + call[0].length - 1;
    const close = stringEnd(code, open);
    if (close < 0) return;
    const mini = code.slice(open + 1, close - 1);
    if (call[1] === '`' && mini.includes('${')) return;
    // The dictionary chained on this chord pattern, before the next chord call.
    const until = calls[index + 1]?.index ?? code.length;
    const name = code.slice(close, until).match(/\.\s*dict\s*\(\s*["']([^"']+)["']/)?.[1] ?? DEFAULT_CHORD_DICTIONARY;
    const dictionary = registry[name]?.dictionary;
    if (!dictionary) return;
    for (const chord of chordTokens(mini)) {
      const parts = chord.match(CHORD);
      if (parts && parts[2] in dictionary) continue;
      const key = `${name}\u0000${chord}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const suggestion = suggest(chord, dictionary);
      unknown.push({ chord, dictionary: name, ...(suggestion && suggestion !== chord ? { suggestion } : {}) });
    }
  });
  return unknown;
}
