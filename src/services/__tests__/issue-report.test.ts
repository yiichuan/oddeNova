import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleIssueReport, type IssueReportDeps } from '../../../server/issue-report';
import { buildIssueReport, redactSecrets } from '../issue-report';
import { projectChatMessageForTransfer } from '../../lib/humming-transfer';
import type { IssueFailure } from '../../../shared/issue-report';
import type { ChatMessage } from '../../hooks/useChat';

const failure: IssueFailure = {
  kind: 'agent', stage: 'request', errorCode: 'network', errorName: 'TypeError',
  errorMessage: 'fetch failed', provider: 'official', model: 'm', turnId: 'T1', sessionId: 'S1', at: 1,
};

const client = { appVersion: 'abc', locale: 'zh-CN', userAgent: 'UA' };

function fakeStore(recent = 0) {
  const inserted: unknown[] = [];
  const updated: unknown[] = [];
  const store = {
    from: () => ({
      select: () => ({ eq: () => ({ gte: async () => ({ count: recent, error: null }) }) }),
      insert: (row: unknown) => {
        inserted.push(row);
        return { select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) };
      },
      update: (row: unknown) => ({ eq: async () => { updated.push(row); return { error: null }; } }),
    }),
  };
  return { client: store as unknown as SupabaseClient, inserted, updated };
}

function makeRes() {
  return {
    statusCode: 0, body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    setHeader() { return this; },
  };
}

async function post(body: unknown, deps: IssueReportDeps) {
  const res = makeRes();
  const req = { method: 'POST', headers: { 'x-forwarded-for': '1.2.3.4' }, query: {}, body } as unknown as VercelRequest;
  await handleIssueReport(req, res as unknown as VercelResponse, deps);
  return res;
}

describe('POST /api/feedback', () => {
  it('saves a signed-out report against the hashed IP and mails it', async () => {
    const store = fakeStore();
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    const res = await post({ failure, note: '<b>hi</b>', client }, {
      client: () => store.client, fetch: fetch as unknown as typeof globalThis.fetch,
      env: { RESEND_API_KEY: 'k', ISSUE_REPORT_EMAIL_TO: 'a@example.com, b@example.com' },
    });

    expect(res.statusCode).toBe(200);
    expect(store.inserted[0]).toMatchObject({ user_id: null, session_id: 'S1', turn_id: 'T1', note: '<b>hi</b>' });
    expect((store.inserted[0] as { reporter_key: string }).reporter_key).toMatch(/^ip:[0-9a-f]{32}$/);
    const sent = JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.to).toEqual(['a@example.com', 'b@example.com']);
    expect(sent.html).toContain('&lt;b&gt;hi&lt;/b&gt;');
    expect(store.updated).toEqual([{ emailed: true }]);
  });

  it('keeps the report when no mail is configured', async () => {
    const store = fakeStore();
    const fetch = vi.fn();
    const res = await post({ failure, client }, { client: () => store.client, fetch, env: {} });
    expect(res.statusCode).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
    expect(store.updated).toEqual([]);
  });

  it('refuses a malformed report and one over the hourly limit', async () => {
    const deps = { client: () => fakeStore().client, fetch: vi.fn(), env: {} };
    expect((await post({ failure: { ...failure, extra: 1 }, client }, deps)).statusCode).toBe(400);
    expect((await post({ failure, client, context: { messages: [{ role: 'system', content: 'x' }] } }, deps)).statusCode).toBe(400);
    const limited = await post({ failure, client }, { ...deps, client: () => fakeStore(5).client });
    expect(limited.statusCode).toBe(429);
  });
});

describe('buildIssueReport', () => {
  const messages: ChatMessage[] = [
    { id: 'g', role: 'assistant', content: 'hello', isGreeting: true, timestamp: 0 },
    { id: 'u', role: 'user', content: 'make a beat with sk-abcdefgh12345678', timestamp: 1 },
    { id: 'p', role: 'progress', content: 'tool', timestamp: 2 },
    { id: 'a', role: 'assistant', content: 'failed', timestamp: 3, failure },
  ];

  it('attaches the conversation only when asked, with keys removed', () => {
    const base = { failure: { ...failure, errorMessage: 'bad key USERKEY123456' }, note: ' ', messages,
      code: 'sound("bd")', apiKey: 'USERKEY123456', locale: 'en', appVersion: 'v', userAgent: 'ua' };
    const bare = buildIssueReport({ ...base, includeContext: false });
    expect(bare.context).toBeUndefined();
    expect(bare.note).toBeUndefined();
    expect(bare.failure.errorMessage).toBe('bad key [redacted]');

    const full = buildIssueReport({ ...base, includeContext: true });
    expect(full.context).toEqual({
      messages: [
        { role: 'user', content: 'make a beat with [redacted]' },
        { role: 'assistant', content: 'failed' },
      ],
      code: 'sound("bd")',
    });
  });

  it('redacts bearer tokens', () => {
    expect(redactSecrets('Authorization: Bearer abc.def.ghi123')).toBe('Authorization: [redacted]');
  });
});

it('keeps the failure record off cloud and shared copies of a message', () => {
  const projected = projectChatMessageForTransfer({ id: 'a', role: 'assistant', content: 'x', timestamp: 1, failure });
  expect(projected).not.toHaveProperty('failure');
});
