import { createProgress } from './codex-progress';
import type { CodexAudition } from '../../shared/codex-audition';
import { codexSessionId } from '../../shared/codex-files';
import { findCandidateSound, formatScoreVoiceSound } from '../lib/conversation-sounds';
import { flushCodexRollbacks, pendingCodexRollback, removedCodexTurns } from './codex-rollback';
import { cloudCodex } from '../lib/codex-mode';
import { codexMaterials, playableAnswer } from './codex-materials';
import { withoutMusicPreviewLinks } from '../lib/music-preview-links';
import { type HummingWaveformEvent, type CodexActivity, type MusicStep, type ScoreEvent } from '../lib/codex-progress';
import type { ConversationRequest, ConversationResult } from './llm';
import { isZh, t } from '../lib/i18n';
import type { ChatMessage } from '../hooks/useChat';
import {
  CodexClientError,
  CodexHttpError,
  CODEX_REASON_TO_NOTICE,
  localError,
  resolveCodexErrorReason,
  type CodexErrorReason,
} from './codex-error';

export {
  CodexClientError,
  CodexHttpError,
  CODEX_REASON_TO_NOTICE,
  localError,
  resolveCodexErrorReason,
  type CodexErrorReason,
};

type Progress =
  | HummingWaveformEvent
  | ScoreEvent
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'started'; threadId: string; turnId: string }
  | { type: 'text'; delta: string }
  | CodexActivity
  | { type: 'validating' };
type Candidate = Pick<ConversationRequest['current'], 'intent' | 'scoreSource'> & {
  audition?: CodexAudition;
  layerNotes?: Record<string, string>;
  suggestions?: string[];
  type: 'candidate';
  changed: boolean;
  answer: string;
  code: string;
  token: string;
};
type Event =
  | import('../../shared/codex-research').ResearchEvent
  | { type: 'readMaterial'; token: string; tool: string; args: Record<string, unknown> }
  | { type: 'readHumming'; token: string; takes?: number[] }
  | Progress
  | Candidate
  | { type: 'error'; error: string; code?: string }
  | { type: 'completed'; messageId: string; changed: boolean; turnId: string; revisionId: string | null };
type Base = { code: string; revisionId: string | null; revisionIds?: string[] };
export type CodexResult = { audition?: CodexAudition; routed: ConversationResult; summary?: string; undo: () => Promise<void> };
class LegacyTurn extends Error {}

// The developer timeline is independent of the condensed music progress UI.
// Never include candidate tokens, binary payloads, or shell scripts.
function recordCodexEvent(trace: NonNullable<ConversationRequest['trace']>, event: Event) {
  if (event.type === 'text' || event.type === 'readHumming') return;
  if (event.type === 'activity') {
    const { kind, stage, id, exitCode, durationMs, error } = event;
    const failed = error !== undefined || (typeof exitCode === 'number' && exitCode !== 0);
    const command = event.command?.replace(/^.*?\s-[a-z]*c\s+['"]?/, '').trim();
    const executable = command?.match(/^[a-zA-Z0-9_./-]+/)?.[0].split('/').at(-1);
    const name = executable === 'nova' ? command?.match(/^nova(?: +[a-z-]+){0,2}/)?.[0] : executable;
    const status = stage === 'started' ? '开始' : failed ? '失败' : '完成';
    trace({ from: 'tool', label: status + ' · ' + (name || kind), failed, durationMs: durationMs ?? undefined,
      data: { kind, stage, id, exitCode, error, files: event.files, command: name,
        picker: event.picker, resultChars: event.resultChars, reused: event.reused, candidates: event.candidates, adopted: event.adopted } });
    return;
  }
  if (event.type === 'error') {
    trace({ from: 'session', label: 'Codex Agent 服务失败', failed: true, data: { error: String(event.error).slice(0, 2000) } });
    return;
  }
  if (event.type === 'candidate') {
    trace({ from: 'session', label: '待确认版本', data: { changed: event.changed, answer: event.answer } });
    return;
  }
  if (event.type === 'musicStep') {
    trace({ from: 'tool', label: event.action + (event.started ? ' · 开始' : ''), failed: event.action === 'failed', data: event });
    return;
  }
  if (event.type === 'research' || event.type === 'researchStatus' || event.type === 'readMaterial') return;
  const labels = { hummingWaveform: '哼唱波形分析', started: 'Codex Agent 开始', commentary: '执行说明', form: '曲式', scoreRead: '读取乐谱',
    scoreWritten: '写入乐谱', feedback: '试听反馈', draft: '草稿更新', validating: '校验作品', completed: '服务端确认' };
  trace({ from: 'session', label: labels[event.type], data: event.type === 'draft' ? { chars: event.code.length } : event });
}

export async function post(route: string, body: object, signal = AbortSignal.timeout(120000), trace?: ConversationRequest['trace']) {
  const owner = !cloudCodex && ['turn', 'router', 'run', 'run-control', 'run-status'].includes(route) && 'sessionId' in body && typeof body.sessionId === 'string'
    ? JSON.parse(body.sessionId)[0] : undefined;
  const token = typeof owner === 'string' && owner.startsWith('user:')
    ? await (await import('./auth-service')).getAccessToken(owner.slice(5)) : null;
  const response = cloudCodex
    ? await (await import('./cloud-codex')).cloudPost(route, body, signal)
    : await fetch('/api/local/codex/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio', ...(token && { Authorization: 'Bearer ' + token }) },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    if (route === 'turn' && 'rewind' in body && response.status === 400 && error?.error === '无效字段 revisionId')
      throw new LegacyTurn();
    trace?.({ from: 'client', label: 'Codex Agent HTTP · ' + route, failed: true,
      data: { status: response.status, code: typeof error?.code === 'string' ? error.code : undefined, error: typeof error?.error === 'string' ? error.error.slice(0, 2000) : undefined } });
    throw new CodexHttpError(response.status, error?.error, error?.code);
  }
  return response;
}

export async function* readEvents<T = Event>(response: Response) {
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson'))
    throw new CodexClientError('service_unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as T;
      if (done) break;
    }
    if (pending.trim()) yield JSON.parse(pending) as T;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Only a confirmed turn can skip status. The service still compares both IDs
// under its session lock, including when a resend reused the message ID.
const confirmedHeads = new Map<string, { messageId: string; turnId: string }>();

export function forgetConfirmedHead(sessionId: string) {
  confirmedHeads.delete(sessionId);
}

async function rewind(sessionId: string, messageId: string, latestMessageId: string, latestTurnId: string, removedTurns?: string[]) {
  confirmedHeads.delete(sessionId);
  const response = await post('rewind', { sessionId, messageId, latestMessageId, latestTurnId, removedTurns });
  return (await response.json()) as { code: string };
}

export async function rewindCodex(
  owner: string,
  id: string,
  messages: ChatMessage[],
  target: string,
  stillCurrent = () => true,
) {
  const index = messages.findIndex((m) => m.id === target);
  if (index < 0) return;
  await flushCodexRollbacks(owner, id);
  const removed = messages.slice(index).filter(m => m.role === 'user').map(m => m.id);
  return rewindRemovedTurns(owner, id, removed, stillCurrent, removedCodexTurns(messages.slice(index)));
}

export async function rewindRemovedTurns(owner: string, id: string, messageIds: string[], stillCurrent = () => true, removedTurns?: string[]) {
  const target = messageIds[0];
  if (!target) return;
  const sessionId = codexSessionId(owner, id);
  const head = confirmedHeads.get(sessionId);
  if (!stillCurrent()) throw new CodexClientError('revision_stale');
  if (head?.messageId === target) {
    return (await rewind(sessionId, target, target, head.turnId, removedTurns)).code;
  }
  const status = (await (await post('status', { sessionId })).json()) as {
    messageIds: string[];
    latest: { messageId: string; turnId: string } | null;
  };
  if (!status.latest) return;
  const removed = new Set(messageIds);
  const first = status.messageIds.find((mid) => removed.has(mid));
  if (!first) return;
  if (!removed.has(status.latest.messageId)) throw new CodexClientError('updated_in_another_tab');
  if (!stillCurrent()) throw new CodexClientError('revision_stale');
  const result = await rewind(sessionId, first, status.latest.messageId, status.latest.turnId, removedTurns);
  // An earlier non-Codex or cancelled message may be the actual rollback target.
  return first === target ? result.code : undefined;
}

export async function runCodexTurn(
  request: ConversationRequest,
  base: Base & { sessionTitle?: string },
  canAccept: () => boolean,
  sessionBrief?: string,
  readHumming?: (takes?: number[]) => Promise<string>,
  sessionMode: 'compose' | 'audition' = 'compose',
  selectedId?: string,
): Promise<CodexResult> {
  const { ref, signal } = request;
  const uiLanguage = request.uiLanguage ?? (isZh() ? 'zh' : 'en');
  const isChinese = uiLanguage === 'zh';
  const ids = { sessionId: codexSessionId(request.ownerKey, ref.sessionId), messageId: ref.messageId };
  signal.throwIfAborted();
  const owner = request.ownerKey ?? 'guest';
  const [pending, media] = await Promise.all([
    pendingCodexRollback(owner, ref.sessionId, signal),
    codexMaterials(readHumming ? { ...request, humming: undefined } : request),
  ]);
  signal.throwIfAborted();
  const input = {
    ...media,
    ...(request.codexResearch && { researchScope: request.codexResearch.scope, web: request.codexResearch.scope.web }),
    ...(readHumming && { hummingReader: true }),
    sessionBrief,
    ...(sessionMode === 'audition' && { sessionMode }),
    ...(selectedId && { selectedId }),
    ...ids,
    ...base,
    sessionTitle: base.sessionTitle?.trim().slice(0, 100) || undefined,
    locale: uiLanguage,
    intent: request.current?.intent,
    scoreSource: request.current?.scoreSource,
    webTurnId: ref.turnId,
    text: sessionBrief ? request.text : [request.text, request.moodContext].filter(Boolean).join('\n\n'),
  };
  const controller = new AbortController();
  let nativeId: string | undefined;
  let streamReady = false;
  let inspected = false;
  const cancel = () => void post('cancel', { ...ids, webTurnId: ref.turnId }).catch(() => controller.abort());
  let stopped = false,
    stale = false,
    candidate: Candidate | undefined,
    accepted = false,
    completed = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    timeout = setTimeout(() => controller.abort(), 30000);
    if (streamReady) cancel();
  };
  signal.addEventListener('abort', stop, { once: true });
  const progress = createProgress(request, base, Boolean(sessionBrief), sessionMode === 'audition', isChinese);
  if (!sessionBrief) request.onProgress?.({ kind: 'router_stage', stage: media.recordings.length ? 'humming' : media.images.length ? 'image' : 'routing' });
  try {
    const streamSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(17 * 60_000)]);
    const head = confirmedHeads.get(ids.sessionId);
    const rollback = pending && {
      messageIds: pending.messageIds, removedTurns: pending.removedTurns,
      latestTurnId: head && pending.messageIds.includes(head.messageId) ? head.turnId : undefined,
      revisionId: base.revisionId,
    };
    // Nest the revision so an older sandbox rejects the request before it
    // can silently start a turn without applying the rewind.
    let stream: Response;
    try {
      stream = await post('turn', rollback ? { ...input, revisionId: undefined, rewind: rollback } : input, streamSignal, request.trace);
    } catch (error) {
      if (!(error instanceof LegacyTurn)) throw error;
      signal.throwIfAborted();
      await flushCodexRollbacks(owner, ref.sessionId);
      signal.throwIfAborted();
      stream = await post('turn', input, streamSignal, request.trace);
    }
    streamReady = true;
    if (stopped) cancel();
    for await (const event of readEvents(stream)) {
      if (event.type === 'research' || event.type === 'researchStatus') {
        request.codexResearch?.receive(event, 'session');
        continue;
      }
      if (event.type === 'readMaterial') {
        const reader = request.codexResearch?.reader;
        if (!reader || candidate || !event.token || !['readResearch', 'readWebPage', 'readImage'].includes(event.tool))
          throw new CodexClientError('service_unavailable', { uiLanguage });
        const reply = await reader(event.tool, event.args).then(result => ({ result }), () => ({
          failed: 'yes', result: t('codexMaterialUnavailable', uiLanguage),
        }));
        signal.throwIfAborted();
        await post('humming', { ...ids, token: event.token, ...reply }, streamSignal, request.trace);
        continue;
      }
      if (event.type === 'readHumming') {
        if (!readHumming || candidate || !event.token) throw new CodexClientError('service_unavailable', { uiLanguage });
        signal.throwIfAborted();
        const reply = await readHumming(event.takes).then(result => ({ result }), (error: unknown) => {
          // Only forward known reader errors. Provider diagnostics stay in the local trace.
          const reason = error instanceof Error ? error.message : '';
          const result = /^(No take #|This message has no hummed takes|The recording is no longer on this device)/.test(reason)
            ? reason.slice(0, 1000) : t('codexHummingFailed', uiLanguage);
          return { failed: 'yes', result };
        });
        signal.throwIfAborted();
        await post('humming', { ...ids, token: event.token, ...reply }, AbortSignal.any([signal, streamSignal]), request.trace);
        continue;
      }
      if (request.trace) recordCodexEvent(request.trace, event);
      if (event.type === 'started') {
        if (!nativeId && pending) {
          pending.acknowledge();
          confirmedHeads.delete(ids.sessionId);
        }
        nativeId = event.turnId;
      }
      if (event.type === 'error') throw localError(event.error, event.code, uiLanguage);
      if (event.type === 'candidate') {
        if (candidate || !nativeId) throw new CodexClientError('service_unavailable', { uiLanguage });
        if (sessionMode === 'audition' && (event.changed || event.code !== base.code || !event.audition)) {
          stop();
          throw new CodexClientError('service_unavailable', { uiLanguage });
        }
        candidate = { ...event, answer: await playableAnswer(withoutMusicPreviewLinks(event.answer)) };
        if (sessionMode === 'audition' && candidate.audition) {
          const checked = await Promise.all(candidate.audition.candidates.map(async pick => {
            const sound = await findCandidateSound(pick.variantId).catch(() => undefined);
            return sound && formatScoreVoiceSound(sound) === pick.sound ? pick : undefined;
          }));
          const candidates = checked.filter(pick => pick !== undefined);
          candidate.audition = { candidates, status: candidates.length ? 'ready'
            : checked.length ? 'unavailable' : candidate.audition.status };
        }
        if (stopped || !canAccept()) {
          stale = true;
          stop();
          continue;
        }
        progress(candidate);
        await post('accept', { ...ids, code: base.code, revisionId: base.revisionId, token: event.token }, undefined, request.trace);
        accepted = true;
        continue;
      }
      if (event.type === 'completed') {
        if (
          !candidate ||
          !accepted ||
          event.turnId !== nativeId ||
          event.messageId !== ref.messageId ||
          event.changed !== candidate.changed ||
          event.revisionId !== (event.changed ? 'rev-' + ref.turnId : base.revisionId)
        )
          throw new CodexClientError('service_unavailable', { uiLanguage });
        completed = true;
        const undo = async () => {
          await rewind(ids.sessionId, ids.messageId, ids.messageId, event.turnId, [ref.turnId]);
        };
        const { answer, code, changed } = candidate;
        if (!canAccept() || signal.aborted) {
          await undo();
          throw new CodexClientError('revision_stale', { uiLanguage });
        }
        confirmedHeads.delete(ids.sessionId);
        if (confirmedHeads.size >= 64) confirmedHeads.delete(confirmedHeads.keys().next().value!);
        confirmedHeads.set(ids.sessionId, { messageId: ids.messageId, turnId: event.turnId });
        const { intent, scoreSource, layerNotes, suggestions } = candidate;
        if (!changed) {
          if (!sessionBrief) {
            request.onProgress?.({ kind: 'router_stage', stage: 'reply' });
            request.onProgress?.({ kind: 'router_reply_complete', text: answer });
          }
          return {
            undo,
            ...(candidate.audition && { audition: candidate.audition }),
            routed: {
              kind: 'reply',
              route: inspected ? 'inspect' : 'reply',
              text: answer || t('agentRouterNoChange', uiLanguage),
              ...(!answer ? { systemNotice: 'agentRouterNoChange' as const } : {}),
            },
          };
        }
        return {
          undo,
          summary: answer,
          routed: {
            kind: 'execute',
            created: !base.code.trim(),
            status: 'candidate',
            result: { code, intent, scoreSource, layerNotes, suggestions, iterations: 1, committed: true, terminationReason: 'committed' },
          },
        };
      }
      if (event.type === 'scoreRead' || (event.type === 'musicStep' && (event.action === 'inspect' || event.action === 'piece'))) inspected = true;
      if (!stopped) progress(event);
    }
    throw new CodexClientError('service_unavailable', { uiLanguage });
  } catch (error) {
    if (!completed && !stale && candidate && nativeId) {
      if (!accepted) stop();
      // An accept can reach the service even if either response gets lost.
      // Compare the native turn as a resend can reuse the same message ID.
      for (let attempt = 0; ; attempt++) {
        try {
          const { latest } = await (await post('status', { sessionId: ids.sessionId })).json();
          if (latest?.turnId === nativeId && latest.messageId === ids.messageId)
            await rewind(ids.sessionId, ids.messageId, ids.messageId, nativeId, [ref.turnId]);
          break;
        } catch (recovery) {
          if (
            attempt >= 4 ||
            !(recovery instanceof CodexClientError) ||
            recovery.reason !== 'busy'
          )
            throw new CodexClientError('updated_in_another_tab', { uiLanguage });
          await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
      }
    }
    if (stale) throw new CodexClientError('revision_stale', { uiLanguage });
    if (error instanceof TypeError) throw new CodexClientError('service_unavailable', { uiLanguage });
    throw error;
  } finally {
    if (sessionMode !== 'audition') request.onProgress?.({ kind: 'code_draft' });
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
