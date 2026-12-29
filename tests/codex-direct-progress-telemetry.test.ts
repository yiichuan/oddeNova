import { afterEach, describe, expect, it, vi } from 'vitest';
import { channel } from 'node:diagnostics_channel';
import { attachDecisionLogger, type DecisionSummary } from '../server/codex/diagnostics';
import { NativeRouter, type Wake } from '../server/codex/native-router';
import { conductConversation } from '../src/services/conversation';
import { CodexResearch } from '../src/services/codex-research';
import { groupRouterProcess } from '../src/components/conversation/router-progress-display';
import type { ChatMessage } from '../src/hooks/useChat';
import type { ProgressEvent } from '../src/agent/loop';
import type { RouterProgress } from '../src/agent/progress';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Direct research progress publishing & sanitized decision telemetry', () => {
  it('emits localized, deduplicated research milestones immediately even when serialized narration tail is blocked, caps at 4 rows, never sets studio:true, and blocks post-terminal/post-cancel appends', async () => {
    const progressGate = Promise.withResolvers<void>();
    const progressModelCalls = vi.fn();
    const events: ProgressEvent[] = [];
    const decisionGate = Promise.withResolvers<void>();

    const signal = new AbortController().signal;
    const req = {
      ref: { sessionId: 's', messageId: 'm', turnId: 't1' },
      text: '找《江南》谱子',
      uiLanguage: 'zh' as const,
      current: { code: '' },
      signal,
      onProgress: (e: ProgressEvent) => events.push(e),
      nativeRouter: (phase: 'decision' | 'progress' | 'delivery') => ({
        managesRouterRequest: true,
        async chatWithTools() {
          if (phase === 'progress') {
            progressModelCalls();
            // Simulate blocked tail / slow progress narration
            await progressGate.promise;
            return { content: '[{"index":0,"title":"重复播报","detail":"不应重复"}]', toolCalls: [] };
          }
          if (phase === 'decision') {
            // Emit research events WHILE decision is still running (before decisionGate resolves!)
            req.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'started' }, 'router');
            // Duplicate start should be deduplicated
            req.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'started' }, 'router');
            // 1st source batch
            req.codexResearch!.receive({
              type: 'research', action: 'search', cached: false, durationMs: 20, id: 'a'.repeat(64),
              record: {
                query: '江南 简谱',
                answer: '找到两页',
                sources: [
                  { url: 'https://example.com/1', title: '江南简谱 1' },
                  { url: 'javascript:bad', title: 'Bad URL filtered' },
                ],
              },
            }, 'router');
            // Cached hit MUST NOT fake a new row
            req.codexResearch!.receive({
              type: 'research', action: 'search', cached: true, durationMs: 1, id: 'a'.repeat(64),
              record: { query: '江南 简谱', answer: 'cached', sources: [{ url: 'https://example.com/1', title: '江南简谱 1' }] },
            }, 'router');
            // 2nd search with no sources
            req.codexResearch!.receive({
              type: 'research', action: 'search', cached: false, durationMs: 15, id: 'b'.repeat(64),
              record: { query: '江南 高清', answer: '', sources: [] },
            }, 'router');
            // Failed open
            req.codexResearch!.receive({ type: 'researchStatus', action: 'open', phase: 'failed' }, 'router');
            // 5th distinct milestone (must be dropped by max-4 cap!)
            req.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'failed' }, 'router');

            await decisionGate.promise;
            return { content: '已查到候选谱子', toolCalls: [] };
          }
          return { content: '已查到候选谱子', toolCalls: [] };
        },
      }),
    } as Parameters<typeof conductConversation>[0];
    req.codexResearch = new CodexResearch(req, [], () => {}, true);

    const runPromise = conductConversation(req, {
      demo: false,
      voice: () => ({ name: 'v', block: '' }),
      describeImages: vi.fn(),
      readHummingTake: vi.fn(),
      soundingEvents: vi.fn(),
      findCandidateSound: vi.fn(),
    });

    // BEFORE decision completes and while progress tail is blocked, direct research progress MUST already be visible!
    await vi.waitFor(() => {
      const directRows = events.filter((e): e is Extract<ProgressEvent, { kind: 'router_progress' }> => e.kind === 'router_progress');
      expect(directRows).toHaveLength(4);
    });

    const directEntries: RouterProgress[] = events
      .filter((e): e is Extract<ProgressEvent, { kind: 'router_progress' }> => e.kind === 'router_progress')
      .map(e => e.entry);

    // Max 4 rows, localized zh, NO studio: true, safe sources extracted (javascript: filtered out!)
    expect(directEntries).toHaveLength(4);
    expect(directEntries.every(entry => !entry.studio)).toBe(true);
    expect(directEntries[0].title).toContain('联网查找');
    expect(directEntries[1].sources).toEqual([{ url: 'https://example.com/1', title: '江南简谱 1' }]);
    expect(directEntries[2].title).toContain('未找到可用来源');
    expect(directEntries[3].title).toContain('网页打开失败');

    // Release decision and blocked progress tail -> no duplicates, no post-terminal rows!
    decisionGate.resolve();
    progressGate.resolve();
    const res = await runPromise;
    expect(res).toEqual({ kind: 'reply', route: 'reply', text: '已查到候选谱子' });

    // Late event after terminal decision MUST be ignored!
    req.codexResearch.receive({ type: 'researchStatus', action: 'search', phase: 'failed' }, 'router');
    const finalRows = events.filter(e => e.kind === 'router_progress');
    expect(finalRows).toHaveLength(4);
    // Same facts were NOT forwarded to slow model narration!
    expect(progressModelCalls).not.toHaveBeenCalled();

    // Verify groupRouterProcess archives direct rows cleanly and computes duration accurately
    const archived: ChatMessage[] = [
      { id: 'u1', role: 'user', content: '找《江南》谱子', timestamp: 1_000 },
      ...directEntries.map((entry, idx) => ({
        id: `p-${idx}`, role: 'progress' as const, content: entry.title, timestamp: 2_000 + idx * 1_000, routerProgress: entry,
      })),
      { id: 'a1', role: 'assistant', content: '已查到候选谱子', timestamp: 16_000 },
    ];
    const grouped = groupRouterProcess(archived);
    expect(grouped.groups.get('p-0')?.entries).toHaveLength(4);
    expect(grouped.groups.get('p-0')?.seconds).toBe(15);
  });

  it('publishes sanitized decision telemetry on oddenova.codex.decision without leaking queries, URLs, raw text, tokens, attachments, or user/session IDs', async () => {
    const decisionChannel = channel('oddenova.codex.decision');
    const published: DecisionSummary[] = [];
    const loggedLines: string[] = [];
    const onDecision = (msg: unknown) => published.push(msg as DecisionSummary);
    decisionChannel.subscribe(onDecision);
    const detachLogger = attachDecisionLogger(line => loggedLines.push(line));

    const SECRET_QUERY = 'SECRET_QUERY_MARKER_991';
    const SECRET_URL = 'https://secret-host.example/SECRET_PATH_992';
    const SECRET_TEXT = 'SECRET_MODEL_TEXT_993';
    const SECRET_USER = 'SECRET_ADMIN_994';
    const SECRET_SESSION = 'SECRET_SONG_995';
    const SECRET_TOKEN = 'SECRET_API_KEY_996';

    const router = new NativeRouter(async () => ({ engine: 'codex' }), async (_thread, wake) => {
      wake.onResearch?.({
        type: 'research', action: 'search', cached: false, durationMs: 12, id: 'e'.repeat(64),
        record: { query: SECRET_QUERY, answer: SECRET_TEXT, sources: [{ url: SECRET_URL, title: 'Secret' }] },
      });
      return JSON.stringify({ reply: SECRET_TEXT });
    });

    try {
      const wake: Wake = {
        entry: 'router',
        adminId: SECRET_USER,
        sessionId: JSON.stringify(['user:' + SECRET_USER, SECRET_SESSION]),
        webTurnId: 'SECRET_TURN_997',
        runId: 'SECRET_RUN_998',
        sequence: 1,
        phase: 'decision',
        locale: 'en',
        input: JSON.stringify({ messages: [{ role: 'user', content: JSON.stringify({ message: SECRET_QUERY }) }] }),
        read: vi.fn(),
      };
      await router.wake(wake, new AbortController().signal, vi.fn(), SECRET_TOKEN);

      expect(published).toHaveLength(1);
      expect(loggedLines).toHaveLength(1);
      expect(loggedLines[0]).toMatch(/^\[codex\.decision\] \{/);

      const summary = published[0];
      expect(summary.trace).toMatch(/^[a-f0-9-]{36}$/);
      expect(summary.phase).toBe('decision');
      expect(summary.entry).toBe('router');
      expect(summary.delivery).toBe('normal');
      expect(summary.firstStopReason).toBe('completed');
      expect(summary.queueMs).toBeGreaterThanOrEqual(0);
      expect(summary.initMs).toBeGreaterThanOrEqual(0);
      expect(summary.totalMs).toBeGreaterThanOrEqual(0);

      const serialized = JSON.stringify(published) + '\n' + loggedLines.join('\n');
      for (const secret of [SECRET_QUERY, SECRET_URL, SECRET_TEXT, SECRET_USER, SECRET_SESSION, SECRET_TOKEN, 'SECRET_TURN_997', 'SECRET_RUN_998']) {
        expect(serialized).not.toContain(secret);
      }
    } finally {
      detachLogger();
      decisionChannel.unsubscribe(onDecision);
      await router.drain();
    }
  });

  it('localizes direct research progress in English and suppresses any progress after user cancellation', async () => {
    const controller = new AbortController();
    const events: ProgressEvent[] = [];
    const req = {
      ref: { sessionId: 's-en', messageId: 'm-en', turnId: 't-en' },
      text: 'Find Canon score',
      uiLanguage: 'en' as const,
      current: { code: '' },
      signal: controller.signal,
      onProgress: (e: ProgressEvent) => events.push(e),
      nativeRouter: (phase: 'decision' | 'progress' | 'delivery') => ({
        managesRouterRequest: true,
        async chatWithTools() {
          if (phase === 'decision') {
            req.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'started' }, 'router');
            controller.abort(new DOMException('cancelled', 'AbortError'));
            // Must NOT emit anything after cancellation!
            req.codexResearch!.receive({
              type: 'research', action: 'search', cached: false, durationMs: 10, id: 'f'.repeat(64),
              record: { query: 'Canon', answer: 'Found', sources: [{ url: 'https://example.com/canon', title: 'Canon' }] },
            }, 'router');
            controller.signal.throwIfAborted();
          }
          return { content: 'never', toolCalls: [] };
        },
      }),
    } as Parameters<typeof conductConversation>[0];
    req.codexResearch = new CodexResearch(req, [], () => {}, true);

    await expect(conductConversation(req, {
      demo: false,
      voice: () => ({ name: 'v', block: '' }),
      describeImages: vi.fn(),
      readHummingTake: vi.fn(),
      soundingEvents: vi.fn(),
      findCandidateSound: vi.fn(),
    })).rejects.toMatchObject({ name: 'AbortError' });

    const progressRows = events
      .filter((e): e is Extract<ProgressEvent, { kind: 'router_progress' }> => e.kind === 'router_progress')
      .map(e => e.entry);
    expect(progressRows).toHaveLength(1);
    expect(progressRows[0].title).toBe('Searching the web for references');
    expect(progressRows[0].studio).toBeUndefined();
  });

  it.each(['zh', 'en'] as const)('gives open and find distinct visible copy and deduplicates identical display entries across grouping (%s)', async locale => {
    const events: ProgressEvent[] = [];
    const req = {
      ref: { sessionId: `s-dedupe-${locale}`, messageId: `m-dedupe-${locale}`, turnId: `t-dedupe-${locale}` },
      text: locale === 'zh' ? '查谱子' : 'Find score',
      uiLanguage: locale,
      current: { code: '' },
      signal: new AbortController().signal,
      onProgress: (e: ProgressEvent) => events.push(e),
      nativeRouter: (phase: 'decision' | 'progress' | 'delivery') => ({
        managesRouterRequest: true,
        async chatWithTools() {
          if (phase === 'decision') {
            req.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'started' }, 'router');
            req.codexResearch!.receive({ type: 'researchStatus', action: 'search', phase: 'started' }, 'router');
            req.codexResearch!.receive({ type: 'researchStatus', action: 'open', phase: 'started' }, 'router');
            req.codexResearch!.receive({ type: 'researchStatus', action: 'find', phase: 'started' }, 'router');
            req.codexResearch!.receive({ type: 'researchStatus', action: 'open', phase: 'failed' }, 'router');
            req.codexResearch!.receive({ type: 'researchStatus', action: 'find', phase: 'failed' }, 'router');
            return { content: 'done', toolCalls: [] };
          }
          return { content: 'done', toolCalls: [] };
        },
      }),
    } as Parameters<typeof conductConversation>[0];
    req.codexResearch = new CodexResearch(req, [], () => {}, true);

    await conductConversation(req, {
      demo: false,
      voice: () => ({ name: 'v', block: '' }),
      describeImages: vi.fn(),
      readHummingTake: vi.fn(),
      soundingEvents: vi.fn(),
      findCandidateSound: vi.fn(),
    });

    const entries = events
      .filter((e): e is Extract<ProgressEvent, { kind: 'router_progress' }> => e.kind === 'router_progress')
      .map(e => e.entry);
    // Capped at 4 rows, and every single visible entry has a distinct title/detail/action combination!
    expect(entries).toHaveLength(4);
    const titles = entries.map(e => e.title);
    expect(new Set(titles).size).toBe(entries.length);
    const displayFingerprints = entries.map(e => JSON.stringify([e.toolAction, e.title, e.detail]));
    expect(new Set(displayFingerprints).size).toBe(entries.length);

    // Grouping after reload retains all 4 distinct rows with zero visible duplicates
    const grouped = groupRouterProcess([
      { id: 'u', role: 'user', content: req.text, timestamp: 1000 },
      ...entries.map((entry, idx) => ({
        id: `p${idx}`, role: 'progress' as const, content: entry.title, timestamp: 2000 + idx * 1000, routerProgress: entry,
      })),
      { id: 'a', role: 'assistant', content: 'done', timestamp: 8000 },
    ]);
    const groupedTitles = grouped.groups.get('p0')!.entries.map(m => m.routerProgress!.title);
    expect(groupedTitles).toHaveLength(4);
    expect(new Set(groupedTitles).size).toBe(4);
  });
});
