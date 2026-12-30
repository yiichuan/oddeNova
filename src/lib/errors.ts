import type { SystemNoticeKey } from './system-notice';

/** Extract a readable error message from an unknown value: uses Error.message if available, falls back to String(). */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type ErrorWithStatus = { status?: unknown };

export function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const status = (error as ErrorWithStatus).status;
  return typeof status === 'number' ? status : undefined;
}

export type TurnSubmissionErrorCode =
  | 'send_in_progress'
  | 'run_in_progress'
  | 'busy_in_another_tab'
  | 'changed_in_another_tab'
  | 'session_switched'
  | 'bridge_image_unsupported'
  | 'image_owner_changed'
  | 'storage_unavailable'
  | 'recording_unavailable'
  | 'draft_changed'
  | 'invalid_turn'
  | 'invalid_attachment'
  | 'invalid_target';

export class TurnSubmissionError extends Error {
  readonly code: TurnSubmissionErrorCode;

  constructor(code: TurnSubmissionErrorCode) {
    super(code);
    this.name = 'TurnSubmissionError';
    this.code = code;
  }
}

const SUBMISSION_CODE_TO_I18N: Readonly<Record<string, string>> = {
  send_in_progress: 'chatSendInProgress',
  run_in_progress: 'codexBusy',
  busy_in_another_tab: 'agentTurnBusyInAnotherTab',
  changed_in_another_tab: 'agentTurnChangedInAnotherTab',
  session_switched: 'chatSessionSwitched',
  bridge_image_unsupported: 'bridgeImageUnsupported',
  image_owner_changed: 'chatImageOwnerChanged',
  storage_unavailable: 'chatStorageUnavailable',
  recording_unavailable: 'hummingAudioUnavailable',
  draft_changed: 'agentTurnChangedInAnotherTab',
  invalid_turn: 'chatStorageUnavailable',
  invalid_attachment: 'chatStorageUnavailable',
  invalid_target: 'chatStorageUnavailable',
  // Image attachment codes when propagated through submission (e.g. ownImage):
  sign_in_required: 'chatImageSignInRequired',
  owner_changed: 'chatImageOwnerChanged',
  shared_unavailable: 'chatImageSharedUnavailable',
  unsupported_type: 'chatImageUnsupportedType',
  file_too_large: 'chatImageTooLarge',
  compressed_too_large: 'chatImageCompressedTooLarge',
  processing_failed: 'chatImageProcessingFailed',
  upload_failed: 'chatImageUploadFailed',
};

/**
 * Maps a submission/storage/image error to a safe localized i18n key.
 * Never returns raw error.message strings so internal codes or browser
 * DOMException messages are not exposed to the user.
 */
export function mapTurnSubmissionErrorKey(
  error: unknown,
  fallbackKey = 'chatStorageUnavailable',
): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && Object.hasOwn(SUBMISSION_CODE_TO_I18N, code)) {
      return SUBMISSION_CODE_TO_I18N[code];
    }
  }
  if (error instanceof Error) {
    if (Object.hasOwn(SUBMISSION_CODE_TO_I18N, error.message)) {
      return SUBMISSION_CODE_TO_I18N[error.message];
    }
    if (error.name === 'QuotaExceededError') {
      return 'chatStorageUnavailable';
    }
  }
  return fallbackKey;
}

const AUTH_ERROR_CODES = new Set([
  'invalid_api_key',
  'unauthorized',
  'authentication_error',
  'auth_required',
  'invalid_auth',
  'expired_token',
]);

const RATE_LIMIT_ERROR_CODES = new Set([
  'rate_limit_exceeded',
  'rate_limit_error',
  'too_many_requests',
  'rate_limited',
  'throttling_error',
]);

const CONTEXT_TOO_LONG_ERROR_CODES = new Set([
  'context_length_exceeded',
  'string_above_max_length',
  'prompt_too_long',
  'input_too_long',
  'max_tokens_exceeded',
]);

const RATE_LIMIT_TEXT_PATTERN = new RegExp(
  [
    '\\brate[_\\s-]?limit(?:ed)?\\b',
    '\\btoo many requests\\b',
    '\\bper-(?:sec(?:ond)?|min(?:ute)?|hour|day)\\s+(?:token|request)s?\\s+limit\\b',
    '\\b(?:requests?|tokens?)\\s+per\\s+(?:sec(?:ond)?|min(?:ute)?|hour|day)\\s+(?:limit\\s+)?(?:exceed(?:ed)?|reached|exhausted|throttl(?:ed|ing))\\b',
    '\\b(?:TPM|RPM)\\s+(?:limit\\s+)?(?:exceed(?:ed)?|reached|exhausted|throttl(?:ed|ing))\\b',
    '\\b(?:exceed(?:ed)?|reached|exhausted)\\s+(?:(?:the|your|our)\\s+)?(?:TPM|RPM)\\s+limit\\b',
  ].join('|'),
  'i',
);

const CONTEXT_TOO_LONG_TEXT_PATTERN =
  /context_length_exceeded|maximum context length|context window|prompt is too long|input is too long|too many tokens|exceed(?:s|ed)? the maximum (?:context|token|input)|token limit/i;

const TIMEOUT_PATTERN =
  /\b(?:timed out|timeout|ETIMEDOUT|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)\b/i;

const NETWORK_PATTERN =
  /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|network\s+error|failed to fetch|load failed|fetch failed)\b/i;

function structuredErrorCodes(error: unknown): Set<string> {
  const codes = new Set<string>();
  if (!error || typeof error !== 'object') return codes;
  const obj = error as {
    code?: unknown;
    type?: unknown;
    error?: { code?: unknown; type?: unknown };
  };
  for (const candidate of [obj.code, obj.type, obj.error?.code, obj.error?.type]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      codes.add(candidate.trim().toLowerCase());
    }
  }
  return codes;
}

function hasAnyCode(codes: Set<string>, expected: Set<string>): boolean {
  for (const code of codes) {
    if (expected.has(code)) return true;
  }
  return false;
}

function nestedErrorDetails(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const parts: string[] = [];
  const obj = error as {
    code?: unknown;
    type?: unknown;
    message?: unknown;
    error?: { code?: unknown; type?: unknown; message?: unknown };
  };
  for (const candidate of [
    obj.code,
    obj.type,
    obj.message,
    obj.error?.code,
    obj.error?.type,
    obj.error?.message,
  ]) {
    if (typeof candidate === 'string' && candidate) parts.push(candidate);
  }
  return parts.join(' ');
}

export type AgentResponseErrorNoticeKey = Extract<
  SystemNoticeKey,
  | 'agentAuthRequired'
  | 'agentRateLimited'
  | 'agentContextTooLong'
  | 'agentTimeout'
  | 'agentNetworkError'
  | 'agentResponseFailed'
>;

/**
 * Classifies an unhandled agent turn failure into a user-facing SystemNoticeKey.
 *
 * Layer 1 checks strong structured signals (HTTP status, error class, structured
 * code/type) before Layer 2 falls back to precise semantic text heuristics.
 */
export function classifyAgentResponseError(error: unknown): AgentResponseErrorNoticeKey {
  const status = getErrorStatus(error);
  const name = error instanceof Error ? error.name : '';
  const codes = structuredErrorCodes(error);
  const details = nestedErrorDetails(error);

  // Layer 1: structured strong signals
  if (status === 401 || name === 'AuthenticationError' || hasAnyCode(codes, AUTH_ERROR_CODES)) {
    return 'agentAuthRequired';
  }
  if (status === 429 || name === 'RateLimitError' || hasAnyCode(codes, RATE_LIMIT_ERROR_CODES)) {
    return 'agentRateLimited';
  }
  if (status === 413 || hasAnyCode(codes, CONTEXT_TOO_LONG_ERROR_CODES)) {
    return 'agentContextTooLong';
  }
  if (
    status === 408
    || status === 504
    || name === 'TimeoutError'
    || name === 'APIConnectionTimeoutError'
  ) {
    return 'agentTimeout';
  }

  // Layer 2: precise semantic text heuristics when no strong structured signal matched
  if (RATE_LIMIT_TEXT_PATTERN.test(details)) {
    return 'agentRateLimited';
  }
  if (CONTEXT_TOO_LONG_TEXT_PATTERN.test(details)) {
    return 'agentContextTooLong';
  }
  if (TIMEOUT_PATTERN.test(details)) {
    return 'agentTimeout';
  }
  if (status === undefined) {
    if (typeof navigator !== 'undefined' && (navigator as { onLine?: boolean }).onLine === false) {
      return 'agentNetworkError';
    }
    if (
      name === 'APIConnectionError'
      || name === 'NetworkError'
      || (name === 'TypeError' && /failed to fetch|networkerror|load failed|fetch failed/i.test(details))
      || NETWORK_PATTERN.test(details)
    ) {
      return 'agentNetworkError';
    }
  }
  return 'agentResponseFailed';
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (
    typeof DOMException !== 'undefined'
    && error instanceof DOMException
    && error.name === 'AbortError'
  ) {
    return true;
  }
  if (error instanceof Error) {
    return /abort(ed)?/i.test(error.name)
      || /request was aborted\.?/i.test(error.message);
  }
  return false;
}

export function isRetryableRequestError(error: unknown, signal?: AbortSignal): boolean {
  if (isAbortError(error, signal)) return false;
  if (error && typeof error === 'object' && (error as { noRetry?: unknown }).noRetry === true) return false;

  const status = getErrorStatus(error);
  if (status !== undefined) {
    if (status === 408 || status === 429 || status >= 500) return true;
    if (status >= 400 && status < 500) return false;
  }

  if (!(error instanceof Error)) return false;
  if (error.name === 'EmptyAgentResponseError') return true;

  return /(APIConnection|network|fetch|connection|socket|stream|terminated|closed|timeout|ECONN|EPIPE)/i
    .test(`${error.name} ${error.message}`);
}

export function getRetryDelayMs(
  retryNumber: 1 | 2,
  random: () => number = Math.random,
): number {
  const base = retryNumber === 1 ? 500 : 1500;
  return base + Math.floor(random() * 251);
}

function makeAbortError(): DOMException {
  return new DOMException('Request was aborted.', 'AbortError');
}

export function waitForRetryDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(makeAbortError());

  return new Promise((resolve, reject) => {
    function onAbort() {
      clearTimeout(timer);
      reject(makeAbortError());
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
