import { afterEach, describe, expect, it, vi } from 'vitest';

const fsHooks = vi.hoisted(() => ({
  mkdir: undefined as ((...args: unknown[]) => Promise<unknown>) | undefined,
  rm: undefined as ((...args: unknown[]) => Promise<unknown>) | undefined,
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    mkdir: (...args: Parameters<typeof actual.mkdir>) =>
      fsHooks.mkdir ? fsHooks.mkdir(...args) : actual.mkdir(...args),
    rm: (...args: Parameters<typeof actual.rm>) =>
      fsHooks.rm ? fsHooks.rm(...args) : actual.rm(...args),
  };
});

import { NativeRouter, type Wake } from '../server/codex/native-router';

const baseWake: Wake = {
  sessionId: '["user:a","song"]',
  runId: 'fault-run',
  webTurnId: 'web-fault',
  sequence: 1,
  phase: 'decision',
  locale: 'zh',
  input: JSON.stringify({
    messages: [{ role: 'user', content: JSON.stringify({ message: '查谱子' }) }],
    functions: [],
  }),
  adminId: 'a',
};

afterEach(() => {
  fsHooks.mkdir = undefined;
  fsHooks.rm = undefined;
  vi.useRealTimers();
});

describe('NativeRouter init filesystem fault isolation (QA #1a)', () => {
  it('converges on time at 180_000ms even when both mkdir and cleanup rm hang indefinitely, and settles immediately on external cancel', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const mkdirGate = Promise.withResolvers<void>();
    const rmGate = Promise.withResolvers<void>();
    const mkdirCalled = Promise.withResolvers<void>();
    let rmCalls = 0;

    fsHooks.mkdir = () => {
      mkdirCalled.resolve();
      return mkdirGate.promise;
    };
    fsHooks.rm = () => {
      rmCalls++;
      return rmGate.promise;
    };

    const router = new NativeRouter(async () => ({ engine: 'codex' }), vi.fn());
    try {
      let settled = false;
      const p = router.wake(baseWake, new AbortController().signal, vi.fn(), 'dummy').then(val => {
        settled = true;
        return val;
      });
      await mkdirCalled.promise;

      await vi.advanceTimersByTimeAsync(179_999);
      expect(settled).toBe(false);

      // At 180_000ms, must return locked fallback immediately WITHOUT blocking on hung rm!
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const parsed = JSON.parse(await p) as { reply: string };
      expect(parsed.reply).toContain('尚未完成资料查询');
      expect(rmCalls).toBeGreaterThanOrEqual(1);

      // Now verify external cancellation also returns AbortError immediately while mkdir & rm hang
      const mkdirGate2 = Promise.withResolvers<void>();
      const mkdirCalled2 = Promise.withResolvers<void>();
      fsHooks.mkdir = () => {
        mkdirCalled2.resolve();
        return mkdirGate2.promise;
      };
      const stop = new AbortController();
      const p2 = router.wake({ ...baseWake, runId: 'fault-cancel' }, stop.signal, vi.fn(), 'dummy');
      await mkdirCalled2.promise;
      stop.abort(new DOMException('user cancelled', 'AbortError'));
      await expect(p2).rejects.toMatchObject({ name: 'AbortError' });

      // Release hung gates so background cleanup finishes cleanly with zero unhandled rejections
      mkdirGate.resolve();
      mkdirGate2.resolve();
      rmGate.resolve();
      await Promise.resolve();
    } finally {
      fsHooks.mkdir = undefined;
      fsHooks.rm = undefined;
      mkdirGate.resolve();
      rmGate.resolve();
      await router.drain();
    }
  });
});
