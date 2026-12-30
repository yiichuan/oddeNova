import { t } from '../lib/i18n';
import type { SystemNoticeKey } from '../lib/system-notice';

export type CodexErrorReason =
  | 'turn_failed'
  | 'service_unavailable'
  | 'sign_in_required'
  | 'permission_denied'
  | 'usage_limit_exceeded'
  | 'rate_limited'
  | 'service_not_ready'
  | 'model_unavailable'
  | 'reply_failed'
  | 'reply_timeout'
  | 'request_too_large'
  | 'image_read_failed'
  | 'image_unsupported'
  | 'recording_not_found'
  | 'humming_failed'
  | 'humming_settings_changed'
  | 'material_unavailable'
  | 'busy'
  | 'updated_in_another_tab'
  | 'check_previous_result'
  | 'result_unconfirmed'
  | 'revision_stale'
  | 'session_deleted';

export const CODEX_REASON_TO_NOTICE: Readonly<Record<CodexErrorReason, SystemNoticeKey>> = {
  turn_failed: 'codexTurnFailed',
  service_unavailable: 'codexServiceUnavailable',
  sign_in_required: 'codexSignInRequired',
  permission_denied: 'codexPermissionDenied',
  usage_limit_exceeded: 'codexUsageLimitExceeded',
  rate_limited: 'agentRateLimited',
  service_not_ready: 'codexServiceNotReady',
  model_unavailable: 'codexModelUnavailable',
  reply_failed: 'codexReplyFailed',
  reply_timeout: 'codexReplyTimeout',
  request_too_large: 'codexRequestTooLarge',
  image_read_failed: 'codexImageReadFailed',
  image_unsupported: 'codexImageUnsupported',
  recording_not_found: 'codexRecordingNotFound',
  humming_failed: 'codexHummingFailed',
  humming_settings_changed: 'codexHummingSettingsChanged',
  material_unavailable: 'codexMaterialUnavailable',
  busy: 'codexBusy',
  updated_in_another_tab: 'codexUpdatedInAnotherTab',
  check_previous_result: 'codexCheckPreviousResult',
  result_unconfirmed: 'codexResultUnconfirmed',
  revision_stale: 'agentRevisionStale',
  session_deleted: 'codexSessionDeleted',
};

const EXACT_CODE_TO_REASON: Readonly<Record<string, CodexErrorReason>> = {
  // Auth / permissions
  sign_in_required: 'sign_in_required',
  'Sign in required': 'sign_in_required',
  admin_required: 'permission_denied',
  deepseek_admin_required: 'permission_denied',
  router_admin_required: 'permission_denied',
  permission_denied: 'permission_denied',

  // Quotas / rate limits
  usage_limit_exceeded: 'usage_limit_exceeded',
  usageLimitExceeded: 'usage_limit_exceeded',
  rate_limited: 'rate_limited',
  rate_limit_exceeded: 'rate_limited',
  too_many_requests: 'rate_limited',

  // Availability / readiness / models
  codex_unavailable: 'service_unavailable',
  service_unavailable: 'service_unavailable',
  chatgpt_required: 'service_not_ready',
  deepseek_unavailable: 'service_not_ready',
  service_not_ready: 'service_not_ready',
  model_unavailable: 'model_unavailable',

  // Router / reply / timeout
  decision_invalid: 'reply_failed',
  router_failed: 'reply_failed',
  reply_failed: 'reply_failed',
  router_timeout: 'reply_timeout',
  run_timeout: 'reply_timeout',
  reply_timeout: 'reply_timeout',

  // Payload / media / humming
  request_too_large: 'request_too_large',
  '消息过长': 'request_too_large',
  invalid_image: 'image_read_failed',
  unknown_image: 'image_read_failed',
  '无效的 JPEG': 'image_read_failed',
  deepseek_material: 'image_unsupported',
  image_unsupported: 'image_unsupported',
  unknown_take: 'recording_not_found',
  recording_not_found: 'recording_not_found',
  humming_failed: 'humming_failed',
  humming_agent_changed: 'humming_settings_changed',
  humming_settings_changed: 'humming_settings_changed',
  material_unavailable: 'material_unavailable',
  invalid_media: 'material_unavailable',
  '无效的附件类型': 'material_unavailable',
  '无效的附件数据': 'material_unavailable',
  '无效的素材': 'material_unavailable',
  '无效的哼唱采样格式': 'material_unavailable',

  // Concurrency / state / lifecycle
  busy: 'busy',
  humming_busy: 'busy',
  '当前作品正在处理另一项操作': 'busy',
  duplicate: 'updated_in_another_tab',
  another_tab_updated: 'updated_in_another_tab',
  updated_in_another_tab: 'updated_in_another_tab',
  conflicting_run: 'check_previous_result',
  stale_run: 'check_previous_result',
  check_previous_result: 'check_previous_result',
  stale_candidate: 'revision_stale',
  revision_stale: 'revision_stale',
  conflicting_confirmation: 'revision_stale',
  stale_receipt: 'revision_stale',
  conflicting_receipt: 'revision_stale',
  stale_humming: 'revision_stale',
  stale_router_read: 'revision_stale',
  session_deleted: 'session_deleted',
  '会话已删除': 'session_deleted',

  // Unknown termination
  run_failed: 'turn_failed',
  turn_failed: 'turn_failed',
};

const USAGE_LIMIT_PATTERN = /usage_limit_exceeded|usageLimitExceeded|hit your usage limit/i;
const LEGACY_STALE_PATTERN =
  /编辑器版本已变化|确认标识已失效|消息已处理|回滚目标不存在或版本已变化|待确认的轮次不存在|校验期间作品已变化/;

function matchCode(raw: unknown): CodexErrorReason | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (Object.hasOwn(EXACT_CODE_TO_REASON, trimmed)) {
    return EXACT_CODE_TO_REASON[trimmed];
  }
  if (USAGE_LIMIT_PATTERN.test(trimmed)) return 'usage_limit_exceeded';
  if (LEGACY_STALE_PATTERN.test(trimmed)) return 'revision_stale';
  return undefined;
}

export function resolveCodexErrorReason(
  reason: unknown,
  options?: { status?: number; code?: unknown },
): CodexErrorReason {
  const fromCode = matchCode(options?.code);
  if (fromCode) return fromCode;
  const fromReason = matchCode(reason);
  if (fromReason) return fromReason;

  const status = options?.status;
  if (status === 401) return 'sign_in_required';
  if (status === 403) return 'permission_denied';
  if (status === 413) return 'request_too_large';
  if (status === 429) return 'rate_limited';
  if (status === 502 || status === 503) return 'service_unavailable';
  if (status === 408 || status === 504) return 'reply_timeout';
  if (status === 409) return 'busy';

  if (!reason && !options?.code) return 'service_unavailable';
  return 'turn_failed';
}

export class CodexClientError extends Error {
  readonly reason: CodexErrorReason;
  readonly systemNotice: SystemNoticeKey;
  readonly status?: number;

  constructor(reason: CodexErrorReason, options?: { status?: number; uiLanguage?: string }) {
    const notice = CODEX_REASON_TO_NOTICE[reason];
    super(t(notice, options?.uiLanguage));
    this.name = 'CodexClientError';
    this.reason = reason;
    this.systemNotice = notice;
    if (options?.status !== undefined) this.status = options.status;
  }
}

export class CodexHttpError extends CodexClientError {
  declare readonly status: number;

  constructor(status: number, reason: unknown, code?: unknown, uiLanguage?: string) {
    super(resolveCodexErrorReason(reason, { status, code }), { status, uiLanguage });
    this.name = 'CodexHttpError';
  }
}

export function localError(reason: unknown, code?: unknown, uiLanguage?: string): CodexClientError {
  return new CodexClientError(resolveCodexErrorReason(reason, { code }), { uiLanguage });
}

export type CodexStreamErrorKind =
  | 'empty_stream'
  | 'progress_only_eof'
  | 'truncated_line'
  | 'invalid_json'
  | 'read_error'
  | 'user_abort'
  | 'header_timeout'
  | 'read_idle_timeout'
  | 'total_timeout';

export class CodexStreamError extends CodexClientError {
  readonly streamKind: CodexStreamErrorKind;
  readonly noRetry = true;
  readonly uncertainOutcome: boolean;
  readonly traceId?: string;

  constructor(
    streamKind: CodexStreamErrorKind,
    options?: {
      reason?: CodexErrorReason;
      uiLanguage?: string;
      traceId?: string;
      uncertainOutcome?: boolean;
    },
  ) {
    const uncertainOutcome = options?.uncertainOutcome ?? (
      streamKind !== 'header_timeout' && streamKind !== 'user_abort'
    );
    const reason: CodexErrorReason = options?.reason ?? (
      streamKind === 'header_timeout' || streamKind === 'total_timeout'
        ? 'reply_timeout'
        : uncertainOutcome
          ? 'result_unconfirmed'
          : 'service_unavailable'
    );
    super(reason, { uiLanguage: options?.uiLanguage });
    this.name = 'CodexStreamError';
    this.streamKind = streamKind;
    this.uncertainOutcome = uncertainOutcome;
    this.traceId = options?.traceId;
  }
}

export function isNoRetryError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { noRetry?: unknown }).noRetry === true);
}
