import type { Element, ElementContent, Root } from 'hast';
import { BUILTIN_SYNTHS, DRUM_MACHINE_ALIAS_MAP, MELODIC_SAMPLES, SAMPLE_ALLOWLIST } from '../../lib/sample-allowlist';
import {
  CANDIDATE_LABEL_MAX_LENGTH,
  CANDIDATE_SOUND_TARGET_SOURCE,
  extractCandidateSoundId,
} from '../../lib/conversation-sounds';

const musicTokenClass = 'rounded-[2px] bg-brand-accent/20 px-1 box-decoration-clone';

const knownDrumNames = new Set(['bd', 'sd', 'hh', 'oh', 'cp', 'rim', 'sn']);
// Sample and synth names that are also ordinary English words ("walking bass",
// "piano comping", "a square wave"): in prose they are marked only with the
// same context any other name needs (inline code, quotes, a label, bass:2).
const proseWords = new Set([
  'bass', 'piano', 'sax', 'pluck', 'stab', 'sitar',
  'sine', 'square', 'triangle', 'saw', 'pulse', 'white', 'pink', 'brown', 'crackle',
]);
const pitch = String.raw`[A-Ga-g](?:[#b♯♭]{1,2})?(?:-1|\d)`;
const root = '[A-G](?:[#b♯♭]{1,2})?';
const chordQuality = '(?:maj(?:6|7|9|11|13)?|(?:min|m|dim|aug)(?:6|7|9|11|13)?|sus[24]?|add(?:2|4|6|9|11|13)|6|7|9|11|13)';
const chord = `${root}${chordQuality}?(?:/${root})?`;
const namedChord = `${root}(?:${chordQuality}(?:/${root})?|/${root})`;
const trModels = Object.values(DRUM_MACHINE_ALIAS_MAP)
  .filter(alias => /^TR\d{3}$/.test(alias))
  .map(alias => alias.replace('TR', 'TR[-‐‑]?'))
  .join('|');
const tokenPattern = new RegExp(String.raw`(?<!\w)(?:(?<drumMachine>${trModels})|(?<sequence>${chord}(?:[ \t]*[–—→-][ \t]*${chord})+)|(?<pitch>${pitch})|(?<chord>${namedChord})|[A-Za-z0-9_]+(?::\d+)?)(?!\w)`, 'g');
const sampleLabelPattern = /^[ \t]*(?:（[^（）\r\n]{1,40}）|\([^()\r\n]{1,40}\))/;
// Bare roots listed as chords: "E、F#、G、A 四个和弦". Only with 和弦 / chord
// close by, since a lone capital letter is just as often a note or a word.
const chordListPattern = new RegExp(String.raw`(?<![\w#♯♭])${chord}(?:[ \t]*[、，,][ \t]*${chord})+(?![\w#♯♭])`, 'g');
const chordWord = /和弦|chords?\b/i;
/**
 * A note or instrument a reply tags with the layer that plays it: `{B4@pad}`,
 * `{钢琴@piano}`. Only the text before `@` shows; it becomes a key that sounds
 * that layer's actual instrument (see NoteKey / SoundKey).
 */
const voiceMarkerPattern = new RegExp(
  `\\{([^{}@\\n]{1,${CANDIDATE_LABEL_MAX_LENGTH}})@(${CANDIDATE_SOUND_TARGET_SOURCE}|[^{}@\\s]{1,48})\\}`,
  'g',
);
const exactPitch = new RegExp(`^${pitch}$`);

/** The reply text as the reader sees it: tagged notes and instruments without their layer. */
function stripVoiceMarkers(text: string): string {
  return text.replace(voiceMarkerPattern, (_, label: string) => label.trim());
}
const chordToken = new RegExp(chord, 'g');
const CHORD_CONTEXT = 12;

type TextPiece = { text: string; kind?: 'sample' | 'pitch' | 'harmony'; chords?: true };

function nearChordWord(text: string, start: number, end: number): boolean {
  return chordWord.test(text.slice(Math.max(0, start - CHORD_CONTEXT), start))
    || chordWord.test(text.slice(end, end + CHORD_CONTEXT));
}

function musicTextPieces(text: string, context: 'prose' | 'code' | 'sample-label' = 'prose'): TextPiece[] {
  if (context === 'prose') {
    const lists = [...text.matchAll(chordListPattern)]
      .filter(match => nearChordWord(text, match.index, match.index + match[0].length));
    if (lists.length) {
      const pieces: TextPiece[] = [];
      let cursor = 0;
      for (const match of lists) {
        pieces.push(...tokenPieces(text.slice(cursor, match.index), context));
        pieces.push({ text: match[0], kind: 'harmony', chords: true });
        cursor = match.index + match[0].length;
      }
      pieces.push(...tokenPieces(text.slice(cursor), context));
      return pieces.filter(piece => piece.text);
    }
  }
  return tokenPieces(text, context);
}

function tokenPieces(text: string, context: 'prose' | 'code' | 'sample-label'): TextPiece[] {
  const inlineCode = context === 'code';
  const pieces: TextPiece[] = [];
  let cursor = 0;
  for (const match of text.matchAll(tokenPattern)) {
    const [word] = match;
    const start = match.index;
    if (start < cursor) continue;
    const end = start + word.length;
    const isPitch = match.groups?.pitch && (inlineCode || /^[A-G]/.test(word));
    const isHarmony = match.groups?.sequence || match.groups?.chord;
    if (!isPitch && !isHarmony && !match.groups?.drumMachine) {
      const name = word.replace(/:\d+$/, '');
      if (!SAMPLE_ALLOWLIST.has(name) && !BUILTIN_SYNTHS.has(name)) continue;
      const label = text.slice(end).match(sampleLabelPattern)?.[0];
      // The catalog includes ordinary words such as "if" and "world".
      // Require musical context for identifiers that look like prose.
      const quoted = start > 0 && /["'“‘]/.test(text[start - 1]) && /["'”’]/.test(text[end] ?? '');
      const musicalName = knownDrumNames.has(name)
        || ((MELODIC_SAMPLES.includes(name) || BUILTIN_SYNTHS.has(name)) && !proseWords.has(name));
      const sampleLabel = context === 'sample-label' && !text.slice(end).trim()
        && (start === 0 || /·[ \t]*$/.test(text.slice(0, start)));
      if (!inlineCode && !quoted && !label && !/[_\d:]/.test(word) && !musicalName && !sampleLabel) continue;
    }
    if (start > cursor) pieces.push({ text: text.slice(cursor, start) });
    // A progression of named chords is playable as written; bare roots
    // ("D→E→G→A") are only chords when the text says so — they may be a bass line.
    const chords = isHarmony && (Boolean(match.groups?.chord) || /[A-G][#b♯♭]*[a-z0-9/]/.test(word) || nearChordWord(text, start, end));
    pieces.push({ text: text.slice(start, end), kind: isPitch ? 'pitch' : isHarmony ? 'harmony' : 'sample', ...(chords ? { chords: true as const } : {}) });
    cursor = end;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor) });
  return pieces;
}

export function MusicText({ text, sampleLabel = false }: { text: string; sampleLabel?: boolean }) {
  return musicTextPieces(stripVoiceMarkers(text), sampleLabel ? 'sample-label' : 'prose').map(({ text: value, kind }, index) => kind
    ? <span key={index} data-music-token={kind} className={musicTokenClass}>{value}</span>
    : value);
}

// One key per chord in a progression or list; the arrows and commas between stay text.
function chordKeys(text: string): ElementContent[] {
  const nodes: ElementContent[] = [];
  let cursor = 0;
  for (const match of text.matchAll(chordToken)) {
    if (match.index > cursor) nodes.push({ type: 'text', value: text.slice(cursor, match.index) });
    nodes.push({
      type: 'element', tagName: 'button',
      properties: { type: 'button', 'data-music-token': 'harmony', dataMusicChord: match[0] },
      children: [{ type: 'text', value: match[0] }],
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) nodes.push({ type: 'text', value: text.slice(cursor) });
  return nodes;
}

// A note in a Markdown reply is a key that sounds it (see NoteKey in
// ConversationView); harmony and sample names stay marked text.
function piecesToNodes(pieces: TextPiece[]): ElementContent[] {
  return pieces.flatMap(({ text, kind, chords }): ElementContent[] => kind === 'harmony' && chords
    ? chordKeys(text)
    : [kind === 'pitch' ? {
      type: 'element', tagName: 'button', properties: { type: 'button', 'data-music-token': kind, dataMusicNote: text },
      children: [{ type: 'text', value: text }],
    } : kind ? {
      type: 'element', tagName: 'span', properties: { className: musicTokenClass.split(' '), 'data-music-token': kind },
      children: [{ type: 'text', value: text }],
    } : { type: 'text', value: text }]);
}

function tokenNodes(text: string, context: 'prose' | 'code'): ElementContent[] {
  return piecesToNodes(musicTextPieces(text, context));
}

// A tagged note sounds on its layer; any other tagged text is an instrument key.
function voiceKey(label: string, layer: string): ElementContent {
  const candidateId = extractCandidateSoundId(layer);
  if (candidateId !== null) return {
    type: 'element', tagName: 'button',
    properties: { type: 'button', 'data-music-token': 'sound', dataMusicCandidate: candidateId },
    children: [{ type: 'text', value: label }],
  };
  return exactPitch.test(label) ? {
    type: 'element', tagName: 'button',
    properties: { type: 'button', 'data-music-token': 'pitch', dataMusicNote: label, dataMusicLayer: layer },
    children: [{ type: 'text', value: label }],
  } : {
    type: 'element', tagName: 'button',
    properties: { type: 'button', 'data-music-token': 'sound', dataMusicSound: layer },
    children: [{ type: 'text', value: label }],
  };
}

// Work on parsed Markdown so a match cannot change Markdown syntax or touch
// fenced code, while inline code, tables and emphasis retain their structure.
// eslint-disable-next-line react-refresh/only-export-components -- shared token rendering for Markdown and plain text
export function rehypeMusicText() {
  return (tree: Root) => {
    const visit = (parent: Root | Element) => {
      for (let index = parent.children.length - 1; index >= 0; index--) {
        const child = parent.children[index];
        if (child.type === 'element' && child.tagName !== 'pre' && child.tagName !== 'button') visit(child);
        if (child.type !== 'text') continue;
        const context = parent.type === 'element' && parent.tagName === 'code' ? 'code' : 'prose';
        const markers = context === 'prose' ? [...child.value.matchAll(voiceMarkerPattern)] : [];
        if (markers.length) {
          const nodes: ElementContent[] = [];
          let cursor = 0;
          for (const marker of markers) {
            nodes.push(...tokenNodes(child.value.slice(cursor, marker.index), context));
            nodes.push(voiceKey(marker[1].trim(), marker[2]));
            cursor = marker.index + marker[0].length;
          }
          nodes.push(...tokenNodes(child.value.slice(cursor), context));
          parent.children.splice(index, 1, ...nodes.filter(node => node.type !== 'text' || node.value));
          continue;
        }
        const pieces = musicTextPieces(child.value, context);
        if (!pieces.some(piece => piece.kind)) continue;
        parent.children.splice(index, 1, ...piecesToNodes(pieces));
      }
    };
    visit(tree);
  };
}
