import type { RouterProgress } from '../agent/progress';
import type { ImageAttachment } from '../lib/image-types';
// Type definitions for chat messages — shared by useSessions and the
// conversation/sidebar components. The legacy useChat() hook was removed in
// favour of useSessions(), which owns the persisted, multi-session message
// store.
import type { HummingAttachment } from '../types/humming';

export type ChatRole = 'user' | 'assistant' | 'progress';
export type InputMode = 'normal' | 'choice';
export type ChatEntryPoint = 'text' | 'suggestion' | 'choice';

export type ProgressKind = 'router_progress' | 'tool_call' | 'tool_result' | 'commit' | 'warn' | 'iteration' | 'thinking' | 'reasoning';

export interface SampleSearchSummaryItem {
  query: string;
  labels: string[];
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** User message sent directly from a stepwise choice button. */
  selectedChoice?: true;
  images?: ImageAttachment[];
  code?: string;
  /** Immutable code boundary produced by this assistant turn. */
  revisionId?: string;
  /** Input behavior established by this completed assistant turn. */
  inputMode?: InputMode;
  /** For an assistant turn that committed `code`: the agent's short note per layer
   * name. Printed only on the share card; hand-written code never has any. */
  layerNotes?: Record<string, string>;
  /** For an assistant turn that committed `code`: the read-only section view
   * (stack + arrange) of the same piece, when the agent wrote one. */
  sectionCode?: string;
  /** Present only while an LLM stream attempt is incomplete. */
  agentAttemptId?: string;
  timestamp: number;
  // For role === 'progress':
  progressKind?: ProgressKind;
  routerProgress?: RouterProgress;
  toolName?: string;
  sampleSearchSummary?: SampleSearchSummaryItem[];
  ok?: boolean;
  // For role === 'assistant': a decorative opening line seeded when an empty
  // session is created. Excluded from LLM history (see conversation-history.ts)
  // and from the retry/branch actions in ConversationView.
  isGreeting?: boolean;
  /** Derived local transcription; never contains the original recording. */
  humming?: HummingAttachment;
}
