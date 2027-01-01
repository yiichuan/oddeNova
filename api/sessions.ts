import { gridStamp, validSessionGrid } from '../shared/session-grid.js';
import { randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSafeChatMessageTransfer } from '../src/lib/humming-transfer.js';
import {
  getStringQuery,
  isMissingGridColumnError,
  isMissingGridRpcError,
  isUuid,
  requireUser,
  rowToSession,
  sessionToRow,
  toEpochMillis,
  withoutGridSettings,
  type ApiSession,
  type SessionRow,
} from '../server/session-utils.js';
import {
  decodeSessionCursor,
  encodeSessionCursor,
  parsePageLimit,
  rowToFavoriteSummary,
  rowToSessionSummary,
  type SessionCursor,
} from '../server/session-pagination.js';
import { normalizeSessionTitle } from '../shared/session-title.js';
import { titleSearchPattern } from '../server/session-search.js';

const LEGACY_FULL_SESSION_COLUMNS = 'id,title,code,messages,input_mode,revisions,suggestions,external_source,favorited_at,created_at,updated_at';
const FULL_SESSION_COLUMNS = 'id,title,code,messages,input_mode,revisions,suggestions,grid_settings,external_source,favorited_at,created_at,updated_at';
const SESSION_SUMMARY_COLUMNS = 'id,title,updated_at';
const FAVORITE_SUMMARY_COLUMNS = 'id,title,updated_at,favorited_at';

type SessionResource = 'sessions' | 'favorites';

function setPrivateNoStore(res: VercelResponse): void {
  res.setHeader('Cache-Control', 'private, no-store');
}

function isSessionResource(value: string | null): value is SessionResource {
  return value === 'sessions' || value === 'favorites';
}

function getCursorValue(row: SessionRow, resource: SessionResource): string {
  const value = resource === 'favorites' ? row.favorited_at : row.updated_at;
  if (typeof value !== 'string' || !value) throw new Error('Invalid session timestamp');
  return value;
}

function encodeRowCursor(row: SessionRow, resource: SessionResource): string {
  return encodeSessionCursor({
    sortValue: getCursorValue(row, resource),
    id: row.id,
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setPrivateNoStore(res);

  const id = getStringQuery(req, 'id');
  const action = getStringQuery(req, 'action');
  const resourceValue = getStringQuery(req, 'resource');
  const resource = resourceValue ?? 'sessions';

  if (!isSessionResource(resource)) {
    return void res.status(400).json({ error: 'Invalid session resource' });
  }
  if (id !== null && !isUuid(id)) {
    return void res.status(400).json({ error: 'Invalid session id' });
  }
  if (action !== null && !(resource === 'favorites' && action === 'continue')) {
    return void res.status(400).json({ error: 'Invalid session action' });
  }
  if (action === 'continue') {
    if (!id) return void res.status(400).json({ error: 'Missing session id' });
    if (req.method !== 'POST') return void res.status(405).json({ error: 'Method not allowed' });
    return continueFavorite(req, res, id);
  }

  if (req.method === 'GET') {
    return id ? getSession(req, res, id) : listSessions(req, res, resource);
  }
  if (!id && (req.method === 'PUT' || req.method === 'DELETE')) {
    return void res.status(400).json({ error: 'Missing session id' });
  }
  if (resource === 'favorites') {
    if (!id) return void res.status(400).json({ error: 'Missing session id' });
    if (req.method === 'PUT') return favoriteSession(req, res, id);
    if (req.method === 'DELETE') return unfavoriteSession(req, res, id);
    return void res.status(405).json({ error: 'Method not allowed' });
  }
  if (req.method === 'PUT') return upsertSession(req, res, id!);
  if (req.method === 'DELETE') return deleteSession(req, res, id!);
  return void res.status(405).json({ error: 'Method not allowed' });
}

async function listSessions(
  req: VercelRequest,
  res: VercelResponse,
  resource: SessionResource,
) {
  let limit: number;
  let cursor: SessionCursor | undefined;
  try {
    limit = parsePageLimit(getStringQuery(req, 'limit') ?? undefined);
    const cursorValue = getStringQuery(req, 'cursor');
    cursor = cursorValue ? decodeSessionCursor(cursorValue) : undefined;
  } catch (error) {
    return void res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid pagination' });
  }

  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    const sortColumn = resource === 'favorites' ? 'favorited_at' : 'updated_at';
    const select = resource === 'favorites' ? FAVORITE_SUMMARY_COLUMNS : SESSION_SUMMARY_COLUMNS;
    let query = auth.supabase
      .from('sessions')
      .select(select)
      .eq('user_id', auth.user.id);

    query = resource === 'favorites'
      ? query.not('favorited_at', 'is', null)
      : query.is('favorited_at', null);

    const searchPattern = titleSearchPattern(getStringQuery(req, 'q') ?? undefined);
    if (searchPattern !== null) {
      query = query.filter('title', 'imatch', searchPattern);
    }

    if (cursor) {
      query = query.or(
        `${sortColumn}.lt.${cursor.sortValue},and(${sortColumn}.eq.${cursor.sortValue},id.lt.${cursor.id})`,
      );
    }

    const { data, error } = await query
      .order(sortColumn, { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);

    if (error) return void res.status(500).json({ error: error.message });

    const rows = (Array.isArray(data) ? data : []) as unknown as SessionRow[];
    const pageRows = rows.slice(0, limit);
    const items = resource === 'favorites'
      ? pageRows.map(rowToFavoriteSummary)
      : pageRows.map(rowToSessionSummary);
    const nextCursor = rows.length > limit && pageRows.length > 0
      ? encodeRowCursor(pageRows[pageRows.length - 1], resource)
      : null;

    return void res.status(200).json({ items, nextCursor });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

async function getSession(req: VercelRequest, res: VercelResponse, id: string) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    let { data, error } = await auth.supabase
      .from('sessions')
      .select(FULL_SESSION_COLUMNS)
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .maybeSingle();

    if (isMissingGridColumnError(error)) {
      console.warn('[sessions] grid_settings column missing; falling back to legacy session read');
      ({ data, error } = await auth.supabase
        .from('sessions')
        .select(LEGACY_FULL_SESSION_COLUMNS)
        .eq('id', id)
        .eq('user_id', auth.user.id)
        .maybeSingle());
    }

    if (error) return void res.status(500).json({ error: error.message });
    if (!data) return void res.status(404).json({ error: 'Session not found' });
    return void res.status(200).json({ session: rowToSession(data as SessionRow) });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

async function continueFavorite(req: VercelRequest, res: VercelResponse, id: string) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    let useLegacyColumns = false;
    let sourceRow: SessionRow | null = null;
    let sourceError: { message: string } | null = null;
    {
      const result = await auth.supabase
        .from('sessions')
        .select(FULL_SESSION_COLUMNS)
        .eq('id', id)
        .eq('user_id', auth.user.id)
        .not('favorited_at', 'is', null)
        .maybeSingle();
      sourceRow = result.data as SessionRow | null;
      sourceError = result.error;
    }

    if (isMissingGridColumnError(sourceError)) {
      console.warn('[sessions] grid_settings column missing; falling back to legacy favorite continue');
      useLegacyColumns = true;
      const result = await auth.supabase
        .from('sessions')
        .select(LEGACY_FULL_SESSION_COLUMNS)
        .eq('id', id)
        .eq('user_id', auth.user.id)
        .not('favorited_at', 'is', null)
        .maybeSingle();
      sourceRow = result.data as SessionRow | null;
      sourceError = result.error;
    }

    if (sourceError) return void res.status(500).json({ error: sourceError.message });
    if (!sourceRow) return void res.status(404).json({ error: 'Favorited session not found' });

    const requestedCode = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as { code?: unknown }).code
      : undefined;
    const code = typeof requestedCode === 'string' ? requestedCode : sourceRow.code;
    const now = new Date().toISOString();
    const newRow = {
      id: randomUUID(),
      user_id: auth.user.id,
      title: normalizeSessionTitle(sourceRow.title, 'New Session'),
      code,
      messages: Array.isArray(sourceRow.messages) ? sourceRow.messages : [],
      input_mode: sourceRow.input_mode,
      revisions: Array.isArray(sourceRow.revisions) ? sourceRow.revisions : null,
      suggestions: sourceRow.suggestions ?? null,
      external_source: null,
      favorited_at: null,
      created_at: now,
      updated_at: now,
    };
    let createdRow: SessionRow | null = null;
    let insertError: { message: string } | null = null;
    if (useLegacyColumns) {
      const result = await auth.supabase
        .from('sessions')
        .insert(newRow)
        .select(LEGACY_FULL_SESSION_COLUMNS)
        .single();
      createdRow = result.data as SessionRow | null;
      insertError = result.error;
    } else {
      const result = await auth.supabase
        .from('sessions')
        .insert(newRow)
        .select(FULL_SESSION_COLUMNS)
        .single();
      createdRow = result.data as SessionRow | null;
      insertError = result.error;
      if (isMissingGridColumnError(insertError)) {
        console.warn('[sessions] grid_settings column missing; falling back to legacy favorite continue insert');
        const fallback = await auth.supabase
          .from('sessions')
          .insert(newRow)
          .select(LEGACY_FULL_SESSION_COLUMNS)
          .single();
        createdRow = fallback.data as SessionRow | null;
        insertError = fallback.error;
      }
    }

    if (insertError) return void res.status(500).json({ error: insertError.message });
    if (!createdRow) return void res.status(500).json({ error: 'Failed to continue session' });
    return void res.status(201).json({ session: rowToSession(createdRow) });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

async function favoriteSession(req: VercelRequest, res: VercelResponse, id: string) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    const { data, error } = await auth.supabase
      .from('sessions')
      .update({ favorited_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .is('favorited_at', null)
      .select(FAVORITE_SUMMARY_COLUMNS)
      .maybeSingle();

    if (error) return void res.status(500).json({ error: error.message });
    if (data) return void res.status(200).json({ favorite: rowToFavoriteSummary(data as SessionRow) });

    const current = await readSessionSummary(auth.supabase, id, auth.user.id);
    if (current.error) return void res.status(500).json({ error: current.error });
    if (!current.row) return void res.status(404).json({ error: 'Session not found' });
    if (current.row.favorited_at != null) {
      return void res.status(200).json({ favorite: rowToFavoriteSummary(current.row) });
    }
    return void res.status(409).json({ error: 'Session favorite state changed; retry' });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

async function unfavoriteSession(req: VercelRequest, res: VercelResponse, id: string) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    const { data, error } = await auth.supabase
      .from('sessions')
      .update({ favorited_at: null })
      .eq('id', id)
      .eq('user_id', auth.user.id)
      .not('favorited_at', 'is', null)
      .select(FAVORITE_SUMMARY_COLUMNS)
      .maybeSingle();

    if (error) return void res.status(500).json({ error: error.message });
    if (data) return void res.status(200).json({ session: rowToSessionSummary(data as SessionRow) });

    const current = await readSessionSummary(auth.supabase, id, auth.user.id);
    if (current.error) return void res.status(500).json({ error: current.error });
    if (!current.row) return void res.status(404).json({ error: 'Session not found' });
    if (current.row.favorited_at == null) {
      return void res.status(200).json({ session: rowToSessionSummary(current.row) });
    }
    return void res.status(409).json({ error: 'Session favorite state changed; retry' });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

async function readSessionSummary(supabase: SupabaseClient, id: string, userId: string) {
  const { data, error } = await supabase
    .from('sessions')
    .select(FAVORITE_SUMMARY_COLUMNS)
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();
  return {
    row: data as SessionRow | null,
    error: error?.message as string | undefined,
  };
}

function nextMonotonicUpdatedAt(priorUpdatedAt: string | number, desiredUpdatedAt: number): string {
  const priorMs = toEpochMillis(priorUpdatedAt);
  const safeDesired = Number.isFinite(desiredUpdatedAt) ? desiredUpdatedAt : 0;
  const nextMs = Math.max(Date.now(), safeDesired, Number.isFinite(priorMs) ? priorMs + 1 : 0);
  return new Date(nextMs).toISOString();
}

function legacyUpdateFields(
  desired: ReturnType<typeof sessionToRow>,
  priorUpdatedAt: string | number,
  desiredUpdatedAt: number,
) {
  return {
    title: desired.title,
    code: desired.code,
    messages: desired.messages,
    input_mode: desired.input_mode,
    revisions: desired.revisions,
    suggestions: desired.suggestions,
    external_source: desired.external_source,
    updated_at: nextMonotonicUpdatedAt(priorUpdatedAt, desiredUpdatedAt),
  };
}

async function upsertSession(req: VercelRequest, res: VercelResponse, id: string) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    const session = req.body as ApiSession;
    if (!session || session.id !== id || !session.title || !Array.isArray(session.messages)) {
      return void res.status(400).json({ error: 'Invalid session payload' });
    }
    if (!validSessionGrid(session)) {
      return void res.status(400).json({ error: 'Invalid grid settings' });
    }
    if (!session.messages.every(isSafeChatMessageTransfer)) {
      return void res.status(400).json({ error: 'Invalid session messages or device-local audio data included' });
    }

    const desired = sessionToRow(session, auth.user.id);
    if (session.gridSettings !== undefined) {
      const conflict = () => res.status(409).json({ error: 'Session changed on another device' });
      const applyConditionalLegacyUpdate = async (
        prior: SessionRow,
        gridOnly: boolean,
        gridDegraded: 'column' | 'rpc',
      ) => {
        // When only the meter changed and the cloud cannot store grid_settings,
        // never write back the client's body or timestamp over concurrent work.
        if (gridOnly) {
          return void res.status(200).json({ ok: true, gridDegraded });
        }
        const updated = await auth.supabase
          .from('sessions')
          .update(legacyUpdateFields(desired, prior.updated_at, session.updatedAt))
          .eq('id', id)
          .eq('user_id', auth.user.id)
          .eq('updated_at', prior.updated_at)
          .select('id')
          .maybeSingle();
        if (updated.error?.code === 'PT409') return void res.status(409).json({ error: 'Stale grid version' });
        if (updated.error) return void res.status(500).json({ error: updated.error.message || 'Internal server error' });
        if (!updated.data) return void conflict();
        return void res.status(200).json({ ok: true, gridDegraded });
      };

      const current = await auth.supabase.from('sessions').select(FULL_SESSION_COLUMNS)
        .eq('id', id).eq('user_id', auth.user.id).maybeSingle();
      if (isMissingGridColumnError(current.error)) {
        console.warn('[sessions] grid_settings column missing; falling back to legacy session write');
        const legacyCurrent = await auth.supabase
          .from('sessions')
          .select(LEGACY_FULL_SESSION_COLUMNS)
          .eq('id', id)
          .eq('user_id', auth.user.id)
          .maybeSingle();
        if (legacyCurrent.error) {
          return void res.status(500).json({ error: legacyCurrent.error.message || 'Internal server error' });
        }
        if (!legacyCurrent.data) {
          if (session.gridBase) return void conflict();
          const { error } = await auth.supabase.from('sessions').insert(withoutGridSettings(desired));
          if (error?.code === '23505') return void conflict();
          if (error) return void res.status(500).json({ error: error.message || 'Internal server error' });
          return void res.status(200).json({ ok: true, gridDegraded: 'column' });
        }
        const prior = legacyCurrent.data as SessionRow;
        const remote = rowToSession(prior);
        const gridOnly = gridStamp(remote, true) === gridStamp(session, true);
        if (!session.gridBase && gridOnly) {
          return void res.status(200).json({ ok: true, gridDegraded: 'column' });
        }
        if (session.gridBase !== gridStamp(remote)) return void conflict();
        return applyConditionalLegacyUpdate(prior, gridOnly, 'column');
      }
      if (current.error) return void res.status(500).json({ error: current.error.message || 'Internal server error' });
      if (!current.data) {
        // A missing base denotes creation only. A deleted work cannot be
        // recreated by a delayed edit and a concurrent insert cannot upsert.
        if (session.gridBase) return void conflict();
        const { error } = await auth.supabase.from('sessions').insert(desired);
        if (isMissingGridColumnError(error)) {
          console.warn('[sessions] grid_settings column missing; falling back to legacy session insert');
          const retry = await auth.supabase.from('sessions').insert(withoutGridSettings(desired));
          if (retry.error?.code === '23505') return void conflict();
          if (retry.error) return void res.status(500).json({ error: retry.error.message || 'Internal server error' });
          return void res.status(200).json({ ok: true, gridDegraded: 'column' });
        }
        if (error?.code === '23505') return void conflict();
        if (error) return void res.status(500).json({ error: error.message || 'Internal server error' });
      } else {
        const prior = current.data as SessionRow;
        const remote = rowToSession(prior);
        const stamp = gridStamp(remote);
        if (stamp === gridStamp(session)) return void res.status(200).json({ ok: true });
        if (session.gridBase !== stamp) return void conflict();
        const gridOnly = gridStamp(remote, true) === gridStamp(session, true);
        const result = await auth.supabase.rpc('save_session_grid', {
          expected: current.data, desired, grid_only: gridOnly,
        });
        if (isMissingGridRpcError(result.error)) {
          console.warn('[sessions] save_session_grid RPC missing; falling back to legacy session write');
          return applyConditionalLegacyUpdate(prior, gridOnly, 'rpc');
        }
        if (isMissingGridColumnError(result.error)) {
          console.warn('[sessions] grid_settings column missing; falling back to legacy session write');
          return applyConditionalLegacyUpdate(prior, gridOnly, 'column');
        }
        if (result.error?.code === 'PT409' || (!result.error && !result.data)) return void conflict();
        if (result.error) return void res.status(500).json({ error: result.error.message || 'Internal server error' });
      }
      return void res.status(200).json({ ok: true });
    }

    const { error } = await auth.supabase
      .from('sessions')
      .upsert(desired, { onConflict: 'id' });

    if (error?.code === 'PT409') return void res.status(409).json({ error: 'Stale grid version' });

    if (error) return void res.status(500).json({ error: error.message });
    return void res.status(200).json({ ok: true });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}

async function deleteSession(req: VercelRequest, res: VercelResponse, id: string) {
  try {
    const auth = await requireUser(req, res);
    if (!auth) return;

    const { error } = await auth.supabase
      .from('sessions')
      .delete()
      .eq('id', id)
      .eq('user_id', auth.user.id);

    if (error) return void res.status(500).json({ error: error.message });
    return void res.status(200).json({ ok: true });
  } catch (error) {
    return void res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  }
}
