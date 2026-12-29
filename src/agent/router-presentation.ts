import { t } from '../lib/i18n';
import type { ExecutionReceipt } from '../services/llm';

export type TurnMessageKey =
  | 'agentRouterExecutionFailed'
  | 'agentRouterNoChange'
  | 'agentRouterCreated'
  | 'agentRevisionSaved'
  | 'agentRevisionPlaybackFailed'
  | 'agentRevisionStale'
  | 'interrupted'
  | 'agentResponseFailed';

// A receipt describes an observed client event and always follows uiLanguage
// (zh / en, falling back to en for other interface locales).
export function turnMessage(key: TurnMessageKey, uiLanguage?: string): string {
  return t(key, uiLanguage);
}

export function formatExecutionReceipt(created: boolean, receipt: ExecutionReceipt, uiLanguage?: string): string {
  switch (receipt.status) {
    case 'failed': return turnMessage('agentRouterExecutionFailed', uiLanguage);
    case 'no_change': return turnMessage('agentRouterNoChange', uiLanguage);
    case 'saved': return turnMessage(created ? 'agentRouterCreated' : 'agentRevisionSaved', uiLanguage);
  }
}
