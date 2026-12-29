import { afterEach, describe, expect, it, vi } from 'vitest';
import { DECISION_BUDGET_LIMITS, DecisionBudget } from '../server/codex/decision-budget';
import { HummingFanoutLimiter } from '../shared/codex-decision';

afterEach(() => {
  vi.useRealTimers();
});

describe('DecisionBudget (Relaxed-Balanced Tier)', () => {
  it('enforces native 12/13 cap while keeping 4 heavy slots for non-native reads up to 16/17, and keeps light 4/5 independent', () => {
    const budget = new DecisionBudget({ locale: 'zh' });
    try {
      // 12 native ops admitted across mixed search_query / open / find
      for (let i = 0; i < 12; i++) {
        const tool = i % 3 === 0 ? 'search_query' : i % 3 === 1 ? 'open' : 'find';
        const res = budget.admit(tool, `batch-${i}`);
        expect(res.allowed).toBe(true);
        budget.recordHeavyOutcome({
          tool,
          success: true,
          sources: [{ url: `https://example.com/item-${i}`, title: `Item ${i}` }],
        });
      }
      // 13th native op denied
      const denied13 = budget.admit('search_query', 'batch-12');
      expect(denied13).toMatchObject({ allowed: false, reason: 'native_budget_exhausted', stopDrive: false });

      // Still 4 heavy slots available for non-native heavy reads (13..16)
      for (const [idx, tool] of (['readWebPage', 'readImage', 'readHumming', 'readWebPage'] as const).entries()) {
        const res = budget.admit(tool, `dyn-${idx}`);
        expect(res.allowed).toBe(true);
        budget.recordHeavyOutcome({ tool, success: true, contentDigest: `dig-${idx}` });
      }
      // 17th heavy op denied
      const denied17 = budget.admit('readWebPage', 'dyn-4');
      expect(denied17).toMatchObject({ allowed: false, reason: 'heavy_budget_exhausted', stopDrive: false });

      // Light bucket is completely independent: 4 allowed, 5th denied
      for (const [idx, tool] of (['pieceOverview', 'pieceContour', 'pieceNotes', 'readResearch'] as const).entries()) {
        const res = budget.admit(tool, `light-${idx}`);
        expect(res.allowed).toBe(true);
        budget.recordLightOutcome(true);
      }
      const light5 = budget.admit('pieceTime', 'light-4');
      expect(light5).toMatchObject({ allowed: false, reason: 'light_budget_exhausted', stopDrive: false });

      const metrics = budget.metrics();
      expect(metrics.nativeUsed).toBe(12);
      expect(metrics.heavyUsed).toBe(16);
      expect(metrics.lightUsed).toBe(4);
      expect(metrics.rejections).toBe(3);
    } finally {
      budget.close();
    }
  });

  it('reserves heavy slots for unfulfilled required reads so non-required reads cannot steal the last slot', () => {
    const budget = new DecisionBudget({ locale: 'en' });
    try {
      budget.setRequiredReads({ readImage: true });
      // Use 15 heavy ops (12 native + 3 readWebPage)
      for (let i = 0; i < 12; i++) {
        expect(budget.admit('search_query', `s-${i}`).allowed).toBe(true);
        budget.recordHeavyOutcome({ tool: 'search_query', success: true, sources: [{ url: `https://example.com/${i}` }] });
      }
      for (let i = 0; i < 3; i++) {
        expect(budget.admit('readWebPage', `p-${i}`).allowed).toBe(true);
        budget.recordHeavyOutcome({ tool: 'readWebPage', success: true, contentDigest: `p-${i}` });
      }
      // 16th slot is reserved for readImage! Another readWebPage must be denied.
      expect(budget.admit('readWebPage', 'p-extra')).toMatchObject({
        allowed: false,
        reason: 'reserved_for_required_read',
      });
      // readImage itself IS allowed to use the 16th slot.
      expect(budget.admit('readImage', 'img-1').allowed).toBe(true);
    } finally {
      budget.close();
    }
  });

  it('synchronously guards racing callers competing for the last slot with zero double-charging', () => {
    const budget = new DecisionBudget({ locale: 'zh', limits: { maxHeavy: 2, maxNative: 2 } });
    try {
      const results = [
        budget.admit('search_query', 'race-1'),
        budget.admit('readWebPage', 'race-2'),
        budget.admit('search_query', 'race-3'),
        budget.admit('readImage', 'race-4'),
      ];
      expect(results.filter(r => r.allowed)).toHaveLength(2);
      expect(results.filter(r => !r.allowed)).toHaveLength(2);
      expect(budget.metrics().heavyUsed).toBe(2);
      expect(budget.metrics().nativeUsed).toBe(1);
    } finally {
      budget.close();
    }
  });

  it('enforces heavy concurrency peak <= 2 across native and dynamic ops and aborts queued waiters before start', async () => {
    const budget = new DecisionBudget({ locale: 'zh' });
    const barriers = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let active = 0;
    let peak = 0;
    const started: number[] = [];
    const runOp = async (idx: number, signal: AbortSignal) => {
      const release = await budget.acquireHeavySlot(signal);
      started.push(idx);
      active++;
      peak = Math.max(peak, active);
      try {
        await barriers[idx].promise;
      } finally {
        active--;
        release();
      }
    };
    try {
      const c1 = new AbortController();
      const c2 = new AbortController();
      const c3 = new AbortController();
      const c4 = new AbortController();
      const p1 = runOp(0, c1.signal);
      const p2 = runOp(1, c2.signal);
      const p3 = runOp(2, c3.signal);
      const p4 = runOp(3, c4.signal);
      await Promise.resolve();
      expect(started).toEqual([0, 1]);
      expect(peak).toBe(2);
      // Cancel queued op 4 before a slot opens -> must NEVER start!
      c4.abort(new DOMException('cancelled', 'AbortError'));
      await expect(p4).rejects.toMatchObject({ name: 'AbortError' });
      // Release op 1 -> op 3 starts, peak stays 2
      barriers[0].resolve();
      await p1;
      await Promise.resolve();
      expect(started).toEqual([0, 1, 2]);
      expect(peak).toBe(2);
      barriers[1].resolve();
      barriers[2].resolve();
      await Promise.all([p2, p3]);
      expect(budget.metrics().maxConcurrency).toBe(2);
    } finally {
      budget.close();
    }
  });

  it('caps humming new transcriptions at 8/9 and concurrency peak 2 while reusing cached/already-transcribed takes', async () => {
    const limiter = new HummingFanoutLimiter(8, 2);
    const signal = new AbortController().signal;
    let active = 0;
    let peak = 0;
    let underlying = 0;

    // 5 cached/already-transcribed takes do NOT consume the 8 new cap
    await Promise.all(Array.from({ length: 5 }, (_, i) =>
      limiter.run(true, signal, async () => `cached-${i}`)));
    expect(limiter.stats().newUsed).toBe(0);

    // 8 new takes run with peak concurrency <= 2
    const gates = Array.from({ length: 8 }, () => Promise.withResolvers<void>());
    const tasks = gates.map((gate, i) => limiter.run(false, signal, async () => {
      underlying++;
      active++;
      peak = Math.max(peak, active);
      await gate.promise;
      active--;
      return `new-${i}`;
    }));
    await Promise.resolve();
    expect(active).toBe(2);
    expect(peak).toBe(2);
    // 9th new take is rejected synchronously/immediately without invoking task
    let ran9th = false;
    await expect(limiter.run(false, signal, async () => {
      ran9th = true;
      return 'new-9';
    })).rejects.toThrow('humming_transcription_limit_reached');
    expect(ran9th).toBe(false);

    // Release gates in waves
    for (const gate of gates) {
      gate.resolve();
      await Promise.resolve();
    }
    await Promise.all(tasks);
    expect(underlying).toBe(8);
    expect(peak).toBe(2);
    expect(limiter.stats()).toEqual({ newUsed: 8, inFlight: 0, peakConcurrency: 2 });

    // Cached takes are STILL allowed even after 8 new transcriptions are exhausted
    expect(await limiter.run(true, signal, async () => 'cached-after-cap')).toBe('cached-after-cap');
  });

  it('triggers soft reminder on 8th heavy op OR 90s first-come-first-served and deduplicates simultaneous trigger', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });

    // Case A: 8th heavy op triggers before 90s
    const byCount = new DecisionBudget({ locale: 'zh' });
    try {
      for (let i = 1; i <= 7; i++) {
        expect(byCount.admit('search_query', `g-${i}`).allowed).toBe(true);
        expect(byCount.consumeSoftReminder()).toBeUndefined();
      }
      expect(byCount.admit('search_query', 'g-8').allowed).toBe(true);
      const first = byCount.consumeSoftReminder();
      expect(first).toContain('优先核验已有候选');
      // Crossing 90s later must NOT trigger a second reminder
      vi.advanceTimersByTime(95_000);
      expect(byCount.consumeSoftReminder()).toBeUndefined();
    } finally {
      byCount.close();
    }

    // Case B: 90s triggers before 8th heavy op (89_999ms no, 90_000ms yes)
    const byTime = new DecisionBudget({ locale: 'en' });
    try {
      expect(byTime.admit('search_query', 't-1').allowed).toBe(true);
      vi.advanceTimersByTime(DECISION_BUDGET_LIMITS.softReminderMs - 1);
      expect(byTime.consumeSoftReminder()).toBeUndefined();
      vi.advanceTimersByTime(1);
      expect(byTime.consumeSoftReminder()).toContain('Prioritize verifying existing candidates');
      // Subsequent 8th heavy op must NOT emit a second reminder
      for (let i = 2; i <= 8; i++) {
        expect(byTime.admit('search_query', `t-${i}`).allowed).toBe(true);
        expect(byTime.consumeSoftReminder()).toBeUndefined();
      }
    } finally {
      byTime.close();
    }

    // Case C: Simultaneous 8th heavy op at exactly 90_000ms -> deduplicated to 1 reminder
    const simultaneous = new DecisionBudget({ locale: 'zh' });
    try {
      for (let i = 1; i <= 7; i++) {
        expect(simultaneous.admit('search_query', `s-${i}`).allowed).toBe(true);
        expect(simultaneous.consumeSoftReminder()).toBeUndefined();
      }
      vi.advanceTimersByTime(90_000);
      expect(simultaneous.admit('search_query', 's-8').allowed).toBe(true);
      expect(simultaneous.consumeSoftReminder()).toBeDefined();
      expect(simultaneous.consumeSoftReminder()).toBeUndefined();
    } finally {
      simultaneous.close();
    }
  });

  it('stops expanding search after 3 consecutive no-new-evidence outcomes, still allows candidate verification, and resets on new evidence', () => {
    const budget = new DecisionBudget({ locale: 'zh' });
    try {
      // Seed 1 valid source
      expect(budget.admit('search_query', 'g0').allowed).toBe(true);
      expect(budget.recordHeavyOutcome({
        tool: 'search_query',
        success: true,
        sources: [{ url: 'https://example.com/score-1', title: 'Score 1' }],
      })).toEqual({ hasNewEvidence: true, searchStalled: false });

      // 1st no-new: duplicate URL
      expect(budget.admit('search_query', 'g1').allowed).toBe(true);
      expect(budget.recordHeavyOutcome({
        tool: 'search_query',
        success: true,
        sources: [{ url: 'https://example.com/score-1#frag', title: 'Score 1' }],
      })).toEqual({ hasNewEvidence: false, searchStalled: false });

      // 2nd no-new: cached hit
      expect(budget.admit('search_query', 'g2').allowed).toBe(true);
      expect(budget.recordHeavyOutcome({
        tool: 'search_query',
        success: true,
        cached: true,
        sources: [{ url: 'https://example.com/new-but-cached' }],
      })).toEqual({ hasNewEvidence: false, searchStalled: false });

      // Still allowed after only 2 no-new outcomes
      expect(budget.canAdmit('search_query')).toBe(true);

      // 3rd no-new: empty / failed
      expect(budget.admit('search_query', 'g3').allowed).toBe(true);
      expect(budget.recordHeavyOutcome({
        tool: 'search_query',
        success: false,
      })).toEqual({ hasNewEvidence: false, searchStalled: true });

      // Expanding search_query is now STOPPED
      expect(budget.admit('search_query', 'g4')).toMatchObject({
        allowed: false,
        reason: 'search_stalled',
        stopDrive: false,
      });

      // Candidate verification (open / find / readWebPage / readImage / readResearch) is STILL allowed!
      expect(budget.canAdmit('open')).toBe(true);
      expect(budget.canAdmit('readWebPage')).toBe(true);
      expect(budget.canAdmit('readImage')).toBe(true);
      expect(budget.canAdmit('readResearch')).toBe(true);

      // Performing readWebPage that yields new image URLs resets the stall counter!
      expect(budget.admit('readWebPage', 'g5').allowed).toBe(true);
      expect(budget.recordHeavyOutcome({
        tool: 'readWebPage',
        success: true,
        imageUrls: ['https://example.com/score-1.png'],
      })).toEqual({ hasNewEvidence: true, searchStalled: false });

      // Search is unlocked again after genuine new evidence!
      expect(budget.admit('search_query', 'g6').allowed).toBe(true);
    } finally {
      budget.close();
    }
  });

  it('merges same-batch denials into 1 violation and stops drive on 2nd independent same-category violation without progress', () => {
    const budget = new DecisionBudget({ locale: 'zh', limits: { maxNative: 1, maxHeavy: 4 } });
    try {
      expect(budget.admit('search_query', 'b1').allowed).toBe(true);
      budget.recordHeavyOutcome({ tool: 'search_query', success: true, sources: [{ url: 'https://example.com/a' }] });

      // Batch 2 has 3 denied subcommands sharing batchId 'b2' -> counts as ONE violation, does not stopDrive yet
      for (let i = 0; i < 3; i++) {
        const res = budget.admit('search_query', 'b2');
        expect(res).toMatchObject({ allowed: false, reason: 'native_budget_exhausted', stopDrive: false });
      }
      expect(budget.driveStopSignal.aborted).toBe(false);

      // Legitimate progress (admitted readWebPage) resets violation streak!
      expect(budget.admit('readWebPage', 'p1').allowed).toBe(true);
      budget.recordHeavyOutcome({ tool: 'readWebPage', success: true, contentDigest: 'page-1' });

      // First violation after legitimate progress does not stop drive
      expect(budget.admit('search_query', 'b3')).toMatchObject({
        allowed: false,
        reason: 'native_budget_exhausted',
        stopDrive: false,
      });
      expect(budget.driveStopSignal.aborted).toBe(false);

      // 2nd independent violation with NO progress in between -> IMMEDIATELY stops drive!
      expect(budget.admit('search_query', 'b4')).toMatchObject({
        allowed: false,
        reason: 'native_budget_exhausted',
        stopDrive: true,
      });
      expect(budget.driveStopSignal.aborted).toBe(true);
      expect(budget.driveStop).toBe('repeated_violation');
    } finally {
      budget.close();
    }
  });

  it('isolates parallel Runs and resets cleanly on new Run', () => {
    const runA = new DecisionBudget({ locale: 'zh', limits: { maxNative: 1, maxHeavy: 2 } });
    const runB = new DecisionBudget({ locale: 'zh', limits: { maxNative: 1, maxHeavy: 2 } });
    try {
      expect(runA.admit('search_query', 'a1').allowed).toBe(true);
      expect(runA.admit('search_query', 'a2').allowed).toBe(false);
      // Parallel run B is completely unaffected
      expect(runB.admit('search_query', 'b1').allowed).toBe(true);
      expect(runB.metrics().rejections).toBe(0);
    } finally {
      runA.close();
      runB.close();
    }
  });

  it('maintains deterministic stall counting under out-of-order concurrent completions: slow op in flight does not starve stall detection and resets stall upon new evidence', () => {
    const budget = new DecisionBudget({ locale: 'zh' });
    try {
      // Op 1 admitted first (slow readImage still in flight)
      expect(budget.admit('readImage', 'op-1').allowed).toBe(true);
      // Ops 2, 3, 4 (fast searches) complete BEFORE op 1 with no new evidence
      for (const id of ['op-2', 'op-3', 'op-4']) {
        expect(budget.admit('search_query', id).allowed).toBe(true);
        budget.recordHeavyOutcome({ tool: 'search_query', success: true, cached: true });
      }
      // Deterministic completion order: stall triggers immediately after 3 completed no-new ops
      expect(budget.metrics().searchStalled).toBe(true);
      expect(budget.admit('search_query', 'op-5')).toMatchObject({ allowed: false, reason: 'search_stalled' });

      // Slow Op 1 now finishes out-of-order with genuine new evidence -> resets stall cleanly!
      expect(budget.recordHeavyOutcome({
        tool: 'readImage',
        success: true,
        contentDigest: 'new-score-transcription',
      })).toEqual({ hasNewEvidence: true, searchStalled: false });
      expect(budget.metrics().consecutiveNoNewEvidence).toBe(0);
      expect(budget.admit('search_query', 'op-6').allowed).toBe(true);
    } finally {
      budget.close();
    }
  });
});
