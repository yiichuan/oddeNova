import type { ConversationRequest, ConversationResult, ExecutionReceipt } from '../src/services/conversation';
import type { SystemNoticeKey } from '../src/lib/system-notice';
import type { ResearchScope } from './codex-research';

export interface RunIds {
  sessionId: string;
  messageId: string;
  webTurnId: string;
}

export interface RunInput extends RunIds {
  revisionId: string | null;
  revisionIds: string[];
  removed?: string[];
  removedTurns?: string[];
  requireClaim?: boolean;
  previousTurnId?: string;
  cancelledWriterId?: string;
  sessionTitle?: string;
  researchScope: ResearchScope;
  voices: Record<'zh' | 'en', { name: string; block: string }>;
  context: Pick<ConversationRequest, 'uiLanguage' | 'text' | 'entryPoint' | 'moodContext' |
    'current' | 'previous' | 'lastReceipt' | 'images' | 'humming' | 'earlierHumming' | 'history'>;
}

export type Assistance =
  | { kind: 'images'; ids: string[]; focus: string }
  | { kind: 'take'; id: string }
  | { kind: 'piece' }
  | { kind: 'page'; url: string }
  | { kind: 'image'; url: string; page?: string; focus: string }
  | { kind: 'sound'; id: string }
  | { kind: 'media'; audio: boolean; audioIds?: string[]; images: boolean };

export type RunReceipt = Pick<ExecutionReceipt, 'revisionId'> & (
  | { status: 'saved'; playback: ExecutionReceipt['playback'] | 'unknown' }
  | { status: 'not_applied' | 'save_unknown' | 'no_change'; playback: 'not_attempted' }
);

export type RunCandidateSummary = {
  token: string;
  code: string;
  changed: boolean;
  revisionId: string | null;
};

export type RunState = {
  phase: 'running' | 'candidate' | 'accepted' | 'finished' | 'interrupted';
  confirmed?: boolean;
  candidate?: RunCandidateSummary;
  route?: 'reply' | 'inspect' | 'execute';
  accepted?: { nativeId: string; revisionId: string | null; changed: boolean };
  receipt?: RunReceipt;
  final?: string;
  finalSystemNotice?: SystemNoticeKey;
  finalReceipt?: RunReceipt;
};

export type RunControl =
  | { action: 'cancel' }
  | { action: 'claim'; token: string }
  | { action: 'assist'; token: string; data?: unknown; failed?: boolean }
  | { action: 'confirm'; token: string; code: string; revisionId: string | null }
  | { action: 'receipt'; token: string; receipt: RunReceipt };

export type RunEvent =
  | { type: 'aligned' }
  | { type: 'assist'; token: string; request: Assistance; timeoutMs?: number }
  | { type: 'progress'; event: Parameters<NonNullable<ConversationRequest['onProgress']>>[0] }
  /** Legacy event from older servers; clients ignore it safely. */
  | { type: 'language'; language?: string }
  | { type: 'findings'; data: Parameters<NonNullable<ConversationRequest['onFindings']>>[0] }
  | { type: 'humming'; messageId: string; data: NonNullable<ConversationRequest['humming']> }
  | { type: 'researchRef'; id: string }
  | { type: 'candidate'; token: string; code: string; changed: boolean }
  | { type: 'apply'; token: string; nativeId: string; revisionId: string | null;
      execution: Omit<Extract<ConversationResult, { kind: 'execute' }>, 'synthesize'> }
  | { type: 'finished'; receipt?: RunReceipt; text: string; route: 'reply' | 'inspect' | 'execute'; systemNotice?: SystemNoticeKey }
  | { type: 'duplicate'; state: RunState }
  | { type: 'error'; error: string; code?: string };

export type RunFrame = RunIds & { seq: number; event: RunEvent };

export type RunStreamControlFrame =
  | { type: 'resume_init'; resumeToken?: string; generation: number; latestSeq: number }
  | { ticket: string; handoff?: boolean; afterSeq?: number }
  | { type: 'replay_gap'; generation: number; oldestBufferedSeq: number; latestSeq: number; state?: RunState };
