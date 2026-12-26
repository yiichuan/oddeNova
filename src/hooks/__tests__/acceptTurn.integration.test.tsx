// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getSession, getStorageDb, openDB, SESSION_STORE_NAME } from '../../lib/session-storage';
import { readHummingDrafts, saveHummingDraft } from '../../lib/humming-storage';
import { hummingDraft, hummingRecording } from '../../lib/__tests__/fixtures/humming';
import { useSessions } from '../useSessions';
import { useHummingInput } from '../useHummingInput';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  vi.restoreAllMocks();
});

async function workspace() {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:audio');
  const ownerKey = 'user:' + crypto.randomUUID();
  let sessions!: ReturnType<typeof useSessions>;
  let composer!: ReturnType<typeof useHummingInput>;
  let finish!: () => void;
  const complete = new Promise<void>(resolve => { finish = resolve; });
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  function Probe() {
    const data = useSessions({ ownerKey });
    const humming = useHummingInput({
      ownerKey, sessionId: data.currentId, busy: false, pauseTransport() {},
      onSend: async (text, _entry, _images, attachment, lifecycle) => {
        const base = data.currentSession!;
        const draft = await lifecycle.prepare!();
        await data.acceptTurn(text, { humming: attachment, codeAtSend: base.code },
          { base, snapshot: base, signal: lifecycle.signal!, draft, turnId: 'first' });
        lifecycle.onAccepted?.();
        await complete;
        return false;
      },
    });
    useLayoutEffect(() => { sessions = data; composer = humming; });
    return null;
  }
  await openDB();
  await act(async () => { root.render(<Probe />); });
  for (let i = 0; i < 100 && !(sessions.isReadyForOwner && composer.loaded); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  }
  expect(sessions.isReadyForOwner && composer.loaded).toBe(true);
  return { ownerKey, finish, get sessions() { return sessions; }, get composer() { return composer; } };
}

it('transfers takes before background completion and leaves a same-take rollback untouched during retry', async () => {
  const app = await workspace();
  const id = app.sessions.currentId!;
  const owner = app.ownerKey;
  expect(app.sessions.isPersistent).toBe(true);
  const take = hummingDraft(id, owner);
  // A take from a different branch need not belong to this draft yet.
  await saveHummingDraft({ ...take, sessionId: 'other' });
  await act(async () => { expect(await app.composer.restoreAttachment(hummingRecording())).toBe(true); });
  let completion!: Promise<boolean>;
  await act(async () => {
    completion = app.composer.submit('one', 'text');
    await vi.waitFor(async () => expect((await getSession(id, owner))?.pendingAgentMessageId).toBeTruthy());
  });
  expect(app.composer.draft).toBeNull();
  const stored = await getSession(id, owner);
  expect(stored?.localTurnId).toBe('first');
  expect(stored?.messages.at(-1)?.humming?.id).toBe(take.id);
  expect((await readHummingDrafts(owner, id)).takes).toEqual([]);
  await act(async () => { app.sessions.newSession(); });
  expect(app.sessions.currentId).not.toBe(id);
  await act(async () => { app.finish(); expect(await completion).toBe(true); });
  await act(async () => { app.sessions.switchTo(id); });
  await act(async () => { await app.composer.restoreAttachment(hummingRecording()); });
  const version = (await readHummingDrafts(owner, id)).version;
  const base = app.sessions.currentSession!;
  const prev = base.pendingAgentMessageId;
  await act(async () => {
    const receipt = await app.sessions.acceptTurn('retry', { codeAtSend: '' }, {
      base, snapshot: base, retryId: prev, signal: new AbortController().signal, turnId: 'second',
    });
    expect(receipt.id).toBe(prev);
  });
  expect((await getSession(id, owner))?.localTurnId).toBe('second');
  expect((await readHummingDrafts(owner, id)).version).toBe(version);
  expect(app.composer.draft?.id).toBe(take.id);
});

it('rejects a stale local turn without publishing any user message', async () => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  await getStorageDb()!.put(SESSION_STORE_NAME, { ...base, ownerKey: app.ownerKey, localTurnId: 'other' });
  await act(async () => {
    await expect(app.sessions.acceptTurn('wrong', {}, {
      base, snapshot: base, turnId: 'stale', signal: new AbortController().signal,
    })).rejects.toThrow();
  });
  expect(app.sessions.currentSession?.messages.some(message => message.role === 'user')).toBe(false);
});

it('retains an edit made during acceptance without letting the older write erase the receipt', async () => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  act(() => { void app.sessions.renameSession(base.id, 'before'); });
  await app.sessions.flushLocalWrites(base.id);
  const snapshot = app.sessions.currentSession!;
  let accepted!: Promise<{ id: string }>;
  act(() => {
    accepted = app.sessions.acceptTurn('input', {}, {
      base: snapshot, snapshot, signal: new AbortController().signal, turnId: 'current',
    });
    void app.sessions.renameSession(base.id, 'during');
  });
  let message!: string;
  await act(async () => { message = (await accepted).id; });
  await app.sessions.flushLocalWrites(base.id);
  const stored = await getSession(base.id, app.ownerKey);
  expect(stored).toMatchObject({ title: 'during', localTurnId: 'current', pendingAgentMessageId: message });
  expect(stored?.messages.at(-1)).toMatchObject({ role: 'user', content: 'input', id: message });
  // A cloud refresh omits the local generation. Subsequent writes still land.
  const refreshed = { ...stored!, updatedAt: Date.now() + 1, localTurnId: undefined };
  await act(async () => { await app.sessions.acceptCloudDetail(refreshed); });
  await act(async () => { void app.sessions.renameSession(base.id, 'after'); });
  await app.sessions.flushLocalWrites(base.id);
  expect(await getSession(base.id, app.ownerKey)).toMatchObject({ title: 'after', localTurnId: 'current' });
});

it('persists a background turn’s language on its own message and rejects late findings after retry', async () => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  let messageId!: string;
  await act(async () => {
    const accepted = await app.sessions.acceptTurn('try some music', {}, {
      base, snapshot: base, turnId: 'first', signal: new AbortController().signal,
    });
    messageId = accepted.id;
  });
  const ref = { sessionId: base.id, messageId, turnId: 'first' };
  await act(async () => { app.sessions.newSession(); });
  expect(app.sessions.currentId).not.toBe(base.id);
  act(() => app.sessions.setMessageFindings(ref, { replyLanguage: 'en' }));
  await app.sessions.flushLocalWrites(base.id);
  expect((await getSession(base.id, app.ownerKey))?.messages.at(-1)?.replyLanguage).toBe('en');
  expect(app.sessions.currentSession?.messages.at(-1)?.replyLanguage).toBeUndefined();
  await act(async () => { app.sessions.switchTo(base.id); });
  const prior = app.sessions.currentSession!;
  await act(async () => {
    await app.sessions.acceptTurn('try some music', {}, {
      base: prior, snapshot: prior, turnId: 'retry', retryId: messageId, signal: new AbortController().signal,
    });
  });
  expect(app.sessions.currentSession?.messages.at(-1)?.replyLanguage).toBeUndefined();
  act(() => {
    app.sessions.setMessageFindings({ ...ref, turnId: 'retry' }, { replyLanguage: 'zh' });
    app.sessions.setMessageFindings(ref, { replyLanguage: 'en' });
  });
  await app.sessions.flushLocalWrites(base.id);
  expect((await getSession(base.id, app.ownerKey))?.messages.at(-1)?.replyLanguage).toBe('zh');
});
