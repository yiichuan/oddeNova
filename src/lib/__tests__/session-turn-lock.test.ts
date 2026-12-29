import { describe, expect, it, vi } from 'vitest';
import { withSessionTurnLock } from '../session-turn-lock';
import { mapTurnSubmissionErrorKey, TurnSubmissionError } from '../errors';
import type { Session } from '../../hooks/useSessions';

const session: Session = {
  id: 'one', code: 's("bd")', messages: [], title: 'Song', createdAt: 1, updatedAt: 1,
};

function mockLocks(): Pick<LockManager, 'request'> {
  const active = new Set<string>();
  return {
    request: async (name: string, _options: LockOptions, callback: LockGrantedCallback<unknown>) => {
      if (active.has(name)) return callback(null);
      active.add(name);
      try {
        return await callback({ name, mode: 'exclusive' });
      } finally {
        active.delete(name);
      }
    },
  } as Pick<LockManager, 'request'>;
}

describe('routed session turn lock', () => {
  it('rejects a simultaneous send from another tab before running or saving it', async () => {
    const locks = mockLocks();
    let finish!: () => void;
    const running = new Promise<void>(resolve => { finish = resolve; });
    const read = async () => session;
    const first = withSessionTurnLock('guest', session, read, () => running, locks);
    const sendFromOtherTab = vi.fn(async () => undefined);
    try {
      const rejection = await withSessionTurnLock('guest', session, read, sendFromOtherTab, locks).catch((err) => err);
      expect(rejection).toBeInstanceOf(TurnSubmissionError);
      expect((rejection as TurnSubmissionError).code).toBe('busy_in_another_tab');
      expect(mapTurnSubmissionErrorKey(rejection)).toBe('agentTurnBusyInAnotherTab');
      expect(sendFromOtherTab).not.toHaveBeenCalled();
    } finally {
      finish();
      await first;
    }
    await withSessionTurnLock('guest', session, read, sendFromOtherTab, locks);
    expect(sendFromOtherTab).toHaveBeenCalledOnce();
  });

  it('rejects a stale tab after a different tab finishes', async () => {
    const latest = { ...session, code: 's("hh")' };
    const submit = vi.fn(async () => undefined);
    const rejection = await withSessionTurnLock('guest', session, async () => latest, submit, mockLocks()).catch((err) => err);
    expect(rejection).toBeInstanceOf(TurnSubmissionError);
    expect((rejection as TurnSubmissionError).code).toBe('changed_in_another_tab');
    expect(mapTurnSubmissionErrorKey(rejection)).toBe('agentTurnChangedInAnotherTab');
    expect(submit).not.toHaveBeenCalled();
  });

  it('keeps separate session ids independent', async () => {
    const locks = mockLocks();
    let finish!: () => void;
    const running = new Promise<void>(resolve => { finish = resolve; });
    const first = withSessionTurnLock('guest', session, async () => session, () => running, locks);
    try {
      await expect(withSessionTurnLock('guest', { ...session, id: 'two' }, async () => null, async () => 'ready', locks))
        .resolves.toBe('ready');
    } finally {
      finish();
      await first;
    }
  });
});

it('keeps the same-page gate from preflight through checkpoint without Web Locks', async () => {
  let release!: () => void;
  let checkpoint!: () => void;
  const preflight = new Promise<void>(resolve => { release = resolve; });
  const completed = new Promise<void>(resolve => { checkpoint = resolve; });
  const read = async () => session;
  const retry = vi.fn(async () => {});
  const send = withSessionTurnLock('guest', session, read, async () => { await preflight; await completed; });
  try {
    await expect(withSessionTurnLock('guest', session, read, retry)).rejects.toBeInstanceOf(TurnSubmissionError);
    release();
    await expect(withSessionTurnLock('guest', session, read, retry)).rejects.toBeInstanceOf(TurnSubmissionError);
    expect(retry).not.toHaveBeenCalled();
  } finally {
    release();
    checkpoint();
    await send;
  }
  await withSessionTurnLock('guest', session, read, retry);
  expect(retry).toHaveBeenCalledOnce();
});
