import type { ImageAttachment } from '../lib/image-attachments';
// Type definitions for chat messages — shared by useSessions and the
// conversation/sidebar components. The legacy useChat() hook was removed in
// favour of useSessions(), which owns the persisted, multi-session message
// store.

export type ChatRole = 'user' | 'assistant' | 'progress';
export type InputMode = 'normal' | 'choice';
export type ChatEntryPoint = 'text' | 'suggestion' | 'choice';

export interface AddUserMessageOptions {
  sessionId?: string;
  images?: ImageAttachment[];
  selectedChoice?: true;
  codeAtSend?: string;
}

export type ProgressKind = 'tool_call' | 'tool_result' | 'commit' | 'warn' | 'iteration' | 'thinking' | 'reasoning';

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** User message sent directly from a stepwise choice button. */
  selectedChoice?: true;
  /** Editor code at send time, when it differs from the last recorded version. */
  manualEditCode?: string;
  images?: ImageAttachment[];
  code?: string;
  /** Immutable code boundary produced by this assistant turn. */
  revisionId?: string;
  /** Input behavior established by this completed assistant turn. */
  inputMode?: InputMode;
  /** For an assistant turn that committed `code`: the agent's short note per layer
   * name. Printed only on the share card; hand-written code never has any. */
  layerNotes?: Record<string, string>;
  /** Present only while an LLM stream attempt is incomplete. */
  agentAttemptId?: string;
  timestamp: number;
  // For role === 'progress':
  progressKind?: ProgressKind;
  toolName?: string;
  ok?: boolean;
  // For role === 'assistant': a decorative opening line seeded when an empty
  // session is created. Excluded from LLM history (see conversation-history.ts)
  // and from the retry/branch actions in ConversationView.
  isGreeting?: boolean;
}
