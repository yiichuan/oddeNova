// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { removedCodexTurns } from '../../services/codex-rollback';
import { isSafeChatMessageTransfer } from '../../lib/humming-transfer';
import { getSession, putSession } from '../../lib/session-storage';
import { useAgentRunner, type UseAgentRunnerConfig } from '../useAgentRunner';
import { useSessions, type CloudSessionRepository, type Session } from '../useSessions';

vi.mock('../../services/codex-run', () => ({ queryCodexRun: async () => undefined }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const ownerKey = 'user:local-test';
const roots: Root[] = [];
afterEach(() => { for (const root of roots.splice(0)) act(() => root.unmount()); });

async function tab(id: string, controllers = new Map<string, AbortController>(), cloud?: CloudSessionRepository) {
  let sessions!: ReturnType<typeof useSessions>;
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  const config = { codex: true, analyticsOwnerKey: ownerKey, abortControllersRef: { current: controllers },
    setLoadingSessions: vi.fn() };
  function Probe({ publish }: { publish: (value: typeof sessions) => void }) {
    const value = useSessions({ ownerKey, codex: true, cloud, syncEnabled: !!cloud });
    useAgentRunner({ ...config, sessions: value } as unknown as UseAgentRunnerConfig);
    useEffect(() => publish(value), [publish, value]);
    return null;
  }
  await act(async () => { root.render(createElement(Probe, { publish: value => { sessions = value; } })); });
  await vi.waitFor(async () => {
    await act(async () => { await getSession(id, ownerKey); });
    expect(sessions.isReadyForOwner).toBe(true);
  }, { interval: 5 });
  await act(async () => { sessions.switchTo(id); });
  expect(sessions.currentSession?.id).toBe(id);
  return () => sessions;
}

it('revokes a quiet Codex turn and its own rollout key on local deletion', async () => {
  const id = crypto.randomUUID();
  const controllers = new Map<string, AbortController>();
  await putSession({ id, code: 'A', title: 'test', createdAt: 1, updatedAt: 1, localTurnId: 'w',
    messages: [{ id: 'm', role: 'user', content: 'test', timestamp: 1, codexTurnId: 'w' }] }, ownerKey);
  const sessions = await tab(id, controllers);
  const key = 'oddenova:codex-run:' + JSON.stringify([ownerKey, id]);
  localStorage.setItem(key, '1');
  localStorage.setItem(key + '-other', '1');
  const controller = new AbortController();
  controllers.set(id, controller);
  await act(async () => { sessions().deleteSession(id); });
  expect(controller.signal.aborted).toBe(true);
  expect(localStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem(key + '-other')).toBe('1');
});

it.each(['first', 'other'] as const)('lets only the first writer replace a shared draft (%s writes first)', async writer => {
  const id = crypto.randomUUID();
  const original: Session = { id, title: 'Test', code: 'A', messages: [], createdAt: 1, updatedAt: 1 };
  await putSession(original, ownerKey);
  const firstCloud = { saveSession: vi.fn(async (_s: Session) => {}), deleteSession: vi.fn() };
  const otherCloud = { saveSession: vi.fn(async (_s: Session) => {}), deleteSession: vi.fn() };
  const first = await tab(id, undefined, firstCloud);
  const base = first().currentSession!;
  const turnId = 'attempt';
  let messageId = '';
  await act(async () => {
    messageId = (await first().acceptTurn('edit', { codeAtSend: 'A' }, {
      base, snapshot: base, turnId, serviceRun: true, signal: new AbortController().signal,
    })).id;
  });
  const second = await tab(id, undefined, otherCloud);
  expect(second().currentSession?.localTurnId).toBe(turnId);
  const edit = async () => {
    await act(async () => { void second().setManualCode('C', id); });
    await second().flushLocalWrites(id);
  };
  const ref = { sessionId: id, messageId, turnId };
  if (writer === 'other') await edit();
  let commit!: Promise<string | null>;
  await act(async () => {
    commit = first().commitAgentRevision({
      ref, beforeCode: 'A', expectedCode: 'A', code: 'B', inputMode: 'normal', suggestions: [], summary: 'pending',
    }, () => true);
  });
  expect(await commit).toBe(writer === 'first' ? 'rev-attempt' : null);
  await first().flushLocalWrites(id);
  if (writer === 'first') await edit();
  const verified = await first().verifyCodexRevision(ref, 'rev-attempt', 'B', 'A');
  expect(verified).toBe(writer === 'first');
  await act(async () => {
    first().updateAgentReceipt(id, 'rev-attempt', 'played', 'done');
    second().setSuggestions(['late'], 'C');
  });
  await Promise.all([first().flushLocalWrites(id), second().flushLocalWrites(id)]);
  const stored = await getSession(id, ownerKey);
  expect(stored?.code).toBe(writer === 'first' ? 'B' : 'C');
  expect(stored?.revisions?.length ?? 0).toBe(writer === 'first' ? 1 : 0);
  expect(first().hasSession(id, turnId)).toBe(writer === 'first');
  await act(async () => {
    const [accepted, rejected] = writer === 'first' ? [first, second] : [second, first];
    await expect(rejected().flushCloudSaves(id)).rejects.toThrow();
    await accepted().flushCloudSaves(id);
  });
  const loser = writer === 'first' ? otherCloud : firstCloud;
  expect(loser.saveSession.mock.calls.filter(([s]) => s.id === id && s.code !== 'A')).toEqual([]);
  const winner = writer === 'first' ? firstCloud : otherCloud;
  expect(winner.saveSession.mock.calls.findLast(([s]) => s.id === id)?.[0].code).toBe(stored?.code);
});

// Both editors mount before the first service turn has a local generation.
it.each(['settled', 'pending', 'burst', 'pending burst', 'fork typing', 'mixed', 'late mirror', 'late play'] as const)('guards a pre-opened editor against a %s first turn', async phase => {
  const id = crypto.randomUUID();
  const settled = !phase.includes('pending');
  const code = (bpm: number) => {
    const notes = settled ? bpm === 96 ? 'g4 e4 c4' : 'c4 d4 e4' : bpm === 92 || bpm === 120 ? 'd4 f4 a4' : 'a4 f4 d4';
    return 'setcpm(' + bpm / 4 + ')\nnote("' + notes + '").s("triangle")';
  };
  const initial = code(settled ? 90 : 92);
  await putSession({ id, title: 'CE', code: initial, messages: [], createdAt: 1, updatedAt: 1 }, ownerKey);
  const remote = new Map<string, Session>();
  const cloud = { saveSession: vi.fn(async (s: Session) => { remote.set(s.id, s); }), deleteSession: vi.fn() };
  const a = await tab(id, undefined, cloud);
  const b = await tab(id, undefined, cloud);
  const existing = new Set(b().sessions.map(s => s.id));
  const accept = async (page: typeof a, bpm: number) => {
    const base = page().currentSession!;
    const turnId = 'edit-' + bpm;
    let messageId = '';
    await act(async () => {
      messageId = (await page().acceptTurn('edit ' + bpm, { codeAtSend: base.code }, {
        base, snapshot: base, turnId, serviceRun: true, signal: new AbortController().signal,
      })).id;
    });
    return { sessionId: id, messageId, turnId };
  };
  const commit = async (page: typeof a, ref: Awaited<ReturnType<typeof accept>>, bpm: number) => {
    const base = page().currentSession!;
    let result!: Promise<string | null>;
    await act(async () => {
      result = page().commitAgentRevision({
        ref, beforeCode: base.code, expectedCode: base.code, expectedRevisionId: base.revisions?.at(-1)?.id,
        code: code(bpm), inputMode: 'normal', suggestions: [], summary: 'pending',
      }, () => true);
    });
    const revision = await result;
    await act(async () => { await page().flushLocalWrites(id); });
    let checkpoint!: Promise<void>;
    await act(async () => { checkpoint = page().checkpointSession(id); });
    await act(async () => { await checkpoint; });
    await act(async () => { await page().flushCloudSaves(id).catch(() => {}); });
    return revision;
  };
  const first = await accept(a, settled ? 110 : 120);
  expect(await a().checkCodexBase(first)).toBe(true);
  if (settled) await commit(a, first, 110);
  const manual = code(settled ? 96 : 100);
  if (phase === 'mixed') {
    const base = a().currentSession!;
    await act(async () => {
      await a().acceptTurn('legacy', { codeAtSend: base.code }, {
        base, snapshot: base, turnId: 'legacy', serviceRun: false, signal: new AbortController().signal,
      });
    });
  }
  const staleSave = b().setManualCode;
  if (phase.startsWith('late')) {
    await act(async () => { void staleSave(code(95), id); });
    await act(async () => { await b().flushLocalWrites(id); });
    // The old render's effect or play handler can run after the copy commits.
    await act(async () => { void staleSave(phase === 'late play' ? code(95) : manual, id); });
    await act(async () => { await b().flushLocalWrites(); await b().flushCloudSaves(); });
    expect((await getSession(id, ownerKey))?.code).toBe(code(110));
    if (phase === 'late play') {
      await act(async () => { void b().setManualCode(manual, b().currentId!); });
    }
  } else if (phase === 'fork typing') {
    // Type again after the first fork has been allocated, before the
    // transaction completion callback can publish the new session ID.
    const add = IDBObjectStore.prototype.add;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
      const result = add.call(this, value, key);
      void b().setManualCode(manual, id);
      return result;
    });
    try {
      await act(async () => { void b().setManualCode('setcpm(2', id); });
      await act(async () => { await b().flushLocalWrites(id); });
      expect(spy).toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  } else await act(async () => {
    if (phase.includes('burst')) {
      void b().setManualCode('setcpm(', id);
      void b().setManualCode('setcpm(2', id);
    }
    void b().setManualCode(manual, id);
  });
  await act(async () => {
    await b().flushLocalWrites();
    await b().flushCloudSaves(id).catch(() => {});
  });
  const late = !settled ? await commit(a, first, 120) : null;
  const stored = await getSession(id, ownerKey);
  expect(await a().checkCodexBase(first)).toBe(false);
  expect(stored?.code).toBe(settled ? code(110) : manual);
  expect(remote.get(id)?.code).toBe(stored?.code);
  expect(stored?.revisions?.length ?? 0).toBe(settled ? 1 : 0);
  expect(late).toBeNull();
  if (settled) {
    const copy = b().currentSession!;
    expect(copy.id).not.toBe(id);
    expect(b().continuingManualEdit).toBe(true);
    expect(copy.code).toBe(manual);
    expect(copy.messages).toEqual([]);
    const reopened = await tab(copy.id);
    expect(reopened().currentSession?.code).toBe(manual);
    expect(reopened().continuingManualEdit).toBe(false);
    expect(b().sessions.filter(s => !existing.has(s.id))).toHaveLength(1);
    await act(async () => { await b().flushCloudSaves(copy.id); });
    expect(remote.get(copy.id)?.code).toBe(manual);
    expect((await getSession(copy.id, ownerKey))?.code).toBe(manual);
    expect((await tab(id))().currentSession?.code).toBe(code(110));
    return;
  }
  expect(await commit(b, await accept(b, 108), 108)).toBe('rev-edit-108');
  act(() => roots.shift()!.unmount());
  const reopened = await tab(id, undefined, cloud);
  expect(await commit(reopened, await accept(reopened, 112), 112)).toBe('rev-edit-112');
  expect((await getSession(id, ownerKey))?.code).toBe(code(112));
  expect(remote.get(id)?.code).toBe(code(112));
});

it('keeps a legacy no-change generation through reopening and replaces it on same-message retry', async () => {
  const id = crypto.randomUUID();
  await putSession({ id, title: 'legacy', code: 'draft', messages: [], createdAt: 1, updatedAt: 1 }, ownerKey);
  const page = await tab(id);
  const base = page().currentSession!;
  let retryId = '';
  await act(async () => {
    retryId = (await page().acceptTurn('first', {}, { base, snapshot: base, turnId: 'legacy-one',
      signal: new AbortController().signal })).id;
  });
  await act(async () => { page().finalizeLastAssistantMessage('unchanged', id, 'legacy-one'); });
  await page().flushLocalWrites(id);
  const reopened = await tab(id);
  const saved = reopened().currentSession!;
  expect(removedCodexTurns(saved.messages)).toEqual(['legacy-one']);
  expect(saved.messages[0].codexTurnId).toBeUndefined();
  expect(isSafeChatMessageTransfer(saved.messages[0])).toBe(true);
  await act(async () => {
    await reopened().acceptTurn('retry', {}, { base: saved, snapshot: saved, retryId, turnId: 'service-two',
      serviceRun: true, signal: new AbortController().signal });
  });
  const retry = (await getSession(id, ownerKey))!;
  expect(removedCodexTurns(retry.messages)).toEqual(['service-two']);
  expect(retry.messages[0].legacyCodexTurnId).toBeUndefined();
});

it('applies a mid-turn AI title during a Codex service run without breaking commit, verification, or cloud sync', async () => {
  const id = crypto.randomUUID();
  await putSession({ id, title: '新会话', code: 'A', messages: [], createdAt: 1, updatedAt: 1 }, ownerKey);
  const remote = new Map<string, Session>();
  const cloud = { saveSession: vi.fn(async (s: Session) => { remote.set(s.id, s); }), deleteSession: vi.fn() };
  const page = await tab(id, undefined, cloud);
  const base = page().currentSession!;
  const turnId = 'first-service-turn';
  const prompt = 'write a dreamy lo-fi beat';
  let messageId = '';
  await act(async () => {
    const accepted = await page().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base, snapshot: base, turnId, serviceRun: true, signal: new AbortController().signal,
    });
    expect(accepted.isFirstUserMessage).toBe(true);
    messageId = accepted.id;
  });
  const ref = { sessionId: id, messageId, turnId };
  expect(page().currentSession?.title).toBe(prompt);
  expect(page().currentSession?.firstTurnId).toBe(turnId);

  // AI title arrives and syncs while the Codex service turn is still composing.
  let renamePromise!: Promise<Session | undefined>;
  await act(async () => {
    renamePromise = page().renameSessionForFirstMessage(id, messageId, prompt, prompt, 'Dreamy Lo-Fi', turnId);
  });
  const renamed = await renamePromise;
  await act(async () => { await page().flushCloudSaves(id); });
  expect(renamed?.title).toBe('Dreamy Lo-Fi');
  expect(remote.get(id)?.title).toBe('Dreamy Lo-Fi');

  // The active turn's candidate check, commit, verification, receipt, and final checkpoint all succeed.
  expect(await page().checkCodexBase(ref)).toBe(true);
  let commitPromise!: Promise<string | null>;
  await act(async () => {
    commitPromise = page().commitAgentRevision({
      ref, beforeCode: 'A', expectedCode: 'A', code: 'B', inputMode: 'normal', suggestions: [], summary: 'pending',
    }, () => true);
  });
  expect(await commitPromise).toBe('rev-' + turnId);
  await page().flushLocalWrites(id);
  expect(await page().verifyCodexRevision(ref, 'rev-' + turnId, 'B', 'A')).toBe(true);
  await act(async () => {
    page().updateAgentReceipt(id, 'rev-' + turnId, 'played', 'done');
  });
  let checkpoint!: Promise<void>;
  await act(async () => { checkpoint = page().checkpointSession(id); });
  await act(async () => { await checkpoint; await page().flushCloudSaves(id); });

  const stored = await getSession(id, ownerKey);
  expect(page().hasSession(id, turnId)).toBe(true);
  expect(page().currentSession).toMatchObject({ title: 'Dreamy Lo-Fi', code: 'B' });
  expect(stored).toMatchObject({ title: 'Dreamy Lo-Fi', code: 'B' });
  expect(stored?.revisions).toHaveLength(1);
  expect(remote.get(id)).toMatchObject({ title: 'Dreamy Lo-Fi', code: 'B' });
  expect(remote.get(id)?.revisions).toHaveLength(1);
});

it('preserves both the AI title and committed revision when title write races with guarded commitAgentRevision', async () => {
  const id = crypto.randomUUID();
  await putSession({ id, title: '新会话', code: 'A', messages: [], createdAt: 1, updatedAt: 1 }, ownerKey);
  const remote = new Map<string, Session>();
  const cloud = { saveSession: vi.fn(async (s: Session) => { remote.set(s.id, s); }), deleteSession: vi.fn() };
  const page = await tab(id, undefined, cloud);
  const base = page().currentSession!;
  const turnId = 'race-turn';
  const prompt = 'write a jazz waltz';
  let messageId = '';
  await act(async () => {
    messageId = (await page().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base, snapshot: base, turnId, serviceRun: true, signal: new AbortController().signal,
    })).id;
  });
  const ref = { sessionId: id, messageId, turnId };
  await page().flushLocalWrites(id);

  // Trigger renameSessionForFirstMessage right while commitAgentRevision is writing to IDB.
  let titlePromise!: Promise<Session | undefined>;
  const put = IDBObjectStore.prototype.put;
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value, key) {
    titlePromise = page().renameSessionForFirstMessage(id, messageId, prompt, prompt, 'Jazz Waltz', turnId);
    return put.call(this, value, key);
  });
  let commitPromise!: Promise<string | null>;
  try {
    await act(async () => {
      commitPromise = page().commitAgentRevision({
        ref, beforeCode: 'A', expectedCode: 'A', code: 'B', inputMode: 'normal', suggestions: [], summary: 'pending',
      }, () => true);
    });
    expect(await commitPromise).toBe('rev-' + turnId);
    await act(async () => {});
    await titlePromise;
    await act(async () => {
      await page().flushLocalWrites(id);
      await page().flushCloudSaves(id);
    });
    expect(spy).toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }

  expect(await page().verifyCodexRevision(ref, 'rev-' + turnId, 'B', 'A')).toBe(true);
  expect(page().hasSession(id, turnId)).toBe(true);
  const stored = await getSession(id, ownerKey);
  expect(page().currentSession).toMatchObject({ title: 'Jazz Waltz', code: 'B' });
  expect(stored).toMatchObject({ title: 'Jazz Waltz', code: 'B' });
  expect(stored?.revisions).toHaveLength(1);
  expect(remote.get(id)).toMatchObject({ title: 'Jazz Waltz', code: 'B' });
  expect(remote.get(id)?.revisions).toHaveLength(1);
});

it('guards manual renames, session switches, deletions, and cross-tab conflicts during Codex AI naming', async () => {
  const firstId = crypto.randomUUID();
  const secondId = crypto.randomUUID();
  await putSession({ id: firstId, title: '新会话', code: 'A', messages: [], createdAt: 1, updatedAt: 1 }, ownerKey);
  await putSession({ id: secondId, title: 'Other Song', code: 'X', messages: [], createdAt: 2, updatedAt: 2 }, ownerKey);
  const cloudA = { saveSession: vi.fn(async (_s: Session) => {}), deleteSession: vi.fn() };
  const cloudB = { saveSession: vi.fn(async (_s: Session) => {}), deleteSession: vi.fn() };
  const pageA = await tab(firstId, undefined, cloudA);
  const prompt = 'ambient synth pad';
  let messageId = '';
  await act(async () => {
    messageId = (await pageA().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base: pageA().currentSession!, snapshot: pageA().currentSession!, turnId: 't1', serviceRun: true,
      signal: new AbortController().signal,
    })).id;
  });
  await pageA().flushLocalWrites(firstId);

  // 1) Switch to secondId: AI title still targets firstId only, never secondId.
  await act(async () => { pageA().switchTo(secondId); });
  expect(pageA().currentId).toBe(secondId);
  let switchRename!: Promise<Session | undefined>;
  await act(async () => {
    switchRename = pageA().renameSessionForFirstMessage(firstId, messageId, prompt, prompt, 'Ambient Pad', 't1');
  });
  await switchRename;
  await pageA().flushLocalWrites(firstId);
  expect(pageA().sessions.find(s => s.id === firstId)?.title).toBe('Ambient Pad');
  expect(pageA().sessions.find(s => s.id === secondId)?.title).toBe('Other Song');

  // 2) Manual rename (even back to exact fallback) blocks subsequent AI rename.
  const thirdId = crypto.randomUUID();
  await putSession({ id: thirdId, title: '新会话', code: 'A', messages: [], createdAt: 3, updatedAt: 3 }, ownerKey);
  const pageManual = await tab(thirdId, undefined, cloudA);
  let thirdMsgId = '';
  await act(async () => {
    thirdMsgId = (await pageManual().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base: pageManual().currentSession!, snapshot: pageManual().currentSession!, turnId: 't3', serviceRun: true,
      signal: new AbortController().signal,
    })).id;
  });
  let manual1!: Promise<void>;
  let manual2!: Promise<void>;
  let ignored!: Promise<Session | undefined>;
  await act(async () => {
    manual1 = pageManual().renameSession(thirdId, 'My Hand Title');
    manual2 = pageManual().renameSession(thirdId, prompt);
    ignored = pageManual().renameSessionForFirstMessage(thirdId, thirdMsgId, prompt, prompt, 'AI Title', 't3');
  });
  await manual1;
  await manual2;
  expect(await ignored).toBeUndefined();
  expect(pageManual().currentSession?.title).toBe(prompt);

  // 3) Cross-tab conflict: Tab B edits conflictId; Tab A's late AI rename on a stale generation must not overwrite Tab B in IDB or Cloud.
  const conflictId = crypto.randomUUID();
  await putSession({ id: conflictId, title: '新会话', code: 'A', messages: [], createdAt: 4, updatedAt: 4 }, ownerKey);
  const tab1 = await tab(conflictId, undefined, cloudA);
  let conflictMsgId = '';
  await act(async () => {
    conflictMsgId = (await tab1().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base: tab1().currentSession!, snapshot: tab1().currentSession!, turnId: 't4', serviceRun: true,
      signal: new AbortController().signal,
    })).id;
  });
  await tab1().flushLocalWrites(conflictId);

  const tab2 = await tab(conflictId, undefined, cloudB);
  await act(async () => { void tab2().setManualCode('TAB2_CODE', conflictId); });
  await tab2().flushLocalWrites(conflictId);

  cloudA.saveSession.mockClear();
  let staleRename!: Promise<Session | undefined>;
  await act(async () => {
    staleRename = tab1().renameSessionForFirstMessage(conflictId, conflictMsgId, prompt, prompt, 'Stale Title', 't4');
  });
  await staleRename;
  await act(async () => {
    await expect(tab1().flushCloudSaves(conflictId)).rejects.toThrow();
  });
  expect((await getSession(conflictId, ownerKey))?.code).toBe('TAB2_CODE');
  expect((await getSession(conflictId, ownerKey))?.title).toBe(prompt);
  expect(cloudA.saveSession.mock.calls.filter(([s]) => s.id === conflictId)).toEqual([]);

  // 4) Deleting a session makes late renameSessionForFirstMessage a clean no-op.
  await act(async () => { pageA().deleteSession(firstId); });
  let missing!: Promise<Session | undefined>;
  await act(async () => {
    missing = pageA().renameSessionForFirstMessage(firstId, messageId, prompt, 'Ambient Pad', 'Late', 't1');
  });
  expect(await missing).toBeUndefined();

  // 5) Retry race guard: retrying the first Codex message updates firstTurnId so a stale attempt cannot rename it.
  const retryId = crypto.randomUUID();
  await putSession({ id: retryId, title: '新会话', code: 'A', messages: [], createdAt: 5, updatedAt: 5 }, ownerKey);
  const pageRetry = await tab(retryId, undefined, cloudA);
  let retryMsgId = '';
  await act(async () => {
    retryMsgId = (await pageRetry().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base: pageRetry().currentSession!, snapshot: pageRetry().currentSession!, turnId: 'codex-first-1', serviceRun: true,
      signal: new AbortController().signal,
    })).id;
  });
  await act(async () => {
    const retried = await pageRetry().acceptTurn(prompt, { codeAtSend: 'A' }, {
      base: pageRetry().currentSession!, snapshot: pageRetry().currentSession!, turnId: 'codex-first-2', serviceRun: true,
      retryId: retryMsgId, signal: new AbortController().signal,
    });
    expect(retried.isFirstMessageRetry).toBe(true);
  });
  expect(pageRetry().currentSession?.firstTurnId).toBe('codex-first-2');
  let staleAttempt!: Promise<Session | undefined>;
  let freshAttempt!: Promise<Session | undefined>;
  await act(async () => {
    staleAttempt = pageRetry().renameSessionForFirstMessage(retryId, retryMsgId, prompt, prompt, 'Stale Attempt', 'codex-first-1');
    freshAttempt = pageRetry().renameSessionForFirstMessage(retryId, retryMsgId, prompt, prompt, 'Fresh Attempt', 'codex-first-2');
  });
  expect(await staleAttempt).toBeUndefined();
  expect((await freshAttempt)?.title).toBe('Fresh Attempt');
});
