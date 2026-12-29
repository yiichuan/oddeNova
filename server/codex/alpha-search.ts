import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { ResearchEvent } from '../../shared/codex-research';
import { normalizeWebUrl } from '../../shared/web-reader';
import { DECISION_BUDGET_LIMITS, type DecisionBudget, type NativeTool } from './decision-budget';
import { digest, Research } from './research';

type Request = { commands: Record<string, unknown>; settings?: unknown; max_output_tokens?: number };
type Result = {
  query?: string;
  results?: { url: string; title: string; snippet: string }[];
  url?: string;
  title?: string;
  content?: string;
  error?: string;
  notice?: string;
  operation?: string;
  ref_id?: string;
  message?: string;
};
type RawForwardResult = { output: string; results: { status: string; command?: unknown }[] };
type ForwardFn = (body: Request, signal?: AbortSignal) => Promise<RawForwardResult>;

const endpoint = 'https://api.deepseek.com';
const SUPPORTED_OPERATIONS = new Set<NativeTool>(['search_query', 'open', 'find']);
const ALLOWED_COMMAND_OPTIONS = new Set(['response_length', 'settings', 'max_output_tokens']);

export class AlphaRecoverableError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AlphaRecoverableError';
    this.status = status;
  }
}

export class AlphaFatalError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AlphaFatalError';
    this.status = status;
  }
}

class AlphaStartBlockedError extends Error {
  readonly reason: 'read_deadline_reached' | 'search_stalled';
  readonly notice: string;
  constructor(reason: 'read_deadline_reached' | 'search_stalled', notice: string) {
    super(reason);
    this.name = 'AlphaStartBlockedError';
    this.reason = reason;
    this.notice = notice;
  }
}

export interface AlphaCommandOptions {
  budget?: DecisionBudget;
  locale?: 'zh' | 'en';
  searching?: (active: boolean) => void;
  signal?: AbortSignal;
  batchId?: string;
}

function summarize(item: Result, query: string) {
  const rows = item.results ?? (item.url ? [{ url: item.url, title: item.title ?? '', snippet: item.content ?? '' }] : []);
  const sources = rows.filter(r => typeof r.url === 'string' && r.url.length <= 2000 && normalizeWebUrl(r.url)).slice(0, 12)
    .map(r => ({ url: r.url, title: (r.title || r.url).slice(0, 500) }));
  const answer = rows.map(r => r.snippet || r.title).join('\n').slice(0, 12000);
  return { query: query.slice(0, 1000), sources, answer };
}

function unsupportedMessage(operation: string, locale: 'zh' | 'en') {
  return locale === 'zh'
    ? `不支持的原生操作 ${operation}，请使用已支持的搜索、readWebPage 或 readImage。`
    : `Unsupported native operation ${operation}. Use supported search, readWebPage, or readImage instead.`;
}

function timeoutMessage(locale: 'zh' | 'en') {
  return locale === 'zh'
    ? '单次搜索请求超时，请改用其他关键词或直接基于已有资料回答。'
    : 'This search request timed out. Try another query or answer from the evidence already gathered.';
}

function failedSearchMessage(locale: 'zh' | 'en') {
  return locale === 'zh'
    ? '本次搜索暂时不可用，未返回结果。'
    : 'This search is temporarily unavailable and returned no results.';
}

function deadlineMessage(locale: 'zh' | 'en') {
  return locale === 'zh'
    ? '本轮研究已进入收束阶段，不再发起新的读取。请直接总结已有证据并回复用户。'
    : 'This turn has entered wrap-up and will not start new reads. Summarize the evidence gathered so far and answer the user directly.';
}

function truncatedBatchMessage(limit: number, locale: 'zh' | 'en') {
  return locale === 'zh'
    ? `单批命令数超过上限（${limit}），超出部分未执行。`
    : `Batch command count exceeded the limit (${limit}); extra commands were not run.`;
}

export async function alphaCommands(
  body: Request,
  research: Research,
  notify: (event: ResearchEvent) => void,
  forward: ForwardFn,
  commandOptions: AlphaCommandOptions = {},
) {
  if (!body || typeof body !== 'object' || !body.commands || typeof body.commands !== 'object' || Array.isArray(body.commands)) {
    throw Error('invalid_alpha_command');
  }
  const { budget, searching, signal } = commandOptions;
  const locale = commandOptions.locale ?? budget?.locale ?? 'zh';
  const maxBatchCommands = budget?.limits.maxBatchCommands ?? DECISION_BUDGET_LIMITS.maxBatchCommands;
  const results: { status: string; command?: unknown }[] = [];
  const output: Result[] = [];
  const options: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(body.commands)) {
    if (ALLOWED_COMMAND_OPTIONS.has(key)) {
      options[key] = value;
    }
  }

  if (budget) budget.recordNativeBatch();
  const batchGroupId = commandOptions.batchId ?? 'alpha:' + randomUUID();
  let parsedCount = 0;
  let truncated = false;
  let softReminder: string | undefined;

  for (const [type, commands] of Object.entries(body.commands)) {
    if (ALLOWED_COMMAND_OPTIONS.has(type)) continue;
    if (commands == null) continue;
    if (!SUPPORTED_OPERATIONS.has(type as NativeTool)) {
      output.push({ error: 'unsupported_operation', operation: type, message: unsupportedMessage(type, locale) });
      results.push({ command: { operation: type }, status: 'failed' });
      continue;
    }
    if (!Array.isArray(commands)) throw Error('invalid_alpha_command');
    const nativeTool = type as NativeTool;
    for (const command of commands) {
      if (parsedCount >= maxBatchCommands) {
        truncated = true;
        break;
      }
      parsedCount++;
      const start = performance.now();
      const action = nativeTool === 'search_query' ? 'search' : nativeTool === 'open' ? 'open' : 'find';
      const query = action === 'search' ? command?.q : command?.ref_id;
      if (typeof query !== 'string' || !query.trim()) throw Error('invalid_alpha_query');

      // Synchronous admission check BEFORE any await when decision budget is active.
      if (budget) {
        const admission = budget.admit(nativeTool, batchGroupId);
        if (!admission.allowed) {
          output.push({
            error: admission.reason,
            ...(action === 'search' ? { query } : { ref_id: query }),
            message: admission.message,
          });
          results.push({ command, status: 'failed' });
          continue;
        }
      }

      // Fragments locate a position in the same document. Preserve the original
      // command for Codex, including find patterns, page offsets and filters.
      const identity = action === 'search' ? { ...command, q: query.trim() }
        : { ...command, ref_id: normalizeWebUrl(query) ?? query };
      const key = digest(JSON.stringify([nativeTool, identity, options, body.settings, body.max_output_tokens]));
      const failure = () => notify({ type: 'researchStatus', action, phase: 'failed' });

      let releaseSlot: (() => void) | undefined;
      let subTimer: ReturnType<typeof setTimeout> | undefined;
      let subStarted = false;
      const subAbort = new AbortController();
      try {
        if (budget) {
          const waitSignal = signal ?? new AbortController().signal;
          releaseSlot = await budget.acquireHeavySlot(waitSignal);
          const startCheck = budget.canStartAfterAcquire(nativeTool);
          if (!startCheck.ok) {
            output.push({
              error: startCheck.reason,
              ...(action === 'search' ? { query } : { ref_id: query }),
              message: startCheck.message,
            });
            results.push({ command, status: 'failed' });
            continue;
          }
          const timeoutMs = budget.timeoutFor(nativeTool);
          if (timeoutMs <= 0) {
            budget.recordHeavyOutcome({ tool: nativeTool, success: false, timedOut: true });
            output.push({
              error: 'read_deadline_reached',
              ...(action === 'search' ? { query } : { ref_id: query }),
              message: deadlineMessage(locale),
            });
            results.push({ command, status: 'failed' });
            continue;
          }
          subTimer = setTimeout(() => {
            subAbort.abort(new DOMException('Search subcommand timeout', 'TimeoutError'));
          }, timeoutMs);
          subTimer.unref?.();
        }
        const subSignal = budget
          ? AbortSignal.any([
              ...(signal ? [signal] : []),
              budget.inFlightCutoffSignal,
              budget.convergeSignal,
              subAbort.signal,
            ])
          : signal;

        const { entry, cached } = await research.resolve(key, async () => {
          // Re-check 120s stop-new-reads and stall state AFTER async Research.lookup
          // cache miss and immediately BEFORE launching the upstream HTTP request.
          if (budget) {
            const recheck = budget.canStartAfterAcquire(nativeTool);
            if (!recheck.ok) {
              throw new AlphaStartBlockedError(recheck.reason, recheck.message);
            }
          }
          subSignal?.throwIfAborted();
          subStarted = true;
          searching?.(true);
          try {
            notify({ type: 'researchStatus', action, phase: 'started' });
            const singleBody = { ...body, commands: { ...options, [nativeTool]: [command] } };
            const raw = subSignal ? await forward(singleBody, subSignal) : await forward(singleBody);
            subSignal?.throwIfAborted();
            const rows: Result[] = JSON.parse(raw.output);
            if (!Array.isArray(rows) || !Array.isArray(raw.results) || !raw.results.length) {
              throw new AlphaRecoverableError('invalid_alpha_result');
            }
            return {
              kind: action === 'search' ? 'searches' : 'pages',
              title: (command.pattern ? query + ' · ' + command.pattern : query).slice(0, 500),
              key,
              value: raw.output,
              statuses: raw.results,
            };
          } finally {
            searching?.(false);
          }
        });

        const rows: Result[] = JSON.parse(entry.value);
        output.push(...rows);
        results.push(...(entry.statuses ?? []).map(status => cached ? { ...status, command } : status));
        if (entry.statuses?.some(result => result.status !== 'success')) {
          failure();
          budget?.recordHeavyOutcome({ tool: nativeTool, success: false, cached });
          continue;
        }
        const record = summarize(rows[0] ?? {}, query);
        if (budget) {
          const contentDigest = record.answer
            ? digest(action + ':' + query + ':' + record.answer)
            : undefined;
          budget.recordHeavyOutcome({
            tool: nativeTool,
            success: true,
            cached,
            sources: record.sources,
            contentDigest: action !== 'search' || !record.sources.length ? contentDigest : undefined,
            verifiedCandidates: record.sources,
          });
          const reminder = budget.consumeSoftReminder();
          if (reminder && !softReminder) softReminder = reminder;
        }
        notify({
          type: 'research',
          action,
          cached,
          durationMs: Math.round(performance.now() - start),
          id: entry.id,
          record,
        });
      } catch (error) {
        if (!budget) {
          failure();
          throw error;
        }
        // External cancel / disconnect or fatal auth/infrastructure errors must propagate.
        if (signal?.aborted || error instanceof AlphaFatalError || budget.isConvergeReached()) {
          if (subStarted) failure();
          throw error;
        }
        // Cache-miss check crossed 120s stop-new-reads or search-stalled right before forward().
        if (error instanceof AlphaStartBlockedError) {
          output.push({
            error: error.reason,
            ...(action === 'search' ? { query } : { ref_id: query }),
            message: error.notice,
          });
          results.push({ command, status: 'failed' });
          continue;
        }
        // Queued request hit the 120s stop-new-reads boundary before launching upstream.
        if (!subStarted && budget.isStopNewReadsReached()) {
          budget.recordStopReason('read_deadline_reached');
          output.push({
            error: 'read_deadline_reached',
            ...(action === 'search' ? { query } : { ref_id: query }),
            message: deadlineMessage(locale),
          });
          results.push({ command, status: 'failed' });
          continue;
        }
        failure();
        if (budget.isInFlightCutOff()) {
          budget.recordHeavyOutcome({ tool: nativeTool, success: false, timedOut: true });
          output.push({
            error: 'read_deadline_reached',
            ...(action === 'search' ? { query } : { ref_id: query }),
            message: deadlineMessage(locale),
          });
          results.push({ command, status: 'failed' });
          continue;
        }
        if (subAbort.signal.aborted) {
          budget.recordStopReason('search_timeout');
          budget.recordHeavyOutcome({ tool: nativeTool, success: false, timedOut: true });
          output.push({
            error: 'search_timeout',
            ...(action === 'search' ? { query } : { ref_id: query }),
            message: timeoutMessage(locale),
          });
          results.push({ command, status: 'failed' });
          continue;
        }
        if (error instanceof AlphaRecoverableError) {
          budget.recordHeavyOutcome({ tool: nativeTool, success: false });
          output.push({
            error: 'search_failed',
            ...(action === 'search' ? { query } : { ref_id: query }),
            message: failedSearchMessage(locale),
          });
          results.push({ command, status: 'failed' });
          continue;
        }
        throw error;
      } finally {
        clearTimeout(subTimer);
        releaseSlot?.();
      }
    }
    if (truncated) break;
  }

  if (truncated) {
    output.push({ error: 'batch_truncated', message: truncatedBatchMessage(maxBatchCommands, locale) });
    results.push({ command: { truncated: true }, status: 'failed' });
  }
  if (!results.length) throw Error('invalid_alpha_command');
  const modelOutput = softReminder
    ? [{ notice: 'converge', message: softReminder }, ...output]
    : output;
  return { output: JSON.stringify(modelOutput), results };
}

export interface AlphaRelayOptions {
  budget?: DecisionBudget;
  locale?: 'zh' | 'en';
}

// One loopback capability per Codex process. Forward only provider requests;
// the model stream and conversation input never enter the research directory.
export async function alphaRelay(
  key: string,
  research: Research,
  notify: (event: ResearchEvent) => void,
  signal: AbortSignal,
  searching?: (active: boolean) => void,
  relayOptions: AlphaRelayOptions = {},
) {
  const token = randomUUID();
  const stop = new AbortController();
  const { budget, locale } = relayOptions;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token ||
      !['/responses', '/alpha/search'].includes(req.url ?? '')) return void res.writeHead(403).end();
    const cancel = new AbortController();
    res.once('close', () => { if (!res.writableEnded) cancel.abort(); });
    const requestSignal = AbortSignal.any([signal, stop.signal, cancel.signal]);
    const send = (path: string, body: string, fetchSignal: AbortSignal = requestSignal) => fetch(endpoint + path, {
      method: 'POST', redirect: 'error', signal: fetchSignal, body,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: req.headers.accept ?? '*/*' },
    });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 64_000_000) throw Error('oversize');
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      if (req.url === '/responses') {
        const response = await send(req.url, raw.toString(), requestSignal);
        res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json' });
        if (response.body) for await (const chunk of response.body) res.write(chunk);
        res.end();
        return;
      }
      if (!research.scope.web) return void res.writeHead(403).end();
      const parsed = JSON.parse(raw.toString()) as Request;
      const result = await alphaCommands(parsed, research, notify, async (cmdBody, subSignal) => {
        const effectiveSignal = subSignal ?? requestSignal;
        let response: Response;
        try {
          response = await send('/alpha/search', JSON.stringify(cmdBody), effectiveSignal);
        } catch (error) {
          if (requestSignal.aborted || effectiveSignal.aborted) throw error;
          if (budget) throw new AlphaRecoverableError('alpha_network');
          throw error;
        }
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            throw new AlphaFatalError('alpha_' + response.status, response.status);
          }
          if (budget && [408, 429, 500, 502, 503, 504].includes(response.status)) {
            throw new AlphaRecoverableError('alpha_' + response.status, response.status);
          }
          throw Error('alpha_' + response.status);
        }
        try {
          return await response.json() as RawForwardResult;
        } catch (error) {
          if (requestSignal.aborted || effectiveSignal.aborted) throw error;
          if (budget) throw new AlphaRecoverableError('alpha_body_invalid');
          throw error;
        }
      }, { budget, locale, searching, signal: requestSignal });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end('Search provider unavailable');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('alpha_unavailable');
  return {
    url: 'http://127.0.0.1:' + address.port + '/',
    token,
    close() {
      stop.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}
