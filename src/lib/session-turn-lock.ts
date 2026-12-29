import type { Session } from '../hooks/useSessions';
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
  locks: Pick<LockManager, 'request'> | undefined = globalThis.navigator?.locks,
): Promise<T> {
  if (!session) return run();
  const name = `oddenova:agent-turn:${JSON.stringify([ownerKey, session.id])}`;
  if (active.has(name)) throw new TurnSubmissionError(locks ? 'busy_in_another_tab' : 'send_in_progress');
  active.add(name);
  try {
    if (!locks) return await run();
    return await locks.request(name, { ifAvailable: true }, async lock => {
      if (!lock) throw new TurnSubmissionError('busy_in_another_tab');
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
