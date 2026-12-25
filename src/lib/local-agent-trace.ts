import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { AgentTraceSink, TimedTraceEvent } from './agent-trace';

const DAY = 24 * 60 * 60 * 1000;
const RETENTION_MS = 7 * DAY;
const STORAGE_BYTES = 32 * 1024 * 1024;
const TURN_BYTES = 8 * 1024 * 1024;
const DIAGNOSTIC_BYTES = 2 * 1024 * 1024;
const FLUSH_MS = 1000;

type Scope = [ownerKey: string, sessionId: string];
type RetentionKey = [startedAt: number, id: string, bytes: number, ...Scope];

interface StoredTurn {
  id: string;
  scope: Scope;
  startedAt: number;
  lastRecordedAt: number;
  finishedAt?: number;
  omittedEvents: number;
  retention: RetentionKey;
  events: string[];
}

interface TraceDB extends DBSchema {
  turns: {
    key: string;
    value: StoredTurn;
    indexes: { scope: Scope; retention: RetentionKey };
  };
  removals: {
    key: Scope;
    value: { scope: Scope; removedAt: number };
    indexes: { removedAt: number };
  };
}

export interface LocalAgentTrace {
  trace: AgentTraceSink;
  finish: () => void;
}

let database: Promise<IDBPDatabase<TraceDB>> | undefined;
function getDatabase() {
  database ??= openDB<TraceDB>('oddenova-local-agent-trace', 1, {
    upgrade(db) {
      const turns = db.createObjectStore('turns', { keyPath: 'id' });
      turns.createIndex('scope', 'scope');
      turns.createIndex('retention', 'retention');
      db.createObjectStore('removals', { keyPath: 'scope' }).createIndex('removedAt', 'removedAt');
    },
  }).catch(error => {
    database = undefined;
    throw error;
  });
  return database;
}

async function prune(
  transaction: IDBPTransaction<TraceDB, ['turns', 'removals'], 'readwrite'>,
  now: number,
) {
  const turns = transaction.objectStore('turns');
  const removals = transaction.objectStore('removals');
  const cutoff = now - RETENTION_MS;
  for (const key of await removals.index('removedAt').getAllKeys(IDBKeyRange.upperBound(cutoff))) {
    await removals.delete(key);
  }
  // Read only the index keys, so trimming the store doesn't load other conversations.
  const entries: RetentionKey[] = [];
  let bytes = 0;
  for (let cursor = await turns.index('retention').openKeyCursor(); cursor; cursor = await cursor.continue()) {
    entries.push(cursor.key);
    bytes += cursor.key[2];
  }
  for (const [startedAt, id, size, ownerKey, sessionId] of entries) {
    if (startedAt > cutoff && bytes <= STORAGE_BYTES) break;
    await turns.delete(id);
    await removals.put({ scope: [ownerKey, sessionId], removedAt: now });
    bytes -= size;
  }
}

async function saveTurn(turn?: StoredTurn) {
  const db = await getDatabase();
  const transaction = db.transaction(['turns', 'removals'], 'readwrite');
  // Observe both the operation and transaction failures.
  const write = async () => {
    if (turn) await transaction.objectStore('turns').put(turn);
    await prune(transaction, Date.now());
  };
  await Promise.all([write(), transaction.done]);
}

const SENSITIVE_KEY = /^(?:api[-_]?key|x[-_]api[-_]key|(?:proxy[-_]?)?authorization|(?:set[-_])?cookie|access[-_]?token|refresh[-_]?token|id[-_]?token|password|client[-_]?secret|image_url|audio_url|signedUrl|headers|signature)$/i;

function serializeEvent(event: Parameters<AgentTraceSink>[0], elapsedMs: number, apiKey: string) {
  return JSON.stringify({ ...event, elapsedMs }, (key, value: unknown) => {
    if (SENSITIVE_KEY.test(key)) return '[redacted]';
    if (typeof value !== 'string') return value;
    const safe = apiKey ? value.replaceAll(apiKey, '[redacted]') : value;
    return safe
      .replace(/\bBearer\s+[A-Za-z0-9_.~+/-]+=*/gi, 'Bearer [redacted]')
      .replace(/\bsk-[A-Za-z0-9_*-]{8,}/g, '[redacted]')
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
      .replace(/(?:data:(?:audio|image)\/|blob:)[^\s"'<>]+/gi, '[attachment omitted]')
      .replace(/([?&](?:token|api_key|access_token|signature|x-amz-signature)=)[^&\s"'<>]+/gi, '$1[redacted]');
  });
}

const activeTurns = new Map<string, { scope: Scope; flush: () => Promise<void> }>();

export function maintainLocalAgentTraces(): () => void {
  const persistActive = () => {
    for (const { flush } of activeTurns.values()) void flush().catch(() => {});
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') persistActive();
    else void saveTurn().catch(() => {});
  };
  void saveTurn().catch(() => {});
  window.addEventListener('pagehide', persistActive);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
    window.removeEventListener('pagehide', persistActive);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    persistActive();
  };
}

export function beginLocalAgentTrace(ownerKey: string, sessionId: string, apiKey: string): LocalAgentTrace {
  const id = crypto.randomUUID();
  const startedAt = Date.now();
  const clock = performance.now();
  const scope: Scope = [ownerKey, sessionId];
  const events: string[] = [];
  let bytes = 512;
  let lastRecordedAt = startedAt;
  let omittedEvents = 0;
  let finishedAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let dirty = false;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!dirty) return pending ?? Promise.resolve();
    dirty = false;
    pending = saveTurn({
      id, scope, startedAt, lastRecordedAt, finishedAt, omittedEvents, events: events.slice(),
      retention: [startedAt, id, bytes, ...scope],
    }).catch(error => {
      dirty = true;
      throw error;
    });
    return pending;
  };
  activeTurns.set(id, { scope, flush });

  return {
    trace(event) {
      if (finishedAt !== undefined) return;
      try {
        const limit = event.failed || event.label === '回合结束' || event.from === 'tool'
          ? TURN_BYTES : TURN_BYTES - DIAGNOSTIC_BYTES;
        const value = bytes < limit ? serializeEvent(event, performance.now() - clock, apiKey) : '';
        const size = value.length * 2 + 16;
        if (!value || bytes + size > limit) omittedEvents++;
        else {
          events.push(value);
          bytes += size;
          lastRecordedAt = Date.now();
        }
      } catch {
        omittedEvents++;
      }
      dirty = true;
      timer ??= setTimeout(() => { void flush().catch(() => {}); }, FLUSH_MS);
    },
    finish() {
      if (finishedAt !== undefined) return;
      finishedAt = Date.now();
      dirty = true;
      void flush().catch(() => {}).finally(() => activeTurns.delete(id));
    },
  };
}

export type LocalAgentTraceReport = NonNullable<Awaited<ReturnType<typeof readLocalAgentTrace>>>;

export async function readLocalAgentTrace(ownerKey: string, sessionId: string, isCurrent: () => boolean) {
  const scope: Scope = [ownerKey, sessionId];
  await Promise.all([...activeTurns.values()]
    .filter(turn => turn.scope[0] === ownerKey && turn.scope[1] === sessionId)
    .map(turn => turn.flush()));
  await saveTurn();
  const db = await getDatabase();
  const transaction = db.transaction(['turns', 'removals']);
  const [stored, removal] = await Promise.all([
    transaction.objectStore('turns').index('scope').getAll(scope),
    transaction.objectStore('removals').get(scope),
    transaction.done,
  ]);
  if ((!stored.length && !removal) || !isCurrent()) return null;
  const turns = stored.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    .map(({ id, startedAt, finishedAt, omittedEvents, events }) => ({
      id, startedAt, finishedAt: finishedAt ?? null, omittedEvents, events: events.map(event => JSON.parse(event) as TimedTraceEvent),
    }));
  return {
    ...(stored.some(turn => !turn.finishedAt && activeTurns.has(turn.id)) && { active: true }),
    version: 1,
    sessionId,
    exportedAt: Date.now(),
    retentionDays: RETENTION_MS / DAY,
    recordedFrom: turns[0]?.startedAt ?? null,
    recordedThrough: stored.reduce<number | null>(
      (latest, turn) => Math.max(latest ?? 0, turn.finishedAt ?? turn.lastRecordedAt),
      null,
    ),
    lastRecordsRemovedAt: removal?.removedAt ?? null,
    turns,
  };
}

export async function exportLocalAgentTrace(ownerKey: string, sessionId: string, isCurrent: () => boolean): Promise<boolean> {
  const report = await readLocalAgentTrace(ownerKey, sessionId, isCurrent);
  if (!report || !isCurrent()) return false;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'oddenova-agent-trace.json';
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return true;
}
