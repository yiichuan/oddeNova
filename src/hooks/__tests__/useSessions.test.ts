// @vitest-environment happy-dom

// src/hooks/__tests__/useSessions.test.ts
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { setLanguagePreference } from '../../lib/language-preferences';
import { t } from '../../lib/i18n';
import type { OddeNovaImportPayload } from '../../lib/oddenova-import';
import type { OddeNovaBridgeSnapshot } from '../../lib/oddenova-bridge';
import { SESSION_TITLE_LIMIT, sessionTitleLength } from '../../lib/session-title';
import {
  applyAppendAssistantDelta,
  applyAppendProgressDelta,
  applyDiscardAgentAttempt,
  applyFinalizeLastAssistantMessage,
  applyFinalizeAgentAttempt,
  applyRefreshEmptySessionForReuse,
  applyTruncate,
  applyTruncateAndEdit,
  recoverInterruptedAgentTurn,
  useSessions,
} from '../useSessions';
import type { Session } from '../useSessions';
import { THEME_SONG_SEEDED_KEY, themeSongCode } from '../../lib/theme-song';

const storageMocks = vi.hoisted(() => ({
  openDB: vi.fn(async () => undefined),
  getAllSessions: vi.fn(async () => [] as Session[]),
  getCurrentSessionId: vi.fn(async () => null as string | null),
  putSession: vi.fn(async (_session: Session, _ownerKey?: string) => undefined),
  putCurrentSessionId: vi.fn(async () => undefined),
  putImportedSession: vi.fn(async (_session: unknown) => undefined),
  putImportedSessionBranch: vi.fn(async (_detached: unknown, _branch: unknown) => undefined),
  commitBridgeSessionState: vi.fn(async () => undefined),
  rebindBridgeSessionState: vi.fn<() => Promise<unknown>>(async () => undefined),
  deleteSession: vi.fn(async () => undefined),
  deleteSessionStrict: vi.fn(async () => undefined),
  isSessionStoragePersistent: vi.fn(() => true),
}));

const syncStorageMocks = vi.hoisted(() => ({
  readPendingSessionOperations: vi.fn(async () => ({
    syncIds: new Set<string>(),
    deleteIds: new Set<string>(),
  })),
  markPendingSessionSync: vi.fn(async () => undefined),
  clearPendingSessionSync: vi.fn(async () => undefined),
  markPendingSessionDelete: vi.fn(async () => undefined),
  clearPendingSessionDelete: vi.fn(async () => undefined),
}));

vi.mock('../../lib/session-storage', () => ({
  storeGridRecovery: vi.fn(async () => undefined),
  openDB: storageMocks.openDB,
  getAllSessions: storageMocks.getAllSessions,
  getCurrentSessionId: storageMocks.getCurrentSessionId,
  putSession: storageMocks.putSession,
  putCurrentSessionId: storageMocks.putCurrentSessionId,
  putImportedSession: storageMocks.putImportedSession,
  putImportedSessionBranch: storageMocks.putImportedSessionBranch,
  commitBridgeSessionState: storageMocks.commitBridgeSessionState,
  rebindBridgeSessionState: storageMocks.rebindBridgeSessionState,
  deleteSession: storageMocks.deleteSession,
  deleteSessionStrict: storageMocks.deleteSessionStrict,
  isSessionStoragePersistent: storageMocks.isSessionStoragePersistent,
}));

vi.mock('../../lib/session-sync-storage', () => syncStorageMocks);

vi.mock('../../lib/humming-storage', () => ({
  deleteHummingDataForSession: vi.fn(async () => undefined),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 's-1',
    title: '新会话',
    messages: [],
    code: '',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

async function renderUseSessions(options?: Parameters<typeof useSessions>[0]): Promise<{
  root: Root;
  getHook: () => ReturnType<typeof useSessions>;
  rerender: (nextOptions?: Parameters<typeof useSessions>[0]) => Promise<void>;
}> {
  let hook: ReturnType<typeof useSessions> | undefined;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  function Probe({
    onValue,
    options: probeOptions,
  }: {
    onValue: (value: ReturnType<typeof useSessions>) => void;
    options?: Parameters<typeof useSessions>[0];
  }) {
    const value = useSessions(probeOptions);
    useEffect(() => {
      onValue(value);
    });
    return null;
  }

  await act(async () => {
    root.render(createElement(Probe, { onValue: (value) => { hook = value; }, options }));
  });
  await act(async () => {
    await Promise.resolve();
  });

  return {
    root,
    getHook: () => {
      if (!hook) throw new Error('useSessions hook was not rendered');
      return hook;
    },
    rerender: async (nextOptions) => {
      await act(async () => {
        root.render(createElement(Probe, { onValue: (value) => { hook = value; }, options: nextOptions }));
      });
    },
  };
}

describe('routed turn recovery', () => {
  it('restores an interrupted reply once and preserves existing completed replies', () => {
    const session = makeSession({
      pendingAgentMessageId: 'user-1',
      messages: [
        { id: 'user-1', role: 'user', content: '改一下鼓', timestamp: 10 },
        { id: 'tool-1', role: 'progress', content: 'working', timestamp: 11 },
      ],
    });
    const recovered = recoverInterruptedAgentTurn(session);
    expect(recovered.messages.at(-1)).toMatchObject({ role: 'assistant', content: t('agentTurnRecovered') });
    expect(recoverInterruptedAgentTurn(recovered)).toBe(recovered);
    const completed = { ...session, messages: [...session.messages, {
      id: 'reply-1', role: 'assistant' as const, content: 'Done', timestamp: 12,
    }] };
    expect(recoverInterruptedAgentTurn(completed).messages).toEqual(completed.messages);
  });
});

describe('useSessions', () => {
  const roots: Root[] = [];

  it('localizes only the empty placeholder and keeps a first turn eligible for a title after switching', async () => {
    setLanguagePreference('zh');
    const options = { inMemory: true };
    const { root, getHook, rerender } = await renderUseSessions(options);
    roots.push(root);
    try {
      const original = getHook().currentSession!;
      expect(original.title).toBe(t('newSessionTitle', 'zh'));
      setLanguagePreference('en');
      await rerender(options);
      expect(getHook().currentDisplayTitle).toBe(t('newSessionTitle', 'en'));
      expect(getHook().currentSession).toBe(original);
      act(() => { getHook().addUserMessage('First piece'); });
      expect(getHook().currentDisplayTitle).toBe('First piece');
      setLanguagePreference('zh');
      await rerender(options);
      expect(getHook().currentDisplayTitle).toBe('First piece');
    } finally {
      setLanguagePreference('system');
    }
  });

  it.each(['unchanged', 'renamed', 'renamed-back', 'edited', 'retried'])('only applies a delayed title to the original unrenamed first attempt (%s)', async scenario => {
    const { root, getHook } = await renderUseSessions({ inMemory: true });
    roots.push(root);
    const id = getHook().currentId!;
    const input = 'try some music';
    let messageId!: string;
    act(() => { messageId = getHook().addUserMessage(input).id; });
    const initialTurnId = getHook().currentSession!.firstTurnId!;
    if (scenario === 'retried') {
      act(() => getHook().truncateAndEdit(messageId, input));
      expect(getHook().currentSession?.firstTurnId).not.toBe(initialTurnId);
    }
    if (scenario.startsWith('renamed')) act(() => { void getHook().renameSession(id, 'My title'); });
    if (scenario === 'renamed-back') act(() => { void getHook().renameSession(id, input); });
    if (scenario === 'edited') act(() => getHook().truncateAndEdit(messageId, 'Different'));
    act(() => { getHook().addUserMessage('后来改用中文'); });
    act(() => { void getHook().renameSessionForFirstMessage(id, messageId, input, input, 'Open Jam', initialTurnId); });
    expect(getHook().currentSession?.title).toBe(scenario === 'unchanged' ? 'Open Jam' : scenario === 'renamed' ? 'My title' : input);
  });

  it('recovers interrupted turns in uiLanguage and clears live progress on delete, account switch and empty updates', async () => {
    const session = makeSession({ pendingAgentMessageId: 'u',
      messages: [{ id: 'u', role: 'user', content: 'hello', timestamp: 1 }] });
    expect(recoverInterruptedAgentTurn(session).messages.at(-1)?.content).toBe(t('agentTurnRecovered'));
    expect(applyTruncateAndEdit(session, 'u', 'hello').firstTurnId).toBeTruthy();

    const { root, getHook, rerender } = await renderUseSessions({ inMemory: true, ownerKey: 'user:a' });
    roots.push(root);
    const id = getHook().currentId!;
    act(() => getHook().updateLiveRouterProgress(id, () => ({ turnId: 't1', stage: 'routing' })));
    expect(getHook().liveRouterProgress).toEqual({ turnId: 't1', stage: 'routing' });
    // Clearing then receiving a stale updater returning {} must never resurrect an empty object.
    act(() => getHook().updateLiveRouterProgress(id));
    expect(getHook().liveRouterProgress).toBeUndefined();
    act(() => getHook().updateLiveRouterProgress(id, current => current));
    expect(getHook().liveRouterProgress).toBeUndefined();
    // Deleting the session clears its live progress.
    act(() => getHook().updateLiveRouterProgress(id, () => ({ turnId: 't2', stage: 'search' })));
    act(() => getHook().deleteSession(id));
    expect(getHook().liveRouterProgress).toBeUndefined();
    // Switching account owner clears live progress across accounts.
    const nextId = getHook().currentId!;
    act(() => getHook().updateLiveRouterProgress(nextId, () => ({ turnId: 't3', stage: 'routing' })));
    expect(getHook().liveRouterProgress).toEqual({ turnId: 't3', stage: 'routing' });
    await rerender({ inMemory: true, ownerKey: 'user:b' });
    expect(getHook().liveRouterProgress).toBeUndefined();
  });

  it('keeps diagnostic conversations in memory and skips the saved session list', async () => {
    const { root, getHook } = await renderUseSessions({ ownerKey: 'agent-workflow:test', inMemory: true });
    roots.push(root);
    const sessionId = getHook().currentId;
    const reads = storageMocks.getAllSessions.mock.calls.length;
    const writes = storageMocks.putSession.mock.calls.length;
    expect(getHook().currentSession?.messages.every(message => message.isGreeting)).toBe(true);
    await act(async () => { getHook().addUserMessage('diagnostic input'); });
    expect(getHook().currentSession?.messages.at(-1)?.content).toBe('diagnostic input');
    expect(getHook().currentId).toBe(sessionId);
    expect(storageMocks.getAllSessions).toHaveBeenCalledTimes(reads);
    expect(storageMocks.putSession).toHaveBeenCalledTimes(writes);
  });

  it('commits one revision, receipt and code together and ignores duplicate or stale writes', async () => {
    const session = makeSession({
      code: 's("bd")',
      messages: [{ id: 'user-1', role: 'user', content: 'Quieter drums', timestamp: 1 }],
    });
    storageMocks.getAllSessions.mockResolvedValue([session]);
    storageMocks.getCurrentSessionId.mockResolvedValue(session.id);
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const commit = {
      ref: { sessionId: session.id, messageId: 'user-1', turnId: 'turn-1' },
      expectedCode: session.code,
      beforeCode: session.code,
      code: 's("bd").gain(0.5)',
      summary: 'Lowered the kick',
      inputMode: 'normal' as const,
      suggestions: ['Add bass'],
    };
    await act(async () => { getHook().markAgentTurnPending(commit.ref); });
    let pending!: Promise<string | null>;
    await act(async () => { pending = getHook().commitAgentRevision(commit, () => true); });
    await expect(pending).resolves.toBe('rev-turn-1');
    expect(getHook().currentSession).toMatchObject({
      code: commit.code,
      pendingAgentMessageId: undefined,
      revisions: [{ id: 'rev-turn-1', playbackStatus: 'not_attempted' }],
      suggestions: { forCode: commit.code, items: commit.suggestions },
    });
    const persisted = storageMocks.putSession.mock.calls.at(-1)?.[0];
    expect(persisted?.messages.at(-1)).toMatchObject({ role: 'assistant', revisionId: 'rev-turn-1' });
    expect(persisted?.code).toBe(commit.code);

    let stale!: Promise<string | null>;
    await act(async () => {
      pending = getHook().commitAgentRevision(commit, () => true);
      stale = getHook().commitAgentRevision({ ...commit, ref: { ...commit.ref, turnId: 'turn-2' } }, () => true);
      getHook().updateAgentReceipt(session.id, 'rev-turn-1', 'failed', 'Saved, playback failed', { playbackFailedNotice: true });
    });
    await expect(pending).resolves.toBeNull();
    await expect(stale).resolves.toBeNull();
    expect(getHook().currentSession?.revisions).toEqual([expect.objectContaining({ id: 'rev-turn-1', playbackStatus: 'failed' })]);
    expect(getHook().currentSession?.messages).toHaveLength(2);
    expect(getHook().currentSession?.messages.at(-1)?.content).toBe('Saved, playback failed');
    expect(getHook().currentSession?.messages.at(-1)?.playbackFailedNotice).toBe(true);
  });

  beforeEach(() => {
    storageMocks.openDB.mockResolvedValue(undefined);
    storageMocks.getAllSessions.mockResolvedValue([]);
    storageMocks.getCurrentSessionId.mockResolvedValue(null);
    storageMocks.putSession.mockResolvedValue(undefined);
    storageMocks.putCurrentSessionId.mockResolvedValue(undefined);
    storageMocks.putImportedSession.mockResolvedValue(undefined);
    storageMocks.putImportedSessionBranch.mockResolvedValue(undefined);
    storageMocks.commitBridgeSessionState.mockResolvedValue(undefined);
    storageMocks.rebindBridgeSessionState.mockResolvedValue(undefined as never);
    storageMocks.deleteSession.mockResolvedValue(undefined);
    storageMocks.deleteSessionStrict.mockResolvedValue(undefined);
    storageMocks.isSessionStoragePersistent.mockReturnValue(true);
    syncStorageMocks.readPendingSessionOperations.mockResolvedValue({
      syncIds: new Set(),
      deleteIds: new Set(),
    });
    // Every test below but the two first-entry ones is about a visitor who has
    // been here before, and an empty history is how they say so. Left unset,
    // the first of them to load would be handed the theme song and the rest
    // would not, which is the sort of order dependence that makes a suite lie.
    localStorage.setItem(THEME_SONG_SEEDED_KEY, '1');
  });

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('opens a first entry on the theme song rather than a blank editor', async () => {
    localStorage.removeItem(THEME_SONG_SEEDED_KEY);
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    const [seeded] = getHook().sessions;
    expect(getHook().sessions).toHaveLength(1);
    expect(seeded.title).toBe(t('themeSongTitle'));
    expect(seeded.code).toBe(themeSongCode());
    expect(getHook().currentId).toBe(seeded.id);
    // It holds code, so it is a real session: "New session" stacks a blank one
    // on top of it instead of recycling it out of the history.
    act(() => getHook().newSession());
    expect(getHook().sessions.map((session) => session.id)).toContain(seeded.id);
  });

  it('gives the theme song to a visitor who was already using the app', async () => {
    // The case a version launch is actually made of: rows already in storage.
    // Keyed to an empty history, this visitor would never see the piece.
    localStorage.removeItem(THEME_SONG_SEEDED_KEY);
    const existing = makeSession({ id: 's-old', title: '我的曲子', code: 's("bd")' });
    storageMocks.getAllSessions.mockResolvedValue([existing]);
    storageMocks.getCurrentSessionId.mockResolvedValue('s-old');

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    const [first, ...rest] = getHook().sessions;
    expect(first.code).toBe(themeSongCode());
    expect(rest.map((session) => session.id)).toEqual(['s-old']);
    // Their own work is still what opens: finding someone else's piece in the
    // editor in place of yours reads as having lost it.
    expect(getHook().currentId).toBe('s-old');
    // And the seed is a real stored row, not a list-only decoration.
    expect(storageMocks.putSession).toHaveBeenCalledWith(
      expect.objectContaining({ code: themeSongCode() }),
      'guest',
    );
  });

  it('leaves an account load alone, so nothing unsynced lands in the cloud list', async () => {
    localStorage.removeItem(THEME_SONG_SEEDED_KEY);
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
    });
    roots.push(root);

    expect(getHook().sessions.every((session) => session.code !== themeSongCode())).toBe(true);
    // Untouched, so the guest pass still gets its turn — auth resolves after
    // the first paint, and that pass is where the seed belongs.
    expect(localStorage.getItem(THEME_SONG_SEEDED_KEY)).toBeNull();
  });

  it('seeds the theme song once, so deleting it is final', async () => {
    localStorage.removeItem(THEME_SONG_SEEDED_KEY);
    const first = await renderUseSessions();
    roots.push(first.root);
    expect(first.getHook().sessions[0].code).toBe(themeSongCode());

    // A later visit that again finds nothing stored — the visitor deleted it.
    const second = await renderUseSessions();
    roots.push(second.root);
    expect(second.getHook().sessions[0].code).toBe('');
    expect(second.getHook().sessions[0].title).toBe(t('newSessionTitle'));
  });

  it('uses UUIDs for browser-created sessions', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    expect(getHook().currentId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

    act(() => getHook().newSession());

    expect(getHook().currentId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('reuses an imported UUID on retry without duplicating account state or losing durable fields', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
    });
    roots.push(root);

    const imported = {
      id: '00000000-0000-7000-8000-000000000010',
      title: '完整导入',
      code: 's("bd")',
      messages: [{ id: 'm-1', role: 'assistant' as const, content: '完成', inputMode: 'choice' as const, revisionId: 'r-1', timestamp: 11 }],
      revisions: [{ id: 'r-1', beforeCode: '', afterCode: 's("bd")', playbackStatus: 'played' as const, createdAt: 12 }],
      inputMode: 'choice' as const,
      suggestions: { forCode: 's("bd")', items: ['加贝斯'] },
      externalSource: { type: 'oddenova-strudel-skill' as const, projectId: 'p-1', importedContentHash: 'h-1' },
      createdAt: 13,
      updatedAt: 14,
    };

    await act(async () => {
      await getHook().importSession(imported as never, { activate: false });
      await getHook().importSession(imported as never, { activate: false });
    });

    expect(getHook().sessions.filter((session) => session.id === imported.id)).toHaveLength(1);
    expect(getHook().sessions.find((session) => session.id === imported.id)).toEqual(imported);
    expect(storageMocks.putSession).toHaveBeenLastCalledWith(imported, 'user:u-1', expect.any(Object));
    expect(cloud.saveSession).toHaveBeenLastCalledWith(imported, 'u-1');
  });

  it('custom title survives first addUserMessage', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().renameSession(getHook().currentId!, '周末广告配乐');
    });
    act(() => {
      getHook().addUserMessage('全新内容');
    });

    expect(getHook().currentSession?.title).toBe('周末广告配乐');
    expect(getHook().currentSession?.messages.at(-1)?.content).toBe('全新内容');
  });

  it('default title derives on first addUserMessage', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().addUserMessage('全新内容');
    });

    expect(getHook().currentSession?.title).toBe('全新内容');
  });

  it('persists the edit at send time once, even when the turn writes no code', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const edited = '';

    await act(async () => {
      getHook().addAssistantMessage('鼓点', 's("bd")');
      getHook().addUserMessage('解释一下', { codeAtSend: edited });
      getHook().addAssistantMessage('解释');
      getHook().addUserMessage('再解释一下', { codeAtSend: edited });
    });

    const session = getHook().currentSession!;
    const userMessages = session.messages.filter(message => message.role === 'user');
    expect(userMessages[0].manualEditCode).toBe(edited);
    expect(userMessages[1].manualEditCode).toBeUndefined();
    expect(storageMocks.putSession).toHaveBeenCalledWith(
      expect.objectContaining({ messages: expect.arrayContaining([userMessages[0]]) }),
      expect.any(String),
      expect.any(Object),
    );
  });

  it('loads and writes sessions under the requested owner key', async () => {
    storageMocks.getAllSessions.mockResolvedValueOnce([
      makeSession({ id: 'account-session', title: 'Account', messages: [{ id: 'm', role: 'user', content: 'hi', timestamp: 1 }] }),
    ] as Session[]);
    const { root, getHook } = await renderUseSessions({ ownerKey: 'user:u-1' });
    roots.push(root);

    expect(storageMocks.getAllSessions).toHaveBeenCalledWith('user:u-1');

    act(() => {
      getHook().renameSession('account-session', 'Cloud Title');
    });

    expect(storageMocks.putSession).toHaveBeenLastCalledWith(expect.objectContaining({
      id: 'account-session',
      title: 'Cloud Title',
    }), 'user:u-1', expect.any(Object));
  });

  it('does not expose guest sessions while an account owner is loading', async () => {
    const guestSession = makeSession({ id: 'guest-session' });
    let resolveAccountSessions!: (sessions: Session[]) => void;
    storageMocks.getAllSessions
      .mockResolvedValueOnce([guestSession])
      .mockImplementationOnce(() => new Promise<Session[]>((resolve) => {
        resolveAccountSessions = resolve;
      }));
    const { root, getHook, rerender } = await renderUseSessions({ ownerKey: 'guest' });
    roots.push(root);

    expect(getHook().sessions).toEqual([guestSession]);

    await rerender({ ownerKey: 'user:u-1' });

    expect(getHook().sessions).toEqual([]);
    expect(getHook().currentSession).toBeNull();

    await act(async () => {
      resolveAccountSessions([]);
    });
  });

  it('is not ready for a new owner until that owner\'s sessions have loaded', async () => {
    let resolveAccountSessions!: (sessions: Session[]) => void;
    storageMocks.getAllSessions
      .mockResolvedValueOnce([makeSession({ id: 'guest-session' })])
      .mockImplementationOnce(() => new Promise<Session[]>((resolve) => {
        resolveAccountSessions = resolve;
      }));
    const { root, getHook, rerender } = await renderUseSessions({ ownerKey: 'guest' });
    roots.push(root);
    expect(getHook().isReadyForOwner).toBe(true);

    await rerender({ ownerKey: 'user:u-1' });
    expect(getHook().isReadyForOwner).toBe(false);

    await act(async () => {
      resolveAccountSessions([]);
    });
    expect(getHook().isReadyForOwner).toBe(true);
  });

  it('does not copy the previous owner\'s session into the new owner while it loads', async () => {
    const accountSession = makeSession({
      id: 'account-session',
      title: '来个简单的贝斯',
      messages: [{ id: 'm-1', role: 'user', content: '来个简单的贝斯', timestamp: 1 }],
      code: 's("bd")',
    });
    let resolveGuestSessions!: (sessions: Session[]) => void;
    storageMocks.getAllSessions
      .mockResolvedValueOnce([accountSession])
      .mockImplementationOnce(() => new Promise<Session[]>((resolve) => {
        resolveGuestSessions = resolve;
      }));
    const { root, getHook, rerender } = await renderUseSessions({ ownerKey: 'user:u-1' });
    roots.push(root);

    // Signing out flips the owner key while the account session is still the
    // one held in memory; a late writer must not persist it as a guest session.
    await rerender({ ownerKey: 'guest' });
    storageMocks.putSession.mockClear();

    act(() => {
      getHook().setSuggestions(['换个音色'], 's("bd")');
    });

    expect(storageMocks.putSession).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: 'account-session' }),
      'guest',
    );

    await act(async () => {
      resolveGuestSessions([]);
    });
  });

  it('does not list cloud history during account startup or persist its temporary session', async () => {
    const accountSession = makeSession({
      id: 'latest-account-session',
      title: 'Latest account history',
      messages: [{ id: 'm-1', role: 'user', content: '已有聊天', timestamp: 1 }],
      updatedAt: 20,
    });
    storageMocks.getAllSessions.mockResolvedValue([accountSession]);
    storageMocks.getCurrentSessionId.mockResolvedValue(accountSession.id);
    const cloud = {
      listSessions: vi.fn(async () => [accountSession]),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };

    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
    });
    roots.push(root);

    expect(cloud.listSessions).not.toHaveBeenCalled();
    expect(getHook().currentId).not.toBe(accountSession.id);
    expect(getHook().currentSession?.messages).toEqual([
      expect.objectContaining({ isGreeting: true }),
    ]);
    expect(storageMocks.putSession).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: getHook().currentId }),
      'user:u-1',
    );
  });

  it('persists an account temporary session only after its first substantive change', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
    });
    roots.push(root);

    expect(storageMocks.putSession).not.toHaveBeenCalled();

    act(() => {
      getHook().addUserMessage('第一次真实内容');
    });
    expect(storageMocks.putSession).toHaveBeenCalledWith(
      expect.objectContaining({
        id: getHook().currentId,
        messages: expect.arrayContaining([
          expect.objectContaining({ content: '第一次真实内容' }),
        ]),
      }),
      'user:u-1',
      expect.any(Object),
    );
  });

  it('accepts a cloud detail into local working state without uploading it again', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
    });
    roots.push(root);
    storageMocks.putSession.mockClear();

    const detail = makeSession({
      id: '00000000-0000-4000-8000-000000000021',
      title: '云端详情',
      code: 's("bd")',
      messages: [{ id: 'm-1', role: 'user', content: '打开我', timestamp: 1 }],
      updatedAt: 42,
    });

    await act(async () => {
      await (getHook() as ReturnType<typeof useSessions> & {
        acceptCloudDetail: (session: Session) => Promise<void>;
      }).acceptCloudDetail(detail);
    });

    expect(getHook().currentId).toBe(detail.id);
    expect(getHook().currentSession).toEqual(detail);
    expect(storageMocks.putSession).toHaveBeenCalledWith(detail, 'user:u-1', expect.any(Object));
    expect(storageMocks.putCurrentSessionId).toHaveBeenCalledWith(detail.id, 'user:u-1');
    expect(cloud.saveSession).not.toHaveBeenCalled();
    await expect(getHook().flushCloudSaves(detail.id)).resolves.toBeUndefined();
  });

  it('opens a conversation on its working copy when the cloud read is behind it', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
    });
    roots.push(root);

    act(() => { getHook().addUserMessage('还没上传的这一句'); });
    const workingCopy = getHook().currentSession as Session;
    storageMocks.putSession.mockClear();

    // What the cloud still holds for this conversation: the state before that
    // message was written.
    const behind = makeSession({
      id: workingCopy.id,
      title: workingCopy.title,
      code: '',
      messages: [],
      updatedAt: 1,
    });

    await act(async () => {
      await (getHook() as ReturnType<typeof useSessions> & {
        acceptCloudDetail: (session: Session) => Promise<void>;
      }).acceptCloudDetail(behind);
    });

    expect(getHook().currentId).toBe(workingCopy.id);
    expect(getHook().currentSession?.messages).toEqual(workingCopy.messages);
    expect(storageMocks.putSession).not.toHaveBeenCalledWith(behind, 'user:u-1');
    // The write that was on its way up is still on its way up.
    expect(getHook().currentSyncStatus).not.toBe('synced');
  });

  it('discards an in-flight detail even if the same owner signs back in before the write finishes', async () => {
    const options = { ownerKey: 'user:u-1' };
    const { root, getHook, rerender } = await renderUseSessions(options);
    roots.push(root);
    let release!: () => void;
    storageMocks.putSession.mockImplementationOnce(() => new Promise<undefined>(resolve => {
      release = () => resolve(undefined);
    }));
    const incoming = makeSession({ id: 'late-detail', updatedAt: 42 });
    const pending = getHook().acceptCloudDetail(incoming);
    await rerender({ ownerKey: 'user:u-2' });
    await rerender(options);
    await act(async () => {
      release();
      expect(await pending).toBeUndefined();
    });
    expect(getHook().sessions.some(item => item.id === incoming.id)).toBe(false);
    expect(getHook().currentId).not.toBe(incoming.id);
  });

  it('can cache a mobile cloud read without changing the active session', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const activeId = getHook().currentId;
    const incoming = makeSession({
      id: '00000000-0000-4000-8000-000000000091',
      code: 's("hh")', updatedAt: 42,
    });
    storageMocks.putCurrentSessionId.mockClear();
    await act(async () => {
      expect(await getHook().acceptCloudDetail(incoming, { activate: false })).toEqual(incoming);
    });
    expect(getHook().sessions.find((session) => session.id === incoming.id)).toEqual(incoming);
    expect(getHook().currentId).toBe(activeId);
    expect(storageMocks.putCurrentSessionId).not.toHaveBeenCalled();
  });

  it('keeps streamed changes local until a terminal checkpoint saves one latest snapshot', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    act(() => {
      getHook().addUserMessage('同步这段旋律');
      getHook().appendToLastReasoning('先保留完整推理。');
      getHook().addAssistantMessage('完成', 's("bd")');
    });

    expect(cloud.saveSession).not.toHaveBeenCalled();

    let checkpoint!: Promise<void>;
    act(() => {
      checkpoint = getHook().checkpointSession(getHook().currentId!);
    });
    await act(async () => {
      await checkpoint;
    });

    expect(cloud.saveSession).toHaveBeenCalledTimes(1);
    expect(cloud.saveSession).toHaveBeenCalledWith(expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({ content: '同步这段旋律' }),
        expect.objectContaining({ content: '先保留完整推理。' }),
        expect.objectContaining({ content: '完成' }),
      ]),
    }), 'u-1');
  });

  it('reuses one conflict copy after a lost PUT response and a failed original GET', async () => {
    vi.useFakeTimers();
    const original = makeSession({ id: 'original', code: '120' });
    const copies = new Map<string, Session>();
    const cloud = {
      saveSession: vi.fn(async (s: Session) => {
        if (s.id === original.id) throw Object.assign(new Error('conflict'), { status: 409 });
        if (!copies.has(s.id)) copies.set(s.id, s);
        if (cloud.saveSession.mock.calls.length === 2) throw new Error('response lost');
      }),
      getSession: vi.fn(async (id: string) => copies.get(id) ?? { ...original, code: '96' }).mockRejectedValueOnce(new Error('read failed')),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({ ownerKey: 'user:u-1', syncEnabled: true, cloud });
    roots.push(root);
    await act(async () => { await getHook().acceptCloudDetail(original); });
    await act(async () => getHook().setSessionGrid(original.id, { source: 'a'.repeat(64), n: 6, d: 8 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    const draft = getHook().currentSession!;
    expect(getHook().currentSyncStatus).toBe('conflict');
    const first = getHook().recoverGrid(draft);
    await expect(getHook().recoverGrid(draft)).resolves.toBeUndefined();
    await expect(first).rejects.toThrow('response lost');
    await expect(getHook().recoverGrid(draft)).rejects.toThrow('read failed');
    expect(copies.size).toBe(1);
    expect(getHook().currentSession).toBe(draft);
    vi.advanceTimersByTime(1000);
    await act(async () => {
      const result = await getHook().recoverGrid(draft);
      expect(result?.copy.updatedAt).toBe(copies.values().next().value?.updatedAt);
    });
    expect(copies.size).toBe(1);
    expect(getHook().currentSession?.code).toBe('96');
  });

  it('checkpoints a grid-only edit, ignores a stale read and transmits a later reset', async () => {
    vi.useFakeTimers();
    const cloud = { saveSession: vi.fn(async () => undefined), deleteSession: vi.fn(async () => undefined) };
    const { root, getHook } = await renderUseSessions({ ownerKey: 'user:u-1', syncEnabled: true, cloud });
    roots.push(root);
    const detail = makeSession({ id: '00000000-0000-4000-8000-000000000021', code: 'setcps(0.4)' });
    await act(async () => { await getHook().acceptCloudDetail(detail); });
    const gridSettings = { source: 'a'.repeat(64), n: 6, d: 8 };
    await act(async () => getHook().setSessionGrid(detail.id, gridSettings));
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(getHook().currentSession?.gridVersion).toBe(1);
    expect(cloud.saveSession).toHaveBeenCalledWith(expect.objectContaining({ gridSettings, code: detail.code }), 'u-1');
    await act(async () => { await getHook().acceptCloudDetail({ ...detail, updatedAt: Date.now() + 1 }); });
    expect(getHook().currentSession?.gridSettings).toEqual(gridSettings);
    await act(async () => getHook().setSessionGrid(detail.id, null));
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(cloud.saveSession).toHaveBeenLastCalledWith(expect.objectContaining({ gridSettings: null }), 'u-1');
  });

  it('preserves local manual grid across degraded cloud saves and legacy cloud reads, then syncs grid once migrated', async () => {
    vi.useFakeTimers();
    const { sessionStamp } = await import('../../lib/session-transfer');
    const cloud = {
      saveSession: vi.fn()
        .mockResolvedValueOnce({ gridDegraded: 'column' as const })
        .mockResolvedValueOnce(undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({ ownerKey: 'user:u-1', syncEnabled: true, cloud });
    roots.push(root);
    const detail = makeSession({ id: '00000000-0000-4000-8000-000000000022', code: 'setcps(0.4)' });
    await act(async () => { await getHook().acceptCloudDetail(detail); });

    const gridSettings = { source: 'a'.repeat(64), n: 6, d: 8 };
    await act(async () => getHook().setSessionGrid(detail.id, gridSettings));
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(getHook().currentSyncStatus).toBe('synced');
    expect(getHook().currentSession?.gridSettings).toEqual(gridSettings);

    // A degraded cloud read omitting gridSettings must not wipe the local manual meter.
    await act(async () => { await getHook().acceptCloudDetail({ ...detail, updatedAt: Date.now() + 50 }); });
    expect(getHook().currentSession?.gridSettings).toEqual(gridSettings);
    expect(getHook().currentSession?.gridVersion).toBe(1);

    // Once DB migrations complete, the next edit uses a gridBase matching the unmigrated cloud row.
    let edit!: Promise<void>;
    act(() => { edit = getHook().setManualCode('setcps(0.5)'); });
    await act(async () => {
      await edit;
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(cloud.saveSession).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        code: 'setcps(0.5)',
        gridSettings,
        gridVersion: 1,
        gridBase: sessionStamp(detail),
      }),
      'u-1',
    );
    expect(getHook().currentSyncStatus).toBe('synced');
    vi.useRealTimers();
  });

  it('syncs a single-client BPM edit after cold reopen post-migration without false 409, while preserving real conflicts', async () => {
    vi.useFakeTimers();
    try {
      const { sessionStamp } = await import('../../lib/session-transfer');
      const id = '00000000-0000-4000-8000-000000000023';
      const sevenEight = { source: 'a'.repeat(64), n: 7, d: 8 };
      const cloudBefore = makeSession({ id, code: 'setcps(120/60/4)', updatedAt: 100 });
      const persistedLocal: Session = { ...cloudBefore, gridSettings: sevenEight, gridVersion: 1, updatedAt: 101 };

      // Simulate cold reopen from IndexedDB (queue empty) after 118+119 migrations completed.
      storageMocks.getAllSessions.mockResolvedValueOnce([persistedLocal]);
      storageMocks.getCurrentSessionId.mockResolvedValueOnce(id);
      const cloud = {
        saveSession: vi.fn(async () => undefined),
        deleteSession: vi.fn(async () => undefined),
      };
      const { root, getHook } = await renderUseSessions({ ownerKey: 'user:u-1', syncEnabled: true, cloud });
      roots.push(root);
      expect(getHook().needsCloudGridRebase(id)).toBe(true);

      // Selecting/revalidating the session switches to the local working copy and
      // reads the real migrated cloud row (grid_settings NULL).
      await act(async () => { getHook().switchTo(id); });
      await act(async () => { await getHook().acceptCloudDetail(cloudBefore, { activate: false }); });
      expect(getHook().currentSession?.gridSettings).toEqual(sevenEight);
      expect(getHook().currentSession?.gridVersion).toBe(1);
      expect(getHook().needsCloudGridRebase(id)).toBe(false);

      // Single-client BPM edit sends gridBase matching the real cloud row (not local unpersisted 7/8 v1).
      let firstWrite!: Promise<void>;
      act(() => { firstWrite = getHook().setManualCode('setcps(96/60/4)'); });
      await act(async () => {
        await firstWrite;
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(cloud.saveSession).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'setcps(96/60/4)',
          gridSettings: sevenEight,
          gridVersion: 1,
          gridBase: sessionStamp(cloudBefore),
        }),
        'u-1',
      );
      expect(getHook().currentSyncStatus).toBe('synced');

      // Real multi-device divergence on cold reopen must NOT silently rebase onto B's newer body.
      const conflictId = '00000000-0000-4000-8000-000000000024';
      const localStale: Session = {
        ...makeSession({ id: conflictId, code: 'setcps(120/60/4)', updatedAt: 100 }),
        gridSettings: sevenEight,
        gridVersion: 1,
        updatedAt: 101,
      };
      const cloudByB = makeSession({ id: conflictId, title: 'B Edited', code: 'setcps(140/60/4)', updatedAt: 200 });
      storageMocks.getAllSessions.mockResolvedValueOnce([localStale]);
      storageMocks.getCurrentSessionId.mockResolvedValueOnce(conflictId);
      const conflictCloud = {
        saveSession: vi.fn(async () => { throw Object.assign(new Error('Session changed on another device'), { status: 409 }); }),
        deleteSession: vi.fn(async () => undefined),
      };
      const second = await renderUseSessions({ ownerKey: 'user:u-1', syncEnabled: true, cloud: conflictCloud });
      roots.push(second.root);
      await act(async () => { second.getHook().switchTo(conflictId); });
      await act(async () => { await second.getHook().acceptCloudDetail(cloudByB, { activate: false }); });
      let secondWrite!: Promise<void>;
      act(() => { secondWrite = second.getHook().setManualCode('setcps(96/60/4)'); });
      await act(async () => {
        await secondWrite;
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(conflictCloud.saveSession).toHaveBeenCalledWith(
        expect.objectContaining({
          gridBase: sessionStamp(localStale),
        }),
        'u-1',
      );
      expect(second.getHook().currentSyncStatus).toBe('conflict');
    } finally {
      vi.useRealTimers();
    }
  });

  it('isolates equal works and retries the newest grid with the newest code only', async () => {
    const a = makeSession({ id: 'A', code: 'setcps(0.4)' });
    const b = { ...a, id: 'B' };
    storageMocks.getAllSessions.mockResolvedValueOnce([a, b]);
    storageMocks.getCurrentSessionId.mockResolvedValueOnce(a.id);
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const six = { source: 'a'.repeat(64), n: 6, d: 8 };
    const seven = { ...six, n: 7 };
    let release!: () => void;
    storageMocks.putSession.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(undefined); }));
    await act(async () => getHook().setSessionGrid('A', six));
    expect(storageMocks.putSession.mock.calls.at(-1)?.[0]).toMatchObject({ gridSettings: six, code: a.code });
    const version = getHook().currentSession!.gridVersion!;
    await act(async () => getHook().setSessionGrid('A', seven));
    expect(getHook().currentSession!.gridVersion).toBeGreaterThan(version);
    storageMocks.putSession.mockRejectedValueOnce(new Error('quota'));
    await act(async () => { void getHook().setManualCode('setcps(0.5)'); });
    expect(getHook().retryLocalSave).toBeTypeOf('function');
    await act(async () => { getHook().switchTo('B'); });
    await act(async () => { release(); getHook().setSessionGrid('A', null); });
    expect(getHook().retryLocalSave).toBeUndefined();
    expect(getHook().currentSession?.gridSettings).toBeUndefined();
    await act(async () => getHook().setSessionGrid('B', six));
    await act(async () => { getHook().switchTo('A'); });
    expect(getHook().retryLocalSave).toBeTypeOf('function');
    await act(async () => getHook().retryLocalSave?.());
    expect(storageMocks.putSession.mock.calls.at(-1)?.[0]).toMatchObject({ id: 'A', code: 'setcps(0.5)', gridSettings: seven });
    await act(async () => getHook().setSessionGrid('A', null));
    expect(storageMocks.putSession.mock.calls.at(-1)?.[0].gridSettings).toBeNull();
  });

  it('keeps a failed tempo save retryable and ignores superseded completions', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const write = async (value: string) => {
      let pending!: Promise<void>;
      act(() => { pending = getHook().setManualCode(value); });
      await act(async () => { await pending; });
    };
    let fail!: (reason: Error) => void;
    storageMocks.putSession.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await write('setcps(0.4)');
    await write('setcps(0.5)');
    await act(async () => fail(new Error('stale failure')));
    expect(getHook().retryLocalSave).toBeUndefined();
    storageMocks.putSession.mockRejectedValueOnce(new Error('quota'));
    await write('setcps(0.6)');
    expect(getHook().currentSession?.code).toBe('setcps(0.6)');
    expect(getHook().retryLocalSave).toBeTypeOf('function');
    await act(async () => { getHook().retryLocalSave?.(); });
    expect(storageMocks.putSession.mock.calls.at(-1)?.[0].code).toBe('setcps(0.6)');
    expect(getHook().retryLocalSave).toBeUndefined();
  });

  it('debounces manual code edits for two seconds before saving the latest code', async () => {
    vi.useFakeTimers();
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = getHook().setManualCode('s("bd")');
      second = getHook().setManualCode('s("bd sd")');
    });
    await act(async () => {
      await Promise.all([first, second]);
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(cloud.saveSession).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(cloud.saveSession).toHaveBeenCalledTimes(1);
    expect(cloud.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ code: 's("bd sd")' }),
      'u-1',
    );
    vi.useRealTimers();
  });

  it('surfaces manual save status only when the cloud request starts and clears success after two seconds', async () => {
    vi.useFakeTimers();
    let resolveSave!: () => void;
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(() => new Promise<void>((resolve) => {
        resolveSave = resolve;
      })),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    let manualSave!: Promise<void>;
    act(() => {
      manualSave = getHook().setManualCode('s("bd")');
    });
    await act(async () => {
      await manualSave;
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(getHook().currentManualSyncStatus).toBeUndefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getHook().currentManualSyncStatus).toBe('saving');

    await act(async () => {
      resolveSave();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getHook().currentManualSyncStatus).toBe('synced');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(getHook().currentManualSyncStatus).toBe('synced');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getHook().currentManualSyncStatus).toBeUndefined();
    vi.useRealTimers();
  });

  it('keeps a failed manual cloud request visible for retry', async () => {
    vi.useFakeTimers();
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => {
        throw new Error('Cloud save failed');
      }),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    let manualSave!: Promise<void>;
    act(() => {
      manualSave = getHook().setManualCode('s("bd")');
    });
    await act(async () => {
      await manualSave;
      await vi.advanceTimersByTimeAsync(2000);
      await Promise.resolve();
    });

    expect(getHook().currentManualSyncStatus).toBe('retrying');
    vi.useRealTimers();
  });

  it('does not surface a later Agent checkpoint as a manual save', async () => {
    vi.useFakeTimers();
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    let manualSave!: Promise<void>;
    await act(async () => {
      manualSave = getHook().setManualCode('s("bd")');
    });
    await act(async () => {
      await manualSave;
    });
    act(() => {
      getHook().addUserMessage('继续调整');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect(cloud.saveSession).toHaveBeenCalledTimes(1);
    expect(getHook().currentManualSyncStatus).toBeUndefined();
    vi.useRealTimers();
  });

  it('keeps a pending local working copy without reconciling against a cloud list', async () => {
    const local = makeSession({ id: 'shared', code: 'local dirty', updatedAt: 10 });
    storageMocks.getAllSessions.mockResolvedValueOnce([local]);
    syncStorageMocks.readPendingSessionOperations.mockResolvedValueOnce({
      syncIds: new Set(['shared']),
      deleteIds: new Set(),
    });
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };

    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    expect(getHook().currentSession?.code).toBe('');
    expect(getHook().sessions).toContainEqual(local);
    expect(cloud.listSessions).not.toHaveBeenCalled();
  });

  it('keeps the local cache untouched when pending operation markers cannot be read', async () => {
    const local = makeSession({
      id: 'local-unknown',
      code: 'local possibly dirty',
      messages: [{ id: 'user', role: 'user', content: '保留我', timestamp: 1 }],
    });
    storageMocks.getAllSessions.mockResolvedValueOnce([local]);
    syncStorageMocks.readPendingSessionOperations.mockRejectedValueOnce(
      new Error('settings store unavailable'),
    );
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };

    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    expect(getHook().sessions).toEqual([
      expect.objectContaining({ messages: [expect.objectContaining({ isGreeting: true })] }),
      local,
    ]);
    expect(cloud.listSessions).not.toHaveBeenCalled();
    expect(storageMocks.deleteSessionStrict).not.toHaveBeenCalled();
  });

  it('purges a tombstoned local row even when the cloud cannot be listed', async () => {
    const deleted = makeSession({
      id: 'deleted',
      messages: [{ id: 'user', role: 'user', content: '删除我', timestamp: 1 }],
    });
    storageMocks.getAllSessions.mockResolvedValueOnce([deleted]);
    syncStorageMocks.readPendingSessionOperations.mockResolvedValueOnce({
      syncIds: new Set(),
      deleteIds: new Set(['deleted']),
    });
    const cloud = {
      listSessions: vi.fn(async () => { throw new Error('offline'); }),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };

    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    expect(storageMocks.deleteSessionStrict).toHaveBeenCalledWith('deleted', 'user:u-1');
    expect(getHook().sessions.some((item) => item.id === 'deleted')).toBe(false);
  });

  it('does not upload a greeting-only session', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    act(() => getHook().newSession());
    await Promise.resolve();

    expect(getHook().currentSession?.messages).toEqual([
      expect.objectContaining({ isGreeting: true }),
    ]);
    expect(cloud.saveSession).not.toHaveBeenCalled();
  });

  it('does not upload a greeting-only session after it is renamed', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    act(() => {
      getHook().renameSession(getHook().currentId!, '只有标题');
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(cloud.saveSession).not.toHaveBeenCalled();
    expect(syncStorageMocks.markPendingSessionSync).not.toHaveBeenCalled();
  });

  it('checkpoints the latest complete turn without uploading an earlier reasoning snapshot', async () => {
    let releaseFirstSave!: () => void;
    const saveSession = vi.fn<(session: Session) => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        releaseFirstSave = resolve;
      }))
      .mockResolvedValue(undefined);
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession,
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);
    const sessionId = getHook().currentId!;

    act(() => {
      getHook().addUserMessage('来个简单的鼓点', { sessionId });
    });
    act(() => {
      getHook().appendToLastReasoning('先构思四四拍鼓点。', sessionId);
      getHook().addProgress('tool_call', '编排段落…', {
        toolName: 'setCode',
        sessionId,
      });
      getHook().addAssistantMessage(
        '一个简单干净的四四拍鼓点。',
        's("bd sd")',
        sessionId,
        {
          beforeCode: '',
          afterCode: 's("bd sd")',
          playbackStatus: 'played',
        },
      );
    });

    expect(saveSession).not.toHaveBeenCalled();
    let checkpoint!: Promise<void>;
    act(() => {
      checkpoint = getHook().checkpointSession(sessionId);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(saveSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      releaseFirstSave();
      await checkpoint;
    });

    const finalSnapshot = saveSession.mock.calls.at(-1)?.[0];
    const finalMessage = finalSnapshot?.messages.at(-1);
    expect(finalMessage).toMatchObject({
      role: 'assistant',
      content: '一个简单干净的四四拍鼓点。',
      code: 's("bd sd")',
    });
    expect(finalSnapshot?.revisions).toHaveLength(1);
    expect(finalMessage?.revisionId).toBe(finalSnapshot?.revisions?.[0].id);
  });

  it('does not retry one account owner cloud failure after switching to another owner', async () => {
    const saveSession = vi.fn()
      .mockRejectedValueOnce(new Error('account A save failed'))
      .mockResolvedValue(undefined);
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession,
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook, rerender } = await renderUseSessions({
      ownerKey: 'user:account-a',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    act(() => {
      getHook().addUserMessage('A 的私密会话');
    });
    await act(async () => {
      await expect(getHook().flushCloudSaves()).rejects.toThrow('account A save failed');
    });

    await rerender({ ownerKey: 'guest', cloud, syncEnabled: false });
    await rerender({ ownerKey: 'user:account-b', cloud, syncEnabled: true });
    await act(async () => {
      await getHook().flushCloudSaves();
    });

    expect(saveSession).toHaveBeenCalledTimes(1);
    expect(saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ messages: expect.arrayContaining([
        expect.objectContaining({ content: 'A 的私密会话' }),
      ]) }),
      'account-a',
    );
  });

  it('does not resurrect a failed cloud snapshot after deleting its session', async () => {
    const saveSession = vi.fn()
      .mockRejectedValueOnce(new Error('save failed before delete'))
      .mockResolvedValue(undefined);
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession,
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);
    const deletedId = getHook().currentId!;

    act(() => {
      getHook().addUserMessage('删除这段会话');
    });
    await act(async () => {
      await expect(getHook().flushCloudSaves()).rejects.toThrow('save failed before delete');
    });

    act(() => {
      getHook().deleteSession(deletedId);
    });
    await vi.waitFor(() => {
      expect(cloud.deleteSession).toHaveBeenCalledWith(deletedId, 'u-1');
    });
    await act(async () => {
      await getHook().flushCloudSaves();
    });

    expect(saveSession.mock.calls.filter(([session]) => session.id === deletedId)).toHaveLength(1);
  });

  it('notifies after a loaded account session is deleted remotely', async () => {
    const loaded = makeSession({ id: 'loaded', title: '已加载', code: 's("bd")' });
    storageMocks.getAllSessions.mockResolvedValue([loaded]);
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);
    const onCloudDeleted = vi.fn();

    act(() => {
      getHook().deleteSession('loaded', onCloudDeleted);
    });
    await vi.waitFor(() => expect(onCloudDeleted).toHaveBeenCalledOnce());

    expect(cloud.deleteSession).toHaveBeenCalledWith('loaded', 'u-1');
  });

  it('keeps the delete tombstone when strict local deletion fails', async () => {
    storageMocks.deleteSessionStrict.mockRejectedValueOnce(new Error('IDB delete failed'));
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);
    const deletedId = getHook().currentId!;

    act(() => {
      getHook().addUserMessage('先让这个临时会话变成工作副本');
    });
    act(() => {
      getHook().deleteSession(deletedId);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncStorageMocks.markPendingSessionDelete).toHaveBeenCalledWith(
      'user:u-1',
      deletedId,
    );
    expect(cloud.deleteSession).not.toHaveBeenCalled();
    expect(syncStorageMocks.clearPendingSessionDelete).not.toHaveBeenCalled();
  });

  it('lands on history and not on a favorite when the open conversation is deleted', async () => {
    // A favorite is a session too, and the newest one at that — but it is kept
    // on the Favorites page, so the studio must not be dropped into it by a
    // deletion made from the history panel.
    const kept = makeSession({ id: 'kept', title: '收藏的那段', favoritedAt: 30, updatedAt: 30 });
    const inHistory = makeSession({ id: 'in-history', title: '历史里的上一段', updatedAt: 20 });
    const open = makeSession({ id: 'open', title: '正在写的这段', updatedAt: 10 });
    storageMocks.getAllSessions.mockResolvedValue([kept, inHistory, open]);
    storageMocks.getCurrentSessionId.mockResolvedValue('open');

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().deleteSession('open');
    });

    expect(getHook().currentId).toBe('in-history');
  });

  it('opens a fresh session when every conversation left is a favorite', async () => {
    const kept = makeSession({ id: 'kept', favoritedAt: 30, updatedAt: 30 });
    const open = makeSession({ id: 'open', updatedAt: 10 });
    storageMocks.getAllSessions.mockResolvedValue([kept, open]);
    storageMocks.getCurrentSessionId.mockResolvedValue('open');

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().deleteSession('open');
    });

    // Somewhere new, and the collection still holds what was kept.
    expect(getHook().currentId).not.toBe('kept');
    expect(getHook().currentId).not.toBe('open');
    expect(getHook().sessions.map((session) => session.id)).toContain('kept');
  });

  it('stays in a favorite when some other conversation is deleted', async () => {
    const kept = makeSession({ id: 'kept', favoritedAt: 30, updatedAt: 30 });
    const other = makeSession({ id: 'other', updatedAt: 20 });
    storageMocks.getAllSessions.mockResolvedValue([kept, other]);
    storageMocks.getCurrentSessionId.mockResolvedValue('kept');

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().deleteSession('other');
    });

    expect(getHook().currentId).toBe('kept');
    expect(getHook().sessions.map((session) => session.id)).toEqual(['kept']);
  });

  it('waits for imported sessions to be saved to the cloud when sync is enabled', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    await act(async () => {
      await getHook().importSession({
        title: '本机历史',
        code: 's("bd")',
        messages: [{ id: 'msg-1', role: 'user', content: '本地聊天', timestamp: 1 }],
      });
    });

    expect(cloud.saveSession).toHaveBeenCalledWith(expect.objectContaining({
      title: '本机历史',
      messages: [expect.objectContaining({ content: '本地聊天' })],
    }), 'u-1');
  });

  it('stays on the current session when importing without activating', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);
    const currentIdBeforeImport = getHook().currentId;
    storageMocks.putCurrentSessionId.mockClear();

    await act(async () => {
      await getHook().importSession({
        title: '来个简单的鼓点',
        code: 's("bd")',
        messages: [{ id: 'msg-1', role: 'user', content: '来个简单的鼓点', timestamp: 1 }],
      }, { activate: false });
    });

    expect(getHook().currentId).toBe(currentIdBeforeImport);
    expect(storageMocks.putCurrentSessionId).not.toHaveBeenCalled();
    expect(getHook().sessions.map((session) => session.title))
      .toContain('来个简单的鼓点');
    expect(cloud.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ title: '来个简单的鼓点' }),
      'u-1',
    );
  });

  it('keeps a session imported while the account load is still in flight', async () => {
    let resolveLocalSessions!: (sessions: Session[]) => void;
    storageMocks.getAllSessions.mockImplementationOnce(
      () => new Promise<Session[]>((resolve) => { resolveLocalSessions = resolve; }),
    );
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      syncEnabled: true,
      cloud,
      startNewSessionToken: 1,
    });
    roots.push(root);

    await act(async () => {
      await getHook().importSession({
        title: '来个简单的鼓点',
        code: 's("bd")',
        messages: [{ id: 'msg-1', role: 'user', content: '来个简单的鼓点', timestamp: 1 }],
      }, { activate: false });
    });

    // The local load started before the import existed. The in-flight creation
    // guard must keep it when the account's temporary session is installed.
    await act(async () => {
      resolveLocalSessions([]);
    });

    expect(getHook().sessions.map((session) => session.title))
      .toContain('来个简单的鼓点');
    expect(cloud.listSessions).not.toHaveBeenCalled();
  });

  it('keeps the code revisions of an imported session', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const revision = {
      id: 'rev-1',
      beforeCode: '',
      afterCode: 's("bd")',
      playbackStatus: 'played' as const,
      createdAt: 1,
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    await act(async () => {
      await getHook().importSession({
        title: '来个简单的鼓点',
        code: 's("bd")',
        messages: [{ id: 'msg-1', role: 'assistant', content: '好了', code: 's("bd")', revisionId: 'rev-1', timestamp: 1 }],
        revisions: [revision],
      });
    });

    expect(getHook().currentSession?.revisions).toEqual([revision]);
    expect(cloud.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ revisions: [revision] }),
      'u-1',
    );
  });

  it('keeps an imported session locally and retries when the cloud save fails', async () => {
    const cloudError = new Error('Cloud save failed');
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => { throw cloudError; }),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    await act(async () => {
      await expect(getHook().importSession({
        title: '本机历史',
        code: 's("bd")',
        messages: [{ id: 'msg-1', role: 'user', content: '本地聊天', timestamp: 1 }],
      })).resolves.toBeUndefined();
    });

    expect(getHook().currentSession).toMatchObject({
      title: '本机历史',
      code: 's("bd")',
    });
    expect(getHook().currentSyncStatus).toBe('retrying');
  });

  it('propagates an awaited cloud failure so guest import can retain its source', async () => {
    const cloudError = new Error('Cloud save failed');
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => { throw cloudError; }),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    const imported = {
      id: '00000000-0000-4000-8000-000000000011',
      title: '本机历史',
      code: 's("bd")',
      messages: [{ id: 'msg-1', role: 'user' as const, content: '本地聊天', timestamp: 1 }],
    };

    await act(async () => {
      await expect(getHook().importSession(imported, {
        activate: false,
        awaitCloud: true,
      })).rejects.toBe(cloudError);
    });

    expect(getHook().sessions).toContainEqual(expect.objectContaining(imported));
    expect(cloud.saveSession).toHaveBeenCalledWith(expect.objectContaining({ id: imported.id }), 'u-1');
  });

  it('rejects an awaited import when cloud sync is unavailable', async () => {
    const { root, getHook } = await renderUseSessions({ syncEnabled: false });
    roots.push(root);

    await act(async () => {
      await expect(getHook().importSession({
        id: '00000000-0000-4000-8000-000000000012',
        title: '本机历史',
        code: 's("bd")',
        messages: [{ id: 'msg-1', role: 'user', content: '本地聊天', timestamp: 1 }],
      }, { activate: false, awaitCloud: true })).rejects.toThrow('cloud sync');
    });
  });

  it('rejects an awaited import after the cloud sync has been disposed', async () => {
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);
    const importSession = getHook().importSession;
    act(() => root.unmount());
    roots.splice(roots.indexOf(root), 1);

    await expect(importSession({
      id: '00000000-0000-4000-8000-000000000013',
      title: '本机历史',
      code: 's("bd")',
      messages: [{ id: 'msg-1', role: 'user', content: '本地聊天', timestamp: 1 }],
    }, { activate: false, awaitCloud: true })).rejects.toThrow('cloud sync');
  });

  it('newSession resets the title when reusing an empty current session', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().addUserMessage('来段普通的鼓点');
    });
    const firstMessageId = getHook().currentSession?.messages.find((m) => m.role === 'user')?.id;
    expect(firstMessageId).toBeTruthy();

    act(() => {
      getHook().truncate(firstMessageId!);
    });
    expect(getHook().currentSession?.messages).toHaveLength(1);
    expect(getHook().currentSession?.title).toBe('来段普通的鼓点');

    act(() => {
      getHook().newSession();
    });

    expect(getHook().currentSession?.title).toBe(t('newSessionTitle'));
  });

  it('renameSession straightens a name, ignores blank ones, and holds the shared limit', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const sessionId = getHook().currentId!;

    act(() => {
      getHook().renameSession(sessionId, '  周末广告配乐  ');
    });
    expect(getHook().currentSession?.title).toBe('周末广告配乐');

    // A name pasted out of a document arrives with its line breaks; a title is
    // one line.
    act(() => {
      getHook().renameSession(sessionId, ' 周末\n 广告   配乐 ');
    });
    expect(getHook().currentSession?.title).toBe('周末 广告 配乐');

    act(() => {
      getHook().renameSession(sessionId, '   ');
    });
    expect(getHook().currentSession?.title).toBe('周末 广告 配乐');

    // Over the limit: 59 characters and the ellipsis that says so, 60 in all —
    // the same count an untruncated title is allowed.
    act(() => {
      getHook().renameSession(sessionId, '一'.repeat(61));
    });
    expect(getHook().currentSession?.title).toBe(`${'一'.repeat(59)}…`);

    // Renaming again with what is already stored appends no second ellipsis.
    const settled = getHook().currentSession!.title;
    act(() => {
      getHook().renameSession(sessionId, settled);
    });
    expect(getHook().currentSession?.title).toBe(settled);
  });

  it('seeds a fresh session with exactly one greeting message', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    const messages = getHook().currentSession?.messages ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('assistant');
    expect(messages[0].isGreeting).toBe(true);
    expect(storageMocks.putSession).toHaveBeenCalledTimes(1);
  });

  it('restores the latest stored session on startup instead of creating a new one', async () => {
    const stored = makeSession({
      id: 'stored-latest',
      title: '今天心情有点好',
      messages: [{ id: 'msg-1', role: 'user', content: '今天心情有点好', timestamp: 1 }],
      code: 'stack(s("bd"))',
      createdAt: 1,
      updatedAt: 10,
    });
    storageMocks.getAllSessions.mockResolvedValue([stored]);

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    expect(getHook().currentId).toBe('stored-latest');
    expect(getHook().sessions).toEqual([stored]);
    expect(storageMocks.putSession).not.toHaveBeenCalled();
  });

  it('restores the persisted current session on startup even when it is not the newest session', async () => {
    const emptyNewer = makeSession({
      id: 'stored-empty-newer',
      messages: [{ id: 'greeting-1', role: 'assistant', content: '你好', timestamp: 2, isGreeting: true }],
      createdAt: 2,
      updatedAt: 20,
    });
    const selectedOlder = makeSession({
      id: 'selected-older',
      title: '今天心情有点好',
      messages: [{ id: 'msg-1', role: 'user', content: '今天心情有点好', timestamp: 1 }],
      createdAt: 1,
      updatedAt: 10,
    });
    storageMocks.getAllSessions.mockResolvedValue([emptyNewer, selectedOlder]);
    storageMocks.getCurrentSessionId.mockResolvedValue('selected-older');

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    expect(getHook().currentId).toBe('selected-older');
    expect(getHook().currentSession).toEqual(selectedOlder);
  });

  it('loads and migrates stored sessions before reading the current-session pointer', async () => {
    storageMocks.getAllSessions.mockResolvedValue([
      makeSession({ id: '00000000-0000-4000-8000-000000000001' }),
    ]);
    storageMocks.getCurrentSessionId.mockResolvedValue(
      '00000000-0000-4000-8000-000000000001',
    );

    const { root } = await renderUseSessions({ ownerKey: 'guest' });
    roots.push(root);

    expect(storageMocks.getAllSessions.mock.invocationCallOrder[0]).toBeLessThan(
      storageMocks.getCurrentSessionId.mock.invocationCallOrder[0],
    );
  });

  it('reuses a stored greeting-only session on startup instead of stacking another empty one', async () => {
    const storedEmpty = makeSession({
      id: 'stored-empty',
      messages: [{ id: 'greeting-1', role: 'assistant', content: '你好', timestamp: 1, isGreeting: true }],
      createdAt: 1,
      updatedAt: 10,
    });
    storageMocks.getAllSessions.mockResolvedValue([storedEmpty]);

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    expect(getHook().currentId).toBe('stored-empty');
    expect(getHook().sessions).toHaveLength(1);
    expect(getHook().currentSession).toEqual(storedEmpty);
    expect(storageMocks.putSession).not.toHaveBeenCalled();
  });

  it('newSession reuses a session that only contains a greeting, instead of stacking a new one', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    const initialId = getHook().currentId;
    const initialCount = getHook().sessions.length;

    act(() => {
      getHook().newSession();
    });

    expect(getHook().sessions.length).toBe(initialCount);
    expect(getHook().currentId).toBe(initialId);
  });

  it('setSuggestions stores items with the code they were generated for and persists', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().setCurrentCode('stack(s("bd"))');
    });
    storageMocks.putSession.mockClear();

    act(() => {
      getHook().setSuggestions(['加入贝斯', '让鼓点更密'], 'stack(s("bd"))');
    });
    act(() => {
      getHook().setSuggestions(['加入贝斯', '让鼓点更密'], 'stack(s("bd"))');
    });

    expect(getHook().currentSession?.suggestions).toEqual({
      forCode: 'stack(s("bd"))',
      items: ['加入贝斯', '让鼓点更密'],
    });
    expect(storageMocks.putSession).toHaveBeenCalledTimes(1);
  });

  it('collapses a streamed turn into one local write per window, not one per delta', async () => {
    // The crash this guards: one IndexedDB transaction per streamed token, each
    // carrying a full clone of a session that grows with the very text
    // producing it, until the renderer runs out of memory on a long answer.
    vi.useFakeTimers();
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const sessionId = getHook().currentId!;
    storageMocks.putSession.mockClear();

    const deltas = Array.from({ length: 40 }, (_, index) => `delta-${index}`);
    act(() => {
      for (const delta of deltas) getHook().appendToLastReasoning(delta, sessionId);
    });

    // Leading edge only: the turn is on disk from its first token, and the 39
    // deltas behind it are holding one scheduled write between them.
    expect(storageMocks.putSession).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(storageMocks.putSession).toHaveBeenCalledTimes(2);
    const written = storageMocks.putSession.mock.lastCall?.[0] as Session | undefined;
    expect(written?.messages.at(-1)?.content).toBe(deltas.join(''));

    // What the reader sees never lagged the store — only the writes did.
    expect(getHook().currentSession?.messages.at(-1)?.content).toBe(deltas.join(''));
  });

  it('lets the committed reply overtake the write a stream had scheduled', async () => {
    vi.useFakeTimers();
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const sessionId = getHook().currentId!;
    storageMocks.putSession.mockClear();

    act(() => {
      getHook().appendToLastReasoning('构思', sessionId);
      getHook().appendToLastReasoning('中', sessionId);
    });
    act(() => {
      getHook().addAssistantMessage('好了', 'note("c3")', sessionId);
    });

    // The leading streamed write plus the reply's own — and the scheduled
    // snapshot in between is dropped rather than landing on top of the reply.
    expect(storageMocks.putSession).toHaveBeenCalledTimes(2);
    const afterReply = storageMocks.putSession.mock.lastCall?.[0] as Session | undefined;
    expect(afterReply?.messages.at(-1)?.content).toBe('好了');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(storageMocks.putSession).toHaveBeenCalledTimes(2);
  });

  it('persists choice input mode with the successful assistant message', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    storageMocks.putSession.mockClear();

    act(() => {
      getHook().addAssistantMessage('请选择下一步', 'note("c3")', undefined, undefined, 'choice');
    });

    expect(getHook().currentSession?.inputMode).toBe('choice');
    expect(getHook().currentSession?.messages.at(-1)?.inputMode).toBe('choice');
    expect(storageMocks.putSession).toHaveBeenCalledTimes(1);
  });

  it('persists the selected session id when switching sessions', async () => {
    const emptyNewer = makeSession({
      id: 'stored-empty-newer',
      messages: [{ id: 'greeting-1', role: 'assistant', content: '你好', timestamp: 2, isGreeting: true }],
      createdAt: 2,
      updatedAt: 20,
    });
    const target = makeSession({
      id: 'target-session',
      title: '今天心情有点好',
      messages: [{ id: 'msg-1', role: 'user', content: '今天心情有点好', timestamp: 1 }],
      createdAt: 1,
      updatedAt: 10,
    });
    storageMocks.getAllSessions.mockResolvedValue([emptyNewer, target]);

    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().switchTo('target-session');
    });

    expect(getHook().currentId).toBe('target-session');
    expect(storageMocks.putCurrentSessionId).toHaveBeenCalledWith('target-session', 'guest');
  });

  it('exposes whether session storage is persistent after opening the database', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    expect(storageMocks.isSessionStoragePersistent).toHaveBeenCalledTimes(1);
    expect(getHook().isPersistent).toBe(true);
  });

  it('creates, updates, and conflict-branches imported oddeNova skill sessions', async () => {
    const payload: OddeNovaImportPayload = {
      protocolVersion: 1,
      source: 'oddenova-strudel-skill',
      projectId: 'project-1',
      title: 'Imported beat',
      code: 'setcps(0.4)\nstack(s("bd"))',
      messages: [
        { role: 'user', content: 'Make a beat' },
        { role: 'assistant', content: 'Here is a beat' },
      ],
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    let outcome: string | undefined;
    await act(async () => {
      outcome = await getHook().importOddeNovaSession(payload);
    });
    expect(outcome).toBe('created');
    expect(getHook().currentSession?.externalSource).toMatchObject({
      type: 'oddenova-strudel-skill', projectId: 'project-1',
    });
    expect(getHook().currentSession?.messages.map(({ role, content }) => ({ role, content }))).toEqual(payload.messages);

    await act(async () => {
      outcome = await getHook().importOddeNovaSession({
        ...payload,
        code: 'setcps(0.5)\nstack(s("bd"))',
      });
    });
    expect(outcome).toBe('updated');
    expect(getHook().sessions.filter((session) => session.externalSource?.projectId === 'project-1'))
      .toHaveLength(1);

    act(() => getHook().setCurrentCode('website edit'));
    storageMocks.putImportedSessionBranch.mockClear();
    await act(async () => {
      outcome = await getHook().importOddeNovaSession({ ...payload, code: 'codex update' });
    });
    expect(outcome).toBe('branched');
    expect(getHook().sessions).toHaveLength(3);
    expect(getHook().sessions.filter((session) => session.externalSource?.projectId === 'project-1'))
      .toHaveLength(1);

    expect(storageMocks.putImportedSessionBranch).toHaveBeenCalledTimes(1);
    const [detached, persistedBranch] = storageMocks.putImportedSessionBranch.mock.calls[0] as [Session, Session];
    expect(detached).toMatchObject({ code: 'website edit', externalSource: undefined });
    expect(persistedBranch).toMatchObject({ code: 'codex update' });
    expect(persistedBranch.externalSource).toMatchObject({
      type: 'oddenova-strudel-skill', projectId: 'project-1',
    });

    const branchId = getHook().currentSession?.id;
    const sessionCount = getHook().sessions.length;
    await act(async () => {
      outcome = await getHook().importOddeNovaSession({ ...payload, code: 'codex update' });
    });
    expect(outcome).toBe('updated');
    expect(getHook().currentSession?.id).toBe(branchId);
    expect(getHook().sessions).toHaveLength(sessionCount);
  });

  it('applies cumulative v2 history once and rejects inconsistent versions', async () => {
    const snapshot = (revision: number): OddeNovaBridgeSnapshot => ({
      protocolVersion: 2,
      source: 'oddenova-strudel-skill',
      projectId: 'bridge-project',
      revision,
      title: 'Bridge piece',
      code: `stack(s("bd*${revision}"))`,
      messages: Array.from({ length: revision * 2 }, (_, index) => ({
        id: `message-${index + 1}`,
        role: index % 2 === 0 ? 'user' as const : 'assistant' as const,
        content: `${index % 2 === 0 ? 'request' : 'summary'} ${Math.floor(index / 2) + 1}`,
        receivedAt: 1_000 + index,
      })),
      locale: 'en',
      contentHash: `hash-${revision}`,
    });
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    for (let revision = 1; revision <= 3; revision += 1) {
      await act(async () => {
        await getHook().importOddeNovaBridgeSnapshot(snapshot(revision));
      });
    }
    const importedId = getHook().currentId!;
    expect(getHook().currentSession?.messages).toHaveLength(6);
    expect(getHook().currentSession?.messages.map((message) => message.id))
      .toEqual(snapshot(3).messages.map((message) => message.id));
    expect(getHook().currentSession?.externalSource).toMatchObject({
      protocolVersion: 2,
      revision: 3,
      bridgeContentHash: 'hash-3',
    });

    let repeated;
    await act(async () => {
      repeated = await getHook().importOddeNovaBridgeSnapshot(snapshot(3));
    });
    expect(repeated).toEqual({ outcome: 'unchanged', sessionId: importedId });
    expect(storageMocks.putImportedSession).toHaveBeenCalledTimes(3);

    await act(async () => {
      await expect(getHook().importOddeNovaBridgeSnapshot({ ...snapshot(3), contentHash: 'different' }))
        .rejects.toThrow('same bridge revision');
      await expect(getHook().importOddeNovaBridgeSnapshot({
        ...snapshot(4),
        messages: snapshot(4).messages.slice(2),
      })).rejects.toThrow('shortens or changes');
    });
    expect(getHook().currentSession?.messages).toHaveLength(6);
  });

  it('preserves an active editor draft in a v2 branch and updates that branch next', async () => {
    const first: OddeNovaBridgeSnapshot = {
      protocolVersion: 2,
      source: 'oddenova-strudel-skill',
      projectId: 'draft-project',
      revision: 1,
      title: 'Draft piece',
      code: 'stack(s("bd"))',
      messages: [
        { id: 'm1', role: 'user', content: 'make it', receivedAt: 1 },
        { id: 'm2', role: 'assistant', content: 'made it', receivedAt: 2 },
      ],
      contentHash: 'h1',
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => { await getHook().importOddeNovaBridgeSnapshot(first); });
    const originalId = getHook().currentId!;
    const second: OddeNovaBridgeSnapshot = {
      ...first,
      revision: 2,
      code: 'stack(s("sd"))',
      messages: [...first.messages, { id: 'm3', role: 'user', content: 'change it', receivedAt: 3 }],
      contentHash: 'h2',
    };
    let result;
    await act(async () => {
      result = await getHook().importOddeNovaBridgeSnapshot(second, { sessionId: originalId, code: 'website draft' });
    });
    expect(result).toMatchObject({ outcome: 'branched' });
    expect(getHook().sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: originalId, code: 'website draft', externalSource: undefined }),
      expect.objectContaining({ code: second.code, externalSource: expect.objectContaining({ revision: 2 }) }),
    ]));

    const branchId = getHook().currentId!;
    await act(async () => {
      result = await getHook().importOddeNovaBridgeSnapshot({
        ...second,
        revision: 3,
        code: 'stack(s("hh"))',
        messages: [...second.messages, { id: 'm4', role: 'assistant', content: 'changed', receivedAt: 4 }],
        contentHash: 'h3',
      });
    });
    expect(result).toEqual({ outcome: 'updated', sessionId: branchId });
    expect(getHook().currentId).toBe(branchId);
  });

  it('merges v3 snapshots into the bound session without branching and preserves rich message fields', async () => {
    const first = {
      protocolVersion: 3 as const, source: 'oddenova-strudel-skill' as const,
      projectId: 'v3-project', baseUrl: 'https://www.oddenova.com', revision: 1, skillRevision: 1, bindingId: 'binding-1',
      title: 'V3 piece', code: 'skill one',
      messages: [
        { id: 'skill:turn-1:0', role: 'user' as const, content: 'make it', createdAt: 1, order: 1, updatedRevision: 1 },
        { id: 'skill:turn-1:1', role: 'assistant' as const, content: 'made it', createdAt: 2, order: 2, updatedRevision: 1 },
      ],
      contentHash: 'v3-h1',
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => { await getHook().importOddeNovaBridgeSnapshot(first); });
    const sessionId = getHook().currentId!;
    act(() => getHook().addAssistantMessage('local rich reply', 'local code', sessionId, { beforeCode: 'a', afterCode: 'b', playbackStatus: 'played' }));
    const local = getHook().currentSession!.messages.at(-1)!;
    const second = {
      ...first, revision: 3, skillRevision: 3, title: 'Skill wins', code: 'skill two', contentHash: 'v3-h3',
      messages: [
        ...first.messages,
        { id: local.id, role: 'assistant' as const, content: local.content, createdAt: local.timestamp, order: 3, updatedRevision: 2 },
        { id: 'skill:turn-2:0', role: 'user' as const, content: 'change it', createdAt: 4, order: 4, updatedRevision: 3 },
      ],
    };
    let result;
    await act(async () => {
      result = await getHook().importOddeNovaBridgeSnapshot(second, { sessionId, code: 'unsent page draft' });
    });
    expect(result).toMatchObject({ outcome: 'updated', sessionId, codeChanged: true, skillRevision: 3 });
    expect(getHook().sessions.filter((session) => session.externalSource?.projectId === 'v3-project')).toHaveLength(1);
    expect(getHook().currentSession).toMatchObject({ id: sessionId, title: 'Skill wins', code: 'skill two' });
    expect(getHook().currentSession!.messages.find((message) => message.id === local.id)).toMatchObject({
      code: 'local code', revisionId: local.revisionId,
    });
    await act(async () => {
      await getHook().importOddeNovaBridgeSnapshot({ ...second, bindingId: 'binding-2' });
    });
    expect(getHook().currentSession?.externalSource?.bindingId).toBe('binding-2');
  });

  it('keeps a pending local message that the imported v3 snapshot does not contain', async () => {
    const first = {
      protocolVersion: 3 as const, source: 'oddenova-strudel-skill' as const,
      projectId: 'delta-project', baseUrl: 'https://www.oddenova.com', revision: 1, skillRevision: 1, bindingId: 'binding-1',
      title: 'Delta piece', code: 'skill one',
      messages: [
        { id: 'm1', role: 'user' as const, content: 'make it', createdAt: 1, order: 1, updatedRevision: 1 },
      ],
      contentHash: 'delta-h1',
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => { await getHook().importOddeNovaBridgeSnapshot(first); });
    const sessionId = getHook().currentId!;
    act(() => getHook().addAssistantMessage('fresh answer', 'note("fresh")', sessionId, { beforeCode: 'a', afterCode: 'b', playbackStatus: 'played' }));
    const local = getHook().currentSession!.messages.at(-1)!;
    const second = {
      ...first, revision: 2, skillRevision: 2, contentHash: 'delta-h2',
      messages: [...first.messages, { id: 'skill:t2:0', role: 'assistant' as const, content: 'skill answer', createdAt: 5, order: 2, updatedRevision: 2 }],
    };
    let result;
    await act(async () => {
      result = await getHook().importOddeNovaBridgeSnapshot(second, undefined, undefined, {
        pendingMessageDelta: {
          capturedLocalSequence: 3,
          upsertMessages: [{ id: local.id, role: local.role as 'assistant', content: local.content, createdAt: local.timestamp }],
          deleteMessageIds: [],
        },
      });
    });
    expect(result).toMatchObject({ outcome: 'updated', sessionId, hasPendingLocalMessages: true });
    const stored = getHook().currentSession!;
    expect(stored.messages.map(({ id }) => id)).toEqual(['m1', local.id, 'skill:t2:0']);
    expect(stored.messages.find((message) => message.id === local.id)).toMatchObject({
      content: 'fresh answer', code: 'note("fresh")', revisionId: local.revisionId,
    });
    expect(stored.revisions?.map((revision) => revision.id)).toEqual([local.revisionId]);
  });

  it('keeps a message completed while a v3 import is persisting', async () => {
    const first = {
      protocolVersion: 3 as const, source: 'oddenova-strudel-skill' as const,
      projectId: 'late-import-project', baseUrl: 'https://www.oddenova.com',
      revision: 1, skillRevision: 1, bindingId: 'binding-1',
      title: 'Late piece', code: 'old code',
      messages: [{ id: 'm1', role: 'user' as const, content: 'make it', createdAt: 1, order: 1, updatedRevision: 1 }],
      contentHash: 'late-h1',
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => { await getHook().importOddeNovaBridgeSnapshot(first); });
    const sessionId = getHook().currentId!;
    const second = { ...first, revision: 2, skillRevision: 2, code: 'skill code', contentHash: 'late-h2' };
    let releaseCommit!: () => void;
    storageMocks.commitBridgeSessionState.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      releaseCommit = () => resolve(undefined);
    }));

    let importing!: Promise<unknown>;
    act(() => {
      importing = getHook().importOddeNovaBridgeSnapshot(second, undefined, {
        ownerKey: 'guest', projectId: first.projectId, baseUrl: first.baseUrl,
        bindingId: first.bindingId, sessionId,
      }, { checkpointExpectation: 'update' });
    });
    await vi.waitFor(() => expect(releaseCommit).toBeDefined());
    act(() => getHook().addAssistantMessage('completed during import', 'note("late")', sessionId));

    let result: unknown;
    await act(async () => {
      releaseCommit();
      result = await importing;
    });
    expect(result).toMatchObject({ hasPendingLocalMessages: true });
    expect(getHook().currentSession?.messages.some((message) => message.content === 'completed during import')).toBe(true);
    expect(storageMocks.commitBridgeSessionState).toHaveBeenLastCalledWith(expect.objectContaining({
      session: expect.objectContaining({
        messages: expect.arrayContaining([expect.objectContaining({ content: 'completed during import' })]),
      }),
    }));
  });

  it('applies a pending delete and does not resurrect canonical tombstones without a delta', async () => {
    const first = {
      protocolVersion: 3 as const, source: 'oddenova-strudel-skill' as const,
      projectId: 'tombstone-project', baseUrl: 'https://www.oddenova.com', revision: 1, skillRevision: 1, bindingId: 'binding-1',
      title: 'Tombstone piece', code: 'skill one',
      messages: [
        { id: 'm1', role: 'user' as const, content: 'make it', createdAt: 1, order: 1, updatedRevision: 1 },
        { id: 'm2', role: 'assistant' as const, content: 'answer', createdAt: 2, order: 2, updatedRevision: 1 },
      ],
      contentHash: 'tomb-h1',
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => { await getHook().importOddeNovaBridgeSnapshot(first); });
    const second = {
      ...first, revision: 2, skillRevision: 2, contentHash: 'tomb-h2',
      messages: [{ id: 'm1', role: 'user' as const, content: 'make it', createdAt: 1, order: 1, updatedRevision: 2 }],
    };
    let result;
    await act(async () => {
      result = await getHook().importOddeNovaBridgeSnapshot(second, undefined, undefined, {
        pendingMessageDelta: {
          capturedLocalSequence: 4,
          upsertMessages: [],
          deleteMessageIds: ['m2'],
        },
      });
    });
    expect(result).toMatchObject({ outcome: 'updated' });
    expect(result).not.toHaveProperty('hasPendingLocalMessages');
    expect(getHook().currentSession!.messages.map(({ id }) => id)).toEqual(['m1']);

    // Without a pending delta the canonical tombstone must stay deleted.
    await act(async () => {
      result = await getHook().importOddeNovaBridgeSnapshot({ ...second, revision: 3, skillRevision: 3, contentHash: 'tomb-h3' });
    });
    expect(result).toMatchObject({ outcome: 'updated' });
    expect(result).not.toHaveProperty('hasPendingLocalMessages');
    expect(getHook().currentSession!.messages.map(({ id }) => id)).toEqual(['m1']);
  });

  it('updates the explicitly bound v3 session instead of the first project row', async () => {
    const baseUrl = 'https://www.oddenova.com/studio';
    const other = makeSession({
      id: 'other-session',
      code: 'other code',
      externalSource: {
        type: 'oddenova-strudel-skill', projectId: 'other-project', importedContentHash: 'other',
        protocolVersion: 3, baseUrl, revision: 4, skillRevision: 4, bridgeContentHash: 'other-hash',
      },
    });
    const target = makeSession({
      id: 'target-session',
      code: 'old target code',
      externalSource: {
        type: 'oddenova-strudel-skill', projectId: 'bound-project', importedContentHash: 'target',
        protocolVersion: 3, baseUrl, revision: 1, skillRevision: 1, bindingId: 'binding-1', bridgeContentHash: 'old-hash',
      },
    });
    storageMocks.getAllSessions.mockResolvedValue([other, target]);
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    await act(async () => {
      await getHook().importOddeNovaBridgeSnapshot({
        protocolVersion: 3,
        source: 'oddenova-strudel-skill',
        projectId: 'bound-project',
        baseUrl,
        bindingId: 'binding-1',
        revision: 2,
        skillRevision: 2,
        title: 'Bound target',
        code: 'new target code',
        messages: [],
        contentHash: 'new-hash',
      }, undefined, {
        ownerKey: 'guest', projectId: 'bound-project', baseUrl, bindingId: 'binding-1', sessionId: target.id,
      }, {
        checkpointExpectation: 'update',
      });
    });

    expect(getHook().sessions.find((session) => session.id === other.id)?.code).toBe('other code');
    expect(getHook().sessions.find((session) => session.id === target.id)).toMatchObject({ code: 'new target code', title: 'Bound target' });
    expect(storageMocks.commitBridgeSessionState).toHaveBeenCalledWith(expect.objectContaining({
      ownerKey: 'guest',
      session: expect.objectContaining({ id: target.id, code: 'new target code' }),
      checkpoint: expect.objectContaining({ sessionId: target.id, bindingId: 'binding-1' }),
    }));
  });

  it('re-imports a long-titled skill session as an update, not a branch', async () => {
    /* The stored title is cut to the shared limit; the import hash has to be
       taken over that same string. Hashing the name as it arrived would make the
       very next identical import mismatch the row it created, read as an edit
       nobody made, and branch. */
    const payload: OddeNovaImportPayload = {
      protocolVersion: 1,
      source: 'oddenova-strudel-skill',
      projectId: 'long-title-project',
      title: `深夜末班地铁车厢里的环境音草稿${'字'.repeat(120)}`,
      code: 'stack(s("bd"))',
      messages: [{ role: 'user', content: 'Make it' }],
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    let outcome: string | undefined;
    await act(async () => {
      outcome = await getHook().importOddeNovaSession(payload);
    });
    expect(outcome).toBe('created');
    const importedId = getHook().currentId;
    expect(sessionTitleLength(getHook().currentSession!.title)).toBe(SESSION_TITLE_LIMIT);

    await act(async () => {
      outcome = await getHook().importOddeNovaSession(payload);
    });
    expect(outcome).toBe('updated');
    expect(getHook().currentId).toBe(importedId);
    expect(getHook().sessions.filter((session) => session.externalSource?.projectId === 'long-title-project'))
      .toHaveLength(1);
  });

  it('keeps the branch suffix when the name it is added to is already at the limit', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const sessionId = getHook().currentId!;
    act(() => {
      getHook().renameSession(sessionId, '字'.repeat(90));
    });
    const firstMessageId = getHook().currentSession!.messages[0]!.id;

    act(() => getHook().branchFromMessage(firstMessageId));

    const branched = getHook().currentSession!.title;
    expect(branched.endsWith(t('branchSuffix'))).toBe(true);
    expect(sessionTitleLength(branched)).toBe(SESSION_TITLE_LIMIT);
  });

  it('cloud-saves oddeNova skill creates, updates, and both sides of a conflict branch', async () => {
    const payload: OddeNovaImportPayload = {
      protocolVersion: 1,
      source: 'oddenova-strudel-skill',
      projectId: 'cloud-project',
      title: 'Cloud imported beat',
      code: 'stack(s("bd"))',
      messages: [{ role: 'user', content: 'Make a cloud beat' }],
    };
    const cloud = {
      listSessions: vi.fn(async () => []),
      saveSession: vi.fn(async () => undefined),
      deleteSession: vi.fn(async () => undefined),
    };
    const { root, getHook } = await renderUseSessions({
      ownerKey: 'user:u-1',
      cloud,
      syncEnabled: true,
    });
    roots.push(root);

    await act(async () => {
      await getHook().importOddeNovaSession(payload);
    });
    const importedId = getHook().currentId!;
    expect(cloud.saveSession).toHaveBeenLastCalledWith(expect.objectContaining({
      id: importedId,
      code: payload.code,
      externalSource: expect.objectContaining({ projectId: 'cloud-project' }),
    }), 'u-1');

    await act(async () => {
      await getHook().importOddeNovaSession({ ...payload, code: 'stack(s("sd"))' });
    });
    expect(cloud.saveSession).toHaveBeenLastCalledWith(expect.objectContaining({
      id: importedId,
      code: 'stack(s("sd"))',
      externalSource: expect.objectContaining({ projectId: 'cloud-project' }),
    }), 'u-1');

    act(() => getHook().setCurrentCode('website edit'));
    cloud.saveSession.mockClear();
    await act(async () => {
      await getHook().importOddeNovaSession({ ...payload, code: 'stack(s("hh"))' });
    });

    expect(cloud.saveSession).toHaveBeenCalledTimes(2);
    expect(cloud.saveSession).toHaveBeenCalledWith(expect.objectContaining({
      id: importedId,
      code: 'website edit',
      externalSource: undefined,
    }), 'u-1');
    expect(cloud.saveSession).toHaveBeenCalledWith(expect.objectContaining({
      code: 'stack(s("hh"))',
      externalSource: expect.objectContaining({ projectId: 'cloud-project' }),
    }), 'u-1');
  });

  it.each(['detached', 'branch'] as const)(
    'keeps local branch state and schedules retry when the %s cloud save fails',
    async (failedSide) => {
      const payload: OddeNovaImportPayload = {
        protocolVersion: 1,
        source: 'oddenova-strudel-skill',
        projectId: `partial-${failedSide}`,
        title: 'Partial cloud branch',
        code: 'stack(s("bd"))',
        messages: [{ role: 'user', content: 'Make a beat' }],
      };
      const cloud = {
        listSessions: vi.fn(async () => []),
        saveSession: vi.fn<(_session: Session, _expectedUserId?: string) => Promise<void>>(
          async () => undefined,
        ),
        deleteSession: vi.fn(async () => undefined),
      };
      const { root, getHook } = await renderUseSessions({
        ownerKey: 'user:u-1',
        cloud,
        syncEnabled: true,
      });
      roots.push(root);

      await act(async () => {
        await getHook().importOddeNovaSession(payload);
      });
      act(() => getHook().setCurrentCode('website edit'));
      await act(async () => {
        await getHook().flushCloudSaves();
      });

      let releaseOther!: () => void;
      cloud.saveSession.mockImplementation((session) => {
        const side = session.externalSource ? 'branch' : 'detached';
        if (side === failedSide) {
          return Promise.reject(new Error(`${failedSide} cloud save failed`));
        }
        return new Promise<void>((resolve) => {
          releaseOther = resolve;
        });
      });
      cloud.saveSession.mockClear();

      let settled = false;
      let importPromise!: Promise<string>;
      await act(async () => {
        importPromise = getHook().importOddeNovaSession({
          ...payload,
          code: 'stack(s("hh"))',
        });
        void importPromise.then(
          () => { settled = true; },
          () => { settled = true; },
        );
        await Promise.resolve();
      });

      expect(cloud.saveSession).toHaveBeenCalledTimes(2);
      expect(settled).toBe(false);
      expect(getHook().currentSession).toMatchObject({
        code: 'stack(s("hh"))',
        externalSource: expect.objectContaining({ projectId: payload.projectId }),
      });

      await act(async () => {
        releaseOther();
        await expect(importPromise).resolves.toBe('branched');
      });
      expect(getHook().sessions).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'website edit', externalSource: undefined }),
        expect.objectContaining({
          code: 'stack(s("hh"))',
          externalSource: expect.objectContaining({ projectId: payload.projectId }),
        }),
      ]));
    },
  );

  it('rejects a failed imported-session create without changing React state', async () => {
    const payload: OddeNovaImportPayload = {
      protocolVersion: 1,
      source: 'oddenova-strudel-skill',
      projectId: 'create-failure',
      title: 'Imported beat',
      code: 'stack(s("bd"))',
      messages: [{ role: 'user', content: 'Make a beat' }],
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const previousSessions = getHook().sessions;
    const previousCurrentId = getHook().currentId;
    storageMocks.putImportedSession.mockRejectedValueOnce(new Error('create failed'));

    await act(async () => {
      await expect(getHook().importOddeNovaSession(payload)).rejects.toThrow('create failed');
    });

    expect(getHook().sessions).toBe(previousSessions);
    expect(getHook().currentId).toBe(previousCurrentId);
  });

  it('rejects a failed imported-session update without changing React state', async () => {
    const payload: OddeNovaImportPayload = {
      protocolVersion: 1,
      source: 'oddenova-strudel-skill',
      projectId: 'update-failure',
      title: 'Imported beat',
      code: 'stack(s("bd"))',
      messages: [{ role: 'user', content: 'Make a beat' }],
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => {
      await getHook().importOddeNovaSession(payload);
    });
    const previousSessions = getHook().sessions;
    const previousCurrentId = getHook().currentId;
    storageMocks.putImportedSession.mockRejectedValueOnce(new Error('update failed'));

    await act(async () => {
      await expect(getHook().importOddeNovaSession({ ...payload, code: 'stack(s("sd"))' }))
        .rejects.toThrow('update failed');
    });

    expect(getHook().sessions).toBe(previousSessions);
    expect(getHook().currentId).toBe(previousCurrentId);
    expect(getHook().currentSession?.code).toBe(payload.code);
  });

  it('rejects a failed atomic conflict branch without detaching or adding sessions', async () => {
    const payload: OddeNovaImportPayload = {
      protocolVersion: 1,
      source: 'oddenova-strudel-skill',
      projectId: 'branch-failure',
      title: 'Imported beat',
      code: 'stack(s("bd"))',
      messages: [{ role: 'user', content: 'Make a beat' }],
    };
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    await act(async () => {
      await getHook().importOddeNovaSession(payload);
    });
    act(() => getHook().setCurrentCode('website edit'));
    const previousSessions = getHook().sessions;
    const previousCurrentId = getHook().currentId;
    storageMocks.putImportedSessionBranch.mockRejectedValueOnce(new Error('branch failed'));

    await act(async () => {
      await expect(getHook().importOddeNovaSession({ ...payload, code: 'codex update' }))
        .rejects.toThrow('branch failed');
    });

    expect(getHook().sessions).toBe(previousSessions);
    expect(getHook().currentId).toBe(previousCurrentId);
    expect(getHook().sessions).toHaveLength(2);
    expect(getHook().currentSession).toMatchObject({
      id: previousCurrentId,
      code: 'website edit',
      externalSource: {
        type: 'oddenova-strudel-skill',
        projectId: 'branch-failure',
      },
    });
  });

  it('atomically stores a code revision and links it from the assistant message', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().addAssistantMessage('完成', 's("sd")', getHook().currentId!, {
        beforeCode: 's("bd")',
        afterCode: 's("sd")',
        playbackStatus: 'played',
      });
    });

    const session = getHook().currentSession!;
    expect(session.revisions).toHaveLength(1);
    expect(session.revisions?.[0]).toMatchObject({
      beforeCode: 's("bd")',
      afterCode: 's("sd")',
      playbackStatus: 'played',
    });
    expect(session.messages.at(-1)?.revisionId).toBe(session.revisions?.[0].id);
  });

  it('restores referenced code revisions when importing a shared session', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);
    const referencedRevision = {
      id: 'rev-1',
      beforeCode: '',
      afterCode: 's("bd")',
      playbackStatus: 'played' as const,
      createdAt: 1,
    };
    const unreferencedRevision = {
      id: 'rev-stale',
      beforeCode: 's("bd")',
      afterCode: 's("sd")',
      playbackStatus: 'played' as const,
      createdAt: 2,
    };

    await act(async () => {
      await getHook().importSession({
        title: '分享的节奏',
        code: 's("bd")',
        messages: [{
          id: 'msg-1',
          role: 'assistant',
          content: '完成',
          code: 's("bd")',
          revisionId: referencedRevision.id,
          timestamp: 1,
        }],
        revisions: [referencedRevision, unreferencedRevision],
      });
    });

    expect(getHook().currentSession?.revisions).toEqual([referencedRevision]);
    expect(storageMocks.putSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ revisions: [referencedRevision] }),
      'guest',
      expect.any(Object),
    );
  });

  it('reconstructs code revisions when importing a legacy share without revisions', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    await act(async () => {
      await getHook().importSession({
        title: '旧分享',
        code: 's("sd")',
        messages: [
          {
            id: 'msg-1',
            role: 'assistant',
            content: '第一版',
            code: 's("bd")',
            revisionId: 'rev-1',
            timestamp: 1,
          },
          { id: 'msg-2', role: 'user', content: '换成军鼓', timestamp: 2 },
          {
            id: 'msg-3',
            role: 'assistant',
            content: '第二版',
            code: 's("sd")',
            revisionId: 'rev-2',
            timestamp: 3,
          },
        ],
      });
    });

    expect(getHook().currentSession?.revisions).toEqual([
      {
        id: 'rev-1',
        beforeCode: '',
        afterCode: 's("bd")',
        playbackStatus: 'not_attempted',
        createdAt: 1,
      },
      {
        id: 'rev-2',
        beforeCode: 's("bd")',
        afterCode: 's("sd")',
        playbackStatus: 'not_attempted',
        createdAt: 3,
      },
    ]);
  });

  it('keeps ordinary assistant messages revision-free', async () => {
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    act(() => {
      getHook().addAssistantMessage('没有代码', undefined, getHook().currentId!);
    });

    expect(getHook().currentSession?.revisions).toBeUndefined();
    expect(getHook().currentSession?.messages.at(-1)?.revisionId).toBeUndefined();
  });

  it('publishes an exact Bridge rebind only after storage returns the same session', async () => {
    const session = makeSession({
      id: 'bridge-session',
      title: 'Bridge piece',
      code: 'note("page")',
      messages: [{ id: 'message', role: 'user', content: 'make it', timestamp: 1 }],
      updatedAt: 44,
      externalSource: {
        type: 'oddenova-strudel-skill',
        projectId: 'bridge-project',
        baseUrl: 'https://oddenova.example/studio',
        importedContentHash: 'local',
        protocolVersion: 3,
        revision: 4,
        skillRevision: 2,
        bindingId: 'binding-old',
        bridgeContentHash: 'bridge-hash',
      },
    });
    const rebound = {
      ...session,
      externalSource: { ...session.externalSource!, bindingId: 'binding-new' },
    };
    storageMocks.getAllSessions.mockResolvedValue([session]);
    storageMocks.getCurrentSessionId.mockResolvedValue(session.id);
    storageMocks.rebindBridgeSessionState.mockResolvedValue({
      session: rebound,
      checkpoint: {} as never,
    });
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    let result: unknown;
    await act(async () => {
      result = await getHook().rebindOddeNovaBridgeSession({
        ownerKey: 'guest',
        projectKey: 'https://oddenova.example/studio\0bridge-project',
        previousBindingId: 'binding-old',
        bindingId: 'binding-new',
        clientId: 'client-new',
      });
    });

    expect(storageMocks.rebindBridgeSessionState).toHaveBeenCalledWith(expect.objectContaining({
      ownerKey: 'guest',
      previousBindingId: 'binding-old',
      bindingId: 'binding-new',
    }));
    expect(result).toEqual({
      sessionId: session.id,
      previousBindingId: 'binding-old',
      bindingId: 'binding-new',
    });
    expect(getHook().sessions).toHaveLength(1);
    expect(getHook().sessions[0]).toEqual(rebound);
    expect(getHook().currentId).toBe(session.id);
  });

  it('does not publish a Bridge rebind when the atomic storage operation fails', async () => {
    const session = makeSession({
      id: 'bridge-session-failure',
      externalSource: {
        type: 'oddenova-strudel-skill',
        projectId: 'bridge-project',
        baseUrl: 'https://oddenova.example/studio',
        importedContentHash: 'local',
        protocolVersion: 3,
        bindingId: 'binding-old',
      },
    });
    storageMocks.getAllSessions.mockResolvedValue([session]);
    storageMocks.getCurrentSessionId.mockResolvedValue(session.id);
    storageMocks.rebindBridgeSessionState.mockRejectedValue(new Error('transaction aborted'));
    const { root, getHook } = await renderUseSessions();
    roots.push(root);

    await expect(getHook().rebindOddeNovaBridgeSession({
      ownerKey: 'guest',
      projectKey: 'https://oddenova.example/studio\0bridge-project',
      previousBindingId: 'binding-old',
      bindingId: 'binding-new',
      clientId: 'client-new',
    })).rejects.toThrow('transaction aborted');
    expect(getHook().sessions[0]).toEqual(session);
  });
});

describe('applyTruncateAndEdit', () => {
  it('targetMessageId 不存在时返回同一个 session 对象不变', () => {
    const s = makeSession();
    const result = applyTruncateAndEdit(s, 'nonexistent', '新内容');
    expect(result).toBe(s);
  });

  it('截断目标消息及其后续，并用新内容替换', () => {
    const s = makeSession({
      messages: [
        { id: 'msg-1', role: 'user', content: '旧内容', timestamp: 0 },
        { id: 'msg-2', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncateAndEdit(s, 'msg-1', '新内容');
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].content).toBe('新内容');
    expect(result.messages[0].role).toBe('user');
    expect(result.messages[0].id).toMatch(/^msg-/);
  });

  it('截断到首条用户消息且标题仍是新会话时重新派生 title', () => {
    const s = makeSession({
      title: t('newSessionTitle'),
      messages: [
        { id: 'msg-1', role: 'user', content: '旧内容', timestamp: 0 },
        { id: 'msg-2', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncateAndEdit(s, 'msg-1', '全新内容');
    expect(result.title).toBe('全新内容');
  });

  it('截断到首条用户消息但标题已自定义时不覆盖 title', () => {
    const s = makeSession({
      title: '周末广告配乐',
      messages: [
        { id: 'msg-1', role: 'user', content: '旧内容', timestamp: 0 },
        { id: 'msg-2', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncateAndEdit(s, 'msg-1', '全新内容');
    expect(result.title).toBe('周末广告配乐');
  });

  it('目标消息前已有用户消息时保留原 title', () => {
    const s = makeSession({
      title: '原标题',
      messages: [
        { id: 'msg-0', role: 'user', content: '第一条', timestamp: 0 },
        { id: 'msg-1', role: 'user', content: '旧内容', timestamp: 0 },
        { id: 'msg-2', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncateAndEdit(s, 'msg-1', '新内容');
    expect(result.title).toBe('原标题');
    // before = [msg-0]，result = [msg-0, new message]
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0].id).toBe('msg-0');
    expect(result.messages[1].content).toBe('新内容');
  });
});

describe('empty session reuse helpers', () => {
  it('refreshes reused empty sessions and re-rolls the greeting', () => {
    const s = makeSession({
      createdAt: 1,
      updatedAt: 1,
      messages: [{ id: 'old-greeting', role: 'assistant', content: '旧招呼', timestamp: 1, isGreeting: true }],
    });

    const result = applyRefreshEmptySessionForReuse(s, 2);

    expect(result.title).toBe(t('newSessionTitle'));
    expect(result.createdAt).toBe(2);
    expect(result.updatedAt).toBe(2);
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('assistant');
    expect(result.messages[0].isGreeting).toBe(true);
    expect(result.messages[0].id).not.toBe('old-greeting');
  });
});

describe('assistant streaming helpers', () => {
  it('creates and appends to one assistant message while chat text streams', () => {
    const s = makeSession({
      messages: [{ id: 'u1', role: 'user', content: '你是谁', timestamp: 0 }],
    });

    const first = applyAppendAssistantDelta(s, '我是 ');
    const second = applyAppendAssistantDelta(first, 'Nova');

    expect(second.messages).toHaveLength(2);
    expect(second.messages[1]).toMatchObject({
      role: 'assistant',
      content: '我是 Nova',
    });
  });

  it('finalizes the last streamed assistant message with final content', () => {
    const s = makeSession({
      messages: [
        { id: 'u1', role: 'user', content: '聊聊今晚', timestamp: 0 },
        { id: 'a1', role: 'assistant', content: '今晚像一片蓝色湖面。', timestamp: 1 },
      ],
    });

    const result = applyFinalizeLastAssistantMessage(s, '今晚像一片安静的蓝色湖面。');

    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      content: '今晚像一片安静的蓝色湖面。',
    });
  });

  it('appends instead of clobbering when the last assistant message carries composed code', () => {
    const s = makeSession({
      messages: [
        { id: 'u1', role: 'user', content: '写一首歌', timestamp: 0 },
        { id: 'a1', role: 'assistant', content: '写好了', code: 'setcps(0.5)', timestamp: 1 },
      ],
    });

    const result = applyFinalizeLastAssistantMessage(s, '喜欢吗？');

    // The composed message must be preserved untouched.
    expect(result.messages).toHaveLength(3);
    expect(result.messages[1]).toMatchObject({ content: '写好了', code: 'setcps(0.5)' });
    expect(result.messages[2]).toMatchObject({ role: 'assistant', content: '喜欢吗？' });
    expect(result.messages[2].code).toBeUndefined();
  });

  it('appends a new delta message instead of mutating a code-carrying last message', () => {
    const s = makeSession({
      messages: [
        { id: 'u1', role: 'user', content: '写一首歌', timestamp: 0 },
        { id: 'a1', role: 'assistant', content: '写好了', code: 'setcps(0.5)', timestamp: 1 },
      ],
    });

    const result = applyAppendAssistantDelta(s, '你觉得');

    expect(result.messages).toHaveLength(3);
    expect(result.messages[1]).toMatchObject({ content: '写好了', code: 'setcps(0.5)' });
    expect(result.messages[2]).toMatchObject({ role: 'assistant', content: '你觉得' });
    expect(result.messages[2].code).toBeUndefined();
  });

  it('isolates streamed deltas by request attempt', () => {
    const first = applyAppendAssistantDelta(makeSession(), 'old partial', 'attempt-1');
    const second = applyAppendAssistantDelta(first, 'new partial', 'attempt-2');

    expect(second.messages).toMatchObject([
      { content: 'old partial', agentAttemptId: 'attempt-1' },
      { content: 'new partial', agentAttemptId: 'attempt-2' },
    ]);
  });

  it('keeps reasoning deltas from different attempts in separate messages', () => {
    const first = applyAppendProgressDelta(
      makeSession(),
      'old reasoning',
      'reasoning',
      'attempt-1',
    );
    const second = applyAppendProgressDelta(
      first,
      'new reasoning',
      'reasoning',
      'attempt-2',
    );

    expect(second.messages).toMatchObject([
      { content: 'old reasoning', agentAttemptId: 'attempt-1' },
      { content: 'new reasoning', agentAttemptId: 'attempt-2' },
    ]);
  });

  it('discards only messages from the failed request attempt', () => {
    const session = makeSession({
      messages: [
        { id: 'user', role: 'user', content: '写一段鼓', timestamp: 1 },
        {
          id: 'reasoning',
          role: 'progress',
          progressKind: 'reasoning',
          content: 'partial',
          timestamp: 2,
          agentAttemptId: 'attempt-1',
        },
        {
          id: 'reply',
          role: 'assistant',
          content: 'retry output',
          timestamp: 3,
          agentAttemptId: 'attempt-2',
        },
      ],
    });

    expect(applyDiscardAgentAttempt(session, 'attempt-1').messages.map((message) => message.id))
      .toEqual(['user', 'reply']);
  });

  it('finalizes successful streamed messages by removing transient markers', () => {
    const session = makeSession({
      messages: [{
        id: 'reply',
        role: 'assistant',
        content: 'done',
        timestamp: 1,
        agentAttemptId: 'attempt-2',
      }],
    });

    expect(applyFinalizeAgentAttempt(session, 'attempt-2').messages[0])
      .not.toHaveProperty('agentAttemptId');
  });
});

describe('applyTruncate', () => {
  it('targetMessageId 不存在时返回同一个 session 对象不变', () => {
    const s = makeSession({
      messages: [{ id: 'msg-1', role: 'user', content: '内容', timestamp: 0 }],
    });
    const result = applyTruncate(s, 'nonexistent');
    expect(result).toBe(s);
  });

  it('截断目标消息及其后续消息，不追加新消息', () => {
    const s = makeSession({
      messages: [
        { id: 'msg-0', role: 'user', content: '第一条', timestamp: 0 },
        { id: 'msg-1', role: 'user', content: '旧内容', timestamp: 0 },
        { id: 'msg-2', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncate(s, 'msg-1');
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].id).toBe('msg-0');
  });

  it('截断到第一条消息时消息列表为空', () => {
    const s = makeSession({
      messages: [
        { id: 'msg-0', role: 'user', content: '第一条', timestamp: 0 },
        { id: 'msg-1', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncate(s, 'msg-0');
    expect(result.messages).toHaveLength(0);
  });

  it('保留原 title，不重新派生', () => {
    const s = makeSession({
      title: '原标题',
      messages: [
        { id: 'msg-0', role: 'user', content: '第一条', timestamp: 0 },
        { id: 'msg-1', role: 'assistant', content: '回复', timestamp: 0 },
      ],
    });
    const result = applyTruncate(s, 'msg-1');
    expect(result.title).toBe('原标题');
  });

  it('截断消息时移除不再被引用的 revisions', () => {
    const s = makeSession({
      messages: [
        { id: 'msg-0', role: 'user', content: '第一条', timestamp: 0 },
        { id: 'msg-1', role: 'assistant', content: '版本一', code: 's("bd")', revisionId: 'rev-1', timestamp: 1 },
        { id: 'msg-2', role: 'user', content: '第二条', timestamp: 2 },
        { id: 'msg-3', role: 'assistant', content: '版本二', code: 's("sd")', revisionId: 'rev-2', timestamp: 3 },
      ],
      revisions: [
        { id: 'rev-1', beforeCode: '', afterCode: 's("bd")', playbackStatus: 'played', createdAt: 1 },
        { id: 'rev-2', beforeCode: 's("bd")', afterCode: 's("sd")', playbackStatus: 'played', createdAt: 3 },
      ],
    });

    const result = applyTruncate(s, 'msg-2');

    expect(result.revisions?.map((revision) => revision.id)).toEqual(['rev-1']);
  });

  it('回退发送时把绑定到该回合的手动编辑恢复为草稿', () => {
    const base = 's("bd")';
    const edited = 's("bd sd")';
    const s = makeSession({
      code: edited,
      messages: [
        { id: 'take', role: 'assistant', content: '鼓点', code: base, timestamp: 0 },
        { id: 'edit', role: 'assistant', content: '手动编辑', code: edited, manualEdit: true, revisionId: 'edit-rev', timestamp: 1 },
        { id: 'send', role: 'user', content: '解释一下', timestamp: 2 },
      ],
      revisions: [
        { id: 'edit-rev', beforeCode: base, afterCode: edited, playbackStatus: 'not_attempted', createdAt: 1 },
      ],
    });

    const rolledBack = applyTruncate(s, 'send');
    expect(rolledBack.messages.map((message) => message.id)).toEqual(['take']);
    expect(rolledBack.revisions).toHaveLength(0);
    expect(rolledBack.code).toBe(edited);
    expect(applyTruncateAndEdit(s, 'send', '继续').revisions).toEqual(s.revisions);
  });

  it('截断会话时恢复最后一条保留回复对应的输入模式', () => {
    const s = makeSession({
      inputMode: 'choice',
      messages: [
        { id: 'msg-0', role: 'assistant', content: '普通完成', inputMode: 'normal', timestamp: 0 },
        { id: 'msg-1', role: 'user', content: '继续', timestamp: 1 },
        { id: 'msg-2', role: 'assistant', content: '请选择', inputMode: 'choice', timestamp: 2 },
        { id: 'msg-3', role: 'user', content: '1', timestamp: 3 },
      ],
    });

    expect(applyTruncate(s, 'msg-1').inputMode).toBe('normal');
  });

  it('编辑重发时恢复被保留回复对应的输入模式', () => {
    const s = makeSession({
      inputMode: 'choice',
      messages: [
        { id: 'msg-0', role: 'assistant', content: '普通完成', inputMode: 'normal', timestamp: 0 },
        { id: 'msg-1', role: 'user', content: '旧指令', timestamp: 1 },
        { id: 'msg-2', role: 'assistant', content: '请选择', inputMode: 'choice', timestamp: 2 },
      ],
    });

    expect(applyTruncateAndEdit(s, 'msg-1', '新指令').inputMode).toBe('normal');
  });
});
