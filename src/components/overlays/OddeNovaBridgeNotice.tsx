import type { BridgeNoticeReason, OddeNovaBridgeStatus } from '../../hooks/useOddeNovaBridge';
import { t } from '../../lib/i18n';

const REASON_KEYS: Readonly<Record<BridgeNoticeReason, string>> = {
  session_deleted: 'bridgeSessionDeleted',
  credentials_expired: 'bridgeCredentialsExpired',
  reconnecting: 'bridgeReconnecting',
  queue_retrying: 'bridgeQueueRetrying',
  recovery_required: 'bridgeRecoveryRequired',
  ambiguous_session: 'bridgeAmbiguousSession',
  browser_lock_unsupported: 'bridgeBrowserLockUnsupported',
  connection_failed: 'bridgeConnectionFailed',
};

export default function OddeNovaBridgeNotice({ status }: { status: OddeNovaBridgeStatus }) {
  let copy: string | null = null;
  let error = false;
  if (status.status === 'queued') {
    copy = t('bridgeQueued');
  } else if (status.status === 'applied') {
    if (status.outcome === 'branched') {
      copy = t(status.persistent ? 'bridgeBranched' : 'bridgeBranchedMemory');
    } else if (!status.persistent) {
      copy = t('bridgeMemoryOnly');
    }
  } else if (status.status === 'recovery-required') {
    copy = t(REASON_KEYS[status.reason] ?? 'bridgeRecoveryRequired');
    error = true;
  } else if (status.status === 'disconnected') {
    copy = t(status.reason ? (REASON_KEYS[status.reason] ?? 'bridgeDisconnected') : 'bridgeDisconnected');
    error = true;
  } else if (status.status === 'occupied') {
    copy = t('bridgeOccupied');
    error = true;
  } else if (status.status === 'owner-changed') {
    copy = t('bridgeOwnerChanged');
    error = true;
  } else if (status.status === 'error') {
    copy = t(REASON_KEYS[status.reason] ?? 'bridgeConnectionFailed');
    error = true;
  }
  if (!copy) return null;
  return (
    <div
      className={`fixed top-4 left-1/2 z-[61] max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-lg border px-4 py-3 text-center text-sm shadow-lg ${
        error ? 'border-red-400/30 bg-bg-primary text-red-400' : 'border-border bg-bg-secondary text-text-primary'
      }`}
      role={error ? 'alert' : 'status'}
    >
      {copy}
    </div>
  );
}
