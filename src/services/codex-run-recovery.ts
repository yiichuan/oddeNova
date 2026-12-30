import type { RunFrame, RunIds, RunState, RunStreamControlFrame } from '../../shared/codex-run';
import {
  CODEX_RESUME_HEADER,
  CODEX_RUN_TOTAL_BUDGET_MS,
  DISCONNECT_GRACE_MS,
  RUN_STATUS_PROBE_TIMEOUT_MS,
  awaitWithSignal,
  createTimeoutSignal,
  parseResumeCapabilityHeader,
} from '../../shared/codex-stream';
import { post, readEvents } from './codex-client';

const RECOVERY_STORAGE_PREFIX = 'oddenova:codex-run-recovery:';
const RECOVERING_LEASE_PREFIX = 'oddenova:codex-run-recovering:';
const RECOVERING_WAITERS_PREFIX = 'oddenova:codex-run-waiters:';
const STOPPING_LEASE_PREFIX = 'oddenova:codex-run-stopping:';
const STOPPED_TURN_PREFIX = 'oddenova:codex-run-stopped:';
const SESSION_TURN_LOCK_PREFIX = 'oddenova:agent-turn:';
const RECOVERY_TTL_MS = CODEX_RUN_TOTAL_BUDGET_MS + DISCONNECT_GRACE_MS;
const RECOVERY_LEASE_TTL_MS = 15_000;
const RECOVERY_LEASE_HEARTBEAT_MS = 5_000;
const STOPPING_LEASE_TTL_MS = 10_000;
const STOPPED_TURN_TTL_MS = 30 * 60_000;
const STOPPED_TURN_MAX_ENTRIES = 32;
const CROSS_TAB_STOP_POLL_MS = 100;

const RECOVERY_TAB_OWNER = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
let recoveryLeaseSeq = 0;

function nextRecoveryLeaseOwner(): string {
  recoveryLeaseSeq += 1;
  return `${RECOVERY_TAB_OWNER}:${recoveryLeaseSeq}`;
}

function isOwnTabLeaseOwner(owner: string): boolean {
  return owner === RECOVERY_TAB_OWNER || owner.startsWith(`${RECOVERY_TAB_OWNER}:`);
}

interface RecoveryLeaseRecord {
  owner: string;
  expiresAt: number;
  hasWebLock: boolean;
}

interface CrossTabStopRecord {
  ownerKey: string;
  sessionId: string;
  messageId: string;
  webTurnId: string;
  stoppedAt: number;
  expiresAt: number;
}

export function sessionTurnLockName(codexId: string): string {
  return SESSION_TURN_LOCK_PREFIX + codexId;
}

export interface StoredRunRecovery {
  ids: RunIds;
  ownerKey: string;
  resumeToken?: string;
  lastSeq: number;
  resumeSupported: boolean;
  startedAt: number;
  updatedAt: number;
}

function recoveryKey(sessionId: string): string {
  return RECOVERY_STORAGE_PREFIX + sessionId;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function saveRunRecovery(record: StoredRunRecovery): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    // Do NOT clear older turn stop markers here: an earlier turn's stop entry
    // is strictly 4-tuple scoped and must remain visible so a delayed stream
    // frame for that old turn is still rejected even after a new turn starts.
    storage.setItem(recoveryKey(record.ids.sessionId), JSON.stringify(record));
  } catch {
    // Storage quota/privacy mode failures must never block run execution.
  }
}

export function updateRunRecoverySeq(sessionId: string, webTurnId: string, lastSeq: number): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(recoveryKey(sessionId));
    if (!raw) return;
    const parsed = JSON.parse(raw) as StoredRunRecovery;
    if (parsed.ids?.webTurnId !== webTurnId) return;
    if (typeof parsed.lastSeq === 'number' && lastSeq <= parsed.lastSeq) return;
    parsed.lastSeq = lastSeq;
    parsed.updatedAt = Date.now();
    storage.setItem(recoveryKey(sessionId), JSON.stringify(parsed));
  } catch {
    // Ignore corrupt or unavailable localStorage.
  }
}

export function readRunRecovery(sessionId: string, ownerKey: string, now = Date.now()): StoredRunRecovery | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(recoveryKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRunRecovery>;
    if (
      !parsed
      || typeof parsed.ownerKey !== 'string'
      || parsed.ownerKey !== ownerKey
      || !parsed.ids
      || parsed.ids.sessionId !== sessionId
      || typeof parsed.ids.messageId !== 'string'
      || typeof parsed.ids.webTurnId !== 'string'
      || typeof parsed.lastSeq !== 'number'
      || !Number.isInteger(parsed.lastSeq)
      || parsed.lastSeq < 0
    ) {
      return null;
    }
    const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0;
    if (now - updatedAt > RECOVERY_TTL_MS) {
      storage.removeItem(recoveryKey(sessionId));
      return null;
    }
    return {
      ids: parsed.ids,
      ownerKey: parsed.ownerKey,
      ...(typeof parsed.resumeToken === 'string' && parsed.resumeToken ? { resumeToken: parsed.resumeToken } : {}),
      lastSeq: parsed.lastSeq,
      resumeSupported: Boolean(parsed.resumeSupported),
      startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : updatedAt,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function clearRunRecovery(
  sessionId: string,
  webTurnId?: string,
  messageId?: string,
  ownerKey?: string,
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (webTurnId || messageId || ownerKey) {
      const raw = storage.getItem(recoveryKey(sessionId));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredRunRecovery>;
        if (webTurnId && parsed.ids?.webTurnId && parsed.ids.webTurnId !== webTurnId) return;
        if (messageId && parsed.ids?.messageId && parsed.ids.messageId !== messageId) return;
        if (ownerKey && typeof parsed.ownerKey === 'string' && parsed.ownerKey !== ownerKey) return;
      }
    }
    storage.removeItem(recoveryKey(sessionId));
  } catch {
    // Ignore unavailable localStorage.
  }
}

function hasStoredRunRecovery(sessionId: string, now = Date.now()): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const raw = storage.getItem(recoveryKey(sessionId));
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<StoredRunRecovery>;
    const updatedAt = typeof parsed?.updatedAt === 'number' ? parsed.updatedAt : 0;
    if (now - updatedAt > RECOVERY_TTL_MS) {
      storage.removeItem(recoveryKey(sessionId));
      return false;
    }
    return Boolean(parsed?.ids?.sessionId === sessionId && typeof parsed.ids.webTurnId === 'string');
  } catch {
    return false;
  }
}

// Tracks sessions currently recovering an active or interrupted Service Run so
// same-session sends (in this tab or any other tab) are intercepted cleanly
// (preserving draft + showing codexBusy) without affecting any other session.
const recoveringSessions = new Map<string, number>();
const stoppingSessions = new Map<string, number>();
const standaloneLeaseReleases = new Map<string, () => void>();
const activeOwnLeaseOwners = new Map<string, Set<string>>();
const activeOwnWaiterOwners = new Map<string, Set<string>>();
const activeOwnStoppingOwners = new Map<string, Set<string>>();
const recoveryListeners = new Set<() => void>();
let unloadListenerRegistered = false;

function recoveringLeaseKey(sessionId: string): string {
  return RECOVERING_LEASE_PREFIX + sessionId;
}

function recoveringWaitersKey(sessionId: string): string {
  return RECOVERING_WAITERS_PREFIX + sessionId;
}

function stoppingLeaseKey(sessionId: string): string {
  return STOPPING_LEASE_PREFIX + sessionId;
}

function stoppedTurnKey(sessionId: string): string {
  return STOPPED_TURN_PREFIX + sessionId;
}

function parseCrossTabStopEntry(value: unknown, now: number): CrossTabStopRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Partial<CrossTabStopRecord>;
  if (
    typeof record.ownerKey !== 'string'
    || typeof record.sessionId !== 'string'
    || typeof record.messageId !== 'string'
    || typeof record.webTurnId !== 'string'
    || typeof record.expiresAt !== 'number'
    || !Number.isFinite(record.expiresAt)
    || record.expiresAt <= now
  ) {
    return null;
  }
  return {
    ownerKey: record.ownerKey,
    sessionId: record.sessionId,
    messageId: record.messageId,
    webTurnId: record.webTurnId,
    stoppedAt: typeof record.stoppedAt === 'number' && Number.isFinite(record.stoppedAt) ? record.stoppedAt : now,
    expiresAt: record.expiresAt,
  };
}

function readCrossTabTurnStops(sessionId: string, now = Date.now()): CrossTabStopRecord[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(stoppedTurnKey(sessionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed) ? parsed : [parsed];
    const active: CrossTabStopRecord[] = [];
    for (const item of rawList) {
      const entry = parseCrossTabStopEntry(item, now);
      if (entry) active.push(entry);
    }
    if (active.length === 0) {
      storage.removeItem(stoppedTurnKey(sessionId));
    } else if (Array.isArray(parsed) && active.length !== parsed.length) {
      storage.setItem(stoppedTurnKey(sessionId), JSON.stringify(active));
    }
    return active;
  } catch {
    return [];
  }
}

function publishCrossTabTurnStop(ownerKey: string, ids: RunIds): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const now = Date.now();
    const existing = readCrossTabTurnStops(ids.sessionId, now).filter(
      e => !(
        e.ownerKey === ownerKey
        && e.sessionId === ids.sessionId
        && e.messageId === ids.messageId
        && e.webTurnId === ids.webTurnId
      ),
    );
    existing.push({
      ownerKey,
      sessionId: ids.sessionId,
      messageId: ids.messageId,
      webTurnId: ids.webTurnId,
      stoppedAt: now,
      expiresAt: now + STOPPED_TURN_TTL_MS,
    });
    if (existing.length > STOPPED_TURN_MAX_ENTRIES) {
      existing.splice(0, existing.length - STOPPED_TURN_MAX_ENTRIES);
    }
    storage.setItem(stoppedTurnKey(ids.sessionId), JSON.stringify(existing));
  } catch {
    // Ignore unavailable localStorage.
  }
}

function isCrossTabTurnStopped(ownerKey: string, ids: RunIds, now = Date.now()): boolean {
  const entries = readCrossTabTurnStops(ids.sessionId, now);
  return entries.some(
    entry => entry.ownerKey === ownerKey
      && entry.sessionId === ids.sessionId
      && entry.messageId === ids.messageId
      && entry.webTurnId === ids.webTurnId,
  );
}

function isSupersededByNewerTurnRecovery(ownerKey: string, ids: RunIds): boolean {
  const stored = readRunRecovery(ids.sessionId, ownerKey);
  if (!stored) return false;
  return stored.ids.webTurnId !== ids.webTurnId || stored.ids.messageId !== ids.messageId;
}

function readActiveStoppingOwners(sessionId: string, now = Date.now()): Record<string, number> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(stoppingLeaseKey(sessionId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(stoppingLeaseKey(sessionId));
      return {};
    }
    const active: Record<string, number> = {};
    let changed = false;
    for (const [owner, exp] of Object.entries(parsed)) {
      if (typeof exp === 'number' && Number.isFinite(exp) && exp > now) {
        active[owner] = exp;
      } else {
        changed = true;
      }
    }
    if (changed) {
      if (Object.keys(active).length === 0) storage.removeItem(stoppingLeaseKey(sessionId));
      else storage.setItem(stoppingLeaseKey(sessionId), JSON.stringify(active));
    }
    return active;
  } catch {
    return {};
  }
}

function writeStoppingOwnerEntry(sessionId: string, ownerId: string, now = Date.now()): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const map = readActiveStoppingOwners(sessionId, now);
    map[ownerId] = now + STOPPING_LEASE_TTL_MS;
    storage.setItem(stoppingLeaseKey(sessionId), JSON.stringify(map));
  } catch {
    // Ignore unavailable localStorage.
  }
}

function removeOwnStoppingOwnerEntry(sessionId: string, ownerId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const map = readActiveStoppingOwners(sessionId);
    if (!Object.prototype.hasOwnProperty.call(map, ownerId)) return;
    delete map[ownerId];
    if (Object.keys(map).length === 0) storage.removeItem(stoppingLeaseKey(sessionId));
    else storage.setItem(stoppingLeaseKey(sessionId), JSON.stringify(map));
  } catch {
    // Ignore unavailable localStorage.
  }
}

/**
 * Holds a cross-tab send-protection guard for `sessionId` while an explicit
 * `/run-control cancel` is in flight and waiting for the server to release the
 * run slot. Both Web-Lock and non-Web-Lock tabs honor this guard and reject
 * same-session sends with `run_in_progress` (`codexBusy`) until released.
 */
export function beginSessionStopping(sessionId: string): () => void {
  ensureUnloadCleanupRegistered();
  const ownerId = nextRecoveryLeaseOwner();
  stoppingSessions.set(sessionId, (stoppingSessions.get(sessionId) ?? 0) + 1);
  let owners = activeOwnStoppingOwners.get(sessionId);
  if (!owners) {
    owners = new Set();
    activeOwnStoppingOwners.set(sessionId, owners);
  }
  owners.add(ownerId);
  writeStoppingOwnerEntry(sessionId, ownerId);
  notifyRecoveryListeners();

  let active = true;
  const timer = setInterval(() => {
    if (!active) return;
    writeStoppingOwnerEntry(sessionId, ownerId);
  }, RECOVERY_LEASE_HEARTBEAT_MS);
  (timer as { unref?: () => void }).unref?.();

  return () => {
    if (!active) return;
    active = false;
    clearInterval(timer);
    const set = activeOwnStoppingOwners.get(sessionId);
    if (set) {
      set.delete(ownerId);
      if (set.size === 0) activeOwnStoppingOwners.delete(sessionId);
    }
    removeOwnStoppingOwnerEntry(sessionId, ownerId);
    const current = stoppingSessions.get(sessionId) ?? 0;
    if (current <= 1) stoppingSessions.delete(sessionId);
    else stoppingSessions.set(sessionId, current - 1);
    notifyRecoveryListeners();
  };
}

export function isSessionStopping(sessionId: string, now = Date.now()): boolean {
  if ((stoppingSessions.get(sessionId) ?? 0) > 0) return true;
  return Object.keys(readActiveStoppingOwners(sessionId, now)).length > 0;
}

function readActiveWaiters(sessionId: string, now = Date.now()): Record<string, number> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(recoveringWaitersKey(sessionId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(recoveringWaitersKey(sessionId));
      return {};
    }
    const active: Record<string, number> = {};
    let changed = false;
    for (const [owner, exp] of Object.entries(parsed)) {
      if (typeof exp === 'number' && Number.isFinite(exp) && exp > now) {
        active[owner] = exp;
      } else {
        changed = true;
      }
    }
    if (changed) {
      if (Object.keys(active).length === 0) storage.removeItem(recoveringWaitersKey(sessionId));
      else storage.setItem(recoveringWaitersKey(sessionId), JSON.stringify(active));
    }
    return active;
  } catch {
    return {};
  }
}

function writeWaiterEntry(sessionId: string, ownerId: string, now = Date.now()): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const waiters = readActiveWaiters(sessionId, now);
    waiters[ownerId] = now + RECOVERY_LEASE_TTL_MS;
    storage.setItem(recoveringWaitersKey(sessionId), JSON.stringify(waiters));
  } catch {
    // Ignore unavailable localStorage.
  }
}

function removeOwnWaiterEntry(sessionId: string, ownerId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const waiters = readActiveWaiters(sessionId);
    if (!Object.prototype.hasOwnProperty.call(waiters, ownerId)) return;
    delete waiters[ownerId];
    if (Object.keys(waiters).length === 0) storage.removeItem(recoveringWaitersKey(sessionId));
    else storage.setItem(recoveringWaitersKey(sessionId), JSON.stringify(waiters));
  } catch {
    // Ignore unavailable localStorage.
  }
}

function pickNextActiveWaiter(sessionId: string, excludeOwnerId: string, now = Date.now()): string | null {
  const waiters = readActiveWaiters(sessionId, now);
  for (const owner of Object.keys(waiters)) {
    if (owner !== excludeOwnerId) return owner;
  }
  return null;
}

function hasActiveRecoveryWaiter(sessionId: string, now = Date.now()): boolean {
  return Object.keys(readActiveWaiters(sessionId, now)).length > 0;
}

function registerRecoveryWaiter(sessionId: string, ownerId: string): () => void {
  ensureUnloadCleanupRegistered();
  let owners = activeOwnWaiterOwners.get(sessionId);
  if (!owners) {
    owners = new Set();
    activeOwnWaiterOwners.set(sessionId, owners);
  }
  owners.add(ownerId);
  writeWaiterEntry(sessionId, ownerId);
  let active = true;
  const timer = setInterval(() => {
    if (!active) return;
    writeWaiterEntry(sessionId, ownerId);
  }, RECOVERY_LEASE_HEARTBEAT_MS);
  (timer as { unref?: () => void }).unref?.();

  return () => {
    if (!active) return;
    active = false;
    clearInterval(timer);
    const set = activeOwnWaiterOwners.get(sessionId);
    if (set) {
      set.delete(ownerId);
      if (set.size === 0) activeOwnWaiterOwners.delete(sessionId);
    }
    removeOwnWaiterEntry(sessionId, ownerId);
  };
}

function writeRecoveryLeaseForOwner(sessionId: string, ownerId: string, hasWebLock: boolean): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const record: RecoveryLeaseRecord = {
      owner: ownerId,
      expiresAt: Date.now() + RECOVERY_LEASE_TTL_MS,
      hasWebLock,
    };
    storage.setItem(recoveringLeaseKey(sessionId), JSON.stringify(record));
  } catch {
    // Ignore unavailable/quota-exceeded localStorage.
  }
}

function readRecoveryLease(sessionId: string, now = Date.now()): RecoveryLeaseRecord | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(recoveringLeaseKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoveryLeaseRecord>;
    if (
      !parsed
      || typeof parsed.owner !== 'string'
      || typeof parsed.expiresAt !== 'number'
      || !Number.isFinite(parsed.expiresAt)
    ) {
      storage.removeItem(recoveringLeaseKey(sessionId));
      return null;
    }
    if (parsed.expiresAt <= now) {
      storage.removeItem(recoveringLeaseKey(sessionId));
      return null;
    }
    return {
      owner: parsed.owner,
      expiresAt: parsed.expiresAt,
      hasWebLock: Boolean(parsed.hasWebLock),
    };
  } catch {
    return null;
  }
}

function removeOwnRecoveryLease(sessionId: string, ownerId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(recoveringLeaseKey(sessionId));
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<RecoveryLeaseRecord>;
    if (parsed.owner === ownerId) {
      storage.removeItem(recoveringLeaseKey(sessionId));
    }
  } catch {
    // Ignore unavailable localStorage.
  }
}

export function clearStaleCrossTabRecoveryLease(sessionId: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const lease = readRecoveryLease(sessionId);
    if (lease && !isOwnTabLeaseOwner(lease.owner) && lease.hasWebLock) {
      storage.removeItem(recoveringLeaseKey(sessionId));
    }
  } catch {
    // Ignore unavailable localStorage.
  }
}

function ensureUnloadCleanupRegistered(): void {
  if (unloadListenerRegistered || typeof window === 'undefined') return;
  unloadListenerRegistered = true;
  const clearAllOwnLeases = () => {
    for (const [sessionId, owners] of Array.from(activeOwnStoppingOwners.entries())) {
      for (const ownerId of Array.from(owners)) {
        removeOwnStoppingOwnerEntry(sessionId, ownerId);
      }
    }
    for (const [sessionId, owners] of Array.from(activeOwnWaiterOwners.entries())) {
      for (const ownerId of Array.from(owners)) {
        removeOwnWaiterEntry(sessionId, ownerId);
      }
    }
    for (const [sessionId, owners] of Array.from(activeOwnLeaseOwners.entries())) {
      for (const ownerId of Array.from(owners)) {
        removeOwnRecoveryLease(sessionId, ownerId);
      }
    }
  };
  window.addEventListener('pagehide', clearAllOwnLeases);
  window.addEventListener('beforeunload', clearAllOwnLeases);
}

/**
 * Atomically transfers lease ownership to the next queued waiter if the recovery
 * record is still active (closing any 0..250ms empty-lease window), otherwise
 * removes the lease strictly if `ownerId` still owns it.
 */
function releaseOrHandoffOwnLease(
  sessionId: string,
  ownerId: string,
  hasWebLock: boolean,
  allowHandoff: boolean,
): void {
  const current = readRecoveryLease(sessionId);
  if (!current || current.owner !== ownerId) return;
  if (allowHandoff) {
    const nextWaiter = pickNextActiveWaiter(sessionId, ownerId);
    if (nextWaiter) {
      writeRecoveryLeaseForOwner(sessionId, nextWaiter, hasWebLock);
      return;
    }
  }
  removeOwnRecoveryLease(sessionId, ownerId);
}

/**
 * Acquires lease ownership in localStorage for `ownerId` and keeps it renewed
 * via a 5s heartbeat that NEVER overwrites a foreign owner's active lease.
 * Calling the returned release function stops the heartbeat and deletes the
 * lease ONLY if `ownerId` still owns it.
 */
function startOwnedRecoveryLease(
  sessionId: string,
  ownerId: string,
  hasWebLock: boolean,
): { stopHeartbeat: () => void; release: () => void } {
  ensureUnloadCleanupRegistered();
  let owners = activeOwnLeaseOwners.get(sessionId);
  if (!owners) {
    owners = new Set();
    activeOwnLeaseOwners.set(sessionId, owners);
  }
  owners.add(ownerId);
  writeRecoveryLeaseForOwner(sessionId, ownerId, hasWebLock);
  let heartbeatActive = true;
  let released = false;
  const timer = setInterval(() => {
    if (!heartbeatActive) return;
    const current = readRecoveryLease(sessionId);
    if (current && current.owner !== ownerId) return;
    writeRecoveryLeaseForOwner(sessionId, ownerId, hasWebLock);
  }, RECOVERY_LEASE_HEARTBEAT_MS);
  (timer as { unref?: () => void }).unref?.();

  const stopHeartbeat = () => {
    if (!heartbeatActive) return;
    heartbeatActive = false;
    clearInterval(timer);
  };

  const release = () => {
    stopHeartbeat();
    if (released) return;
    released = true;
    const set = activeOwnLeaseOwners.get(sessionId);
    if (set) {
      set.delete(ownerId);
      if (set.size === 0) activeOwnLeaseOwners.delete(sessionId);
    }
    removeOwnRecoveryLease(sessionId, ownerId);
  };

  return { stopHeartbeat, release };
}

function notifyRecoveryListeners() {
  for (const listener of Array.from(recoveryListeners)) {
    try {
      listener();
    } catch {
      // Never break recovery teardown.
    }
  }
}

function incrementLocalRecoveryCount(sessionId: string): number {
  const nextCount = (recoveringSessions.get(sessionId) ?? 0) + 1;
  recoveringSessions.set(sessionId, nextCount);
  notifyRecoveryListeners();
  return nextCount;
}

function decrementLocalRecoveryCount(sessionId: string): number {
  const current = recoveringSessions.get(sessionId) ?? 0;
  const nextCount = current <= 1 ? 0 : current - 1;
  if (nextCount === 0) recoveringSessions.delete(sessionId);
  else recoveringSessions.set(sessionId, nextCount);
  notifyRecoveryListeners();
  return nextCount;
}

export function beginSessionRecovery(sessionId: string): void {
  const nextCount = incrementLocalRecoveryCount(sessionId);
  if (nextCount === 1 && !standaloneLeaseReleases.has(sessionId)) {
    const existing = readRecoveryLease(sessionId);
    if (!existing || existing.owner === RECOVERY_TAB_OWNER) {
      standaloneLeaseReleases.set(
        sessionId,
        startOwnedRecoveryLease(sessionId, RECOVERY_TAB_OWNER, false).release,
      );
    }
  }
}

export function endSessionRecovery(sessionId: string): void {
  const nextCount = decrementLocalRecoveryCount(sessionId);
  if (nextCount === 0) {
    const release = standaloneLeaseReleases.get(sessionId);
    if (release) {
      standaloneLeaseReleases.delete(sessionId);
      release();
    }
  }
}

export function isSessionRecovering(
  sessionId: string,
  options?: { respectWebLock?: boolean },
): boolean {
  if (isSessionStopping(sessionId)) return true;
  if ((recoveringSessions.get(sessionId) ?? 0) > 0) return true;
  const lease = readRecoveryLease(sessionId);
  if (lease) {
    if (options?.respectWebLock && lease.hasWebLock && !isOwnTabLeaseOwner(lease.owner)) {
      // Defer to Web Lock acquisition in withSessionTurnLock so a crashed tab
      // whose Web Lock was already released by the browser never blocks sends.
      return false;
    }
    return true;
  }
  if (!options?.respectWebLock && hasStoredRunRecovery(sessionId) && hasActiveRecoveryWaiter(sessionId)) {
    return true;
  }
  return false;
}

export function subscribeSessionRecovery(listener: () => void): () => void {
  recoveryListeners.add(listener);
  return () => {
    recoveryListeners.delete(listener);
  };
}

/**
 * Waits to become the sole exclusive Web Lock holder for `oddenova:agent-turn:${sessionId}`.
 * - Never uses `ifAvailable: true` so a second recovering tab NEVER reads `/run-stream`
 *   in parallel without holding the exclusive lock.
 * - Invokes `onGranted()` synchronously inside the lock grant callback so the new
 *   sole owner's `localStorage` lease is written immediately upon atomic handoff.
 * - Respects `waitSignal` while queued; aborting before grant exits cleanly without
 *   invoking `onGranted()` or touching the current holder's lease.
 */
async function acquireExclusiveRecoveryWebLock(
  sessionId: string,
  waitSignal: AbortSignal | undefined,
  onGranted: () => void,
  locks: Pick<LockManager, 'request'> | undefined = globalThis.navigator?.locks,
): Promise<{ held: boolean; release: () => Promise<void> }> {
  if (!locks?.request) return { held: false, release: async () => {} };
  if (waitSignal?.aborted) return { held: false, release: async () => {} };

  let releaseLock: (() => void) | undefined;
  const holdPromise = new Promise<void>(resolve => { releaseLock = resolve; });
  let settled = false;
  let granted = false;
  let abortedBeforeGrant = false;
  let requestPromise: Promise<unknown> = Promise.resolve();

  return await new Promise<{ held: boolean; release: () => Promise<void> }>(resolve => {
    const finish = (held: boolean) => {
      if (settled) return;
      settled = true;
      waitSignal?.removeEventListener('abort', onWaitAbort);
      resolve({
        held,
        release: async () => {
          releaseLock?.();
          await requestPromise.catch(() => {});
        },
      });
    };
    const onWaitAbort = () => {
      if (granted) return;
      abortedBeforeGrant = true;
      finish(false);
    };
    waitSignal?.addEventListener('abort', onWaitAbort, { once: true });

    const options: LockOptions = waitSignal ? { signal: waitSignal } : {};
    requestPromise = Promise.resolve(
      locks.request(sessionTurnLockName(sessionId), options, async lock => {
        if (!lock || abortedBeforeGrant) {
          if (!abortedBeforeGrant) finish(false);
          return;
        }
        granted = true;
        onGranted();
        finish(true);
        await holdPromise;
      }),
    );
    void requestPromise.catch(() => {
      if (!granted) finish(false);
    });
  });
}

function waitForLeaseStorageOrTimeout(
  sessionId: string,
  ms: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const leaseKey = recoveringLeaseKey(sessionId);
    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
      }
      resolve(completed);
    };
    const onAbort = () => finish(false);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === leaseKey) {
        finish(true);
      }
    };
    const timer = setTimeout(() => finish(true), Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
    }
  });
}

async function waitForNonWebLockLeaseOwnership(
  sessionId: string,
  ownerId: string,
  remainingMs: () => number,
  waitSignal: AbortSignal | undefined,
): Promise<{ stopHeartbeat: () => void; release: () => void } | null> {
  const unregisterWaiter = registerRecoveryWaiter(sessionId, ownerId);
  try {
    while (true) {
      if (waitSignal?.aborted || remainingMs() <= 0) return null;
      const existing = readRecoveryLease(sessionId);
      if (!existing || existing.owner === ownerId) {
        unregisterWaiter();
        return startOwnedRecoveryLease(sessionId, ownerId, false);
      }
      const waitMs = Math.min(250, Math.max(10, existing.expiresAt - Date.now()), remainingMs());
      if (waitMs <= 0) return null;
      const completed = await waitForLeaseStorageOrTimeout(sessionId, waitMs, waitSignal);
      if (!completed) return null;
    }
  } finally {
    unregisterWaiter();
  }
}

function findMatchingStoredRecovery(ids: RunIds, ownerKey: string): StoredRunRecovery | null {
  const stored = readRunRecovery(ids.sessionId, ownerKey);
  if (
    stored
    && stored.ids.webTurnId === ids.webTurnId
    && stored.ids.messageId === ids.messageId
  ) {
    return stored;
  }
  return null;
}

function hasMismatchedOptionalIds(frame: object, ids: RunIds): boolean {
  const record = frame as Record<string, unknown>;
  if (record.sessionId !== undefined && record.sessionId !== ids.sessionId) return true;
  if (record.messageId !== undefined && record.messageId !== ids.messageId) return true;
  if (record.webTurnId !== undefined && record.webTurnId !== ids.webTurnId) return true;
  return false;
}

function isValidRunFrameForIds(frame: RunFrame, ids: RunIds): boolean {
  return frame.sessionId === ids.sessionId
    && frame.messageId === ids.messageId
    && frame.webTurnId === ids.webTurnId
    && typeof frame.seq === 'number'
    && Number.isInteger(frame.seq)
    && frame.seq >= 1;
}

export type SessionRecoveryResult =
  | { status: 'finished'; state: RunState }
  | { status: 'candidate'; state: RunState }
  | { status: 'interrupted'; state?: RunState }
  | { status: 'stopped'; localStopped: true; serverCancelConfirmed: boolean }
  | { status: 'detached' }
  | { status: 'unconfirmed'; state?: RunState }
  | { status: 'unknown' };

async function sendExplicitCancel(
  ids: RunIds,
  uiLanguage?: string,
  preferredToken?: string,
): Promise<{ localStopped: true; serverCancelConfirmed: boolean }> {
  const budget = createTimeoutSignal(5_000);
  try {
    const response = await post('run-control', { ...ids, control: { action: 'cancel' } }, budget.signal, undefined, {
      uiLanguage,
      headerTimeoutMs: 5_000,
      ...(preferredToken && { preferredToken }),
    });
    if (response.status === 200) {
      const parsed = await awaitWithSignal(
        response.json().catch(() => null),
        budget.signal,
      ).catch(() => null) as { ok?: unknown } | null;
      if (parsed && typeof parsed === 'object' && parsed.ok === true) {
        return { localStopped: true, serverCancelConfirmed: true };
      }
    }
    return { localStopped: true, serverCancelConfirmed: false };
  } catch {
    return { localStopped: true, serverCancelConfirmed: false };
  } finally {
    budget.clear();
  }
}

async function fetchStatusOnce(
  ids: RunIds,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RunState | undefined> {
  const boundedMs = Math.max(1, Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, Math.ceil(timeoutMs)));
  const budget = createTimeoutSignal(boundedMs);
  try {
    const combined = signal ? AbortSignal.any([signal, budget.signal]) : budget.signal;
    const response = await post('run-status', ids, combined, undefined, {
      headerTimeoutMs: boundedMs,
    });
    const parsed = await awaitWithSignal(response.json(), combined) as { state?: RunState };
    return parsed.state;
  } catch {
    return undefined;
  } finally {
    budget.clear();
  }
}

function waitAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Recovers an in-flight or recently settled Service Run after refresh or
 * cross-tab reopen:
 * - Prefers live `resume(seq)` when a valid owner-scoped `resumeToken` exists
 *   and server supports `X-Codex-Resume: 1`.
 * - Bounded strictly by 60s (`DISCONNECT_GRACE_MS`), exiting immediately on
 *   terminal state, explicit cancel, or user Stop.
 * - Never auto-applies an unconfirmed candidate or duplicates a direct reply.
 * - Pressing Stop immediately cancels recovery and dispatches `/run-control`
 *   `cancel` without letting late frames overwrite stopped state.
 */
export async function recoverCodexSessionRun(params: {
  ids: RunIds;
  ownerKey: string;
  uiLanguage?: string;
  /** Explicit user Stop signal: immediately cancels recovery AND dispatches /run-control cancel. */
  signal?: AbortSignal;
  /** Local unmount/navigation signal: stops local recovery WITHOUT cancelling the server run. */
  detachSignal?: AbortSignal;
  onProgress?: (event: Parameters<NonNullable<import('./conversation').ConversationRequest['onProgress']>>[0]) => void;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  preferredToken?: string;
  locks?: Pick<LockManager, 'request'> | null;
}): Promise<SessionRecoveryResult> {
  const { ids, ownerKey, uiLanguage, signal, detachSignal, onProgress, preferredToken, locks } = params;
  const maxWaitMs = Math.max(1, Math.min(params.maxWaitMs ?? DISCONNECT_GRACE_MS, DISCONNECT_GRACE_MS));
  const pollIntervalMs = Math.max(100, params.pollIntervalMs ?? 2_000);
  const startedAt = performance.now();
  const remainingMs = () => Math.max(0, maxWaitMs - (performance.now() - startedAt));
  const recoveryBudget = createTimeoutSignal(maxWaitMs);
  const crossTabStopController = new AbortController();
  const combinedSignals = [
    signal,
    detachSignal,
    recoveryBudget.signal,
    crossTabStopController.signal,
  ].filter((s): s is AbortSignal => Boolean(s));
  const combinedSignal = combinedSignals.length > 1 ? AbortSignal.any(combinedSignals) : combinedSignals[0];

  const resolvedLocks = locks === undefined ? globalThis.navigator?.locks : locks;
  const usesWebLock = Boolean(resolvedLocks && typeof resolvedLocks.request === 'function');
  const leaseOwnerId = nextRecoveryLeaseOwner();
  const hadMatchingStoredBeforeLock = Boolean(findMatchingStoredRecovery(ids, ownerKey));

  const checkCrossTabStopped = () => {
    if (
      !crossTabStopController.signal.aborted
      && (isCrossTabTurnStopped(ownerKey, ids) || isSupersededByNewerTurnRecovery(ownerKey, ids))
    ) {
      crossTabStopController.abort();
    }
    return crossTabStopController.signal.aborted;
  };
  const stopKey = stoppedTurnKey(ids.sessionId);
  const recKey = recoveryKey(ids.sessionId);
  const onStopStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === stopKey || event.key === recKey) {
      checkCrossTabStopped();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStopStorage);
  }
  const stopPollTimer = setInterval(() => {
    checkCrossTabStopped();
  }, CROSS_TAB_STOP_POLL_MS);
  (stopPollTimer as { unref?: () => void }).unref?.();

  const stopTurnExplicitly = async (): Promise<SessionRecoveryResult> => {
    // Hold cross-tab send protection across the entire cancel roundtrip so no
    // tab (neither active A nor stopping B) can submit a new turn before the
    // server finishes unwinding the old run and releasing its session slot.
    const releaseStopping = beginSessionStopping(ids.sessionId);
    try {
      // Only cancel and clear the exact matching account + session + message + turn.
      clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
      publishCrossTabTurnStop(ownerKey, ids);
      const cancelResult = await sendExplicitCancel(ids, uiLanguage, preferredToken);
      return { status: 'stopped', ...cancelResult };
    } finally {
      releaseStopping();
    }
  };

  // Mark local recovery presence immediately (blocks same-tab sends while queued),
  // but NEVER touch the shared localStorage lease or open /run-stream until we
  // become the sole exclusive holder.
  incrementLocalRecoveryCount(ids.sessionId);
  let leaseHandle: { stopHeartbeat: () => void; release: () => void } = {
    stopHeartbeat: () => {},
    release: () => {},
  };
  let unregisterQueuedWaiter = () => {};
  let releaseWebLock: () => Promise<void> = async () => {};
  let allowLeaseHandoffOnExit = true;
  try {
    if (signal?.aborted) {
      allowLeaseHandoffOnExit = false;
      return await stopTurnExplicitly();
    }
    if (checkCrossTabStopped()) {
      allowLeaseHandoffOnExit = false;
      return { status: 'interrupted', state: { phase: 'interrupted' } };
    }
    if (detachSignal?.aborted) {
      return { status: 'detached' };
    }

    if (usesWebLock && resolvedLocks) {
      unregisterQueuedWaiter = registerRecoveryWaiter(ids.sessionId, leaseOwnerId);
      const lockHandle = await acquireExclusiveRecoveryWebLock(
        ids.sessionId,
        combinedSignal,
        () => {
          // Synchronously claim lease ownership the instant the exclusive Web Lock
          // is granted, closing any handoff race before a concurrent tab can send.
          unregisterQueuedWaiter();
          leaseHandle = startOwnedRecoveryLease(ids.sessionId, leaseOwnerId, true);
        },
        resolvedLocks,
      );
      unregisterQueuedWaiter();
      releaseWebLock = lockHandle.release;
      if (!lockHandle.held) {
        if (signal?.aborted) {
          allowLeaseHandoffOnExit = false;
          return await stopTurnExplicitly();
        }
        if (checkCrossTabStopped()) {
          allowLeaseHandoffOnExit = false;
          return { status: 'interrupted', state: { phase: 'interrupted' } };
        }
        if (detachSignal?.aborted) {
          return { status: 'detached' };
        }
        return { status: 'unconfirmed' };
      }
    } else {
      const acquiredLeaseHandle = await waitForNonWebLockLeaseOwnership(
        ids.sessionId,
        leaseOwnerId,
        remainingMs,
        combinedSignal,
      );
      if (!acquiredLeaseHandle) {
        if (signal?.aborted) {
          allowLeaseHandoffOnExit = false;
          return await stopTurnExplicitly();
        }
        if (checkCrossTabStopped()) {
          allowLeaseHandoffOnExit = false;
          return { status: 'interrupted', state: { phase: 'interrupted' } };
        }
        if (detachSignal?.aborted) {
          return { status: 'detached' };
        }
        return { status: 'unconfirmed' };
      }
      leaseHandle = acquiredLeaseHandle;
    }

    if (signal?.aborted) {
      allowLeaseHandoffOnExit = false;
      return await stopTurnExplicitly();
    }
    if (checkCrossTabStopped()) {
      allowLeaseHandoffOnExit = false;
      return { status: 'interrupted', state: { phase: 'interrupted' } };
    }
    if (detachSignal?.aborted) {
      return { status: 'detached' };
    }

    // Re-read the latest persisted recovery record AFTER acquiring sole ownership.
    // If a prior holder already completed this turn and cleared the record while
    // we were queued, exit cleanly without opening a duplicate stream.
    const matchingStored = findMatchingStoredRecovery(ids, ownerKey);
    if (hadMatchingStoredBeforeLock && !matchingStored) {
      allowLeaseHandoffOnExit = false;
      return { status: 'detached' };
    }

    // 1) If we have a valid owner-scoped resumeToken and server declared resume support,
    // attempt live resume(seq) first.
    let streamRejected = false;
    if (matchingStored?.resumeSupported && matchingStored.resumeToken && remainingMs() > 0) {
      let lastSeq = matchingStored.lastSeq;
      try {
        const response = await post(
          'run-stream',
          { ...ids, resumeToken: matchingStored.resumeToken, afterSeq: lastSeq },
          combinedSignal,
          undefined,
          {
            uiLanguage,
            userSignal: signal,
            headerTimeoutMs: Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, remainingMs()),
            ...(preferredToken && { preferredToken }),
          },
        );
        if (parseResumeCapabilityHeader(response.headers?.get?.(CODEX_RESUME_HEADER))) {
          for await (const frame of readEvents<RunFrame | RunStreamControlFrame>(response, {
            uiLanguage,
            userSignal: signal,
            totalSignal: combinedSignal,
          })) {
            if (signal?.aborted || checkCrossTabStopped()) break;
            if ('type' in frame && frame.type === 'resume_init') {
              if (hasMismatchedOptionalIds(frame, ids)) {
                streamRejected = true;
                break;
              }
              continue;
            }
            if ('type' in frame && frame.type === 'replay_gap') {
              if (hasMismatchedOptionalIds(frame, ids)) {
                streamRejected = true;
                break;
              }
              const gapState = frame.state;
              if (gapState?.phase === 'finished') {
                clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
                allowLeaseHandoffOnExit = false;
                return { status: 'finished', state: gapState };
              }
              if (gapState?.phase === 'candidate') {
                return { status: 'candidate', state: gapState };
              }
              if (gapState?.phase === 'interrupted') {
                clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
                allowLeaseHandoffOnExit = false;
                return { status: 'interrupted', state: gapState };
              }
              break;
            }
            if ('ticket' in frame) {
              if (hasMismatchedOptionalIds(frame, ids)) {
                streamRejected = true;
                break;
              }
              continue;
            }
            // Validate all 3 turn IDs and strict seq continuity BEFORE accepting any frame.
            if (!isValidRunFrameForIds(frame, ids)) {
              streamRejected = true;
              break;
            }
            if (frame.seq <= lastSeq) continue;
            if (frame.seq !== lastSeq + 1) {
              streamRejected = true;
              break;
            }
            lastSeq = frame.seq;
            updateRunRecoverySeq(ids.sessionId, ids.webTurnId, lastSeq);
            const { event } = frame;
            if (event.type === 'progress') {
              onProgress?.(event.event);
            } else if (event.type === 'candidate') {
              return {
                status: 'candidate',
                state: {
                  phase: 'candidate',
                  confirmed: false,
                  candidate: {
                    token: event.token,
                    code: event.code,
                    changed: event.changed,
                    revisionId: event.changed ? 'rev-' + ids.webTurnId : null,
                  },
                },
              };
            } else if (event.type === 'finished') {
              clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
              allowLeaseHandoffOnExit = false;
              return {
                status: 'finished',
                state: {
                  phase: 'finished',
                  route: event.route,
                  final: event.text,
                  finalSystemNotice: event.systemNotice,
                  finalReceipt: event.receipt,
                  receipt: event.receipt,
                },
              };
            } else if (event.type === 'duplicate') {
              clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
              allowLeaseHandoffOnExit = false;
              if (event.state.phase === 'finished') return { status: 'finished', state: event.state };
              if (event.state.phase === 'candidate') return { status: 'candidate', state: event.state };
              return { status: 'interrupted', state: event.state };
            } else if (event.type === 'error') {
              clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
              allowLeaseHandoffOnExit = false;
              const postErrState = await fetchStatusOnce(ids, Math.min(RUN_STATUS_PROBE_TIMEOUT_MS, Math.max(1, remainingMs())), signal);
              return { status: 'interrupted', state: postErrState };
            }
          }
        }
      } catch {
        // Fall through to stop handling or read-only status check below.
      }
      if (signal?.aborted) {
        allowLeaseHandoffOnExit = false;
        return await stopTurnExplicitly();
      }
      if (checkCrossTabStopped()) {
        allowLeaseHandoffOnExit = false;
        return { status: 'interrupted', state: { phase: 'interrupted' } };
      }
      if (detachSignal?.aborted) return { status: 'detached' };
    }

    // 2) Read-only `/run-status` reconciliation (also handles old snapshots and cold recovery).
    // Note: `/run-status` never extends server disconnect grace.
    let lastState: RunState | undefined;
    while (true) {
      if (signal?.aborted) {
        allowLeaseHandoffOnExit = false;
        return await stopTurnExplicitly();
      }
      if (checkCrossTabStopped()) {
        allowLeaseHandoffOnExit = false;
        return { status: 'interrupted', state: { phase: 'interrupted' } };
      }
      if (detachSignal?.aborted) return { status: 'detached' };
      const left = remainingMs();
      if (left <= 0) {
        return { status: 'unconfirmed', state: lastState };
      }
      const state = await fetchStatusOnce(ids, left, combinedSignal);
      if (signal?.aborted) {
        allowLeaseHandoffOnExit = false;
        return await stopTurnExplicitly();
      }
      if (checkCrossTabStopped()) {
        allowLeaseHandoffOnExit = false;
        return { status: 'interrupted', state: { phase: 'interrupted' } };
      }
      if (detachSignal?.aborted) return { status: 'detached' };
      lastState = state;
      if (!state) {
        if (streamRejected) {
          return { status: 'unconfirmed' };
        }
        clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
        allowLeaseHandoffOnExit = false;
        return { status: 'unknown' };
      }
      if (state.phase === 'finished') {
        clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
        allowLeaseHandoffOnExit = false;
        return { status: 'finished', state };
      }
      if (state.phase === 'candidate') {
        return { status: 'candidate', state };
      }
      if (state.phase === 'interrupted') {
        clearRunRecovery(ids.sessionId, ids.webTurnId, ids.messageId, ownerKey);
        allowLeaseHandoffOnExit = false;
        return { status: 'interrupted', state };
      }
      // Still running/accepted on server: wait bounded interval (within 60s cap) or abort immediately on Stop.
      const waitMs = Math.min(pollIntervalMs, remainingMs());
      if (waitMs <= 0) return { status: 'unconfirmed', state };
      const keptWaiting = await waitAbortable(waitMs, combinedSignal);
      if (!keptWaiting && signal?.aborted) {
        allowLeaseHandoffOnExit = false;
        return await stopTurnExplicitly();
      }
      if (checkCrossTabStopped()) {
        allowLeaseHandoffOnExit = false;
        return { status: 'interrupted', state: { phase: 'interrupted' } };
      }
    }
  } finally {
    clearInterval(stopPollTimer);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStopStorage);
    }
    recoveryBudget.clear();
    unregisterQueuedWaiter();
    leaseHandle.stopHeartbeat();
    // If exiting mid-recovery with the recovery record still active and a live
    // successor waiter queued, atomically hand off lease ownership BEFORE
    // releasing the Web Lock so there is zero empty-lease gap (both with and
    // without Web Locks).
    const canHandoff = allowLeaseHandoffOnExit && Boolean(findMatchingStoredRecovery(ids, ownerKey));
    releaseOrHandoffOwnLease(ids.sessionId, leaseOwnerId, usesWebLock, canHandoff);
    await releaseWebLock();
    // Cleanup local owner bookkeeping (and remove lease ONLY if still owned by us).
    leaseHandle.release();
    decrementLocalRecoveryCount(ids.sessionId);
  }
}
