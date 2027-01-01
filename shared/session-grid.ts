import { hash } from 'fast-sha256';

/** Display only. Never feed the override into the score or transport. */
export interface GridSettings {
  source: string;
  n: number;
  d: number;
}

export interface SessionGrid {
  // Missing = legacy writer. Null = explicitly return to the score's meter.
  gridSettings?: GridSettings | null;
  gridVersion?: number;
  /** The last acknowledged work, never a client wall clock. */
  gridBase?: string;
}

export function validGrid(value: unknown): value is GridSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { source, n, d } = value as GridSettings;
  return Object.keys(value).length === 3 && typeof source === 'string' && /^[a-f0-9]{64}$/.test(source)
    && Number.isInteger(n) && n >= 1 && n <= 32 && [2, 4, 8, 16].includes(d);
}

export function sameGrid(a: SessionGrid['gridSettings'], b: SessionGrid['gridSettings']): boolean {
  return a?.source === b?.source && a?.n === b?.n && a?.d === b?.d;
}

export function validSessionGrid({ gridSettings, gridVersion, gridBase }: SessionGrid): boolean {
  if (gridBase !== undefined && (gridSettings === undefined || typeof gridBase !== 'string' || !/^[a-f0-9]{64}$/.test(gridBase))) return false;
  if (gridSettings === undefined) return gridVersion === undefined;
  return (gridSettings === null || validGrid(gridSettings)) &&
    (gridVersion === undefined || (Number.isSafeInteger(gridVersion) && gridVersion > 0));
}

type Snapshot = SessionGrid & {
  id: string; title: string; code: string; messages: unknown[];
  inputMode?: string; revisions?: unknown[]; externalSource?: unknown; suggestions?: unknown;
};

// JSONB reorders object keys. Compare the full transferable work, not local
// flags, display dates or a hash of the musical layers alone.
export function gridStamp(s: Snapshot, bodyOnly = false): string {
  const json = JSON.stringify([
    s.id, s.title, s.code, s.messages, s.inputMode, s.revisions, s.externalSource, s.suggestions,
    ...(bodyOnly ? [] : [s.gridSettings, s.gridVersion]),
  ], (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return Array.from(hash(new TextEncoder().encode(json)), b => b.toString(16).padStart(2, '0')).join('');
}
