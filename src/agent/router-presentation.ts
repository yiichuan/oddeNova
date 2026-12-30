import { t } from '../lib/i18n';
import type { SystemNoticeKey } from '../lib/system-notice';
import type { ExecutionReceipt } from '../services/llm';

export type TurnMessageKey = Exclude<SystemNoticeKey, 'agentTurnRecovered'>;

// A receipt describes an observed client event and always follows uiLanguage
// (zh / en, falling back to en for other interface locales).
export function turnMessage(key: TurnMessageKey, uiLanguage?: string): string {
  return t(key, uiLanguage);
}

export function executionReceiptKey(created: boolean, receipt: ExecutionReceipt): TurnMessageKey {
  switch (receipt.status) {
    case 'failed': return created ? 'agentRouterCreateFailed' : 'agentRouterExecutionFailed';
    case 'no_change': return 'agentRouterNoChange';
    case 'saved': return created ? 'agentRouterCreated' : 'agentRevisionSaved';
  }
}

export function formatExecutionReceipt(created: boolean, receipt: ExecutionReceipt, uiLanguage?: string): string {
  return turnMessage(executionReceiptKey(created, receipt), uiLanguage);
}
