import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hummingAttachment, hummingDraft, hummingRecording } from '../../lib/__tests__/fixtures/humming';
import { readHummingTake } from '../humming-reader';

const mocks = vi.hoisted(() => ({
  getHummingAsset: vi.fn(), measureHummingRecording: vi.fn(), transcribeHumming: vi.fn(), understandHumming: vi.fn(),
}));
vi.mock('../../lib/humming-storage', () => ({ getHummingAsset: mocks.getHummingAsset }));
vi.mock('../humming-measurement', () => ({ measureHummingRecording: mocks.measureHummingRecording }));
vi.mock('../humming-transcriber', () => ({ transcribeHumming: mocks.transcribeHumming }));
vi.mock('../music-understanding', () => ({ understandHumming: mocks.understandHumming }));

const measurement = { framesCsv: '0.30,293.7,0.97,-20,-26,-30', onsetsCsv: '0.30,9', spectraCsv: '0.30,294:0', durationSeconds: 1 };

describe('readHummingTake', () => {
  const notes = [{ pitchMidi: 62, startSeconds: 0, durationSeconds: 0.5 }];
  beforeEach(() => {
    mocks.getHummingAsset.mockReset().mockResolvedValue(hummingDraft());
    mocks.transcribeHumming.mockReset().mockResolvedValue({
      modelVersion: 'deepseek-flash', modelRhythm: { bpm: 96, timeSignature: '4/4' },
      result: { trimStartSeconds: 0.3, melodyDurationSeconds: 0.5, notes, warnings: [] },
    });
    mocks.understandHumming.mockReset().mockResolvedValue({ melodyStyle: 'A rising folk phrase' });
    mocks.measureHummingRecording.mockReset().mockResolvedValue(measurement);
  });

  it('reads the notes from the measurements and the style from the recording, for a signed-in user too', async () => {
    const trace = { sink: vi.fn(), actor: 'router' as const };
    const read = await readHummingTake(hummingRecording(), 'user:u1', new AbortController().signal, trace);
    expect(mocks.measureHummingRecording).toHaveBeenCalledWith(hummingDraft().blob, expect.any(AbortSignal));
    expect(mocks.transcribeHumming).toHaveBeenCalledWith(measurement, expect.any(AbortSignal), trace);
    expect(mocks.understandHumming).toHaveBeenCalledWith(hummingDraft().blob, 'user:u1', expect.any(AbortSignal));
    expect(read).toMatchObject({
      transcription: { modelVersion: 'deepseek-flash' },
      understanding: { melodyStyle: 'A rising folk phrase' },
    });
  });

  describe('waiting for the style', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
    afterEach(() => vi.useRealTimers());
    const later = <T,>(ms: number, value: T) => new Promise<T>(resolve => setTimeout(() => resolve(value), ms));

    it('keeps a style that answers seconds after the notes', async () => {
      mocks.transcribeHumming.mockImplementation(() => later(2000, {
        modelVersion: 'deepseek-flash', modelRhythm: { bpm: null, timeSignature: null },
        result: { trimStartSeconds: 0.3, melodyDurationSeconds: 0.5, notes, warnings: [] },
      }));
      mocks.understandHumming.mockImplementation(() => later(6000, { melodyStyle: 'A slow lament' }));
      const read = readHummingTake(hummingRecording(), 'guest', new AbortController().signal);
      await vi.advanceTimersByTimeAsync(6000);
      await expect(read).resolves.toMatchObject({ understanding: { melodyStyle: 'A slow lament' } });
    });

    it('returns the notes without the style ten seconds after the style started', async () => {
      mocks.understandHumming.mockImplementation(() => new Promise(() => {}));
      let settled = false;
      const read = readHummingTake(hummingRecording(), 'guest', new AbortController().signal).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(9_900);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(100);
      const result = await read;
      expect(result.transcription.notes).toEqual(notes);
      expect(result.understanding).toBeUndefined();
    });

    it('stops waiting at once when the read is cancelled', async () => {
      mocks.understandHumming.mockImplementation(() => new Promise(() => {}));
      const controller = new AbortController();
      const read = readHummingTake(hummingRecording(), 'guest', controller.signal);
      const outcome = read.catch(error => error);
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort(new Error('cancelled'));
      await vi.advanceTimersByTimeAsync(0);
      expect(await outcome).toEqual(new Error('cancelled'));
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
