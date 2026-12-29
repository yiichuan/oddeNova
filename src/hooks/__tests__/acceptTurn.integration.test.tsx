// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, useLayoutEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { getSession, getStorageDb, openDB, SESSION_STORE_NAME } from '../../lib/session-storage';
import { readHummingDrafts, saveHummingDraft } from '../../lib/humming-storage';
import { hummingDraft, hummingRecording } from '../../lib/__tests__/fixtures/humming';
import { useSessions, type Session, type UseSessionsOptions } from '../useSessions';
import { advanceDraft, useHummingInput } from '../useHummingInput';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  vi.restoreAllMocks();
});

async function workspace(cloud?: UseSessionsOptions['cloud'], render?: (data: ReturnType<typeof useSessions>) => ReactNode) {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:audio');
  const ownerKey = 'user:' + crypto.randomUUID();
  let sessions!: ReturnType<typeof useSessions>;
  let composer!: ReturnType<typeof useHummingInput>;
  let finish!: () => void;
  const complete = new Promise<void>(resolve => { finish = resolve; });
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  function Probe() {
    const data = useSessions({ ownerKey, cloud, syncEnabled: Boolean(cloud) });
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
    return render?.(data) ?? null;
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
  act(() => app.sessions.setMessageFindings(ref, { webResearch: [{ query: 'q1', answer: 'a1', sources: [] }] }));
  await app.sessions.flushLocalWrites(base.id);
  expect((await getSession(base.id, app.ownerKey))?.messages.at(-1)?.webResearch?.[0]?.query).toBe('q1');
  expect(app.sessions.currentSession?.messages.at(-1)?.webResearch).toBeUndefined();
  await act(async () => { app.sessions.switchTo(base.id); });
  const prior = app.sessions.currentSession!;
  await act(async () => {
    await app.sessions.acceptTurn('try some music', {}, {
      base: prior, snapshot: prior, turnId: 'retry', retryId: messageId, signal: new AbortController().signal,
    });
  });
  expect(app.sessions.currentSession?.firstTurnId).toBe('retry');
  act(() => {
    app.sessions.setMessageFindings({ ...ref, turnId: 'retry' }, { webResearch: [{ query: 'q2', answer: 'a2', sources: [] }] });
    app.sessions.setMessageFindings(ref, { webResearch: [{ query: 'stale', answer: 'stale', sources: [] }] });
  });
  await app.sessions.flushLocalWrites(base.id);
  expect((await getSession(base.id, app.ownerKey))?.messages.at(-1)?.webResearch?.[0]?.query).toBe('q2');
  // Stale first-turn title from 'first' cannot overwrite retry attempt 'retry'.
  let staleRename!: ReturnType<typeof app.sessions.renameSessionForFirstMessage>;
  act(() => {
    staleRename = app.sessions.renameSessionForFirstMessage(base.id, messageId, 'try some music', 'try some music', 'Stale Title', 'first');
  });
  expect(await staleRename).toBeUndefined();
  let retryRename!: ReturnType<typeof app.sessions.renameSessionForFirstMessage>;
  act(() => {
    retryRename = app.sessions.renameSessionForFirstMessage(base.id, messageId, 'try some music', 'try some music', 'Retry Title', 'retry');
  });
  expect((await retryRename)?.title).toBe('Retry Title');
});

it('does not publish or return a cloud detail superseded during acceptance and allows the next send', async () => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  await act(async () => {
    const receipt = app.sessions.acceptTurn('new question', {}, {
      base, snapshot: base, signal: new AbortController().signal, turnId: 'new',
    });
    const refresh = app.sessions.acceptCloudDetail({ ...base, title: 'old cloud', updatedAt: base.updatedAt + 1 }, { activate: false });
    await receipt;
    expect(await refresh).toBeUndefined();
  });
  const next = app.sessions.currentSession!;
  expect(next.messages.at(-1)?.content).toBe('new question');
  await act(async () => {
    await app.sessions.acceptTurn('follow up', {}, {
      base: next, snapshot: next, signal: new AbortController().signal, turnId: 'follow',
    });
  });
  expect((await getSession(base.id, app.ownerKey))?.messages.slice(-2).map(m => m.content))
    .toEqual(['new question', 'follow up']);
});

it('keeps the existing recording and reference when a rollback cannot prepare all takes', async () => {
  const app = await workspace();
  const id = app.sessions.currentId!;
  await saveHummingDraft(hummingDraft('other', app.ownerKey));
  await act(async () => { await app.composer.restoreAttachment(hummingRecording()); });
  const before = await readHummingDrafts(app.ownerKey, id);
  const url = app.composer.audioUrl;
  await act(async () => {
    expect(await app.composer.restoreAttachment({ ...hummingRecording(),
      additionalTakes: [{ ...hummingRecording(), id: crypto.randomUUID() }] })).toBe(false);
  });
  expect(app.composer.draft?.id).toBe(hummingRecording().id);
  expect(app.composer.audioUrl).toBe(url);
  expect(await readHummingDrafts(app.ownerKey, id)).toEqual(before);
});

it.each(['preview failure', 'new edit'])('preserves the existing draft on rollback after %s', async scenario => {
  const app = await workspace();
  const id = app.sessions.currentId!;
  await saveHummingDraft(hummingDraft('other', app.ownerKey));
  await act(async () => { expect(await app.composer.restoreAttachment(hummingRecording())).toBe(true); });
  const before = await readHummingDrafts(app.ownerKey, id);
  if (scenario === 'preview failure') {
    vi.mocked(URL.createObjectURL).mockImplementationOnce(() => { throw new Error('preview failed'); });
  }
  await act(async () => {
    const pending = app.composer.restoreAttachment(scenario === 'new edit' ? undefined : hummingRecording());
    if (scenario === 'new edit') advanceDraft(app.composer.draftVersion!);
    expect(await pending).toBe(false);
  });
  expect(app.composer.loaded).toBe(true);
  expect(app.composer.draft?.id).toBe(hummingRecording().id);
  expect(await readHummingDrafts(app.ownerKey, id)).toEqual(before);
});

it('publishes a cloud write already issued before a stale send and permits a fresh send', async () => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  const remote = { ...base, code: 'remote', updatedAt: base.updatedAt + 10,
    messages: [...base.messages, { id: 'other', role: 'user' as const, content: 'cloud', timestamp: 1 }] };
  await act(async () => {
    const detail = app.sessions.acceptCloudDetail(remote, { activate: false });
    const stale = app.sessions.acceptTurn('wrong base', {}, {
      base, snapshot: base, signal: new AbortController().signal, turnId: 'old',
    });
    await expect(stale).rejects.toThrow();
    expect(await detail).toEqual(remote);
  });
  const next = app.sessions.currentSession!;
  expect(next.code).toBe('remote');
  expect((await getSession(base.id, app.ownerKey))?.messages.at(-1)?.id).toBe('other');
  await act(async () => {
    await app.sessions.acceptTurn('follow up', {}, {
      base: next, snapshot: next, signal: new AbortController().signal, turnId: 'fresh',
    });
  });
  expect((await getSession(base.id, app.ownerKey))?.messages.slice(-2).map(m => m.content))
    .toEqual(['cloud', 'follow up']);
});

it('does not invalidate a pending text/image send when a recording is missing', async () => {
  const app = await workspace();
  const signal = app.composer.draftVersion!.current.signal;
  await act(async () => { expect(await app.composer.restoreAttachment(hummingRecording())).toBe(false); });
  expect(signal.aborted).toBe(false);
});

it('keeps a rollback target stable against an earlier retry and a cloud replacement only while preparing', async () => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  const history = { ...base, updatedAt: base.updatedAt + 1, messages: ['first', 'last'].map(id => ({
    id, role: 'user' as const, content: id, timestamp: 1,
  })) };
  await act(async () => { await app.sessions.acceptCloudDetail(history, { activate: false }); });
  const held = app.sessions.currentSession!;
  const release = app.sessions.beginRollback(held)!;
  const remote = { ...history, code: 'remote', messages: [], updatedAt: history.updatedAt + 1 };
  await act(async () => {
    expect(await app.sessions.acceptCloudDetail(remote)).toBeUndefined();
    await expect(app.sessions.acceptTurn('retry', {}, {
      base: held, snapshot: held, retryId: 'first', signal: new AbortController().signal, turnId: 'retry',
    })).rejects.toThrow();
  });
  expect(app.sessions.currentSession).toBe(held);
  expect((await getSession(base.id, app.ownerKey))?.messages.at(-1)?.id).toBe('last');
  release();
  await act(async () => {
    await app.sessions.acceptTurn('retry', {}, {
      base: held, snapshot: held, retryId: 'first', signal: new AbortController().signal, turnId: 'retry',
    });
  });
  expect(app.sessions.beginRollback(held)).toBeUndefined();
  expect(app.sessions.currentSession?.messages.at(-1)?.id).toBe('first');
});

it('shares adoption of a cloud-only row across simultaneous mobile selection and rename', async () => {
  const app = await workspace();
  const detail = { ...app.sessions.currentSession!, id: crypto.randomUUID(), title: 'remote' };
  await act(async () => {
    const open = () => app.sessions.acceptCloudDetail(detail, { activate: false });
    const results = await Promise.all([open(), open()]);
    expect(results[1]).toBe(results[0]);
    expect(results[1]?.id).toBe(detail.id);
  });
  await act(async () => { void app.sessions.renameSession(detail.id, 'latest'); });
  await app.sessions.flushLocalWrites(detail.id);
  expect((await getSession(detail.id, app.ownerKey))?.title).toBe('latest');
});

it.each([false, true])('atomically checks the session and draft during rollback (another tab won: %s)', async conflict => {
  const app = await workspace();
  const base = app.sessions.currentSession!;
  const messages = ['first', 'last'].map(id => ({ id, role: 'user' as const, content: id, timestamp: 1 }));
  await act(async () => {
    await app.sessions.acceptCloudDetail({ ...base, messages, updatedAt: base.updatedAt + 1 }, { activate: false });
  });
  const held = app.sessions.currentSession!;
  await saveHummingDraft(hummingDraft('other', app.ownerKey));
  await act(async () => { await app.composer.restoreAttachment(hummingRecording()); });
  const before = await readHummingDrafts(app.ownerKey, base.id);
  await act(async () => {
    const pending = app.sessions.rollback(held, 'last', 'earlier', app.composer.restoreAttachment);
    if (conflict) {
      app.sessions.addProgress('router_progress', 'stale', { sessionId: held.id });
      await getStorageDb()!.put(SESSION_STORE_NAME, { ...held, ownerKey: app.ownerKey, localTurnId: 'another',
        messages: [...messages, { ...messages[1], id: 'newer' }], pendingAgentMessageId: 'newer' });
    }
    expect(await pending).toBe(!conflict);
    expect(app.sessions.holdsSnapshot(held)).toBe(conflict);
  });
  await app.sessions.flushLocalWrites(base.id);
  const stored = await getSession(base.id, app.ownerKey);
  const drafts = await readHummingDrafts(app.ownerKey, base.id);
  if (conflict) {
    expect(stored?.pendingAgentMessageId).toBe('newer');
    expect(drafts).toEqual(before);
    expect(app.composer.draft?.id).toBe(hummingRecording().id);
    expect(app.sessions.currentSession).toBe(held);
  } else {
    expect(stored?.messages.map(m => m.id)).toEqual(['first']);
    expect(stored?.code).toBe('earlier');
    expect(stored?.localTurnId).toBe(app.sessions.currentSession?.localTurnId);
    expect(drafts.takes).toEqual([]);
    expect(app.composer.draft).toBeNull();
  }
});

it.each(['operation', 'plan', 'reply', 'failed restore'] as const)(
  'orders an accepted retry against rollback and its checkpoint (%s)', async phase => {
    const saved: Session[] = [];
    const app = await workspace({
      saveSession: async session => { saved.push(session); },
      deleteSession: async () => {},
    });
    const initial = app.sessions.currentSession!;
    const messages = ['first', 'last'].map(id => ({ id, role: 'user' as const, content: id, timestamp: 1 }));
    await act(async () => {
      await app.sessions.acceptCloudDetail({ ...initial, messages, updatedAt: initial.updatedAt + 1 }, { activate: false });
    });
    await saveHummingDraft(hummingDraft('other', app.ownerKey));
    await act(async () => { await app.composer.restoreAttachment(hummingRecording()); });
    const base = app.sessions.currentSession!;
    await act(async () => {
      await app.sessions.acceptTurn('last', {}, {
        base, snapshot: base, retryId: 'last', signal: new AbortController().signal, turnId: 'active',
      });
    });
    const active = app.sessions.currentSession!;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const start = () => app.sessions.rollback(active, 'last', 'earlier', async (attachment, rollback) => {
      if (phase === 'operation' || phase === 'failed restore') {
        started();
        await gate;
        return phase === 'operation' && app.composer.restoreAttachment(attachment, rollback);
      }
      const restored = await app.composer.restoreAttachment(attachment, rollback);
      started();
      await gate;
      return restored;
    });
    let pending!: Promise<boolean>;
    await act(async () => { pending = start(); await ready; });
    saved.length = 0;
    let checkpoint!: Promise<void>;
    act(() => {
      if (phase === 'operation' || phase === 'plan') {
        app.sessions.addProgress('router_progress', phase, { sessionId: active.id, routerProgress: { kind: phase, title: phase } });
      } else {
        app.sessions.finalizeLastAssistantMessage('done', active.id, 'active');
        checkpoint = app.sessions.checkpointSession(active.id);
      }
    });
    await act(async () => {
      release();
      expect(await pending).toBe(phase !== 'failed restore');
    });
    await act(async () => {
      await checkpoint;
      await app.sessions.flushCloudSaves(active.id);
    });
    await app.sessions.flushLocalWrites(active.id);
    const stored = await getSession(active.id, app.ownerKey);
    const current = app.sessions.currentSession!;
    const failed = phase === 'failed restore';
    expect(current.messages.map(m => m.content)).toEqual(failed ? ['first', 'last', 'done'] : ['first']);
    expect(stored?.messages).toEqual(current.messages);
    expect(saved.map(snapshot => snapshot.messages.map(m => m.content))).toEqual([current.messages.map(m => m.content)]);
    expect(stored?.localTurnId).toBe(current.localTurnId);
    expect(stored?.code).toBe(failed ? active.code : 'earlier');
    expect((await readHummingDrafts(app.ownerKey, active.id)).takes).toHaveLength(failed ? 1 : 0);
    expect(Boolean(app.composer.draft)).toBe(failed);
    await act(async () => {
      await app.sessions.acceptTurn('resume', {}, {
        base: current, snapshot: current, signal: new AbortController().signal, turnId: 'resume',
      });
    });
    expect((await getSession(active.id, app.ownerKey))?.messages.at(-1)?.content).toBe('resume');
  },
);

const rollbackPhases = ['candidate', 'playback', 'synthesis', 'title'] as const;
it.each(rollbackPhases.flatMap(phase => [true, false].map(missing => ({ phase, missing }))))(
  'orders a pending $phase against the rollback button (missing audio: $missing)', async ({ phase, missing }) => {
    const { default: ConversationView } = await import('../../components/conversation/ConversationView');
    const saved: Session[] = [];
    const app = await workspace({
      saveSession: async session => { saved.push(session); },
      deleteSession: async () => {},
    });
    const base = app.sessions.currentSession!;
    const id = base.id;
    let messageId!: string;
    await act(async () => {
      messageId = (await app.sessions.acceptTurn('compose', {}, {
        base, snapshot: base, signal: new AbortController().signal, turnId: 'working',
      })).id;
    });
    const ref = { sessionId: id, messageId, turnId: 'working' };
    act(() => app.sessions.updateLiveRouterProgress(id, () => ({ turnId: 'working', stage: 'composition' })));
    const commit = () => app.sessions.commitAgentRevision({
      ref, expectedCode: base.code, beforeCode: base.code, code: 'proposed', summary: 'saved',
      inputMode: 'normal', suggestions: [],
    }, () => true);
    const receipt = phase === 'playback' || phase === 'synthesis';
    if (receipt) {
      let revision!: ReturnType<typeof commit>;
      act(() => { revision = commit(); });
      expect(await revision).toBe('rev-working');
    }
    const active = app.sessions.currentSession!;
    const host = document.createElement('div');
    const view = createRoot(host);
    roots.push(view);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let ready!: () => void;
    const waiting = new Promise<void>(resolve => { ready = resolve; });
    let pending!: Promise<boolean>;
    act(() => view.render(<ConversationView messages={active.messages} isLoading
      onBranch={vi.fn()} onRetry={vi.fn()} onRollback={target => {
        pending = app.sessions.rollback(active, target, base.code, async (attachment, rollback) => {
          if (phase === 'playback' || missing) {
            ready();
            await gate;
            return app.composer.restoreAttachment(missing ? hummingRecording() : attachment, rollback);
          }
          const restored = await app.composer.restoreAttachment(attachment, rollback);
          ready();
          await gate;
          return restored;
        });
      }} />));
    const button = host.querySelector<HTMLButtonElement>('.conversation-rollback-button')!;
    expect(button.disabled).toBe(false);
    await act(async () => { button.click(); await waiting; });
    saved.length = 0;
    let result: Promise<unknown> | undefined;
    act(() => {
      if (phase === 'candidate') result = commit();
      else if (phase === 'title') result = app.sessions.renameSessionForFirstMessage(
        id, messageId, 'compose', active.title, 'Generated', 'working',
      );
      else app.sessions.updateAgentReceipt(id, 'rev-working', 'played', phase,
        phase === 'synthesis' ? { inputMode: 'normal', suggestions: ['next'] } : undefined);
    });
    await act(async () => { release(); expect(await pending).toBe(!missing); });
    expect(app.sessions.hasSession(id, ref.turnId)).toBe(missing);
    if (phase === 'candidate') expect(await result).toBe(missing ? 'rev-working' : null);
    if (phase === 'title') expect(Boolean(await result)).toBe(missing);
    if (missing && phase !== 'title') {
      let checkpoint!: Promise<void>;
      act(() => { checkpoint = app.sessions.checkpointSession(id); });
      await act(async () => { await checkpoint; });
    }
    await act(async () => { await app.sessions.flushCloudSaves(id); });
    await app.sessions.flushLocalWrites(id);
    const current = app.sessions.currentSession!;
    const stored = await getSession(id, app.ownerKey);
    if (!missing) {
      expect(current.messages).toEqual(base.messages);
      expect(current.revisions ?? []).toEqual([]);
      expect(current.code).toBe(base.code);
      expect(app.sessions.liveRouterProgress).toBeUndefined();
    } else if (phase === 'title') {
      expect(current.title).toBe('Generated');
    } else {
      expect(current.code).toBe('proposed');
      expect(current.revisions?.at(-1)?.playbackStatus).toBe(receipt ? 'played' : 'not_attempted');
      expect(current.messages.at(-1)?.content).toBe(receipt ? phase : 'saved');
    }
    expect(stored).toMatchObject({ messages: current.messages, code: current.code, localTurnId: current.localTurnId });
    expect(saved.map(s => s.messages)).toEqual([current.messages]);
    await act(async () => {
      await app.sessions.acceptTurn('resume', {}, {
        base: current, snapshot: current, signal: new AbortController().signal, turnId: 'resumed',
      });
    });
    expect((await getSession(id, app.ownerKey))?.messages.at(-1)?.content).toBe('resume');
  },
);

it.each(['playback', 'synthesis', 'missing audio'])(
  'keeps Tab and the next cloud save bound to the originating revision during %s', async phase => {
    const { default: ChatInput } = await import('../../components/conversation/ChatInput');
    const { useSuggestions } = await import('../useSuggestions');
    const { createAgentTurnDeps, runAgentTurn } = await import('../useAgentRunner');
    const saved: Session[] = [];
    let publish!: React.Dispatch<React.SetStateAction<string[] | null>>;
    let field!: HTMLTextAreaElement;
    let remounted: Session | undefined = undefined;
    function Input({ data }: { data: ReturnType<typeof useSessions> }) {
      const [steps, setSteps] = useState<string[] | null>(null);
      useLayoutEffect(() => { publish = setSteps; }, []);
      const session = remounted ?? data.currentSession!;
      const { suggestions } = useSuggestions({
        key: session.id, currentCode: session.code, persisted: session.suggestions,
        commitSuggestions: steps ?? undefined,
        onSuggestions: (items, code) => data.setSuggestions(items, code, session.id),
      });
      return <div ref={node => { if (node) field = node.querySelector('textarea')!; }}>
        <ChatInput engineReady isLoading={false} onSendText={vi.fn()} onReinitEngine={vi.fn()}
          suggestions={suggestions} prefill="last" />
      </div>;
    }
    const app = await workspace({
      saveSession: async session => { saved.push(session); }, deleteSession: async () => {},
    }, data => data.currentSession && <Input key={remounted ? 1 : 0} data={data} />);
    const initial = app.sessions.currentSession!;
    const id = initial.id;
    await act(async () => {
      await app.sessions.acceptCloudDetail({ ...initial, code: 'first-code', updatedAt: initial.updatedAt + 1,
        messages: [{ id: 'first', role: 'assistant', timestamp: 1, code: 'first-code', content: 'hello' },
          { id: 'last', role: 'user', timestamp: 2, content: 'last' }] }, { activate: false });
    });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let waiting = false;
    const pause = async () => { waiting = true; await gate; };
    const deps = createAgentTurnDeps({
      sessions: app.sessions, currentIdRef: { current: id }, abortControllersRef: { current: new Map() },
      setCommitSuggestions: publish, setLoadingSessions: vi.fn(), makeProgressHandler: () => vi.fn(),
      localDiagnostics: true,
      strudel: { code: 'first-code', play: async () => {
        if (phase === 'playback') await pause();
        return true;
      } } as Parameters<typeof createAgentTurnDeps>[0]['strudel'],
    });
    deps.router.run = vi.fn().mockResolvedValue({
      kind: 'execute', status: 'candidate', created: false,
      result: { committed: true, code: 'proposed-code', suggestions: ['revision idea'], iterations: 1 },
      synthesize: phase === 'playback' ? undefined : async () => {
        await pause();
        return 'done\n\nNext steps:\n- synthesis idea';
      },
    });
    const input = { text: 'compose', entryPoint: 'text' as const, includeHistory: true };
    let turn!: ReturnType<typeof runAgentTurn>;
    act(() => { turn = runAgentTurn(input, deps); });
    for (let i = 0; i < 100 && !waiting; i++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
    }
    expect(waiting).toBe(true);
    const active = app.sessions.currentSession!;
    let reached!: () => void;
    const reported = new Promise<void>(resolve => { reached = resolve; });
    const checkpointTurn = deps.checkpointSession;
    deps.checkpointSession = sessionId => { reached(); return checkpointTurn(sessionId); };
    const failed = phase === 'missing audio';
    await act(async () => {
      const success = await app.sessions.rollback(active, 'last', 'first-code', async (_, rollback) => {
        const restored = await app.composer.restoreAttachment(failed ? hummingRecording() : undefined, rollback);
        release();
        // Let the reply reach the runner before rollback publishes its new generation.
        await reported;
        return restored;
      });
      expect(success).toBe(!failed);
    });
    await act(async () => { await turn; });
    const tab = () => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => { field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
      return field.value;
    };
    expect(tab()).toBe(failed ? 'synthesis idea' : '');
    const stored = (await getSession(id, app.ownerKey))!;
    expect(stored.suggestions?.forCode).toBe('proposed-code');
    expect(stored.code).toBe(failed ? 'proposed-code' : 'first-code');
    // Recreate the input and suggestion hook from the persisted snapshot.
    remounted = stored;
    await act(async () => {
      await app.sessions.acceptTurn('resume', {}, {
        base: stored, snapshot: stored, signal: new AbortController().signal, turnId: 'resume',
      });
    });
    act(() => app.sessions.finalizeLastAssistantMessage('next answer', id, 'resume'));
    let checkpoint!: Promise<void>;
    act(() => { checkpoint = app.sessions.checkpointSession(id); });
    await act(async () => { await checkpoint; });
    expect(saved).toHaveLength(2);
    expect(saved.at(-1)?.messages.at(-1)?.content).toBe('next answer');
    expect(saved.at(-1)?.suggestions?.forCode).toBe('proposed-code');
    expect(tab()).toBe(failed ? 'synthesis idea' : '');
  },
);
