import { createHash } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isIssueReportPayload, type IssueReportPayload } from '../shared/issue-report.js';
import { bearerUser } from './session-utils.js';

/**
 * POST /api/feedback: a problem report from a failed agent reply. It is
 * stored in `issue_reports` and mailed to the maintainers through Resend.
 * Signed-out visitors may report too; each reporter (user id, or a hash of
 * the IP) is held to REPORTS_PER_HOUR.
 */

const BODY_MAX_BYTES = 64 * 1024;
const REPORTS_PER_HOUR = 5;

export interface IssueReportDeps {
  client: () => SupabaseClient | null;
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
}

let serviceClient: SupabaseClient | null | undefined;

function defaultClient(): SupabaseClient | null {
  if (serviceClient !== undefined) return serviceClient;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  serviceClient = url && key
    ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
    : null;
  return serviceClient;
}

const defaultDeps = (): IssueReportDeps => ({ client: defaultClient, fetch: globalThis.fetch, env: process.env });

function clientIp(req: Pick<VercelRequest, 'headers'>): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
  const real = req.headers['x-real-ip'];
  return first || (Array.isArray(real) ? real[0] : real) || 'unknown';
}

function hashIp(ip: string): string {
  return `ip:${createHash('sha256').update(ip).digest('hex').slice(0, 32)}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

export function issueReportEmail(
  report: IssueReportPayload,
  meta: { id: string; userId: string | null; userEmail: string | null },
): { subject: string; html: string; text: string } {
  const { failure } = report;
  const headline = [failure.errorCode ?? failure.errorName ?? failure.kind, failure.stage, failure.model]
    .filter(Boolean).join(' · ');
  const rows: Array<[string, string | undefined]> = [
    ['报告 ID', meta.id],
    ['用户', meta.userEmail ?? meta.userId ?? '未登录'],
    ['时间', new Date(failure.at).toISOString()],
    ['类型', failure.kind],
    ['阶段', failure.stage],
    ['错误码', failure.errorCode],
    ['错误名', failure.errorName],
    ['错误信息', failure.errorMessage],
    ['Provider / 模型', [failure.provider, failure.model].filter(Boolean).join(' / ') || undefined],
    ['Turn ID', failure.turnId],
    ['会话 ID', failure.sessionId],
    ['版本', report.client.appVersion],
    ['语言', report.client.locale],
    ['UA', report.client.userAgent],
  ];
  const present = rows.filter((row): row is [string, string] => Boolean(row[1]));
  const conversation = report.context?.messages.map(m => `[${m.role}] ${m.content}`).join('\n\n');

  const text = [
    ...present.map(([k, v]) => `${k}: ${v}`),
    report.note ? `\n用户说明:\n${report.note}` : '',
    conversation ? `\n对话:\n${conversation}` : '',
    report.context?.code ? `\n代码:\n${report.context.code}` : '',
  ].filter(Boolean).join('\n');

  const pre = (title: string, body: string) =>
    `<h3>${escapeHtml(title)}</h3><pre style="white-space:pre-wrap;background:#f5f5f5;padding:8px">${escapeHtml(body)}</pre>`;
  const html = [
    '<table style="border-collapse:collapse">',
    ...present.map(([k, v]) =>
      `<tr><td style="padding:2px 12px 2px 0;color:#666;vertical-align:top">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`),
    '</table>',
    report.note ? pre('用户说明', report.note) : '',
    conversation ? pre('对话', conversation) : '',
    report.context?.code ? pre('代码', report.context.code) : '',
  ].join('');

  return { subject: `[oddeNova 反馈] ${headline}`.slice(0, 200), html, text };
}

async function sendEmail(
  deps: IssueReportDeps,
  email: { subject: string; html: string; text: string },
): Promise<boolean> {
  const key = deps.env.RESEND_API_KEY;
  const to = deps.env.ISSUE_REPORT_EMAIL_TO;
  if (!key || !to) return false;
  const response = await deps.fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: deps.env.ISSUE_REPORT_EMAIL_FROM || 'oddeNova <onboarding@resend.dev>',
      to: to.split(',').map(address => address.trim()).filter(Boolean),
      subject: email.subject,
      html: email.html,
      text: email.text,
    }),
  });
  return response.ok;
}

export async function handleIssueReport(
  req: VercelRequest,
  res: VercelResponse,
  deps: IssueReportDeps = defaultDeps(),
): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') return void res.status(405).json({ error: 'Method not allowed' });

  const body: unknown = req.body;
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(body ?? null));
  } catch {
    return void res.status(400).json({ error: 'Invalid report' });
  }
  if (size > BODY_MAX_BYTES) return void res.status(413).json({ error: 'Report too large' });
  if (!isIssueReportPayload(body)) return void res.status(400).json({ error: 'Invalid report' });

  const supabase = deps.client();
  if (!supabase) return void res.status(503).json({ error: 'Reports are not configured' });

  // A token that cannot be checked is not a reason to drop the report: it
  // is then counted against the IP, like a signed-out visitor's.
  const user = await bearerUser(req).catch(() => null);
  const reporterKey = user ? `user:${user.id}` : hashIp(clientIp(req));

  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count, error: countError } = await supabase
    .from('issue_reports')
    .select('id', { count: 'exact', head: true })
    .eq('reporter_key', reporterKey)
    .gte('created_at', since);
  if (countError) return void res.status(500).json({ error: 'Unable to save report' });
  if ((count ?? 0) >= REPORTS_PER_HOUR) return void res.status(429).json({ error: 'Too many reports' });

  const { data, error } = await supabase
    .from('issue_reports')
    .insert({
      user_id: user?.id ?? null,
      reporter_key: reporterKey,
      session_id: body.failure.sessionId ?? null,
      turn_id: body.failure.turnId ?? null,
      failure: body.failure,
      note: body.note?.trim() || null,
      context: body.context ?? null,
      client: body.client,
    })
    .select('id')
    .single();
  if (error || !data) return void res.status(500).json({ error: 'Unable to save report' });

  const id = String((data as { id: unknown }).id);
  // The report is saved either way; a failed mail only leaves `emailed` false.
  const emailed = await sendEmail(deps, issueReportEmail(body, {
    id, userId: user?.id ?? null, userEmail: user?.email ?? null,
  })).catch(() => false);
  if (emailed) await supabase.from('issue_reports').update({ emailed: true }).eq('id', id);

  return void res.status(200).json({ id });
}
