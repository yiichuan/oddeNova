import type { Session } from '../hooks/useSessions';
import {
  clearStaleCrossTabRecoveryLease,
  isSessionRecovering,
  isSessionStopping,
  sessionTurnLockName,
  verifyPendingStopReleaseBeforeSend,
} from '../services/codex-run-recovery';
import { TurnSubmissionError } from './errors';

function conversationHead(session: Session): string | undefined {
  return session.messages.findLast(message =>
    message.role !== 'progress' && !message.isGreeting && !message.id.startsWith('interrupted-'),
  )?.id;
}

const active = new Set<string>();

export async function withSessionTurnLock<T>(
  ownerKey: string,
  session: Session | null,
  readStored: (id: string) => Promise<Session | null>,
  run: () => Promise<T>,
  locks: Pick<LockManager, 'request'> | null | undefined = globalThis.navigator?.locks,
): Promise<T> {
  if (!session) return run();
  const codexId = JSON.stringify([ownerKey, session.id]);
  const name = sessionTurnLockName(codexId);
  if (isSessionStopping(codexId)) {
    const released = await verifyPendingStopReleaseBeforeSend(codexId);
    if (!released) throw new TurnSubmissionError('run_in_progress');
  }
  if (isSessionRecovering(codexId, { respectWebLock: Boolean(locks) })) {
    throw new TurnSubmissionError('run_in_progress');
  }
  if (active.has(name)) throw new TurnSubmissionError(locks ? 'busy_in_another_tab' : 'send_in_progress');
  active.add(name);
  try {
    if (!locks) return await run();
    return await locks.request(name, { ifAvailable: true }, async lock => {
      if (!lock) {
        throw new TurnSubmissionError(
          isSessionRecovering(codexId) ? 'run_in_progress' : 'busy_in_another_tab',
        );
      }
      // We hold the exclusive Web Lock now, so any cross-tab lease marked as
      // Web-Lock-backed belongs to a closed/crashed tab and can be cleared.
      clearStaleCrossTabRecoveryLease(codexId);
      if (isSessionStopping(codexId)) {
        const released = await verifyPendingStopReleaseBeforeSend(codexId);
        if (!released) throw new TurnSubmissionError('run_in_progress');
      }
      if (isSessionRecovering(codexId, { respectWebLock: true })) {
        throw new TurnSubmissionError('run_in_progress');
      }
      const stored = await readStored(session.id);
      if (stored && (
        stored.localTurnId !== session.localTurnId
        || stored.code !== session.code
        || conversationHead(stored) !== conversationHead(session)
        || stored.revisions?.at(-1)?.id !== session.revisions?.at(-1)?.id
      )) throw new TurnSubmissionError('changed_in_another_tab');
      return run();
    });
  } finally {
    active.delete(name);
  }
}
