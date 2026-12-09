import { createContext } from 'react';
import type { Element, ElementContent, Root } from 'hast';
import { findBarReferences } from '../../lib/bar-references';
import type { CandidateSound } from '../../lib/conversation-sounds';
import { formatPlaybackTime, getStrudelLoopCycles, getStrudelLoopDurationSeconds } from '../../lib/strudel-timing';

/**
 * Time keys: after a reply names a place in the piece ("第五小节", "bars 9–12"),
 * a keycap with that place's time, which moves the playhead there.
 *
 * The time is read against the version the reply is about, one bar to a cycle
 * (the convention the Session prompt writes to), so it matches the progress bar
 * of that version.
 */

export interface BarTiming {
  totalBars: number;
  secondsPerBar: number;
}

// Kept by code so a settled reply is handed the same object on every render,
// and its memoized Markdown is not re-parsed while another reply streams.
const timings = new Map<string, BarTiming | null>();

export function barTimingOf(code: string | undefined): BarTiming | null {
  if (!code?.trim()) return null;
  if (timings.has(code)) return timings.get(code)!;
  if (timings.size > 200) timings.clear();
  const timing = measure(code);
  timings.set(code, timing);
  return timing;
}

function measure(code: string): BarTiming | null {
  const cycles = getStrudelLoopCycles(code);
  const seconds = getStrudelLoopDurationSeconds(code);
  if (!(cycles > 0) || !(seconds > 0)) return null;
  const totalBars = Math.floor(cycles + 1e-6);
  return totalBars >= 1 ? { totalBars, secondsPerBar: seconds / cycles } : null;
}

/** The text with the time of each bar it names, for places that show the time but offer no key. */
export function withBarTimes(text: string, timing: BarTiming | null | undefined): Array<{ text: string } | { time: string }> {
  if (!timing) return [{ text }];
  const pieces: Array<{ text: string } | { time: string }> = [];
  let cursor = 0;
  for (const { index, bar } of findBarReferences(text, timing.totalBars)) {
    pieces.push({ text: text.slice(cursor, index) }, { time: formatPlaybackTime((bar - 1) * timing.secondsPerBar) });
    cursor = index;
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor) });
  return pieces;
}

const SKIP = new Set(['pre', 'code', 'a', 'button']);

export function rehypeBarTimes(timing: BarTiming) {
  return () => (tree: Root) => {
    const visit = (parent: Root | Element) => {
      for (let index = parent.children.length - 1; index >= 0; index--) {
        const child = parent.children[index];
        if (child.type === 'element' && !SKIP.has(child.tagName)) visit(child);
        if (child.type !== 'text') continue;
        const refs = findBarReferences(child.value, timing.totalBars);
        if (!refs.length) continue;
        const nodes: ElementContent[] = [];
        let cursor = 0;
        for (const { index: end, bar } of refs) {
          nodes.push({ type: 'text', value: child.value.slice(cursor, end) });
          nodes.push({
            type: 'element',
            tagName: 'button',
            properties: { type: 'button', dataBarTime: bar },
            children: [{ type: 'text', value: formatPlaybackTime((bar - 1) * timing.secondsPerBar) }],
          });
          cursor = end;
        }
        if (cursor < child.value.length) nodes.push({ type: 'text', value: child.value.slice(cursor) });
        parent.children.splice(index, 1, ...nodes);
      }
    };
    visit(tree);
  };
}

/** A key's action; a promise keeps the key showing its loading dots until it settles. */
export type KeyAction<T> = (value: T) => void | Promise<unknown>;

/** What a pressed key does: moves the playhead to the start of `bar`. */
export const BarSeekContext = createContext<KeyAction<number> | null>(null);

/** A pressed note key: the note, and the layer the reply tagged it with (`{B4@pad}`), if any. */
export interface NoteKeyPress { note: string; layer?: string }

/** What a pressed note key does: sounds `note` on the instrument the piece plays it with. */
export const NotePlayContext = createContext<KeyAction<NoteKeyPress> | null>(null);

/** What a pressed instrument key (`{钢琴@piano}`) does: sounds that layer's instrument. */
export const SoundPlayContext = createContext<KeyAction<string> | null>(null);
export const CandidateSoundPlayContext = createContext<KeyAction<CandidateSound> | null>(null);

/** What a pressed chord key does: sounds the chord `name` on the piece's chord instrument. */
export const ChordPlayContext = createContext<KeyAction<string> | null>(null);
