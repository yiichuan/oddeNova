import type { InterfaceLanguage } from './language-preferences';
import type { Session } from '../hooks/useSessions';
import { getStorageDb, HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME, SESSION_STORE_NAME } from './session-storage';
import { checkDraftVersion, emptyDraft, referencesFor, type DraftChange, type StoredHummingDraft } from './humming-storage';
import { imageOwner } from './image-owner';
import { hummingTakes, projectHummingAttachment } from './humming-transfer';
import { isImageAttachments } from './image-types';
import { isTranscribedHumming } from '../types/humming';
import { TurnSubmissionError } from './errors';

export interface Submission {
  /** Capture the fallback before any lock, upload, or recording preparation. */
  uiLanguage?: InterfaceLanguage;
  signal?: AbortSignal;
  /** Deferred recording saves also run under the send lock. */
  prepare?: (signal?: AbortSignal) => Promise<DraftChange>;
  onAccepted?: () => void;
}

export interface Acceptance {
  ownerKey: string;
  base: Session;
  next: Session;
  draft?: DraftChange;
  retry?: boolean;
  mode: 'persistent' | 'workflow' | 'memory';
  requireExisting: boolean;
  signal: AbortSignal;
  current: () => boolean;
}

export function sameTurnBase(left: Session, right: Session) {
  const head = (session: Session) => session.messages.findLast(m =>
    m.role !== 'progress' && !m.isGreeting && !m.id.startsWith('interrupted-'),
  )?.id;
  return left.id === right.id && left.localTurnId === right.localTurnId
    && left.code === right.code && head(left) === head(right)
    && left.revisions?.at(-1)?.id === right.revisions?.at(-1)?.id;
}

/** The only acknowledgement of a persistent send is a successful tx.done.
 * A workflow uses the same audio stores but never writes a conversation.
 * An unavailable database permits memory-only text/images, never recordings. */
export async function acceptTurn({ ownerKey, base, next, draft, retry, mode, requireExisting, signal, current }: Acceptance) {
  const login = imageOwner();
  const check = () => {
    login.signal.throwIfAborted();
    signal.throwIfAborted();
    if (!current()) throw new TurnSubmissionError('changed_in_another_tab');
  };
  check();
  const user = next.messages.at(-1);
  if (base.id !== next.id || !next.localTurnId || !user || user.role !== 'user'
    || user.id !== next.pendingAgentMessageId) throw new TurnSubmissionError('invalid_turn');
  const uid = mode === 'workflow' ? login.uid : ownerKey.startsWith('user:') ? ownerKey.slice(5) : null;
  if (login.uid !== undefined && uid !== login.uid) throw new TurnSubmissionError('changed_in_another_tab');
  if (user.images?.length && (!uid || !isImageAttachments(user.images) || user.images.some(image => !image.path.startsWith(uid + '/')))) {
    throw new TurnSubmissionError('image_owner_changed');
  }
  const takes = hummingTakes(projectHummingAttachment(user.humming) ?? undefined);
  if (user.humming && (!takes.length || (!retry && !draft))) throw new TurnSubmissionError('invalid_attachment');
  const requiredAudio = retry ? takes.filter(take => !isTranscribedHumming(take)) : takes;
  if (mode !== 'persistent' && !requiredAudio.length) return;
  const db = getStorageDb();
  if (!db || mode === 'memory') throw new TurnSubmissionError('storage_unavailable');
  const tx = db.transaction(requiredAudio.length
    ? [SESSION_STORE_NAME, HUMMING_DRAFT_STORE_NAME, HUMMING_ASSET_STORE_NAME]
    : [SESSION_STORE_NAME], 'readwrite');
  const abort = () => { try { tx.abort(); } catch { /* Already committed. */ } };
  signal.addEventListener('abort', abort, { once: true });
  login.signal.addEventListener('abort', abort, { once: true });
  try {
    const key = [ownerKey, next.id];
    const sessions = tx.objectStore(SESSION_STORE_NAME);
    if (mode === 'persistent') {
      const stored = await sessions.get(key) as Session | undefined;
      if (stored ? !sameTurnBase(stored, base) : requireExisting) throw new TurnSubmissionError('changed_in_another_tab');
    }
    if (requiredAudio.length) {
      const assets = tx.objectStore(HUMMING_ASSET_STORE_NAME);
      const present = await Promise.all(requiredAudio.map(take => assets.get([ownerKey, take.id])));
      if (present.some(asset => !asset?.blob || asset.blob.size === 0)) throw new TurnSubmissionError('recording_unavailable');
      if (draft && !retry) {
        const drafts = tx.objectStore(HUMMING_DRAFT_STORE_NAME);
        const row = await drafts.get(key) as StoredHummingDraft | undefined;
        checkDraftVersion(row, draft);
        const refs = referencesFor(row);
        if (refs.length !== takes.length || refs.some((ref, i) =>
          ref.id !== takes[i].id || ref.durationSeconds !== takes[i].recordingDurationSeconds)) throw new TurnSubmissionError('draft_changed');
        await drafts.put(emptyDraft(ownerKey, next.id, draft.next));
      }
    }
    check();
    if (mode === 'persistent') await sessions.put({ ...next, ownerKey });
    check();
    await tx.done;
  } catch (error) {
    abort();
    await tx.done.catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    login.signal.removeEventListener('abort', abort);
  }
}
