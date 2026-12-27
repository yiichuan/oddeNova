import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { CodexActivity } from '../../src/lib/codex-progress';
import type { CodexAgentConfig, CodexMetrics, CodexRun } from '../../shared/codex-agent';

// One music daemon owns a workspace root. Keep this outside song folders and
// their rollback ledgers so history never becomes part of a client receipt.
export class RunHistory {
  private file: string;
  private active = new Map<string, CodexRun>();
  private writes = Promise.resolve();

  constructor(root: string) {
    // Keep previously recorded Codex Agent runs in the same file.
    this.file = join(root, '.studio-runs.json');
  }

  start(dir: string, title: string | undefined, agent: CodexAgentConfig, model?: string) {
    const run: CodexRun = {
      id: randomUUID(), workspace: basename(dir), title: title?.trim().slice(0, 100) || undefined,
      startedAt: Date.now(), status: 'running', engine: agent.engine,
      provider: 'model' in agent ? 'deepseek' : 'openai',
      models: model ? [model] : 'model' in agent ? [agent.model] : [],
      source: model ? 'thread' : 'model' in agent ? 'requested' : 'unknown',
    };
    this.active.set(run.id, run);
    return run;
  }

  private async saved(): Promise<CodexRun[]> {
    try {
      return JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  finish(run: CodexRun, status: Exclude<CodexRun['status'], 'running'>) {
    run.status = status;
    run.endedAt = Date.now();
    this.active.delete(run.id);
    this.writes = this.writes.then(async () => {
      const records = [run, ...await this.saved()].slice(0, 100);
      const tmp = this.file + '.' + randomUUID();
      await writeFile(tmp, JSON.stringify(records), { flag: 'wx', mode: 0o600 });
      await rename(tmp, this.file);
    }).catch(() => { console.warn('Could not save Codex Agent run history'); });
    return this.writes;
  }

  async list() {
    // A turn can finish while the file is being read. Retry that snapshot
    // instead of returning the same run twice or dropping it for one refresh.
    for (;;) {
      const writes = this.writes;
      await writes;
      const saved = (await this.saved()).filter(run => run.engine === 'codex');
      if (writes === this.writes) return [...this.active.values(), ...saved].sort((a, b) => b.startedAt - a.startedAt);
    }
  }
}

// Per-run aggregates only. Never persist catalog rows, generated notes or agent messages.
export function runMetrics() {
  const data: CodexMetrics = { waitMs: 0, queries: 0, repeated: 0, lookupChars: 0, mainLookupChars: 0,
    resolved: 0, adopted: 0, scores: 0, mixes: 0, listeningClips: 0 };
  const waits = new Map<string, number>();
  return (start: number, event: CodexActivity | { type: 'scoreWritten' } | { type: 'draft' }) => {
    const elapsed = Date.now() - start;
    if (event.type === 'draft') {
      data.firstDraftMs ??= elapsed;
      return data;
    }
    if (event.type === 'scoreWritten') {
      data.firstScoreMs ??= elapsed;
      data.scores++;
      return data;
    }
    const { kind, stage, id } = event;
    if (kind === 'agent spawnAgent' && stage === 'started') data.pickerStartedMs ??= elapsed;
    if (kind === 'agent wait' && id) {
      if (stage === 'started') waits.set(id, elapsed);
      else if (waits.has(id)) {
        data.waitMs += elapsed - waits.get(id)!;
        waits.delete(id);
      }
    }
    if (stage !== 'completed') return data;
    if (kind === 'tokens' && event.tokens) {
      const key = event.picker ? 'pickerTokens' : 'mainTokens';
      data[key] = (data[key] ?? 0) + event.tokens;
    }
    if (kind === 'agent picker') {
      data.pickerFinishedMs = elapsed;
      if (event.tokens) data.pickerTokens = event.tokens;
    }
    if (event.sampleSearch) {
      data.queries++;
      if (event.picker === false && /^samples (guide|details|search)$/.test(kind))
        data.mainCatalogReads = (data.mainCatalogReads ?? 0) + 1;
      if (event.reused) data.repeated++;
      data.lookupChars += event.resultChars ?? 0;
      if (event.picker === false) data.mainLookupChars += event.resultChars ?? 0;
      data.resolved = Math.max(data.resolved, event.candidates ?? 0);
    }
    if (!event.error) {
      if (event.bound) data.firstBindingMs ??= elapsed;
      if (kind === 'music piece') {
        data.pieceReads = (data.pieceReads ?? 0) + 1;
        if (event.reused) data.pieceReused = (data.pieceReused ?? 0) + 1;
      }
      if (event.adopted !== undefined) data.adopted = event.adopted;
      if (kind === 'music mix') data.mixes++;
      if (kind === 'listen') data.listeningClips = (data.listeningClips ?? 0) + 1;
    }
    return data;
  };
}
