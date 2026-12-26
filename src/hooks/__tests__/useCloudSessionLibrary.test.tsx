// @vitest-environment happy-dom

import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FavoriteSummary, SessionSummary } from '../../../shared/session-api';
import type { Session } from '../useSessions';
import { useCloudSessionLibrary } from '../useCloudSessionLibrary';

const repositoryMocks = vi.hoisted(() => ({
  listCloudSessionSummaries: vi.fn(),
  getCloudSession: vi.fn(),
  listCloudFavoriteSummaries: vi.fn(),
  favoriteCloudSession: vi.fn(),
  unfavoriteCloudSession: vi.fn(),
}));

vi.mock('../../services/cloud-session-repository', () => repositoryMocks);
vi.mock('../../services/favorite-repository', () => ({
  listCloudFavoriteSummaries: repositoryMocks.listCloudFavoriteSummaries,
  favoriteCloudSession: repositoryMocks.favoriteCloudSession,
  unfavoriteCloudSession: repositoryMocks.unfavoriteCloudSession,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function summary(id: string, updatedAt = 10): SessionSummary {
  return { id, title: `会话 ${id}`, updatedAt };
}

function favorite(id: string, updatedAt = 10, favoritedAt = 20): FavoriteSummary {
  return { ...summary(id, updatedAt), favoritedAt };
}

function detail(item: SessionSummary | FavoriteSummary): Session {
  return {
    ...item,
    messages: [{ id: `${item.id}-message`, role: 'user', content: '打开详情', timestamp: 1 }],
    code: 's("bd")',
    createdAt: 1,
    updatedAt: item.updatedAt,
    ...( 'favoritedAt' in item ? { favoritedAt: item.favoritedAt } : {}),
  };
}

async function renderLibrary(options: Parameters<typeof useCloudSessionLibrary>[0] = {
  enabled: true,
  ownerId: 'user-1',
}): Promise<{
  root: Root;
  getHook: () => ReturnType<typeof useCloudSessionLibrary>;
  rerender: (nextOptions: Parameters<typeof useCloudSessionLibrary>[0]) => Promise<void>;
}> {
  let hook: ReturnType<typeof useCloudSessionLibrary> | undefined;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  function Probe({
    probeOptions,
    onValue,
  }: {
    probeOptions: Parameters<typeof useCloudSessionLibrary>[0];
    onValue: (value: ReturnType<typeof useCloudSessionLibrary>) => void;
  }) {
    const value = useCloudSessionLibrary(probeOptions);
    useEffect(() => onValue(value));
    return null;
  }

  await act(async () => {
    root.render(createElement(Probe, {
      probeOptions: options,
      onValue: (value) => { hook = value; },
    }));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  return {
    root,
    getHook: () => {
      if (!hook) throw new Error('cloud session library was not rendered');
      return hook;
    },
    rerender: async (nextOptions) => {
      await act(async () => {
        root.render(createElement(Probe, {
          probeOptions: nextOptions,
          onValue: (value) => { hook = value; },
        }));
      });
      await act(async () => {
        await Promise.resolve();
      });
    },
  };
}

describe('useCloudSessionLibrary', () => {
  const roots: Root[] = [];

  beforeEach(() => {
    repositoryMocks.listCloudSessionSummaries.mockReset();
    repositoryMocks.listCloudSessionSummaries.mockResolvedValue({ items: [], nextCursor: null });
    repositoryMocks.getCloudSession.mockReset();
    repositoryMocks.listCloudFavoriteSummaries.mockReset();
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValue({ items: [], nextCursor: null });
    repositoryMocks.favoriteCloudSession.mockReset();
    repositoryMocks.unfavoriteCloudSession.mockReset();
  });

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    vi.clearAllMocks();
  });

  it('does not cache or return a rejected detail as a successful open', async () => {
    const item = summary('superseded', 10);
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({ items: [item], nextCursor: null });
    repositoryMocks.getCloudSession.mockResolvedValueOnce(detail(item));
    const { root, getHook } = await renderLibrary({
      enabled: true, ownerId: 'user-1', acceptCloudDetail: async () => undefined,
    });
    roots.push(root);
    await act(async () => {
      await expect(getHook().openSession(item)).rejects.toMatchObject({ name: 'AbortError' });
    });
    expect(getHook().details.has(item.id)).toBe(false);
    expect(getHook().detailError).toBeNull();
  });

  it('loads history pages with a single in-flight request and stops at a null cursor', async () => {
    const first = summary('history-1', 30);
    const second = summary('history-2', 20);
    repositoryMocks.listCloudSessionSummaries
      .mockResolvedValueOnce({ items: [first], nextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ items: [second], nextCursor: null });

    const { root, getHook } = await renderLibrary();
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));
    expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledWith(expect.objectContaining({
      limit: 20,
      expectedUserId: 'user-1',
      signal: expect.any(AbortSignal),
    }));

    let firstMore!: Promise<void>;
    let secondMore!: Promise<void>;
    await act(async () => {
      firstMore = getHook().loadMoreHistory();
      secondMore = getHook().loadMoreHistory();
      await Promise.all([firstMore, secondMore]);
    });
    expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(2);
    expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenLastCalledWith(expect.objectContaining({
      limit: 20,
      cursor: 'cursor-1',
      expectedUserId: 'user-1',
      signal: expect.any(AbortSignal),
    }));
    expect(getHook().history.items).toEqual([first, second]);

    await act(async () => {
      await getHook().loadMoreHistory();
    });
    expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('shares one GET without mobile cache writes (read first %s)', async readFirst => {
    const item = summary('shared');
    const session = detail(item);
    let release!: (value: Session) => void;
    const pending = new Promise<Session>(resolve => { release = resolve; });
    repositoryMocks.getCloudSession.mockReturnValue(pending);
    const writeCachedDetail = vi.fn();
    const acceptCloudDetail = vi.fn(async (value: Session) => value);
    const { root, getHook } = await renderLibrary({ enabled: true, ownerId: 'user-1', acceptCloudDetail, writeCachedDetail });
    roots.push(root);
    await act(async () => {
      const { readSession, openSession } = getHook();
      const first = (readFirst ? readSession : openSession)(item);
      await Promise.resolve();
      const second = (readFirst ? openSession : readSession)(item);
      release(session);
      await Promise.all([first, second]);
    });
    expect(repositoryMocks.getCloudSession).toHaveBeenCalledOnce();
    expect(acceptCloudDetail).toHaveBeenCalledOnce();
    expect(writeCachedDetail).not.toHaveBeenCalled();
  });

  it('reads mobile session content without activating it, including cached reads', async () => {
    const item = summary('mobile-session');
    const session = detail(item);
    const acceptCloudDetail = vi.fn(async (session: Session) => session);
    repositoryMocks.getCloudSession.mockResolvedValue(session);
    const { root, getHook } = await renderLibrary({ enabled: true, ownerId: 'user-1', acceptCloudDetail });
    roots.push(root);
    await act(async () => { expect(await getHook().readSession(item)).toEqual(session); });
    await act(async () => { expect(await getHook().readSession(item)).toEqual(session); });
    expect(repositoryMocks.getCloudSession).toHaveBeenCalledOnce();
    expect(acceptCloudDetail).not.toHaveBeenCalled();
    expect(getHook().details.get(item.id)?.session).toEqual(session);
  });

  it('keeps remote history search separate from the ordinary history collection', async () => {
    const ordinary = summary('ordinary');
    const match = summary('match');
    repositoryMocks.listCloudSessionSummaries
      .mockResolvedValueOnce({ items: [ordinary], nextCursor: null })
      .mockResolvedValueOnce({ items: [match], nextCursor: null });

    const { root, getHook } = await renderLibrary();
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));

    await act(async () => {
      getHook().historySearch.setQuery('match');
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(2));

    expect(getHook().history.items).toEqual([ordinary]);
    expect(getHook().historySearch.collection.items).toEqual([match]);
    expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenLastCalledWith(expect.objectContaining({
      q: 'match',
      expectedUserId: 'user-1',
    }));
  });

  it('lazy-loads favorites and resets both collections and detail cache when scope changes', async () => {
    const history = summary('history-1');
    const savedFavorite = favorite('favorite-1');
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({ items: [history], nextCursor: null });
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValueOnce({ items: [savedFavorite], nextCursor: null });
    repositoryMocks.getCloudSession.mockResolvedValueOnce(detail(history));
    const acceptCloudDetail = vi.fn(async (session: Session) => session);

    const { root, getHook, rerender } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      acceptCloudDetail,
    });
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));
    expect(repositoryMocks.listCloudFavoriteSummaries).not.toHaveBeenCalled();

    await act(async () => {
      await getHook().ensureFavorites();
      await Promise.resolve();
    });
    await act(async () => {
      await getHook().ensureFavorites();
      await getHook().openSession(history);
    });
    expect(repositoryMocks.listCloudFavoriteSummaries).toHaveBeenCalledTimes(1);
    expect(getHook().favorites.items).toEqual([savedFavorite]);
    expect(getHook().details.get(history.id)).toMatchObject({ updatedAt: history.updatedAt });

    await rerender({ enabled: false, ownerId: 'user-2', acceptCloudDetail });
    expect(getHook().history.items).toEqual([]);
    expect(getHook().favorites.items).toEqual([]);
    expect(getHook().details.size).toBe(0);
  });

  it('draws both lists from the local cache before the requests land, then writes back what landed', async () => {
    const cachedHistory = summary('cached-history', 5);
    const cachedFavorite = favorite('cached-favorite', 5, 6);
    const landedHistory = summary('landed-history', 30);
    const writeCachedSummaries = vi.fn();
    let releaseHistory!: (page: { items: SessionSummary[]; nextCursor: null }) => void;
    repositoryMocks.listCloudSessionSummaries.mockImplementationOnce(
      () => new Promise((resolve) => { releaseHistory = resolve; }),
    );

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      readCachedSummaries: async () => ({
        history: [cachedHistory],
        favorites: [cachedFavorite],
      }),
      writeCachedSummaries,
    });
    roots.push(root);

    // The request is still out and both lists already have rows.
    await vi.waitFor(() => expect(getHook().history.items).toEqual([cachedHistory]));
    expect(getHook().favorites.items).toEqual([cachedFavorite]);
    expect(writeCachedSummaries).not.toHaveBeenCalled();

    await act(async () => {
      releaseHistory({ items: [landedHistory], nextCursor: null });
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(getHook().history.items).toEqual([landedHistory]));
    expect(writeCachedSummaries).toHaveBeenLastCalledWith({
      history: [landedHistory],
      favorites: [cachedFavorite],
    });
  });

  it('opens a conversation this device already holds without going to the network', async () => {
    const held = summary('held', 10);
    const storedDetail = detail(held);
    const acceptCloudDetail = vi.fn(async (session: Session) => session);
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({
      items: [held],
      nextCursor: null,
    });

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      acceptCloudDetail,
      readCachedDetail: async (id: string) => (id === held.id ? storedDetail : null),
    });
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));

    await act(async () => {
      await getHook().openSession(held);
    });

    expect(repositoryMocks.getCloudSession).not.toHaveBeenCalled();
    expect(acceptCloudDetail).toHaveBeenCalledWith(storedDetail);
    expect(getHook().details.get(held.id)).toMatchObject({ updatedAt: held.updatedAt });
  });

  it('reads past a local copy the summary has outrun and keeps the answer for next time', async () => {
    const kept = favorite('kept', 20, 30);
    const staleLocal = { ...detail(kept), updatedAt: 9 };
    const cloudDetail = detail(kept);
    const writeCachedDetail = vi.fn();
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({ items: [], nextCursor: null });
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValueOnce({
      items: [kept],
      nextCursor: null,
    });
    repositoryMocks.getCloudSession.mockResolvedValueOnce(cloudDetail);

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      readCachedDetail: async () => staleLocal,
      writeCachedDetail,
    });
    roots.push(root);

    await act(async () => {
      await getHook().ensureFavorites();
      await getHook().openFavorite(kept);
    });

    expect(repositoryMocks.getCloudSession).toHaveBeenCalledTimes(1);
    // A favorite is read, not opened in the studio, so this is the only write
    // that puts it on the device.
    expect(writeCachedDetail).toHaveBeenCalledWith(cloudDetail);
    expect(getHook().details.get(kept.id)?.session).toEqual(cloudDetail);
  });

  it('shows the local copy of a favorite while the newer one is still coming', async () => {
    const kept = favorite('kept', 20, 30);
    const staleLocal = { ...detail(kept), updatedAt: 9 };
    const cloudDetail = detail(kept);
    let releaseDetail!: (session: Session) => void;
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({ items: [], nextCursor: null });
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValueOnce({
      items: [kept],
      nextCursor: null,
    });
    repositoryMocks.getCloudSession.mockImplementationOnce(
      () => new Promise((resolve) => { releaseDetail = resolve; }),
    );

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      readCachedDetail: async () => staleLocal,
    });
    roots.push(root);

    let opening!: Promise<Session>;
    await act(async () => {
      await getHook().ensureFavorites();
      opening = getHook().openFavorite(kept);
      await Promise.resolve();
    });

    // The request is still out and the page already has a conversation to draw.
    await vi.waitFor(() => expect(getHook().details.get(kept.id)?.session).toEqual(staleLocal));

    await act(async () => {
      releaseDetail(cloudDetail);
      await opening;
    });
    expect(getHook().details.get(kept.id)?.session).toEqual(cloudDetail);
  });

  it('holds the summary cache write until the cached lists have been read back', async () => {
    const cachedFavorite = favorite('cached-favorite', 5, 6);
    const landedHistory = summary('landed-history', 30);
    const writeCachedSummaries = vi.fn();
    let releaseCache!: (value: { history: SessionSummary[]; favorites: FavoriteSummary[] }) => void;
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({
      items: [landedHistory],
      nextCursor: null,
    });

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      readCachedSummaries: () => new Promise((resolve) => { releaseCache = resolve; }),
      writeCachedSummaries,
    });
    roots.push(root);

    // History has landed, the read has not — nothing is written over it yet.
    await vi.waitFor(() => expect(getHook().history.items).toEqual([landedHistory]));
    expect(writeCachedSummaries).not.toHaveBeenCalled();

    await act(async () => {
      releaseCache({ history: [], favorites: [cachedFavorite] });
      await Promise.resolve();
    });

    await vi.waitFor(() => expect(writeCachedSummaries).toHaveBeenLastCalledWith({
      history: [landedHistory],
      favorites: [cachedFavorite],
    }));
  });

  it('caches details by id and updatedAt, removes 404 summaries, and exposes retryable network errors', async () => {
    const cachedSummary = summary('cached', 10);
    const changedSummary = summary('cached', 11);
    const missingSummary = summary('missing', 12);
    const failedSummary = summary('failed', 13);
    const cachedDetail = detail(cachedSummary);
    const changedDetail = detail(changedSummary);
    const acceptCloudDetail = vi.fn(async (session: Session) => session);
    const networkError = new Error('offline');
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({
      items: [failedSummary, missingSummary, cachedSummary],
      nextCursor: null,
    });
    repositoryMocks.getCloudSession
      .mockResolvedValueOnce(cachedDetail)
      .mockResolvedValueOnce(changedDetail)
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
      .mockRejectedValueOnce(networkError);

    const { root, getHook } = await renderLibrary({ enabled: true, ownerId: 'user-1', acceptCloudDetail });
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));

    await act(async () => {
      await getHook().openSession(cachedSummary);
    });
    await act(async () => {
      await getHook().openSession(cachedSummary);
      await getHook().openSession(changedSummary);
    });
    expect(repositoryMocks.getCloudSession).toHaveBeenCalledTimes(2);
    expect(acceptCloudDetail).toHaveBeenCalledTimes(3);

    await act(async () => {
      try {
        await getHook().openSession(missingSummary);
        throw new Error('expected missing detail to fail');
      } catch (error) {
        expect(error).toMatchObject({ status: 404 });
      }
    });
    expect(getHook().history.items.map((item) => item.id)).toEqual(['failed', 'cached']);

    await act(async () => {
      try {
        await getHook().openSession(failedSummary);
        throw new Error('expected failed detail to fail');
      } catch (error) {
        expect(error).toBe(networkError);
      }
    });
    expect(getHook().details.get(cachedSummary.id)?.session).toEqual(changedDetail);
    expect(getHook().detailError).toMatchObject({ id: failedSummary.id, retryable: true });
    expect(getHook().retryDetail).toBeTypeOf('function');
  });

  it('loads a favorite detail without accepting it into the current workspace', async () => {
    const savedFavorite = favorite('favorite-1');
    const savedDetail = detail(savedFavorite);
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValueOnce({
      items: [savedFavorite],
      nextCursor: null,
    });
    repositoryMocks.getCloudSession.mockResolvedValueOnce(savedDetail);
    const acceptCloudDetail = vi.fn(async (session: Session) => session);

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      acceptCloudDetail,
    });
    roots.push(root);

    await act(async () => {
      await getHook().ensureFavorites();
      await getHook().openFavorite(savedFavorite);
    });

    expect(getHook().details.get(savedFavorite.id)).toMatchObject({
      updatedAt: savedFavorite.updatedAt,
      session: savedDetail,
    });
    expect(acceptCloudDetail).not.toHaveBeenCalled();
  });

  it('keeps retrying a favorite detail read-only', async () => {
    const writeCachedDetail = vi.fn();
    const savedFavorite = favorite('favorite-2');
    const savedDetail = detail(savedFavorite);
    const networkError = new Error('offline');
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValueOnce({
      items: [savedFavorite],
      nextCursor: null,
    });
    repositoryMocks.getCloudSession
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce(savedDetail);
    const acceptCloudDetail = vi.fn(async (session: Session) => session);

    const { root, getHook } = await renderLibrary({
      enabled: true,
      ownerId: 'user-1',
      acceptCloudDetail, writeCachedDetail,
    });
    roots.push(root);

    await act(async () => {
      await getHook().ensureFavorites();
      await expect(getHook().openFavorite(savedFavorite)).rejects.toBe(networkError);
    });
    expect(getHook().detailError).toMatchObject({
      id: savedFavorite.id,
      acceptCloudDetail: false,
    });

    await act(async () => {
      await getHook().retryDetail();
    });

    expect(writeCachedDetail).toHaveBeenCalledWith(savedDetail);
    expect(acceptCloudDetail).not.toHaveBeenCalled();
    expect(getHook().details.get(savedFavorite.id)?.session).toEqual(savedDetail);
  });

  it('moves summaries optimistically and restores the exact source position on failure', async () => {
    const first = summary('first', 30);
    const second = summary('second', 20);
    const serverFavorite = favorite(first.id, first.updatedAt, 99);
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({ items: [first, second], nextCursor: null });
    const { root, getHook } = await renderLibrary();
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));

    let resolveFavorite!: (value: FavoriteSummary) => void;
    repositoryMocks.favoriteCloudSession.mockReturnValueOnce(new Promise<FavoriteSummary>((resolve) => {
      resolveFavorite = resolve;
    }));
    let favoriteRequest!: Promise<FavoriteSummary>;
    act(() => {
      favoriteRequest = getHook().favoriteSession(first);
    });
    expect(getHook().history.items.map((item) => item.id)).toEqual(['second']);
    expect(getHook().favorites.items[0]).toMatchObject({ id: first.id, favoritedAt: expect.any(Number) });
    await act(async () => {
      resolveFavorite(serverFavorite);
      await favoriteRequest;
    });
    expect(getHook().favorites.items).toEqual([serverFavorite]);

    const failure = new Error('favorite failed');
    repositoryMocks.favoriteCloudSession.mockRejectedValueOnce(failure);
    await act(async () => {
      await expect(getHook().favoriteSession(second)).rejects.toBe(failure);
    });
    expect(getHook().history.items.map((item) => item.id)).toEqual(['second']);

    const serverUnfavorite = summary(first.id, first.updatedAt);
    repositoryMocks.unfavoriteCloudSession.mockResolvedValueOnce(serverUnfavorite);
    await act(async () => {
      await getHook().unfavoriteSession(serverFavorite);
    });
    expect(getHook().favorites.items).toEqual([]);
    expect(getHook().history.items.map((item) => item.id)).toEqual(['first', 'second']);
    expect(getHook().history.items[0]).toEqual(serverUnfavorite);
  });

  it('refreshes active history and favorite searches after a successful favorite transition', async () => {
    const first = summary('first', 30);
    const serverFavorite = favorite(first.id, first.updatedAt, 99);
    const serverUnfavorite = summary(first.id, first.updatedAt);
    repositoryMocks.listCloudSessionSummaries.mockResolvedValue({ items: [first], nextCursor: null });
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValue({ items: [serverFavorite], nextCursor: null });

    const { root, getHook } = await renderLibrary();
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));
    await act(async () => {
      await getHook().ensureFavorites();
      getHook().historySearch.setQuery('first');
      getHook().favoritesSearch.setQuery('first');
    });
    await vi.waitFor(() => {
      expect(repositoryMocks.listCloudSessionSummaries.mock.calls.filter(([options]) => options?.q === 'first')).toHaveLength(1);
      expect(repositoryMocks.listCloudFavoriteSummaries.mock.calls.filter(([options]) => options?.q === 'first')).toHaveLength(1);
    });
    const historySearchCallsBeforeFavorite = repositoryMocks.listCloudSessionSummaries.mock.calls
      .filter(([options]) => options?.q === 'first').length;
    const favoriteSearchCallsBeforeFavorite = repositoryMocks.listCloudFavoriteSummaries.mock.calls
      .filter(([options]) => options?.q === 'first').length;

    repositoryMocks.favoriteCloudSession.mockResolvedValueOnce(serverFavorite);
    await act(async () => {
      await getHook().favoriteSession(first);
    });
    await vi.waitFor(() => {
      expect(repositoryMocks.listCloudSessionSummaries.mock.calls
        .filter(([options]) => options?.q === 'first').length)
        .toBe(historySearchCallsBeforeFavorite + 1);
      expect(repositoryMocks.listCloudFavoriteSummaries.mock.calls
        .filter(([options]) => options?.q === 'first').length)
        .toBe(favoriteSearchCallsBeforeFavorite + 1);
    });

    repositoryMocks.unfavoriteCloudSession.mockResolvedValueOnce(serverUnfavorite);
    await act(async () => {
      await getHook().unfavoriteSession(serverFavorite);
    });
    await vi.waitFor(() => {
      expect(repositoryMocks.listCloudSessionSummaries.mock.calls
        .filter(([options]) => options?.q === 'first').length)
        .toBe(historySearchCallsBeforeFavorite + 2);
      expect(repositoryMocks.listCloudFavoriteSummaries.mock.calls
        .filter(([options]) => options?.q === 'first').length)
        .toBe(favoriteSearchCallsBeforeFavorite + 2);
    });
  });

  it('can release a favorite that only the current search collection contains', async () => {
    const searchedFavorite = favorite('searched-only', 30, 99);
    const serverSession = summary(searchedFavorite.id, searchedFavorite.updatedAt);
    repositoryMocks.listCloudFavoriteSummaries.mockResolvedValue({
      items: [searchedFavorite],
      nextCursor: null,
    });

    const { root, getHook } = await renderLibrary();
    roots.push(root);

    await act(async () => {
      getHook().favoritesSearch.setQuery('searched');
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    await vi.waitFor(() => expect(getHook().favoritesSearch.collection.items).toEqual([searchedFavorite]));

    repositoryMocks.unfavoriteCloudSession.mockResolvedValueOnce(serverSession);
    await act(async () => {
      await getHook().unfavoriteSession(searchedFavorite.id);
    });

    expect(repositoryMocks.unfavoriteCloudSession).toHaveBeenCalledWith(
      searchedFavorite.id,
      'user-1',
    );
  });

  it('keeps history summaries ordered by updatedAt after an upsert', async () => {
    const first = summary('first', 30);
    const second = summary('second', 20);
    repositoryMocks.listCloudSessionSummaries.mockResolvedValueOnce({
      items: [first, second],
      nextCursor: null,
    });

    const { root, getHook } = await renderLibrary();
    roots.push(root);
    await vi.waitFor(() => expect(repositoryMocks.listCloudSessionSummaries).toHaveBeenCalledTimes(1));

    act(() => {
      getHook().upsertHistorySummary(second);
    });

    expect(getHook().history.items).toEqual([
      first,
      second,
    ]);

    act(() => {
      getHook().upsertHistorySummary({ ...second, updatedAt: 40 });
    });

    expect(getHook().history.items).toEqual([
      { ...second, updatedAt: 40 },
      first,
    ]);
  });
});
