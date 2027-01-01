import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloudSessionSaveResult, Session } from '../../hooks/useSessions';
import { createSessionCloudSync } from '../session-cloud-sync';

const markerMocks = vi.hoisted(() => ({
  markPendingSessionSync: vi.fn(async () => undefined),
  clearPendingSessionSync: vi.fn(async () => undefined),
  markPendingSessionDelete: vi.fn(async () => undefined),
  clearPendingSessionDelete: vi.fn(async () => undefined),
}));

vi.mock('../session-sync-storage', () => markerMocks);
const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock('../analytics', () => ({ trackTelemetry: capture }));

function session(code: string, updatedAt = 1): Session {
  return {
    id: 's-1',
    title: 'Session',
    messages: [],
    code,
    createdAt: 1,
    updatedAt,
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(options: { online?: boolean } = {}) {
  let online = options.online ?? true;
  const repository = {
    listSessions: vi.fn<(_expectedUserId?: string) => Promise<Session[]>>(async () => []),
    saveSession: vi.fn<(_session: Session, _expectedUserId?: string) => Promise<CloudSessionSaveResult | void>>(async () => undefined),
    deleteSession: vi.fn<(_id: string, _expectedUserId?: string) => Promise<void>>(async () => undefined),
  };
  const statuses = new Map<string, string | undefined>();
  const onStatus = vi.fn((id: string, status: string | undefined) => {
    statuses.set(id, status);
  });
  const sync = createSessionCloudSync({
    ownerKey: 'user:user-1',
    repository,
    onStatus,
    isOnline: () => online,
  });
  return {
    repository,
    statuses,
    onStatus,
    sync,
    setOnline(value: boolean) {
      online = value;
    },
  };
}

describe('createSessionCloudSync', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops retrying a conflicting grid snapshot even on reconnect and subsequent edits', async () => {
    const { repository, statuses, sync } = setup();
    repository.saveSession.mockRejectedValue(Object.assign(new Error('changed'), { status: 409 }));
    const draft = { ...session('tempo120'), gridVersion: 2, gridSettings: null };
    sync.debounce(draft);
    await vi.advanceTimersByTimeAsync(2100);
    expect(statuses.get(draft.id)).toBe('conflict');
    sync.notifyOnline();
    sync.debounce({ ...draft, code: 'tempo96' });
    await vi.advanceTimersByTimeAsync(30000);
    await expect(sync.flush(draft.id)).rejects.toThrow();
    expect(repository.saveSession).toHaveBeenCalledTimes(1);
    expect(sync.acceptCloudSession(session('other'))).toBe(false);
    expect(markerMocks.clearPendingSessionSync).not.toHaveBeenCalled();
  });

  it('keeps a cold conflict until the exact draft is safely copied, then saves from the remote base', async () => {
    const { sync, repository } = setup();
    const draft = { ...session('120'), gridVersion: 2, gridSettings: null };
    const ids = new Set([draft.id]);
    sync.hydrate([draft], ids, new Set(), ids, ids);
    sync.notifyOnline();
    await vi.advanceTimersByTimeAsync(30000);
    expect(repository.saveSession).not.toHaveBeenCalled();
    const persist = vi.fn(async () => undefined);
    expect(await sync.releaseConflict({ ...draft }, persist)).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    await expect(sync.releaseConflict(draft, async () => { throw new Error('storage'); })).rejects.toThrow('storage');
    expect(sync.getStatus(draft.id)).toBe('conflict');
    expect(await sync.releaseConflict(draft, persist)).toBe(true);
    const remote = { ...draft, code: '96', gridVersion: 3 };
    expect(sync.acceptCloudSession(remote)).toBe(true);
    const base = sync.gridBase(remote);
    expect(base).toMatch(/^[a-f0-9]{64}$/);
    sync.debounce({ ...remote, gridVersion: 4, gridBase: '0'.repeat(64) });
    await vi.advanceTimersByTimeAsync(2100);
    expect(repository.saveSession.mock.calls[0][0]).toMatchObject({ code: '96', gridBase: base });
    expect(sync.getStatus(draft.id)).toBe('synced');
  });

  it('keeps streamed local snapshots dirty without saving them to the cloud', async () => {
    const { repository, statuses, sync } = setup();

    sync.noteLocal(session('first', 1));
    sync.noteLocal(session('latest', 2));
    await Promise.resolve();

    expect(repository.saveSession).not.toHaveBeenCalled();
    expect(markerMocks.markPendingSessionSync).toHaveBeenCalledOnce();
    expect(statuses.get('s-1')).toBe('dirty');
  });

  it('coalesces a manual edit burst into one latest save after two seconds', async () => {
    const { repository, statuses, sync } = setup();

    sync.debounce(session('a', 1));
    sync.debounce(session('ab', 2));
    await vi.advanceTimersByTimeAsync(1999);
    expect(repository.saveSession).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
    expect(repository.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ab' }),
      'user-1',
    );
    expect(markerMocks.clearPendingSessionSync).toHaveBeenCalledWith(
      'user:user-1',
      's-1',
    );
    expect(statuses.get('s-1')).toBe('synced');
  });

  it('does not mark a newer local version synced when an older request finishes', async () => {
    const firstSave = deferred();
    const { repository, statuses, sync } = setup();
    repository.saveSession.mockImplementationOnce(() => firstSave.promise);

    sync.noteLocal(session('old', 1));
    const checkpoint = sync.checkpoint(session('old', 1));
    await Promise.resolve();
    expect(statuses.get('s-1')).toBe('saving');

    sync.noteLocal(session('new', 2));
    firstSave.resolve();
    await checkpoint;

    expect(statuses.get('s-1')).toBe('dirty');
    expect(markerMocks.clearPendingSessionSync).not.toHaveBeenCalled();
  });

  it('coalesces duplicate checkpoints for the same local version', async () => {
    const activeSave = deferred();
    const { repository, sync } = setup();
    repository.saveSession.mockImplementationOnce(() => activeSave.promise);
    const snapshot = session('same version');

    sync.noteLocal(snapshot);
    const first = sync.checkpoint(snapshot);
    const duplicate = sync.checkpoint(snapshot);
    await Promise.resolve();

    activeSave.resolve();
    await Promise.all([first, duplicate]);

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
  });

  it('lets flush reuse an in-flight checkpoint for the same local version', async () => {
    const activeSave = deferred();
    const { repository, sync } = setup();
    repository.saveSession.mockImplementationOnce(() => activeSave.promise);
    const snapshot = session('same terminal version');

    sync.noteLocal(snapshot);
    const checkpoint = sync.checkpoint(snapshot);
    await Promise.resolve();
    const flush = sync.flush('s-1');

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
    activeSave.resolve();
    await Promise.all([checkpoint, flush]);

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
  });

  it('keeps work offline and checkpoints it when connectivity returns', async () => {
    const { repository, statuses, sync, setOnline } = setup({ online: false });

    sync.debounce(session('offline'));
    await vi.advanceTimersByTimeAsync(2000);

    expect(repository.saveSession).not.toHaveBeenCalled();
    expect(statuses.get('s-1')).toBe('offline');

    setOnline(true);
    sync.notifyOnline();
    await vi.runAllTimersAsync();

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
    expect(statuses.get('s-1')).toBe('synced');
    expect(capture.mock.calls.filter(([event]) => event === 'session_sync_changed').map(([, fields]) => fields.state))
      .toEqual(['offline', 'synced']);
    expect(capture).toHaveBeenCalledWith('session_sync_changed', expect.objectContaining({
      state: 'synced', outcome: 'recovered',
    }), expect.any(Object));
    expect(capture.mock.calls.filter(([event]) => event === 'session_save_finished')).toHaveLength(1);
  });

  it('schedules retry without rejecting a creative checkpoint but lets flush surface failure', async () => {
    const error = new Error('temporary outage');
    const { repository, statuses, sync } = setup();
    repository.saveSession.mockRejectedValue(error);

    sync.noteLocal(session('latest'));
    await expect(sync.checkpoint(session('latest'))).resolves.toBeUndefined();

    expect(statuses.get('s-1')).toBe('retrying');
    expect(capture).toHaveBeenCalledWith('session_save_finished', expect.objectContaining({
      target: 'cloud', outcome: 'failed', error_code: 'unknown',
    }), expect.any(Object));
    await expect(sync.flush('s-1')).rejects.toBe(error);
  });

  it('rejects a checkpoint after disposal without creating an unhandled retry', async () => {
    const { sync } = setup();
    sync.dispose();

    await expect(sync.checkpoint(session('disposed')))
      .rejects.toThrow('disposed');
  });

  it('cancels an old terminal save retry when a newer streamed version arrives', async () => {
    const { repository, sync } = setup();
    repository.saveSession
      .mockRejectedValueOnce(new Error('temporary outage'))
      .mockResolvedValue(undefined);

    const completedTurn = session('completed turn', 1);
    sync.noteLocal(completedTurn);
    await sync.checkpoint(completedTurn);
    expect(repository.saveSession).toHaveBeenCalledTimes(1);

    sync.noteLocal(session('next turn partial reasoning', 2));
    await vi.advanceTimersByTimeAsync(30_000);

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
  });

  it('retries a failed durable marker write before saving the snapshot', async () => {
    const markerError = new Error('IndexedDB quota');
    markerMocks.markPendingSessionSync
      .mockRejectedValueOnce(markerError)
      .mockResolvedValue(undefined);
    const { repository, statuses, sync } = setup();
    const snapshot = session('latest');

    sync.noteLocal(snapshot);
    await expect(sync.checkpoint(snapshot)).resolves.toBeUndefined();

    expect(repository.saveSession).not.toHaveBeenCalled();
    expect(statuses.get('s-1')).toBe('retrying');

    await vi.advanceTimersByTimeAsync(1000);

    expect(markerMocks.markPendingSessionSync).toHaveBeenCalledTimes(2);
    expect(repository.saveSession).toHaveBeenCalledWith(snapshot, 'user-1');
    expect(statuses.get('s-1')).toBe('synced');
  });

  it('retries a streamed snapshot marker without turning it into a cloud checkpoint', async () => {
    markerMocks.markPendingSessionSync
      .mockRejectedValueOnce(new Error('IndexedDB busy'))
      .mockResolvedValue(undefined);
    const { repository, statuses, sync } = setup();

    sync.noteLocal(session('partial reasoning'));
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(markerMocks.markPendingSessionSync).toHaveBeenCalledTimes(2);
    expect(repository.saveSession).not.toHaveBeenCalled();
    expect(statuses.get('s-1')).toBe('dirty');
  });

  it('persists a delete tombstone before waiting for an active save and clears it only after delete succeeds', async () => {
    const activeSave = deferred();
    const { repository, sync } = setup();
    repository.saveSession.mockImplementationOnce(() => activeSave.promise);

    sync.noteLocal(session('old'));
    void sync.checkpoint(session('old'));
    await Promise.resolve();

    const deletion = sync.deleteSession('s-1');
    await Promise.resolve();

    expect(markerMocks.markPendingSessionDelete).toHaveBeenCalledWith(
      'user:user-1',
      's-1',
    );
    expect(repository.deleteSession).not.toHaveBeenCalled();

    activeSave.resolve();
    await deletion;

    expect(repository.deleteSession).toHaveBeenCalledWith('s-1', 'user-1');
    expect(markerMocks.clearPendingSessionDelete).toHaveBeenCalledWith(
      'user:user-1',
      's-1',
    );
  });

  it('deletes the local row after the tombstone and before clearing the remote delete', async () => {
    const { repository, sync } = setup();
    const deleteLocal = vi.fn(async () => undefined);

    await sync.deleteSession('s-1', deleteLocal);

    expect(markerMocks.markPendingSessionDelete.mock.invocationCallOrder[0])
      .toBeLessThan(deleteLocal.mock.invocationCallOrder[0]);
    expect(deleteLocal.mock.invocationCallOrder[0])
      .toBeLessThan(repository.deleteSession.mock.invocationCallOrder[0]);
    expect(repository.deleteSession.mock.invocationCallOrder[0])
      .toBeLessThan(markerMocks.clearPendingSessionDelete.mock.invocationCallOrder[0]);
  });

  it('notifies only after a remote delete succeeds and retries the notification once', async () => {
    const { repository, sync } = setup();
    const remoteError = new Error('temporary outage');
    const onCloudDeleted = vi.fn();
    repository.deleteSession
      .mockRejectedValueOnce(remoteError)
      .mockResolvedValue(undefined);

    await expect(sync.deleteSession('s-1', undefined, onCloudDeleted)).rejects.toBe(remoteError);
    expect(onCloudDeleted).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);

    expect(repository.deleteSession).toHaveBeenCalledTimes(2);
    expect(onCloudDeleted).toHaveBeenCalledOnce();
  });

  it('retries strict local deletion before ever deleting the remote row', async () => {
    const { repository, sync } = setup();
    const deleteLocal = vi.fn(async () => {
      throw new Error('IndexedDB delete failed');
    });

    await expect(sync.deleteSession('s-1', deleteLocal)).rejects.toThrow(
      'IndexedDB delete failed',
    );
    sync.notifyOnline();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(deleteLocal.mock.calls.length).toBeGreaterThan(1);
    expect(repository.deleteSession).not.toHaveBeenCalled();
    expect(markerMocks.clearPendingSessionDelete).not.toHaveBeenCalled();
  });

  it('retries a failed delete marker before deleting local or remote state', async () => {
    markerMocks.markPendingSessionDelete
      .mockRejectedValueOnce(new Error('settings store busy'))
      .mockResolvedValue(undefined);
    const { repository, sync } = setup();
    const deleteLocal = vi.fn(async () => undefined);

    await expect(sync.deleteSession('s-1', deleteLocal)).rejects.toThrow(
      'settings store busy',
    );
    expect(deleteLocal).not.toHaveBeenCalled();
    expect(repository.deleteSession).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);

    expect(markerMocks.markPendingSessionDelete).toHaveBeenCalledTimes(2);
    expect(deleteLocal).toHaveBeenCalledOnce();
    expect(repository.deleteSession).toHaveBeenCalledWith('s-1', 'user-1');
    expect(markerMocks.clearPendingSessionDelete).toHaveBeenCalledWith(
      'user:user-1',
      's-1',
    );
  });

  it('hydrates clean, dirty, and deleted sessions without leaking a deleted status', async () => {
    const { statuses, sync } = setup();

    sync.hydrate(
      [
        session('clean'),
        { ...session('dirty'), id: 's-2' },
      ],
      new Set(['s-2']),
      new Set(['s-3']),
    );
    await Promise.resolve();

    expect(statuses.get('s-1')).toBe('synced');
    expect(statuses.get('s-2')).toMatch(/dirty|saving|synced/);
    expect(statuses.has('s-3')).toBe(false);
  });

  it('refuses a cloud detail while the working copy is still on its way up', async () => {
    const { repository, statuses, sync } = setup();
    const local = session('local edit');

    sync.noteLocal(local);
    await Promise.resolve();
    expect(statuses.get('s-1')).toBe('dirty');

    expect(sync.acceptCloudSession({ ...local, title: 'cloud copy' })).toBe(false);
    expect(statuses.get('s-1')).toBe('dirty');

    // The refused read changed nothing: the pending save still carries the
    // local code up.
    await sync.flush('s-1');
    expect(repository.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'local edit' }),
      'user-1',
    );
  });

  it('accepts one authoritative cloud detail without hydrating unrelated sessions', async () => {
    const { repository, statuses, sync } = setup();
    const cloudSession = session('cloud detail', 10);
    const acceptCloudSession = (sync as unknown as {
      acceptCloudSession: (value: Session) => void;
    }).acceptCloudSession;

    acceptCloudSession(cloudSession);

    expect(statuses.get('s-1')).toBe('synced');
    sync.noteLocal({ ...cloudSession, title: 'Renamed' });
    await sync.checkpoint({ ...cloudSession, title: 'Renamed' });

    expect(repository.saveSession).toHaveBeenCalledTimes(1);
    expect(repository.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Renamed' }),
      'user-1',
    );
  });

  it('tracks cloud baseline accurately across degraded grid saves so post-migration writes avoid 409', async () => {
    const { sessionStamp } = await import('../session-transfer');
    const { repository, statuses, sync } = setup();
    const initial = session('setcps(0.5)', 10);
    sync.acceptCloudSession(initial);

    const sixEight = { source: 'a'.repeat(64), n: 6, d: 8 };
    const sevenEight = { source: 'a'.repeat(64), n: 7, d: 8 };

    // 1. Missing column: cloud persists body only without gridSettings.
    repository.saveSession.mockResolvedValueOnce({ gridDegraded: 'column' });
    const afterMeter: Session = { ...initial, gridSettings: sixEight, gridVersion: 1, updatedAt: 11 };
    sync.debounce(afterMeter);
    await vi.advanceTimersByTimeAsync(2100);
    expect(statuses.get(initial.id)).toBe('synced');

    // 2. Migration completes: next save sends gridBase matching the cloud row (no gridSettings).
    repository.saveSession.mockResolvedValueOnce(undefined);
    const afterCodeEdit: Session = { ...afterMeter, code: 'setcps(0.6)', updatedAt: 12 };
    sync.debounce(afterCodeEdit);
    await vi.advanceTimersByTimeAsync(2100);
    expect(repository.saveSession).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        code: 'setcps(0.6)',
        gridSettings: sixEight,
        gridVersion: 1,
        gridBase: sessionStamp({ ...afterMeter, gridSettings: undefined, gridVersion: undefined, gridBase: undefined }),
      }),
      'user-1',
    );
    expect(statuses.get(initial.id)).toBe('synced');

    // 3. Missing RPC after column already persisted v1: next edit degrades body-only while keeping v1 as cloud grid baseline.
    repository.saveSession.mockResolvedValueOnce({ gridDegraded: 'rpc' });
    const afterSecondMeter: Session = { ...afterCodeEdit, gridSettings: sevenEight, gridVersion: 2, updatedAt: 13 };
    sync.debounce(afterSecondMeter);
    await vi.advanceTimersByTimeAsync(2100);
    expect(statuses.get(initial.id)).toBe('synced');

    // 4. RPC migration completes: next edit's gridBase matches the body + previously persisted v1 grid.
    repository.saveSession.mockResolvedValueOnce(undefined);
    const afterFinalEdit: Session = { ...afterSecondMeter, title: 'Final', updatedAt: 14 };
    sync.debounce(afterFinalEdit);
    await vi.advanceTimersByTimeAsync(2100);
    expect(repository.saveSession).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        title: 'Final',
        gridSettings: sevenEight,
        gridVersion: 2,
        gridBase: sessionStamp({ ...afterSecondMeter, gridSettings: sixEight, gridVersion: 1, gridBase: undefined }),
      }),
      'user-1',
    );
    expect(statuses.get(initial.id)).toBe('synced');
  });

  it('reconciles a cold-hydrated baseline to cloud truth while ignoring stale reads after a confirmed save', async () => {
    const { sessionStamp } = await import('../session-transfer');
    const { repository, statuses, sync } = setup();
    const sevenEight = { source: 'a'.repeat(64), n: 7, d: 8 };
    const cloudTruth = session('setcps(120/60/4)', 10);
    const hydratedLocal: Session = { ...cloudTruth, gridSettings: sevenEight, gridVersion: 1, updatedAt: 11 };

    // Cold open from IndexedDB with no pending sync marker.
    sync.hydrate([hydratedLocal], new Set(), new Set(), new Set([hydratedLocal.id]));
    expect(sync.needsHydratedCloudBase(hydratedLocal.id)).toBe(true);
    expect(sync.reconcileHydratedCloudBase(cloudTruth)).toBe(true);
    expect(sync.needsHydratedCloudBase(hydratedLocal.id)).toBe(false);
    expect(sync.gridBase(hydratedLocal)).toBe(sessionStamp(cloudTruth));

    // Next edit after migrations complete uses the real cloud baseline and succeeds.
    const edited: Session = { ...hydratedLocal, code: 'setcps(96/60/4)', updatedAt: 12 };
    sync.debounce(edited);
    await vi.advanceTimersByTimeAsync(2100);
    expect(repository.saveSession).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'setcps(96/60/4)',
        gridSettings: sevenEight,
        gridVersion: 1,
        gridBase: sessionStamp(cloudTruth),
      }),
      'user-1',
    );
    expect(statuses.get(hydratedLocal.id)).toBe('synced');

    // A stale cloud read arriving after a real non-degraded save must not downgrade confirmed.
    expect(sync.reconcileHydratedCloudBase(cloudTruth)).toBe(false);
    expect(sync.gridBase(edited)).toBe(sessionStamp(edited));
  });
});
