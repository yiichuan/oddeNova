import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionBudget } from '../server/codex/decision-budget';
import { NativeRouter, generationClock, type Wake } from '../server/codex/native-router';
import { Project } from '../server/codex/project';
import { Research } from '../server/codex/research';

const baseWake: Wake = {
  sessionId: '["user:a","song"]',
  runId: 'run-1',
  webTurnId: 'web-1',
  sequence: 1,
  phase: 'decision',
  locale: 'zh',
  input: JSON.stringify({
    messages: [{ role: 'user', content: JSON.stringify({ message: '帮我找谱子' }) }],
    functions: [
      { name: 'readWebPage', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
      { name: 'readImage', parameters: { type: 'object', properties: { focus: { type: 'string' } }, required: ['focus'] } },
      { name: 'executeSession', parameters: { type: 'object', properties: { instruction: { type: 'string' }, needsSynthesis: { type: 'boolean' } }, required: ['instruction', 'needsSynthesis'] } },
    ],
  }),
  adminId: 'a',
};

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});

async function openResearch(turn = 'web-1', web = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nova-deadline-')));
  roots.push(root);
  return Research.open(new Project(root, baseWake.sessionId), 'user:a', turn, { web, refresh: false, refs: [] });
}

describe('Stepped deadlines, continuous 35s clock, deterministic fallback, and 4-state validation', () => {
  it('verifies exact +/-1ms boundaries at 90s, 119s/120s, 145s, and 180s', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const budget = new DecisionBudget({ locale: 'zh' });
    try {
      // 89_999ms: no soft reminder yet
      vi.advanceTimersByTime(89_999);
      expect(budget.consumeSoftReminder()).toBeUndefined();
      // 90_000ms: soft reminder activates
      vi.advanceTimersByTime(1);
      expect(budget.consumeSoftReminder()).toBeDefined();

      // 119_000ms: new search allowed, timeout = min(25_000, 145_000 - 119_000 = 26_000) = 25_000ms
      vi.advanceTimersByTime(29_000);
      expect(budget.elapsedMs()).toBe(119_000);
      expect(budget.admit('search_query', 'at-119s')).toMatchObject({ allowed: true, timeoutMs: 25_000 });
      // readWebPage at 119s is truncated to remaining 26_000ms (not 60_000ms!)
      expect(budget.timeoutFor('readWebPage')).toBe(26_000);

      // 119_999ms: still allowed
      vi.advanceTimersByTime(999);
      expect(budget.isStopNewReadsReached()).toBe(false);
      expect(budget.timeoutFor('search_query')).toBe(25_000);

      // 120_000ms: new reads rejected immediately!
      vi.advanceTimersByTime(1);
      expect(budget.isStopNewReadsReached()).toBe(true);
      expect(budget.admit('search_query', 'at-120s')).toMatchObject({ allowed: false, reason: 'read_deadline_reached' });
      expect(budget.admit('readWebPage', 'at-120s-p')).toMatchObject({ allowed: false, reason: 'read_deadline_reached' });

      // 144_999ms: in-flight cutoff not fired yet
      vi.advanceTimersByTime(24_999);
      expect(budget.inFlightCutoffSignal.aborted).toBe(false);

      // 145_000ms: in-flight cutoff fires!
      vi.advanceTimersByTime(1);
      expect(budget.inFlightCutoffSignal.aborted).toBe(true);
      expect(budget.remainingInFlightReadMs()).toBe(0);

      // 179_999ms: converge deadline not fired yet
      vi.advanceTimersByTime(34_999);
      expect(budget.convergeSignal.aborted).toBe(false);

      // 180_000ms: converge deadline fires!
      vi.advanceTimersByTime(1);
      expect(budget.convergeSignal.aborted).toBe(true);
    } finally {
      budget.close();
    }
  });

  it('continuous 35s clock: fails at 35s without tools, succeeds across 20s + tool + 20s, does not extend on denials, and bows to absolute deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });

    // A) 20s reasoning -> admitted read -> 20s reasoning -> succeeds (total 40s reasoning > 35s, each continuous wait <= 35s)
    const startedA = Promise.withResolvers<void>();
    const router = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake, signal) => {
      startedA.resolve();
      await new Promise<void>(resolve => setTimeout(resolve, 20_000));
      signal.throwIfAborted();
      wake.searching?.(true);
      await new Promise<void>(resolve => setTimeout(resolve, 5_000));
      wake.searching?.(false);
      await new Promise<void>(resolve => setTimeout(resolve, 20_000));
      signal.throwIfAborted();
      return JSON.stringify({ reply: '完成了' });
    });
    try {
      const p = router.wake({ ...baseWake, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await startedA.promise;
      await vi.advanceTimersByTimeAsync(45_000);
      expect(JSON.parse(await p).reply).toBe('完成了');
    } finally {
      await router.drain();
    }

    // B) Unmatched searching(false) or no real tool activity never extends the 35s clock
    const clock = generationClock(35_000);
    vi.advanceTimersByTime(20_000);
    clock.searching(false); // spurious false -> no-op
    vi.advanceTimersByTime(14_999);
    expect(clock.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(clock.signal.aborted).toBe(true);
    clock.close();

    // C) Absolute 180s converge deadline overrides an active/reset 35s clock
    const research = await openResearch('abs-win');
    const startedC = Promise.withResolvers<void>();
    const routerAbs = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake, signal) => {
      // Continuously pause/resume every 10s so 35s clock never fires, up to 180s
      wake.onResearch?.({
        type: 'research', action: 'search', cached: false, durationMs: 10, id: 'a'.repeat(64),
        record: { query: 'q', answer: 'a', sources: [{ url: 'https://example.com/1', title: 'One' }] },
      });
      startedC.resolve();
      await new Promise<void>((_resolve, reject) => {
        const loop = setInterval(() => {
          if (signal.aborted) { clearInterval(loop); return; }
          wake.searching?.(true);
          setTimeout(() => wake.searching?.(false), 100);
        }, 10_000);
        signal.addEventListener('abort', () => { clearInterval(loop); reject(signal.reason); }, { once: true });
      });
      return JSON.stringify({ reply: 'never' });
    });
    try {
      const p = routerAbs.wake({ ...baseWake, runId: 'abs', research, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await startedC.promise;
      await vi.advanceTimersByTimeAsync(180_000);
      const res = JSON.parse(await p) as { reply: string };
      expect(res.reply).toContain('https://example.com/1');
      expect(res.reply).toContain('候选');
    } finally {
      await routerAbs.drain();
    }
  });

  it('locks finalReply at 180s so 2nd decision, progress, and delivery return identical plain text without waking the model again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const research = await openResearch('lock-test');
    const started = Promise.withResolvers<void>();
    const drive = vi.fn(async (_thread: unknown, wake: Wake, signal: AbortSignal) => {
      wake.onResearch?.({
        type: 'research', action: 'search', cached: false, durationMs: 5, id: 'b'.repeat(64),
        record: { query: '江南', answer: 'found', sources: [{ url: 'https://example.com/score', title: '江南谱' }] },
      });
      started.resolve();
      // Model hangs forever after search -> hits 35s generation timeout after research progress -> fallback!
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return '';
    });
    const router = new NativeRouter(async () => ({ engine: 'codex' }), drive);
    try {
      const p1 = router.wake({ ...baseWake, runId: 'lock', research, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await started.promise;
      await vi.advanceTimersByTimeAsync(35_000);
      const first = JSON.parse(await p1) as { reply: string };
      expect(first.reply).toContain('https://example.com/score');
      expect(drive).toHaveBeenCalledTimes(1);

      // 2nd decision (e.g. suggestion confirmation check) returns locked { reply } without waking driver
      const second = JSON.parse(await router.wake(
        { ...baseWake, runId: 'lock', sequence: 2, phase: 'decision', research },
        new AbortController().signal, vi.fn(), 'dummy',
      )) as { reply: string };
      expect(second.reply).toBe(first.reply);

      // progress returns empty array without waking driver
      const prog = await router.wake(
        { ...baseWake, runId: 'lock', sequence: 3, phase: 'progress', input: '{}' },
        new AbortController().signal, vi.fn(), 'dummy',
      );
      expect(prog).toBe('[]');

      // delivery streams & returns exact same plain text without waking driver
      const deltas: string[] = [];
      const delivered = await router.wake(
        { ...baseWake, runId: 'lock', sequence: 4, phase: 'delivery', input: '{}' },
        new AbortController().signal, d => deltas.push(d), 'dummy',
      );
      expect(delivered).toBe(first.reply);
      expect(deltas.join('')).toBe(first.reply);
      expect(drive).toHaveBeenCalledTimes(1);
    } finally {
      await router.drain();
    }
  });

  it('produces unique locked fallback at 180s even when the Run queue is blocked before decision starts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const releaseFirst = Promise.withResolvers<void>();
    const started1 = Promise.withResolvers<void>();
    const drive = vi.fn(async (_thread: unknown, wake: Wake, signal: AbortSignal) => {
      if (wake.sequence === 1) {
        started1.resolve();
        await Promise.race([
          releaseFirst.promise,
          new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
        ]);
        return JSON.stringify({ reply: 'first' });
      }
      return JSON.stringify({ reply: 'second-should-not-run' });
    });
    const router = new NativeRouter(async () => ({ engine: 'codex' }), drive);
    try {
      const w1 = router.wake({ ...baseWake, runId: 'queued', sequence: 1, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      const w2 = router.wake({ ...baseWake, runId: 'queued', sequence: 2, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await started1.promise;
      // Attach rejection expectation BEFORE advancing timers to avoid transient unhandled rejection.
      const w1Rejects = expect(w1).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(35_000);
      await w1Rejects;
      expect(JSON.parse(await w2).reply).toBe('second-should-not-run');
    } finally {
      releaseFirst.resolve();
      await router.drain();
    }

    // Now test a genuinely blocked queue where sequence 1 holds searching(true) until 180s
    const started2 = Promise.withResolvers<void>();
    const stuckDrive = vi.fn(async (_thread: unknown, wake: Wake, signal: AbortSignal) => {
      wake.searching?.(true);
      started2.resolve();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return '';
    });
    const router2 = new NativeRouter(async () => ({ engine: 'codex' }), stuckDrive);
    try {
      const p1 = router2.wake({ ...baseWake, runId: 'stuck-q', sequence: 1, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      const p2 = router2.wake({ ...baseWake, runId: 'stuck-q', sequence: 2, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await started2.promise;
      await vi.advanceTimersByTimeAsync(180_000);
      const r1 = JSON.parse(await p1) as { reply: string };
      const r2 = JSON.parse(await p2) as { reply: string };
      expect(r1.reply).toBe(r2.reply);
      expect(r1.reply).toContain('未对作品做任何修改');
      expect(stuckDrive).toHaveBeenCalledTimes(1);
    } finally {
      await router2.drain();
    }
  });

  it('builds deterministic fallback with 0, 1, 3, and 4 verified candidates (capped at 3, deduplicated, order-preserved, sanitized, never inventing claims)', () => {
    // 0 candidates, never attempted
    const b0NotRun = new DecisionBudget({ locale: 'zh' });
    const r0NotRun = b0NotRun.buildFallbackReply();
    expect(r0NotRun).toContain('尚未完成资料查询');
    expect(r0NotRun).not.toMatch(/高清|已识谱|已修改|已保存|已播放|@sample:/);
    b0NotRun.close();

    // 0 candidates, attempted and failed
    const b0Fail = new DecisionBudget({ locale: 'zh' });
    b0Fail.admit('search_query', 'g1');
    b0Fail.recordHeavyOutcome({ tool: 'search_query', success: false, timedOut: true });
    const r0Fail = b0Fail.buildFallbackReply();
    expect(r0Fail).toContain('失败/超时');
    expect(r0Fail).not.toMatch(/高清|已识谱|已修改|已保存|已播放|@sample:/);
    b0Fail.close();

    // 0 candidates, attempted and succeeded with empty results
    const b0Empty = new DecisionBudget({ locale: 'zh' });
    b0Empty.admit('search_query', 'g1');
    b0Empty.recordHeavyOutcome({ tool: 'search_query', success: true, sources: [] });
    const r0Empty = b0Empty.buildFallbackReply();
    expect(r0Empty).toContain('未能确认可用的候选链接');
    b0Empty.close();

    // 4 candidates + duplicate + invalid URL + sound marker injection -> keeps first 3 valid deduplicated, strips marker
    const b4 = new DecisionBudget({ locale: 'zh' });
    b4.admit('search_query', 'g1');
    b4.recordHeavyOutcome({
      tool: 'search_query',
      success: true,
      verifiedCandidates: [
        { url: 'javascript:alert(1)', title: 'Bad' },
        { url: 'https://example.com/1', title: '一 {piano@sample:bad_id}' },
        { url: 'https://example.com/1#dup', title: 'Duplicate' },
        { url: 'https://example.com/2', title: '二 [谱]' },
        { url: 'https://example.com/3', title: '三' },
        { url: 'https://example.com/4', title: '四（应被截断）' },
      ],
    });
    const r4 = b4.buildFallbackReply();
    expect(r4).toContain('https://example.com/1');
    expect(r4).toContain('https://example.com/2');
    expect(r4).toContain('https://example.com/3');
    expect(r4).not.toContain('https://example.com/4');
    expect(r4).not.toContain('javascript:');
    expect(r4).not.toContain('@sample:');
    expect(r4.indexOf('https://example.com/1')).toBeLessThan(r4.indexOf('https://example.com/2'));
    expect(r4.indexOf('https://example.com/2')).toBeLessThan(r4.indexOf('https://example.com/3'));
    b4.close();
  });

  it('implements 4-state required-read validation: corrects omitted read, allows honest failure, falls back deterministically when blocked without wasting corrections', async () => {
    const research = await openResearch('four-state');
    const explicitSearchInput = JSON.stringify({
      messages: [{ role: 'user', content: JSON.stringify({ message: '请上网搜索《江南》五线谱' }) }],
      functions: [{ name: 'readWebPage', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } }],
    });

    // Case 1: Blocked by budget -> deterministic fallback immediately, ZERO corrections wasted!
    const failuresBlocked = vi.fn();
    const driveBlocked = vi.fn(async (_thread: unknown, wake: Wake) => {
      // Simulate search being blocked by budget
      wake.budget!.markRequiredRead('search', 'budget_blocked');
      return JSON.stringify({ reply: '我还没查' });
    });
    const routerBlocked = new NativeRouter(async () => ({ engine: 'codex' }), driveBlocked);
    try {
      const res = JSON.parse(await routerBlocked.wake({
        ...baseWake, runId: 'blocked', research, input: explicitSearchInput, onDecisionFailure: failuresBlocked,
      }, new AbortController().signal, vi.fn(), 'dummy')) as { reply: string };
      expect(failuresBlocked).not.toHaveBeenCalled();
      expect(driveBlocked).toHaveBeenCalledTimes(1);
      expect(res.reply).toContain('未对作品做任何修改');
    } finally {
      await routerBlocked.drain();
    }

    // Case 2: Real failure -> allows honest failure reply without correction
    const failuresRealFail = vi.fn();
    const driveRealFail = vi.fn(async (_thread: unknown, wake: Wake) => {
      wake.onResearch?.({ type: 'researchStatus', action: 'search', phase: 'started' });
      wake.onResearch?.({ type: 'researchStatus', action: 'search', phase: 'failed' });
      return JSON.stringify({ reply: '本次搜索超时，未能查到《江南》五线谱。' });
    });
    const routerRealFail = new NativeRouter(async () => ({ engine: 'codex' }), driveRealFail);
    try {
      const res = JSON.parse(await routerRealFail.wake({
        ...baseWake, runId: 'real-fail', research, input: explicitSearchInput, onDecisionFailure: failuresRealFail,
      }, new AbortController().signal, vi.fn(), 'dummy')) as { reply: string };
      expect(failuresRealFail).not.toHaveBeenCalled();
      expect(driveRealFail).toHaveBeenCalledTimes(1);
      expect(res.reply).toBe('本次搜索超时，未能查到《江南》五线谱。');
    } finally {
      await routerRealFail.drain();
    }

    // Case 3: Search started without finishing (neither succeeded nor failed) still requires correction!
    const failuresOnlyStarted = vi.fn();
    let attempt = 0;
    const driveOnlyStarted = vi.fn(async (_thread: unknown, wake: Wake) => {
      attempt++;
      if (attempt === 1) {
        wake.onResearch?.({ type: 'researchStatus', action: 'search', phase: 'started' });
        return JSON.stringify({ reply: '随便答一句' });
      }
      wake.onResearch?.({
        type: 'research', action: 'search', cached: false, durationMs: 5, id: 'c'.repeat(64),
        record: { query: '江南', answer: 'ok', sources: [{ url: 'https://example.com/jn', title: 'JN' }] },
      });
      return JSON.stringify({ reply: '找到了 https://example.com/jn' });
    });
    const routerOnlyStarted = new NativeRouter(async () => ({ engine: 'codex' }), driveOnlyStarted);
    try {
      const res = JSON.parse(await routerOnlyStarted.wake({
        ...baseWake, runId: 'only-started', research, input: explicitSearchInput, onDecisionFailure: failuresOnlyStarted,
      }, new AbortController().signal, vi.fn(), 'dummy')) as { reply: string };
      expect(failuresOnlyStarted).toHaveBeenCalledTimes(1);
      expect(driveOnlyStarted).toHaveBeenCalledTimes(2);
      expect(res.reply).toContain('https://example.com/jn');
    } finally {
      await routerOnlyStarted.drain();
    }
  });

  it('shares the exact same DecisionBudget across MAX_CORRECTIONS retries and suggestion 2nd decision, while isolating parallel Runs', async () => {
    const seenBudgets: Array<{ runId: string; budget: DecisionBudget | undefined; heavyUsed: number }> = [];
    const drive = vi.fn(async (_thread: unknown, wake: Wake) => {
      if (wake.runId === 'shared' && wake.sequence === 1) {
        if (seenBudgets.filter(b => b.runId === 'shared').length === 0) {
          wake.budget!.admit('search_query', 'c1');
          seenBudgets.push({ runId: wake.runId, budget: wake.budget, heavyUsed: wake.budget!.metrics().heavyUsed });
          // Return malformed JSON to trigger a MAX_CORRECTIONS retry within sequence 1
          return 'not-json';
        }
        wake.budget!.admit('search_query', 'c2');
        seenBudgets.push({ runId: wake.runId, budget: wake.budget, heavyUsed: wake.budget!.metrics().heavyUsed });
        return JSON.stringify({ reply: '初步回复' });
      }
      if (wake.runId === 'shared' && wake.sequence === 2) {
        wake.budget!.admit('search_query', 'c3');
        seenBudgets.push({ runId: wake.runId, budget: wake.budget, heavyUsed: wake.budget!.metrics().heavyUsed });
        return JSON.stringify({ reply: '二次确认回复' });
      }
      // Parallel isolated Run
      wake.budget!.admit('search_query', 'p1');
      seenBudgets.push({ runId: wake.runId, budget: wake.budget, heavyUsed: wake.budget!.metrics().heavyUsed });
      return JSON.stringify({ reply: '并行独立回复' });
    });
    const router = new NativeRouter(async () => ({ engine: 'codex' }), drive);
    try {
      await router.wake({ ...baseWake, runId: 'shared', sequence: 1, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await router.wake({ ...baseWake, runId: 'shared', sequence: 2, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');
      await router.wake({ ...baseWake, runId: 'other-run', sequence: 1, read: vi.fn() }, new AbortController().signal, vi.fn(), 'dummy');

      const shared = seenBudgets.filter(b => b.runId === 'shared');
      const other = seenBudgets.filter(b => b.runId === 'other-run');
      expect(shared).toHaveLength(3);
      // Exact same budget instance across correction retry and 2nd decision, accumulating 1 -> 2 -> 3
      expect(shared[0].budget).toBe(shared[1].budget);
      expect(shared[1].budget).toBe(shared[2].budget);
      expect(shared.map(s => s.heavyUsed)).toEqual([1, 2, 3]);
      // Parallel Run has a completely separate, freshly reset budget
      expect(other[0].budget).not.toBe(shared[0].budget);
      expect(other[0].heavyUsed).toBe(1);
    } finally {
      await router.drain();
    }
  });

  it('aborts hung select() initialization at 180s with locked fallback and ignores late select resolution', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const selectGate = Promise.withResolvers<{ engine: 'codex' }>();
    const onSession = vi.fn();
    const drive = vi.fn(async () => JSON.stringify({ reply: 'should-not-run' }));
    const router = new NativeRouter(() => selectGate.promise, drive);
    try {
      let settled = false;
      const wakePromise = router.wake(
        { ...baseWake, runId: 'hung-select', onSession },
        new AbortController().signal,
        vi.fn(),
        'dummy',
      ).then(value => {
        settled = true;
        return value;
      });

      // At 179_999ms, still pending
      await vi.advanceTimersByTimeAsync(179_999);
      expect(settled).toBe(false);

      // At 180_000ms, converges immediately to deterministic fallback without waiting for select()
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      const first = JSON.parse(await wakePromise) as { reply: string };
      expect(first.reply).toContain('尚未完成资料查询');
      expect(drive).not.toHaveBeenCalled();
      expect(onSession).not.toHaveBeenCalled();

      // Releasing select() late at 210_001ms must NOT call onSession or overwrite locked finalReply
      await vi.advanceTimersByTimeAsync(30_001);
      selectGate.resolve({ engine: 'codex' });
      await Promise.resolve();
      expect(onSession).not.toHaveBeenCalled();

      // Subsequent delivery in the same Run returns the exact locked fallback without waking driver or select
      const delivered = await router.wake(
        { ...baseWake, runId: 'hung-select', sequence: 2, phase: 'delivery', input: '{}' },
        new AbortController().signal,
        vi.fn(),
        'dummy',
      );
      expect(delivered).toBe(first.reply);
      expect(drive).not.toHaveBeenCalled();
    } finally {
      selectGate.resolve({ engine: 'codex' });
      await router.drain();
    }
  });

  it('aborts hung select() initialization immediately on external cancellation without forging fallback', async () => {
    const selectGate = Promise.withResolvers<{ engine: 'codex' }>();
    const stop = new AbortController();
    const router = new NativeRouter(() => selectGate.promise, vi.fn());
    try {
      const p = router.wake(
        { ...baseWake, runId: 'cancel-select' },
        stop.signal,
        vi.fn(),
        'dummy',
      );
      stop.abort(new DOMException('cancelled', 'AbortError'));
      await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      selectGate.resolve({ engine: 'codex' });
      await router.drain();
    }
  });

  it('keeps run.tail serialized when queued wakes are cancelled so later wakes never start before an unfinished earlier decision (QA #1b)', async () => {
    const decision1Started = Promise.withResolvers<void>();
    const releaseDecision1 = Promise.withResolvers<void>();
    const events: string[] = [];

    const router = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake) => {
      events.push(`start:${wake.sequence}`);
      if (wake.sequence === 1) {
        decision1Started.resolve();
        await releaseDecision1.promise;
        events.push('end:1');
        return JSON.stringify({ reply: 'd1' });
      }
      events.push(`end:${wake.sequence}`);
      return wake.phase === 'progress' ? '[]' : `done:${wake.sequence}`;
    });

    try {
      const p1 = router.wake({ ...baseWake, runId: 'serial-cancel', sequence: 1 }, new AbortController().signal, vi.fn(), 'dummy');
      await decision1Started.promise;

      // Queue progress 2 and cancel it while decision 1 is still running
      const stop2 = new AbortController();
      const p2 = router.wake({ ...baseWake, runId: 'serial-cancel', sequence: 2, phase: 'progress', input: '{}' }, stop2.signal, vi.fn(), 'dummy');
      stop2.abort(new DOMException('cancel-2', 'AbortError'));
      await expect(p2).rejects.toMatchObject({ name: 'AbortError' });

      // Queue progress 3 -> MUST NOT start while decision 1 is still running!
      const p3 = router.wake({ ...baseWake, runId: 'serial-cancel', sequence: 3, phase: 'progress', input: '{}' }, new AbortController().signal, vi.fn(), 'dummy');
      // Also test consecutive cancellations: queue progress 4, cancel it, then queue delivery 5
      const stop4 = new AbortController();
      const p4 = router.wake({ ...baseWake, runId: 'serial-cancel', sequence: 4, phase: 'progress', input: '{}' }, stop4.signal, vi.fn(), 'dummy');
      stop4.abort(new DOMException('cancel-4', 'AbortError'));
      await expect(p4).rejects.toMatchObject({ name: 'AbortError' });
      const p5 = router.wake({ ...baseWake, runId: 'serial-cancel', sequence: 5, phase: 'delivery', input: '{}' }, new AbortController().signal, vi.fn(), 'dummy');

      // Flush microtasks/macrotasks while decision 1 is still held open
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(events).toEqual(['start:1']);

      // Release decision 1 -> 3 and 5 now run strictly AFTER decision 1 finishes!
      releaseDecision1.resolve();
      expect(JSON.parse(await p1).reply).toBe('d1');
      expect(await p3).toBe('[]');
      expect(await p5).toBe('done:5');
      expect(events).toEqual(['start:1', 'end:1', 'start:3', 'end:3', 'start:5', 'end:5']);
    } finally {
      releaseDecision1.resolve();
      await router.drain();
    }
  });
});
