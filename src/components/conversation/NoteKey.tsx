import { useContext, type ReactNode } from 'react';
import { ChordPlayContext, NotePlayContext } from './bar-time-keys';
import { ReplyKey, StaticReplyKey } from './ReplyKey';
import { t } from '../../lib/i18n';

/**
 * A note named in a reply ("停在 F#4"), drawn as the same keycap as a time key.
 * Where the reply is tied to a version of the piece, pressing it sounds the
 * note on that version's instrument; elsewhere it is only the keycap.
 */
export function NoteKey({ note, children }: { note: string; children: ReactNode }) {
  const play = useContext(NotePlayContext);
  if (!play) {
    return <StaticReplyKey className="reply-note-key" data={{ 'data-music-token': 'pitch' }}>{children}</StaticReplyKey>;
  }
  return (
    <ReplyKey
      className="reply-note-key"
      data={{ 'data-music-token': 'pitch', 'data-music-note': note }}
      label={t('playNote').replace('{note}', note)}
      onPress={() => play(note)}
    >
      {children}
    </ReplyKey>
  );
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
