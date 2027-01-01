import { hummingAttachment } from '../../src/lib/__tests__/fixtures/humming';
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const supabaseMocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getUser: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@supabase/supabase-js', async (importOriginal) => ({
  ...await importOriginal<typeof import('@supabase/supabase-js')>(),
  createClient: supabaseMocks.createClient.mockImplementation(() => ({
    auth: { getUser: supabaseMocks.getUser },
    from: supabaseMocks.from,
    rpc: supabaseMocks.rpc,
  })),
}));

function makeResponse() {
  return {
    statusCode: 0,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
}

function queryBuilder(result: { data?: unknown; error?: unknown }) {
  const query: Record<string, (...args: unknown[]) => unknown> & {
    maybeSingle: ReturnType<typeof vi.fn>;
    single: ReturnType<typeof vi.fn>;
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise<unknown>;
  } = {};
  for (const method of ['select', 'eq', 'is', 'not', 'filter', 'order', 'or', 'limit', 'update', 'delete']) {
    query[method] = vi.fn(() => query);
  }
  query.maybeSingle = vi.fn().mockResolvedValue(result);
  query.single = vi.fn().mockResolvedValue(result);
  query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return query;
}

function rowId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function historyRow(index: number, updatedAt = `2026-08-30T10:11:${String(index).padStart(2, '0')}.123456+00:00`) {
  return {
    id: rowId(index),
    title: `Song ${index}`,
    updated_at: updatedAt,
  };
}

function favoriteRow(index: number) {
  return {
    ...historyRow(index),
    favorited_at: `2026-08-29T10:11:${String(index).padStart(2, '0')}.123456+00:00`,
  };
}

function fullRow(overrides: Record<string, unknown> = {}) {
  return {
    id: rowId(1),
    title: 'Song',
    code: 's("bd")',
    messages: [],
    input_mode: 'normal',
    revisions: [],
    suggestions: null,
    external_source: null,
    favorited_at: null,
    created_at: '2026-08-30T10:00:00.000Z',
    updated_at: '2026-08-30T10:11:12.123456+00:00',
    ...overrides,
  };
}

function encodeCursor(cursor: { sortValue: string; id: string }): string {
  return Buffer.from(JSON.stringify({ v: 1, ...cursor })).toString('base64url');
}

describe('sessions API auth and collection reads', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
    supabaseMocks.createClient.mockClear();
    supabaseMocks.getUser.mockReset();
    supabaseMocks.from.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects requests without a Bearer token', async () => {
    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({ method: 'GET', query: {}, headers: {} } as never, res as never);

    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'Unauthorized' });
    expect(supabaseMocks.from).not.toHaveBeenCalled();
  });

  it.each([
    { error: new AuthRetryableFetchError('fetch failed', 0), status: 503, message: 'Authentication service unavailable' },
    { error: new AuthRetryableFetchError('upstream unavailable', 502), status: 503, message: 'Authentication service unavailable' },
    { error: new AuthApiError('token expired', 401, 'bad_jwt'), status: 401, message: 'Unauthorized' },
  ])('returns $status when token verification reports $error.message', async ({ error, status, message }) => {
    supabaseMocks.getUser.mockResolvedValue({ data: { user: null }, error });
    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({ method: 'GET', query: {}, headers: { authorization: 'Bearer test-token' } } as never, res as never);

    expect(res.statusCode).toBe(status);
    expect(res.body).toEqual({ error: message });
    expect(supabaseMocks.from).not.toHaveBeenCalled();
  });

  it('creates a JWT-scoped client for an authenticated collection request', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1', email: 'user@example.com' } },
      error: null,
    });
    const query = queryBuilder({ data: [], error: null });
    supabaseMocks.from.mockReturnValue(query);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { limit: '20' },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(supabaseMocks.createClient).toHaveBeenCalledWith(
      'https://example.supabase.co',
      'anon-key',
      {
        global: { headers: { Authorization: 'Bearer token-123' } },
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
  });

  it('lists only the first twenty unfavorited session summaries in keyset order', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1', email: 'user@example.com' } },
      error: null,
    });
    const rows = Array.from({ length: 21 }, (_, index) => historyRow(index + 1));
    const query = queryBuilder({ data: rows, error: null });
    supabaseMocks.from.mockReturnValue(query);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { limit: '20', q: '  Song.*  ' },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(query.select).toHaveBeenCalledWith('id,title,updated_at');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'u-1');
    expect(query.is).toHaveBeenCalledWith('favorited_at', null);
    expect(query.filter).toHaveBeenCalledWith('title', 'imatch', 'Song\\.\\*');
    expect(query.order).toHaveBeenNthCalledWith(1, 'updated_at', { ascending: false });
    expect(query.order).toHaveBeenNthCalledWith(2, 'id', { ascending: false });
    expect(query.limit).toHaveBeenCalledWith(21);
    expect(res.statusCode).toBe(200);
    expect(res.headers['Cache-Control']).toBe('private, no-store');
    expect(res.body).toEqual({
      items: rows.slice(0, 20).map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: new Date(row.updated_at).getTime(),
      })),
      nextCursor: encodeCursor({
        sortValue: rows[19].updated_at,
        id: rows[19].id,
      }),
    });
  });

  it('lists favorite summaries with the favorite timestamp as the cursor sort key', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1', email: 'user@example.com' } },
      error: null,
    });
    const rows = Array.from({ length: 21 }, (_, index) => favoriteRow(index + 1));
    const query = queryBuilder({ data: rows, error: null });
    supabaseMocks.from.mockReturnValue(query);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { resource: 'favorites', limit: '20', q: '  雨 Bass  ' },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(query.select).toHaveBeenCalledWith('id,title,updated_at,favorited_at');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'u-1');
    expect(query.not).toHaveBeenCalledWith('favorited_at', 'is', null);
    expect(query.filter).toHaveBeenCalledWith('title', 'imatch', '雨 Bass');
    expect(query.order).toHaveBeenNthCalledWith(1, 'favorited_at', { ascending: false });
    expect(query.order).toHaveBeenNthCalledWith(2, 'id', { ascending: false });
    expect(query.limit).toHaveBeenCalledWith(21);
    expect(res.body).toEqual({
      items: rows.slice(0, 20).map((row) => ({
        id: row.id,
        title: row.title,
        updatedAt: new Date(row.updated_at).getTime(),
        favoritedAt: new Date(row.favorited_at).getTime(),
      })),
      nextCursor: encodeCursor({
        sortValue: rows[19].favorited_at,
        id: rows[19].id,
      }),
    });
  });

  it('applies a decoded cursor through the raw PostgREST keyset expression', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const query = queryBuilder({ data: [], error: null });
    supabaseMocks.from.mockReturnValue(query);
    const cursor = {
      sortValue: '2026-08-30T10:11:12.123456+00:00',
      id: rowId(1),
    };

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { cursor: encodeCursor(cursor), limit: '2' },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(query.or).toHaveBeenCalledWith(
      `updated_at.lt.${cursor.sortValue},and(updated_at.eq.${cursor.sortValue},id.lt.${cursor.id})`,
    );
    expect(query.limit).toHaveBeenCalledWith(3);
  });

  it('filters the full title result set before paginating search matches', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const nonMatches = Array.from({ length: 25 }, (_, index) => historyRow(
      index + 10,
      new Date(Date.UTC(2026, 7, 30, 12, 0, 25 - index)).toISOString(),
    ));
    const matches = Array.from({ length: 3 }, (_, index) => ({
      ...historyRow(
        index + 1,
        new Date(Date.UTC(2026, 7, 29, 12, 0, 3 - index)).toISOString(),
      ),
      title: `雨 Bass ${index + 1}`,
    }));
    const allRows = [...nonMatches, ...matches];

    function behavioralQuery() {
      let titlePattern: string | null = null;
      let cursor: { sortValue: string; id: string } | null = null;
      let pageLimit = 20;
      const query = queryBuilder({ data: [], error: null });
      query.filter = vi.fn((_column: unknown, operator: unknown, value: unknown) => {
        if (operator === 'imatch' && typeof value === 'string') titlePattern = value;
        return query;
      });
      query.or = vi.fn((expression: unknown) => {
        if (typeof expression === 'string') {
          const match = expression.match(/^updated_at\.lt\.(.*),and\(updated_at\.eq\.(.*),id\.lt\.([^)]+)\)$/);
          if (match) cursor = { sortValue: match[1], id: match[3] };
        }
        return query;
      });
      query.limit = vi.fn((value: unknown) => {
        if (typeof value === 'number') pageLimit = value;
        return query;
      });
      query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        const filtered = allRows.filter((row) => {
          const titleMatches = titlePattern === null || new RegExp(titlePattern, 'i').test(row.title);
          const isAfterCursor = cursor === null
            || row.updated_at < cursor.sortValue
            || (row.updated_at === cursor.sortValue && row.id < cursor.id);
          return titleMatches && isAfterCursor;
        }).slice(0, pageLimit);
        return Promise.resolve({ data: filtered, error: null }).then(resolve, reject);
      };
      return query;
    }

    supabaseMocks.from.mockImplementation(() => behavioralQuery());
    const { default: handler } = await import('../../api/sessions.js');

    const first = makeResponse();
    await handler({
      method: 'GET',
      query: { limit: '2', q: '雨 Bass' },
      headers: { authorization: 'Bearer token-123' },
    } as never, first as never);
    const firstBody = first.body as { items: Array<{ id: string }>; nextCursor: string };

    const second = makeResponse();
    await handler({
      method: 'GET',
      query: { limit: '2', q: '雨 Bass', cursor: firstBody.nextCursor },
      headers: { authorization: 'Bearer token-123' },
    } as never, second as never);
    const secondBody = second.body as { items: Array<{ id: string }>; nextCursor: null };

    expect([...firstBody.items, ...secondBody.items].map((item) => item.id)).toEqual(matches.map((row) => row.id));
    expect(new Set([...firstBody.items, ...secondBody.items].map((item) => item.id)).size).toBe(3);
    expect(secondBody.nextCursor).toBeNull();
  });

  it.each([
    ['limit', { limit: '0' }],
    ['limit', { limit: '51' }],
    ['limit', { limit: '2.5' }],
    ['cursor', { cursor: 'not-a-cursor' }],
  ])('returns 400 for an invalid %s without querying the collection', async (_kind, queryParams) => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: queryParams,
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(res.statusCode).toBe(400);
    expect(supabaseMocks.from).not.toHaveBeenCalled();
  });

  it('returns a complete session detail without filtering by favorite state', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const query = queryBuilder({ data: fullRow({ favorited_at: '2026-08-30T10:12:00.000Z' }), error: null });
    supabaseMocks.from.mockReturnValue(query);
    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(query.select).toHaveBeenCalledWith(
      'id,title,code,messages,input_mode,revisions,suggestions,grid_settings,external_source,favorited_at,created_at,updated_at',
    );
    expect(query.eq).toHaveBeenCalledWith('id', rowId(1));
    expect(query.eq).toHaveBeenCalledWith('user_id', 'u-1');
    expect(query.is).not.toHaveBeenCalled();
    expect(query.not).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      session: expect.objectContaining({
        id: rowId(1),
        favoritedAt: new Date('2026-08-30T10:12:00.000Z').getTime(),
      }),
    });
  });

  it('returns 404 when the authenticated user cannot see a requested detail', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    supabaseMocks.from.mockReturnValue(queryBuilder({ data: null, error: null }));
    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { id: rowId(99) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Session not found' });
  });

  it('favorites an unfavorited session with a server timestamp and a conditional update', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-30T11:00:00.000Z'));
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const updated = favoriteRow(1);
    const updateQuery = queryBuilder({
      data: { ...updated, favorited_at: '2026-08-30T11:00:00.000Z' },
      error: null,
    });
    supabaseMocks.from.mockReturnValue(updateQuery);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { resource: 'favorites', id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(updateQuery.update).toHaveBeenCalledWith({ favorited_at: '2026-08-30T11:00:00.000Z' });
    expect(updateQuery.eq).toHaveBeenCalledWith('id', rowId(1));
    expect(updateQuery.eq).toHaveBeenCalledWith('user_id', 'u-1');
    expect(updateQuery.is).toHaveBeenCalledWith('favorited_at', null);
    expect(updateQuery.update.mock.calls[0][0]).not.toHaveProperty('updated_at');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      favorite: expect.objectContaining({
        id: rowId(1),
        favoritedAt: new Date('2026-08-30T11:00:00.000Z').getTime(),
      }),
    });
  });

  it('returns the authoritative existing favorite when a conditional favorite update loses a race', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const updateQuery = queryBuilder({ data: null, error: null });
    const readQuery = queryBuilder({
      data: { ...favoriteRow(1), favorited_at: '2026-08-29T09:00:00.000Z' },
      error: null,
    });
    supabaseMocks.from
      .mockReturnValueOnce(updateQuery)
      .mockReturnValueOnce(readQuery);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { resource: 'favorites', id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(readQuery.select).toHaveBeenCalledWith('id,title,updated_at,favorited_at');
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      favorite: expect.objectContaining({
        favoritedAt: new Date('2026-08-29T09:00:00.000Z').getTime(),
      }),
    });
  });

  it('unfavorites only a currently favorited row and returns a session summary', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const updateQuery = queryBuilder({ data: { ...favoriteRow(1), favorited_at: null }, error: null });
    supabaseMocks.from.mockReturnValue(updateQuery);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'DELETE',
      query: { resource: 'favorites', id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(updateQuery.update).toHaveBeenCalledWith({ favorited_at: null });
    expect(updateQuery.not).toHaveBeenCalledWith('favorited_at', 'is', null);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      session: {
        id: rowId(1),
        title: 'Song 1',
        updatedAt: new Date(favoriteRow(1).updated_at).getTime(),
      },
    });
  });

  it('treats an already unfavorited row as an idempotent successful delete', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const updateQuery = queryBuilder({ data: null, error: null });
    const readQuery = queryBuilder({ data: { ...historyRow(1), favorited_at: null }, error: null });
    supabaseMocks.from
      .mockReturnValueOnce(updateQuery)
      .mockReturnValueOnce(readQuery);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'DELETE',
      query: { resource: 'favorites', id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      session: {
        id: rowId(1),
        title: 'Song 1',
        updatedAt: new Date(historyRow(1).updated_at).getTime(),
      },
    });
  });

  it('continues a favorited session through the favorites API with complete copied content', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-30T11:02:03.000Z'));
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1' } },
      error: null,
    });
    const source = fullRow({
      id: rowId(1),
      title: 'Saved',
      code: 's("bd")',
      messages: [{ id: 'm-1', role: 'user', content: 'make it brighter', timestamp: 1 }],
      favorited_at: '2026-08-29T09:00:00.000Z',
    });
    const sourceQuery = queryBuilder({ data: source, error: null });
    const created = fullRow({ id: rowId(2), title: 'Saved', code: 's("hh")' });
    const single = vi.fn().mockResolvedValue({ data: created, error: null });
    const select = vi.fn(() => ({ single }));
    const insert = vi.fn(() => ({ select }));
    supabaseMocks.from
      .mockReturnValueOnce(sourceQuery)
      .mockReturnValueOnce({ insert });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'POST',
      query: { resource: 'favorites', id: rowId(1), action: 'continue' },
      headers: { authorization: 'Bearer token-123' },
      body: { code: 's("hh")' },
    } as never, res as never);

    expect(sourceQuery.not).toHaveBeenCalledWith('favorited_at', 'is', null);
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'u-1',
      title: 'Saved',
      code: 's("hh")',
      messages: source.messages,
      favorited_at: null,
      created_at: '2026-08-30T11:02:03.000Z',
      updated_at: '2026-08-30T11:02:03.000Z',
    }));
    expect(res.statusCode).toBe(201);
    expect(res.body).toEqual({ session: expect.objectContaining({ id: rowId(2), code: 's("hh")' }) });
  });

  it('saves sessions with the authenticated user and user-scoped conflict target', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1', email: 'user@example.com' } },
      error: null,
    });
    const upsert = vi.fn().mockResolvedValue({ error: null });
    supabaseMocks.from.mockReturnValue({ upsert });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();
    await handler({
      method: 'PUT',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
      body: {
        id: rowId(1),
        user_id: 'attacker',
        title: 'Song',
        code: 's("bd")',
        messages: [],
        favoritedAt: 4,
        createdAt: 1,
        updatedAt: 2,
      },
    } as never, res as never);

    const upsertRow = upsert.mock.calls[0]?.[0];
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      id: rowId(1),
      user_id: 'u-1',
    }), { onConflict: 'id' });
    expect(upsertRow).not.toHaveProperty('favorited_at');
    expect(upsertRow).not.toHaveProperty('grid_settings');
    expect(res.statusCode).toBe(200);
  });

  it('validates the optional session grid and distinguishes clear from omission', async () => {
    supabaseMocks.getUser.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
    const insert = vi.fn().mockResolvedValue({ error: null });
    const lookup = queryBuilder({ data: null });
    supabaseMocks.from.mockReturnValue({ ...lookup, insert });
    const { default: handler } = await import('../../api/sessions.js');
    const { rowToSession } = await import('../../server/session-utils.js');
    const put = async (gridSettings: unknown, gridVersion = 10) => {
      const res = makeResponse();
      await handler({
        method: 'PUT', query: { id: rowId(1) }, headers: { authorization: 'Bearer token-123' },
        body: { id: rowId(1), title: 'Song', messages: [], createdAt: 1, updatedAt: 2, gridSettings, gridVersion },
      } as never, res as never);
      return res.statusCode;
    };
    const grid = { source: 'a'.repeat(64), n: 7, d: 8 };
    for (const bad of [{ n: 0 }, { n: 1.5 }, { d: 3 }, { source: 'stale' }, { extra: true }]) {
      expect(await put({ ...grid, ...bad })).toBe(400);
    }
    expect(await put(grid, -1)).toBe(400);
    expect(insert).not.toHaveBeenCalled();
    for (const settings of [grid, null]) {
      expect(await put(settings)).toBe(200);
      expect(rowToSession(insert.mock.calls.at(-1)![0])).toMatchObject({ gridSettings: settings, gridVersion: 10 });
    }
    insert.mockResolvedValueOnce({ error: { code: '23505' } });
    expect(await put(grid)).toBe(409);
  });

  it('acknowledges a repeated recovery PUT without overwriting a changed copy', async () => {
    supabaseMocks.getUser.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
    const { default: handler } = await import('../../api/sessions.js');
    const { rowToSession } = await import('../../server/session-utils.js');
    const row = fullRow({ code: 'draft', grid_settings: { value: null, version: 7 } });
    const copy = rowToSession(row);
    for (const code of ['draft', 'edited']) {
      supabaseMocks.from.mockReturnValue(queryBuilder({ data: { ...row, code } }));
      const res = makeResponse();
      await handler({ method: 'PUT', query: { id: row.id }, headers: { authorization: 'Bearer token-123' },
        body: { ...copy, updatedAt: 9 },
      } as never, res as never);
      expect(res.statusCode).toBe(code === 'draft' ? 200 : 409);
    }
    expect(supabaseMocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects stale speed and reset replays and compares the checked row again under lock', async () => {
    supabaseMocks.getUser.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
    const { default: handler } = await import('../../api/sessions.js');
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const grid = { source: 'a'.repeat(64), n: 7, d: 8 };
    const row = fullRow({ code: '96', grid_settings: { value: grid, version: 4 } });
    const remote = rowToSession(row);
    const lookup = queryBuilder({ data: row });
    supabaseMocks.from.mockReturnValue(lookup);
    const send = async (base: typeof remote, version = 5) => {
      const res = makeResponse();
      await handler({ method: 'PUT', query: { id: row.id }, headers: { authorization: 'Bearer token-123' },
        body: { ...base, gridSettings: null, gridVersion: version, gridBase: gridStamp(base), updatedAt: 1 },
      } as never, res as never);
      return res.statusCode;
    };
    expect(await send({ ...remote, code: '120' })).toBe(409);
    expect(await send({ ...remote, gridVersion: 3 }, 999999999)).toBe(409);
    expect(supabaseMocks.rpc).not.toHaveBeenCalled();
    supabaseMocks.rpc.mockResolvedValueOnce({ data: false }).mockResolvedValueOnce({ data: true });
    expect(await send(remote)).toBe(409);
    expect(await send(remote)).toBe(200);
    expect(supabaseMocks.rpc).toHaveBeenLastCalledWith('save_session_grid', expect.objectContaining({
      expected: row, grid_only: true, desired: expect.objectContaining({ grid_settings: { value: null, version: 5 } }),
    }));
  });

  it.each([false, true])('validates derived melody metadata and rejects raw audio (unsafe=%s)', async (unsafe) => {
    supabaseMocks.getUser.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
    const upsert = vi.fn().mockResolvedValue({ error: null });
    supabaseMocks.from.mockReturnValue({ upsert });
    const humming = { ...hummingAttachment(), ...(unsafe ? { blob: 'raw audio' } : {}) };
    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();
    await handler({
      method: 'PUT', query: { id: rowId(1) }, headers: { authorization: 'Bearer token-123' },
      body: { id: rowId(1), title: 'Humming', code: '', createdAt: 1, updatedAt: 2,
        messages: [{ id: 'user-1', role: 'user', content: '', timestamp: 1, humming }],
      },
    } as never, res as never);
    expect(res.statusCode).toBe(unsafe ? 400 : 200);
    if (unsafe) expect(upsert).not.toHaveBeenCalled();
    else expect(upsert).toHaveBeenCalledWith(expect.objectContaining({
      messages: [expect.objectContaining({ humming })],
    }), { onConflict: 'id' });
  });

  it('deletes sessions by UUID id and authenticated user id', async () => {
    supabaseMocks.getUser.mockResolvedValue({
      data: { user: { id: 'u-1', email: 'user@example.com' } },
      error: null,
    });
    const userEq = vi.fn().mockResolvedValue({ error: null });
    const sessionEq = vi.fn(() => ({ eq: userEq }));
    const deleteFn = vi.fn(() => ({ eq: sessionEq }));
    supabaseMocks.from.mockReturnValue({ delete: deleteFn });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'DELETE',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(sessionEq).toHaveBeenCalledWith('id', rowId(1));
    expect(userEq).toHaveBeenCalledWith('user_id', 'u-1');
    expect(res.statusCode).toBe(200);
  });

  it.each(['PUT', 'DELETE'])('rejects a legacy session id for %s before querying Supabase', async (method) => {
    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method,
      query: { id: 's-1786465556711-wi5as4' },
      headers: {},
      body: {},
    } as never, res as never);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid session id' });
    expect(supabaseMocks.getUser).not.toHaveBeenCalled();
    expect(supabaseMocks.from).not.toHaveBeenCalled();
  });
});

describe('sessions API graceful degradation for unmigrated grid_settings schema', () => {
  const LEGACY_COLUMNS = 'id,title,code,messages,input_mode,revisions,suggestions,external_source,favorited_at,created_at,updated_at';
  const FULL_COLUMNS = 'id,title,code,messages,input_mode,revisions,suggestions,grid_settings,external_source,favorited_at,created_at,updated_at';

  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
    supabaseMocks.createClient.mockClear();
    supabaseMocks.getUser.mockReset();
    supabaseMocks.from.mockReset();
    supabaseMocks.rpc.mockReset();
    supabaseMocks.getUser.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it.each([
    { code: '42703', message: 'column sessions.grid_settings does not exist' },
    { code: 'PGRST204', message: "Could not find the 'grid_settings' column of 'sessions' in the schema cache" },
  ])('falls back on GET detail when grid_settings column is missing ($code) and omits gridSettings', async (missingColumnError) => {
    const failedQuery = queryBuilder({ data: null, error: missingColumnError });
    const legacyQuery = queryBuilder({ data: fullRow({ code: 'setcps(0.5)' }), error: null });
    supabaseMocks.from
      .mockReturnValueOnce(failedQuery)
      .mockReturnValueOnce(legacyQuery);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(failedQuery.select).toHaveBeenCalledWith(FULL_COLUMNS);
    expect(legacyQuery.select).toHaveBeenCalledWith(LEGACY_COLUMNS);
    expect(res.statusCode).toBe(200);
    const body = res.body as { session: Record<string, unknown> };
    expect(body.session).toMatchObject({ id: rowId(1), code: 'setcps(0.5)' });
    expect(body.session).not.toHaveProperty('gridSettings');
    expect(body.session).not.toHaveProperty('gridVersion');
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('continues a favorited session on an unmigrated database without grid_settings', async () => {
    const source = fullRow({ id: rowId(1), title: 'Saved', code: 's("bd")', favorited_at: '2026-08-29T09:00:00.000Z' });
    const created = fullRow({ id: rowId(2), title: 'Saved', code: 's("hh")' });
    const failedSource = queryBuilder({
      data: null,
      error: { code: '42703', message: 'column sessions.grid_settings does not exist' },
    });
    const legacySource = queryBuilder({ data: source, error: null });
    const single = vi.fn().mockResolvedValue({ data: created, error: null });
    const select = vi.fn(() => ({ single }));
    const insert = vi.fn(() => ({ select }));
    supabaseMocks.from
      .mockReturnValueOnce(failedSource)
      .mockReturnValueOnce(legacySource)
      .mockReturnValueOnce({ insert });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'POST',
      query: { resource: 'favorites', id: rowId(1), action: 'continue' },
      headers: { authorization: 'Bearer token-123' },
      body: { code: 's("hh")' },
    } as never, res as never);

    expect(legacySource.select).toHaveBeenCalledWith(LEGACY_COLUMNS);
    expect(select).toHaveBeenCalledWith(LEGACY_COLUMNS);
    expect(res.statusCode).toBe(201);
    const body = res.body as { session: Record<string, unknown> };
    expect(body.session).toMatchObject({ id: rowId(2), code: 's("hh")' });
    expect(body.session).not.toHaveProperty('gridSettings');
  });

  it.each([
    { label: 'manual meter', gridSettings: { source: 'a'.repeat(64), n: 6, d: 8 } },
    { label: 'explicit reset', gridSettings: null },
  ])('falls back on PUT with $label when grid_settings column is missing and conditionally updates core fields', async ({ gridSettings }) => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const prior = fullRow({
      title: 'Old Groove',
      code: 'setcps(100/60/4)\ns("bd")',
      updated_at: '2026-08-30T10:11:12.123456+00:00',
    });
    const remote = rowToSession(prior);
    const failedLookup = queryBuilder({
      data: null,
      error: { code: '42703', message: 'column sessions.grid_settings does not exist' },
    });
    const legacyLookup = queryBuilder({ data: prior, error: null });
    const conditionalUpdate = queryBuilder({ data: { id: prior.id }, error: null });
    supabaseMocks.from
      .mockReturnValueOnce(failedLookup)
      .mockReturnValueOnce(legacyLookup)
      .mockReturnValueOnce(conditionalUpdate);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: prior.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...remote,
        title: 'Renamed Groove',
        code: 'setcps(120/60/4)\ns("bd")',
        messages: [{ id: 'm-1', role: 'user', content: 'faster', timestamp: 1 }],
        gridSettings,
        gridVersion: 3,
        gridBase: gridStamp(remote),
        updatedAt: 2,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, gridDegraded: 'column' });
    expect(legacyLookup.select).toHaveBeenCalledWith(LEGACY_COLUMNS);
    expect(conditionalUpdate.update).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Renamed Groove',
      code: 'setcps(120/60/4)\ns("bd")',
    }));
    const updatePayload = conditionalUpdate.update.mock.calls[0][0] as Record<string, unknown>;
    expect(updatePayload).not.toHaveProperty('grid_settings');
    expect(new Date(updatePayload.updated_at as string).getTime()).toBeGreaterThan(new Date(prior.updated_at).getTime());
    expect(conditionalUpdate.eq).toHaveBeenCalledWith('id', prior.id);
    expect(conditionalUpdate.eq).toHaveBeenCalledWith('user_id', 'u-1');
    expect(conditionalUpdate.eq).toHaveBeenCalledWith('updated_at', prior.updated_at);
    expect(conditionalUpdate.select).toHaveBeenCalledWith('id');
    expect(supabaseMocks.rpc).not.toHaveBeenCalled();
  });

  it('does not overwrite remote body when grid_settings column is missing and A has stale gridBase (grid_only)', async () => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const staleBase = rowToSession(fullRow({ title: 'QA C', code: 'setcps(0.5)' }));
    const remoteByB = fullRow({ title: 'B Updated', code: 'setcps(0.7)', updated_at: '2026-08-30T10:15:00.000Z' });
    const failedLookup = queryBuilder({
      data: null,
      error: { code: '42703', message: 'column sessions.grid_settings does not exist' },
    });
    const legacyLookup = queryBuilder({ data: remoteByB, error: null });
    supabaseMocks.from
      .mockReturnValueOnce(failedLookup)
      .mockReturnValueOnce(legacyLookup);

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: staleBase.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...staleBase,
        gridSettings: { source: 'a'.repeat(64), n: 7, d: 8 },
        gridVersion: 1,
        gridBase: gridStamp(staleBase),
        updatedAt: staleBase.updatedAt + 1,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(409);
    expect(supabaseMocks.from).toHaveBeenCalledTimes(2);
    expect(supabaseMocks.rpc).not.toHaveBeenCalled();
  });

  it('performs zero DB writes on missing-column grid_only PUT when gridBase matches', async () => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const prior = fullRow({ title: 'QA C', code: 'setcps(0.5)' });
    const remote = rowToSession(prior);
    supabaseMocks.from
      .mockReturnValueOnce(queryBuilder({ data: null, error: { code: '42703', message: 'column sessions.grid_settings does not exist' } }))
      .mockReturnValueOnce(queryBuilder({ data: prior, error: null }));

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: prior.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...remote,
        gridSettings: { source: 'a'.repeat(64), n: 7, d: 8 },
        gridVersion: 1,
        gridBase: gridStamp(remote),
        updatedAt: remote.updatedAt + 1,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, gridDegraded: 'column' });
    expect(supabaseMocks.from).toHaveBeenCalledTimes(2);
  });

  it('inserts a brand-new session without grid_settings when column is missing and maps 23505 to 409', async () => {
    const insert = vi.fn()
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { code: '23505', message: 'duplicate key' } });
    const { default: handler } = await import('../../api/sessions.js');

    for (const expectedStatus of [200, 409]) {
      supabaseMocks.from
        .mockReturnValueOnce(queryBuilder({ data: null, error: { code: '42703', message: 'column sessions.grid_settings does not exist' } }))
        .mockReturnValueOnce(queryBuilder({ data: null, error: null }))
        .mockReturnValueOnce({ insert });
      const res = makeResponse();
      await handler({
        method: 'PUT',
        query: { id: rowId(1) },
        headers: { authorization: 'Bearer token-123' },
        body: {
          id: rowId(1),
          title: 'Brand New',
          code: 's("bd")',
          messages: [],
          gridSettings: { source: 'a'.repeat(64), n: 5, d: 4 },
          gridVersion: 1,
          createdAt: 1,
          updatedAt: 2,
        },
      } as never, res as never);
      expect(res.statusCode).toBe(expectedStatus);
    }
    expect(insert.mock.calls[0][0]).not.toHaveProperty('grid_settings');
  });

  it('falls back on PUT insert when PostgREST schema cache rejects grid_settings column', async () => {
    const lookup = queryBuilder({ data: null, error: null });
    const insert = vi.fn()
      .mockResolvedValueOnce({
        error: { code: 'PGRST204', message: "Could not find the 'grid_settings' column of 'sessions' in the schema cache" },
      })
      .mockResolvedValueOnce({ error: null });
    supabaseMocks.from.mockReturnValue({ ...lookup, insert });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
      body: {
        id: rowId(1),
        title: 'New Groove',
        code: 's("bd")',
        messages: [],
        gridSettings: { source: 'a'.repeat(64), n: 5, d: 4 },
        gridVersion: 1,
        createdAt: 1,
        updatedAt: 2,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, gridDegraded: 'column' });
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[1][0]).not.toHaveProperty('grid_settings');
  });

  it.each([
    { code: 'PGRST202', message: 'Could not find the function public.save_session_grid(desired, expected, grid_only) in the schema cache' },
    { code: '42883', message: 'function public.save_session_grid(expected => jsonb, desired => jsonb, grid_only => boolean) does not exist' },
  ])('falls back on PUT body edit when save_session_grid RPC is missing ($code) using conditional update', async (missingRpcError) => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const row = fullRow({ code: 'setcps(0.5)', grid_settings: null });
    const remote = rowToSession(row);
    const lookup = queryBuilder({ data: row, error: null });
    const conditionalUpdate = queryBuilder({ data: { id: row.id }, error: null });
    supabaseMocks.from
      .mockReturnValueOnce(lookup)
      .mockReturnValueOnce(conditionalUpdate);
    supabaseMocks.rpc.mockResolvedValueOnce({ data: null, error: missingRpcError });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: row.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...remote,
        code: 'setcps(0.6)',
        gridSettings: { source: 'a'.repeat(64), n: 6, d: 8 },
        gridVersion: 1,
        gridBase: gridStamp(remote),
        updatedAt: 1,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, gridDegraded: 'rpc' });
    const updatePayload = conditionalUpdate.update.mock.calls[0][0] as Record<string, unknown>;
    expect(updatePayload).toMatchObject({ code: 'setcps(0.6)' });
    expect(updatePayload).not.toHaveProperty('grid_settings');
    expect(new Date(updatePayload.updated_at as string).getTime()).toBeGreaterThan(new Date(row.updated_at).getTime());
    expect(conditionalUpdate.eq).toHaveBeenCalledWith('updated_at', row.updated_at);
  });

  it('performs zero DB writes on missing-RPC grid_only PUT so concurrent B edits cannot be overwritten', async () => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const prior = fullRow({
      title: 'new',
      code: 'setcps(0.4)',
      grid_settings: { value: { source: 'a'.repeat(64), n: 6, d: 8 }, version: 5 },
    });
    const remote = rowToSession(prior);
    supabaseMocks.from.mockReturnValueOnce(queryBuilder({ data: prior, error: null }));
    supabaseMocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: '42883', message: 'function public.save_session_grid(expected => jsonb, desired => jsonb, grid_only => boolean) does not exist' },
    });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: prior.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...remote,
        gridSettings: { source: 'a'.repeat(64), n: 7, d: 8 },
        gridVersion: 6,
        gridBase: gridStamp(remote),
        updatedAt: 1,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, gridDegraded: 'rpc' });
    // Only the initial preflight select touched `from('sessions')`; no update/upsert was issued.
    expect(supabaseMocks.from).toHaveBeenCalledTimes(1);
  });

  it('returns 409 when a concurrent writer updates the row before a degraded conditional update runs', async () => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const prior = fullRow({ code: 'setcps(0.4)', grid_settings: null });
    const remote = rowToSession(prior);
    const missedUpdate = queryBuilder({ data: null, error: null });
    supabaseMocks.from
      .mockReturnValueOnce(queryBuilder({ data: prior, error: null }))
      .mockReturnValueOnce(missedUpdate);
    supabaseMocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: '42883', message: 'function public.save_session_grid(expected => jsonb, desired => jsonb, grid_only => boolean) does not exist' },
    });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: prior.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...remote,
        code: 'setcps(0.6)',
        gridSettings: { source: 'a'.repeat(64), n: 7, d: 8 },
        gridVersion: 1,
        gridBase: gridStamp(remote),
        updatedAt: remote.updatedAt + 1,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(409);
    expect(missedUpdate.eq).toHaveBeenCalledWith('updated_at', prior.updated_at);
  });

  it('immediately resumes full grid_settings read and write once migrations are applied (no stale cache)', async () => {
    const { default: handler } = await import('../../api/sessions.js');
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const grid = { source: 'a'.repeat(64), n: 6, d: 8 };

    // 1. Before migration: GET falls back, grid-only PUT falls back with zero writes.
    const unmigratedRow = fullRow({ code: 's("bd")' });
    supabaseMocks.from
      .mockReturnValueOnce(queryBuilder({ data: null, error: { code: '42703', message: 'column sessions.grid_settings does not exist' } }))
      .mockReturnValueOnce(queryBuilder({ data: unmigratedRow, error: null }))
      .mockReturnValueOnce(queryBuilder({ data: null, error: { code: '42703', message: 'column sessions.grid_settings does not exist' } }))
      .mockReturnValueOnce(queryBuilder({ data: unmigratedRow, error: null }));

    const getBefore = makeResponse();
    await handler({ method: 'GET', query: { id: rowId(1) }, headers: { authorization: 'Bearer token-123' } } as never, getBefore as never);
    expect(getBefore.statusCode).toBe(200);
    const baseBefore = (getBefore.body as { session: ReturnType<typeof rowToSession> }).session;
    expect(baseBefore).not.toHaveProperty('gridSettings');

    const putBefore = makeResponse();
    await handler({
      method: 'PUT',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
      body: { ...baseBefore, gridSettings: grid, gridVersion: 1, gridBase: gridStamp(baseBefore), updatedAt: baseBefore.updatedAt + 1 },
    } as never, putBefore as never);
    expect(putBefore.statusCode).toBe(200);
    expect(putBefore.body).toEqual({ ok: true, gridDegraded: 'column' });

    // 2. Immediately after migration: next GET & PUT succeed through full schema with zero restart.
    const migratedRow = fullRow({ code: 's("bd")', grid_settings: null });
    const migratedRemote = rowToSession(migratedRow);
    const persistedRow = fullRow({ code: 's("bd sd")', grid_settings: { value: grid, version: 1 } });
    supabaseMocks.from
      .mockReturnValueOnce(queryBuilder({ data: migratedRow, error: null }))
      .mockReturnValueOnce(queryBuilder({ data: persistedRow, error: null }));
    supabaseMocks.rpc.mockResolvedValueOnce({ data: true, error: null });

    const putAfter = makeResponse();
    await handler({
      method: 'PUT',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...migratedRemote,
        code: 's("bd sd")',
        gridSettings: grid,
        gridVersion: 1,
        gridBase: gridStamp(migratedRemote),
        updatedAt: migratedRemote.updatedAt + 2,
      },
    } as never, putAfter as never);
    expect(putAfter.statusCode).toBe(200);
    expect(putAfter.body).toEqual({ ok: true });
    expect(supabaseMocks.rpc).toHaveBeenCalledWith('save_session_grid', expect.objectContaining({
      desired: expect.objectContaining({ grid_settings: { value: grid, version: 1 } }),
    }));

    const getAfter = makeResponse();
    await handler({ method: 'GET', query: { id: rowId(1) }, headers: { authorization: 'Bearer token-123' } } as never, getAfter as never);
    expect(getAfter.statusCode).toBe(200);
    expect((getAfter.body as { session: Record<string, unknown> }).session).toMatchObject({
      code: 's("bd sd")',
      gridSettings: grid,
      gridVersion: 1,
    });
  });

  it.each([
    { label: 'permission / RLS error', error: { code: '42501', message: 'permission denied for table sessions' } },
    { label: 'unrelated missing column', error: { code: '42703', message: 'column sessions.title does not exist' } },
    {
      label: 'unrelated missing column whose details mention grid_settings',
      error: { code: '42703', message: 'column sessions.title does not exist', details: 'select list included grid_settings' },
    },
    {
      label: 'unrelated PGRST204 whose details mention grid_settings',
      error: { code: 'PGRST204', message: "Could not find the 'title' column of 'sessions' in the schema cache", details: 'grid_settings' },
    },
    { label: 'generic DB failure', error: { code: '57014', message: 'canceling statement due to statement timeout' } },
  ])('does not swallow $label on GET detail', async ({ error }) => {
    supabaseMocks.from.mockReturnValueOnce(queryBuilder({ data: null, error }));

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'GET',
      query: { id: rowId(1) },
      headers: { authorization: 'Bearer token-123' },
    } as never, res as never);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: error.message });
    expect(supabaseMocks.from).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: 'PT409 stale version conflict', error: { code: 'PT409', message: 'Stale grid version' }, expectedStatus: 409 },
    { label: 'permission / RLS error', error: { code: '42501', message: 'permission denied for function save_session_grid' }, expectedStatus: 500 },
    { label: 'unrelated missing RPC', error: { code: 'PGRST202', message: 'Could not find the function public.other_rpc() in the schema cache' }, expectedStatus: 500 },
    {
      label: 'unrelated 42883 whose details mention save_session_grid',
      error: { code: '42883', message: 'function public.other_rpc() does not exist', details: 'invoked from save_session_grid' },
      expectedStatus: 500,
    },
    {
      label: 'unrelated PGRST202 whose details mention save_session_grid',
      error: { code: 'PGRST202', message: 'Could not find the function public.other_rpc() in the schema cache', details: 'save_session_grid' },
      expectedStatus: 500,
    },
    { label: 'generic DB failure', error: { code: '08006', message: 'connection failure' }, expectedStatus: 500 },
  ])('does not swallow $label from save_session_grid on PUT', async ({ error, expectedStatus }) => {
    const { rowToSession } = await import('../../server/session-utils.js');
    const { gridStamp } = await import('../../shared/session-grid.js');
    const row = fullRow({ code: 's("bd")', grid_settings: null });
    const remote = rowToSession(row);
    supabaseMocks.from.mockReturnValueOnce(queryBuilder({ data: row, error: null }));
    supabaseMocks.rpc.mockResolvedValueOnce({ data: null, error });

    const { default: handler } = await import('../../api/sessions.js');
    const res = makeResponse();

    await handler({
      method: 'PUT',
      query: { id: row.id },
      headers: { authorization: 'Bearer token-123' },
      body: {
        ...remote,
        gridSettings: { source: 'a'.repeat(64), n: 6, d: 8 },
        gridVersion: 1,
        gridBase: gridStamp(remote),
        updatedAt: remote.updatedAt + 1,
      },
    } as never, res as never);

    expect(res.statusCode).toBe(expectedStatus);
    expect(supabaseMocks.from).toHaveBeenCalledTimes(1);
  });
});
