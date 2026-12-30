import type { RunDiagnostics } from './diagnostics';
import { randomUUID } from 'node:crypto';
import { bindReadDeadline, combineReadSignal, isNewReadStopped, remainingReadTimeoutMs, validateDecision } from '../../shared/codex-decision';
import type { RunInput } from '../../shared/codex-run';
import type { AuditionRequest, CodexAudition } from '../../shared/codex-audition';
import type { WebPage } from '../../shared/web-reader';
import type { LLMCaller } from '../../src/agent/loop';
import type { RouterReader } from '../../src/agent/router';
import { executionReceiptKey, formatExecutionReceipt, turnMessage } from '../../src/agent/router-presentation';
import type { SystemNoticeKey } from '../../src/lib/system-notice';
import { conductConversation, numberConversationImages, numberHummingTakes, type ConversationRequest, type ExecutionReceipt } from '../../src/services/conversation';
import { createProgress } from '../../src/services/codex-progress';
import { candidateSoundIds, formatScoreVoiceSound, keepCandidateSoundMarkers, type CandidateSound } from '../../src/lib/conversation-sounds';
import { withoutMusicPreviewLinks } from '../../src/lib/music-preview-links';
import { isTranscribedHumming } from '../../src/types/humming';
import { digest, type Research } from './research';
import { materials, type Materials } from './materials';
import type { Candidate, MusicService, RequestTurn } from './service';
import type { RunChannel } from './run-channel';

type Host = Pick<MusicService, 'wakeRouter' | 'finishHumming'> & {
  compose: MusicService['turn'];
  receiptTimeout: number;
  diagnostics?: RunDiagnostics;
  persistState?: () => Promise<void>;
};

function researchReaders(research: Research, channel: RunChannel): NonNullable<ConversationRequest['codexResearch']> {
  const remember = (id: string) => {
    if (!research.scope.refs.some(ref => ref.id === id))
      research.scope.refs.push({ id, sessionId: JSON.parse(channel.ids.sessionId)[1] });
    channel.emit({ type: 'researchRef', id });
  };
  return {
    scope: research.scope,
    read: async (id, readSignal) => {
      const effective = combineReadSignal(channel.signal, readSignal);
      effective.throwIfAborted();
      const value = await research.read(id);
      effective.throwIfAborted();
      return value;
    },
    receive(event, role) {
      if (event.type === 'research') remember(event.id);
      this.report?.(event, role);
    },
    async page(url, _allowedUrls, readSignal) {
      const effective = combineReadSignal(channel.signal, readSignal);
      effective.throwIfAborted();
      const { entry } = await research.resolve(digest('page:' + url), async () => {
        effective.throwIfAborted();
        if (isNewReadStopped(effective)) throw new DOMException('Stop new reads deadline', 'TimeoutError');
        const timeoutMs = remainingReadTimeoutMs(effective);
        if (timeoutMs !== undefined && timeoutMs <= 0) throw new DOMException('In-flight read deadline', 'TimeoutError');
        const page = await channel.assist<WebPage>(
          { kind: 'page', url },
          { signal: effective, timeoutMs, allowLateIgnore: timeoutMs !== undefined },
        );
        effective.throwIfAborted();
        return { key: '', kind: 'pages', title: (page.title || page.url).slice(0, 500), value: JSON.stringify(page) };
      });
      effective.throwIfAborted();
      remember(entry.id);
      return JSON.parse(entry.value);
    },
    async image(url, focus, page, _allowedUrls, readSignal) {
      const effective = combineReadSignal(channel.signal, readSignal);
      effective.throwIfAborted();
      const { entry } = await research.resolve(digest('image:' + JSON.stringify([url, focus, page])), async () => {
        effective.throwIfAborted();
        if (isNewReadStopped(effective)) throw new DOMException('Stop new reads deadline', 'TimeoutError');
        const timeoutMs = remainingReadTimeoutMs(effective);
        if (timeoutMs !== undefined && timeoutMs <= 0) throw new DOMException('In-flight read deadline', 'TimeoutError');
        const { image, observation } = await channel.assist<{ image?: string; observation: string }>(
          { kind: 'image', url, focus, page },
          { signal: effective, timeoutMs, allowLateIgnore: timeoutMs !== undefined },
        );
        effective.throwIfAborted();
        if (image && (image.length > 3_000_000 || !/^data:image\/(?:webp|png|jpeg|gif);base64,[a-zA-Z0-9+/=]+$/.test(image)))
          throw Error('invalid_image');
        return { key: '', kind: 'readings', title: (focus + ' · ' + url).slice(0, 500),
          value: JSON.stringify({ url, page, focus, observation }), image };
      });
      effective.throwIfAborted();
      remember(entry.id);
      return JSON.parse(entry.value).observation;
    },
  };
}

export async function conductRun(host: Host, channel: RunChannel, input: RunInput,
  adminId: string, research: Research, key?: string) {
  const { signal, record } = channel;
  const { sessionId, messageId, webTurnId, context, revisionId } = input;
  const { history, images, humming, text, current, previous, uiLanguage, entryPoint, moodContext, lastReceipt, earlierHumming } = context;
  const ref = { sessionId: JSON.parse(sessionId)[1] as string, messageId, turnId: webTurnId };
  const locale = uiLanguage === 'en' ? 'en' : 'zh';
  const runId = randomUUID();
  const sources = researchReaders(research, channel);
  let sequence = 0;
  let deepSeek = false;
  let supportsImages = true;
  let reader: RouterReader | undefined;
  const sound = (id: string) => channel.assist<CandidateSound | undefined>({ kind: 'sound', id });
  const caller = (phase: 'decision' | 'progress' | 'delivery', audition?: AuditionRequest): LLMCaller => ({
    managesRouterRequest: true,
    bindRouterReader: read => { reader = read; },
    async chatWithTools(messages, tools, onDelta, _thinking, stop) {
      const functions = tools.map(tool => tool.function);
      const cancellation = stop ? AbortSignal.any([signal, stop]) : signal;
      const payload = JSON.stringify(audition ? { phase, audition } : {
        phase, instructions: messages[0]?.content, ...(functions.length && { functions }),
        messages: phase === 'decision' ? messages.slice(1) : messages.slice(-1),
      });
      if (phase !== 'progress') host.diagnostics?.enter(phase);
      const started = performance.now();
      const pending = host.wakeRouter({
        entry: 'run',
        adminId, sessionId, webTurnId, runId, sequence: ++sequence, phase, locale, input: payload,
        research: phase === 'decision' ? research : undefined,
        onResearch: event => sources.receive(event, 'router'),
        onSession: value => { deepSeek = value; },
        onImageSupport: value => { supportsImages = value; },
        async read(tool, args, abort, timeoutMs) {
          abort.throwIfAborted();
          if (phase !== 'decision' || !reader || !functions.some(fn => fn.name === tool)) throw Error('invalid_read');
          const readSignal = bindReadDeadline(abort, timeoutMs);
          try {
            const result = await reader(tool, args, readSignal);
            readSignal.throwIfAborted();
            return { success: true, text: result };
          } catch {
            if (signal.aborted) throw signal.reason;
            return { success: false, text: locale === 'zh' ? '本次读取失败，未取得资料。' : 'This read failed. No evidence returned.' };
          }
        },
      }, cancellation, delta => { if (phase !== 'decision') onDelta?.(delta); }, key);
      const trace = host.diagnostics;
      if (trace && phase === 'progress') void pending.then(
        () => trace.progress(cancellation, started, false), () => trace.progress(cancellation, started, true));
      const body = await pending;
      cancellation.throwIfAborted();
      if (phase !== 'decision') return { content: body, toolCalls: [] };
      const decision = validateDecision(body, functions, locale === 'zh');
      if (decision.reply !== undefined) return { content: decision.reply, toolCalls: [] };
      return { content: null, toolCalls: [{ id: randomUUID(), name: decision.name, arguments: JSON.stringify(decision.arguments) }] };
    },
  });

  const request: ConversationRequest = {
    ref, text, uiLanguage: locale, current, previous, history, images, humming, earlierHumming, entryPoint, moodContext, lastReceipt,
    signal, ownerKey: 'user:' + adminId, codexResearch: sources, nativeRouter: caller,
    onProgress: event => channel.emit({ type: 'progress', event }),
    onFindings: data => channel.emit({ type: 'findings', data }),
    onHummingRead: (messageId, data) => channel.emit({ type: 'humming', messageId, data }),
    async auditionSession(task) {
      const result = await caller('delivery', task).chatWithTools([], []);
      const preview: CodexAudition = JSON.parse(result.content ?? '{}');
      const picks = await Promise.all(preview.candidates.map(async pick => {
        const item = await sound(pick.variantId).catch(() => undefined);
        return item && formatScoreVoiceSound(item) === pick.sound ? pick : undefined;
      }));
      const candidates = picks.filter(pick => pick !== undefined);
      return { ...preview, candidates, status: candidates.length ? 'ready' : picks.length ? 'unavailable' : preview.status };
    },
    async executeSession({ instruction, onProgress, readers, selectedId }) {
      const hummingReader = deepSeek && readers?.schemas.some(s => s.function.name === 'readHumming');
      const brief: { imageReadings?: { images?: number[]; observation: string }[];
        hummingReadings?: { takes: { take: number }[] } } = JSON.parse(instruction);
      const unread = deepSeek ? [] : numberHummingTakes(earlierHumming, messageId, humming).filter(take =>
        take.from === 'this message' && !brief.hummingReadings?.takes.some(t => t.take === take.number));
      const audio = unread.length > 0;
      const pictures = supportsImages && !!images?.length;
      if (!supportsImages && images?.length) {
        const covered = new Set(brief.imageReadings?.flatMap(r => r.observation.trim() ? r.images ?? [] : []));
        if (numberConversationImages(history, images).some(i => i.from === 'this message' && !covered.has(i.number)))
          throw Error('deepseek_material');
      }
      const media = audio || pictures ? await channel.assist<Materials>({
        kind: 'media', audio, audioIds: unread.map(t => t.id), images: pictures,
      }) : {};
      const menu = history?.findLast(m => m.role === 'assistant' && candidateSoundIds(m.content).length);
      const attachments = materials({ images: media.images, recordings: media.recordings, selectedId,
        choices: menu ? candidateSoundIds(menu.content).slice(0, 32) : [], web: research.scope.web });
      if (attachments.images.length !== (pictures ? images!.length : 0) || attachments.recordings.length !== unread.length)
        throw Error('invalid_media');
      const task: RequestTurn = {
        ...attachments, recordingNumbers: unread.map(t => t.number), ...channel.ids, adminId, revisionId, locale, text, code: current.code,
        sessionTitle: input.sessionTitle, sessionBrief: instruction, hummingReader, researchScope: research.scope,
        intent: current.intent, scoreSource: current.scoreSource,
      };
      const progress = createProgress({ onProgress }, task, true, false, locale === 'zh');
      let candidate: Candidate | undefined;
      const completed = await host.compose(task, event => {
        if (event.type === 'research' || event.type === 'researchStatus') return sources.receive(event, 'session');
        if (event.type === 'readHumming' || event.type === 'readMaterial') {
          if (!readers) throw Error('reader_unavailable');
          const result = event.type === 'readHumming' ? readers.read('readHumming', { takes: event.takes })
            : readers.read(event.tool, event.args);
          void result.then(value => host.finishHumming(sessionId, messageId, event.token, value, false),
            () => host.finishHumming(sessionId, messageId, event.token, 'material_unavailable', true)).catch(() => {});
          return;
        }
        if (event.type === 'hummingWaveform') {
          const takes: typeof event.takes = [];
          unread.forEach((item, i) => { takes[item.index] = event.takes[i]; });
          return progress({ ...event, takes });
        }
        progress(event);
        if (event.type === 'candidate') {
          candidate = event;
          record.token = event.token;
          record.state.phase = 'candidate';
          record.state.confirmed = false;
          record.state.candidate = {
            token: event.token,
            code: event.code,
            changed: event.changed,
            revisionId: event.changed ? 'rev-' + webTurnId : revisionId,
          };
          void host.persistState?.().catch(() => {});
          channel.emit({ type: 'candidate', token: event.token, changed: event.changed, code: event.code });
        }
      }, signal, key).finally(() => onProgress?.({ kind: 'code_draft' }));
      if (!candidate || completed.changed !== candidate.changed) throw Error('invalid_candidate');
      record.state.accepted = { nativeId: completed.turnId, revisionId: completed.revisionId, changed: completed.changed };
      record.state.phase = 'accepted';
      delete record.state.candidate;
      void host.persistState?.().catch(() => {});
      const { code, scoreSource, layerNotes, intent, suggestions, changed } = candidate;
      const explanation = keepCandidateSoundMarkers(withoutMusicPreviewLinks(candidate.answer));
      return { code, scoreSource, layerNotes, intent, suggestions, explanation, iterations: 1, committed: changed,
        terminationReason: changed ? 'committed' : 'text_reply' };
    },
  };

  const routed = await conductConversation(request, {
    demo: false, remote: true, voice: lang => input.voices[lang],
    describeImages: (items, focus, readSignal) => {
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      if (isNewReadStopped(effective)) return Promise.reject(new DOMException('Stop new reads deadline', 'TimeoutError'));
      const timeoutMs = remainingReadTimeoutMs(effective);
      if (timeoutMs !== undefined && timeoutMs <= 0) return Promise.reject(new DOMException('In-flight read deadline', 'TimeoutError'));
      return channel.assist(
        { kind: 'images', ids: items.map(item => item.id), focus },
        { signal: effective, timeoutMs, allowLateIgnore: timeoutMs !== undefined },
      );
    },
    readHummingTake: async (take, _owner, readSignal) => {
      if (isTranscribedHumming(take)) return take;
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      if (isNewReadStopped(effective)) throw new DOMException('Stop new reads deadline', 'TimeoutError');
      const timeoutMs = remainingReadTimeoutMs(effective);
      if (timeoutMs !== undefined && timeoutMs <= 0) throw new DOMException('In-flight read deadline', 'TimeoutError');
      return channel.assist(
        { kind: 'take', id: take.id },
        { signal: effective, timeoutMs, allowLateIgnore: timeoutMs !== undefined },
      );
    },
    soundingEvents: (_code, _bars, readSignal) => {
      const effective = combineReadSignal(signal, readSignal);
      effective.throwIfAborted();
      if (isNewReadStopped(effective)) return Promise.reject(new DOMException('Stop new reads deadline', 'TimeoutError'));
      const timeoutMs = remainingReadTimeoutMs(effective);
      if (timeoutMs !== undefined && timeoutMs <= 0) return Promise.reject(new DOMException('In-flight read deadline', 'TimeoutError'));
      return channel.assist(
        { kind: 'piece' },
        { signal: effective, timeoutMs, allowLateIgnore: timeoutMs !== undefined },
      );
    },
    findCandidateSound: sound,
  });
  signal.throwIfAborted();
  let answer: string;
  let systemNotice: SystemNoticeKey | undefined;
  if (routed.kind === 'reply') {
    answer = routed.text;
    systemNotice = routed.systemNotice;
  } else {
    const { synthesize, ...execution } = routed;
    const { accepted } = record.state;
    if (!accepted || !record.token) throw Error('candidate_missing');
    host.diagnostics?.enter('receipt');
    channel.applyUntil = performance.now() + host.receiptTimeout;
    channel.emit({ type: 'apply', token: record.token, nativeId: accepted.nativeId, revisionId: accepted.revisionId, execution });
    let receipt = await channel.waitForReceipt(host.receiptTimeout);
    if (!receipt && signal.aborted && channel.claimed) {
      record.state.phase = 'interrupted';
      const remaining = Math.ceil(channel.applyUntil - performance.now());
      if (remaining > 0) receipt = await channel.waitForReceipt(remaining);
    }
    channel.applyUntil = 0;
    record.state.finalReceipt = receipt;
    signal.throwIfAborted();
    if (!receipt || receipt.status === 'save_unknown' || receipt.playback === 'unknown') {
      systemNotice = receipt?.status === 'saved' ? 'codexPlaybackUnconfirmed' : 'codexCandidateUnconfirmed';
      answer = turnMessage(systemNotice, locale);
    } else if (receipt.status === 'not_applied') {
      systemNotice = 'agentRevisionStale';
      answer = turnMessage(systemNotice, locale);
    } else {
      const facts: ExecutionReceipt = { ref, status: receipt.status, revisionId: receipt.revisionId, playback: receipt.playback };
      try {
        const synthesized = await synthesize!(facts);
        if (typeof synthesized === 'string') {
          answer = synthesized;
        } else {
          answer = synthesized.text;
          systemNotice = synthesized.systemNotice;
        }
      } catch {
        signal.throwIfAborted();
        systemNotice = executionReceiptKey(routed.created, facts);
        answer = formatExecutionReceipt(routed.created, facts, locale);
      }
    }
  }
  signal.throwIfAborted();
  record.state.final = answer;
  if (systemNotice) record.state.finalSystemNotice = systemNotice;
  record.state.route = routed.kind === 'reply' ? routed.route : 'execute';
  record.state.phase = 'finished';
  delete record.state.candidate;
  await host.persistState?.().catch(() => {});
  channel.emit({
    type: 'finished',
    receipt: record.state.finalReceipt,
    text: answer,
    route: record.state.route,
    ...(systemNotice && { systemNotice }),
  });
}
