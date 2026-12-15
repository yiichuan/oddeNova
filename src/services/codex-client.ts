import { withoutMusicPreviewLinks } from '../lib/music-preview-links';
import { musicStepDetail, type MusicStep } from '../lib/codex-progress';
import type { ConversationRequest, ConversationResult } from './llm';
import { t, zh } from '../lib/i18n';
import type { ChatMessage } from '../hooks/useChat';

type Progress =
  | MusicStep
  | { type: 'commentary'; text: string }
  | { type: 'started'; threadId: string; turnId: string }
  | { type: 'text'; delta: string }
  | { type: 'activity'; stage: string; kind: string; command?: string; files?: string[] }
  | { type: 'validating' };
type Candidate = { type: 'candidate'; changed: boolean; answer: string; code: string; token: string };
type Event =
  | Progress
  | Candidate
  | { type: 'error'; error: string }
  | { type: 'completed'; messageId: string; changed: boolean; turnId: string; revisionId: string | null };
type Base = { code: string; revisionId: string | null };
export type CodexResult = { routed: ConversationResult; summary?: string; undo: () => Promise<void> };
const key = (owner: string | undefined, id: string) => JSON.stringify([owner ?? 'guest', id]);
const unavailable = () =>
  zh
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
  if (reason === 'codex_unavailable' || !reason) return Error(unavailable());
  return Error(
    zh ? '本地 Codex 未能完成本轮，请重试。' : 'Local Codex could not complete this turn. Please retry.',
  );
}

async function post(route: string, body: object, signal = AbortSignal.timeout(120000)) {
  const response = await fetch('/api/local/codex/' + route, {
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

function progress(request: ConversationRequest, event: Progress) {
  const send = request.onProgress;
  if (event.type === 'text') {
    send?.({ kind: 'router_reply_delta', delta: event.delta });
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
    const title = withoutMusicPreviewLinks(event.text);
    if (title) send?.({ kind: 'router_progress', entry: { kind: 'plan', title } });
    return;
  }
  if (event.type === 'activity') {
    if (event.stage !== 'started') return;
    const action = event.command?.match(/\bnova\s+(samples|score|validate|inspect|render|analyze|listen)\b/)?.[1];
    if (action === 'listen') return; // The queue reports the actual interval.
    const starting: Record<string, string> = {
      samples: t('searchingSamples'),
      score: zh ? '正在转译乐谱' : 'Compiling score',
      validate: t('validateCode'),
      inspect: zh ? '正在检查编曲结构' : 'Inspecting arrangement',
      render: zh ? '正在渲染音频' : 'Rendering audio',
      analyze: zh ? '正在分析音频' : 'Analyzing audio',
    };
    const title = action
      ? starting[action]
      : event.kind === 'fileChange'
        ? t('arrangeMusic')
        : zh
          ? '执行工程命令'
          : 'Running a project command';
    send?.({
      kind: 'router_progress',
      entry: { kind: 'tool', title, toolAction: action === 'samples' ? 'searchSamples' : 'codex' },
    });
    return;
  }
  const labels: Record<MusicStep['action'], string> = {
    composition: zh ? '查阅作曲与编曲指南' : 'Read the composition and arrangement guide',
    strudel: zh ? '查阅 Strudel 编写指南' : 'Read the Strudel guide',
    reference: zh ? '查阅 Strudel 函数参考' : 'Checked the Strudel function reference',
    help: zh ? '查看可用的音乐工具' : 'Checked available music tools',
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
  const detail = musicStepDetail(event, zh);
  const title = labels[action];
  const toolAction =
    (
      {
        samples: 'searchSamples',
        composition: 'styleGuide',
        strudel: 'strudelDocs',
        reference: 'strudelDocs',
      } as Record<string, string>
    )[action] ?? 'nova-' + action;
  request.trace?.({ from: 'tool', label: title, data: event });
  send?.({ kind: 'router_progress', entry: { kind: 'tool', title, detail, toolAction } });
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
  if (request.images?.length || request.humming)
    throw Error(zh ? '本地 Codex 暂只支持文字。' : 'Local Codex currently supports text only.');
  const input = {
    ...ids,
    ...base,
    webTurnId: ref.turnId,
    text: [request.text, request.moodContext].filter(Boolean).join('\n\n'),
  };
  const controller = new AbortController();
  let nativeId: string | undefined;
  let streamReady = false;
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
  request.onProgress?.({ kind: 'router_stage', stage: 'composition' });
  try {
    const stream = await post(
      'turn',
      input,
      AbortSignal.any([controller.signal, AbortSignal.timeout(17 * 60_000)]),
    );
    streamReady = true;
    if (stopped) cancel();
    for await (const event of readEvents(stream)) {
      if (event.type === 'started') nativeId = event.turnId;
      if (event.type === 'error') throw localError(event.error);
      if (event.type === 'candidate') {
        if (candidate || !nativeId) throw Error(unavailable());
        candidate = { ...event, answer: withoutMusicPreviewLinks(event.answer) };
        if (stopped || !canAccept()) {
          stale = true;
          stop();
          continue;
        }
        request.onProgress?.({ kind: 'router_reply_complete', text: candidate.answer });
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
        if (!changed)
          return {
            undo,
            routed: { kind: 'reply', route: 'reply', text: answer || t('agentRouterNoChange') },
          };
        return {
          undo,
          summary: answer,
          routed: {
            kind: 'execute',
            created: !base.code.trim(),
            status: 'candidate',
            result: { code, iterations: 1, committed: true, terminationReason: 'committed' },
          },
        };
      }
      if (!stopped) progress(request, event);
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
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
