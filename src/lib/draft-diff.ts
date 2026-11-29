import type { ChatMessage } from '../hooks/useChat';
import type { CodeRevision } from '../hooks/useSessions';

/**
 * The synthetic id of the manual-edit segment at the tail of the reading. It
 * belongs to no message: the segment is derived from the working draft every
 * render rather than stored, so nothing about it can drift out of step with the
 * code the editor is actually holding.
 */
export const DRAFT_SEGMENT_ID = '__draft__';

function recordedCode(message: ChatMessage): string | undefined {
  if (message.role === 'user') return message.manualEditCode;
  if (message.role === 'assistant') return message.code;
  return undefined;
}

/** Null means the conversation has no earlier version to compare against. */
export function draftBaseCode(messages: ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const code = recordedCode(messages[index]);
    if (code != null) return code;
  }
  return null;
}

export function manualEditRevisions(messages: ChatMessage[]): Map<string, CodeRevision> {
  const edits = new Map<string, CodeRevision>();
  let base: string | null = null;
  for (const message of messages) {
    const code = recordedCode(message);
    if (code == null) continue;
    if (message.role === 'user' && base !== null && base !== code) {
      edits.set(message.id, {
        id: `${message.id}-manual-edit`,
        beforeCode: base,
        afterCode: code,
        playbackStatus: 'not_attempted',
        createdAt: message.timestamp,
      });
    }
    base = code;
  }
  return edits;
}

/**
 * The code a rollback to `messageId` puts back: what the editor held when that
 * message was sent, or null where the message is not in the reading.
 *
 * A submitted manual edit records the editor directly. The turn's revision
 * also records its starting code, including older edits and scripts without
 * a prior take. The last recorded code is the fallback for a reply without
 * a revision.
 *
 * With neither — no take before the message and none recorded for it — nothing
 * in the reading wrote the code; if nothing after it did either, the editor
 * still holds the user's own script and the rollback leaves it there.
 */
export function codeBeforeMessage(
  messages: ChatMessage[],
  revisions: readonly CodeRevision[] | undefined,
  messageId: string,
  currentCode: string,
): string | null {
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) return null;
  const manualEditCode = messages[index].manualEditCode;
  if (manualEditCode !== undefined) return manualEditCode;

  const later = messages.slice(index + 1);
  const nextUser = later.findIndex((message) => message.role === 'user');
  const turn = nextUser < 0 ? later : later.slice(0, nextUser);
  for (const message of turn) {
    if (message.role !== 'assistant' || message.code == null || !message.revisionId) continue;
    const revision = revisions?.find((candidate) => candidate.id === message.revisionId);
    if (revision) return revision.beforeCode;
  }

  const base = draftBaseCode(messages.slice(0, index));
  if (base !== null) return base;
  return later.some((message) => message.role === 'assistant' && message.code != null) ? '' : currentCode;
}
