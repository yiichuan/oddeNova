// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHummingInput, type HummingInstructionSender } from '../useHummingInput';
import { hummingDraft, hummingRecording } from '../../lib/__tests__/fixtures/humming';

const mocks = vi.hoisted(() => ({
  readHummingDrafts: vi.fn(), saveHummingDraft: vi.fn(),
  discardHummingDraft: vi.fn(),
  replaceHummingDraftIfPersistent: vi.fn(), startHummingRecording: vi.fn(),
  transcribeHumming: vi.fn(), understandHumming: vi.fn(),
}));
vi.mock('../../services/music-understanding', () => ({ understandHumming: mocks.understandHumming }));
vi.mock('../../lib/humming-storage', () => mocks);
vi.mock('../../lib/session-storage', () => ({ isSessionStoragePersistent: () => true }));
vi.mock('../../services/humming-recorder', () => ({ startHummingRecording: mocks.startHummingRecording }));
vi.mock('../../services/humming-transcriber', async (original) => ({
  ...await original<typeof import('../../services/humming-transcriber')>(),
  transcribeHumming: mocks.transcribeHumming,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const roots: Root[] = [];

async function renderHook() {
  let hook: ReturnType<typeof useHummingInput>;
  let sessionId: string | null = 'source';
  const onSend = vi.fn<HummingInstructionSender>(async (_text, _entry, _images, _take, submission) => {
    await submission.prepare?.();
    submission.signal?.throwIfAborted();
    submission.onAccepted?.();
    return true;
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  function Probe() {
    const value = useHummingInput({ ownerKey: 'guest', sessionId, busy: false, pauseTransport: vi.fn(), onSend });
    useEffect(() => { hook = value; });
    return null;
  }
  await act(async () => { root.render(createElement(Probe)); });
  return {
    getHook: () => hook!,
    onSend,
    async switchSession(nextSessionId: string | null) {
      sessionId = nextSessionId;
      await act(async () => { root.render(createElement(Probe)); });
    },
  };
}

function configureRecorderSession() {
  let resolveRecording: (recording: { blob: Blob; mimeType: string; durationSeconds: number }) => void = () => {};
  let rejectRecording: (error: Error) => void = () => {};
  let notifyStopping: (() => void) | undefined;
  const recording = new Promise<{ blob: Blob; mimeType: string; durationSeconds: number }>((resolve, reject) => {
    resolveRecording = resolve;
    rejectRecording = reject;
  });
  const session = {
    recording,
    stop: vi.fn(() => notifyStopping?.()),
    cancel: vi.fn(() => rejectRecording(new Error('cancelled'))),
  };
  mocks.startHummingRecording.mockImplementation((_signal, options) => {
    notifyStopping = options?.onStopping;
    return Promise.resolve(session);
  });
  return {
    session,
    finish() {
      resolveRecording({
        blob: new Blob(['new take'], { type: 'audio/webm' }),
        mimeType: 'audio/webm',
        durationSeconds: 4.5,
      });
    },
  };
}

describe('useHummingInput resets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readHummingDrafts.mockImplementation(async (_owner, sessionId, restore) => {
      const takes = sessionId === 'source' && (!restore || restore.takes.length) ? [hummingDraft()] : [];
      restore?.prepare?.(takes);
      return { takes, version: restore?.change.next ?? 'v1', missing: false };
    });
    mocks.discardHummingDraft.mockResolvedValue(undefined);
    mocks.replaceHummingDraftIfPersistent.mockResolvedValue({ persistent: true });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });
  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['rollback', 'cancel', 'switch', 'failure'])('keeps newer drafts after delayed %s', async scenario => {
    const { getHook, onSend, switchSession } = await renderHook();
    let finish!: (accepted: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    onSend.mockReturnValueOnce(pending);
    let sent!: Promise<boolean>;
    act(() => { sent = getHook().submit('same', 'text'); });
    if (scenario === 'rollback') {
      await act(async () => { await getHook().restoreAttachment(hummingRecording()); });
    }
    if (scenario === 'cancel') act(() => getHook().cancelSubmission());
    if (scenario === 'switch') {
      await switchSession('other');
      await switchSession('source');
    }
    await act(async () => {
      finish(scenario !== 'failure');
      expect(await sent).toBe(false);
    });
    expect(getHook().draft?.id).toBe(hummingDraft().id);
  });

  it('consumes the draft at acceptance and leaves a same-content rollback alone after completion', async () => {
    const { getHook, onSend } = await renderHook();
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    onSend.mockImplementationOnce(async (_t, _e, _i, _a, submission) => {
      await submission.prepare?.();
      submission.onAccepted?.();
      await delayed;
      return false;
    });
    let sent!: Promise<boolean>;
    await act(async () => { sent = getHook().submit('same', 'text'); });
    expect(getHook().draft).toBeNull();
    await act(async () => { await getHook().restoreAttachment(hummingRecording()); });
    await act(async () => {
      release();
      expect(await sent).toBe(true);
    });
    expect(getHook().draft?.id).toBe(hummingRecording().id);
  });

  it.each([true, false])('orders rollback after the acceptance race (committed: %s)', async committed => {
    const { getHook, onSend } = await renderHook();
    let next!: string;
    let settle!: () => void;
    const committing = new Promise<void>(resolve => { settle = resolve; });
    onSend.mockImplementationOnce(async (_t, _e, _i, _a, submission) => {
      next = (await submission.prepare!()).next;
      await committing;
      if (committed) submission.onAccepted?.();
      return committed;
    });
    let sent!: Promise<boolean>;
    let restored!: Promise<boolean>;
    await act(async () => { sent = getHook().submit('same', 'text'); });
    await act(async () => { restored = getHook().restoreAttachment(hummingRecording()); });
    expect(mocks.readHummingDrafts).toHaveBeenCalledOnce();
    await act(async () => {
      settle();
      expect(await sent).toBe(committed);
      expect(await restored).toBe(true);
    });
    expect(mocks.readHummingDrafts.mock.calls.at(-1)?.[2].change.expected).toBe(committed ? next : 'v1');
    expect(getHook().draft?.id).toBe(hummingRecording().id);
  });

  it('serializes identical rollback and clear and blocks recording until restored', async () => {
    const { getHook } = await renderHook();
    let finish!: () => void;
    const read = new Promise<void>(resolve => { finish = resolve; });
    mocks.readHummingDrafts.mockImplementationOnce(async () => {
      await read;
      return { takes: [hummingDraft()], version: 'v2' };
    });
    let first!: Promise<boolean>;
    await act(async () => { first = getHook().restoreAttachment(hummingRecording()); });
    expect(getHook().loaded).toBe(false);
    expect(getHook().canRecord).toBe(false);
    await act(async () => {
      const second = getHook().restoreAttachment();
      finish();
      expect(await first).toBe(false);
      expect(await second).toBe(true);
    });
    expect(getHook().draft).toBeNull();
    expect(mocks.readHummingDrafts.mock.calls.at(-1)?.[2].change.expected).toBe('v2');
  });

  it('waits for a delayed restore before reloading A after A → B → A', async () => {
    const { getHook, switchSession } = await renderHook();
    let settle!: () => void;
    const pending = new Promise<void>(resolve => { settle = resolve; });
    mocks.readHummingDrafts.mockImplementationOnce(async () => {
      await pending;
      return { takes: [], version: 'new', missing: false };
    });
    let old!: Promise<boolean>;
    await act(async () => { old = getHook().restoreAttachment(); });
    await switchSession('other');
    expect(getHook().loaded).toBe(true);
    await switchSession('source');
    expect(getHook().loaded).toBe(false);
    mocks.readHummingDrafts.mockResolvedValueOnce({ takes: [], version: 'new', missing: false });
    await act(async () => { settle(); expect(await old).toBe(false); });
    expect(getHook().loaded).toBe(true);
    expect(getHook().draft).toBeNull();
  });

  it('can record again after discarding a draft in the same session', async () => {
    const { getHook } = await renderHook();
    expect(getHook().draft).not.toBeNull();
    await act(async () => { getHook().discard(); });
    expect(getHook().draft).toBeNull();
    expect(getHook().canRecord).toBe(true);
    expect(mocks.readHummingDrafts).toHaveBeenCalledTimes(1);
  });

  it('exposes the sent text and recording while an unsaved take is saved, and restores the draft on cancel', async () => {
    const recorder = configureRecorderSession();
    mocks.saveHummingDraft
      .mockResolvedValueOnce({ persistent: false })
      .mockImplementationOnce(() => new Promise(() => {}));
    const { getHook, onSend } = await renderHook();
    act(() => getHook().discard());
    await act(async () => { getHook().startRecording(); });
    act(() => getHook().stopRecording());
    await act(async () => { recorder.finish(); });
    let submission!: Promise<boolean>;
    act(() => { submission = getHook().submit('add a bass line', 'text'); });

    expect(getHook().pendingSubmission).toMatchObject({
      text: 'add a bass line',
      takes: [{ audioUrl: 'blob:preview' }],
    });
    expect(onSend).toHaveBeenCalledOnce();

    await act(async () => {
      getHook().cancelSubmission();
      expect(await submission).toBe(false);
    });
    expect(getHook().pendingSubmission).toBeNull();
    expect(getHook().draft).not.toBeNull();
  });

  it('does not cancel an active recording for a rollback', async () => {
    const recorder = configureRecorderSession();
    const { getHook } = await renderHook();
    await act(async () => { getHook().startRecording(); });
    await act(async () => { expect(await getHook().restoreAttachment()).toBe(false); });
    expect(recorder.session.cancel).not.toHaveBeenCalled();
    expect(getHook().isRecording).toBe(true);
    await act(async () => { getHook().cancelRecording(); });
  });

  it('still displays the initial draft if rollback fails while it loads', async () => {
    const { getHook, switchSession } = await renderHook();
    await switchSession('other');
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    mocks.readHummingDrafts.mockImplementationOnce(async () => {
      await pending;
      return { takes: [hummingDraft()], version: 'original', missing: false };
    }).mockResolvedValueOnce({ takes: [], version: 'original', missing: true });
    await switchSession('source');
    expect(getHook().loaded).toBe(false);
    await act(async () => {
      const restore = getHook().restoreAttachment({ ...hummingRecording(), id: crypto.randomUUID() });
      release();
      expect(await restore).toBe(false);
    });
    expect(getHook().draft?.id).toBe(hummingDraft().id);
    expect(getHook().loaded).toBe(true);
  });

  it('sends the takes in recording order as recordings, leaving their melody for Router to read', async () => {
    const recorder = configureRecorderSession();
    mocks.saveHummingDraft.mockResolvedValue({ persistent: true });
    const { getHook, onSend } = await renderHook();
    const first = getHook().draft!;
    expect(getHook().canRecord).toBe(true);
    await act(async () => { getHook().startRecording(); });
    act(() => getHook().stopRecording());
    await act(async () => { recorder.finish(); });
    const second = getHook().draft!;
    expect(second.id).not.toBe(first.id);
    expect(getHook().earlierTakes.map(take => take.draft.id)).toEqual([first.id]);
    expect(mocks.saveHummingDraft).toHaveBeenCalledWith(second, true, undefined, expect.objectContaining({ expected: 'v1' }));

    const images = [{ id: 'img', name: 'score.jpg', path: 'owner/img.jpg', mimeType: 'image/jpeg', width: 100, height: 100, size: 100 }];
    await act(async () => { expect(await getHook().submit('', 'text', images)).toBe(true); });
    expect(mocks.transcribeHumming).not.toHaveBeenCalled();
    expect(mocks.understandHumming).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledWith('', 'text', images, {
      kind: 'humming', schemaVersion: 1, id: first.id, recordingDurationSeconds: first.durationSeconds,
      additionalTakes: [{ kind: 'humming', schemaVersion: 1, id: second.id, recordingDurationSeconds: 4.5 }],
    }, expect.objectContaining({ onAccepted: expect.any(Function) }));
    expect(getHook().earlierTakes).toEqual([]);
  });

  it('retries saving an unsaved take when the user sends the attachment', async () => {
    const recorder = configureRecorderSession();
    mocks.saveHummingDraft
      .mockResolvedValueOnce({ persistent: false })
      .mockResolvedValueOnce({ persistent: true });
    const { getHook, onSend } = await renderHook();
    act(() => getHook().discard());
    await act(async () => { getHook().startRecording(); });
    act(() => getHook().stopRecording());
    await act(async () => { recorder.finish(); });
    expect(getHook().isPersistent).toBe(false);

    await act(async () => { expect(await getHook().submit('', 'text')).toBe(true); });
    expect(mocks.saveHummingDraft).toHaveBeenCalledTimes(2);
    expect(onSend).toHaveBeenCalledOnce();
  });

  it('can record again after sending a draft in the same session', async () => {
    const { getHook, onSend } = await renderHook();
    await act(async () => { expect(await getHook().submit('', 'text')).toBe(true); });
    expect(onSend).toHaveBeenCalledOnce();
    expect(onSend.mock.calls[0][4].onAccepted).toEqual(expect.any(Function));
    expect(getHook().draft).toBeNull();
    expect(getHook().canRecord).toBe(true);
  });

  it('shows one finalizing state and replaces the original only after a durable re-record save', async () => {
    const recorder = configureRecorderSession();
    vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:original')
      .mockReturnValueOnce('blob:replacement');
    const { getHook } = await renderHook();

    await act(async () => {
      getHook().reRecord();
      await Promise.resolve();
    });
    expect(getHook().draft?.id).toBe(hummingDraft().id);
    expect(getHook().isRecording).toBe(true);
    expect(getHook().isRerecording).toBe(true);

    act(() => getHook().stopRecording());
    expect(getHook().isFinalizingRecording).toBe(true);
    expect(getHook().isRecording).toBe(false);
    await act(async () => {
      recorder.finish();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.replaceHummingDraftIfPersistent).toHaveBeenCalledOnce();
    expect(getHook().draft?.id).not.toBe(hummingDraft().id);
    expect(getHook().audioUrl).toBe('blob:replacement');
    expect(getHook().replacementCandidate).toBeNull();
    expect(getHook().isRerecording).toBe(false);
    expect(getHook().isFinalizingRecording).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:original');
  });

  it('keeps the original draft and blocks sending when a replacement cannot be saved', async () => {
    const recorder = configureRecorderSession();
    mocks.replaceHummingDraftIfPersistent.mockResolvedValueOnce({ persistent: false });
    vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:original')
      .mockReturnValueOnce('blob:candidate');
    const { getHook, onSend } = await renderHook();

    await act(async () => {
      getHook().reRecord();
      await Promise.resolve();
    });
    act(() => getHook().stopRecording());
    await act(async () => {
      recorder.finish();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getHook().draft?.id).toBe(hummingDraft().id);
    expect(getHook().audioUrl).toBe('blob:original');
    expect(getHook().replacementCandidate).not.toBeNull();
    expect(getHook().replacementAudioUrl).toBe('blob:candidate');
    await act(async () => { expect(await getHook().submit('', 'text')).toBe(false); });
    expect(onSend).not.toHaveBeenCalled();

    act(() => getHook().useOriginalRecording());
    expect(getHook().replacementCandidate).toBeNull();
    expect(getHook().audioUrl).toBe('blob:original');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:candidate');
  });

  it('restores the existing draft when re-recording cannot start', async () => {
    mocks.startHummingRecording.mockRejectedValueOnce(new Error('permission denied'));
    const { getHook } = await renderHook();

    await act(async () => {
      getHook().reRecord();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getHook().draft?.id).toBe(hummingDraft().id);
    expect(getHook().isRerecording).toBe(false);
    expect(getHook().error).toBe('rerecord_failed');
  });

  it('can retry saving the replacement and promote it only after durable success', async () => {
    const recorder = configureRecorderSession();
    mocks.replaceHummingDraftIfPersistent
      .mockResolvedValueOnce({ persistent: false })
      .mockResolvedValueOnce({ persistent: true });
    vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:original')
      .mockReturnValueOnce('blob:candidate')
      .mockReturnValueOnce('blob:saved-candidate');
    const { getHook } = await renderHook();

    await act(async () => {
      getHook().reRecord();
      await Promise.resolve();
    });
    act(() => getHook().stopRecording());
    await act(async () => {
      recorder.finish();
      await Promise.resolve();
      await Promise.resolve();
    });
    const candidateId = getHook().replacementCandidate?.id;
    expect(candidateId).toBeTruthy();

    await act(async () => { expect(await getHook().retrySaveReplacement()).toBe(true); });

    expect(getHook().draft?.id).toBe(candidateId);
    expect(getHook().audioUrl).toBe('blob:saved-candidate');
    expect(getHook().replacementCandidate).toBeNull();
    expect(getHook().isSavingReplacement).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:original');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:candidate');
  });

  it('aborts an in-flight replacement save when the conversation scope changes', async () => {
    const recorder = configureRecorderSession();
    let replacementSignal: AbortSignal | undefined;
    mocks.replaceHummingDraftIfPersistent.mockImplementation((_draft, signal) => {
      replacementSignal = signal;
      return new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve({ persistent: false }), { once: true });
      });
    });
    const { getHook, switchSession } = await renderHook();

    await act(async () => {
      getHook().reRecord();
      await Promise.resolve();
    });
    act(() => getHook().stopRecording());
    await act(async () => {
      recorder.finish();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(replacementSignal?.aborted).toBe(false);

    await switchSession('other');

    expect(replacementSignal?.aborted).toBe(true);
    expect(getHook().draft).toBeNull();
    expect(getHook().replacementCandidate).toBeNull();
  });

  it('releases a failed replacement candidate when its conversation scope changes', async () => {
    const recorder = configureRecorderSession();
    mocks.replaceHummingDraftIfPersistent.mockResolvedValueOnce({ persistent: false });
    vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:original')
      .mockReturnValueOnce('blob:candidate');
    const { getHook, switchSession } = await renderHook();

    await act(async () => {
      getHook().reRecord();
      await Promise.resolve();
    });
    act(() => getHook().stopRecording());
    await act(async () => {
      recorder.finish();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getHook().replacementCandidate).not.toBeNull();

    await switchSession('other');

    expect(getHook().replacementCandidate).toBeNull();
    expect(getHook().draft).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:original');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:candidate');
  });

  it('derives elapsed time from the clock and caps its display at the recording limit', async () => {
    configureRecorderSession();
    let tick: (() => void) | undefined;
    const originalSetInterval = window.setInterval;
    Object.defineProperty(window, 'setInterval', {
      configurable: true,
      value: (handler: TimerHandler) => {
        if (typeof handler === 'function') tick = handler as () => void;
        return 1;
      },
    });
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    try {
      const { getHook } = await renderHook();

      await act(async () => {
        getHook().reRecord();
        await Promise.resolve();
      });
      now.mockReturnValue(12_600);
      act(() => tick?.());
      expect(getHook().recordingElapsedSeconds).toBe(12);
      now.mockReturnValue(35_100);
      act(() => tick?.());
      expect(getHook().recordingElapsedSeconds).toBe(30);

      act(() => getHook().cancelRerecord());
    } finally {
      Object.defineProperty(window, 'setInterval', { configurable: true, value: originalSetInterval });
    }
  });
});
