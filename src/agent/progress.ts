export type RouterProgressKind = 'plan' | 'tool' | 'strategy' | 'operation';

export interface RouterProgress {
  kind: RouterProgressKind;
  /** Codex Agent progress. Keep the stored field name for existing histories and transfers. */
  studio?: boolean;
  showForm?: boolean;
  formBars?: number;
  bpm?: number;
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
  /** Local icon and grouping for a narrated Codex Agent row. Never sent to the narrator. */
  codexToolAction?: string;
  /** Keep exact draft changes under the narrated title. */
  codexDetail?: string;
  /** Publish the opening plan separately from the first search result. */
  immediate?: boolean;
  /** Preserve the original form if the narrator omits the strategy. */
  fallback?: RouterProgress;
  durationMs?: number;
}

export function sampleSearchPlan(queries: unknown): SessionProgress {
  return { kind: 'plan', facts: {
    nextStep: 'look for sounds that fit the requested expression and musical roles',
    queries,
  } };
}

export type RouterStage = 'routing' | 'image' | 'humming' | 'web' | 'webpage' | 'search' | 'analysis'
  | 'composition' | 'adjusting' | 'mixing' | 'structure' | 'preview' | 'scoring' | 'validation' | 'repair' | 'playback' | 'reply';

export interface LiveCodeDraft {
  code: string;
  phase: 'writing' | 'repair';
  baseline?: string;
}

export interface LiveRouterProgress {
  /** Retries share a message ID but start a fresh stream. */
  turnId?: string;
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
