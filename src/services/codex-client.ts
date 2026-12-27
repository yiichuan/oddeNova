import type { CodexAudition } from '../../shared/codex-audition';
import { findCandidateSound, formatScoreVoiceSound } from '../lib/conversation-sounds';
import { toolProgressFacts } from '../agent/router-progress';
import { parseScore } from '../agent/parser';
import { draftOperations } from '../agent/draft-operations';
import { flushCodexRollbacks, pendingCodexRollback } from './codex-rollback';
import { cloudCodex } from '../lib/codex-mode';
import { codexMaterials, playableAnswer } from './codex-materials';
import { withoutMusicPreviewLinks } from '../lib/music-preview-links';
import { changedPartNotes, draftChanges, type HummingWaveformEvent, type CodexActivity, type MusicStep, type ScoreEvent } from '../lib/codex-progress';
import type { ConversationRequest, ConversationResult } from './llm';
import { t, zh } from '../lib/i18n';
import { sampleSearchPlan, type RouterStage, type RouterProgress } from '../agent/progress';
import type { ChatMessage } from '../hooks/useChat';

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
  | { type: 'error'; error: string }
  | { type: 'completed'; messageId: string; changed: boolean; turnId: string; revisionId: string | null };
type Base = { code: string; revisionId: string | null };
export type CodexResult = { audition?: CodexAudition; routed: ConversationResult; summary?: string; undo: () => Promise<void> };
const key = (owner: string | undefined, id: string) => JSON.stringify([owner ?? 'guest', id]);
const unavailable = () => cloudCodex
  ? (zh ? '无法连接云端 Codex Agent，请在 /console 检查配置。' : 'Cloud Codex Agent is unavailable. Check its settings at /console.')
  : zh
    ? '无法连接本机 Codex Agent，请检查 codex login 和开发服务器终端。'
    : 'Local Codex Agent is unavailable. Check codex login and the dev server terminal.';

const busy = '当前作品正在处理另一项操作';
function localError(reason: unknown) {
  if (
    typeof reason === 'string' &&
    /usage_limit_exceeded|usageLimitExceeded|hit your usage limit/i.test(reason)
  )
    return Error(
      zh
        ? '当前账号的 Codex 额度已用完，请等额度恢复后重试。'
        : 'This account has reached its Codex usage limit. Try again after the limit resets.',
    );
  if (reason === 'deepseek_admin_required') return Error(zh ? '请使用管理员账号登录后再使用 DeepSeek。' : 'Sign in as an administrator to use DeepSeek.');
  if (reason === 'deepseek_unavailable') return Error(zh ? '请检查服务端 DEEPSEEK_API_KEY。' : 'Check the server DEEPSEEK_API_KEY.');
  if (reason === 'humming_agent_changed') return Error(zh ? '哼唱接收方式已变更，请刷新后重试。' : 'Humming input has changed. Refresh and retry.');
  if (reason === 'deepseek_material') return Error(zh ? 'DeepSeek 仅 Flash 支持图片。' : 'DeepSeek images require Flash.');
  if (reason === busy) return Error(t('agentTurnChangedInAnotherTab'));
  if (typeof reason === 'string' && /编辑器版本已变化|确认标识已失效|消息已处理|回滚目标不存在或版本已变化/.test(reason))
    return Error(t('agentRevisionStale'));
  if (cloudCodex && reason === 'model_unavailable')
    return Error(zh ? '当前 Codex 模型不可用，请到 /console 重新选择。' : 'Codex model unavailable. Choose another at /console.');
  if (cloudCodex && reason === 'chatgpt_required')
    return Error(zh ? '请在 /console 连接 ChatGPT 后再创作。' : 'Connect ChatGPT at /console before composing.');
  if (cloudCodex && typeof reason === 'string' && reason !== 'codex_unavailable')
    return Error(zh ? '云端 Codex Agent 未能完成本轮，请重试。' : 'Cloud Codex Agent could not complete this turn. Please retry.');
  if (reason === 'codex_unavailable' || !reason) return Error(unavailable());
  return Error(
    zh ? '本机 Codex Agent 未能完成本轮，请重试。' : 'Local Codex Agent could not complete this turn. Please retry.',
  );
}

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
  const owner = !cloudCodex && (route === 'turn' || route === 'router') && 'sessionId' in body && typeof body.sessionId === 'string'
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
      data: { status: response.status, error: typeof error?.error === 'string' ? error.error.slice(0, 2000) : undefined } });
    throw localError(error?.error);
  }
  return response;
}

export async function* readEvents<T = Event>(response: Response) {
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson'))
    throw Error(unavailable());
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

function createProgress(request: ConversationRequest, base: Base, delegated: boolean, auditionOnly: boolean) {
  let previous = base.code;
  const arrangementStage = () => previous.trim() ? 'adjusting' : 'composition';
  let repairing = false;
  let validatedCode: string | undefined;
  let finalValidation = false;
  const reportValidation = (action: 'validate' | 'validate final draft', ok: boolean) => {
    const facts = toolProgressFacts(action, {}, { ok });
    if (facts) request.onProgress?.({ kind: 'session_progress', entry: { kind: 'tool', facts } });
  };
  let phase: RouterStage = auditionOnly ? 'search' : base.code.trim() ? 'analysis' : 'structure';
  let searches = 0;
  let mixing = false;
  let plannedSampleSearch = false;
  let scoreReadReported = false;
  let audition = 0;
  const send: NonNullable<ConversationRequest['onProgress']> = event => request.onProgress?.(event);
  // Catalog lookups can finish while the main thread is still rendering.
  let foreground: RouterStage = phase;
  let visible: RouterStage | undefined;
  const stage = (value: RouterStage) => {
    foreground = value;
    const next = value !== phase ? value : mixing ? 'mixing' : searches ? 'search' : phase;
    if (next !== visible) send({ kind: 'router_stage', stage: next });
    visible = next;
  };
  return (event: Progress | Candidate) => {
    if (event.type === 'candidate') {
      // The host emits a changed candidate only after checking the final draft.
      // Reusing an explicit validation of the same code is not another check.
      if (finalValidation && event.changed && event.code !== validatedCode) reportValidation('validate final draft', true);
      if (delegated || !event.changed || !event.layerNotes || audition) return;
      const notes = changedPartNotes(base.code, event.code, event.layerNotes);
      if (notes.length) send({ kind: 'session_progress', entry: {
        kind: 'operation', codexToolAction: 'nova-arrange', facts: { layerNotes: notes },
      } });
      return;
    }

    // Deltas have no phase and may be commentary. Publish the classified
    // message only, keeping delivery text out of the draft and repair stages.
    if (event.type === 'text') return;
    if (event.type === 'hummingWaveform') {
      send({ kind: 'humming_waveform', takes: event.takes });
      return;
    }
    if (event.type === 'form') {
      phase = 'scoring';
      const { durationMs } = event;
      const formBars = event.form.at(-1)?.to;
      const summary = event.summary || event.form.map(s => s.name).join(' → ');
      const sentences = [event.rationale, ...event.form.map(section => section.about)]
        .map(text => text?.trim()).filter((text): text is string => !!text && text !== summary);
      const detail = [...new Set(sentences)].map(text => /[.!?。！？]$/.test(text) ? text : text + (zh ? '。' : '.'))
        .join(zh ? '' : ' ');
      const entry: RouterProgress = {
        kind: 'strategy', title: t('reasoningTitle'), studio: true, showForm: event.form.length > 1,
        formBars, bpm: event.bpm, durationMs, detail: detail || summary, summary,
      };
      if (delegated) {
        const musicalDecisions = { rationale: event.rationale, form: event.form, chords: event.chords };
        request.onProgress?.({ kind: 'session_progress', entry: {
          kind: 'strategy', durationMs, facts: { summary, musicalDecisions, bpm: event.bpm, bars: formBars }, fallback: entry,
        } });
      } else send({ kind: 'router_progress', entry });
      stage(phase);
      return;
    }
    if (event.type === 'scoreRead' || event.type === 'scoreWritten') {
      const read = event.type === 'scoreRead';
      if (read && (!previous.trim() || scoreReadReported)) return;
      scoreReadReported = read;
      if (!read) {
        phase = arrangementStage();
        repairing = false;
      }
      stage(phase);
      if (read) {
        const { bpm, layers } = parseScore(previous);
        send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
          action: 'inspect score versions', currentScore: { bpm, layers: layers.map(layer => layer.name) },
        } } });
      }
      return;
    }
    if (event.type === 'draft') {
      if (event.code !== previous) scoreReadReported = false;
      phase = arrangementStage();
      stage(repairing ? 'repair' : phase);
      send({ kind: 'code_draft', draft: { code: event.code, baseline: previous || undefined, phase: repairing ? 'repair' : 'writing' } });
      if (!audition) {
        const operations = event.operations ?? draftOperations(previous, event.code);
        for (const facts of operations) send({ kind: 'session_progress', entry: { kind: 'operation', facts } });
      } else {
        const changes = draftChanges(previous, event.code, zh);
        if (changes.length) send({ kind: 'session_progress', entry: {
          kind: 'operation', codexToolAction: 'nova-review-diff', codexDetail: changes.join('\n'),
          facts: { auditionId: audition, draftChanges: changes },
        } });
      }
      previous = event.code;
      if (!previous.trim()) repairing = false;
      return;
    }
    if (event.type === 'feedback') {
      if (audition && event.auditionId === audition) send({ kind: 'session_progress', entry: {
        kind: 'operation', codexToolAction: 'nova-review-feedback',
        facts: { auditionId: audition, observation: event.observation, decision: event.decision },
      } });
      return;
    }
    if (event.type === 'validating') {
      finalValidation = true;
      stage('validation');
      return;
    }
    if (event.type === 'started') {
      stage(phase);
      return;
    }
    if (event.type === 'commentary') return;
    if (event.type === 'activity') {
      // A command can contain a whole shell script. The score and audio
      // services report actual writes and renders independently.
      // Activity metrics count all catalog calls, including guide and picker polling.
      const delta = event.stage === 'started' ? 1 : -1;
      if (event.kind === 'music mix') mixing = delta > 0;
      else if (event.kind === 'samples resolve' || event.kind === 'samples details' || event.kind === 'samples search'
        || (event.sampleSearch && !event.kind?.startsWith('samples '))) searches = Math.max(0, searches + delta);
      else return;
      stage(foreground);
      return;
    }
    const { action } = event;
    // Writes and edits are described from the draft's musical differences.
    if (action === 'score' || action === 'edit') {
      if (event.started) {
        phase = arrangementStage();
        stage(repairing ? 'repair' : phase);
      }
      return;
    }
    if (action === 'validate') {
      if (event.started) stage('validation');
      else {
        repairing = false;
        validatedCode = previous;
        stage(phase);
        reportValidation('validate', true);
      }
      return;
    }
    if (action === 'piece' || action === 'inspect') {
      stage(event.started ? 'analysis' : phase);
      if (!event.started && (event.observation?.trim() || event.ranges?.length || event.tracks !== undefined || event.view)) {
        send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
          action: 'read the piece', view: event.view, ranges: event.ranges, observation: event.observation,
          tracks: event.tracks, loopSeconds: event.seconds,
        } } });
      }
      return;
    }
    if (action === 'web' || action === 'webpage') {
      stage(event.started ? action : phase);
      if (!event.started) {
        const url = action === 'webpage' && event.purpose && /^https?:\/\//i.test(event.purpose) ? event.purpose : undefined;
        send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
          action: action === 'web' ? 'search the web' : 'read a web page', phase: 'finished', observation: event.observation,
          query: action === 'web' ? event.purpose : undefined, sources: url ? [{ url }] : undefined,
        } } });
      }
      return;
    }
    // Ignore retired events from older services.
    if (!['samples', 'style', 'listen', 'failed'].includes(action)) return;
    if (action === 'samples' && event.started) {
      if (delegated && !plannedSampleSearch) {
        plannedSampleSearch = true;
        send({ kind: 'session_progress', entry: {
          ...sampleSearchPlan(event.sampleQueries), immediate: true,
        } });
      }
      return;
    }
    if (action === 'failed' && event.failedAction === 'validate') {
      validatedCode = undefined;
      reportValidation('validate', false);
    }
    if (action === 'failed' && event.repair) {
      repairing = !!previous.trim();
      if (!repairing) phase = 'composition';
    }
    if (event.started) {
      stage(action === 'listen' ? 'preview' : 'analysis');
      return;
    }
    if (action === 'listen' && event.auditionId) phase = 'analysis';
    if (action === 'samples') {
      send({ kind: 'session_progress', entry: {
        kind: 'tool', codexToolAction: 'searchSamples',
        facts: { action: 'searchSamples', phase: 'finished', queries: event.sampleQueries, searchEvidence: event.sampleDescriptions ?? [] },
      } });
      return;
    }
    if (action === 'style') {
      send({ kind: 'session_progress', entry: { kind: 'tool', facts: {
        action: 'styleGuide', phase: 'finished', observation: event.purpose,
      } } });
      return;
    }
    stage(repairing ? 'repair' : phase);
    if (action === 'listen') {
      if (event.auditionId) audition = event.auditionId;
      send({ kind: 'session_progress', entry: {
        kind: 'tool', codexToolAction: event.auditionId ? 'nova-review-clip' : 'nova-listen',
        facts: { action: 'prepare listening excerpt', phase: 'finished', startSeconds: event.start,
          durationSeconds: event.seconds, purpose: event.purpose, auditionId: event.auditionId, replayOf: event.replayOf },
      } });
    }
  };
}

// Only a confirmed turn can skip status. The service still compares both IDs
// under its session lock, including when a resend reused the message ID.
const confirmedHeads = new Map<string, { messageId: string; turnId: string }>();

async function rewind(sessionId: string, messageId: string, latestMessageId: string, latestTurnId: string) {
  confirmedHeads.delete(sessionId);
  const response = await post('rewind', { sessionId, messageId, latestMessageId, latestTurnId });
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
  return rewindRemovedTurns(owner, id, removed, stillCurrent);
}

export async function rewindRemovedTurns(owner: string, id: string, messageIds: string[], stillCurrent = () => true) {
  const target = messageIds[0];
  if (!target) return;
  const sessionId = key(owner, id);
  const head = confirmedHeads.get(sessionId);
  if (!stillCurrent()) throw Error(t('agentRevisionStale'));
  if (head?.messageId === target) {
    return (await rewind(sessionId, target, target, head.turnId)).code;
  }
  const status = (await (await post('status', { sessionId })).json()) as {
    messageIds: string[];
    latest: { messageId: string; turnId: string } | null;
  };
  if (!status.latest) return;
  const removed = new Set(messageIds);
  const first = status.messageIds.find((mid) => removed.has(mid));
  if (!first) return;
  if (!removed.has(status.latest.messageId)) throw Error(t('agentTurnChangedInAnotherTab'));
  if (!stillCurrent()) throw Error(t('agentRevisionStale'));
  const result = await rewind(sessionId, first, status.latest.messageId, status.latest.turnId);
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
  const ids = { sessionId: key(request.ownerKey, ref.sessionId), messageId: ref.messageId };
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
    locale: zh ? 'zh' : 'en',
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
  const progress = createProgress(request, base, Boolean(sessionBrief), sessionMode === 'audition');
  if (!sessionBrief) request.onProgress?.({ kind: 'router_stage', stage: media.recordings.length ? 'humming' : media.images.length ? 'image' : 'routing' });
  try {
    const streamSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(17 * 60_000)]);
    const head = confirmedHeads.get(ids.sessionId);
    const rollback = pending && {
      messageIds: pending.messageIds,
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
        if (!reader || candidate || !event.token || !['readResearch', 'readWebPage', 'readImage'].includes(event.tool)) throw Error(unavailable());
        const reply = await reader(event.tool, event.args).then(result => ({ result }), () => ({
          failed: 'yes', result: zh ? '资料读取失败。' : 'Could not read this source.',
        }));
        signal.throwIfAborted();
        await post('humming', { ...ids, token: event.token, ...reply }, streamSignal, request.trace);
        continue;
      }
      if (event.type === 'readHumming') {
        if (!readHumming || candidate || !event.token) throw Error(unavailable());
        signal.throwIfAborted();
        const reply = await readHumming(event.takes).then(result => ({ result }), (error: unknown) => {
          // Only forward known reader errors. Provider diagnostics stay in the local trace.
          const reason = error instanceof Error ? error.message : '';
          const result = /^(No take #|This message has no hummed takes|The recording is no longer on this device)/.test(reason)
            ? reason.slice(0, 1000) : zh ? '哼唱转写失败，可以重试。' : 'Humming transcription failed. You can retry.';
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
      if (event.type === 'error') throw localError(event.error);
      if (event.type === 'candidate') {
        if (candidate || !nativeId) throw Error(unavailable());
        if (sessionMode === 'audition' && (event.changed || event.code !== base.code || !event.audition)) {
          stop();
          throw Error(unavailable());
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
          throw Error(unavailable());
        completed = true;
        const undo = async () => {
          await rewind(ids.sessionId, ids.messageId, ids.messageId, event.turnId);
        };
        const { answer, code, changed } = candidate;
        if (!canAccept() || signal.aborted) {
          await undo();
          throw Error(t('agentRevisionStale'));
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
            routed: { kind: 'reply', route: inspected ? 'inspect' : 'reply', text: answer || t('agentRouterNoChange') },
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
    throw Error(unavailable());
  } catch (error) {
    if (!completed && !stale && candidate && nativeId) {
      if (!accepted) stop();
      // An accept can reach the service even if either response gets lost.
      // Compare the native turn as a resend can reuse the same message ID.
      for (let attempt = 0; ; attempt++) {
        try {
          const { latest } = await (await post('status', { sessionId: ids.sessionId })).json();
          if (latest?.turnId === nativeId && latest.messageId === ids.messageId)
            await rewind(ids.sessionId, ids.messageId, ids.messageId, nativeId);
          break;
        } catch (recovery) {
          if (
            attempt >= 4 ||
            !(recovery instanceof Error) ||
            recovery.message !== t('agentTurnChangedInAnotherTab')
          )
            throw Error(t('agentTurnChangedInAnotherTab'));
          await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
      }
    }
    if (stale) throw Error(t('agentRevisionStale'));
    if (error instanceof TypeError) throw Error(unavailable());
    throw error;
  } finally {
    if (sessionMode !== 'audition') request.onProgress?.({ kind: 'code_draft' });
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
