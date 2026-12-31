// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHummingRecording } from '../humming-recorder';
import { preferPlaybackAudioSession } from '../audio-session';

class DataAvailableEvent extends Event {
  data = new Blob(['recorded audio'], { type: 'audio/webm' });
}

class FakeMediaRecorder extends EventTarget {
  static isTypeSupported = vi.fn(() => false);
  state: RecordingState = 'inactive';
  mimeType = 'audio/webm';

  start() { this.state = 'recording'; }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.dispatchEvent(new DataAvailableEvent('dataavailable'));
    this.dispatchEvent(new Event('stop'));
  }
}

const track = {
  stop: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
};
const stream = { getTracks: () => [track] } as unknown as MediaStream;
let originalMediaDevices: PropertyDescriptor | undefined;
let originalAudioSession: PropertyDescriptor | undefined;
const audioSession = { type: 'playback' };
const getUserMedia = vi.fn(async () => {
  if (audioSession.type !== 'play-and-record') throw new DOMException('Incompatible audio session', 'InvalidStateError');
  return stream;
});

describe('startHummingRecording stopping notifications', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    originalAudioSession = Object.getOwnPropertyDescriptor(navigator, 'audioSession');
    audioSession.type = 'playback';
    Object.defineProperty(navigator, 'audioSession', { configurable: true, value: audioSession });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    track.stop.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
    if (originalAudioSession) Object.defineProperty(navigator, 'audioSession', originalAudioSession);
    else Reflect.deleteProperty(navigator, 'audioSession');
  });

  it('notifies before a manual stop and resolves the recording once', async () => {
    const onStopping = vi.fn();
    const start = vi.spyOn(FakeMediaRecorder.prototype, 'start');
    const session = await startHummingRecording(undefined, { onStopping });
    preferPlaybackAudioSession();
    const typeDuringRecording = audioSession.type;
    session.stop();
    session.stop();

    expect(start.mock.calls).toEqual([[]]);
    expect(typeDuringRecording).toBe('play-and-record');
    expect(onStopping).toHaveBeenCalledOnce();
    expect((await session.recording).blob.size).toBeGreaterThan(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(audioSession.type).toBe('playback');
  });

  it('restores playback mode when microphone permission is denied', async () => {
    getUserMedia.mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'));
    await expect(startHummingRecording()).rejects.toThrow('microphone_denied');
    expect(audioSession.type).toBe('playback');
  });

  it('restores playback and settles the recording when stopping throws', async () => {
    vi.spyOn(FakeMediaRecorder.prototype, 'stop').mockImplementation(() => {
      throw new DOMException('Recorder failed', 'InvalidStateError');
    });
    const session = await startHummingRecording();
    session.stop();
    await expect(session.recording).rejects.toThrow('recording_interrupted');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(audioSession.type).toBe('playback');
  });

  it('uses the same notification path for the thirty second automatic stop', async () => {
    const onStopping = vi.fn();
    const session = await startHummingRecording(undefined, { onStopping });

    await vi.advanceTimersByTimeAsync(30_000);

    expect(onStopping).toHaveBeenCalledOnce();
    expect((await session.recording).durationSeconds).toBeLessThanOrEqual(30);
  });

  it('notifies when the page becomes hidden and keeps the recording result', async () => {
    const onStopping = vi.fn();
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    try {
      const session = await startHummingRecording(undefined, { onStopping });
      document.dispatchEvent(new Event('visibilitychange'));

      expect(onStopping).toHaveBeenCalledOnce();
      expect((await session.recording).blob.size).toBeGreaterThan(0);
    } finally {
      if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
      else Reflect.deleteProperty(document, 'visibilityState');
    }
  });
});
