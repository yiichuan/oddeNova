import type { ChatMessage } from '../hooks/useChat';

/**
 * The section view (stack + arrange) for `code`, if the agent committed one
 * with exactly this track view. Looking it up by code means a hand edit, an
 * undo to a turn without one, or pasted code simply has none, so a stale
 * section view is never shown (plan §3.6).
 */
export function resolveSectionCode(code: string, messages: readonly ChatMessage[]): string | undefined {
  if (!code.trim()) return undefined;
  const committed = messages.findLast(message => message.role === 'assistant' && message.code === code);
  return committed?.sectionCode || undefined;
}
