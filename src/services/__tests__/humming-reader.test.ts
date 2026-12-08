import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hummingAttachment, hummingDraft, hummingRecording } from '../../lib/__tests__/fixtures/humming';
import { readHummingTake } from '../humming-reader';

const mocks = vi.hoisted(() => ({ getHummingAsset: vi.fn(), transcribeHumming: vi.fn(), understandHumming: vi.fn() }));
vi.mock('../../lib/humming-storage', () => ({ getHummingAsset: mocks.getHummingAsset }));
vi.mock('../humming-transcriber', () => ({ transcribeHumming: mocks.transcribeHumming }));
vi.mock('../music-understanding', () => ({ understandHumming: mocks.understandHumming }));

describe('readHummingTake', () => {
  const notes = [{ pitchMidi: 62, startSeconds: 0, durationSeconds: 0.5 }];
  beforeEach(() => {
    mocks.getHummingAsset.mockReset().mockResolvedValue(hummingDraft());
    mocks.transcribeHumming.mockReset().mockResolvedValue({
      modelVersion: 'deepseek-flash', modelRhythm: { bpm: 96, timeSignature: '4/4' },
      result: { trimStartSeconds: 0.3, melodyDurationSeconds: 0.5, notes, warnings: [] },
    });
    mocks.understandHumming.mockReset().mockResolvedValue({ melodyStyle: 'A rising folk phrase' });
  });

  it('transcribes the recording on this device and adds the style when it answers', async () => {
    const read = await readHummingTake(hummingRecording(), 'guest', new AbortController().signal);
    expect(mocks.getHummingAsset).toHaveBeenCalledWith('guest', hummingRecording().id);
    expect(read).toMatchObject({
      id: hummingRecording().id, trimStartSeconds: 0.3, melodyDurationSeconds: 0.5,
      transcription: { engine: 'audio-llm', modelRhythm: { bpm: 96, timeSignature: '4/4' }, notes },
      understanding: { melodyStyle: 'A rising folk phrase' },
    });
  });

  it('reads the melody without the style when the style service fails', async () => {
    mocks.understandHumming.mockRejectedValue(new Error('sign_in_required'));
    const read = await readHummingTake(hummingRecording(), 'guest', new AbortController().signal);
    expect(read.transcription.notes).toEqual(notes);
    expect(read.understanding).toBeUndefined();
  });

  it('returns a take read before as it is, and fails when the recording is gone', async () => {
    const transcribed = hummingAttachment();
    await expect(readHummingTake(transcribed, 'guest', new AbortController().signal)).resolves.toBe(transcribed);
    expect(mocks.getHummingAsset).not.toHaveBeenCalled();
    mocks.getHummingAsset.mockResolvedValue(null);
    await expect(readHummingTake(hummingRecording(), 'guest', new AbortController().signal))
      .rejects.toThrow('no longer on this device');
  });
});
