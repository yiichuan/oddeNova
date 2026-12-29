import type { ImageAttachment } from '../lib/image-attachments';
import { PIECE_READ_TOOLS, pieceFacts, readPiece, type PieceFacts, type PieceReadTool } from '../agent/piece-query';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import { notesIn } from '../lib/note-voice';
import type { AuditionRequest, CodexAudition } from '../../shared/codex-audition';
import { createSampleRetriever } from '../agent/sample-retriever';
import { answerWithSessionResult, routeConversation, type PieceReading, type RouterDecision, type RouterVoice, type RouterHummingTake, type RouterImage, type SessionVersion, type TurnRef } from '../agent/router';
import { type AgentTraceSink } from '../lib/agent-trace';
import { describeEditTargets } from '../agent/score-layout';
import { createRouterProgress, waitForProgress, webImagesOf, webSourcesOf, type ProgressContextTurn } from '../agent/router-progress';
import { sampleSearchPlan, ROUTER_STREAM_BATCH_MS, ROUTER_STREAM_LINE_REVEAL_MS, type RouterProgress, type RouterStage, type SessionProgress } from '../agent/progress';
import { combineReadSignal, HummingFanoutLimiter } from '../../shared/codex-decision';
import { inspectSession, inspectSoundCandidates } from '../agent/session-inspection';
import { midiToNoteName, buildHummingTakeReport, HUMMING_BRIEF_GUIDANCE, summarizeHumming, summarizeHummingTake } from '../lib/humming-context';
import { hummingTakes } from '../lib/humming-transfer';
import { isTranscribedHumming, type HummingAttachment, type TranscribedHumming } from '../types/humming';
import {
  type ChatMsg,
  type ConversationTurn,
  type LLMCaller,
  type ProgressEvent,
  type RunAgentResult
} from '../agent/loop';
import { createReadTools, type ReadTools } from '../agent/read-tools';
import { normalizeWebUrl, userWebUrls, type WebPage, type WebSearchAttempt, type WebSearchResponse } from '../../shared/web-reader';
import { earlierWebResearch } from '../lib/web-research';
import type { ScoreSource } from '../agent/score-source';
import { earlierImageReadings, type ImageReading } from '../lib/image-readings';
import type { WebSearchResult } from './web-search';
import { isDefaultHummingInstruction, isZh } from '../lib/i18n';
import { visibleReplyText } from './suggestions';
import {
  type CandidateSound,
  aliasHistoryCandidateSounds,
  aliasSoundCandidates,
  candidateSoundIds,
  formatScoreVoiceSound,
  keepCandidateSoundMarkers
} from '../lib/conversation-sounds';

/** Most images Router can be offered for one turn, the latest kept. */
const MAX_ROUTER_IMAGES = 10;

interface NumberedImage extends RouterImage { attachment: ImageAttachment }

/**
 * The images of this conversation Router may have read, numbered oldest first.
 * The current message's images are always offered; earlier ones fill what is left.
 */
export function numberConversationImages(turns: ConversationTurn[] | undefined, current: ImageAttachment[] | undefined) {
  const own = (current ?? []).slice(-MAX_ROUTER_IMAGES).map(attachment => ({ attachment, from: 'this message' as const }));
  const earlier = (turns ?? []).flatMap(turn => turn.role === 'user'
    ? (turn.images ?? []).map(attachment => ({ attachment, from: 'an earlier message' as const })) : []);
  const kept = [...earlier.slice(Math.max(0, earlier.length - (MAX_ROUTER_IMAGES - own.length))), ...own];
  return kept.map((image, index): NumberedImage => ({ number: index + 1, from: image.from, name: image.attachment.name, attachment: image.attachment }));
}

/**
 * History for Router: each image message names its image numbers instead of
 * being looked at again, and each humming message summarizes its takes by
 * their numbers for readHumming.
 */
function routerConversationHistory(turns: ConversationTurn[] | undefined, numbered: NumberedImage[], takes: NumberedTake[]): ChatMsg[] {
  return (turns ?? []).map(turn => {
    if (turn.role !== 'user') return { role: turn.role, content: turn.content };
    const numbers = (turn.images ?? []).flatMap(image => numbered.filter(item => item.attachment.id === image.id).map(item => `#${item.number}`));
    const images = turn.images?.length
      && (numbers.length ? `[attached images ${numbers.join(', ')}]` : '[attached images, no longer offered]');
    const humming = summarizeHumming(turn.humming, hummingTakes(turn.humming).map(take => takes.find(item => item.id === take.id)?.number));
    return { role: turn.role, content: [turn.content, images, humming].filter(Boolean).join('\n\n') };
  });
}

/** A hummed recording on an earlier user message, by that message's ID. */
export interface EarlierHumming {
  messageId: string;
  humming: HummingAttachment;
}

const MAX_ROUTER_HUMMING_TAKES = 16;

interface NumberedTake extends Omit<RouterHummingTake, 'read'> {
  /** The take's own ID. */
  id: string;
  messageId: string;
  /** Position among its message's takes. */
  index: number;
}

/**
 * The hummed takes of this conversation Router may read, numbered oldest first.
 * The current message's takes are always offered; earlier ones fill what is left.
 */
export function numberHummingTakes(earlier: EarlierHumming[] | undefined, messageId: string, current: HummingAttachment | undefined) {
  const takesOf = (id: string, humming: HummingAttachment | undefined, from: NumberedTake['from']) =>
    hummingTakes(humming).map((take, index) => ({ id: take.id, messageId: id, index, from, durationSeconds: take.recordingDurationSeconds }));
  const own = takesOf(messageId, current, 'this message');
  const before = (earlier ?? []).flatMap(item => takesOf(item.messageId, item.humming, 'an earlier message'));
  const kept = [...before.slice(Math.max(0, before.length - (MAX_ROUTER_HUMMING_TAKES - own.length))), ...own];
  return kept.map((take, position): NumberedTake => ({ ...take, number: position + 1 }));
}

/** A message's takes with one take replaced by its reading. */
function withTake(humming: HummingAttachment, index: number, read: TranscribedHumming): HummingAttachment {
  const [first, ...rest] = hummingTakes(humming).map((take, position) => position === index ? read : take);
  return rest.length ? { ...first, additionalTakes: rest } : first;
}

/** Opening pitches Router sees of a take it has just read. */
const ROUTER_OPENING_NOTES = 64;

/** The most of an image reading Router sees; the full reading goes to Session with the brief. */
const ROUTER_IMAGE_READING_CHARS = 4000;

function previewReply(preview: CodexAudition, zh: boolean) {
  if (!preview.candidates.length) return preview.status === 'empty'
    ? (zh ? '这次没有找到符合要求的音色。' : 'No matching sounds were found.')
    : (zh ? '这次没能完成音色检索，请再试一次。' : 'Sound search was unavailable. Please try again.');
  return preview.candidates.map(({ variantId, sound, label: name, reason, description }, i) => {
    const label = (name || sound).replace(/[{}@\n]/g, '').slice(0, 48) || (zh ? '音色' : 'Sound') + (i + 1);
    const detail = (reason || description || '').replace(/[{}\r\n]/g, ' ').slice(0, 240);
    return (i + 1) + '. {' + label + '@sample:' + variantId + '}' + (detail ? ' — ' + detail : '');
  }).join('\n');
}

export interface SessionExecutionTask {
  instruction: string;
  selectedId?: string;
  readers?: ReadTools;
  onProgress?: (event: ProgressEvent) => void;
}

export interface MusicRequest extends SessionExecutionTask {
  locale: 'zh' | 'en';
  selectedSound?: CandidateSound;
  demoInstruction?: string;
  trace?: AgentTraceSink;
  currentCode: string;
  /** The score the current code's score layers were written from. */
  scoreSource?: ScoreSource;
  preparedUserContent: string;
  preparedHistory: ChatMsg[];
  enableThinking: boolean;
  moodContext?: string;
  signal?: AbortSignal;
  conversationHistory?: ConversationTurn[];
}

export interface ConversationRequest {
  /** Codex Agent binds all three phases to one native thread per user turn. */
  codexResearch?: Pick<import('./codex-research').CodexResearch,
    'scope' | 'read' | 'image' | 'page' | 'report' | 'reader' | 'receive'>;
  nativeRouter?: (phase: 'decision' | 'progress' | 'delivery') => LLMCaller;
  auditionSession?: (request: AuditionRequest) => Promise<CodexAudition>;
  executeSession?: (request: MusicRequest) => Promise<RunAgentResult>;
  uiLanguage?: 'zh' | 'en';
  trace?: AgentTraceSink;
  ref: TurnRef;
  entryPoint?: string;
  moodContext?: string;
  text: string;
  current: SessionVersion;
  previous?: SessionVersion;
  lastReceipt?: string;
  history?: ConversationTurn[];
  images?: ImageAttachment[];
  humming?: HummingAttachment;
  /** Hummed recordings on earlier user messages, oldest first, which Router may read. */
  earlierHumming?: EarlierHumming[];
  /** Whose device holds the recordings; without it, hummed takes cannot be read. */
  ownerKey?: string;
  signal: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
  /** Receives what this turn found after each search or image reading, to keep with the user message. */
  onFindings?: (findings: { webResearch?: WebSearchResult[]; imageReadings?: ImageReading[] }) => void;
  /** Receives a message's hummed takes after Router has read some of them, to keep on that message. */
  onHummingRead?: (messageId: string, humming: HummingAttachment) => void;
}

export type ExecutionStatus = 'saved' | 'no_change' | 'failed';
export interface ExecutionReceipt {
  ref: TurnRef;
  status: ExecutionStatus;
  revisionId?: string;
  playback: 'played' | 'failed' | 'not_attempted';
}

export type ConversationResult =
  | { kind: 'reply'; route: 'reply' | 'inspect'; text: string }
  | {
      kind: 'execute';
      /** The turn wrote the first version of an empty score. */
      created: boolean;
      status: Exclude<ExecutionStatus, 'saved'> | 'candidate';
      result: Omit<RunAgentResult, 'explanation'>;
      synthesize?: (receipt: ExecutionReceipt) => Promise<string>;
    };

/** Longest program reading of a page's jianpu that Router sees. */
/** An earlier image reading as Router sees it: the images by their number, the observation shortened. */
function routerImageReading({ focus, images, observation }: ImageReading, numbered: NumberedImage[], limit = ROUTER_IMAGE_READING_CHARS) {
  const numbers = images.flatMap(id => numbered.filter(image => image.attachment.id === id).map(image => image.number));
  return { focus, ...(numbers.length && { images: numbers }),
    observation: observation.length > limit ? `${observation.slice(0, limit)}…` : observation };
}

function summarizeResearch({ query, answer, sources }: WebSearchResult) {
  return { query, answer, sources };
}

/** Shares successful and in-flight reads within this turn. Failed reads can be retried. */
function readOnce<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
  const cached = cache.get(key);
  if (cached) return cached;
  const pending = read().catch(error => {
    cache.delete(key);
    throw error;
  });
  cache.set(key, pending);
  return pending;
}

// Browser-only adapters stay outside this module. A native run supplies the
// same readers and executors through the authenticated round channel.
export interface ConversationEnvironment {
  demo: boolean;
  voice: (locale: 'zh' | 'en') => { name: string; block: string };
  defaultRouter?: () => LLMCaller;
  executeBuiltInSession?: (request: MusicRequest) => Promise<RunAgentResult>;
  web?: {
    search: typeof import('./web-reader').searchWeb;
    page: typeof import('./web-reader').readWebPage;
    image: typeof import('./web-reader').readWebImage;
  };
  webEnabled?: boolean;
  describeImages: typeof import('./image-understanding').describeImages;
  readHummingTake: typeof import('./humming-reader').readHummingTake;
  soundingEvents: (code: string, bars: number, signal?: AbortSignal) => Promise<import('../agent/groove').SoundingLayers>;
  findCandidateSound: typeof import('../lib/conversation-sounds').findCandidateSound;
  remote?: boolean;
}

export async function conductConversation(request: ConversationRequest, env: ConversationEnvironment): Promise<ConversationResult> {
  const { describeImages, readHummingTake, soundingEvents, findCandidateSound } = env;
  const { text, history, images, humming, current, previous, lastReceipt, signal, onProgress, trace } = request;
  const webSearchEnabled = request.codexResearch?.scope.web ?? env.webEnabled ?? false;
  const allowedWebUrls = webSearchEnabled ? undefined : userWebUrls(text);
  const webAccess = allowedWebUrls && { mode: 'user_links_only' as const, allowedUrls: allowedWebUrls };
  const startedAt = Date.now();
  trace?.({ from: 'client', label: '准备用户输入', data: {
    imageIds: images?.map(image => image.id), humming: Boolean(humming), historyTurns: history?.length ?? 0,
  } });
  const uiLanguage = request.uiLanguage ?? (isZh() ? 'zh' : 'en');
  const locale: 'zh' | 'en' = uiLanguage;
  const persona = env.voice(locale);
  const voice: RouterVoice = { name: persona.name, prompt: persona.block };
  function forPhase(phase: 'decision' | 'progress' | 'delivery'): LLMCaller {
    const caller = request.nativeRouter?.(phase) ?? env.defaultRouter!();
    return {
      managesRouterRequest: caller.managesRouterRequest,
      bindRouterReader: caller.bindRouterReader,
      async chatWithTools(...args) {
        const requestStartedAt = Date.now();
        let usage: Awaited<ReturnType<LLMCaller['chatWithTools']>>['usage'];
        try {
          const response = await caller.chatWithTools(...args);
          usage = response.usage;
          return response;
        } finally {
          onProgress?.({ kind: 'router_request', durationMs: Date.now() - requestStartedAt, usage });
        }
      },
    };
  }
  const router = forPhase('decision');
  let progress: ReturnType<typeof createRouterProgress> | undefined;
  const report = (event: SessionProgress) => {
    progress?.add(event);
  };
  // Native runs can cancel narration immediately. Its latency must not
  // extend the candidate lease or defer the playback receipt.
  const finishProgress = () => env.remote ? progress?.close() : progress?.finish();
  let activeStage: RouterStage | undefined;
  const stage = (value: RouterStage) => {
    if (activeStage === value) return;
    activeStage = value;
    onProgress?.({ kind: 'router_stage', stage: value });
  };
  const answerUser = async (
    history: ChatMsg[],
    message: string,
    result: unknown,
    options?: { auditionSoundIds?: ReadonlySet<string> | ReadonlyMap<string, string> },
  ) => {
    stage('reply');
    try {
      const auditionMode = options?.auditionSoundIds !== undefined;
      const onDelta = onProgress && !auditionMode ? (delta: string) => onProgress({ kind: 'router_reply_delta', delta }) : undefined;
      const answer = await answerWithSessionResult(request.nativeRouter ? forPhase('delivery') : router, history, message, result, signal, voice, onDelta, locale, uiLanguage);
      const body = auditionMode ? visibleReplyText(answer) : answer;
      const stripped = keepCandidateSoundMarkers(body, options?.auditionSoundIds).trim();
      const reply = stripped || (auditionMode
        ? (locale === 'zh' ? '这次没有生成可试听的音色建议。' : 'I didn’t get any sound suggestions to audition this time.')
        : answer);
      if (onProgress) {
        onProgress({ kind: 'router_reply_complete', text: reply });
        if (!env.remote) await waitForProgress(ROUTER_STREAM_BATCH_MS + ROUTER_STREAM_LINE_REVEAL_MS, signal);
      }
      signal.throwIfAborted();
      return reply;
    } catch (error) {
      onProgress?.({ kind: 'router_reply_reset' });
      throw error;
    }
  };
  try {
    return await run();
  } finally {
    progress?.close();
  }

  async function run(): Promise<ConversationResult> {
    // Router looks at images itself, with readImage, and reads hummed takes
    // with readHumming, for what the request needs from them.
    const conversationImages = numberConversationImages(history, images);
    const conversationTakes = request.ownerKey ? numberHummingTakes(request.earlierHumming, request.ref.messageId, humming) : [];
    const instruction = text;
    const preparedUserContent = [
      instruction,
      images?.length && `[attached images ${conversationImages.filter(image => image.from === 'this message').map(image => `#${image.number}`).join(', ')}]`,
      humming && (conversationTakes.length
        ? `[attached humming takes ${conversationTakes.filter(take => take.from === 'this message').map(take => `#${take.number}`).join(', ')}]`
        : '[attached humming, which cannot be read on this device]'),
    ].filter(Boolean).join('\n\n');
    const preparedHistory = routerConversationHistory(history, conversationImages, conversationTakes);
    const { history: routerHistory, resolveId: resolveHistoryCandidateId } = aliasHistoryCandidateSounds(preparedHistory);
    const recentProgressContext: ProgressContextTurn[] = routerHistory
      .slice(-4)
      .flatMap((msg): ProgressContextTurn[] => {
        if ((msg.role !== 'user' && msg.role !== 'assistant') || typeof msg.content !== 'string') return [];
        const snippet = msg.content.trim().slice(0, 160);
        return snippet ? [{ role: msg.role, text: snippet }] : [];
      });
    if (onProgress && !env.demo) {
      progress = createRouterProgress(request.nativeRouter ? forPhase('progress') : router, text, voice, signal, entry => {
        trace?.({ from: 'router', to: 'client', label: '发布进度', data: entry });
        onProgress({ kind: 'router_progress', entry });
      }, locale, uiLanguage, recentProgressContext);
    }
    signal.throwIfAborted();
    const preparationMs = Date.now() - startedAt;
    trace?.({ from: 'client', to: 'router', label: '传入本轮消息与上下文', durationMs: preparationMs,
      data: { ref: request.ref, text, preparedUserContent, preparedHistory, currentRevision: current.revisionId,
        previousRevision: previous?.revisionId, hasCode: Boolean(current.code.trim()), lastReceipt, humming } });
    const hasCode = Boolean(current.code.trim());
    const editTargets = describeEditTargets(current.code);
    // Direct phase-1 research milestone publishing for native Codex Router turns.
    // Emits up to 4 localized, deduplicated progress rows without blocking on
    // the serialized narration tail, and stops immediately on cancel or decision end.
    const MAX_DIRECT_RESEARCH_PROGRESS = 4;
    let directResearchCount = 0;
    let decisionEnded = false;
    const emittedDirectKeys = new Set<string>();
    const emittedDirectDisplays = new Set<string>();
    const emitDirectResearch = (key: string, entry: RouterProgress) => {
      if (!request.nativeRouter || !onProgress || signal.aborted || decisionEnded) return;
      if (directResearchCount >= MAX_DIRECT_RESEARCH_PROGRESS || emittedDirectKeys.has(key)) return;
      const displayKey = JSON.stringify([
        entry.kind,
        entry.toolAction ?? '',
        entry.title,
        entry.detail ?? '',
        entry.sources?.map(s => s.url) ?? [],
        entry.images?.map(i => i.url) ?? [],
      ]);
      if (emittedDirectDisplays.has(displayKey)) return;
      emittedDirectKeys.add(key);
      emittedDirectDisplays.add(displayKey);
      directResearchCount++;
      trace?.({ from: 'router', to: 'client', label: '直发研究进展', data: entry });
      onProgress({ kind: 'router_progress', entry });
    };

    // Router reads the current piece itself, from what the code actually plays.
    let facts: Promise<PieceFacts> | undefined;
    type ReaderRole = 'router' | 'session';
    const readCurrentPiece = (role: ReaderRole) => async (tool: PieceReadTool, args: Record<string, unknown>, readSignal?: AbortSignal) => {
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      facts ??= (async () => {
        const bars = Math.max(1, Math.ceil(getStrudelLoopCycles(current.code)));
        return pieceFacts(current.code, await soundingEvents(current.code, bars, effective), bars, current.intent);
      })().catch(error => {
        facts = undefined;
        throw error;
      });
      const result = readPiece(await facts, tool, args, locale === 'zh');
      effective.throwIfAborted();
      trace?.({ from: role, label: `读取作品 · ${tool}`, data: { args, result } });
      report({ kind: 'tool', facts: { action: 'read the piece', view: tool, args, observation: result.slice(0, 1200) } });
      return result;
    };

    const earlierResearch = earlierWebResearch(history);
    const webResearchByQuery = new Map<string, WebSearchResult>();
    const searchCache = new Map<string, Promise<WebSearchResponse>>();
    const pageCache = new Map<string, Promise<WebPage>>();
    const webImageCache = new Map<string, Promise<string>>();
    const webReads = new Map<string, { url: string; kind: 'page' | 'image'; outcome: 'read' | 'timeout' | 'failed' }>();
    const webAccessEvidence = () => webAccess || request.codexResearch
      ? { webAccess: { ...(webAccess ?? { mode: 'online' }), reads: [...webReads.values()] } } : {};
    const canReadWeb = !env.demo && (allowedWebUrls === undefined || allowedWebUrls.length > 0);

    function authorizeWebUrl(raw: string): string {
      if (!allowedWebUrls) return request.codexResearch ? normalizeWebUrl(raw) ?? raw : raw;
      const url = normalizeWebUrl(raw);
      if (!url || !allowedWebUrls.includes(url)) throw new Error(locale === 'zh'
        ? '仅能读取本轮用户提供的链接' : 'Only links supplied in the current user message can be read');
      return url;
    }

    async function readWithEvidence<T>(url: string, kind: 'page' | 'image', read: () => Promise<T>, effectiveSignal: AbortSignal = signal): Promise<T> {
      const key = JSON.stringify([kind, url]);
      try {
        const result = await read();
        effectiveSignal.throwIfAborted();
        webReads.set(key, { url, kind, outcome: 'read' });
        return result;
      } catch (error) {
        effectiveSignal.throwIfAborted();
        const timeout = error instanceof Error
          && (error.message === 'timeout' || /\b(?:UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT|ETIMEDOUT)\b/.test(error.message));
        webReads.set(key, { url, kind, outcome: timeout ? 'timeout' : 'failed' });
        trace?.({ from: 'tool', label: kind === 'image' ? '读取网页图片失败' : '读取网页失败',
          failed: true, data: { url, timeout } });
        throw error;
      }
    }
    // Source addresses actually returned by a page or image read this turn.
    const readSourceUrls = new Map<string, { url: string; title: string }>();
    const publicImageReadings: { url: string; page?: string; focus: string; observation: string }[] = [];
    const recordResearch = (item: WebSearchResult) => {
      webResearchByQuery.set(item.query, item);
      request.onFindings?.({ webResearch: [...webResearchByQuery.values()].slice(-12) });
    };
    if (request.codexResearch) request.codexResearch.report = (event, role) => {
      const direct = Boolean(request.nativeRouter && role === 'router');
      if (event.type === 'researchStatus') {
        if (event.phase === 'started') {
          stage(event.action === 'search' ? 'web' : 'webpage');
          if (direct) {
            const copy = event.action === 'search'
              ? {
                toolAction: 'search the web',
                title: locale === 'zh' ? '联网查找相关资料' : 'Searching the web for references',
                detail: locale === 'zh' ? '正在检索可用的来源和乐谱线索。' : 'Looking for verifiable sources and score leads.',
              }
              : event.action === 'open'
                ? {
                  toolAction: 'read a web page',
                  title: locale === 'zh' ? '打开候选网页' : 'Opening a candidate page',
                  detail: locale === 'zh' ? '正在打开网页并核对正文细节。' : 'Opening the candidate page to inspect its contents.',
                }
                : {
                  toolAction: 'find in web page',
                  title: locale === 'zh' ? '在网页中定位关键信息' : 'Searching within the page',
                  detail: locale === 'zh' ? '正在当前网页内查找相关乐谱或关键段落。' : 'Looking for relevant score details inside the page.',
                };
            emitDirectResearch(`start:${event.action}`, { kind: 'tool', ...copy });
          }
        } else {
          trace?.({ from: role, label: event.action === 'search' ? '联网搜索失败' : '读取网页失败', failed: true, data: event });
          stage(role === 'router' ? 'routing' : 'structure');
          if (direct) {
            const copy = event.action === 'search'
              ? {
                toolAction: 'search the web',
                title: locale === 'zh' ? '联网查找未成功' : 'Web lookup failed',
                detail: locale === 'zh' ? '本次联网检索未能取得可用结果。' : 'This web search did not return usable results.',
              }
              : event.action === 'open'
                ? {
                  toolAction: 'read a web page',
                  title: locale === 'zh' ? '网页打开失败' : 'Failed to open page',
                  detail: locale === 'zh' ? '该候选网页未能成功打开。' : 'Could not open the candidate page.',
                }
                : {
                  toolAction: 'find in web page',
                  title: locale === 'zh' ? '页内查找未成功' : 'In-page search failed',
                  detail: locale === 'zh' ? '未能在该网页中定位到匹配内容。' : 'Could not locate matching content inside the page.',
                };
            emitDirectResearch(`failed:${event.action}`, { kind: 'tool', ...copy });
          }
        }
        return;
      }
      const { record, action, cached, durationMs } = event;
      if (!cached) stage(role === 'router' ? 'routing' : 'structure');
      recordResearch(record);
      for (const source of record.sources) readSourceUrls.set(source.url, source);
      trace?.({ from: role, label: cached ? '复用研究资料' : action === 'search' ? '联网搜索' : '读取网页',
        data: { ...record, cached, action, id: event.id }, durationMs });
      if (cached) return;
      if (direct) {
        const sources = webSourcesOf({ sources: record.sources });
        if (sources.length) {
          emitDirectResearch('milestone:sources', {
            kind: 'tool',
            toolAction: action === 'search' ? 'search the web' : 'read a web page',
            title: locale === 'zh' ? '已找到候选来源' : 'Found candidate sources',
            detail: locale === 'zh'
              ? `已获取 ${sources.length} 条候选来源，正在核验可用内容。`
              : `Found ${sources.length} candidate ${sources.length === 1 ? 'source' : 'sources'} to check.`,
            sources,
            durationMs,
          });
        } else {
          emitDirectResearch('milestone:no_sources', {
            kind: 'tool',
            toolAction: action === 'search' ? 'search the web' : 'read a web page',
            title: locale === 'zh' ? '未找到可用来源' : 'No usable sources found',
            detail: locale === 'zh' ? '本次检索未返回可核验的候选链接。' : 'This search returned no verifiable candidate links.',
            durationMs,
          });
        }
        return;
      }
      report({ kind: 'tool', facts: {
        action: action === 'search' ? 'search the web' : 'read a web page',
        query: record.query, page: record.sources[0]?.title, observation: record.answer.slice(0, 1200), sources: record.sources,
      } });
    };
    const searchWeb = (role: ReaderRole) => request.codexResearch || env.demo || !webSearchEnabled ? undefined : async (query: string, allowedDomains: string[] = [], readSignal?: AbortSignal) => {
      const effective = combineReadSignal(signal, readSignal);
      stage('web');
      const started = performance.now();
      try {
        const key = JSON.stringify([query, allowedDomains]);
        const { result: found, attempts } = await readOnce(searchCache, key, () => env.web!.search(query, allowedDomains, effective));
        effective.throwIfAborted();
        recordResearch(found);
        report({ kind: 'tool', facts: { action: 'search the web', query,
          observation: found.answer.slice(0, 1200), sources: found.sources } });
        trace?.({ from: role, label: '联网搜索', data: { ...found, attempts }, durationMs: performance.now() - started });
        return JSON.stringify(summarizeResearch(found));
      } catch (error) {
        effective.throwIfAborted();
        trace?.({ from: role, label: '联网搜索失败', failed: true, data: { query, error: String(error), attempts: (error as { attempts?: WebSearchAttempt[] } | undefined)?.attempts } });
        throw error;
      } finally {
        if (!signal.aborted) stage(role === 'router' ? 'routing' : 'structure');
      }
    };
    const readWebPage = (role: ReaderRole) => !canReadWeb ? undefined : async (raw: string, readSignal?: AbortSignal) => {
      const url = authorizeWebUrl(raw);
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      const direct = Boolean(request.nativeRouter && role === 'router');
      stage('webpage');
      if (direct) {
        emitDirectResearch('start:page', {
          kind: 'tool',
          toolAction: 'read a web page',
          title: locale === 'zh' ? '读取候选网页' : 'Reading a candidate page',
          detail: locale === 'zh' ? '正在打开页面并提取正文与谱图链接。' : 'Opening the page to extract text and image links.',
        });
      }
      const started = performance.now();
      try {
        const page = await readOnce(pageCache, url, () => readWithEvidence(
          url,
          'page',
          () => request.codexResearch?.page(url, allowedWebUrls, effective) ?? env.web!.page(url, effective, allowedWebUrls),
          effective,
        ));
        effective.throwIfAborted();
        const source = { url: page.url, title: page.title || page.url.slice(0, 500) };
        readSourceUrls.set(page.url, source);
        readSourceUrls.set(url, source);
        recordResearch({ query: page.url.slice(0, 1000), answer: page.text || source.title, sources: [source] });
        const durationMs = Math.round(performance.now() - started);
        trace?.({ from: role, label: '读取网页', data: page, durationMs });
        if (direct) {
          const sources = webSourcesOf({ sources: [source] });
          const pageImages = webImagesOf({ images: page.images });
          emitDirectResearch(pageImages.length ? 'milestone:page_images' : 'milestone:page_read', {
            kind: 'tool',
            toolAction: 'read a web page',
            title: pageImages.length
              ? (locale === 'zh' ? '已提取候选谱图' : 'Extracted candidate score images')
              : (locale === 'zh' ? '已读取网页内容' : 'Read candidate page'),
            detail: pageImages.length
              ? (locale === 'zh' ? `从页面提取到 ${pageImages.length} 张候选图片。` : `Extracted ${pageImages.length} candidate ${pageImages.length === 1 ? 'image' : 'images'} from the page.`)
              : (locale === 'zh' ? '已获取页面正文内容。' : 'Retrieved text content from the page.'),
            ...(sources.length && { sources }),
            ...(pageImages.length && { images: pageImages }),
            durationMs,
          });
        } else {
          report({ kind: 'tool', facts: { action: 'read a web page', page: source.title,
            observation: page.text.slice(0, 600), sources: [source] } });
        }
        return JSON.stringify(page);
      } catch (error) {
        if (direct && !signal.aborted) {
          emitDirectResearch('failed:page', {
            kind: 'tool',
            toolAction: 'read a web page',
            title: locale === 'zh' ? '网页读取失败' : 'Web page read failed',
            detail: locale === 'zh' ? '该候选页面未能成功读取。' : 'Could not read the candidate page.',
          });
        }
        throw error;
      } finally {
        if (!signal.aborted) stage(role === 'router' ? 'routing' : 'structure');
      }
    };
    const readWebImage = (role: ReaderRole) => !canReadWeb ? undefined : async (raw: string, focus: string, pageUrl?: string, readSignal?: AbortSignal) => {
      const url = authorizeWebUrl(raw);
      const page = pageUrl && authorizeWebUrl(pageUrl);
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      const direct = Boolean(request.nativeRouter && role === 'router');
      stage('image');
      if (direct) {
        emitDirectResearch('start:image', {
          kind: 'tool',
          toolAction: 'read an image',
          title: locale === 'zh' ? '识别谱图内容' : 'Inspecting score image',
          detail: locale === 'zh' ? '正在查看候选图片中的记谱与细节。' : 'Inspecting the candidate image for notation and details.',
        });
      }
      const started = performance.now();
      const key = JSON.stringify([url, focus, page]);
      try {
        const observation = await readOnce(webImageCache, key, () => readWithEvidence(
          url,
          'image',
          () => request.codexResearch?.image(url, focus, page, allowedWebUrls, effective)
            ?? env.web!.image({ url, focus, page, allowedUrls: allowedWebUrls }, effective),
          effective,
        ));
        effective.throwIfAborted();
        const source = (page && readSourceUrls.get(page)) || { url, title: url.slice(0, 500) };
        readSourceUrls.set(url, source);
        if (!publicImageReadings.some(item => item.url === url && item.focus === focus && item.page === page)) {
          publicImageReadings.push({ url, page, focus, observation });
        }
        const durationMs = Math.round(performance.now() - started);
        trace?.({ from: role, label: '读取网页图片', data: { url, page, focus, observation }, durationMs });
        if (direct) {
          const sources = webSourcesOf({ sources: [source] });
          const safeImages = webImagesOf({ images: [{ url }] });
          emitDirectResearch('milestone:image_done', {
            kind: 'tool',
            toolAction: 'read an image',
            title: locale === 'zh' ? '已完成图片识别' : 'Finished image inspection',
            detail: locale === 'zh' ? '已取得图片核验结果。' : 'Image inspection completed.',
            ...(sources.length && { sources }),
            ...(safeImages.length && { images: safeImages }),
            durationMs,
          });
        } else {
          report({ kind: 'tool', facts: { action: 'read an image', focus, observation: observation.slice(0, 1200),
            sources: [source], images: [{ url }] } });
        }
        return JSON.stringify({ url, ...(page && { page }), observation });
      } catch (error) {
        if (direct && !signal.aborted) {
          emitDirectResearch('failed:image', {
            kind: 'tool',
            toolAction: 'read an image',
            title: locale === 'zh' ? '图片识别失败' : 'Image inspection failed',
            detail: locale === 'zh' ? '本次图片读取未能完成。' : 'Could not complete the image inspection.',
          });
        }
        throw error;
      } finally {
        if (!signal.aborted) stage(role === 'router' ? 'routing' : 'structure');
      }
    };
    // What a vision model saw in the images, read by Router for a focus.
    const earlierReadings = earlierImageReadings(history);
    const imageReadings: ImageReading[] = [];
    const imageCache = new Map<string, Promise<Awaited<ReturnType<typeof describeImages>>>>();
    const lookAtImages = async (focus: string, chosen: NumberedImage[], by: ReaderRole, readSignal?: AbortSignal) => {
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      const direct = Boolean(request.nativeRouter && by === 'router');
      stage('image');
      if (direct) {
        emitDirectResearch('start:image', {
          kind: 'tool',
          toolAction: 'inspect images',
          title: locale === 'zh' ? '识别图片内容' : 'Inspecting attached images',
          detail: locale === 'zh' ? '正在查看附件图片中的细节。' : 'Inspecting the attached images.',
        });
      }
      const started = performance.now();
      try {
        const key = JSON.stringify([focus, chosen.map(image => image.number)]);
        const { observation, missing } = await readOnce(imageCache, key,
          () => describeImages(chosen.map(image => image.attachment), focus, effective));
        effective.throwIfAborted();
        if (!observation) throw new Error(locale === 'zh' ? '图片已过期或无法找到。' : 'The images have expired or could not be found.');
        const reading = { focus, images: chosen.map(image => image.attachment.id), observation };
        if (!imageReadings.some(prior => prior.focus === focus && JSON.stringify(prior.images) === JSON.stringify(reading.images))) {
          imageReadings.push(reading);
          request.onFindings?.({ imageReadings: [...imageReadings].slice(-12) });
        }
        const durationMs = Math.round(performance.now() - started);
        trace?.({ from: by, label: by === 'router' ? '识别图片' : '自动识别图片', data: { ...reading, missing },
          durationMs });
        if (direct) {
          emitDirectResearch('milestone:image_done', {
            kind: 'tool',
            toolAction: 'inspect images',
            title: locale === 'zh' ? '已完成图片识别' : 'Finished image inspection',
            detail: locale === 'zh' ? '已取得图片核验结果。' : 'Image inspection completed.',
            durationMs,
          });
        } else {
          report({ kind: 'tool', facts: { action: 'inspect images', focus, imageCount: chosen.length,
            observation: observation.slice(0, 1200) } });
        }
        return missing
          ? `${observation}\n\n(${missing} of the images have expired or could not be found.)`
          : observation;
      } catch (error) {
        if (direct && !signal.aborted) {
          emitDirectResearch('failed:image', {
            kind: 'tool',
            toolAction: 'inspect images',
            title: locale === 'zh' ? '图片识别失败' : 'Image inspection failed',
            detail: locale === 'zh' ? '本次图片读取未能完成。' : 'Could not complete the image inspection.',
          });
        }
        effective.throwIfAborted();
        trace?.({ from: by, label: '识别图片失败', failed: true, data: { focus, error: String(error) } });
        throw error;
      } finally {
        if (!signal.aborted) stage(by === 'router' ? 'routing' : 'structure');
      }
    };
    const readImage = (role: ReaderRole) => conversationImages.length ? async (focus: string, numbers?: number[], readSignal?: AbortSignal) => {
      const chosen = numbers
        ? conversationImages.filter(image => numbers.includes(image.number))
        : conversationImages.filter(image => image.from === 'this message');
      const unknown = numbers?.filter(n => !conversationImages.some(image => image.number === n)) ?? [];
      if (unknown.length) throw new Error(`No image ${unknown.map(n => `#${n}`).join(', ')}; the images are ${conversationImages.map(image => `#${image.number}`).join(', ')}`);
      if (!chosen.length) throw new Error('This message has no images; pass numbers from session.images');
      const reading = await lookAtImages(focus, chosen, role, readSignal);
      return role === 'router' && reading.length > ROUTER_IMAGE_READING_CHARS
        ? `${reading.slice(0, ROUTER_IMAGE_READING_CHARS)}…\n\n(The reading continues; the full reading goes to the Session Agent with the brief.)`
        : reading;
    } : undefined;
    // Each message's takes as they stand, with what this turn has read of them.
    const hummingByMessage = new Map<string, HummingAttachment>([
      ...(request.earlierHumming ?? []).map(item => [item.messageId, item.humming] as const),
      ...(humming ? [[request.ref.messageId, humming] as const] : []),
    ]);
    const takeOf = (take: NumberedTake) => hummingTakes(hummingByMessage.get(take.messageId))[take.index];
    // Takes read this turn, by number: the readings the brief carries.
    const hummingReadings = new Map<number, TranscribedHumming>();
    const hummingCache = new Map<string, Promise<TranscribedHumming>>();
    const routerHummingLimiter = request.nativeRouter ? new HummingFanoutLimiter(8, 2) : undefined;
    const readTakes = async (chosen: NumberedTake[], by: ReaderRole, readSignal?: AbortSignal) => {
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      stage('humming');
      const started = performance.now();
      try {
        const readOne = (take: NumberedTake) => readOnce(hummingCache, String(take.number), () => {
          const rawTake = takeOf(take);
          const alreadyTranscribed = isTranscribedHumming(rawTake);
          const execute = () => readHummingTake(rawTake, request.ownerKey!, effective, trace && { sink: trace, actor: by });
          return by === 'router' && routerHummingLimiter
            ? routerHummingLimiter.run(alreadyTranscribed, effective, execute)
            : execute();
        });
        const read = await Promise.all(chosen.map(readOne));
        effective.throwIfAborted();
        chosen.forEach((take, position) => {
          if (hummingReadings.has(take.number)) return;
          hummingReadings.set(take.number, read[position]);
          const updated = withTake(hummingByMessage.get(take.messageId)!, take.index, read[position]);
          hummingByMessage.set(take.messageId, updated);
          request.onHummingRead?.(take.messageId, updated);
        });
        const reports = chosen.map((take, position) => ({ take: take.number, ...buildHummingTakeReport(read[position]) }));
        trace?.({ from: by, label: '识别哼唱', data: reports, durationMs: performance.now() - started });
        report({ kind: 'tool', facts: { action: 'transcribe humming', takeCount: chosen.length,
          observation: read.map(take => summarizeHummingTake(take, 16)).join('\n\n').slice(0, 1200) } });
        // Router decides from a summary; the full transcriptions go to Session with the brief.
        if (by === 'session') return JSON.stringify({ takes: reports, guidance: HUMMING_BRIEF_GUIDANCE });
        return [
          ...chosen.map((take, position) => `take #${take.number}: ${summarizeHummingTake(read[position], ROUTER_OPENING_NOTES)}`),
          '(The full transcriptions, with note timing, rests and pitch contours, go to the Session Agent with the brief.)',
        ].join('\n');
      } catch (error) {
        effective.throwIfAborted();
        trace?.({ from: by, label: '识别哼唱失败', failed: true, data: { takes: chosen.map(take => take.number), error: String(error) } });
        throw error;
      } finally {
        if (!signal.aborted) stage(by === 'router' ? 'routing' : 'structure');
      }
    };
    const readHumming = (role: ReaderRole) => conversationTakes.length ? async (numbers?: number[], readSignal?: AbortSignal) => {
      const chosen = numbers
        ? conversationTakes.filter(take => numbers.includes(take.number))
        : conversationTakes.filter(take => take.from === 'this message');
      const unknown = numbers?.filter(n => !conversationTakes.some(take => take.number === n)) ?? [];
      if (unknown.length) throw new Error(`No take ${unknown.map(n => `#${n}`).join(', ')}; the takes are ${conversationTakes.map(take => `#${take.number}`).join(', ')}`);
      if (!chosen.length) throw new Error('This message has no hummed takes; pass numbers from session.hummingTakes');
      return readTakes(chosen, role, readSignal);
    } : undefined;
    const readCallbacks = (role: ReaderRole) => ({
      readResearch: request.codexResearch
        ? (id?: string, readSignal?: AbortSignal) => request.codexResearch!.read(id, readSignal)
        : undefined,
      readPiece: hasCode ? readCurrentPiece(role) : undefined,
      searchWeb: searchWeb(role),
      readWebPage: readWebPage(role),
      readWebImage: readWebImage(role),
      readImage: readImage(role),
      readHumming: readHumming(role),
    });
    const imageInventory = conversationImages.map(({ number, from, name }) => ({ number, from, name }));
    const hummingInventory = () => conversationTakes.map(take => ({
      number: take.number, from: take.from, durationSeconds: take.durationSeconds, read: isTranscribedHumming(takeOf(take)),
    }));
    if (!env.demo) stage('routing');
    let decision: RouterDecision & { readings?: PieceReading[] };
    try {
      decision = env.demo
        ? { kind: 'execute', task: { instruction: text, needsSynthesis: false } }
        : await routeConversation(router, routerHistory, preparedUserContent, {
          uiLanguage,
          ...(humming && isDefaultHummingInstruction(text) && { defaultHummingInstruction: true }),
          hasCode, hasHumming: Boolean(humming), lastReceipt, editTargets, entryPoint: request.entryPoint,
          ...(webAccess && { webAccess }),
          ...(earlierResearch.length && { earlierWebResearch: earlierResearch.map(summarizeResearch) }),
          ...(imageInventory.length && { images: imageInventory }),
          ...(earlierReadings.length && { earlierImageReadings: earlierReadings.map(reading => routerImageReading(reading, conversationImages)) }),
          ...(conversationTakes.length && { hummingTakes: hummingInventory() }),
        }, {
          signal, onRetry: () => onProgress?.({ kind: 'request_retry' }),
          ...readCallbacks('router'), locale,
        });
    } finally {
      decisionEnded = true;
    }

    const pieceReadings = decision.readings?.filter(reading => (PIECE_READ_TOOLS as readonly string[]).includes(reading.tool));
    const webResearch = () => [...webResearchByQuery.values()];
    const allImageReadings = () => [...earlierReadings, ...imageReadings].map(reading => routerImageReading(reading, conversationImages, 20_000));
    const readTakesInOrder = () => [...hummingReadings].sort(([a], [b]) => a - b);
    const imageFacts = () => ({
      ...(imageReadings.length && { imageReadings: imageReadings.map(reading => routerImageReading(reading, conversationImages)) }),
      ...(earlierReadings.length && { earlierImageReadings: earlierReadings.map(reading => routerImageReading(reading, conversationImages)) }),
      ...(hummingReadings.size && { hummingReadings: readTakesInOrder().map(([number, take]) => ({
        take: number, summary: summarizeHummingTake(take, ROUTER_OPENING_NOTES) })) }),
      ...(publicImageReadings.length && { publicImageReadings: publicImageReadings.map(reading => ({
        ...reading, observation: reading.observation.slice(0, ROUTER_IMAGE_READING_CHARS),
      })) }),
    });
    const briefResearch = [...earlierResearch.filter(item => !webResearchByQuery.has(item.query)), ...webResearch()];
    onProgress?.({ kind: 'route_decision', route: decision.kind, preparationMs });

    const directAudition = decision.kind === 'inspect' && decision.includeSoundCandidates && request.auditionSession;
    trace?.({ from: 'router', to: directAudition ? undefined : decision.kind === 'inspect' || decision.kind === 'execute' ? 'session' : undefined,
      label: directAudition ? '独立试听 · 检索条件' : decision.kind === 'reply' ? '形成对话草稿' : decision.kind === 'inspect' ? '委派 · 只读查询' : '委派 · 创作或改曲',
      data: { ref: request.ref, decision, demo: env.demo } });
    if (decision.kind === 'reply') {
      await finishProgress();
      let reply = keepCandidateSoundMarkers(decision.text);
      try {
        // No Session ran: state it so the persona pass cannot echo a draft
        // that claims an edit, playback or save.
        reply = await answerUser(routerHistory, preparedUserContent, {
          conversationDraft: reply, scoreChanged: false, ...(pieceReadings?.length && { pieceReadings }),
          ...(webResearchByQuery.size && { webResearch: webResearch() }),
          ...(earlierResearch.length && { earlierWebResearch: earlierResearch.map(summarizeResearch) }),
          ...imageFacts(),
          ...webAccessEvidence(),
        });
      } catch {
        signal.throwIfAborted();
        trace?.({ from: 'router', label: '角色回复生成失败，使用对话草稿', failed: true });
      }
      trace?.({ from: 'router', to: 'client', label: '发布对话回复', data: { reply } });
      return { kind: 'reply', route: 'reply', text: reply };
    }
    if (decision.kind === 'inspect') {
      stage(decision.includeSoundCandidates ? 'search' : 'analysis');
      const inspectionStarted = performance.now();
      if (decision.includeSoundCandidates && request.nativeRouter && !request.auditionSession)
        throw Error(locale === 'zh' ? '未连接 Codex Agent 的选音服务。' : 'Sound selection is unavailable for Codex Agent.');
      if (decision.includeSoundCandidates && request.auditionSession) {
        await finishProgress();
        const query = decision.audition ?? {};
        const menuIndex = history?.findLastIndex(m => m.role === 'assistant' && candidateSoundIds(m.content).length) ?? -1;
        const menu = history?.[menuIndex];
        const previousRequest = query.different && menu
          ? history?.slice(0, menuIndex).findLast(m => m.role === 'user')?.content : undefined;
        const pitches = query.useCurrentPiece ? notesIn(current.code).sort((a, b) => a - b) : [];
        const preview = await request.auditionSession({
          userRequest: text, task: decision.question, query, persona: voice.prompt ?? '',
          previous: menu ? candidateSoundIds(menu.content).slice(0, 32) : [],
          targetMidi: pitches[Math.floor(pitches.length / 2)],
          evidence: { ...imageFacts(), hasCode, previousRequest,
            ...(query.useCurrentPiece && hasCode && { editTargets }),
            ...(request.moodContext && { moodContext: request.moodContext }),
            ...(pieceReadings?.length && { pieceReadings }),
            ...(briefResearch.length && { webResearch: briefResearch.map(summarizeResearch) }) },
        });
        signal.throwIfAborted();
        const answer = previewReply(preview, locale === 'zh');
        const durationMs = performance.now() - inspectionStarted;
        onProgress?.({ kind: 'router_request', durationMs });
        stage('reply');
        onProgress?.({ kind: 'router_reply_complete', text: answer });
        trace?.({ from: 'router', to: 'client', label: '独立试听', durationMs, data: { ...preview, answer } });
        return { kind: 'reply', route: 'inspect', text: answer };
      }
      const soundCandidates = decision.includeSoundCandidates
        ? await inspectSoundCandidates(decision.question, createSampleRetriever(router, { signal, locale }), locale === 'zh')
        : undefined;
      signal.throwIfAborted();
      const aliasedCandidates = soundCandidates ? aliasSoundCandidates<(typeof soundCandidates)[number]>(soundCandidates) : undefined;
      // An inspection changes nothing: the reply may not describe the score as changed.
      const facts = { ...inspectSession(decision.question, current, previous), scoreChanged: false,
        ...(soundCandidates && { soundCandidates }),
        ...(pieceReadings?.length && { pieceReadings }),
        ...(webResearchByQuery.size && { webResearch: webResearch() }),
        ...(earlierResearch.length && { earlierWebResearch: earlierResearch.map(summarizeResearch) }),
        ...imageFacts(), ...webAccessEvidence() };
      const modelFacts = aliasedCandidates
        ? { ...facts, soundCandidates: aliasedCandidates.candidates }
        : facts;
      report({ kind: 'tool', facts: {
        action: 'inspect score versions',
        question: decision.question,
        currentEmpty: facts.current.empty,
        currentScore: facts.current.score,
        previousScore: facts.previous?.score,
      } });
      trace?.({ from: 'session', to: 'router', label: '返回作品证据', data: facts, durationMs: performance.now() - inspectionStarted });
      await finishProgress();
      const answer = await answerUser(
        routerHistory,
        preparedUserContent,
        modelFacts,
        aliasedCandidates ? { auditionSoundIds: aliasedCandidates.resolveIds } : undefined,
      );
      trace?.({ from: 'router', to: 'client', label: '根据作品证据回复', data: { answer } });
      return { kind: 'reply', route: 'inspect', text: answer };
    }

    const { task } = decision;
    const candidateId = task.sampleCandidateId;
    const resolvedCandidateId = candidateId ? resolveHistoryCandidateId(candidateId) : undefined;
    const candidate = resolvedCandidateId ? await findCandidateSound(resolvedCandidateId).catch(() => undefined) : undefined;
    signal.throwIfAborted();
    if (candidateId && !candidate) {
      return { kind: 'reply', route: 'reply', text: locale === 'zh'
        ? '这个候选音色暂时无法确认。你想用刚才提到的哪一个音色？'
        : 'I couldn’t verify that sound. Which of the earlier sounds did you want to use?' };
    }
    let plannedSampleSearch = false;
    let repairingCode = false;
    let visibleCode = current.code;
    const arrangementStage = () => visibleCode.trim() ? 'adjusting' : 'composition';
    let arrangingDetails = false;
    stage('structure');

    // A retry can retain a verified transcription after the local recording
    // was removed. Keep its original conversation take number in the brief.
    if (env.remote) for (const item of conversationTakes) {
      if (item.from !== 'this message') continue;
      const take = takeOf(item);
      if (isTranscribedHumming(take)) hummingReadings.set(item.number, take);
    }
    const briefsReadOnWeb = briefResearch.map(summarizeResearch);
    const brief = JSON.stringify({
      uiLanguage,
      userRequest: text,
      task: task.instruction,
      ...(request.executeSession && request.moodContext && { moodContext: request.moodContext }),
      ...(webAccess && { webAccess }),
      ...(request.entryPoint && { entryPoint: request.entryPoint }),
      ...(current.revisionId && { baselineRevision: current.revisionId }),
      ...(imageInventory.length && { images: imageInventory }),
      ...(conversationTakes.length && { hummingTakes: hummingInventory() }),
      ...(candidate && { selectedSound: {
        variantId: resolvedCandidateId,
        playback: candidate.playback,
        scoreVoiceSound: formatScoreVoiceSound(candidate),
        instruction: 'The user explicitly chose this exact catalog variant. Set sound= in the requested ABC/drum voice to the complete scoreVoiceSound including its index. The preview note only demonstrates the sound; keep the part’s notes unless the user asks to change them. Reuse this catalog result and do not substitute another sound.',
      } }),
      // Current IDs for editCode; the score itself comes with the task.
      ...(hasCode && {
        layers: editTargets.layers.map(({ id, label }) => ({ id, label })),
        ...(editTargets.sections.length && {
          sections: editTargets.sections.map(({ id, label, duration }) => ({ id, label, duration })),
        }),
      }),
      ...(allImageReadings().length && { imageReadings: allImageReadings() }),
      ...(publicImageReadings.length && { publicImageReadings }),
      ...(briefsReadOnWeb.length && { webResearch: briefsReadOnWeb }),
      ...(hummingReadings.size && {
        hummingReadings: { takes: readTakesInOrder().map(([take, reading]) => ({ take, ...buildHummingTakeReport(reading) })),
          guidance: HUMMING_BRIEF_GUIDANCE },
      }),
    });
    trace?.({ from: 'router', to: 'session', label: '传入实施任务与作品基线', data: { ref: request.ref, task, current } });
    progress?.setTask(task.instruction);
    const { explanation, ...result } = await (request.executeSession ?? env.executeBuiltInSession!)({
      locale,
      selectedSound: candidate,
      selectedId: resolvedCandidateId,
      readers: env.demo ? undefined : createReadTools(readCallbacks('session'), locale),
      instruction: brief,
      currentCode: current.code,
      ...(current.scoreSource && { scoreSource: current.scoreSource }),
      preparedUserContent: brief,
      preparedHistory: preparedHistory.slice(-6).map(({ role, content }) => ({
        role, content: typeof content === 'string' ? content.slice(-2000) : '',
      })),
      demoInstruction: text,
      moodContext: request.moodContext,
      signal,
      enableThinking: true,
      onProgress: event => {
        if (event.kind === 'humming_waveform') {
          // The native audio path measures the current message only. A Router
          // reading of the same take has already produced its own progress.
          const takes = conversationTakes.flatMap(take => {
            if (take.from !== 'this message' || hummingReadings.has(take.number)) return [];
            const measured = event.takes[take.index];
            if (!measured) return [];
            const { estimate, recordingSeconds } = measured;
            return [{ take: take.number, recordingSeconds, waveformEstimate: estimate && {
              startSeconds: estimate.startSeconds, openingPitches: estimate.openingMidi.map(midiToNoteName),
              lowestPitch: midiToNoteName(estimate.lowestMidi), highestPitch: midiToNoteName(estimate.highestMidi),
              uncertain: estimate.uncertain,
            } }];
          });
          if (takes.length) progress?.add({ kind: 'tool', immediate: true, facts: {
            action: 'analyzeHummingWaveform', phase: 'finished', takes,
          } });
          return;
        }
        if (event.kind === 'session_progress') {
          // Keep repair status in the indicator and still retain tool titles
          // for the completed turn. Repairs are internal, not musical edits.
          if (repairingCode && event.entry.kind !== 'tool') return;
          if (event.entry.kind === 'strategy') arrangingDetails = true;
          report(event.entry);
          return;
        }
        if (event.kind === 'code_draft') visibleCode = event.draft?.code ?? current.code;
        if (event.kind === 'iteration' && event.index > 1 && !repairingCode) {
          stage(arrangingDetails ? arrangementStage() : 'structure');
        }
        if (event.kind === 'tool_call') {
          switch (event.name) {
            case 'searchSamples':
              if (!plannedSampleSearch) {
                plannedSampleSearch = true;
                report(sampleSearchPlan(event.args.queries));
              }
              stage('search');
              break;
            case 'getScore': stage('analysis'); break;
            case 'setCode':
            case 'editCode':
            case 'writeScore':
              arrangingDetails = true;
              stage(repairingCode && visibleCode.trim() ? 'repair' : arrangementStage());
              break;
            case 'validate':
            case 'commit': stage('validation'); break;
          }
        } else if (event.kind === 'tool_result') {
          if (event.name === 'validate' || event.name === 'commit') {
            repairingCode = !event.ok;
            if (repairingCode) stage(visibleCode.trim() ? 'repair' : 'composition');
          } else if (event.name === 'searchSamples') {
            stage('analysis');
          }
        }
        onProgress?.(event);
      },
      trace,
    });
    await finishProgress();
    const sourcesUsed = [...new Map((result.sourceUrls ?? []).flatMap(url => {
      const source = readSourceUrls.get(url);
      return source ? [[source.url, source] as const] : [];
    })).values()];
    const changed = Boolean(!result.clarification && result.code && result.code !== current.code);
    const status = result.committed && changed ? 'candidate'
      : changed || ['timeout', 'iteration_limit', 'validation_failed'].includes(result.terminationReason ?? '') ? 'failed'
      : 'no_change';
    if (status !== 'candidate') onProgress?.({ kind: 'code_draft' });
    trace?.({ from: 'session', to: 'router', label: '返回实施结果与证据',
      data: { status, result, implementationNote: explanation } });
    return {
      kind: 'execute',
      created: !hasCode,
      status,
      result,
      // A new piece always gets a reply about the music; a bare "saved" receipt tells the user nothing.
      // So does a result that departs from the brief: the user hears what differs and why.
      synthesize: request.executeSession || task.needsSynthesis || Boolean(result.deviation || result.clarification) || sourcesUsed.length > 0 || !env.demo && (Boolean(humming) || !hasCode)
        ? receipt => answerUser(routerHistory, preparedUserContent, {
          ...receipt,
          task: task.instruction,
          ...(request.executeSession && explanation && { implementationNote: explanation }),
          terminationReason: result.terminationReason,
          // Session's next steps, most recommended first; Router turns them into the reply's options.
          ...(receipt.status === 'saved' && result.suggestions?.length && { suggestions: result.suggestions }),
          // Session's account of where the result departs from the brief or its initial plan.
          ...(result.deviation && { deviation: result.deviation }),
          ...(result.clarification && { clarification: result.clarification }),
          ...(webResearchByQuery.size && { webResearch: webResearch() }),
          ...imageFacts(),
          ...webAccessEvidence(),
          ...(receipt.status === 'saved' && sourcesUsed.length && { sourcesUsed }),
          ...(receipt.status === 'saved' && { evidence: inspectSession(task.instruction, { code: result.code }, current) }),
        })
        : undefined,
    };
  }
}
