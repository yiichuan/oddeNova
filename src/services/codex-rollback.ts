import type { ChatMessage } from '../hooks/useChat';

// Keep only IDs. Older versions recorded just the message ID, which a retry
// reuses. A receipt from before round IDs were stored still names its revision.
type Batch = { messageIds: string[]; removedTurns?: string[] };
export function removedCodexTurns(messages: ChatMessage[]) {
  return messages.flatMap(m => {
    const turn = m.codexTurnId ?? m.legacyCodexTurnId;
    if (m.role === 'user' && turn) return [turn];
    return m.role === 'assistant' && !m.manualEdit && m.revisionId?.startsWith('rev-') ? [m.revisionId.slice(4)] : [];
  });
}
const storageKey = (owner: string, id: string) => 'oddenova:codex-rewind:' + JSON.stringify([owner, id]);
const fallback = new Map<string, Batch[]>();
const syncing = new Map<string, Promise<void>>();

function read(key: string): Batch[] {
  const memory = fallback.get(key);
  if (memory) return memory;
  try {
    const queue: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(queue)) return [];
    const ids = (values: unknown) => Array.isArray(values) && values.every(v => typeof v === 'string');
    const batches = queue.map(batch => Array.isArray(batch) ? { messageIds: batch } : batch);
    return batches.every(b => ids(b?.messageIds) && (!b.removedTurns || ids(b.removedTurns))) ? batches : [];
  }
  catch { return []; }
}

function write(key: string, queue: Batch[]) {
  try {
    if (queue.length) localStorage.setItem(key, JSON.stringify(queue));
    else localStorage.removeItem(key);
    fallback.delete(key);
  } catch {
    fallback.set(key, queue);
  }
}

// A quick follow-up can carry the rewind in its own /turn request.
const scheduled = new Map<string, { cancel: () => void; running?: Promise<void> }>();

export function stageCodexRollback(owner: string, id: string, removed: string[], removedTurns?: string[]) {
  const key = storageKey(owner, id);
  write(key, [...read(key), { messageIds: removed, removedTurns }]);
}

export function queueCodexRollback(owner: string, id: string, removed: string[], running?: Promise<void>, removedTurns?: string[]) {
  const key = storageKey(owner, id);
  stageCodexRollback(owner, id, removed, removedTurns);
  const previous = scheduled.get(key);
  previous?.cancel();
  const barrier = running ?? previous?.running;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      scheduled.delete(key);
      flushCodexRollbacks(owner, id, barrier).then(resolve, reject);
    }, 1200);
    scheduled.set(key, { running: barrier, cancel() {
      clearTimeout(timer);
      scheduled.delete(key);
      resolve();
    } });
  });
}

// Called under the session turn lock. Acknowledge only the batches attached
// to this request, never a subsequent click made while it was in flight.
export async function pendingCodexRollback(owner: string, id: string, signal: AbortSignal) {
  const key = storageKey(owner, id);
  const delayed = scheduled.get(key);
  delayed?.cancel();
  // Only wait for predecessors. A later rollback may itself be waiting for
  // this turn to cancel and must not become a dependency of this turn.
  await Promise.allSettled([delayed?.running, syncing.get(key)]);
  signal.throwIfAborted();
  const batches = read(key);
  if (!batches.length) return;
  const removedTurns = [...new Set(batches.flatMap(b => b.removedTurns ?? []))];
  return {
    messageIds: [...new Set(batches.flatMap(b => b.messageIds))],
    removedTurns: removedTurns.length ? removedTurns : undefined,
    acknowledge() {
      const current = read(key);
      if (JSON.stringify(current.slice(0, batches.length)) === JSON.stringify(batches))
        write(key, current.slice(batches.length));
    },
  };
}

export function flushCodexRollbacks(owner: string, id: string, running?: Promise<void>): Promise<void> {
  const key = storageKey(owner, id);
  const active = syncing.get(key);
  // A click can arrive between the last read and release of the Web Lock.
  if (active) return active.then(() => flushCodexRollbacks(owner, id, running));
  const count = read(key).length;
  if (!count) return Promise.resolve();

  async function drain() {
    await running?.catch(() => {});
    const { rewindRemovedTurns } = await import('./codex-client');
    // Do not consume batches staged for a new turn during a slow request.
    for (let i = 0; i < count; i++) {
      const removed = read(key)[0];
      if (!removed) return;
      await rewindRemovedTurns(owner, id, removed.messageIds, undefined, removed.removedTurns);
      // Further clicks may have queued another rollback during the request.
      write(key, read(key).slice(1));
    }
  }

  const locks = globalThis.navigator?.locks;
  const task = (locks ? locks.request(key, drain) : drain()).finally(() => syncing.delete(key));
  syncing.set(key, task);
  return task;
}
