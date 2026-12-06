import { useContext, type ReactNode } from 'react';
import { ChordPlayContext, NotePlayContext, SoundPlayContext } from './bar-time-keys';
import { ReplyKey, StaticReplyKey } from './ReplyKey';
import { t } from '../../lib/i18n';

/**
 * A note named in a reply ("停在 F#4"), drawn as the same keycap as a time key.
 * Where the reply is tied to a version of the piece, pressing it sounds the
 * note on that version's instrument; elsewhere it is only the keycap.
 */
export function NoteKey({ note, layer, children }: { note: string; layer?: string; children: ReactNode }) {
  const play = useContext(NotePlayContext);
  if (!play) {
    return <StaticReplyKey className="reply-note-key" data={{ 'data-music-token': 'pitch' }}>{children}</StaticReplyKey>;
  }
  return (
    <ReplyKey
      className="reply-note-key"
      data={{ 'data-music-token': 'pitch', 'data-music-note': note, ...(layer ? { 'data-music-layer': layer } : {}) }}
      label={t('playNote').replace('{note}', note)}
      onPress={() => play(layer ? { note, layer } : { note })}
    >
      {children}
    </ReplyKey>
  );
}

/**
 * An instrument a reply names and tags with its layer ("{钢琴@piano}"): pressing
 * it plays that layer's actual sound, as the piece's version uses it.
 */
export function SoundKey({ layer, children }: { layer: string; children: ReactNode }) {
  const play = useContext(SoundPlayContext);
  if (!play) {
    return <StaticReplyKey className="reply-note-key" data={{ 'data-music-token': 'sound' }}>{children}</StaticReplyKey>;
  }
  return (
    <ReplyKey
      className="reply-note-key"
      data={{ 'data-music-token': 'sound', 'data-music-layer': layer }}
      label={t('playSound').replace('{sound}', textOf(children))}
      onPress={() => play(layer)}
    >
      {children}
    </ReplyKey>
  );
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return Array.isArray(node) ? node.map(textOf).join('') : '';
}

/** A chord named in a reply ("Dadd9", "E、F#、G、A 四个和弦"), sounded the same way. */
export function ChordKey({ chord, children }: { chord: string; children: ReactNode }) {
  const play = useContext(ChordPlayContext);
  if (!play) {
    return <StaticReplyKey className="reply-note-key" data={{ 'data-music-token': 'harmony' }}>{children}</StaticReplyKey>;
  }
  return (
    <ReplyKey
      className="reply-note-key"
      data={{ 'data-music-token': 'harmony', 'data-music-chord': chord }}
      label={t('playChord').replace('{chord}', chord)}
      onPress={() => play(chord)}
    >
      {children}
    </ReplyKey>
  );
}
