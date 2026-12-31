import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import './soft-blur-text.css';

// The `soft-blur-in` effect from the animate-text catalog, sized for body
// text: each glyph rises out of a blur, and a new string crossfades in over
// the old one. Durations, easings and the swap overlap follow the spec; blur
// and stagger take its body-text values (6px, 15ms), set in the stylesheet.
const EXIT_MS = 600;
const STAGGER_MS = 15;
const SWAP_OVERLAP_MS = 300;
// Past this length a per-glyph stagger drags, so words become the units.
const PER_WORD_AFTER = 40;

const CJK = '\\u2E80-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF';
// Whitespace, one CJK glyph (a line may break after any of them), or a run of
// anything else (kept on one line, so a Latin word never breaks mid-word).
const TOKENS = new RegExp(`\\s+|[${CJK}]|[^\\s${CJK}]+`, 'gu');

type Layer = {
  id: number;
  text: string;
  /** Wall-clock time its glyphs start entering. */
  enterAt: number;
  /** enterAt as a delay from when the layer mounts; fixed, since changing a
   *  running animation's delay would shift it. */
  enterDelay: number;
  /** Set once the layer is leaving. */
  exitAt?: number;
};

const tokensOf = (text: string) => text.match(TOKENS) ?? [];
const isSpace = (token: string) => /^\s+$/u.test(token);

function unitCount(text: string) {
  const words = tokensOf(text).filter(token => !isSpace(token));
  return text.length > PER_WORD_AFTER
    ? words.length
    : words.reduce((count, word) => count + Array.from(word).length, 0);
}

const exitTotal = (text: string) => EXIT_MS + Math.max(0, unitCount(text) - 1) * STAGGER_MS;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function renderUnits(text: string): ReactNode[] {
  const perWord = text.length > PER_WORD_AFTER;
  let index = 0;
  const unit = (content: string, key: string) => (
    <span key={key} className="soft-blur-unit" style={{ '--i': index++ } as CSSProperties}>{content}</span>
  );
  return tokensOf(text).map((token, t) => {
    if (isSpace(token)) return token;
    if (perWord) return unit(token, `${t}`);
    const glyphs = Array.from(token);
    if (glyphs.length === 1) return unit(token, `${t}`);
    return (
      <span key={t} className="soft-blur-word">
        {glyphs.map((glyph, g) => unit(glyph, `${t}-${g}`))}
      </span>
    );
  });
}

export default function SoftBlurText({ text, className }: { text: string; className?: string }) {
  const nextId = useRef(1);
  const [layers, setLayers] = useState<Layer[]>(() => [{ id: 0, text, enterAt: Date.now(), enterDelay: 0 }]);

  useEffect(() => {
    setLayers(prev => {
      const current = prev.find(layer => layer.exitAt == null);
      if (current?.text === text) return prev;
      const now = Date.now();
      const leaving = prev.filter(layer => layer.exitAt != null);
      let enterAt = now;
      if (current && !prefersReducedMotion()) {
        if (current.enterAt > now) {
          // Superseded before it began to show: drop it and take its slot
          // behind the layer that is still leaving.
          enterAt = current.enterAt;
        } else {
          leaving.push({ ...current, exitAt: now });
          enterAt = now + Math.max(0, exitTotal(current.text) - SWAP_OVERLAP_MS);
        }
      }
      return [...leaving, { id: nextId.current++, text, enterAt, enterDelay: enterAt - now }];
    });
  }, [text]);

  // Unmount each leaving layer once its last glyph has faded out.
  useEffect(() => {
    const ends = layers.flatMap(layer => layer.exitAt == null ? [] : [layer.exitAt + exitTotal(layer.text)]);
    if (ends.length === 0) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setLayers(prev => prev.filter(layer => layer.exitAt == null || layer.exitAt + exitTotal(layer.text) > now));
    }, Math.max(0, Math.min(...ends) - Date.now()));
    return () => clearTimeout(timer);
  }, [layers]);

  return (
    <span className={`soft-blur-text${className ? ` ${className}` : ''}`}>
      {layers.map(layer => (
        <span
          key={layer.id}
          className="soft-blur-layer"
          data-soft-blur-exiting={layer.exitAt != null || undefined}
          aria-hidden={layer.exitAt != null || undefined}
          style={{ '--soft-blur-delay': `${layer.enterDelay}ms` } as CSSProperties}
        >
          {renderUnits(layer.text)}
        </span>
      ))}
    </span>
  );
}
