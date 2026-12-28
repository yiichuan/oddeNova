import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ResearchScope } from '../../shared/codex-research';
import { codexSessionId } from '../../shared/codex-files';
import { Project } from './project';

export function digest(input: string) {
  return createHash('sha256').update(input).digest('hex');
}

export type Material = {
  kind: 'searches' | 'pages' | 'readings';
  key: string;
  title: string;
  value: string;
  image?: string;
  statuses?: { status: string }[];
};
type Entry = Material & { id: string; turn: string; created: number };
type Metadata = Pick<Entry, 'id' | 'kind' | 'title' | 'key' | 'turn' | 'created'>;
const valid = /^[a-f0-9]{64}$/;
const pending = new Map<string, Promise<Entry>>();
const writes = new Map<string, Promise<void>>();

export function checkScope(raw: unknown): ResearchScope {
  const scope = raw as ResearchScope;
  if (!scope || typeof scope.web !== 'boolean' || typeof scope.refresh !== 'boolean' ||
    !Array.isArray(scope.refs) || scope.refs.some(r => !r || typeof r.sessionId !== 'string' || !r.sessionId ||
      r.sessionId.length > 256 || typeof r.id !== 'string' || !valid.test(r.id))) throw Error('invalid_research_scope');
  return scope;
}

// Immutable versions live outside the song Git tree. Only refs on visible messages
// and reads made this turn enter the model's view, never the whole disk cache.
export class Research {
  private visible = new Map<string, Metadata>();
  private readonly dir: string;
  get cwd() { return join(this.dir, '..', 'song'); }
  readonly turn: string;
  readonly scope: ResearchScope;
  private constructor(dir: string, turn: string, scope: ResearchScope) {
    this.dir = dir;
    this.turn = turn;
    this.scope = scope;
  }

  static async open(project: Project, owner: string, turn: string, scope: ResearchScope) {
    checkScope(scope);
    const dir = join(project.dir, 'research');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (await realpath(dir) !== dir) throw Error('invalid_research_root');
    const store = new Research(dir, turn, scope);
    const root = join(project.dir, '..');
    const index = await store.index();
    const local = new Map(index.map(item => [item.id, item]));
    for (const ref of scope.refs) {
      let item = local.get(ref.id);
      if (!item) {
        const source = new Project(root, codexSessionId(owner, ref.sessionId));
        if (source.dir === project.dir) continue;
        const original = await store.load(join(source.dir, 'research'), ref.id);
        if (!original) continue;
        await store.persist(original);
        item = original;
        local.set(ref.id, item);
      }
      store.visible.set(item.id, item);
    }
    for (const item of index) {
      if (item.turn === turn) store.visible.set(item.id, item);
    }
    return store;
  }

  private async load(dir: string, id: string): Promise<Entry | undefined> {
    if (!valid.test(id)) return;
    const file = join(dir, id + '.json');
    try {
      if (await realpath(file) !== file) return;
      const entry: Entry = JSON.parse(await readFile(file, 'utf8'));
      if (entry.id === id) return entry;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  private async index(): Promise<Metadata[]> {
    const file = join(this.dir, 'index.json');
    try {
      if (await realpath(file) !== file) throw Error('invalid_research_index');
      return JSON.parse(await readFile(file, 'utf8'));
    }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return [];
    }
  }

  private async persist(entry: Entry) {
    const atomic = async (name: string, value: unknown) => {
      const temp = join(this.dir, '.' + randomUUID());
      await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
      await rename(temp, join(this.dir, name + '.json'));
    };
    const job = (writes.get(this.dir) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const index = await this.index();
      if (index.some(i => i.id === entry.id)) return;
      await atomic(entry.id, entry);
      const { id, kind, title, key, turn, created } = entry;
      index.push({ id, kind, title, key, turn, created });
      await atomic('index', index);
    });
    writes.set(this.dir, job);
    try { await job; } finally { if (writes.get(this.dir) === job) writes.delete(this.dir); }
  }

  searchedThisTurn() {
    return [...this.visible.values()].some(item => item.kind === 'searches' && item.turn === this.turn);
  }
  list() {
    return [...this.visible.values()].map(({ id, title, kind, created }) => ({ id, title, kind, created }));
  }
  summary() {
    // The full index remains accessible through readResearch with no id.
    return this.list().slice(-24).map(item => ({ ...item, title: item.title.slice(0, 160) }));
  }
  async read(id?: string) {
    if (!id) return JSON.stringify(this.list());
    const entry = this.visible.has(id) && await this.load(this.dir, id);
    if (!entry) throw Error('unknown_research');
    return entry.value;
  }
  async lookup(key: string) {
    const current = [...this.visible.values()].reverse().find(e => e.key === key && (!this.scope.refresh || e.turn === this.turn));
    if (current) return this.load(this.dir, current.id);
    // A rolled-back item may only reappear on a fresh, exact request.
    const prior = (await this.index()).findLast(e => e.key === key && (!this.scope.refresh || e.turn === this.turn));
    if (!prior) return;
    return this.load(this.dir, prior.id);
  }
  async resolve(key: string, fetch: () => Promise<Material>) {
    const cacheKey = this.dir + '/' + this.turn + '/' + key;
    const old = await this.lookup(key);
    const running = pending.get(cacheKey);
    const job = old ? Promise.resolve(old) : running ?? (async () => {
      const item = await fetch();
      const entry = { ...item, key, id: digest(randomUUID()), turn: this.turn, created: Date.now() };
      if (item.statuses?.some(result => result.status !== 'success')) return entry;
      await this.persist(entry);
      return entry;
    })();
    if (!old) pending.set(cacheKey, job);
    try {
      const entry = await job;
      if (!entry.statuses?.some(result => result.status !== 'success')) this.visible.set(entry.id, entry);
      return { entry, cached: !!old || !!running };
    } finally { if (pending.get(cacheKey) === job) pending.delete(cacheKey); }
  }
}
