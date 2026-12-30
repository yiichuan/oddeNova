// Structured keys for client-owned static assistant notices (interruption,
// generic error, recovery, and standard execution receipts). Stored alongside
// readable fallback `content` so older readers still work while current UI
// always renders these notices in the live `uiLanguage`.
export const SYSTEM_NOTICE_KEYS = [
  'agentRouterExecutionFailed',
  'agentRouterCreateFailed',
  'agentRouterNoChange',
  'agentRouterCreated',
  'agentRevisionSaved',
  'agentRevisionPlaybackFailed',
  'agentRevisionStale',
  'interrupted',
  'agentResponseFailed',
  'agentAuthRequired',
  'agentRateLimited',
  'agentContextTooLong',
  'agentTimeout',
  'agentNetworkError',
  'agentTurnRecovered',
  'manualEditSaved',
  'codexTurnUnconfirmed',
  'codexResultUnconfirmed',
  'codexSaveUnconfirmed',
  'codexPlaybackUnconfirmed',
  'codexCandidateUnconfirmed',
  'codexTurnFailed',
  'codexServiceUnavailable',
  'codexSignInRequired',
  'codexPermissionDenied',
  'codexUsageLimitExceeded',
  'codexServiceNotReady',
  'codexModelUnavailable',
  'codexReplyFailed',
  'codexReplyTimeout',
  'codexRequestTooLarge',
  'codexImageReadFailed',
  'codexImageUnsupported',
  'codexRecordingNotFound',
  'codexHummingFailed',
  'codexHummingSettingsChanged',
  'codexMaterialUnavailable',
  'codexBusy',
  'codexUpdatedInAnotherTab',
  'codexCheckPreviousResult',
  'codexSessionDeleted',
] as const;

export type SystemNoticeKey = (typeof SYSTEM_NOTICE_KEYS)[number];

const SYSTEM_NOTICE_KEY_SET: ReadonlySet<string> = new Set(SYSTEM_NOTICE_KEYS);

export function isSystemNoticeKey(value: unknown): value is SystemNoticeKey {
  return typeof value === 'string' && SYSTEM_NOTICE_KEY_SET.has(value);
}
