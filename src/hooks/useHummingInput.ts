import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Submission } from '../lib/turn-storage';
import type { ImageAttachment } from '../lib/image-types';
import type { AgentEntryPoint } from '../lib/analytics';
import {
  readHummingDrafts,
  type DraftChange,
  type SessionRollback,
  discardHummingDraft,
  replaceHummingDraftIfPersistent,
  saveHummingDraft,
} from '../lib/humming-storage';
import { hummingTakes, projectHummingAttachment } from '../lib/humming-transfer';
import { isSessionStoragePersistent } from '../lib/session-storage';
import { startHummingRecording, type HummingRecorderSession } from '../services/humming-recorder';
import {
  HUMMING_RECORDING_LIMIT_SECONDS,
  HUMMING_MAX_TAKES,
  HUMMING_SCHEMA_VERSION,
  type HummingAttachment,
  type LocalHummingDraft,
} from '../types/humming';

export type HummingInstructionSender = (
  text: string,
  entryPoint: Extract<AgentEntryPoint, 'text' | 'suggestion'>,
  images: ImageAttachment[] | undefined,
  attachment: HummingAttachment,
  submission: Submission,
) => boolean | Promise<boolean>;

export interface PendingHummingSubmission {
  id: string;
  text: string;
  timestamp: number;
  images?: ImageAttachment[];
  takes: { id: string; durationSeconds: number; audioUrl: string | null }[];
}

export interface HummingInputController {
  draft: LocalHummingDraft | null;
  earlierTakes: DraftTake[];
  audioUrl: string | null;
  isPersistent: boolean;
  isStarting: boolean;
  isRecording: boolean;
  recordingStream: MediaStream | null;
  recordingElapsedSeconds: number;
  isFinalizingRecording: boolean;
  isRerecording: boolean;
  isSubmitting: boolean;
  pendingSubmission?: PendingHummingSubmission | null;
  isSavingDraft: boolean;
  isSavingReplacement: boolean;
  error: string | null;
  replacementCandidate: LocalHummingDraft | null;
  replacementAudioUrl: string | null;
  canRecord: boolean;
  startRecording(): void;
  cancelRecording(): void;
  stopRecording(): void;
  reRecord(): void;
  cancelRerecord(): void;
  retrySaveReplacement(): Promise<boolean>;
  useOriginalRecording(): void;
  retrySave(): Promise<boolean>;
  discard(id?: string): void;
  cancelSubmission(): void;
  loaded?: boolean;
  draftVersion?: { current: AbortController };
  restoreAttachment(attachment?: HummingAttachment, rollback?: SessionRollback): Promise<boolean>;
  submit(
    text: string,
    entryPoint: Extract<AgentEntryPoint, 'text' | 'suggestion'>,
    images?: ImageAttachment[],
    onAccepted?: () => void,
  ): Promise<boolean>;
}

interface DraftTake {
  draft: LocalHummingDraft;
  audioUrl: string;
  isPersistent: boolean;
}

interface HummingInputState {
  scopeKey: string;
  loaded: boolean;
  draft: LocalHummingDraft | null;
  earlierTakes: DraftTake[];
  audioUrl: string | null;
  isPersistent: boolean;
  isStarting: boolean;
  isRecording: boolean;
  recordingElapsedSeconds: number;
  isFinalizingRecording: boolean;
  isRerecording: boolean;
  isSubmitting: boolean;
  pendingSubmission: PendingHummingSubmission | null;
  isSavingDraft: boolean;
  isSavingReplacement: boolean;
  error: string | null;
  replacementCandidate: LocalHummingDraft | null;
  replacementAudioUrl: string | null;
}

function emptyState(scopeKey: string, loaded = false): HummingInputState {
  return {
    scopeKey,
    loaded,
    draft: null,
    earlierTakes: [],
    audioUrl: null,
    isPersistent: true,
    isStarting: false,
    isRecording: false,
    recordingElapsedSeconds: 0,
    isFinalizingRecording: false,
    isRerecording: false,
    isSubmitting: false,
    pendingSubmission: null,
    isSavingDraft: false,
    isSavingReplacement: false,
    error: null,
    replacementCandidate: null,
    replacementAudioUrl: null,
  };
}

function errorCode(error: unknown): string {
  return error instanceof Error ? error.message : 'transcription_failed';
}

interface UseHummingInputOptions {
  ownerKey: string;
  sessionId: string | null;
  busy: boolean;
  pauseTransport: () => void;
  onSend: HummingInstructionSender;
}

export function advanceDraft(version: { current: AbortController }) {
  version.current.abort();
  version.current = new AbortController();
  return version.current.signal;
}

export function useHummingInput({
  ownerKey,
  sessionId,
  busy,
  pauseTransport,
  onSend,
}: UseHummingInputOptions): HummingInputController {
  const scopeKey = ownerKey + '\u0000' + (sessionId ?? '');
  const [state, setState] = useState<HummingInputState>(() => emptyState(scopeKey, !sessionId));
  // A → B → A must read A after any pending mutation on its old mount.
  // The version belongs to a mount, so a late callback cannot borrow a newer
  // mount's generation. Only the in-flight queue is shared across mounts.
  const [queues] = useState(() => new Map<string, Promise<void>>());
  const cursor = useMemo(() => {
    let version: string | null = null;
    return {
      scopeKey,
      enqueue<T>(work: (change: DraftChange) => Promise<T>) {
        const tail = queues.get(scopeKey) ?? Promise.resolve();
        const task = tail.then(() => work({ expected: version, next: crypto.randomUUID() }));
        const settled = task.then(() => {}, () => {});
        queues.set(scopeKey, settled);
        void settled.then(() => {
          if (queues.get(scopeKey) === settled) queues.delete(scopeKey);
        });
        return task;
      },
      advance(next: string | null) { version = next; },
    };
  }, [queues, scopeKey]);
  const scopeRef = useRef(scopeKey);
  const draftVersion = useRef(new AbortController());
  useLayoutEffect(() => () => { advanceDraft(draftVersion); }, [scopeKey]);
  const recorderRef = useRef<{
    scopeKey: string;
    session: HummingRecorderSession;
    mode: 'new' | 'replace';
    generation: number;
  } | null>(null);
  const permissionControllerRef = useRef<{
    scopeKey: string;
    controller: AbortController;
    mode: 'new' | 'replace';
    generation: number;
  } | null>(null);
  const submissionRef = useRef<{ scopeKey: string; controller: AbortController } | null>(null);
  const replacementSaveControllerRef = useRef<{ scopeKey: string; controller: AbortController } | null>(null);
  const submissionGenerationRef = useRef(0);
  const recordingGenerationRef = useRef(0);
  const cancelledRecordingGenerationsRef = useRef(new Set<number>());
  const recordingTimerRef = useRef<{ scopeKey: string; id: number } | null>(null);
  const recordingStartedAtRef = useRef<{ scopeKey: string; time: number } | null>(null);

  scopeRef.current = scopeKey;
  const visibleState = state.scopeKey === scopeKey ? state : emptyState(scopeKey, !sessionId);
  const setForScope = useCallback((targetScope: string, update: (current: HummingInputState) => HummingInputState) => {
    setState((current) => current.scopeKey === targetScope ? update(current) : current);
  }, []);
  const clearRecordingTimer = useCallback((targetScope?: string) => {
    const timer = recordingTimerRef.current;
    if (timer && (!targetScope || timer.scopeKey === targetScope)) {
      window.clearInterval(timer.id);
      recordingTimerRef.current = null;
    }
    if (!targetScope || recordingStartedAtRef.current?.scopeKey === targetScope) {
      recordingStartedAtRef.current = null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const initialGeneration = recordingGenerationRef.current;
    const cancelledRecordingGenerations = cancelledRecordingGenerationsRef.current;
    if (sessionId) {
      void cursor.enqueue(async () => {
        const snapshot = await readHummingDrafts(ownerKey, sessionId);
        cursor.advance(snapshot.version);
        return snapshot;
      }).then(({ takes, missing }) => {
        if (!active || initialGeneration !== recordingGenerationRef.current) return;
        const earlier = [...takes];
        const draft = earlier.pop() ?? null;
        const audioUrl = draft ? URL.createObjectURL(draft.blob) : null;
        setState((current) => {
          if (
            current.scopeKey === scopeKey
            && (current.draft || current.replacementCandidate || current.isStarting || current.isRecording || current.isSubmitting)
          ) {
            if (audioUrl) URL.revokeObjectURL(audioUrl);
            return { ...current, loaded: true };
          }
          if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
          return {
            ...emptyState(scopeKey),
            loaded: true,
            error: missing ? 'recording_unavailable' : null,
            draft,
            earlierTakes: earlier.map(take => ({
              draft: take, audioUrl: URL.createObjectURL(take.blob), isPersistent: isSessionStoragePersistent(),
            })),
            audioUrl,
            isPersistent: isSessionStoragePersistent(),
          };
        });
      }).catch(() => {
        if (active && initialGeneration === recordingGenerationRef.current) {
          setState((current) => current.scopeKey === scopeKey
            ? { ...current, loaded: true, error: 'draft_load_failed' }
            : current);
        }
      });
    }

    return () => {
      active = false;
      clearRecordingTimer(scopeKey);
      recordingGenerationRef.current += 1;
      if (permissionControllerRef.current?.scopeKey === scopeKey) {
        permissionControllerRef.current.controller.abort();
        permissionControllerRef.current = null;
      }
      if (recorderRef.current?.scopeKey === scopeKey) {
        const activeRecorder = recorderRef.current;
        if (activeRecorder.mode === 'replace') {
          cancelledRecordingGenerations.add(activeRecorder.generation);
          activeRecorder.session.cancel();
        } else {
          activeRecorder.session.stop();
        }
        recorderRef.current = null;
      }
      if (submissionRef.current?.scopeKey === scopeKey) {
        submissionRef.current.controller.abort();
        submissionRef.current = null;
        submissionGenerationRef.current += 1;
      }
      if (replacementSaveControllerRef.current?.scopeKey === scopeKey) {
        replacementSaveControllerRef.current.controller.abort();
        replacementSaveControllerRef.current = null;
      }
      setState((current) => {
        if (current.scopeKey !== scopeKey) return current;
        if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
        for (const take of current.earlierTakes) URL.revokeObjectURL(take.audioUrl);
        if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
        return emptyState(scopeKey, !sessionId);
      });
    };
  }, [clearRecordingTimer, cursor, ownerKey, scopeKey, sessionId]);

  const save = useCallback((draft: LocalHummingDraft, signal?: AbortSignal, replace = false) =>
    cursor.enqueue(async change => {
      const result = replace
        ? await replaceHummingDraftIfPersistent(draft, signal, change)
        : await saveHummingDraft(draft, true, signal, change);
      if (result.persistent || (!replace && !isSessionStoragePersistent())) cursor.advance(change.next);
      return result;
    }), [cursor]);

  const beginRecording = useCallback((mode: 'new' | 'replace') => {
    const replacing = mode === 'replace';
    if (
      !sessionId
      || busy
      || !visibleState.loaded
      || visibleState.replacementCandidate
      || (replacing ? !visibleState.draft
        : visibleState.earlierTakes.length + Number(Boolean(visibleState.draft)) >= HUMMING_MAX_TAKES)
      || visibleState.isStarting
      || visibleState.isRecording
      || visibleState.isFinalizingRecording
      || visibleState.isSubmitting
      || visibleState.isSavingDraft
      || visibleState.isSavingReplacement
    ) return;

    advanceDraft(draftVersion);
    pauseTransport();
    clearRecordingTimer(scopeKey);
    const controller = new AbortController();
    const generation = ++recordingGenerationRef.current;
    permissionControllerRef.current = { scopeKey, controller, mode, generation };
    setForScope(scopeKey, (current) => ({
      ...current,
      isStarting: true,
      isRecording: false,
      isFinalizingRecording: false,
      isRerecording: replacing,
      recordingElapsedSeconds: 0,
      error: null,
    }));

    void startHummingRecording(controller.signal, {
      onStopping() {
        const startedAt = recordingStartedAtRef.current;
        const elapsed = startedAt?.scopeKey === scopeKey
          ? Math.min(HUMMING_RECORDING_LIMIT_SECONDS, Math.floor((performance.now() - startedAt.time) / 1000))
          : 0;
        clearRecordingTimer(scopeKey);
        if (recordingGenerationRef.current !== generation) return;
        setForScope(scopeKey, (current) => ({
          ...current,
          isRecording: false,
          isFinalizingRecording: true,
          recordingElapsedSeconds: elapsed,
        }));
      },
    }).then((session) => {
      if (permissionControllerRef.current?.controller === controller) permissionControllerRef.current = null;
      if (scopeRef.current !== scopeKey || controller.signal.aborted || recordingGenerationRef.current !== generation) {
        void session.recording.catch(() => {});
        session.cancel();
        return;
      }
      recorderRef.current = { scopeKey, session, mode, generation };
      recordingStartedAtRef.current = { scopeKey, time: performance.now() };
      setForScope(scopeKey, (current) => ({
        ...current,
        isStarting: false,
        isRecording: true,
        isFinalizingRecording: false,
        recordingElapsedSeconds: 0,
        error: null,
      }));
      const timerId = window.setInterval(() => {
        const startedAt = recordingStartedAtRef.current;
        if (!startedAt || startedAt.scopeKey !== scopeKey || recordingGenerationRef.current !== generation) return;
        const elapsed = Math.min(
          HUMMING_RECORDING_LIMIT_SECONDS,
          Math.floor((performance.now() - startedAt.time) / 1000),
        );
        setForScope(scopeKey, (current) => ({ ...current, recordingElapsedSeconds: elapsed }));
      }, 250);
      recordingTimerRef.current = { scopeKey, id: timerId };

      void session.recording.then(async (recording) => {
        if (recorderRef.current?.session === session) recorderRef.current = null;
        clearRecordingTimer(scopeKey);
        if (cancelledRecordingGenerationsRef.current.delete(generation)) return;
        const stillCurrent = scopeRef.current === scopeKey && recordingGenerationRef.current === generation;
        if (replacing && !stillCurrent) return;
        if (!stillCurrent && scopeRef.current === scopeKey) return;
        const draft: LocalHummingDraft = {
          ownerKey,
          sessionId,
          id: crypto.randomUUID(),
          blob: recording.blob,
          mimeType: recording.mimeType,
          durationSeconds: recording.durationSeconds,
          createdAt: Date.now(),
        };

        if (replacing) {
          let persistent = false;
          const replacementSaveController = new AbortController();
          replacementSaveControllerRef.current = {
            scopeKey,
            controller: replacementSaveController,
          };
          try {
            persistent = (await save(draft, replacementSaveController.signal, true)).persistent;
          } catch {
            persistent = false;
          } finally {
            if (replacementSaveControllerRef.current?.controller === replacementSaveController) {
              replacementSaveControllerRef.current = null;
            }
          }
          if (scopeRef.current !== scopeKey || recordingGenerationRef.current !== generation) return;
          const audioUrl = URL.createObjectURL(draft.blob);
          setForScope(scopeKey, (current) => {
            if (!persistent) {
              if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
              return {
                ...current,
                replacementCandidate: draft,
                replacementAudioUrl: audioUrl,
                isStarting: false,
                isRecording: false,
                isFinalizingRecording: false,
                isRerecording: false,
                recordingElapsedSeconds: 0,
                error: 'replacement_storage_unavailable',
              };
            }
            if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
            if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
            return {
              ...current,
              draft,
              audioUrl,
              isPersistent: true,
              replacementCandidate: null,
              replacementAudioUrl: null,
              isStarting: false,
              isRecording: false,
              isFinalizingRecording: false,
              isRerecording: false,
              recordingElapsedSeconds: 0,
              error: null,
            };
          });
          return;
        }

        let persistent = false;
        try {
          const saved = await save(draft);
          persistent = saved.persistent;
        } catch {
          persistent = false;
        }
        if (!stillCurrent || scopeRef.current !== scopeKey || recordingGenerationRef.current !== generation) return;
        const audioUrl = URL.createObjectURL(draft.blob);
        setForScope(scopeKey, (current) => {
          return {
            ...current,
            earlierTakes: current.draft && current.audioUrl
              ? [...current.earlierTakes, { draft: current.draft, audioUrl: current.audioUrl, isPersistent: current.isPersistent }]
              : current.earlierTakes,
            draft,
            audioUrl,
            isPersistent: persistent,
            isStarting: false,
            isRecording: false,
            isFinalizingRecording: false,
            isRerecording: false,
            recordingElapsedSeconds: 0,
            error: null,
          };
        });
      }).catch((error: unknown) => {
        if (recorderRef.current?.session === session) recorderRef.current = null;
        clearRecordingTimer(scopeKey);
        cancelledRecordingGenerationsRef.current.delete(generation);
        if (scopeRef.current !== scopeKey || recordingGenerationRef.current !== generation) return;
        const cancelled = errorCode(error) === 'cancelled';
        setForScope(scopeKey, (current) => ({
          ...current,
          isStarting: false,
          isRecording: false,
          isFinalizingRecording: false,
          isRerecording: false,
          recordingElapsedSeconds: 0,
          error: cancelled ? null : replacing ? 'rerecord_failed' : errorCode(error),
        }));
      });
    }).catch((error: unknown) => {
      cancelledRecordingGenerationsRef.current.delete(generation);
      if (permissionControllerRef.current?.controller === controller) permissionControllerRef.current = null;
      clearRecordingTimer(scopeKey);
      if (scopeRef.current !== scopeKey || recordingGenerationRef.current !== generation) return;
      const cancelled = errorCode(error) === 'cancelled';
      setForScope(scopeKey, (current) => ({
        ...current,
        isStarting: false,
        isRecording: false,
        isFinalizingRecording: false,
        isRerecording: false,
        recordingElapsedSeconds: 0,
        error: cancelled ? null : replacing ? 'rerecord_failed' : errorCode(error),
      }));
    });
  }, [
    busy,
    save,
    clearRecordingTimer,
    ownerKey,
    pauseTransport,
    scopeKey,
    sessionId,
    setForScope,
    visibleState.draft,
    visibleState.earlierTakes.length,
    visibleState.isFinalizingRecording,
    visibleState.isRecording,
    visibleState.isStarting,
    visibleState.isSubmitting,
    visibleState.isSavingDraft,
    visibleState.isSavingReplacement,
    visibleState.loaded,
    visibleState.replacementCandidate,
  ]);

  const startRecording = useCallback(() => beginRecording('new'), [beginRecording]);
  const reRecord = useCallback(() => beginRecording('replace'), [beginRecording]);

  const stopRecording = useCallback(() => {
    if (recorderRef.current?.scopeKey === scopeKey) recorderRef.current.session.stop();
  }, [scopeKey]);

  const cancelActiveRecording = useCallback((mode?: 'new' | 'replace') => {
    const permission = permissionControllerRef.current;
    const active = recorderRef.current;
    const matchingPermission = permission?.scopeKey === scopeKey && (!mode || permission.mode === mode);
    const matchingRecorder = active?.scopeKey === scopeKey && (!mode || active.mode === mode);
    if (!matchingPermission && !matchingRecorder) return;
    if (permission?.scopeKey === scopeKey && (!mode || permission.mode === mode)) {
      cancelledRecordingGenerationsRef.current.add(permission.generation);
      permission.controller.abort();
      permissionControllerRef.current = null;
    }
    if (active?.scopeKey === scopeKey && (!mode || active.mode === mode)) {
      cancelledRecordingGenerationsRef.current.add(active.generation);
      active.session.cancel();
      recorderRef.current = null;
    }
    recordingGenerationRef.current += 1;
    clearRecordingTimer(scopeKey);
    setForScope(scopeKey, (current) => ({
      ...current,
      isStarting: false,
      isRecording: false,
      isFinalizingRecording: false,
      isRerecording: false,
      recordingElapsedSeconds: 0,
      error: null,
    }));
  }, [clearRecordingTimer, scopeKey, setForScope]);
  const cancelRecording = useCallback(() => cancelActiveRecording('new'), [cancelActiveRecording]);
  const cancelRerecord = useCallback(() => cancelActiveRecording('replace'), [cancelActiveRecording]);

  const retrySave = useCallback(async (): Promise<boolean> => {
    const draft = visibleState.draft;
    const generation = recordingGenerationRef.current;
    if (!draft || visibleState.isSavingDraft) return false;
    setForScope(scopeKey, (current) => ({ ...current, isSavingDraft: true }));
    try {
      const result = await save(draft);
      if (generation !== recordingGenerationRef.current || scopeRef.current !== scopeKey) return false;
      setForScope(scopeKey, (current) => ({
        ...current,
        isSavingDraft: false,
        isPersistent: result.persistent,
        error: result.persistent ? null : 'storage_unavailable',
      }));
      return result.persistent;
    } catch {
      if (generation === recordingGenerationRef.current) setForScope(scopeKey, (current) => ({ ...current, isSavingDraft: false, error: 'storage_unavailable' }));
      return false;
    }
  }, [save, scopeKey, setForScope, visibleState.draft, visibleState.isSavingDraft]);

  const retrySaveReplacement = useCallback(async (): Promise<boolean> => {
    const candidate = visibleState.replacementCandidate;
    if (!candidate || visibleState.isSavingReplacement || replacementSaveControllerRef.current) return false;
    const controller = new AbortController();
    replacementSaveControllerRef.current = { scopeKey, controller };
    setForScope(scopeKey, (current) => ({ ...current, isSavingReplacement: true }));
    try {
      const result = await save(candidate, controller.signal, true);
      if (controller.signal.aborted || scopeRef.current !== scopeKey) return false;
      if (!result.persistent) {
        setForScope(scopeKey, (current) => ({
          ...current,
          isSavingReplacement: false,
          error: 'replacement_storage_unavailable',
        }));
        return false;
      }
      const audioUrl = URL.createObjectURL(candidate.blob);
      setForScope(scopeKey, (current) => {
        if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
        if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
        return {
          ...current,
          draft: candidate,
                audioUrl,
          isPersistent: true,
          isSavingReplacement: false,
          replacementCandidate: null,
          replacementAudioUrl: null,
          error: null,
        };
      });
      return true;
    } catch {
      if (!controller.signal.aborted && scopeRef.current === scopeKey) {
        setForScope(scopeKey, (current) => ({
          ...current,
          isSavingReplacement: false,
          error: 'replacement_storage_unavailable',
        }));
      }
      return false;
    } finally {
      if (replacementSaveControllerRef.current?.controller === controller) {
        replacementSaveControllerRef.current = null;
      }
    }
  }, [save, scopeKey, setForScope, visibleState.isSavingReplacement, visibleState.replacementCandidate]);

  const useOriginalRecording = useCallback(() => {
    setForScope(scopeKey, (current) => {
      if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
      return {
        ...current,
        replacementCandidate: null,
        replacementAudioUrl: null,
        error: null,
      };
    });
  }, [scopeKey, setForScope]);

  const discard = useCallback((id?: string) => {
    if (visibleState.isSavingDraft || visibleState.isSavingReplacement) return;
    if (id && (visibleState.isStarting || visibleState.isRecording || visibleState.isFinalizingRecording || visibleState.isSubmitting)) return;
    advanceDraft(draftVersion);
    if (sessionId) void cursor.enqueue(async change => {
      await discardHummingDraft(ownerKey, sessionId, id, change);
      cursor.advance(change.next);
    }).catch(() => setForScope(scopeKey, current => ({ ...current, error: 'draft_load_failed' })));
    if (id && visibleState.earlierTakes.length > 0) {
      setForScope(scopeKey, current => {
        if (current.draft?.id === id) {
          const previous = current.earlierTakes.at(-1);
          if (!previous) return current;
          if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
          if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
          return { ...current, ...previous, earlierTakes: current.earlierTakes.slice(0, -1),
            replacementCandidate: null, replacementAudioUrl: null, error: null };
        }
        const take = current.earlierTakes.find(item => item.draft.id === id);
        if (take) URL.revokeObjectURL(take.audioUrl);
        return { ...current, earlierTakes: current.earlierTakes.filter(item => item.draft.id !== id) };
      });
      return;
    }
    if (permissionControllerRef.current?.scopeKey === scopeKey) {
      permissionControllerRef.current.controller.abort();
      permissionControllerRef.current = null;
    }
    const active = recorderRef.current;
    if (active?.scopeKey === scopeKey) {
      active.session.cancel();
      recorderRef.current = null;
    }
    recordingGenerationRef.current += 1;
    clearRecordingTimer(scopeKey);
    submissionRef.current?.controller.abort();
    submissionRef.current = null;
    submissionGenerationRef.current += 1;
    setForScope(scopeKey, (current) => {
      if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
      for (const take of current.earlierTakes) URL.revokeObjectURL(take.audioUrl);
      if (current.replacementAudioUrl) URL.revokeObjectURL(current.replacementAudioUrl);
      return { ...emptyState(scopeKey, true), isPersistent: current.isPersistent };
    });
  }, [clearRecordingTimer, cursor, ownerKey, scopeKey, sessionId, setForScope, visibleState]);

  const cancelSubmission = useCallback(() => {
    if (submissionRef.current?.scopeKey !== scopeKey) return;
    submissionRef.current.controller.abort();
    submissionRef.current = null;
    submissionGenerationRef.current += 1;
    setForScope(scopeKey, (current) => ({
      ...current,
      isSubmitting: false,
      pendingSubmission: null,
      error: null,
    }));
  }, [scopeKey, setForScope]);

  const restoreRef = useRef<AbortController | null>(null);
  const restoreAttachment = useCallback(async (rawAttachment?: HummingAttachment, rollback?: SessionRollback): Promise<boolean> => {
    if (!sessionId || scopeRef.current !== scopeKey) return false;
    if (visibleState.isSavingDraft || visibleState.isSavingReplacement || visibleState.isFinalizingRecording
      || visibleState.isRecording || visibleState.isStarting || visibleState.isRerecording
      || recorderRef.current || permissionControllerRef.current) return false;
    const attachment = projectHummingAttachment(rawAttachment);
    if (rawAttachment && !attachment) return false;
    // A failed attempt must not cancel the active send or the initial draft read.
    restoreRef.current?.abort();
    const controller = new AbortController();
    restoreRef.current = controller;
    const signal = AbortSignal.any([controller.signal, draftVersion.current.signal]);
    const current = () => restoreRef.current === controller && scopeRef.current === scopeKey;
    setState(state => state.scopeKey === scopeKey ? { ...state, loaded: false } : emptyState(scopeKey));
    const restored: DraftTake[] = [];
    let published = false;
    let error: string | null = 'draft_load_failed';
    try {
      const takes = hummingTakes(attachment ?? undefined);
      const { missing } = await cursor.enqueue(async change => {
        if (rollback) await rollback.ready;
        const snapshot = await readHummingDrafts(ownerKey, sessionId, {
          takes, change, signal, rollback,
          prepare(drafts) {
            for (const draft of drafts) {
              restored.push({ draft, audioUrl: URL.createObjectURL(draft.blob), isPersistent: isSessionStoragePersistent() });
            }
          },
        });
        cursor.advance(snapshot.version);
        return snapshot;
      });
      if (missing) error = 'recording_unavailable';
      if (!current() || signal.aborted || missing) return false;
      cancelSubmission();
      advanceDraft(draftVersion);
      const latest = restored.pop();
      setForScope(scopeKey, state => {
        if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
        for (const take of state.earlierTakes) URL.revokeObjectURL(take.audioUrl);
        if (state.replacementAudioUrl) URL.revokeObjectURL(state.replacementAudioUrl);
        return { ...emptyState(scopeKey, true), ...latest, earlierTakes: restored };
      });
      published = true;
      return true;
    } catch (reason) {
      if (reason instanceof Error && reason.message === 'draft_changed') error = 'draft_changed';
      return false;
    } finally {
      if (!published) {
        for (const take of restored) URL.revokeObjectURL(take.audioUrl);
        if (current()) setForScope(scopeKey, state => ({
          ...state, loaded: true, error: signal.aborted ? state.error : error,
        }));
      }
      if (restoreRef.current === controller) restoreRef.current = null;
    }
  }, [cancelSubmission, cursor, ownerKey, scopeKey, sessionId, setForScope,
    visibleState.isRecording, visibleState.isStarting, visibleState.isRerecording,
    visibleState.isSavingDraft, visibleState.isSavingReplacement, visibleState.isFinalizingRecording]);

  const submit = useCallback(async (
    text: string,
    entryPoint: Extract<AgentEntryPoint, 'text' | 'suggestion'>,
    images?: ImageAttachment[],
    onAccepted?: () => void,
  ): Promise<boolean> => {
    const primaryDraft = visibleState.draft;
    if (
      !primaryDraft
      || !sessionId
      || busy
      || visibleState.isSubmitting
      || submissionRef.current?.scopeKey === scopeKey
      || visibleState.isStarting
      || visibleState.isRecording
      || visibleState.isFinalizingRecording
      || visibleState.isRerecording
      || visibleState.isSavingDraft
      || visibleState.isSavingReplacement
      || visibleState.replacementCandidate
    ) return false;
    const signal = draftVersion.current.signal;
    const generation = submissionGenerationRef.current + 1;
    submissionGenerationRef.current = generation;
    const controller = new AbortController();
    submissionRef.current = { scopeKey, controller };
    setForScope(scopeKey, (current) => ({
      ...current,
      isSubmitting: true,
      pendingSubmission: {
        id: `pending-humming-${primaryDraft.id}-${generation}`,
        text,
        timestamp: Date.now(),
        images,
        takes: [
          ...current.earlierTakes.map(({ draft, audioUrl }) => ({ id: draft.id, durationSeconds: draft.durationSeconds, audioUrl })),
          { id: primaryDraft.id, durationSeconds: primaryDraft.durationSeconds, audioUrl: current.audioUrl },
        ],
      },
      error: null,
    }));

    let accepted = false;
    // Keep a rollback queued behind the acceptance transaction until its
    // winner is known. The agent and checkpoint never hold this queue.
    let releaseDraft: (() => void) | undefined;
    const drafts = [...visibleState.earlierTakes.map(take => take.draft), primaryDraft];
    try {
      const prepare = async (stop = controller.signal) => {
        if (!visibleState.isPersistent || visibleState.earlierTakes.some(take => !take.isPersistent)) {
          for (const draft of drafts) {
            controller.signal.throwIfAborted();
            stop.throwIfAborted();
            // A delayed DB open may outlive the UI. The save still checks the
            // signal and generation before writing when it eventually resumes.
            let cancel!: () => void;
            const cancelled = new Promise<never>((_, reject) => {
              cancel = () => reject(stop.reason);
              stop.addEventListener('abort', cancel, { once: true });
            });
            const result = await Promise.race([save(draft, stop), cancelled])
              .finally(() => stop.removeEventListener('abort', cancel));
            if (!result.persistent) throw new Error('storage_unavailable');
          }
          if (!controller.signal.aborted) setForScope(scopeKey, current => ({ ...current, isPersistent: true,
            earlierTakes: current.earlierTakes.map(take => ({ ...take, isPersistent: true })) }));
        }
        const prepared = cursor.enqueue(async change => {
          controller.signal.throwIfAborted();
          signal.throwIfAborted();
          return change;
        });
        const settled = new Promise<void>(resolve => { releaseDraft = resolve; });
        void cursor.enqueue(() => settled);
        return prepared;
      };
      // The takes go as recordings; Router has their melody read when the request needs it.
      const [first, ...additionalTakes] = drafts.map((draft): HummingAttachment => ({
        kind: 'humming',
        schemaVersion: HUMMING_SCHEMA_VERSION,
        id: draft.id,
        recordingDurationSeconds: draft.durationSeconds,
      }));
      const outgoing = projectHummingAttachment(additionalTakes.length ? { ...first, additionalTakes } : first);
      if (!outgoing) throw new Error('invalid_attachment');
      let change: DraftChange | undefined;
      await onSend(text, entryPoint, images, outgoing, {
        signal: controller.signal,
        prepare: async stop => (change = await prepare(stop)),
        onAccepted: () => {
          if (accepted) return;
          accepted = true;
          if (change) cursor.advance(change.next);
          releaseDraft?.();
          const clearVisible = scopeRef.current === scopeKey && !signal.aborted;
          onAccepted?.();
          if (!clearVisible) return;
          setForScope(scopeKey, current => {
            if (current.audioUrl) URL.revokeObjectURL(current.audioUrl);
            for (const take of current.earlierTakes) URL.revokeObjectURL(take.audioUrl);
            return emptyState(scopeKey, true);
          });
        },
      });
      return accepted;
    } catch (error) {
      if (accepted) return true;
      if (signal.aborted || controller.signal.aborted) return false;
      console.error('[humming] submission failed', error);
      if (scopeRef.current === scopeKey && submissionGenerationRef.current === generation) {
        setForScope(scopeKey, (current) => ({
          ...current,
          error: ['storage_unavailable', 'recording_unavailable', 'draft_changed'].includes(errorCode(error))
            ? errorCode(error) : 'send_failed',
        }));
      }
      return false;
    } finally {
      releaseDraft?.();
      if (submissionRef.current?.controller === controller) submissionRef.current = null;
      if (scopeRef.current === scopeKey && submissionGenerationRef.current === generation) {
        setForScope(scopeKey, (current) => ({
          ...current,
          isSubmitting: false,
          pendingSubmission: null,
        }));
      }
    }
  }, [
    busy,
    onSend,
    cursor,
    save,
    scopeKey,
    sessionId,
    setForScope,
    visibleState.draft,
    visibleState.earlierTakes,
    visibleState.isFinalizingRecording,
    visibleState.isRecording,
    visibleState.isRerecording,
    visibleState.isSavingDraft,
    visibleState.isSavingReplacement,
    visibleState.isStarting,
    visibleState.isPersistent,
    visibleState.isSubmitting,
    visibleState.replacementCandidate,
  ]);

  return {
    ...visibleState,
    draftVersion,
    recordingStream: visibleState.isRecording ? recorderRef.current?.session.stream ?? null : null,
    canRecord: Boolean(sessionId) && visibleState.loaded && !busy
      && visibleState.earlierTakes.length + Number(Boolean(visibleState.draft)) < HUMMING_MAX_TAKES
      && !visibleState.replacementCandidate && !visibleState.isSavingDraft && !visibleState.isSavingReplacement
      && !visibleState.isStarting && !visibleState.isRecording && !visibleState.isFinalizingRecording
      && !visibleState.isSubmitting,
    startRecording,
    cancelRecording,
    stopRecording,
    reRecord,
    cancelRerecord,
    retrySaveReplacement,
    useOriginalRecording,
    retrySave,
    discard,
    cancelSubmission,
    restoreAttachment,
    submit,
  };
}
