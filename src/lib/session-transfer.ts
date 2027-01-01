import type { Session } from '../hooks/useSessions';
import { projectChatMessageForTransfer } from './humming-transfer';
import { gridStamp } from '../../shared/session-grid';

export function sessionForTransfer(session: Session) {
  return {
    id: session.id,
    title: session.title,
    messages: session.messages.map(projectChatMessageForTransfer),
    code: session.code,
    ...(session.gridSettings !== undefined ? { gridSettings: session.gridSettings, gridVersion: session.gridVersion, gridBase: session.gridBase } : {}),
    ...(session.inputMode !== undefined ? { inputMode: session.inputMode } : {}),
    ...(session.externalSource !== undefined ? { externalSource: session.externalSource } : {}),
    ...(session.revisions !== undefined ? { revisions: session.revisions } : {}),
    ...(session.suggestions !== undefined ? { suggestions: session.suggestions } : {}),
    ...(session.favoritedAt !== undefined ? { favoritedAt: session.favoritedAt } : {}),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

export function sessionStamp(session: Session) {
  return gridStamp(sessionForTransfer(session));
}

// A recovery may have committed before its response was lost. Derive a UUIDv8
// from the original snapshot, independent of the retry time and UI language.
export function gridRecoveryId(ownerKey: string, draft: Session): string {
  const hex = gridStamp({
    ...sessionForTransfer(draft),
    id: JSON.stringify(['grid-recovery-v1', ownerKey, draft.id, draft.gridBase]),
  });
  const variant = (8 | (parseInt(hex[16], 16) & 3)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
