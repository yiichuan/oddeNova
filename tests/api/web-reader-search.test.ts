import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSearchResponse } from '../../shared/web-reader';
import handler from '../../api/official/v1/tools/web-reader';
import { authenticateUser } from '../../server/session-utils';
import { takeOpenRouterRequest } from '../../server/console-store';
import { searchWeb, SearchFailure } from '../../server/web-search';

vi.mock('../../server/session-utils', () => ({ authenticateUser: vi.fn() }));
vi.mock('../../server/console-store', () => ({ readConsoleSettings: vi.fn().mockResolvedValue(undefined), takeOpenRouterRequest: vi.fn() }));
vi.mock('../../server/web-search', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/web-search')>(), searchWeb: vi.fn(),
}));

async function request(body: unknown) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: {} });
  const res = Object.assign(new EventEmitter(), {
    statusCode: 0, setHeader: vi.fn(), end: vi.fn(), destroyed: false, writableEnded: false,
  });
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  return { status: res.statusCode, body: JSON.parse(String(res.end.mock.calls[0]?.[0])) };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(authenticateUser).mockResolvedValue({ user: { id: 'owner-1' } } as
    NonNullable<Awaited<ReturnType<typeof authenticateUser>>>);
  vi.mocked(takeOpenRouterRequest).mockResolvedValue(true);
});

describe('web reader search action', () => {
  it('validates authentication and query before calling a provider', async () => {
    vi.mocked(authenticateUser).mockResolvedValueOnce(null);
    await expect(request({ action: 'search', query: 'Topic' })).resolves.toEqual({
      status: 401, body: { code: 'sign_in_required' },
    });
    for (const body of [{ query: '' }, { query: 'x'.repeat(1001) }, { query: 'Topic', allowedDomains: ['https://example.org'] }]) {
      await expect(request({ action: 'search', ...body })).resolves.toEqual({
        status: 400, body: { code: 'invalid_search' },
      });
    }
    expect(searchWeb).not.toHaveBeenCalled();
    expect(takeOpenRouterRequest).not.toHaveBeenCalled();
  });

  it('normalizes search input and charges the authenticated user for the primary request', async () => {
    const result: WebSearchResponse = { result: { query: 'Topic', answer: 'No results.', sources: [] }, attempts: [] };
    vi.mocked(searchWeb).mockImplementationOnce(async input => {
      await input.takePrimaryRequest();
      return result;
    });
    await expect(request({ action: 'search', query: ' Topic ', allowedDomains: ['Example.ORG', 'example.org'] }))
      .resolves.toEqual({ status: 200, body: result });
    expect(searchWeb).toHaveBeenCalledWith(expect.objectContaining({ query: 'Topic', allowedDomains: ['example.org'] }));
    expect(takeOpenRouterRequest).toHaveBeenCalledOnce();
    expect(takeOpenRouterRequest).toHaveBeenCalledWith('owner-1', expect.any(Number));
  });

  it('returns an account error with the attempt details', async () => {
    const attempts = [{ backend: 'deepseek' as const, model: 'deepseek-flash',
      outcome: 'failed' as const, durationMs: 12, status: 402 }];
    vi.mocked(searchWeb).mockRejectedValueOnce(new SearchFailure(402, 'deepseek_balance_insufficient', attempts));
    await expect(request({ action: 'search', query: 'Topic' })).resolves.toEqual({
      status: 402, body: { code: 'deepseek_balance_insufficient', attempts },
    });
  });
});
