import { readableSampleText } from '../lib/sample-search-progress';
import type { SessionProgress, RouterProgress } from './progress';
import type { LLMCaller } from './loop';
import { withVoice, type RouterVoice } from './router';
import { ROUTER_PROGRESS_PROMPT } from '../prompts/router';
import type { PromptLanguage } from '../prompts/modules/types';

const MAX_BATCH = 12;
const MAX_PENDING = 36;
const ROUTER_PROGRESS_ROW_INTERVAL_MS = 320;

export function waitForProgress(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

// The narration protocol is an ordered array of flat objects. Read each
// complete object as it arrives, leaving a partial object for the next chunk.
function readProgressEntries(onEntry: (value: unknown) => void) {
  const row = /^\s*(\{(?:[^{}"\\]|"(?:[^"\\]|\\[\s\S])*")*\})/;
  let buffer = '';
  let opened = false;
  let separator = false;
  let stopped = false;
  return (delta: string) => {
    if (stopped) return;
    buffer += delta;
    if (buffer.length > 65_536) {
      stopped = true;
      return;
    }
    if (!opened) {
      const start = buffer.match(/^\s*(?:```(?:json)?\s*)?\[/i);
      if (!start) return;
      buffer = buffer.slice(start[0].length);
      opened = true;
    }
    while (buffer.trim()) {
      if (buffer.trimStart().startsWith(']')) {
        stopped = true;
        return;
      }
      if (separator) {
        const comma = buffer.match(/^\s*,/);
        if (!comma) return;
        buffer = buffer.slice(comma[0].length);
        separator = false;
      }
      const match = buffer.match(row);
      if (!match) return;
      buffer = buffer.slice(match[0].length);
      separator = true;
      try {
        onEntry(JSON.parse(match[1]));
      } catch {
        stopped = true;
        return;
      }
    }
  };
}

/**
 * Drops a tool's "started" event when its result is in the same batch, so the
 * narration gets one event per call with its outcome rather than a bare start
 * it would describe as a separate row.
 */
export function withoutSettledStarts(batch: SessionProgress[]): SessionProgress[] {
  const phase = (event: SessionProgress) => event.kind === 'tool' && event.facts && typeof event.facts === 'object'
    ? event.facts as { action?: unknown; phase?: unknown } : undefined;
  return batch.filter((event, index) => {
    const facts = phase(event);
    if (facts?.phase !== 'started') return true;
    return !batch.slice(index + 1).some(later => {
      const other = phase(later);
      return other?.action === facts.action && other?.phase === 'finished';
    });
  });
}

export interface ProgressContextTurn {
  role: 'user' | 'assistant';
  text: string;
}

export function createRouterProgress(
  llm: LLMCaller,
  message: string,
  voice: RouterVoice,
  signal: AbortSignal,
  publish: (entry: RouterProgress) => void,
  locale: PromptLanguage = 'en',
  uiLanguage: PromptLanguage = locale,
  recentContext: ProgressContextTurn[] = [],
) {
  let pending: SessionProgress[] = [];
  /** The brief the Session is carrying out, once Router has delegated. */
  let task: string | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<void> | undefined;
  let closed = false;
  const work = new AbortController();

  let nextPublishAt = 0;
  let publication = Promise.resolve();
  const pendingPublication = AbortSignal.any([signal, work.signal]);

  const publishRow = (entry: RouterProgress) => {
    publication = publication.then(async () => {
      await waitForProgress(Math.max(0, nextPublishAt - performance.now()), pendingPublication);
      if (pendingPublication.aborted) return;
      publish(entry);
      nextPublishAt = performance.now() + ROUTER_PROGRESS_ROW_INTERVAL_MS;
    });
  };

  const render = async (batch: SessionProgress[]) => {
    const deadline = AbortSignal.any(llm.managesRouterRequest ? [signal, work.signal] : [signal, work.signal, AbortSignal.timeout(5500)]);
    let lastIndex = -1;
    // A missing narration must not remove the original form.
    const fillUntil = (end: number) => {
      while (lastIndex + 1 < end) {
        const fallback = batch[++lastIndex].fallback;
        if (fallback?.kind === 'strategy') publishRow(fallback);
      }
    };
    const enqueue = (index: number, entry: RouterProgress) => {
      if (index <= lastIndex || deadline.aborted) return;
      fillUntil(index);
      lastIndex = index;
      const fallback = batch[index].fallback;
      if (fallback?.kind === 'strategy') {
        publishRow({ ...fallback, ...entry, summary: entry.summary || fallback.summary });
      } else publishRow(entry);
    };
    const accept = (value: unknown): [number, RouterProgress] | undefined => {
      if (!value || typeof value !== 'object') return;
      const { index, title, detail: rawDetail, application: rawApplication, summary: rawSummary } = value as Record<string, unknown>;
      if (typeof index !== 'number' || !Number.isInteger(index) || typeof title !== 'string') return;
      const source = batch[index];
      if (!source) return;
      const detail = typeof rawDetail === 'string' ? rawDetail.trim().slice(0, 1800) : '';
      const application = source.kind === 'tool' && typeof rawApplication === 'string'
        ? rawApplication.trim().slice(0, 900) : '';
      const summary = (source.kind === 'strategy' || source.kind === 'operation') && typeof rawSummary === 'string'
        ? rawSummary.trim().slice(0, 240) : '';
      const heading = title.trim();
      const generic = /^(?:下一步|计划|规划|next step|plan)\s*[：:.…]*\s*$/i.test(heading);
      const text = source.kind === 'plan' && (!heading || generic) ? detail : heading;
      if (!text || (source.kind !== 'plan' && !detail)) return;
      const action = source.kind === 'tool' && source.facts && typeof source.facts === 'object' && 'action' in source.facts
        ? source.facts.action : undefined;
      const display = action === 'searchSamples' ? (value: string) => readableSampleText(value, locale === 'zh')
        : (value: string) => value;
      // Links come from the search itself, never from the narration.
      const sources = source.kind === 'tool' ? webSourcesOf(source.facts) : [];
      const images = source.kind === 'tool' ? webImagesOf(source.facts) : [];
      return [index, {
        kind: source.kind, title: display(text.slice(0, 180)),
        ...(source.kind !== 'plan' && { detail: source.codexDetail ?? display(detail) }),
        ...(application && { application: display(application) }),
        ...(summary && { summary }),
        ...(typeof action === 'string' && { toolAction: action }),
        ...(source.codexToolAction && { studio: true, toolAction: source.codexToolAction }),
        ...(sources.length && { sources }),
        ...(images.length && { images }),
        ...(source.durationMs !== undefined && { durationMs: source.durationMs }),
      }];
    };
    const read = readProgressEntries(value => {
      const entry = accept(value);
      if (entry) enqueue(...entry);
    });
    try {
      const result = await llm.chatWithTools([
        { role: 'system', content: withVoice(ROUTER_PROGRESS_PROMPT[locale], voice, locale) },
        { role: 'user', content: JSON.stringify({
          message,
          uiLanguage,
          ...(recentContext.length > 0 && { recentContext }),
          ...(task && { task }),
          events: batch.map(({ kind, facts, durationMs }) => ({ kind, facts, durationMs })),
        }) },
      ], [], read, undefined, deadline, false);
      if (!deadline.aborted && !result.toolCalls.length) {
        const entries: unknown = JSON.parse((result.content ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
        // A response may unwrap a single row. Still validate its source index.
        if (batch.length === 1 && !Array.isArray(entries)) {
          const entry = accept(entries);
          if (entry) enqueue(...entry);
        } else if (Array.isArray(entries)) {
          const accepted = entries.map(accept).filter(entry => entry !== undefined);
          for (const entry of accepted.sort(([a], [b]) => a - b)) enqueue(...entry);
        }
      }
    } catch {
      // Narration is optional. Keep any grounded rows already received.
    } finally {
      if (!pendingPublication.aborted) fillUntil(batch.length);
    }
  };

  const flush = (): Promise<void> => {
    clearTimeout(scheduled);
    scheduled = undefined;
    if (active) return active;
    if (signal.aborted || closed || !pending.length) return Promise.resolve();
    const boundary = pending.findIndex(item => item.immediate);
    const batch = pending.splice(0, boundary < 0 ? MAX_BATCH : Math.min(MAX_BATCH, boundary + 1));
    active = render(withoutSettledStarts(batch)).finally(() => {
      active = undefined;
      if (!closed && !signal.aborted && pending.length) void flush();
    });
    return active;
  };

  return {
    /** Give later narration the brief Router delegated, so edits are read against its intent. */
    setTask(instruction: string) {
      task = instruction.trim() || undefined;
    },
    add(event: SessionProgress) {
      if (closed || signal.aborted) return;
      if (pending.length >= MAX_PENDING) pending.shift();
      pending.push(event);
      if (!active && event.immediate) void flush();
      else if (!active && scheduled === undefined) scheduled = setTimeout(() => void flush(), 170);
    },
    async finish() {
      // One shared grace period at the end of the turn. Discard late updates so
      // the final receipt always remains the last message in the turn.
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
      let finishWait: (() => void) | undefined;
      const expired = new Promise<void>(resolve => {
        finishWait = () => resolve();
        if (deadline.aborted) finishWait();
        else deadline.addEventListener('abort', finishWait, { once: true });
      });
      try {
        while (!deadline.aborted && (active || pending.length)) await Promise.race([flush(), expired]);
        await Promise.race([publication, expired]);
        // Let the final live row finish drawing before it joins the archive.
        await waitForProgress(Math.max(0, nextPublishAt - performance.now()), deadline);
      } finally {
        close();
        if (finishWait) deadline.removeEventListener('abort', finishWait);
      }
    },
    close,
  };

  function close() {
    closed = true;
    pending = [];
    clearTimeout(scheduled);
    work.abort();
  }
}

/** http(s) pages listed in a tool event's facts.sources. */
export function webSourcesOf(facts: unknown): { title: string; url: string }[] {
  const raw = facts && typeof facts === 'object' ? (facts as { sources?: unknown }).sources : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    const { title, url } = (item ?? {}) as { title?: unknown; url?: unknown };
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return [];
    return [{ url, title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 120) : url }];
  }).slice(0, 8);
}

/** Score images listed in a tool event's facts.images: the ones a look confirmed, or the one that was read. */
export function webImagesOf(facts: unknown): { url: string; title?: string }[] {
  const raw = facts && typeof facts === 'object' ? (facts as { images?: unknown }).images : undefined;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    const { title, url } = (item ?? {}) as { title?: unknown; url?: unknown };
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || url.length > 2000) return [];
    return [{ url, ...(typeof title === 'string' && title.trim() && { title: title.trim().slice(0, 300) }) }];
  }).slice(0, 12);
}

type ToolResult = { ok: boolean; data?: unknown; error?: unknown };
const evidence = (value: unknown, max: number) => JSON.stringify(value ?? {}).slice(0, max);

/** What the narrator may say about one tool call, or null when the call revealed nothing a listener
 *  could follow. Every row must rest on facts the call produced: edits are narrated from their
 *  operation events, and commit from the final reply, so neither sends a bare "done" here, and a
 *  check says only that it passed or what failed. */
export function toolProgressFacts(name: string, args: Record<string, unknown>,
  result?: ToolResult): Record<string, unknown> | null {
  if (name === 'reportArrangement' || name === 'commit') return null;
  if (!result) {
    if (name === 'searchSamples') return { action: name, phase: 'started', queries: args.queries };
    return null;
  }
  const base = { action: name, phase: 'finished', ok: result.ok };
  if (!result.ok) return { ...base, error: String(result.error ?? 'failed').slice(0, 400) };
  const warnings = (result.data as { warnings?: unknown[] } | undefined)?.warnings;
  switch (name) {
    case 'searchSamples':
      return { ...base, queries: args.queries, searchEvidence: evidence(result.data, 1800),
        evidenceSource: 'text annotations of the sample library; the sounds were not played or listened to' };
    case 'validate':
    case 'validate final draft':
      return { ...base, result: 'the draft code passed the syntax check and a silent dry run',
        ...(warnings?.length && { warnings: evidence(warnings, 600) }) };
    case 'strudelDocs':
      return { ...base, result: 'read the Strudel reference', functions: args.functions, topics: args.topics };
    case 'styleGuide':
      return { ...base, result: 'read the style notes', styles: args.styles };
    default:
      return null;
  }
}
