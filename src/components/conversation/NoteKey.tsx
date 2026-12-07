import { useContext, useEffect, useState, type ReactNode } from 'react';
import { CandidateSoundPlayContext, ChordPlayContext, NotePlayContext, SoundPlayContext } from './bar-time-keys';
import { ReplyKey, StaticReplyKey } from './ReplyKey';
import { t } from '../../lib/i18n';
import { findCandidateSound, type CandidateSound } from '../../lib/conversation-sounds';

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
  return <SoundReplyKey onPress={() => play(layer)} data={{ 'data-music-layer': layer }}>{children}</SoundReplyKey>;
}

export function CandidateSoundKey({ id, children }: { id: string; children: ReactNode }) {
  const play = useContext(CandidateSoundPlayContext);
  const [resolved, setResolved] = useState<{ id: string; sound: CandidateSound }>();
  useEffect(() => {
    if (!play) return;
    let active = true;
    void findCandidateSound(id).then(sound => {
      if (active && sound) setResolved({ id, sound });
    }).catch(() => {});
    return () => { active = false; };
  }, [id, play]);
  if (!play || resolved?.id !== id) return <>{children}</>;
  return <SoundReplyKey onPress={() => play(resolved.sound)} data={{ 'data-music-candidate': id }}>{children}</SoundReplyKey>;
}

function SoundReplyKey({ children, data, onPress }: {
  children: ReactNode;
  data: Record<`data-${string}`, string | number>;
  onPress: () => void | Promise<unknown>;
}) {
  return (
    <ReplyKey
      className="reply-note-key"
      data={{ 'data-music-token': 'sound', ...data }}
      label={t('playSound').replace('{sound}', textOf(children))}
      onPress={onPress}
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
