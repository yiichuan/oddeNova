import type { RouterProgress } from '../agent/progress.js';
import type { PieceIntent } from '../agent/piece-form.js';
import type { ScoreSource } from '../agent/score-source.js';
import type { ImageAttachment } from '../lib/image-types.js';
// Type definitions for chat messages — shared by useSessions and the
// conversation/sidebar components. The legacy useChat() hook was removed in
// favour of useSessions(), which owns the persisted, multi-session message
// store.
import type { HummingAttachment } from '../types/humming.js';
import type { WebResearch } from '../lib/web-research.js';
import type { ImageReading } from '../lib/image-readings.js';
import type { IssueFailure } from '../../shared/issue-report.js';
import type { SystemNoticeKey } from '../lib/system-notice.js';

export type ChatRole = 'user' | 'assistant' | 'progress';
export type InputMode = 'normal' | 'choice';
export type ChatEntryPoint = 'text' | 'suggestion' | 'choice';

export interface AddUserMessageOptions {
  sessionId?: string;
  images?: ImageAttachment[];
  selectedChoice?: true;
  codeAtSend?: string;
  humming?: HummingAttachment;
}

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
  /** A retry keeps its bubble id but owns a different Codex round. */
  codexTurnId?: string;
  legacyCodexTurnId?: string;
  /** Editor code at send time, when it differs from the last recorded version. */
  manualEditCode?: string;
  images?: ImageAttachment[];
  code?: string;
  /** Immutable code boundary produced by this assistant turn. */
  revisionId?: string;
  /**
   * A hand edit, saved as a version of its own when the next turn starts: the
   * editor no longer held the last take. Carries `code` and `revisionId` like a
   * take, but nobody said anything — it reads as a code widget, not a reply,
   * and stays out of the model's history (the next turn learns of it from its
   * receipt instead).
   */
  manualEdit?: true;
  /** Input behavior established by this completed assistant turn. */
  inputMode?: InputMode;
  /** For an assistant turn that committed `code`: the agent's short note per layer
   * name. Printed only on the share card; hand-written code never has any. */
  layerNotes?: Record<string, string>;
  /** For an assistant turn whose code came from a score plan: the planned
   * sections, lead and motif. Kept here, not in the code; Router reads it. */
  intent?: PieceIntent;
  /** For an assistant turn whose code came from a score: the score it was
   * written from, kept so a later turn edits the score's text. Never shown. */
  scoreSource?: ScoreSource;
  /** Present only while an LLM stream attempt is incomplete. */
  agentAttemptId?: string;
  /**
   * Structured key for client-owned static assistant notices (interruption,
   * generic error, recovery, standard execution receipts). Rendered dynamically
   * in the live `uiLanguage` while `content` keeps a readable fallback.
   */
  systemNotice?: SystemNoticeKey;
  /** Set only when the client actually appended a playback-failed notice to this assistant message. */
  playbackFailedNotice?: true;
  /**
   * For an assistant reply that ended the turn in failure: what went wrong,
   * sent with a problem report from its feedback button. Local only: never
   * leaves the device with a cloud session or a share.
   */
  failure?: IssueFailure;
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
  /** The hummed takes, with their melody once Router has read them; never the original recording. */
  humming?: HummingAttachment;
  /** For a user message: what Router looked up on the web for it, kept for later turns. */
  webResearch?: WebResearch[];
  /** Codex Agent references. This key is part of the saved message and transfer format. */
  studioResearch?: import('../../shared/codex-research').ResearchRef[];
  /** For a user message: what Router read from images for it, kept for later turns. */
  imageReadings?: ImageReading[];
}

/** What Router found for a user message, kept on it for later turns: searches, image readings, the humming once read. */
export type MessageFindings = Pick<ChatMessage, 'studioResearch' | 'webResearch' | 'imageReadings' | 'humming'>;
