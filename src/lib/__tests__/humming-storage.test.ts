import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB, type IDBPDatabase } from 'idb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../hooks/useSessions';
import { hummingAttachment, hummingDraft, hummingRecording } from './fixtures/humming';
import { acceptTurn, type Acceptance } from '../turn-storage';
import { readHummingDrafts, clearHummingDraft, discardHummingDraft, deleteHummingDataForSession, getEarlierHummingDrafts, getHummingAsset, getHummingDraft, replaceHummingDraftIfPersistent, saveHummingDraft, setHummingDraftReferences } from '../humming-storage';

let db: IDBPDatabase;
let storageUnavailable = false;
vi.mock('../session-storage', () => ({
  openDB: async () => undefined,
  getStorageDb: () => storageUnavailable ? null : db,
  isSessionStoragePersistent: () => true,
  HUMMING_ASSET_STORE_NAME: 'assets', HUMMING_DRAFT_STORE_NAME: 'drafts', SESSION_STORE_NAME: 'sessions',
}));

function session(id: string, ownerKey = 'guest'): Session & { ownerKey: string } {
  return {
    id, ownerKey, title: id, code: '', createdAt: 1, updatedAt: 1,
    messages: [{ id: 'user-1', role: 'user', content: '', timestamp: 1, humming: hummingAttachment() }],
  };
}

describe('humming asset references', () => {
  beforeEach(async () => {
    storageUnavailable = false;
    vi.stubGlobal('indexedDB', new IDBFactory());
    db = await openDB('humming-test', 1, {
      upgrade(database) {
        const assets = database.createObjectStore('assets', { keyPath: ['ownerKey', 'id'] });
        assets.createIndex('by-owner-session', ['ownerKey', 'sessionId']);
        database.createObjectStore('drafts', { keyPath: ['ownerKey', 'sessionId'] });
        database.createObjectStore('sessions', { keyPath: ['ownerKey', 'id'] });
      },
    });
  });
  afterEach(() => { db?.close(); vi.unstubAllGlobals(); });

  it('prevents stale clears and restores from writing after a newer version', async () => {
    const first = hummingDraft();
    const second = { ...first, id: '22222222-2222-4222-8222-222222222222' };
    await saveHummingDraft(first);
    await saveHummingDraft(second);
    const old = new AbortController();
    const clear = clearHummingDraft('guest', 'source', old.signal);
    const restore = setHummingDraftReferences('guest', 'source', [first], old.signal);
    old.abort();
    await Promise.all([expect(clear).rejects.toThrow(), expect(restore).rejects.toThrow()]);
    expect((await getHummingDraft('guest', 'source'))?.id).toBe(second.id);
    await setHummingDraftReferences('guest', 'source', [second, first]);
    expect((await getHummingDraft('guest', 'source'))?.id).toBe(first.id);
    expect((await getEarlierHummingDrafts('guest', 'source')).map(take => take.id)).toEqual([second.id]);
  });

  it('persists takes in order and removes only the selected recording', async () => {
    const first = hummingDraft();
    const second = { ...first, id: '22222222-2222-4222-8222-222222222222' };
    await saveHummingDraft(first);
    await saveHummingDraft(second, true);
    expect((await getEarlierHummingDrafts('guest', 'source')).map(take => take.id)).toEqual([first.id]);
    expect((await getHummingDraft('guest', 'source'))?.id).toBe(second.id);

    await discardHummingDraft('guest', 'source', second.id);
    expect(await getHummingAsset('guest', second.id)).toBeNull();
    expect((await getHummingDraft('guest', 'source'))?.id).toBe(first.id);
    expect(await getEarlierHummingDrafts('guest', 'source')).toEqual([]);
  });

  it('keeps a branch recording after deleting its source, then removes it after the last branch', async () => {
    await saveHummingDraft(hummingDraft());
    await clearHummingDraft('guest', 'source');
    await db.put('sessions', session('branch'));
    await deleteHummingDataForSession('guest', 'source');
    const asset = await getHummingAsset('guest', hummingAttachment().id);
    expect(asset?.blob).toBeInstanceOf(Blob);
    expect(asset?.sessionId).toBe('branch');

    await db.delete('sessions', ['guest', 'branch']);
    await deleteHummingDataForSession('guest', 'branch');
    expect(await getHummingAsset('guest', hummingAttachment().id)).toBeNull();
  });

  it('discarding a restored draft keeps another branch recording', async () => {
    await db.put('sessions', session('branch'));
    await saveHummingDraft(hummingDraft());
    await discardHummingDraft('guest', 'source');
    expect((await getHummingAsset('guest', hummingAttachment().id))?.sessionId).toBe('branch');
    expect(await db.get('drafts', ['guest', 'source'])).toBeUndefined();
  });

  it('keeps an in-memory branch while its checkpoint is still pending', async () => {
    await saveHummingDraft(hummingDraft());
    await deleteHummingDataForSession('guest', 'source', [session('branch')]);
    expect((await getHummingAsset('guest', hummingAttachment().id))?.sessionId).toBe('branch');
  });

  it('does not use another account reference to retain the deleted recording', async () => {
    await saveHummingDraft(hummingDraft());
    await db.put('sessions', session('other-account-branch', 'user:other'));
    await deleteHummingDataForSession('guest', 'source');
    expect(await getHummingAsset('guest', hummingAttachment().id)).toBeNull();
  });

  it('keeps a recording referenced by another unsent draft', async () => {
    await saveHummingDraft(hummingDraft());
    await saveHummingDraft(hummingDraft('branch'));
    await deleteHummingDataForSession('guest', 'source');
    expect(await getHummingAsset('guest', hummingAttachment().id)).not.toBeNull();
    await deleteHummingDataForSession('guest', 'branch');
    expect(await getHummingAsset('guest', hummingAttachment().id)).toBeNull();
  });

  it('atomically replaces an unreferenced draft and removes its old local asset', async () => {
    const original = hummingDraft();
    const replacement = { ...hummingDraft(), id: '22222222-2222-4222-8222-222222222222', createdAt: 2 };
    await saveHummingDraft(original);

    expect(await replaceHummingDraftIfPersistent(replacement)).toEqual({ persistent: true });
    expect((await getHummingDraft('guest', 'source'))?.id).toBe(replacement.id);
    expect(await getHummingAsset('guest', original.id)).toBeNull();
    expect(await getHummingAsset('guest', replacement.id)).not.toBeNull();
  });

  it('keeps the prior asset when a message still references it', async () => {
    const original = hummingDraft();
    const replacement = { ...hummingDraft(), id: '33333333-3333-4333-8333-333333333333', createdAt: 2 };
    await saveHummingDraft(original);
    await db!.put('sessions', session('branch'));

    await replaceHummingDraftIfPersistent(replacement);

    expect((await getHummingDraft('guest', 'source'))?.id).toBe(replacement.id);
    expect(await getHummingAsset('guest', original.id)).not.toBeNull();
  });

  it('does not change the durable draft when storage is unavailable', async () => {
    const original = hummingDraft();
    const replacement = { ...hummingDraft(), id: '44444444-4444-4444-8444-444444444444', createdAt: 2 };
    await saveHummingDraft(original);
    storageUnavailable = true;

    expect(await replaceHummingDraftIfPersistent(replacement)).toEqual({ persistent: false });
    storageUnavailable = false;

    expect((await getHummingDraft('guest', 'source'))?.id).toBe(original.id);
    expect(await getHummingAsset('guest', replacement.id)).toBeNull();
  });

  it('does not change the durable draft when replacement is aborted', async () => {
    const original = hummingDraft();
    const replacement = { ...hummingDraft(), id: '55555555-5555-4555-8555-555555555555', createdAt: 2 };
    await saveHummingDraft(original);
    const controller = new AbortController();
    const pending = replaceHummingDraftIfPersistent(replacement, controller.signal);
    controller.abort();

    expect(await pending).toEqual({ persistent: false });
    expect((await getHummingDraft('guest', 'source'))?.id).toBe(original.id);
    expect(await getHummingAsset('guest', replacement.id)).toBeNull();
  });
  async function prepared(controller = new AbortController(), ownerKey = 'guest'): Promise<Acceptance> {
    const base = { ...session('source', ownerKey), messages: [] };
    const next = { ...session('source', ownerKey), localTurnId: 'turn-1', pendingAgentMessageId: 'user-1' };
    await saveHummingDraft(hummingDraft('source', ownerKey), false, undefined, { expected: null, next: 'recorded' });
    return { ownerKey, base, next, requireExisting: false, signal: controller.signal, mode: 'persistent',
      draft: { expected: 'recorded', next: 'sent' }, current: () => true };
  }

  it('accepts a message and pending marker in the same transaction as consuming only its draft', async () => {
    const request = await prepared();
    await acceptTurn(request);
    expect(await db.get('sessions', ['guest', 'source'])).toMatchObject(request.next);
    expect(await readHummingDrafts('guest', 'source')).toMatchObject({ version: 'sent', takes: [] });
    expect(await getHummingAsset('guest', hummingDraft().id)).toBeTruthy();
    await expect(saveHummingDraft(hummingDraft(), true, undefined, request.draft)).rejects.toThrow('draft_changed');
    expect(await getHummingDraft('guest', 'source')).toBeNull();
  });

  it('rejects malformed or mismatched recording metadata without writing a receipt', async () => {
    const request = await prepared();
    const take = request.next.messages[0].humming!;
    take.recordingDurationSeconds = -1;
    await expect(acceptTurn(request)).rejects.toThrow('invalid_attachment');
    take.recordingDurationSeconds = 6;
    await expect(acceptTurn(request)).rejects.toThrow('draft_changed');
    expect(await db.get('sessions', ['guest', 'source'])).toBeUndefined();
    expect((await readHummingDrafts('guest', 'source')).version).toBe('recorded');
  });

  it('does not accept an audio key without its recording data', async () => {
    const request = await prepared();
    const { ownerKey, sessionId, id } = hummingDraft();
    await db.put('assets', { ownerKey, sessionId, id });
    await expect(acceptTurn(request)).rejects.toThrow('recording_unavailable');
    expect(await readHummingDrafts(ownerKey, sessionId)).toMatchObject({ takes: [], missing: true });
    expect(await db.get('sessions', [ownerKey, sessionId])).toBeUndefined();
  });

  it('rolls back an already requested reference change if the session write fails', async () => {
    const request = await prepared();
    // Structured clone fails only at the session write, after the draft put.
    Object.assign(request.next, { invalid: () => {} });
    await expect(acceptTurn(request)).rejects.toThrow();
    expect(await getHummingDraft('guest', 'source')).toBeTruthy();
    expect(await db.get('sessions', ['guest', 'source'])).toBeUndefined();
  });

  it.each(['abort', 'commit'])('settles by tx.done when cancellation races the final put and %s wins', async winner => {
    const controller = new AbortController();
    const request = await prepared(controller);
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const write = original.call(this, value, key);
      if (this.name === 'sessions') {
        const target = winner === 'commit' ? this.transaction : write;
        target.addEventListener(winner === 'commit' ? 'complete' : 'success', () => controller.abort());
      }
      return write;
    });
    try {
      if (winner === 'abort') await expect(acceptTurn(request)).rejects.toThrow();
      else await acceptTurn(request);
      expect(controller.signal.aborted).toBe(true);
      expect(Boolean(await getHummingDraft('guest', 'source'))).toBe(winner === 'abort');
      expect(Boolean(await db.get('sessions', ['guest', 'source']))).toBe(winner === 'commit');
    } finally { spy.mockRestore(); }
  });

  it('rejects identical rollback with an old version, including late discard and replacement', async () => {
    const request = await prepared();
    await readHummingDrafts('guest', 'source', { takes: [hummingAttachment()],
      change: { expected: 'recorded', next: 'restored' } });
    await expect(acceptTurn(request)).rejects.toThrow('draft_changed');
    await expect(discardHummingDraft('guest', 'source', undefined, request.draft)).rejects.toThrow('draft_changed');
    await expect(replaceHummingDraftIfPersistent(hummingDraft(), undefined, request.draft)).rejects.toThrow('draft_changed');
    expect((await readHummingDrafts('guest', 'source')).version).toBe('restored');
    expect(await getHummingDraft('guest', 'source')).toBeTruthy();
  });

  it.each(['success', 'complete'])('preserves references when an edit cancels rollback at %s', async event => {
    const request = await prepared();
    const controller = new AbortController();
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const write = original.call(this, value, key);
      const target = event === 'complete' ? this.transaction : write;
      target.addEventListener(event, () => controller.abort());
      return write;
    });
    try {
      await expect(readHummingDrafts('guest', 'source', {
        takes: [], change: request.draft!, signal: controller.signal,
      })).rejects.toThrow();
    } finally { spy.mockRestore(); }
    expect(await readHummingDrafts('guest', 'source')).toMatchObject({
      version: 'recorded', takes: [{ id: hummingDraft().id }],
    });
  });

  it.each([false, true])('undoes only its own draft when history changes after commit (new draft: %s)', async newer => {
    const request = await prepared();
    await db.put('sessions', request.base);
    const controller = new AbortController();
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      const write = original.call(this, value, key);
      if (this.name === 'drafts' && value.version === 'sent') this.transaction.addEventListener('complete', () => {
        const tx = db.transaction(['sessions', 'drafts'], 'readwrite');
        void tx.objectStore('sessions').put({ ...request.base, localTurnId: 'other' });
        if (newer) void tx.objectStore('drafts').put({ ...value, version: 'newer' });
        controller.abort();
      });
      return write;
    });
    try {
      await expect(readHummingDrafts('guest', 'source', {
        takes: [], change: request.draft!, signal: controller.signal,
        rollback: { persistent: true, ready: Promise.resolve(), current: () => true, matches: () => true, next: request.next },
      })).rejects.toThrow();
    } finally { spy.mockRestore(); }
    expect((await db.get('sessions', ['guest', 'source'])).localTurnId).toBe('other');
    expect(await readHummingDrafts('guest', 'source')).toMatchObject({
      version: newer ? 'newer' : 'recorded', takes: newer ? [] : [{ id: hummingDraft().id }],
    });
  });

  it('preserves the old draft and version if the rollback audio disappeared', async () => {
    const request = await prepared();
    expect(await readHummingDrafts('guest', 'source', {
      takes: [{ ...hummingAttachment(), id: 'missing' }], change: request.draft!,
    })).toMatchObject({ missing: true, takes: [] });
    expect(await readHummingDrafts('guest', 'source')).toMatchObject({
      version: 'recorded', takes: [{ id: hummingDraft().id }],
    });
  });

  it('rejects an invalid transcription on retry and a first send without draft proof', async () => {
    const request = await prepared();
    await expect(acceptTurn({ ...request, draft: undefined })).rejects.toThrow('invalid_attachment');
    const take = hummingAttachment();
    take.transcription.notes = [];
    request.next.messages[0].humming = take;
    await expect(acceptTurn({ ...request, draft: undefined, retry: true })).rejects.toThrow('invalid_attachment');
    expect(await db.get('sessions', ['guest', 'source'])).toBeUndefined();
    expect((await readHummingDrafts('guest', 'source')).version).toBe('recorded');
  });

  it('requires audio only for unread takes on retry and never consumes a new draft', async () => {
    const request = await prepared();
    const historical = { ...hummingAttachment(), id: crypto.randomUUID(), additionalTakes: [hummingRecording()] };
    request.next.messages[0].humming = historical;
    const retry = { ...request, retry: true, draft: undefined };
    await acceptTurn(retry);
    expect(await readHummingDrafts('guest', 'source')).toMatchObject({
      version: 'recorded', takes: [{ id: hummingDraft().id }],
    });
    await db.delete('assets', ['guest', hummingDraft().id]);
    await expect(acceptTurn({ ...retry, base: request.next })).rejects.toThrow('recording_unavailable');
    historical.additionalTakes = [hummingAttachment()];
    await acceptTurn({ ...retry, base: request.next });
  });

  it('refuses stale generations and missing assets even with no Web Locks', async () => {
    const request = await prepared();
    await db.put('sessions', { ...request.base, localTurnId: 'other-tab' });
    await expect(acceptTurn(request)).rejects.toThrow();
    await db.put('sessions', request.base);
    await db.delete('assets', ['guest', hummingDraft().id]);
    await expect(acceptTurn(request)).rejects.toThrow('recording_unavailable');
    expect(await db.get('sessions', ['guest', 'source'])).toEqual(request.base);
  });

  it('reuses the user ID but isolates retry from a new draft with the exact same take', async () => {
    const request = await prepared();
    await acceptTurn(request);
    await readHummingDrafts('guest', 'source', { takes: [hummingAttachment()], change: { expected: 'sent', next: 'restored' } });
    await acceptTurn({ ...request, base: request.next, retry: true, draft: undefined,
      next: { ...request.next, localTurnId: 'turn-2' } });
    expect((await readHummingDrafts('guest', 'source')).version).toBe('restored');
    expect((await db.get('sessions', ['guest', 'source'])).localTurnId).toBe('turn-2');
    expect(await getHummingDraft('guest', 'source')).toBeTruthy();
  });

  it('keeps workflow history in memory and preserves its recording when a restored draft is discarded', async () => {
    const owner = 'agent-workflow:test';
    const request = await prepared(undefined, owner);
    await acceptTurn({ ...request, mode: 'workflow' });
    expect(await db.get('sessions', [owner, 'source'])).toBeUndefined();
    await readHummingDrafts(owner, 'source', { takes: [hummingAttachment()], change: { expected: 'sent', next: 'restored' } });
    await discardHummingDraft(owner, 'source');
    expect(await getHummingAsset(owner, hummingDraft().id)).toBeTruthy();
    await deleteHummingDataForSession(owner, 'source');
    expect(await getHummingAsset(owner, hummingDraft().id)).toBeNull();
  });

  it('never downgrades failed persistent sends, but explicitly permits memory-only text', async () => {
    const request = await prepared();
    storageUnavailable = true;
    await expect(acceptTurn(request)).rejects.toThrow();
    await expect(acceptTurn({ ...request, mode: 'memory' })).rejects.toThrow();
    const text = { ...request.next, messages: request.next.messages.map(m => ({ ...m, humming: undefined })) };
    await expect(acceptTurn({ ...request, next: text, draft: undefined, mode: 'memory' })).resolves.toBeUndefined();
  });
});
