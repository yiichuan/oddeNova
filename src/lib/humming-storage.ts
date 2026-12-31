import {
  getStorageDb,
  HUMMING_ASSET_STORE_NAME,
  HUMMING_DRAFT_STORE_NAME,
  isSessionStoragePersistent,
  openDB,
  SESSION_STORE_NAME,
} from './session-storage';
import type { Session } from '../hooks/useSessions';
import type { LocalHummingAsset, LocalHummingDraft } from '../types/humming';
import { hummingTakes } from './humming-transfer';

export interface SessionRollback {
  ready: Promise<void>;
  next: Session;
  persistent: boolean;
  current: () => boolean;
  matches: (stored: Session) => boolean;
}

export interface DraftChange {
  expected: string | null;
  next: string;
}

export interface StoredHummingDraft {
  version?: string;
  ownerKey: string;
  sessionId: string;
  id: string;
  durationSeconds: number;
  createdAt: number;
  earlier?: StoredHummingDraft[];
}
export function referencesFor(draft?: StoredHummingDraft): StoredHummingDraft[] {
  if (!draft?.id) return [];
  const { earlier, ...latest } = draft;
  return [...(earlier ?? []), latest];
}
// Empty rows are version fences. A delayed save that observed an empty
// composer before a send/rollback must not resurrect that composer's takes.
export function emptyDraft(ownerKey: string, sessionId: string, version: string): StoredHummingDraft {
  return { ownerKey, sessionId, id: '', createdAt: 0, durationSeconds: 0, version };
}

export function checkDraftVersion(row: StoredHummingDraft | undefined, change?: DraftChange) {
  if (change && change.expected !== (row?.version ?? row?.id ?? null)) throw new Error('draft_changed');
}

const earlierReferences = (previous: StoredHummingDraft | undefined, id: string) =>
  previous?.id === id ? previous.earlier : referencesFor(previous).filter(take => take.id !== id);

const memoryAssets = new Map<string, LocalHummingAsset>();
const memoryDrafts = new Map<string, StoredHummingDraft>();
const assetKey = (ownerKey: string, id: string) => ownerKey + '\u0000' + id;
const draftKey = (ownerKey: string, sessionId: string) => ownerKey + '\u0000' + sessionId;

export interface SaveHummingDraftResult {
  persistent: boolean;
}

export async function saveHummingDraft(
  draft: LocalHummingDraft,
  append = false,
  signal?: AbortSignal,
  change?: DraftChange,
): Promise<SaveHummingDraftResult> {
  await openDB();
  signal?.throwIfAborted();
  const db = getStorageDb();
  const reference: StoredHummingDraft = {
    version: change?.next ?? crypto.randomUUID(),
    ownerKey: draft.ownerKey,
    sessionId: draft.sessionId,
    id: draft.id,
    durationSeconds: draft.durationSeconds,
    createdAt: draft.createdAt,
  };

  if (!db) {
    checkDraftVersion(memoryDrafts.get(draftKey(draft.ownerKey, draft.sessionId)), change);
    memoryAssets.set(assetKey(draft.ownerKey, draft.id), draft);
    const key = draftKey(draft.ownerKey, draft.sessionId);
    if (append) reference.earlier = earlierReferences(memoryDrafts.get(key), draft.id);
    memoryDrafts.set(key, reference);
    return { persistent: false };
  }

  const transaction = db.transaction(
    [HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME],
    'readwrite',
  );
  const drafts = transaction.objectStore(HUMMING_DRAFT_STORE_NAME);
  const abort = () => {
    try { transaction.abort(); } catch { /* Commit won. */ }
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const previous = await drafts.get([draft.ownerKey, draft.sessionId]) as StoredHummingDraft | undefined;
    signal?.throwIfAborted();
    checkDraftVersion(previous, change);
    if (append) reference.earlier = earlierReferences(previous, draft.id);
    await Promise.all([
      transaction.objectStore(HUMMING_ASSET_STORE_NAME).put(draft),
      drafts.put(reference),
      transaction.done,
    ]);
    return { persistent: isSessionStoragePersistent() };
  } catch (error) {
    abort();
    await transaction.done.catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

/**
 * Replace a draft only when the durable store is available. Re-recording must
 * never overwrite the old draft with a memory-only candidate: callers keep
 * that candidate in page state and can retry this operation later.
 */
export async function replaceHummingDraftIfPersistent(
  draft: LocalHummingDraft,
  signal?: AbortSignal,
  change?: DraftChange,
): Promise<SaveHummingDraftResult> {
  await openDB();
  if (signal?.aborted) return { persistent: false };
  const db = getStorageDb();
  if (!db || !isSessionStoragePersistent()) return { persistent: false };

  const transaction = db.transaction(
    [HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME, SESSION_STORE_NAME],
    'readwrite',
  );
  const abortTransaction = () => {
    try { transaction.abort(); } catch { /* It may already have committed. */ }
  };
  signal?.addEventListener('abort', abortTransaction, { once: true });
  const assets = transaction.objectStore(HUMMING_ASSET_STORE_NAME);
  const drafts = transaction.objectStore(HUMMING_DRAFT_STORE_NAME);
  try {
    if (signal?.aborted) abortTransaction();
    const [previous, storedDrafts, sessions] = await Promise.all([
      drafts.get([draft.ownerKey, draft.sessionId]) as Promise<StoredHummingDraft | undefined>,
      drafts.getAll() as Promise<StoredHummingDraft[]>,
      transaction.objectStore(SESSION_STORE_NAME).getAll() as Promise<(Session & { ownerKey: string })[]>,
    ]);

    checkDraftVersion(previous, change);
    const reference: StoredHummingDraft = {
      version: change?.next ?? crypto.randomUUID(),
      ownerKey: draft.ownerKey,
      sessionId: draft.sessionId,
      id: draft.id,
      durationSeconds: draft.durationSeconds,
      createdAt: draft.createdAt,
      earlier: previous?.earlier,
    };
    const writes: Promise<unknown>[] = [
      assets.put({
        ownerKey: draft.ownerKey,
        id: draft.id,
        sessionId: draft.sessionId,
        blob: draft.blob,
        mimeType: draft.mimeType,
        createdAt: draft.createdAt,
      }),
      drafts.put(reference),
    ];

    if (previous?.id && previous.id !== draft.id && !draft.ownerKey.startsWith('agent-workflow:')) {
      const referencedByMessage = sessions.some((session) => (
        session.ownerKey === draft.ownerKey
        && session.messages.some((message) => hummingTakes(message.humming).some(take => take.id === previous.id))
      ));
      const referencedByAnotherDraft = storedDrafts.some((stored) => (
        stored.ownerKey === draft.ownerKey
        && stored.sessionId !== draft.sessionId
        && referencesFor(stored).some(take => take.id === previous.id)
      ));
      if (!referencedByMessage && !referencedByAnotherDraft) {
        writes.push(assets.delete([draft.ownerKey, previous.id]));
      }
    }

    await Promise.all([...writes, transaction.done]);
    return { persistent: true };
  } catch (error) {
    abortTransaction();
    await transaction.done.catch(() => {});
    if (signal?.aborted) return { persistent: false };
    throw error;
  } finally {
    signal?.removeEventListener('abort', abortTransaction);
  }
}

// Prepare all previews before replacing any references in this transaction.
export async function readHummingDrafts(ownerKey: string, sessionId: string, restore?: {
  takes: { id: string; recordingDurationSeconds: number }[];
  change: DraftChange;
  signal?: AbortSignal;
  prepare?: (takes: LocalHummingDraft[]) => void;
  rollback?: SessionRollback;
}) {
  await openDB();
  restore?.signal?.throwIfAborted();
  const db = getStorageDb();
  const key = draftKey(ownerKey, sessionId);
  const rollback = restore?.rollback;
  const stores = [HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME];
  if (rollback?.persistent) stores.push(SESSION_STORE_NAME);
  const tx = db?.transaction(stores, restore ? 'readwrite' : 'readonly');
  const sessions = rollback?.persistent ? tx?.objectStore(SESSION_STORE_NAME) : undefined;
  const stored = sessions ? await sessions.get([ownerKey, sessionId]) : undefined;
  if (rollback?.persistent && (!stored || !rollback.matches(stored))) throw new Error('draft_changed');
  const drafts = tx?.objectStore(HUMMING_DRAFT_STORE_NAME);
  const row: StoredHummingDraft | undefined = drafts ? await drafts.get([ownerKey, sessionId]) : memoryDrafts.get(key);
  checkDraftVersion(row, restore?.change);
  const refs = restore ? restore.takes.map(t => ({ id: t.id, durationSeconds: t.recordingDurationSeconds })) : referencesFor(row);
  const assets = await Promise.all(refs.map(async ({ id, durationSeconds }) => {
    const asset: LocalHummingAsset | undefined = tx
      ? await tx.objectStore(HUMMING_ASSET_STORE_NAME).get([ownerKey, id])
      : memoryAssets.get(assetKey(ownerKey, id));
    return asset?.blob && asset.blob.size !== 0 ? { ...asset, sessionId, durationSeconds } : null;
  }));
  const missing = assets.some(asset => !asset);
  const takes = missing ? [] : assets.filter(asset => asset !== null);
  if (restore && !missing) {
    restore.signal?.throwIfAborted();
    if (rollback && (!rollback.current() || rollback.next.id !== sessionId)) throw new Error('session_changed');
    restore.prepare?.(takes);
    const references = takes.map(({ id, durationSeconds, createdAt }) => ({ ownerKey, sessionId, id, durationSeconds, createdAt }));
    const latest = references.pop();
    const next = latest ? { ...latest, earlier: references, version: restore.change.next }
      : emptyDraft(ownerKey, sessionId, restore.change.next);
    const abort = () => { try { tx?.abort(); } catch { /* already committed */ } };
    restore.signal?.addEventListener('abort', abort, { once: true });
    try {
      if (rollback?.persistent) {
        if (!sessions?.put) throw new Error('storage_unavailable');
        await sessions.put({ ...rollback.next, ownerKey });
      }
      if (drafts?.put) await drafts.put(next);
      else memoryDrafts.set(key, next);
      await tx?.done;
      // Cancellation can arrive after commit but before the complete event.
      // Undo only our own swap, never a new draft written by another tab.
      if (restore.signal?.aborted || (rollback && !rollback.current())) {
        if (db) {
          const undo = db.transaction(stores, 'readwrite');
          const refs = undo.objectStore(HUMMING_DRAFT_STORE_NAME);
          const history = sessions ? undo.objectStore(SESSION_STORE_NAME) : undefined;
          const latest = await refs.get([ownerKey, sessionId]);
          const live = await history?.get([ownerKey, sessionId]);
          // A later history write does not take ownership of our draft swap.
          if (latest?.version === restore.change.next) {
            if (history && live?.localTurnId === rollback?.next.localTurnId) await history.put(stored);
            if (row) await refs.put(row);
            else await refs.delete([ownerKey, sessionId]);
          }
          await undo.done;
        } else if (memoryDrafts.get(key)?.version === restore.change.next) {
          if (row) memoryDrafts.set(key, row);
          else memoryDrafts.delete(key);
        }
        restore.signal?.throwIfAborted();
        throw new Error('session_changed');
      }
      return { takes, missing, version: restore.change.next };
    } catch (error) {
      abort();
      await tx?.done.catch(() => {});
      throw error;
    } finally {
      restore.signal?.removeEventListener('abort', abort);
    }
  }
  await tx?.done;
  return { takes, missing, version: row?.version ?? row?.id ?? null };
}

export async function getHummingDraft(
  ownerKey: string,
  sessionId: string,
): Promise<LocalHummingDraft | null> {
  await openDB();
  const db = getStorageDb();
  if (!db) {
    const reference = memoryDrafts.get(draftKey(ownerKey, sessionId));
    if (!reference) return null;
    const asset = memoryAssets.get(assetKey(ownerKey, reference.id));
    return asset ? { ...asset, sessionId, durationSeconds: reference.durationSeconds } : null;
  }

  const transaction = db.transaction(
    [HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME],
    'readonly',
  );
  const reference = await transaction.objectStore(HUMMING_DRAFT_STORE_NAME).get([ownerKey, sessionId]) as
    | StoredHummingDraft
    | undefined;
  if (!reference) return null;
  const asset = await transaction.objectStore(HUMMING_ASSET_STORE_NAME).get([ownerKey, reference.id]) as
    | LocalHummingAsset
    | undefined;
  await transaction.done;
  return asset ? { ...asset, sessionId, durationSeconds: reference.durationSeconds } : null;
}

export async function getEarlierHummingDrafts(ownerKey: string, sessionId: string): Promise<LocalHummingDraft[]> {
  await openDB();
  const db = getStorageDb();
  const reference = db
    ? await db.get(HUMMING_DRAFT_STORE_NAME, [ownerKey, sessionId]) as StoredHummingDraft | undefined
    : memoryDrafts.get(draftKey(ownerKey, sessionId));
  const takes = await Promise.all((reference?.earlier ?? []).map(async take => {
    const asset = await getHummingAsset(ownerKey, take.id);
    return asset ? { ...asset, sessionId, durationSeconds: take.durationSeconds } : null;
  }));
  return takes.filter(take => take !== null);
}

export async function getHummingAsset(
  ownerKey: string,
  id: string,
): Promise<LocalHummingAsset | null> {
  await openDB();
  const db = getStorageDb();
  if (!db) return memoryAssets.get(assetKey(ownerKey, id)) ?? null;
  return await db.get(HUMMING_ASSET_STORE_NAME, [ownerKey, id]) as LocalHummingAsset | undefined ?? null;
}

/** Find another conversation or draft that still owns a recording reference. */
function survivingReferences(
  sessions: readonly Session[],
  drafts: readonly StoredHummingDraft[],
  deletedSessionId: string,
): Map<string, string> {
  const references = new Map<string, string>();
  for (const session of sessions) {
    if (session.id === deletedSessionId) continue;
    for (const message of session.messages) {
      for (const take of hummingTakes(message.humming)) references.set(take.id, session.id);
    }
  }
  for (const draft of drafts) {
    if (draft.sessionId !== deletedSessionId) {
      for (const take of referencesFor(draft)) references.set(take.id, draft.sessionId);
    }
  }
  return references;
}

/** Delete only recordings that no surviving conversation or draft references. */
export async function deleteHummingDataForSession(
  ownerKey: string,
  sessionId: string,
  survivingSessions: readonly Session[] = [],
): Promise<void> {
  await openDB();
  const db = getStorageDb();
  if (!db) {
    const reference = memoryDrafts.get(draftKey(ownerKey, sessionId));
    const retained = survivingReferences(
      survivingSessions,
      [...memoryDrafts.values()].filter((draft) => draft.ownerKey === ownerKey),
      sessionId,
    );
    memoryDrafts.delete(draftKey(ownerKey, sessionId));
    for (const [key, asset] of memoryAssets) {
      if (asset.ownerKey !== ownerKey || (asset.sessionId !== sessionId && !referencesFor(reference).some(take => take.id === asset.id))) continue;
      const nextSessionId = retained.get(asset.id);
      if (nextSessionId) memoryAssets.set(key, { ...asset, sessionId: nextSessionId });
      else memoryAssets.delete(key);
    }
    return;
  }

  // Include sessions in the transaction so another tab's branch and this
  // cleanup cannot interleave their persisted reference updates.
  const transaction = db.transaction(
    [HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME, SESSION_STORE_NAME],
    'readwrite',
  );
  const assets = transaction.objectStore(HUMMING_ASSET_STORE_NAME);
  const drafts = transaction.objectStore(HUMMING_DRAFT_STORE_NAME);
  const [storedSessions, storedDrafts, ownedAssets] = await Promise.all([
    transaction.objectStore(SESSION_STORE_NAME).getAll() as Promise<(Session & { ownerKey: string })[]>,
    drafts.getAll() as Promise<StoredHummingDraft[]>,
    assets.index('by-owner-session').getAll(IDBKeyRange.only([ownerKey, sessionId])) as Promise<LocalHummingAsset[]>,
  ]);
  const ownedDrafts = storedDrafts.filter((draft) => draft.ownerKey === ownerKey);
  const retained = survivingReferences(
    [...storedSessions.filter((session) => session.ownerKey === ownerKey), ...survivingSessions],
    ownedDrafts,
    sessionId,
  );
  const reference = ownedDrafts.find((draft) => draft.sessionId === sessionId);
  for (const take of referencesFor(reference)) {
    if (ownedAssets.some(asset => asset.id === take.id)) continue;
    const asset = await assets.get([ownerKey, take.id]) as LocalHummingAsset | undefined;
    if (asset) ownedAssets.push(asset);
  }
  await Promise.all([
    ...ownedAssets.map((asset) => {
      const nextSessionId = retained.get(asset.id);
      return nextSessionId
        ? assets.put({ ...asset, sessionId: nextSessionId })
        : assets.delete([ownerKey, asset.id]);
    }),
    drafts.delete([ownerKey, sessionId]),
    transaction.done,
  ]);
}

/** Remove the unsent reference after a user message is durably accepted. */
// Rollback references existing assets. Replace all takes in one write so a
// superseded restoration cannot leave a partially restored recording.
export async function setHummingDraftReferences(
  ownerKey: string, sessionId: string, takes: LocalHummingDraft[], signal?: AbortSignal,
): Promise<void> {
  await openDB();
  signal?.throwIfAborted();
  const refs = takes.map(({ id, durationSeconds, createdAt }) =>
    ({ ownerKey, sessionId, id, durationSeconds, createdAt }));
  const latest = refs.pop();
  const reference = latest && { ...latest, earlier: refs, version: crypto.randomUUID() };
  const db = getStorageDb();
  if (!db) {
    const key = draftKey(ownerKey, sessionId);
    if (reference) memoryDrafts.set(key, reference);
    else memoryDrafts.delete(key);
    return;
  }
  const tx = db.transaction(HUMMING_DRAFT_STORE_NAME, 'readwrite');
  const abort = () => {
    try { tx.abort(); } catch { /* Already committed. */ }
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    await Promise.all([
      reference ? tx.store.put(reference) : tx.store.delete([ownerKey, sessionId]),
      tx.done,
    ]);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

export function clearHummingDraft(ownerKey: string, sessionId: string, signal?: AbortSignal) {
  return setHummingDraftReferences(ownerKey, sessionId, [], signal);
}

/** Discard an unsent draft without deleting a recording still used by history. */
export async function discardHummingDraft(ownerKey: string, sessionId: string, id?: string, change?: DraftChange): Promise<void> {
  await openDB();
  const db = getStorageDb();
  if (!db) {
    const key = draftKey(ownerKey, sessionId);
    const reference = memoryDrafts.get(key);
    checkDraftVersion(reference, change);
    const remaining = referencesFor(reference).filter(take => id !== undefined && take.id !== id);
    const last = remaining.pop();
    if (last) memoryDrafts.set(key, { ...last, earlier: remaining, version: change?.next ?? crypto.randomUUID() });
    else if (change) memoryDrafts.set(key, emptyDraft(ownerKey, sessionId, change.next));
    else memoryDrafts.delete(key);
    for (const removed of referencesFor(reference).filter(take => id === undefined || take.id === id)) {
      const retained = survivingReferences(
        [], [...memoryDrafts.values()].filter((draft) => draft.ownerKey === ownerKey), '',
      );
      const asset = memoryAssets.get(assetKey(ownerKey, removed.id));
      const nextSessionId = retained.get(removed.id);
      if (asset && nextSessionId) memoryAssets.set(assetKey(ownerKey, removed.id), { ...asset, sessionId: nextSessionId });
      else memoryAssets.delete(assetKey(ownerKey, removed.id));
    }
    return;
  }

  const transaction = db.transaction(
    [HUMMING_ASSET_STORE_NAME, HUMMING_DRAFT_STORE_NAME, SESSION_STORE_NAME],
    'readwrite',
  );
  const drafts = transaction.objectStore(HUMMING_DRAFT_STORE_NAME);
  const assets = transaction.objectStore(HUMMING_ASSET_STORE_NAME);
  const reference = await drafts.get([ownerKey, sessionId]) as StoredHummingDraft | undefined;
  checkDraftVersion(reference, change);
  if (reference || change) {
    const [sessions, storedDrafts] = await Promise.all([
      transaction.objectStore(SESSION_STORE_NAME).getAll() as Promise<(Session & { ownerKey: string })[]>,
      drafts.getAll() as Promise<StoredHummingDraft[]>,
    ]);
    const retained = survivingReferences(
      sessions.filter((session) => session.ownerKey === ownerKey),
      storedDrafts.filter((draft) => draft.ownerKey === ownerKey && draft.sessionId !== sessionId),
      '',
    );
    const remaining = referencesFor(reference).filter(take => id !== undefined && take.id !== id);
    const last = remaining.pop();
    const removals = referencesFor(reference).filter(take => id === undefined || take.id === id);
    await Promise.all([
      last ? drafts.put({ ...last, earlier: remaining, version: change?.next ?? crypto.randomUUID() })
        : change ? drafts.put(emptyDraft(ownerKey, sessionId, change.next)) : drafts.delete([ownerKey, sessionId]),
      ...removals.map(async take => {
        // Workflow sessions live in memory. Their workspace teardown owns GC.
        if (ownerKey.startsWith('agent-workflow:')) return;
        const nextSessionId = retained.get(take.id);
        if (!nextSessionId) return assets.delete([ownerKey, take.id]);
        const asset = await assets.get([ownerKey, take.id]) as LocalHummingAsset | undefined;
        if (asset) await assets.put({ ...asset, sessionId: nextSessionId });
      }),
    ]);
  }
  await transaction.done;
}
