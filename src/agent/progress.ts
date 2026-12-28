export type RouterProgressKind = 'plan' | 'tool' | 'strategy' | 'operation';

export interface RouterProgress {
  kind: RouterProgressKind;
  title: string;
  detail?: string;
  summary?: string;
  application?: string;
  durationMs?: number;
  toolAction?: string;
  /** Pages a web search drew on, shown as links under the row. */
  sources?: { title: string; url: string }[];
  /** Score images the step found or read, shown as thumbnails beside it. */
  images?: { url: string; title?: string }[];
}

export interface SessionProgress {
  kind: RouterProgressKind;
  facts: unknown;
  durationMs?: number;
}

export type RouterStage = 'routing' | 'image' | 'humming' | 'web' | 'webpage' | 'search' | 'analysis'
  | 'composition' | 'structure' | 'validation' | 'repair' | 'playback' | 'reply';

export interface LiveCodeDraft {
  code: string;
  phase: 'writing' | 'repair';
  baseline?: string;
}

export type SystemProgressPhase = 'submitting' | 'processing';

export interface LiveRouterProgress {
  /** Retries share a message ID but start a fresh stream. */
  turnId?: string;
  /** Monotonic attempt sequence within a turn; bumped on internal retry. */
  attemptSeq?: number;
  /** Submission-time UI language used only for temporary system status before replyLanguage resolves. */
  uiLanguage?: 'zh' | 'en';
  /** Temporary client/system phase before Router resolves this turn's replyLanguage. */
  systemPhase?: SystemProgressPhase;
  /** Live label only. Null until Router supplies a complete tag. Legacy previews omit this. */
  replyLanguage?: string | null;
  stage?: RouterStage;
  operation?: string;
  reply?: string;
  replyComplete?: boolean;
  codeDraft?: LiveCodeDraft;
}

export const ROUTER_STREAM_BATCH_MS = 400;
export const ROUTER_STREAM_LINE_REVEAL_MS = 480;
