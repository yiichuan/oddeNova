import { t } from '../lib/i18n';
import type { ExecutionReceipt } from '../services/llm';

/** The standard receipt. `created` is true when the turn wrote the first version of an empty score. */
export function formatExecutionReceipt(created: boolean, receipt: ExecutionReceipt): string {
  switch (receipt.status) {
    case 'failed': return t('agentRouterExecutionFailed');
    case 'no_change': return t('agentRouterNoChange');
    case 'saved': return t(created ? 'agentRouterCreated' : 'agentRevisionSaved');
  }
}
