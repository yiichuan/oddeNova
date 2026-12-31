type AudioSessionType = 'auto' | 'playback' | 'play-and-record' | 'transient' | 'transient-solo' | 'ambient';
type BrowserAudioSession = { type: AudioSessionType };

let activeRecordings = 0;
let typeAfterRecording: AudioSessionType = 'auto';

function getAudioSession(): BrowserAudioSession | undefined {
  return (globalThis.navigator as (Navigator & { audioSession?: BrowserAudioSession }) | undefined)?.audioSession;
}

function setAudioSessionType(session: BrowserAudioSession, type: AudioSessionType): void {
  try {
    if (session.type !== type) session.type = type;
  } catch { /* The browser may expose a read-only audio session. */ }
}

// Playback bypasses the iOS silent switch. Defer it while the microphone is in use.
export function preferPlaybackAudioSession(): void {
  const session = getAudioSession();
  if (!session) return;
  if (activeRecordings > 0) {
    typeAfterRecording = 'playback';
  } else {
    setAudioSessionType(session, 'playback');
  }
}

export function acquireRecordingAudioSession(): () => void {
  const session = getAudioSession();
  if (!session) return () => {};
  if (activeRecordings === 0) {
    typeAfterRecording = session.type;
    setAudioSessionType(session, 'play-and-record');
  }
  activeRecordings += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeRecordings -= 1;
    if (activeRecordings === 0) setAudioSessionType(session, typeAfterRecording);
  };
}
