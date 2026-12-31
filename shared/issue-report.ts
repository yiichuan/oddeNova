/**
 * A problem report sent from a failed agent reply: what the client may send,
 * and the one check both sides run on it. The client trims to these limits
 * before sending; the server refuses anything beyond them.
 */

export const ISSUE_NOTE_MAX = 2000;
export const ISSUE_CONTEXT_MESSAGES_MAX = 12;
export const ISSUE_CONTEXT_MESSAGE_MAX = 2000;
export const ISSUE_CODE_MAX = 20_000;
const SHORT_MAX = 200;
const ERROR_MESSAGE_MAX = 1000;

/** What went wrong, recorded on the failed reply when the turn ended. */
export interface IssueFailure {
  /** `agent`: the turn threw before it could finish. */
  kind: 'agent';
  stage?: string;
  errorCode?: string;
  errorName?: string;
  errorMessage?: string;
  provider?: string;
  model?: string;
  turnId?: string;
  sessionId?: string;
  at: number;
}

export interface IssueContextMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface IssueReportPayload {
  failure: IssueFailure;
  note?: string;
  /** Present only when the reporter agreed to attach the conversation. */
  context?: { messages: IssueContextMessage[]; code?: string };
  client: { appVersion: string; locale: string; userAgent: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, max: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= max);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}

export function isIssueFailure(value: unknown): value is IssueFailure {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'kind', 'stage', 'errorCode', 'errorName', 'errorMessage', 'provider', 'model', 'turnId', 'sessionId', 'at',
  ])) return false;
  return value.kind === 'agent'
    && typeof value.at === 'number' && Number.isFinite(value.at)
    && optionalString(value.stage, SHORT_MAX)
    && optionalString(value.errorCode, SHORT_MAX)
    && optionalString(value.errorName, SHORT_MAX)
    && optionalString(value.errorMessage, ERROR_MESSAGE_MAX)
    && optionalString(value.provider, SHORT_MAX)
    && optionalString(value.model, SHORT_MAX)
    && optionalString(value.turnId, SHORT_MAX)
    && optionalString(value.sessionId, SHORT_MAX);
}

export function isIssueReportPayload(value: unknown): value is IssueReportPayload {
  if (!isRecord(value) || !hasOnlyKeys(value, ['failure', 'note', 'context', 'client'])) return false;
  if (!isIssueFailure(value.failure)) return false;
  if (!optionalString(value.note, ISSUE_NOTE_MAX)) return false;

  const { client, context } = value;
  if (!isRecord(client) || !hasOnlyKeys(client, ['appVersion', 'locale', 'userAgent'])
    || typeof client.appVersion !== 'string' || client.appVersion.length > SHORT_MAX
    || typeof client.locale !== 'string' || client.locale.length > SHORT_MAX
    || typeof client.userAgent !== 'string' || client.userAgent.length > 500) return false;

  if (context === undefined) return true;
  if (!isRecord(context) || !hasOnlyKeys(context, ['messages', 'code'])) return false;
  if (!optionalString(context.code, ISSUE_CODE_MAX)) return false;
  return Array.isArray(context.messages)
    && context.messages.length <= ISSUE_CONTEXT_MESSAGES_MAX
    && context.messages.every(message => isRecord(message)
      && hasOnlyKeys(message, ['role', 'content'])
      && (message.role === 'user' || message.role === 'assistant')
      && typeof message.content === 'string'
      && message.content.length <= ISSUE_CONTEXT_MESSAGE_MAX);
}
