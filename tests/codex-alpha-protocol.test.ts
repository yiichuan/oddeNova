import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { alphaCommands, alphaRelay } from '../server/codex/alpha-search';
import { DecisionBudget } from '../server/codex/decision-budget';
import { Project } from '../server/codex/project';
import { Research } from '../server/codex/research';

let root: string;
const scope = { web: true, refresh: false, refs: [] };
const openResearch = (turn = 'turn-1') => Research.open(new Project(root, '["user:a","s"]'), 'user:a', turn, scope);

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'nova-alpha-proto-')));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

function findCachedCodex01771(): string | undefined {
  const npxDir = join(homedir(), '.npm', '_npx');
  if (!existsSync(npxDir)) return undefined;
  for (const entry of readdirSync(npxDir)) {
    const pkgPath = join(npxDir, entry, 'node_modules', '@openai', 'codex', 'package.json');
    const binPath = join(npxDir, entry, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(pkgPath) && existsSync(binPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        if (pkg.version === '0.177.1') return binPath;
      } catch { /* ignore */ }
    }
  }
  return undefined;
}

describe('alphaRelay & alphaCommands protocol hardening', () => {
  it('handles mixed batch over loopback HTTP 200: preserves successes, times out slow subcommand, rejects over-budget, blocks unknown ops without piggybacking, keeps control text out of Research', async () => {
    const store = await openResearch('mixed');
    const budget = new DecisionBudget({
      locale: 'zh',
      limits: { maxNative: 2, maxHeavy: 4, nativeSubcommandTimeoutMs: 60 },
    });
    const notify = vi.fn();
    const searching = vi.fn();
    const forwardedBodies: Record<string, unknown>[] = [];
    const nativeFetch = globalThis.fetch;

    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.deepseek.com/alpha/search') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        forwardedBodies.push(body);
        const q = body.commands?.search_query?.[0]?.q;
        if (q === 'slow-query') {
          await new Promise((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
          });
        }
        return new Response(JSON.stringify({
          output: JSON.stringify([{ query: q, results: [{ url: `https://example.com/${q}`, title: `Title ${q}`, snippet: 'Score' }] }]),
          results: [{ command: { q }, status: 'success' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return nativeFetch(input, init);
    });

    const relay = await alphaRelay('key', store, notify, new AbortController().signal, searching, { budget, locale: 'zh' });
    try {
      const res = await nativeFetch(relay.url + 'alpha/search', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + relay.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: { region: 'cn' },
          max_output_tokens: 1024,
          commands: {
            response_length: 'short',
            search_query: [
              { q: 'ok-1', recency: 'month' },
              { q: 'slow-query' },
              { q: 'over-budget' },
            ],
            image_query: [{ q: 'hd-score' }],
            click: [{ id: 1 }],
          },
        }),
      });
      // Must return HTTP 200 (never 502) so CLI does not retry the whole batch 5 times.
      expect(res.status).toBe(200);
      const data = await res.json() as { output: string; results: { status: string; command?: Record<string, unknown> }[] };
      const rows = JSON.parse(data.output) as Array<Record<string, unknown>>;

      // Preserves exact order: ok-1 success, slow-query timeout, over-budget denial, unsupported image_query, unsupported click
      expect(rows).toHaveLength(5);
      expect(rows[0]).toMatchObject({ query: 'ok-1' });
      expect(rows[1]).toMatchObject({ error: 'search_timeout', query: 'slow-query' });
      expect(rows[2]).toMatchObject({ error: 'native_budget_exhausted', query: 'over-budget' });
      expect(rows[3]).toMatchObject({ error: 'unsupported_operation', operation: 'image_query' });
      expect(rows[4]).toMatchObject({ error: 'unsupported_operation', operation: 'click' });
      expect(data.results.map(r => r.status)).toEqual(['success', 'failed', 'failed', 'failed', 'failed']);

      // Only 2 upstream calls: ok-1 and slow-query. over-budget, image_query, click NEVER hit upstream!
      expect(forwardedBodies).toHaveLength(2);
      for (const forwarded of forwardedBodies) {
        expect(forwarded.settings).toEqual({ region: 'cn' });
        expect(forwarded.max_output_tokens).toBe(1024);
        const cmds = forwarded.commands as Record<string, unknown>;
        expect(cmds.response_length).toBe('short');
        expect(cmds).not.toHaveProperty('image_query');
        expect(cmds).not.toHaveProperty('click');
      }
      expect((forwardedBodies[0].commands as { search_query: { recency?: string }[] }).search_query[0].recency).toBe('month');

      // Control rows NEVER enter Research or verified candidates!
      expect(store.list()).toHaveLength(1);
      expect(budget.candidates).toEqual([{ url: 'https://example.com/ok-1', title: 'Title ok-1' }]);
      // searching(true/false) only ran for the 2 real admitted upstream attempts (not the denied 3rd!)
      expect(searching.mock.calls).toEqual([[true], [false], [true], [false]]);
    } finally {
      relay.close();
      budget.close();
    }
  });

  it('bounds body decode stalls by subcommand timeout, does NOT apply 25s search timeout to /responses, and propagates unrecoverable 401/403 errors', async () => {
    const store = await openResearch('body-stall');
    const budget = new DecisionBudget({
      locale: 'en',
      limits: { nativeSubcommandTimeoutMs: 50 },
    });
    const nativeFetch = globalThis.fetch;

    // Spin up a real local server acting as DeepSeek upstream so body streaming stall is genuinely exercised.
    const upstream = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/responses') {
          // Takes 120ms (> 50ms search subcommand timeout!) -> must STILL succeed!
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true }));
          }, 120);
          return;
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const q = body.commands?.search_query?.[0]?.q;
        if (q === 'stall-body') {
          // Headers sent immediately, body never finishes -> must be aborted at 50ms!
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{"output":"[');
          return;
        }
        if (q === 'auth-fail') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end('unauthorized');
          return;
        }
        if (q === 'upstream-503') {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('temporarily unavailable');
        }
      });
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const addr = upstream.address() as { port: number };
    const upstreamUrl = `http://127.0.0.1:${addr.port}`;

    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://api.deepseek.com/')) {
        return nativeFetch(url.replace('https://api.deepseek.com', upstreamUrl), init);
      }
      return nativeFetch(input, init);
    });

    const relay = await alphaRelay('key', store, vi.fn(), new AbortController().signal, undefined, { budget, locale: 'en' });
    try {
      // 1) /responses slower than 50ms search cap succeeds cleanly
      const respRes = await nativeFetch(relay.url + 'responses', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + relay.token, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(respRes.status).toBe(200);
      expect(await respRes.json()).toEqual({ ok: true });

      // 2) Body decode stall + recoverable 503 synthesize HTTP 200 per-subcommand errors
      const searchRes = await nativeFetch(relay.url + 'alpha/search', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + relay.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ commands: { search_query: [{ q: 'stall-body' }, { q: 'upstream-503' }] } }),
      });
      expect(searchRes.status).toBe(200);
      const parsed = await searchRes.json() as { output: string };
      const rows = JSON.parse(parsed.output) as Array<Record<string, unknown>>;
      expect(rows[0]).toMatchObject({ error: 'search_timeout', query: 'stall-body' });
      expect(rows[1]).toMatchObject({ error: 'search_failed', query: 'upstream-503' });

      // 3) Real unrecoverable 401 auth error still propagates as non-200 (502) and stays diagnosable
      const authRes = await nativeFetch(relay.url + 'alpha/search', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + relay.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ commands: { search_query: [{ q: 'auth-fail' }] } }),
      });
      expect(authRes.status).toBe(502);
    } finally {
      relay.close();
      budget.close();
      upstream.close();
      upstream.closeAllConnections();
    }
  });

  it('keeps Session compose alphaCommands free of Router decision limits while still blocking unknown ops', async () => {
    const store = await openResearch('session-compose');
    const forward = vi.fn(async (body: { commands: Record<string, unknown> }) => {
      const q = (body.commands.search_query as { q: string }[])[0].q;
      return {
        output: JSON.stringify([{ query: q, results: [{ url: `https://example.com/${q}`, title: q, snippet: 'ok' }] }]),
        results: [{ command: { q }, status: 'success' }],
      };
    });
    // Without budget (Session compose): 15 searches all succeed (exceeding Router's 12 native cap)
    const queries = Array.from({ length: 15 }, (_, i) => ({ q: `session-q-${i}` }));
    const res = await alphaCommands({ commands: { search_query: queries, image_query: [{ q: 'x' }] } }, store, vi.fn(), forward);
    expect(forward).toHaveBeenCalledTimes(15);
    const rows = JSON.parse(res.output) as Array<Record<string, unknown>>;
    expect(rows.filter(r => r.query)).toHaveLength(15);
    expect(rows.at(-1)).toMatchObject({ error: 'unsupported_operation', operation: 'image_query' });
  });

  it('prepends soft reminder only to the model-bound output copy without polluting Research cache or candidates', async () => {
    const store = await openResearch('reminder-copy');
    const budget = new DecisionBudget({ locale: 'zh', limits: { softReminderHeavyAt: 1 } });
    try {
      const forward = vi.fn(async () => ({
        output: JSON.stringify([{ query: 'canon', results: [{ url: 'https://example.com/canon', title: 'Canon', snippet: 'Pachelbel' }] }]),
        results: [{ command: { q: 'canon' }, status: 'success' }],
      }));
      const res = await alphaCommands({ commands: { search_query: [{ q: 'canon' }] } }, store, vi.fn(), forward, { budget });
      const modelRows = JSON.parse(res.output) as Array<Record<string, unknown>>;
      expect(modelRows[0]).toMatchObject({ notice: 'converge' });
      expect(modelRows[1]).toMatchObject({ query: 'canon' });
      // Stored Research value MUST remain clean (no notice row!)
      const saved = await store.read(store.list()[0].id);
      expect(saved).not.toContain('converge');
      expect(JSON.parse(saved)).toHaveLength(1);
      expect(budget.candidates).toEqual([{ url: 'https://example.com/canon', title: 'Canon' }]);
    } finally {
      budget.close();
    }
  });

  it('rejects a queued open request submitted at 119_999ms when the concurrency slot only frees after 120_000ms (zero upstream call, HTTP 200 stop notice, in-flight ops keep running to 145s)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const store = await openResearch('boundary-120s-queue');
    const budget = new DecisionBudget({ locale: 'zh' });
    const upstreamStarted: string[] = [];
    try {
      // Occupy both heavy concurrency slots at t = 100_000ms (already in-flight before 120s!)
      vi.advanceTimersByTime(100_000);
      const release1 = await budget.acquireHeavySlot(new AbortController().signal);
      const release2 = await budget.acquireHeavySlot(new AbortController().signal);
      expect(budget.totalInFlight).toBe(2);

      // Advance to 119_999ms and submit `open` which gets admitted and queues for a concurrency slot
      vi.advanceTimersByTime(19_999);
      expect(budget.elapsedMs()).toBe(119_999);
      const openPromise = alphaCommands(
        { commands: { open: [{ ref_id: 'https://example.com/queued-at-119999' }] } },
        store,
        vi.fn(),
        async body => {
          upstreamStarted.push(JSON.stringify(body.commands));
          return {
            output: JSON.stringify([{ url: 'https://example.com/queued-at-119999', title: 'Late', content: 'Should never run' }]),
            results: [{ command: { ref_id: 'https://example.com/queued-at-119999' }, status: 'success' }],
          };
        },
        { budget, locale: 'zh' },
      );

      // Advance to 120_001ms and release one slot
      await vi.advanceTimersByTimeAsync(2);
      expect(budget.elapsedMs()).toBe(120_001);
      release1();

      // Queued `open` MUST NOT launch upstream and MUST synthesize HTTP 200 read_deadline_reached!
      const result = await openPromise;
      const rows = JSON.parse(result.output) as Array<Record<string, unknown>>;
      expect(upstreamStarted).toEqual([]);
      expect(rows).toEqual([expect.objectContaining({
        error: 'read_deadline_reached',
        ref_id: 'https://example.com/queued-at-119999',
      })]);
      expect(result.results).toEqual([{ command: { ref_id: 'https://example.com/queued-at-119999' }, status: 'failed' }]);
      // The still-in-flight slot 2 was NOT cut off at 120s (inFlightCutoffSignal still active until 145s)
      expect(budget.inFlightCutoffSignal.aborted).toBe(false);
      expect(budget.totalInFlight).toBe(1);
      release2();
      expect(budget.totalInFlight).toBe(0);
    } finally {
      budget.close();
      vi.useRealTimers();
    }
  });

  it('aborts before forward() when async Research.lookup cache miss returns after crossing 120_000ms (QA #6)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const store = await openResearch('lookup-crosses-120s');
    const budget = new DecisionBudget({ locale: 'zh' });
    const forward = vi.fn(async () => ({
      output: JSON.stringify([{ query: 'late-after-lookup', results: [{ url: 'https://example.com/late', title: 'Late', snippet: 'no' }] }]),
      results: [{ command: { q: 'late-after-lookup' }, status: 'success' }],
    }));
    const lookupSpy = vi.spyOn(store, 'lookup').mockImplementation(async () => {
      // Simulate Research.lookup taking 2ms, pushing clock from 119_999ms to 120_001ms before returning cache miss!
      vi.advanceTimersByTime(2);
      return undefined;
    });
    try {
      vi.advanceTimersByTime(119_999);
      expect(budget.elapsedMs()).toBe(119_999);

      const res = await alphaCommands(
        { commands: { search_query: [{ q: 'late-after-lookup' }] } },
        store,
        vi.fn(),
        forward,
        { budget, locale: 'zh' },
      );

      expect(lookupSpy).toHaveBeenCalledOnce();
      expect(budget.elapsedMs()).toBe(120_001);
      // MUST NOT invoke forward() after crossing 120s!
      expect(forward).not.toHaveBeenCalled();
      const rows = JSON.parse(res.output) as Array<Record<string, unknown>>;
      expect(rows).toEqual([expect.objectContaining({
        error: 'read_deadline_reached',
        query: 'late-after-lookup',
      })]);
      expect(res.results).toEqual([{ command: { q: 'late-after-lookup' }, status: 'failed' }]);
      expect(store.list()).toEqual([]);
      expect(budget.totalInFlight).toBe(0);
    } finally {
      lookupSpy.mockRestore();
      budget.close();
      vi.useRealTimers();
    }
  });

  it('verifies pinned codex-cli 0.177.1 loopback contract: synthesized HTTP 200 reaches next /responses in 1 search call without 5x retry storm', async () => {
    const codexBin = findCachedCodex01771();
    if (!codexBin) {
      // Skip cleanly in environments without cached codex-cli 0.177.1; report will state whether executed.
      return;
    }
    const store = await openResearch('cli-contract');
    const budget = new DecisionBudget({ locale: 'zh', limits: { maxNative: 0, maxHeavy: 0 } });
    const home = await realpath(await mkdtemp(join(tmpdir(), 'nova-codex-home-')));
    const workdir = await realpath(await mkdtemp(join(tmpdir(), 'nova-codex-work-')));
    const nativeFetch = globalThis.fetch;

    let responseTurns = 0;
    let secondTurnBody = '';
    let upstreamSearchHits = 0;

    const fakeUpstream = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/alpha/search') {
          upstreamSearchHits++;
          res.writeHead(500).end('should not be called when budget is 0');
          return;
        }
        if (req.url === '/responses') {
          responseTurns++;
          const bodyText = Buffer.concat(chunks).toString('utf8');
          if (responseTurns === 1) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            // Codex 0.177.1 standalone web search registers a namespace tool { type: 'namespace', name: 'web', tools: [{ name: 'run', ... }] }
            // and dispatches function_call items with { name: 'run', namespace: 'web' }!
            const fnItem = {
              id: 'fc_1',
              type: 'function_call',
              call_id: 'call_1',
              name: 'run',
              namespace: 'web',
              arguments: JSON.stringify({ search_query: [{ q: 'probe-score' }] }),
            };
            const sse = [
              `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } })}\n\n`,
              `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: fnItem })}\n\n`,
              `event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: fnItem })}\n\n`,
              `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [fnItem] } })}\n\n`,
            ].join('');
            res.end(sse);
            return;
          }
          secondTurnBody = bodyText;
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const msgItem = {
            id: 'msg_2',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: '已收束回复' }],
          };
          const sse = [
            `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: 'resp_2', status: 'in_progress' } })}\n\n`,
            `event: response.output_item.added\ndata: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: msgItem })}\n\n`,
            `event: response.output_item.done\ndata: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: msgItem })}\n\n`,
            `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_2', status: 'completed', output: [msgItem] } })}\n\n`,
          ].join('');
          res.end(sse);
          return;
        }
        res.writeHead(404).end();
      });
    });
    fakeUpstream.listen(0, '127.0.0.1');
    await once(fakeUpstream, 'listening');
    const upstreamAddr = fakeUpstream.address() as { port: number };
    const upstreamBase = `http://127.0.0.1:${upstreamAddr.port}`;

    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://api.deepseek.com/')) {
        return nativeFetch(url.replace('https://api.deepseek.com', upstreamBase), init);
      }
      return nativeFetch(input, init);
    });

    const relay = await alphaRelay('dummy-key', store, vi.fn(), new AbortController().signal, undefined, { budget, locale: 'zh' });
    let relaySearchRequests = 0;
    const proxy = createServer((req, res) => {
      if (req.url === '/alpha/search') relaySearchRequests++;
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', async () => {
        const forwarded = await nativeFetch(relay.url + (req.url ?? '').replace(/^\//, ''), {
          method: req.method,
          headers: {
            authorization: String(req.headers.authorization ?? ''),
            'content-type': String(req.headers['content-type'] ?? 'application/json'),
            accept: String(req.headers.accept ?? '*/*'),
          },
          body: Buffer.concat(chunks),
        });
        res.writeHead(forwarded.status, { 'Content-Type': forwarded.headers.get('content-type') ?? 'application/json' });
        if (forwarded.body) for await (const chunk of forwarded.body) res.write(chunk);
        res.end();
      });
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}/`;

    const child = spawn(process.execPath, [
      codexBin,
      'app-server',
      '--stdio',
      '-c', 'model_provider="deepseek"',
      '-c', 'model="deepseek-v4-pro"',
      '-c', `model_providers.deepseek={ name="DeepSeek", base_url="${proxyUrl}", wire_api="responses", env_key="DEEPSEEK_API_KEY", supports_standalone_web_search=true }`,
      '-c', 'features.standalone_web_search=true',
    ], {
      cwd: workdir,
      env: { ...process.env, CODEX_HOME: home, DEEPSEEK_API_KEY: relay.token },
    });

    try {
      const rl = createInterface({ input: child.stdout });
      let seq = 0;
      const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
      let completedText = '';
      const turnDone = Promise.withResolvers<void>();

      rl.on('line', line => {
        const msg = JSON.parse(line);
        if (msg.method && msg.id != null) {
          child.stdin.write(JSON.stringify({ id: msg.id, error: { code: -32601, message: 'Unsupported' } }) + '\n');
          return;
        }
        if (msg.method) {
          if (msg.method === 'item/completed' && msg.params?.item?.type === 'agentMessage') {
            completedText = msg.params.item.text;
          }
          if (msg.method === 'turn/completed') turnDone.resolve();
          return;
        }
        const op = pending.get(msg.id);
        if (op) {
          pending.delete(msg.id);
          if (msg.error) op.reject(Error(msg.error.message));
          else op.resolve(msg.result);
        }
      });

      const rpc = <T,>(method: string, params: Record<string, unknown> = {}) => new Promise<T>((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve: v => resolve(v as T), reject });
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      });

      await rpc('initialize', { clientInfo: { name: 'nova_test', version: '1.0' }, capabilities: { experimentalApi: true } });
      child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
      const { thread } = await rpc<{ thread: { id: string } }>('thread/start', {
        cwd: workdir,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        modelProvider: 'deepseek',
        model: 'deepseek-v4-pro',
        config: {
          project_doc_max_bytes: 0,
          web_search: 'live',
          features: { standalone_web_search: true, apps: false, multi_agent: false, shell_tool: false },
        },
        ephemeral: false,
      });
      await rpc('turn/start', {
        threadId: thread.id,
        input: [{ type: 'text', text: 'probe', text_elements: [] }],
        model: 'deepseek-v4-pro',
      });
      await turnDone.promise;

      expect(relaySearchRequests).toBe(1);
      expect(upstreamSearchHits).toBe(0);
      expect(responseTurns).toBe(2);
      expect(secondTurnBody).toContain('native_budget_exhausted');
      expect(completedText).toBe('已收束回复');
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        const exited = once(child, 'exit').catch(() => {});
        child.stdin.end();
        child.kill('SIGTERM');
        const killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
        await exited;
        clearTimeout(killTimer);
      }
      proxy.close();
      proxy.closeAllConnections();
      relay.close();
      budget.close();
      fakeUpstream.close();
      fakeUpstream.closeAllConnections();
      await rm(home, { recursive: true, force: true }).catch(() => {});
      await rm(workdir, { recursive: true, force: true }).catch(() => {});
    }
  }, 20_000);
});
