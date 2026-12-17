import { cloudCodex } from '../lib/codex-mode';
import { codexMaterials, playableAnswer } from './codex-materials';
import { withoutMusicPreviewLinks } from '../lib/music-preview-links';
import { changedPartNotes, draftChanges, musicCommentary, musicStepDetail, type Arrangement, type MusicStep, type ScoreEvent } from '../lib/codex-progress';
import type { ConversationRequest, ConversationResult } from './llm';
import { t, zh } from '../lib/i18n';
import type { RouterStage } from '../agent/progress';
import type { ChatMessage } from '../hooks/useChat';

type Progress =
  | ScoreEvent
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'started'; threadId: string; turnId: string }
  | { type: 'text'; delta: string }
  | { type: 'activity'; stage: string; kind: string; sampleSearch?: boolean; command?: string; files?: string[] }
  | { type: 'validating' };
type Candidate = Pick<ConversationRequest['current'], 'intent' | 'scoreSource'> & {
  layerNotes?: Record<string, string>;
  suggestions?: string[];
  type: 'candidate';
  changed: boolean;
  answer: string;
  code: string;
  token: string;
};
type Event =
  | Progress
  | Candidate
  | { type: 'error'; error: string }
  | { type: 'completed'; messageId: string; changed: boolean; turnId: string; revisionId: string | null };
type Base = { code: string; revisionId: string | null };
export type CodexResult = { routed: ConversationResult; summary?: string; undo: () => Promise<void> };
const key = (owner: string | undefined, id: string) => JSON.stringify([owner ?? 'guest', id]);
const unavailable = () => cloudCodex
  ? (zh ? '云端 Codex 无法连接，请在 /console 检查 ChatGPT 登录状态。' : 'Cloud Codex is unavailable. Check your ChatGPT connection at /console.')
  : zh
    ? '本地 Codex 无法连接，请检查 codex login 和开发服务器终端。'
    : 'Local Codex is unavailable. Check codex login and the dev server terminal.';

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
  if (reason === busy) return Error(t('agentTurnChangedInAnotherTab'));
  if (typeof reason === 'string' && /编辑器版本已变化|确认标识已失效|消息已处理/.test(reason))
    return Error(t('agentRevisionStale'));
  if (cloudCodex && reason === 'chatgpt_required')
    return Error(zh ? '请在 /console 连接 ChatGPT 后再创作。' : 'Connect ChatGPT at /console before composing.');
  if (cloudCodex && typeof reason === 'string' && reason !== 'codex_unavailable')
    return Error(zh ? '云端 Codex 未能完成本轮，请重试。' : 'Cloud Codex could not complete this turn. Please retry.');
  if (reason === 'codex_unavailable' || !reason) return Error(unavailable());
  return Error(
    zh ? '本地 Codex 未能完成本轮，请重试。' : 'Local Codex could not complete this turn. Please retry.',
  );
}

async function post(route: string, body: object, signal = AbortSignal.timeout(120000)) {
  const response = cloudCodex
    ? await (await import('./cloud-codex')).cloudPost(route, body, signal)
    : await fetch('/api/local/codex/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw localError(error?.error);
  }
  return response;
}

async function* readEvents(response: Response) {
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
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as Event;
      if (done) break;
    }
    if (pending.trim()) yield JSON.parse(pending) as Event;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function createProgress(request: ConversationRequest, base: Base) {
  let previous = base.code;
  let repairing = false;
  let phase: RouterStage = base.code.trim() ? 'analysis' : 'structure';
  let searches = 0;
  let samplesReported = false;
  let arrangements: Arrangement[] = [];
  let audition = 0;
  const explained = new Set<string>();
  const stage = (value: RouterStage) => request.onProgress?.({ kind: 'router_stage', stage: value });
  return (event: Progress | Candidate) => {
    if (event.type === 'candidate') {
      if (!event.changed || !event.layerNotes || audition) return;
      const remaining = Object.fromEntries(Object.entries(event.layerNotes).filter(([name]) => !explained.has(name)));
      const notes = changedPartNotes(base.code, event.code, remaining);
      if (notes.length) request.onProgress?.({ kind: 'router_progress', entry: {
        kind: 'operation', toolAction: 'nova-arrange', title: zh ? '声部配合' : 'How the parts fit together',
        detail: notes.join('\n'), summary: notes[0],
      } });
      return;
    }
    const send = request.onProgress;
    // Deltas have no phase and may be commentary. Publish the classified
    // message only, keeping delivery text out of the draft and repair stages.
    if (event.type === 'text') return;
    if (event.type === 'form') {
      phase = 'scoring';
      const sections = event.form.map(({ name, from, to, about }) => {
        const span = from === to ? String(from) : from + '–' + to;
        return (zh ? '第 ' + span + ' 小节 · ' : 'Bars ' + span + ' · ') + name + (about ? ' · ' + about : '');
      }).join('\n');
      send?.({ kind: 'router_progress', entry: {
        kind: 'strategy', title: t('reasoningTitle'), detail: [event.rationale, sections].filter(Boolean).join('\n\n'), summary: event.summary || event.form.map(s => s.name).join(' → '),
      } });
      stage(phase);
      return;
    }
    if (event.type === 'scoreRead' || event.type === 'scoreWritten') {
      const read = event.type === 'scoreRead';
      if (read && !previous.trim()) return;
      if (!read) {
        phase = 'composition';
        arrangements = event.arrangements ?? [];
        repairing = false;
      }
      stage(phase);
      send?.({ kind: 'router_progress', entry: {
        kind: 'tool', toolAction: read ? 'inspect score versions' : 'writeScore',
        title: read ? (zh ? '读取当前编曲' : 'Read the current arrangement') : (zh ? '写入声部' : 'Wrote parts'),
      } });
      return;
    }
    if (event.type === 'draft') {
      phase = 'composition';
      stage(repairing ? 'repair' : phase);
      send?.({ kind: 'code_draft', draft: { code: event.code, baseline: previous || undefined, phase: repairing ? 'repair' : 'writing' } });
      const changes = draftChanges(previous, event.code, zh);
      const toolAction = audition ? 'nova-review-change' : 'nova-arrange';
      for (const row of arrangements) {
        row.layers.forEach(layer => explained.add(layer));
        send?.({ kind: 'router_progress', entry: {
          kind: 'operation', toolAction, title: row.title, summary: row.summary, detail: row.detail,
        } });
      }
      if (changes.length && (!arrangements.length || audition)) {
        const title = changes.length === 1 && !audition ? changes[0]
          : zh ? '查看实际改动' : 'View changes';
        send?.({ kind: 'router_progress', entry: {
          kind: 'operation', toolAction: audition ? 'nova-review-diff' : toolAction, title,
          detail: title === changes[0] ? undefined : changes.join('\n'),
        } });
      }
      arrangements = [];
      previous = event.code;
      return;
    }
    if (event.type === 'feedback') {
      if (event.auditionId === audition) send?.({ kind: 'router_progress', entry: {
        kind: 'operation', toolAction: 'nova-review-feedback', title: zh ? '听感与取舍' : 'Listening notes',
        detail: event.observation + '\n' + event.decision, summary: event.decision,
      } });
      return;
    }
    if (event.type === 'validating') {
      send?.({ kind: 'router_stage', stage: 'validation' });
      return;
    }
    if (event.type === 'started') {
      request.trace?.({ from: 'client', label: 'Codex Thread', data: event });
      return;
    }
    if (event.type === 'commentary') {
      send?.({ kind: 'router_reply_reset' });
      const title = musicCommentary(withoutMusicPreviewLinks(event.text));
      if (title) {
        send?.({ kind: 'router_progress', entry: { kind: 'plan', title } });
        if (!base.code.trim() && phase === 'structure') stage(phase);
      }
      return;
    }
    if (event.type === 'activity') {
      // A command can contain a whole shell script. The score and audio
      // services report actual writes and renders independently.
      if (event.sampleSearch) {
        if (event.stage === 'started') {
          searches++;
          if (searches === 1) stage('search');
        } else {
          searches = Math.max(0, searches - 1);
          if (!searches) stage(phase);
        }
      }
      return;
    }
    const labels: Record<MusicStep['action'], string> = {
      web: zh ? '联网搜索' : 'Web search',
      webpage: zh ? '查阅网页' : 'Read web page',
      piece: zh ? '查询作品' : 'Read the piece',
      style: zh ? '查阅风格资料' : 'Read the style guide',
      samples: zh ? '检索音色库' : 'Searched the sound library',
      score: zh ? '转译乐谱' : 'Compiled the score',
      validate: zh ? '代码校验通过' : 'Code validation passed',
      inspect: zh ? '检查编曲结构' : 'Inspected the arrangement',
      listen: zh ? '生成试听片段' : 'Rendered listening excerpt',
      render: zh ? '完成音频渲染' : 'Rendered audio',
      analyze: zh ? '分析音频电平' : 'Analyzed audio levels',
      edit: zh ? '更新乐曲草稿' : 'Updated the music draft',
      failed: zh ? '工具执行失败' : 'Tool execution failed',
    };
    const { action } = event;
    // A still-running service can send retired help and reference events.
    if (!Object.hasOwn(labels, action)) return;
    if (action === 'web' || action === 'webpage' || action === 'piece') {
      stage(event.started ? (action === 'piece' ? 'analysis' : action) : phase);
      if (!event.started) {
        const url = action === 'webpage' && event.purpose && /^https?:\/\//i.test(event.purpose) ? event.purpose : undefined;
        send?.({ kind: 'router_progress', entry: {
          kind: 'tool', title: labels[action], toolAction: action === 'web' ? 'webSearch' : action === 'webpage' ? 'readWebPage' : 'nova-inspect',
          detail: url ? undefined : event.purpose, sources: url ? [{ title: url.slice(0, 200), url }] : undefined,
        } });
      }
      return;
    }
    if (action === 'failed' && event.repair) repairing = true;
    if (action === 'validate' && !event.started) repairing = false;
    if (event.started) {
      stage(action === 'listen' ? 'preview' : action === 'render' ? 'rendering'
        : action === 'validate' ? 'validation' : 'analysis');
      return;
    }
    if (action === 'listen' && event.auditionId) phase = 'analysis';
    if (action === 'samples') {
      if (samplesReported) return;
      samplesReported = true;
    } else if (action === 'failed' || ['listen', 'render', 'inspect', 'validate'].includes(action)) {
      stage(repairing ? 'repair' : searches ? 'search' : phase);
    }
    if (action === 'failed') {
      request.trace?.({ from: 'tool', label: labels.failed, data: event });
      return;
    }
    if (action === 'listen' && event.auditionId) {
      audition = event.auditionId;
      send?.({ kind: 'router_progress', entry: {
        kind: 'tool', toolAction: 'nova-review-clip',
        title: event.replayOf ? (zh ? '复听片段' : 'Comparison excerpt') : (zh ? '试听片段' : 'Listening excerpt'),
        detail: musicStepDetail(event, zh), application: event.purpose,
      } });
      return;
    }
    const detail = musicStepDetail(event, zh);
    const title = labels[action];
    const toolAction = action === 'samples' ? 'searchSamples' : action === 'style' ? 'styleGuide' : 'nova-' + action;
    request.trace?.({ from: 'tool', label: title, data: event });
    send?.({ kind: 'router_progress', entry: { kind: 'tool', title, detail, toolAction } });
  };
}

async function rewind(sessionId: string, messageId: string, latestMessageId: string, latestTurnId: string) {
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
  const sessionId = key(owner, id);
  const status = (await (await post('status', { sessionId })).json()) as {
    messageIds: string[];
    latest: { messageId: string; turnId: string } | null;
  };
  if (!status.latest) return;
  const removed = new Set(
    messages
      .slice(index)
      .filter((m) => m.role === 'user')
      .map((m) => m.id),
  );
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
  base: Base,
  canAccept: () => boolean,
): Promise<CodexResult> {
  const { ref, signal } = request;
  const ids = { sessionId: key(request.ownerKey, ref.sessionId), messageId: ref.messageId };
  signal.throwIfAborted();
  const media = await codexMaterials(request);
  signal.throwIfAborted();
  const input = {
    ...media,
    ...ids,
    ...base,
    locale: zh ? 'zh' : 'en',
    intent: request.current?.intent,
    scoreSource: request.current?.scoreSource,
    webTurnId: ref.turnId,
    text: [request.text, request.moodContext].filter(Boolean).join('\n\n'),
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
  const progress = createProgress(request, base);
  request.onProgress?.({ kind: 'router_stage', stage: media.recordings.length ? 'humming' : media.images.length ? 'image' : 'routing' });
  try {
    const stream = await post(
      'turn',
      input,
      AbortSignal.any([controller.signal, AbortSignal.timeout(17 * 60_000)]),
    );
    streamReady = true;
    if (stopped) cancel();
    for await (const event of readEvents(stream)) {
      if (event.type === 'started') {
        nativeId = event.turnId;
        for (const [toolAction, count, title] of [
          ['readImage', media.images.length, zh ? '接收图片' : 'Received images'],
          ['readHumming', media.recordings.length, zh ? '接收哼唱' : 'Received recordings'],
        ] as const) {
          if (count) request.onProgress?.({ kind: 'router_progress', entry: { kind: 'tool', toolAction, title: title + ' × ' + count } });
        }
      }
      if (event.type === 'error') throw localError(event.error);
      if (event.type === 'candidate') {
        if (candidate || !nativeId) throw Error(unavailable());
        candidate = { ...event, answer: await playableAnswer(withoutMusicPreviewLinks(event.answer)) };
        if (stopped || !canAccept()) {
          stale = true;
          stop();
          continue;
        }
        progress(candidate);
        await post('accept', { ...ids, ...base, token: event.token });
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
        const { intent, scoreSource, layerNotes, suggestions } = candidate;
        if (!changed) {
          request.onProgress?.({ kind: 'router_stage', stage: 'reply' });
          request.onProgress?.({ kind: 'router_reply_complete', text: answer });
          return {
            undo,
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
      if (event.type === 'scoreRead' || (event.type === 'musicStep' && event.action === 'inspect')) inspected = true;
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
    request.onProgress?.({ kind: 'code_draft' });
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
