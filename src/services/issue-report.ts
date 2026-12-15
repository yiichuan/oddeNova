import {
  ISSUE_CODE_MAX,
  ISSUE_CONTEXT_MESSAGE_MAX,
  ISSUE_CONTEXT_MESSAGES_MAX,
  ISSUE_NOTE_MAX,
  type IssueContextMessage,
  type IssueFailure,
  type IssueReportPayload,
} from '../../shared/issue-report';
import type { ChatMessage } from '../hooks/useChat';
import { getAccessToken } from './auth-service';

export class IssueReportError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Issue report failed: ${status}`);
    this.status = status;
    this.name = 'IssueReportError';
  }
}

const KEY_PATTERNS = [/\bsk-[A-Za-z0-9_-]{8,}/g, /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi];

/** Removes the user's API key, and anything shaped like one, from report text. */
export function redactSecrets(text: string, apiKey?: string): string {
  let out = apiKey && apiKey.length >= 8 ? text.split(apiKey).join('[redacted]') : text;
  for (const pattern of KEY_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export interface BuildIssueReportInput {
  failure: IssueFailure;
  note: string;
  includeContext: boolean;
  /** The conversation up to and including the failed reply. */
  messages: ChatMessage[];
  code?: string;
  apiKey?: string;
  locale: string;
  appVersion: string;
  userAgent: string;
}

export function buildIssueReport(input: BuildIssueReportInput): IssueReportPayload {
  const scrub = (text: string, max: number) => clip(redactSecrets(text, input.apiKey), max);
  const failure: IssueFailure = {
    ...input.failure,
    ...(input.failure.errorMessage ? { errorMessage: scrub(input.failure.errorMessage, 1000) } : {}),
  };
  const note = input.note.trim();

  let context: IssueReportPayload['context'];
  if (input.includeContext) {
    const messages: IssueContextMessage[] = input.messages
      .filter(m => (m.role === 'user' || m.role === 'assistant') && !m.isGreeting && m.content.trim())
      .slice(-ISSUE_CONTEXT_MESSAGES_MAX)
      .map(m => ({ role: m.role as 'user' | 'assistant', content: scrub(m.content, ISSUE_CONTEXT_MESSAGE_MAX) }));
    const code = input.code?.trim() ? scrub(input.code, ISSUE_CODE_MAX) : undefined;
    context = { messages, ...(code ? { code } : {}) };
  }

  return {
    failure,
    ...(note ? { note: scrub(note, ISSUE_NOTE_MAX) } : {}),
    ...(context ? { context } : {}),
    client: {
      appVersion: clip(input.appVersion, 200),
      locale: clip(input.locale, 200),
      userAgent: clip(input.userAgent, 500),
    },
  };
}

/** Sends a report; signed-out visitors send it without a token. */
export async function sendIssueReport(payload: IssueReportPayload): Promise<void> {
  const token = await getAccessToken().catch(() => null);
  const res = await fetch('/api/feedback', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new IssueReportError(res.status);
}
