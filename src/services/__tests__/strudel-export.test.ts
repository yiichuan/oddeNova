// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function liveContext(initialState: AudioContextState = 'running') {
  return {
    state: initialState,
    destination: {},
    createBiquadFilter: () => ({ frequency: { value: 0 }, connect: vi.fn() }),
    close: vi.fn(async function (this: { state: AudioContextState }) {
      if (this.state === 'closed') throw new Error('Cannot close a closed AudioContext.');
      this.state = 'closed';
    }),
  };
}

class OfflineContext {
  state = 'suspended';
  destination = {};
  static failNextRender = false;
  async startRendering() {
    if (OfflineContext.failNextRender) {
      OfflineContext.failNextRender = false;
      throw new Error('render failed');
    }
    this.state = 'closed';
    return { numberOfChannels: 2, sampleRate: 48000, getChannelData: (_ch?: number) => new Float32Array(8) };
  }
}

describe('audio export context recovery', () => {
  let current: ReturnType<typeof liveContext> | OfflineContext | null;
  let mp3: ReturnType<typeof vi.fn>;
  let m4a: ReturnType<typeof vi.fn>;
  let capture: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    current = liveContext();
    capture = vi.fn();
    OfflineContext.failNextRender = false;
    mp3 = vi.fn(async () => new Blob(['mp3'], { type: 'audio/mpeg' }));
    m4a = vi.fn(async () => new Blob(['m4a'], { type: 'audio/mp4' }));
    vi.stubGlobal('OfflineAudioContext', OfflineContext);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    vi.doMock('superdough', () => ({
      superdough: vi.fn(),
      errorLogger: vi.fn(),
      getAudioContext: () => current ??= liveContext(),
      setAudioContext: (ctx: typeof current) => { current = ctx; },
      setSuperdoughAudioController: vi.fn(),
      // No destination gain during export; provide one for live graph rebuild.
      getSuperdoughAudioController: () => current instanceof OfflineContext
        ? { nodes: {} }
        : { output: { destinationGain: { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } } } },
      initAudio: vi.fn(),
      clearNodePools: vi.fn(),
      resetGlobalEffects: vi.fn(),
    }));
    vi.doMock('../../lib/soundfont-loader', () => ({ registerSoundfonts: vi.fn() }));
    vi.doMock('../../lib/analytics', () => ({ trackWavExportCompleted: vi.fn(), trackTelemetry: capture }));
    vi.doMock('../../lib/mp3-export', () => ({ audioBufferToMp3: mp3 }));
    vi.doMock('../../lib/m4a-export', () => ({ audioBufferToM4a: m4a }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock('superdough');
    vi.doUnmock('../../lib/soundfont-loader');
    vi.doUnmock('../../lib/analytics');
    vi.doUnmock('../../lib/mp3-export');
    vi.doUnmock('../../lib/m4a-export');
  });

  async function service(queryArc: (begin: number, end: number) => unknown[] = () => []) {
    const { StrudelService } = await import('../strudel');
    const instance = new StrudelService();
    Object.assign(instance, {
      editorInstance: {
        evaluate: vi.fn(),
        repl: { stop: vi.fn(), scheduler: { cps: 0.5, pattern: { queryArc } } },
      },
    });
    return instance;
  }

  const params = { filename: 'song', beginCycle: 0, endCycle: 1, sampleRate: 48000 };

  it('schedules one cycle ahead in the same offline context', async () => {
    const steps: string[] = [];
    const contexts = new Set();
    const buffer = { numberOfChannels: 2, sampleRate: 48000, getChannelData: () => new Float32Array(8) };
    let complete!: (value: typeof buffer) => void;
    const render = new Promise<typeof buffer>((resolve) => { complete = resolve; });
    vi.stubGlobal('OfflineAudioContext', class extends OfflineContext {
      suspend(time: number) {
        steps.push(`pause at ${time}`);
        return Promise.resolve();
      }
      resume() {
        steps.push('resume');
        if (steps.includes('query 4–4.5')) complete(buffer);
        return Promise.resolve();
      }
      startRendering() {
        steps.push('start');
        return render;
      }
    });
    const { superdough } = await import('superdough');
    const note = (begin: number, duration: number, onset = true) => ({
      whole: { begin }, duration, hasOnset: () => onset, ensureObjectValue: () => {},
      value: { note: begin },
    });
    const instance = await service((begin, end) => {
      contexts.add(current);
      steps.push(`query ${begin}–${end}`);
      return begin === 2 ? [note(2.75, 1.5), note(2.25, 0.25)]
        : begin === 3 ? [note(2.75, 1.5, false), note(3, 0.5)] : [note(4, 0.5)];
    });
    await instance.exportAudio({ ...params, beginCycle: 2, endCycle: 4.5 });
    expect(steps).toEqual([
      'query 2–3', 'pause at 0', 'start',
      'query 3–4', 'pause at 2', 'resume',
      'query 4–4.5', 'resume',
    ]);
    expect(contexts.size).toBe(1);
    expect(vi.mocked(superdough).mock.calls).toEqual([
      [{ note: 2.25 }, 0.5, 0.5, 0.5, 0.5],
      [{ note: 2.75 }, 1.5, 3, 0.5, 1.5],
      [{ note: 3 }, 2, 1, 0.5, 2],
      [{ note: 4 }, 4, 1, 0.5, 4],
    ]);
  });

  it('uses one whole-range query when the browser cannot pause offline rendering', async () => {
    const queryArc = vi.fn(() => []);
    const instance = await service(queryArc);
    await instance.exportAudio({ ...params, endCycle: 8 });
    expect(queryArc).toHaveBeenCalledOnce();
    expect(queryArc).toHaveBeenCalledWith(0, 8, { _cps: 0.5 });
  });

  it('cancels while waiting for a cycle boundary without resuming the offline graph', async () => {
    let reachBoundary!: () => void;
    const boundary = new Promise<void>((resolve) => { reachBoundary = resolve; });
    const resume = vi.fn();
    const suspend = vi.fn(() => boundary);
    const start = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('OfflineAudioContext', class extends OfflineContext {
      suspend = suspend;
      resume = resume;
      startRendering = start as OfflineContext['startRendering'];
    });
    const controller = new AbortController();
    const queryArc = vi.fn(() => []);
    const instance = await service(queryArc);
    const job = instance.exportAudio({ ...params, endCycle: 8, signal: controller.signal });
    const assertion = expect(job).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    controller.abort();
    await assertion;
    reachBoundary();
    await Promise.resolve();
    expect(suspend).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith('audio_export_finished', expect.objectContaining({
      format: 'wav', outcome: 'cancelled', recovery_outcome: 'success',
    }), expect.any(Object));
    expect(suspend).toHaveBeenCalledWith(0);
    expect(queryArc).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(current?.state).toBe('running');
  });

  it('does not attach the spectrum sampler to the offline export graph', async () => {
    const instance = await service();
    const offline = new OfflineContext();
    const createAnalyser = vi.fn();
    Object.assign(offline, { createAnalyser });
    const getController = vi.fn();
    Object.assign(instance, {
      audioAccess: { getAudioContext: () => offline, getSuperdoughAudioController: getController },
    });
    expect(instance.sampleAudioSpectrum()).toBeNull();
    expect(createAnalyser).not.toHaveBeenCalled();
    expect(getController).not.toHaveBeenCalled();
  });

  it('exports WAV then MP3 even when the initial live context is already closed', async () => {
    const closed = liveContext('closed');
    current = closed;
    const instance = await service();
    await instance.exportAudio(params);
    expect(closed.close).not.toHaveBeenCalled();
    expect(current?.state).toBe('running');
    const restored = current as ReturnType<typeof liveContext>;
    await instance.exportAudio({ ...params, format: 'mp3' });
    expect(restored.close).toHaveBeenCalledOnce();
    expect(mp3).toHaveBeenCalledOnce();
    expect(current?.state).toBe('running');
    const results = capture.mock.calls.filter(([event]) => event === 'audio_export_finished');
    expect(results.map(([, fields]) => [fields.format, fields.outcome])).toEqual([['wav', 'success'], ['mp3', 'success']]);
  });

  it.each(['render', 'encode'])('restores live audio after a %s failure and permits retry', async (failure) => {
    const instance = await service();
    if (failure === 'render') OfflineContext.failNextRender = true;
    else mp3.mockRejectedValueOnce(new Error('encoding failed'));
    await expect(instance.exportAudio({ ...params, format: 'mp3' })).rejects.toThrow();
    expect(current).not.toBeInstanceOf(OfflineContext);
    expect(current?.state).toBe('running');
    await expect(instance.exportAudio({ ...params, format: 'mp3' })).resolves.toBeUndefined();
    expect(current?.state).toBe('running');
  });

  it('downloads M4A with the correct extension and MIME type, and recovers after encoder failure', async () => {
    const instance = await service();
    m4a.mockRejectedValueOnce(new Error('AAC encoding failed'));
    await expect(instance.exportAudio({ ...params, format: 'm4a' })).rejects.toThrow('AAC encoding failed');
    expect(current?.state).toBe('running');
    let downloaded = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloaded = this.download; });
    await instance.exportAudio({ ...params, filename: 'song.MP3', format: 'm4a' });
    expect(downloaded).toBe('song.m4a');
    const blob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)?.[0];
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe('audio/mp4');
    const m4aResults = capture.mock.calls.filter(([event]) => event === 'audio_export_finished');
    expect(m4aResults.map(([, fields]) => [fields.format, fields.outcome, fields.failure_stage]))
      .toEqual([['m4a', 'failed', 'encode'], ['m4a', 'success', undefined]]);
    expect(current?.state).toBe('running');
  });

  it.each(['wav', 'mp3', 'm4a'] as const)('cancels a pending %s render, restores audio and discards a late result', async (format) => {
    const instance = await service();
    let finish!: (buffer: Awaited<ReturnType<OfflineContext['startRendering']>>) => void;
    const rendering = vi.spyOn(OfflineContext.prototype, 'startRendering').mockImplementationOnce(
      () => new Promise((resolve) => { finish = resolve; }),
    );
    const suspend = vi.fn(async () => {});
    vi.stubGlobal('OfflineAudioContext', class extends OfflineContext {
      suspend = suspend;
      currentTime = 0;
    });
    const controller = new AbortController();
    const progress = vi.fn();
    const job = instance.exportAudio({ ...params, format, signal: controller.signal, onProgress: progress });
    const assertion = expect(job).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(rendering).toHaveBeenCalled());
    controller.abort();
    await assertion;
    expect(suspend).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith('audio_export_finished', expect.objectContaining({
      format, outcome: 'cancelled', recovery_outcome: 'success',
    }), expect.any(Object));
    expect(current?.state).toBe('running');
    expect(progress).not.toHaveBeenCalledWith(1);
    finish({ numberOfChannels: 2, sampleRate: 48000, getChannelData: () => new Float32Array(8) });
    await Promise.resolve();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(mp3).not.toHaveBeenCalled();
    expect(m4a).not.toHaveBeenCalled();
    await instance.exportAudio({ ...params, format });
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
  });

  it('does not download if cancellation arrives while the encoder is completing', async () => {
    const instance = await service();
    const controller = new AbortController();
    mp3.mockImplementationOnce(async () => {
      controller.abort();
      return new Blob(['late']);
    });
    await expect(instance.exportAudio({ ...params, format: 'mp3', signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(current?.state).toBe('running');
  });

  it('counts the file as downloaded when the live audio graph cannot be restored', async () => {
    const instance = await service();
    Object.assign(instance, {
      rebuildMasterChain: vi.fn(async () => { throw new Error('private restoration details'); }),
    });
    await expect(instance.exportAudio(params)).resolves.toBeUndefined();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(capture).toHaveBeenCalledWith('audio_export_finished', expect.objectContaining({
      format: 'wav', outcome: 'success', recovery_outcome: 'failed',
    }), expect.any(Object));
  });

  it('replaces a leftover offline context without trying to close it', async () => {
    current = new OfflineContext();
    current.state = 'closed';
    const instance = await service();
    await expect(instance.exportAudio(params)).resolves.toBeUndefined();
    expect(current?.state).toBe('running');
  });

  it('continues when close rejects before the public context state catches up', async () => {
    const closing = liveContext('running');
    closing.close.mockRejectedValueOnce(new DOMException('Cannot close a closed AudioContext.', 'InvalidStateError'));
    current = closing;
    const instance = await service();
    await expect(instance.exportAudio({ ...params, format: 'mp3' })).resolves.toBeUndefined();
    expect(mp3).toHaveBeenCalledOnce();
    expect(current?.state).toBe('running');
  });

  it('preserves unrelated close errors and restores a usable graph', async () => {
    const failing = liveContext();
    failing.close.mockRejectedValueOnce(new DOMException('Document is not fully active', 'InvalidStateError'));
    current = failing;
    const instance = await service();
    await expect(instance.exportAudio(params)).rejects.toThrow('Document is not fully active');
    expect(current?.state).toBe('running');
  });

  describe('separate tracks', () => {
    const CODE = `stack(
  /* @layer KICK */
  s("bd").duckorbit(2).duckdepth(.8),
  /* @layer BASS */
  s("sawtooth").orbit(2)
)`;
    const stem = (name: string) => ({ name, tracks: [name] });
    const duck = vi.fn();
    let contexts: OfflineContext[];
    let downloads: string[];

    beforeEach(async () => {
      duck.mockReset();
      contexts = [];
      downloads = [];
      const { evalScope } = await import('@strudel/core');
      await evalScope(import('@strudel/core'), import('@strudel/mini'));
      vi.stubGlobal('OfflineAudioContext', class extends OfflineContext {
        constructor() {
          super();
          contexts.push(this);
        }
      });
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
    });

    /** A service whose editor holds CODE and has compiled it, as the REPL would. */
    async function trackService() {
      const { stack, s } = await import('@strudel/core');
      const mix = stack(s('bd').duckorbit(2).duckdepth(0.8), s('sawtooth').orbit(2));
      const instance = await service((begin, end) => mix.queryArc(begin, end));
      Object.assign((instance as unknown as { editorInstance: object }).editorInstance, { code: CODE });
      return instance;
    }

    const lastBlob = () => vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob;
    async function sounded() {
      const { superdough } = await import('superdough');
      return vi.mocked(superdough).mock.calls.map((call: unknown[]) => (call[0] as { s: string }).s);
    }

    it('downloads one chosen track as plain audio (C2)', async () => {
      const instance = await trackService();
      await instance.exportAudio({ ...params, filename: 'song.wav', stems: [stem('BASS')] });
      expect(await sounded()).toEqual(['sawtooth']);
      expect(contexts).toHaveLength(1);
      expect(downloads).toEqual(['song - BASS.wav']);
      expect(lastBlob().type).toBe('audio/wav');
      expect(current?.state).toBe('running');
    });

    it('renders each track in its own context and downloads one ZIP (C3)', async () => {
      const instance = await trackService();
      await instance.exportAudio({ ...params, stems: [stem('KICK'), stem('BASS')] });
      expect(await sounded()).toEqual(['bd', 'sawtooth']);
      expect(contexts).toHaveLength(2);
      expect(downloads).toEqual(['song.zip']);
      const { unzipSync } = await import('fflate');
      const files = unzipSync(new Uint8Array(await lastBlob().arrayBuffer()));
      expect(Object.keys(files)).toEqual(['song - KICK.wav', 'song - BASS.wav']);
      for (const file of Object.values(files)) expect(new TextDecoder().decode(file.slice(0, 4))).toBe('RIFF');
    });

    it('mixes a group of tracks into one file (C9)', async () => {
      const instance = await trackService();
      await instance.exportAudio({ ...params, stems: [{ name: 'Drums', tracks: ['KICK', 'BASS'] }, stem('BASS')] });
      expect(await sounded()).toEqual(['bd', 'sawtooth', 'sawtooth']);
      expect(contexts).toHaveLength(2);
      const { unzipSync } = await import('fflate');
      expect(Object.keys(unzipSync(new Uint8Array(await lastBlob().arrayBuffer()))))
        .toEqual(['song - Drums.wav', 'song - BASS.wav']);
    });

    it('reports progress across all tracks without going back (C4)', async () => {
      mp3.mockImplementation(async (_buffer, onProgress: (p: number) => void) => {
        onProgress(0);
        onProgress(1);
        return new Blob(['mp3']);
      });
      const progress: number[] = [];
      const instance = await trackService();
      await instance.exportAudio({
        ...params, format: 'mp3', stems: [stem('KICK'), stem('BASS')], onProgress: (p) => progress.push(p),
      });
      expect(progress).toEqual([0.425, 0.5, 0.925, 1, 1]);
    });

    it('downloads nothing when cancelled during the second track (C5)', async () => {
      const controller = new AbortController();
      const instance = await trackService();
      const render = OfflineContext.prototype.startRendering;
      vi.spyOn(OfflineContext.prototype, 'startRendering').mockImplementation(function (this: OfflineContext) {
        if (contexts.length < 2) return render.call(this);
        controller.abort();
        return new Promise(() => {});
      });
      await expect(instance.exportAudio({ ...params, stems: [stem('KICK'), stem('BASS')], signal: controller.signal }))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(contexts).toHaveLength(2);
      expect(downloads).toEqual([]);
      expect(current?.state).toBe('running');
    });

    it('downloads no partial archive when the second track fails, and can retry (C6)', async () => {
      const instance = await trackService();
      mp3.mockResolvedValueOnce(new Blob(['ok'])).mockRejectedValueOnce(new Error('encoding failed'));
      const job = { ...params, format: 'mp3' as const, stems: [stem('KICK'), stem('BASS')] };
      await expect(instance.exportAudio(job)).rejects.toThrow('encoding failed');
      expect(downloads).toEqual([]);
      expect(current?.state).toBe('running');
      await instance.exportAudio(job);
      expect(downloads).toEqual(['song.zip']);
    });

    it('refuses a track the code no longer has (C7)', async () => {
      const { t } = await import('../../lib/i18n');
      const instance = await trackService();
      await expect(instance.exportAudio({ ...params, stems: [stem('GONE')] })).rejects.toThrow(t('exportTrackMissing'));
      expect(contexts).toHaveLength(0);
      expect(downloads).toEqual([]);
    });

    it('still ducks a track whose trigger is in another one (C8)', async () => {
      const module = await import('superdough');
      const getController = module.getSuperdoughAudioController;
      vi.spyOn(module, 'getSuperdoughAudioController').mockImplementation(() => (
        current instanceof OfflineContext
          ? { nodes: { 2: {} }, duck } as unknown as ReturnType<typeof getController>
          : getController()
      ));
      const instance = await trackService();
      await instance.exportAudio({ ...params, stems: [stem('BASS')] });
      expect(await sounded()).toEqual(['sawtooth']);
      expect(duck.mock.calls).toEqual([[2, 0, undefined, undefined, 0.8]]);
    });
  });

  describe('export v2 millisecond precision, cut semantics, shared cache and preview recovery', () => {
    /** Reads RIFF/WAVE header fields and exact PCM frame count from a WAV Blob. */
    async function parseWavHeader(blob: Blob) {
      const ab = await blob.arrayBuffer();
      const view = new DataView(ab);
      const tag = (offset: number) => new TextDecoder().decode(new Uint8Array(ab, offset, 4));
      const channels = view.getUint16(22, true);
      const sampleRate = view.getUint32(24, true);
      const bitDepth = view.getUint16(34, true);
      const dataBytes = view.getUint32(40, true);
      const frames = dataBytes / (channels * (bitDepth / 8));
      return {
        riff: tag(0),
        wave: tag(8),
        channels,
        sampleRate,
        bitDepth,
        dataBytes,
        frames,
        view,
      };
    }

    /** Creates an OfflineAudioContext fake that renders scheduled superdough onsets into real PCM samples. */
    function installSynthesizingOfflineContext() {
      const created: { channels: number; length: number; sampleRate: number }[] = [];
      let scheduledEvents: { startSec: number; durationSec: number; amp: number }[] = [];

      vi.stubGlobal('OfflineAudioContext', class extends OfflineContext {
        readonly numberOfChannels: number;
        readonly length: number;
        readonly sampleRate: number;
        constructor(channels: number, length: number, sampleRate: number) {
          super();
          this.numberOfChannels = channels;
          this.length = length;
          this.sampleRate = sampleRate;
          created.push({ channels, length, sampleRate });
          scheduledEvents = [];
        }
        async startRendering() {
          if (OfflineContext.failNextRender) {
            OfflineContext.failNextRender = false;
            throw new Error('render failed');
          }
          const left = new Float32Array(this.length);
          const right = new Float32Array(this.length);
          for (const ev of scheduledEvents) {
            const start = Math.max(0, Math.round(ev.startSec * this.sampleRate));
            const end = Math.min(this.length, Math.round((ev.startSec + ev.durationSec) * this.sampleRate));
            for (let i = start; i < end; i += 1) {
              left[i] = Math.min(1, left[i] + ev.amp);
              right[i] = Math.min(1, right[i] + ev.amp);
            }
          }
          this.state = 'closed';
          return {
            numberOfChannels: this.numberOfChannels,
            length: this.length,
            sampleRate: this.sampleRate,
            getChannelData: (ch = 0) => (ch === 0 ? left : right),
          };
        }
      });

      return {
        created,
        recordEvent: (startSec: number, durationSec: number, amp = 0.5) => {
          scheduledEvents.push({ startSec, durationSec, amp });
        },
      };
    }

    it('exports 15s piece trimmed to 0–10s at 48 kHz WAV with exact 480000 frames and no new onset or tail at end', async () => {
      const synth = installSynthesizingOfflineContext();
      const { superdough } = await import('superdough');
      vi.mocked(superdough).mockImplementation(async (val: unknown, time: number, duration: number) => {
        synth.recordEvent(time, duration, (val as { gain?: number }).gain ?? 0.5);
      });

      const cps = 1 / 3; // 5 cycles = 15 seconds; 10 seconds = 10/3 cycles.
      const onsets = [0, 1, 2, 3, 10 / 3, 4]; // 10/3 is exactly at 10.000s boundary and MUST NOT trigger.
      const instance = await service((begin, end) => onsets
        .filter((t) => t >= begin && t <= end)
        .map((t) => ({
          whole: { begin: t },
          duration: 1 / 3,
          hasOnset: () => true,
          ensureObjectValue: () => {},
          value: { s: 'piano', note: t, gain: 0.5 },
        })));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (instance as any).editorInstance.repl.scheduler.cps = cps;

      await instance.exportAudio({
        filename: '雨间翻页',
        startMs: 0,
        endMs: 10000,
        sampleRate: 48000,
        format: 'wav',
      });

      expect(synth.created).toHaveLength(1);
      expect(synth.created[0]).toEqual({ channels: 2, length: 480000, sampleRate: 48000 });
      // Onsets at 0, 1, 2, 3 cycles (< 10/3) scheduled; onset at 10/3 (10.000s) strictly excluded!
      expect(vi.mocked(superdough).mock.calls.map((c: unknown[]) => (c[0] as { note: number }).note)).toEqual([0, 1, 2, 3]);

      const blob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)?.[0] as Blob;
      const wav = await parseWavHeader(blob);
      expect(wav.riff).toBe('RIFF');
      expect(wav.wave).toBe('WAVE');
      expect(wav.channels).toBe(2);
      expect(wav.sampleRate).toBe(48000);
      expect(wav.frames).toBe(480000);
      expect(wav.dataBytes).toBe(480000 * 4);
    });

    it('preserves carry-over sustain across non-zero start cut and trims strictly at end without tail', async () => {
      const synth = installSynthesizingOfflineContext();
      const { superdough } = await import('superdough');
      vi.mocked(superdough).mockImplementation(async (_val: unknown, time: number, duration: number) => {
        synth.recordEvent(time, duration, 0.5);
      });

      // One held chord starting at 0s and sustaining for 6s; user trims [2000ms, 5000ms] at 48 kHz.
      const cps = 0.5; // 2s per cycle
      const instance = await service((begin, end) => (begin <= 0 && end > 0
        ? [{
          whole: { begin: 0 },
          duration: 3, // 3 cycles = 6 seconds -> crosses 2s start AND 5s end!
          hasOnset: () => true,
          ensureObjectValue: () => {},
          value: { s: 'piano', note: 'c4' },
        }]
        : []));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (instance as any).editorInstance.repl.scheduler.cps = cps;

      await instance.exportAudio({
        filename: 'sustain-trim',
        startMs: 2000,
        endMs: 5000,
        sampleRate: 48000,
        format: 'wav',
      });

      // Rendered from 0..5s (240000 frames), sliced to [96000, 240000) -> exact 144000 frames!
      expect(synth.created[0].length).toBe(240000);
      const blob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)?.[0] as Blob;
      const wav = await parseWavHeader(blob);
      expect(wav.frames).toBe(144000);
      // First sample at t=2.000s MUST be non-zero (carry-over sustain from the 0s chord!).
      expect(wav.view.getInt16(44, true)).toBeGreaterThan(10000);
      // Last sample at t=4.99998s is still part of the chord; no extra tail frames past 144000.
      expect(wav.view.getInt16(44 + (144000 - 1) * 4, true)).toBeGreaterThan(10000);
    });

    it('renders equal-length stems preserving leading silence for direct DAW alignment', async () => {
      const { evalScope, stack, s } = await import('@strudel/core');
      await evalScope(import('@strudel/core'), import('@strudel/mini'));
      const synth = installSynthesizingOfflineContext();
      const { superdough } = await import('superdough');
      vi.mocked(superdough).mockImplementation(async (_val: unknown, time: number, duration: number) => {
        synth.recordEvent(time, duration, 0.5);
      });

      const CODE = `setcps(0.5)
stack(
  /* @layer RH */
  s("piano"),
  /* @layer LH */
  s("piano").mask("<0 1>")
)`;
      const mix = stack(s('piano'), s('piano').mask('<0 1>'));
      const instance = await service((begin, end) => mix.queryArc(begin, end));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign((instance as any).editorInstance, { code: CODE });

      await instance.exportAudio({
        filename: '雨间翻页',
        startMs: 0,
        endMs: 4000,
        sampleRate: 48000,
        format: 'wav',
        stems: [
          { name: 'RH', tracks: ['RH'], filename: '01_RH' },
          { name: 'LH', tracks: ['LH'], filename: '02_LH' },
        ],
      });

      const { unzipSync } = await import('fflate');
      const zipBlob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)?.[0] as Blob;
      const files = unzipSync(new Uint8Array(await zipBlob.arrayBuffer()));
      expect(Object.keys(files)).toEqual(['01_RH.wav', '02_LH.wav']);

      const rhWav = await parseWavHeader(new Blob([files['01_RH.wav']]));
      const lhWav = await parseWavHeader(new Blob([files['02_LH.wav']]));
      // Both stems are exact equal length (4s * 48000 = 192000 frames).
      expect(rhWav.frames).toBe(192000);
      expect(lhWav.frames).toBe(192000);
      // RH starts at 0s (non-zero at frame 0); LH enters at cycle 1 = 2s (leading silence at frame 0, non-zero at frame 96000!).
      expect(rhWav.view.getInt16(44, true)).toBeGreaterThan(10000);
      expect(lhWav.view.getInt16(44, true)).toBe(0);
      expect(lhWav.view.getInt16(44 + 96000 * 4, true)).toBeGreaterThan(10000);
    });

    it('reuses a single offline render between clip preview and mix export for identical settings, and invalidates on change', async () => {
      const synth = installSynthesizingOfflineContext();
      const { superdough } = await import('superdough');
      vi.mocked(superdough).mockImplementation(async (_val: unknown, time: number, duration: number) => {
        synth.recordEvent(time, duration, 0.4);
      });

      const sourceStart = vi.fn();
      const makePlaybackLiveCtx = () => ({
        ...liveContext('running'),
        currentTime: 0,
        resume: vi.fn(async () => {}),
        createBuffer: (channels: number, length: number, sampleRate: number) => {
          const data = Array.from({ length: channels }, () => new Float32Array(length));
          return { numberOfChannels: channels, length, sampleRate, getChannelData: (i: number) => data[i] };
        },
        createBufferSource: () => ({
          buffer: null,
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: sourceStart,
          stop: vi.fn(),
        }),
      });
      current = makePlaybackLiveCtx();
      // Ensure rebuilt live contexts also have createBuffer/createBufferSource.
      const superdoughMod = await import('superdough');
      const origSet = superdoughMod.setAudioContext;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(superdoughMod, 'getAudioContext').mockImplementation(() => (current ??= makePlaybackLiveCtx()) as any);
      void origSet;

      const instance = await service(() => [{
        whole: { begin: 0 },
        duration: 1,
        hasOnset: () => true,
        ensureObjectValue: () => {},
        value: { s: 'piano' },
      }]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign((instance as any).editorInstance, { code: 'setcps(0.5)\ns("piano")' });

      const preview = await instance.playRangePreview({
        startMs: 0,
        endMs: 2000,
        sampleRate: 48000,
      });
      expect(preview?.frameCount).toBe(96000);
      expect(sourceStart).toHaveBeenCalledOnce();
      expect(synth.created).toHaveLength(1);

      // Export mix with the exact same range & sample rate -> MUST reuse cache (still 1 offline render total!).
      await instance.exportAudio({
        filename: 'shared-cache',
        startMs: 0,
        endMs: 2000,
        sampleRate: 48000,
        format: 'wav',
      });
      expect(synth.created).toHaveLength(1);

      // Change sampleRate to 44100 -> cache invalidated -> renders once more!
      await instance.exportAudio({
        filename: 'shared-cache-44k',
        startMs: 0,
        endMs: 2000,
        sampleRate: 44100,
        format: 'wav',
      });
      expect(synth.created).toHaveLength(2);
    });

    it('never auto-plays a late preview render after cancellation/range change and restores live AudioContext after cancel or failure', async () => {
      let resolveRender!: (buffer: Awaited<ReturnType<OfflineContext['startRendering']>>) => void;
      vi.spyOn(OfflineContext.prototype, 'startRendering').mockImplementationOnce(
        () => new Promise((resolve) => { resolveRender = resolve; }),
      );
      const sourceStart = vi.fn();
      const makePlaybackLiveCtx = () => ({
        ...liveContext('running'),
        currentTime: 0,
        resume: vi.fn(async () => {}),
        createBuffer: (channels: number, length: number, sampleRate: number) => {
          const data = Array.from({ length: channels }, () => new Float32Array(length));
          return { numberOfChannels: channels, length, sampleRate, getChannelData: (i: number) => data[i] };
        },
        createBufferSource: () => ({
          buffer: null,
          onended: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: sourceStart,
          stop: vi.fn(),
        }),
      });
      current = makePlaybackLiveCtx();
      const superdoughMod = await import('superdough');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      vi.spyOn(superdoughMod, 'getAudioContext').mockImplementation(() => (current ??= makePlaybackLiveCtx()) as any);

      const instance = await service(() => []);
      const controller = new AbortController();
      const previewJob = instance.playRangePreview({
        startMs: 0,
        endMs: 2000,
        sampleRate: 48000,
        signal: controller.signal,
      });

      await vi.waitFor(() => expect(resolveRender).toBeTypeOf('function'));
      // User edits range or closes popover -> aborts in-flight preview.
      controller.abort();
      instance.stopRangePreview();
      const result = await previewJob;
      expect(result).toBeNull();
      // Live context must be restored and running!
      expect(current).not.toBeInstanceOf(OfflineContext);
      expect(current?.state).toBe('running');

      // Late render completes after cancel -> MUST NOT start playback!
      resolveRender({ numberOfChannels: 2, sampleRate: 48000, getChannelData: () => new Float32Array(96000) });
      await Promise.resolve();
      expect(sourceStart).not.toHaveBeenCalled();

      // Now verify failure recovery: offline render fails -> live context still recovers to running!
      OfflineContext.failNextRender = true;
      await expect(instance.playRangePreview({
        startMs: 0,
        endMs: 2000,
        sampleRate: 48000,
      })).rejects.toThrow('render failed');
      expect(current).not.toBeInstanceOf(OfflineContext);
      expect(current?.state).toBe('running');
    });
  });

  describe('monitor volume and mute decoupling regression', () => {
    interface OfflineGainMock {
      gain: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }

    interface LiveGainMock {
      context: { currentTime: number };
      gain: {
        value: number;
        cancelScheduledValues: ReturnType<typeof vi.fn>;
        setTargetAtTime: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }

    /**
     * Installs an OfflineAudioContext + live AudioContext harness that actually applies
     * offline destinationGain * masterGain to the rendered PCM samples, so any regression
     * that feeds live monitor volume into offline masterGain immediately changes PCM bytes.
     */
    async function installMonitorDecouplingHarness() {
      const offlineRenders: {
        masterGainValue: number;
        destGainValue: number;
        lpfHz: number;
        length: number;
        sampleRate: number;
      }[] = [];
      let scheduledEvents: { startSec: number; durationSec: number; amp: number }[] = [];
      let activeOfflineDestGain: OfflineGainMock | null = null;
      let currentLiveDestGain: OfflineGainMock = {
        gain: { value: 1, setTargetAtTime: vi.fn((v: number) => { currentLiveDestGain.gain.value = v; }) },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      let currentLiveLpfNode: { type: string; frequency: { value: number; setTargetAtTime: ReturnType<typeof vi.fn> }; connect: ReturnType<typeof vi.fn> } | null = null;
      const previewPlaybackRecords: {
        bufferChannels: Float32Array[];
        sourceConnects: unknown[];
        gainNode: LiveGainMock;
        gainConnects: unknown[];
        initialGainAtStart: number;
        sourceStop: ReturnType<typeof vi.fn>;
      }[] = [];

      const makeLiveCtx = () => {
        const ctx = {
          ...liveContext('running'),
          currentTime: 0,
          createBiquadFilter: () => {
            const filter = {
              type: 'lowpass',
              frequency: {
                value: 20000,
                setTargetAtTime: vi.fn((hz: number) => { filter.frequency.value = hz; }),
              },
              connect: vi.fn(),
            };
            currentLiveLpfNode = filter;
            return filter;
          },
          resume: vi.fn(async () => {}),
          createGain: vi.fn(() => {
            const gainNode: LiveGainMock = {
              context: ctx,
              gain: {
                value: 1,
                cancelScheduledValues: vi.fn(),
                setTargetAtTime: vi.fn((target: number) => {
                  gainNode.gain.value = target;
                }),
              },
              connect: vi.fn(),
              disconnect: vi.fn(),
            };
            return gainNode;
          }),
          createBuffer: (channels: number, length: number, sampleRate: number) => {
            const data = Array.from({ length: channels }, () => new Float32Array(length));
            return { numberOfChannels: channels, length, sampleRate, getChannelData: (i: number) => data[i] };
          },
          createBufferSource: () => {
            const sourceConnects: unknown[] = [];
            const sourceStop = vi.fn();
            const source = {
              buffer: null as { numberOfChannels: number; getChannelData: (i: number) => Float32Array } | null,
              onended: null as (() => void) | null,
              connect: vi.fn((target: unknown) => { sourceConnects.push(target); }),
              disconnect: vi.fn(),
              start: vi.fn(() => {
                const gainNode = sourceConnects[0] as LiveGainMock;
                const channels: Float32Array[] = [];
                if (source.buffer) {
                  for (let i = 0; i < source.buffer.numberOfChannels; i += 1) {
                    channels.push(new Float32Array(source.buffer.getChannelData(i)));
                  }
                }
                previewPlaybackRecords.push({
                  bufferChannels: channels,
                  sourceConnects: [...sourceConnects],
                  gainNode,
                  gainConnects: gainNode ? gainNode.connect.mock.calls.map((c: unknown[]) => c[0]) : [],
                  initialGainAtStart: gainNode?.gain.value ?? NaN,
                  sourceStop,
                });
              }),
              stop: sourceStop,
            };
            return source;
          },
        };
        return ctx;
      };

      current = makeLiveCtx();

      vi.stubGlobal('OfflineAudioContext', class extends OfflineContext {
        readonly numberOfChannels: number;
        readonly length: number;
        readonly sampleRate: number;
        private createdMasterGain: OfflineGainMock | null = null;
        private createdLpf: { type: string; frequency: { value: number }; connect: ReturnType<typeof vi.fn> } | null = null;

        constructor(channels: number, length: number, sampleRate: number) {
          super();
          this.numberOfChannels = channels;
          this.length = length;
          this.sampleRate = sampleRate;
          scheduledEvents = [];
          activeOfflineDestGain = {
            gain: {
              value: 1,
              setTargetAtTime: vi.fn((v: number) => {
                if (activeOfflineDestGain) activeOfflineDestGain.gain.value = v;
              }),
            },
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
        }

        createGain() {
          const node: OfflineGainMock = {
            gain: {
              value: 1,
              setTargetAtTime: vi.fn((v: number) => { node.gain.value = v; }),
            },
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
          this.createdMasterGain = node;
          return node;
        }

        createBiquadFilter() {
          const lpf = { type: 'lowpass', frequency: { value: 20000 }, connect: vi.fn() };
          this.createdLpf = lpf;
          return lpf;
        }

        async startRendering() {
          const destGainVal = activeOfflineDestGain?.gain.value ?? 1;
          const masterGainVal = this.createdMasterGain?.gain.value ?? 1;
          const effectiveGain = destGainVal * masterGainVal;
          offlineRenders.push({
            masterGainValue: masterGainVal,
            destGainValue: destGainVal,
            lpfHz: this.createdLpf?.frequency.value ?? 20000,
            length: this.length,
            sampleRate: this.sampleRate,
          });
          const left = new Float32Array(this.length);
          const right = new Float32Array(this.length);
          for (const ev of scheduledEvents) {
            const start = Math.max(0, Math.round(ev.startSec * this.sampleRate));
            const end = Math.min(this.length, Math.round((ev.startSec + ev.durationSec) * this.sampleRate));
            for (let i = start; i < end; i += 1) {
              const phase = (i % 64) / 64;
              const sample = (ev.amp * (0.5 + 0.5 * Math.sin(phase * Math.PI * 2))) * effectiveGain;
              left[i] = Math.max(-1, Math.min(1, left[i] + sample));
              right[i] = Math.max(-1, Math.min(1, right[i] + sample * 0.8));
            }
          }
          this.state = 'closed';
          return {
            numberOfChannels: this.numberOfChannels,
            length: this.length,
            sampleRate: this.sampleRate,
            getChannelData: (ch = 0) => (ch === 0 ? left : right),
          };
        }
      });

      const superdoughMod = await import('superdough');
      vi.spyOn(superdoughMod, 'getAudioContext').mockImplementation(() => {
        if (!current) {
          current = makeLiveCtx();
          currentLiveDestGain = {
            gain: { value: 1, setTargetAtTime: vi.fn((v: number) => { currentLiveDestGain.gain.value = v; }) },
            connect: vi.fn(),
            disconnect: vi.fn(),
          };
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return current as any;
      });
      vi.spyOn(superdoughMod, 'getSuperdoughAudioController').mockImplementation(() => (
        current instanceof OfflineContext
          ? { nodes: {}, output: { destinationGain: activeOfflineDestGain } }
          : { nodes: {}, output: { destinationGain: currentLiveDestGain } }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ) as any);
      vi.mocked(superdoughMod.superdough).mockImplementation(async (val: unknown, time: number, duration: number) => {
        const gain = typeof (val as { gain?: number }).gain === 'number' ? (val as { gain: number }).gain : 0.5;
        scheduledEvents.push({ startSec: time, durationSec: duration, amp: gain });
      });

      return {
        offlineRenders,
        previewPlaybackRecords,
        getLiveDestGain: () => currentLiveDestGain,
        getLiveLpfNode: () => currentLiveLpfNode,
        getLiveDestination: () => (current && !(current instanceof OfflineContext) ? current.destination : null),
      };
    }

    /** Extracts raw PCM bytes (after the 44-byte RIFF/WAVE header) and checks non-zero signal. */
    async function extractWavPcmBytes(blob: Blob): Promise<Uint8Array> {
      const ab = await blob.arrayBuffer();
      const bytes = new Uint8Array(ab);
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('RIFF');
      expect(new TextDecoder().decode(bytes.slice(8, 12))).toBe('WAVE');
      return bytes.slice(44);
    }

    function hasNonZeroPcm(pcmBytes: Uint8Array): boolean {
      const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength);
      for (let i = 0; i + 1 < pcmBytes.byteLength; i += 2) {
        if (view.getInt16(i, true) !== 0) return true;
      }
      return false;
    }

    it('exports byte-for-byte identical non-zero PCM for mix WAV, single-stem WAV, and ZIP stems across mute, 0%, 25%, and 100% monitor volume', async () => {
      const { evalScope, stack, s } = await import('@strudel/core');
      await evalScope(import('@strudel/core'), import('@strudel/mini'));
      const harness = await installMonitorDecouplingHarness();

      const CODE = `setcps(0.5)
stack(
  /* @layer RH */
  s("piano").gain(0.6),
  /* @layer LH */
  s("piano").gain(0.4).mask("<0 1>")
)`;
      const mix = stack(s('piano').gain(0.6), s('piano').gain(0.4).mask('<0 1>'));
      const instance = await service((begin, end) => mix.queryArc(begin, end));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign((instance as any).editorInstance, { code: CODE });
      // Also set a non-default master LPF to confirm tonal effects stay intact while monitor volume is decoupled.
      await instance.setMasterLPF(4200);

      // Four monitor states: muted (toggle from 1.0 -> 0), explicit 0%, 25%, 100%.
      const monitorStates: { label: string; apply: () => Promise<void> }[] = [
        { label: 'muted', apply: async () => { await instance.setMasterVolume(1); await instance.setMasterVolume(0); } },
        { label: 'vol-0', apply: async () => { await instance.setMasterVolume(0); } },
        { label: 'vol-25', apply: async () => { await instance.setMasterVolume(0.25); } },
        { label: 'vol-100', apply: async () => { await instance.setMasterVolume(1); } },
      ];

      const mixPcms: Uint8Array[] = [];
      const singleStemPcms: Uint8Array[] = [];
      const zipStemPcms: Record<string, Uint8Array>[] = [];
      const { unzipSync } = await import('fflate');

      for (const state of monitorStates) {
        await state.apply();

        // Force fresh offline render per state for mix by clearing cachedMixRender,
        // proving offline render itself (not merely cache reuse) yields identical unity-gain PCM.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (instance as any).cachedMixRender = null;

        await instance.exportAudio({
          filename: `mix-${state.label}`,
          startMs: 0,
          endMs: 4000,
          sampleRate: 48000,
          format: 'wav',
        });
        const mixBlob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob;
        const mixPcm = await extractWavPcmBytes(mixBlob);
        expect(hasNonZeroPcm(mixPcm), `${state.label} mix PCM must be non-zero`).toBe(true);
        mixPcms.push(mixPcm);

        await instance.exportAudio({
          filename: `single-${state.label}`,
          startMs: 0,
          endMs: 4000,
          sampleRate: 48000,
          format: 'wav',
          stems: [{ name: 'RH', tracks: ['RH'], filename: `single-${state.label}_RH` }],
        });
        const singleBlob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob;
        const singlePcm = await extractWavPcmBytes(singleBlob);
        expect(hasNonZeroPcm(singlePcm), `${state.label} single-stem PCM must be non-zero`).toBe(true);
        singleStemPcms.push(singlePcm);

        await instance.exportAudio({
          filename: `stems-${state.label}`,
          startMs: 0,
          endMs: 4000,
          sampleRate: 48000,
          format: 'wav',
          stems: [
            { name: 'RH', tracks: ['RH'], filename: '01_RH' },
            { name: 'LH', tracks: ['LH'], filename: '02_LH' },
          ],
        });
        const zipBlob = vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob;
        const files = unzipSync(new Uint8Array(await zipBlob.arrayBuffer()));
        expect(Object.keys(files)).toEqual(['01_RH.wav', '02_LH.wav']);
        const rhPcm = await extractWavPcmBytes(new Blob([files['01_RH.wav']]));
        const lhPcm = await extractWavPcmBytes(new Blob([files['02_LH.wav']]));
        expect(hasNonZeroPcm(rhPcm), `${state.label} ZIP RH PCM must be non-zero`).toBe(true);
        expect(hasNonZeroPcm(lhPcm), `${state.label} ZIP LH PCM must be non-zero`).toBe(true);
        // LH enters at cycle 1 (2s): leading silence at sample 0 is still preserved!
        expect(new DataView(lhPcm.buffer, lhPcm.byteOffset, lhPcm.byteLength).getInt16(0, true)).toBe(0);
        zipStemPcms.push({ '01_RH.wav': rhPcm, '02_LH.wav': lhPcm });
      }

      // Every offline render MUST have used unity masterGain (1.0) and preserved LPF (4200 Hz).
      expect(harness.offlineRenders.length).toBe(4 * 4); // 4 states * (1 mix + 1 single + 2 zip stems)
      for (const render of harness.offlineRenders) {
        expect(render.masterGainValue).toBe(1);
        expect(render.destGainValue).toBe(1);
        expect(render.lpfHz).toBe(4200);
      }

      // Byte-for-byte exact equality across muted, 0%, 25%, and 100%!
      for (let i = 1; i < monitorStates.length; i += 1) {
        expect(mixPcms[i]).toEqual(mixPcms[0]);
        expect(singleStemPcms[i]).toEqual(singleStemPcms[0]);
        expect(zipStemPcms[i]['01_RH.wav']).toEqual(zipStemPcms[0]['01_RH.wav']);
        expect(zipStemPcms[i]['02_LH.wav']).toEqual(zipStemPcms[0]['02_LH.wav']);
      }
      // Single-stem RH WAV matches ZIP's 01_RH.wav byte-for-byte as well.
      expect(singleStemPcms[0]).toEqual(zipStemPcms[0]['01_RH.wav']);
    });

    it('keeps preview source PCM, waveform cache, and shared render cache key invariant across monitor mute/volume switches without re-rendering', async () => {
      const harness = await installMonitorDecouplingHarness();
      const instance = await service(() => [{
        whole: { begin: 0 },
        duration: 1,
        hasOnset: () => true,
        ensureObjectValue: () => {},
        value: { s: 'piano', gain: 0.6 },
      }]);
      const CODE = 'setcps(0.5)\ns("piano").gain(0.6)';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign((instance as any).editorInstance, { code: CODE });

      // Start muted -> first preview triggers 1 offline render at unity gain.
      await instance.setMasterVolume(0);
      const previewMuted = await instance.playRangePreview({ startMs: 0, endMs: 2000, sampleRate: 48000 });
      expect(previewMuted).not.toBeNull();
      expect(harness.offlineRenders).toHaveLength(1);
      expect(harness.offlineRenders[0].masterGainValue).toBe(1);
      expect(previewMuted!.channels[0].some((s) => Math.abs(s) > 0.1)).toBe(true);

      const cachedAtMuted = instance.getCachedMixWaveform({ code: CODE, startMs: 0, endMs: 2000, sampleRate: 48000 });
      expect(cachedAtMuted).not.toBeNull();

      // Switch to 0%, 25%, 100%, and back to muted -> cache MUST stay hot (zero re-renders) and waveform PCM identical!
      for (const vol of [0, 0.25, 1, 0]) {
        await instance.setMasterVolume(vol);
        const cached = instance.getCachedMixWaveform({ code: CODE, startMs: 0, endMs: 2000, sampleRate: 48000 });
        expect(cached).not.toBeNull();
        expect(cached!.fullChannels[0]).toEqual(cachedAtMuted!.fullChannels[0]);
        expect(cached!.fullChannels[1]).toEqual(cachedAtMuted!.fullChannels[1]);

        const preview = await instance.playRangePreview({ startMs: 0, endMs: 2000, sampleRate: 48000 });
        expect(preview).not.toBeNull();
        expect(preview!.channels[0]).toEqual(previewMuted!.channels[0]);
        expect(preview!.fullChannels[0]).toEqual(previewMuted!.fullChannels[0]);
      }

      // Mix export at muted and 100% reuses the exact same cached render (still 1 offline render total!).
      await instance.setMasterVolume(0);
      await instance.exportAudio({ filename: 'cached-muted', startMs: 0, endMs: 2000, sampleRate: 48000, format: 'wav' });
      const mutedWav = await extractWavPcmBytes(vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob);

      await instance.setMasterVolume(1);
      await instance.exportAudio({ filename: 'cached-full', startMs: 0, endMs: 2000, sampleRate: 48000, format: 'wav' });
      const fullWav = await extractWavPcmBytes(vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob);

      expect(harness.offlineRenders).toHaveLength(1);
      expect(hasNonZeroPcm(mutedWav)).toBe(true);
      expect(mutedWav).toEqual(fullWav);
    });

    it('applies monitor volume exactly once on playRangePreview output, tracks live volume changes, and never auto-unmutes', async () => {
      const harness = await installMonitorDecouplingHarness();
      const instance = await service(() => [{
        whole: { begin: 0 },
        duration: 1,
        hasOnset: () => true,
        ensureObjectValue: () => {},
        value: { s: 'piano', gain: 0.6 },
      }]);
      const CODE = 'setcps(0.5)\ns("piano").gain(0.6)';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      Object.assign((instance as any).editorInstance, { code: CODE });

      // 1. Muted (0) -> preview buffer has full-scale PCM, output gain is 0, applied once, and player stays muted.
      await instance.setMasterVolume(0);
      await instance.playRangePreview({ startMs: 0, endMs: 2000, sampleRate: 48000 });
      const mutedPlayback = harness.previewPlaybackRecords.at(-1)!;
      expect(mutedPlayback.initialGainAtStart).toBe(0);
      expect(mutedPlayback.sourceConnects).toEqual([mutedPlayback.gainNode]);
      expect(mutedPlayback.gainConnects).toEqual([harness.getLiveDestination()]);
      expect(mutedPlayback.gainNode).not.toBe(harness.getLiveDestGain());
      expect(mutedPlayback.bufferChannels[0].some((s) => Math.abs(s) > 0.1)).toBe(true);
      // After offline render + rebuildMasterChain, live player destinationGain MUST remain muted (0), never auto-unmuted!
      expect(harness.getLiveDestGain().gain.value).toBe(0);

      // 2. 25% -> output gain is exactly 0.25 (NOT 0.0625 squared!), buffer PCM identical to muted preview.
      await instance.setMasterVolume(0.25);
      await instance.playRangePreview({ startMs: 0, endMs: 2000, sampleRate: 48000 });
      const quarterPlayback = harness.previewPlaybackRecords.at(-1)!;
      expect(quarterPlayback.initialGainAtStart).toBe(0.25);
      expect(quarterPlayback.sourceConnects).toEqual([quarterPlayback.gainNode]);
      expect(quarterPlayback.gainConnects).toEqual([harness.getLiveDestination()]);
      expect(quarterPlayback.bufferChannels[0]).toEqual(mutedPlayback.bufferChannels[0]);

      // 3. 100% -> output gain is exactly 1.0, buffer PCM identical.
      await instance.setMasterVolume(1);
      await instance.playRangePreview({ startMs: 0, endMs: 2000, sampleRate: 48000 });
      const fullPlayback = harness.previewPlaybackRecords.at(-1)!;
      expect(fullPlayback.initialGainAtStart).toBe(1);
      expect(fullPlayback.bufferChannels[0]).toEqual(mutedPlayback.bufferChannels[0]);

      // 4. Mid-playback monitor adjustment updates the active preview gain node live without restarting render.
      await instance.setMasterVolume(0.25);
      expect(fullPlayback.gainNode.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.25, 0, 0.02);
      expect(fullPlayback.gainNode.gain.value).toBe(0.25);
      await instance.setMasterVolume(0);
      expect(fullPlayback.gainNode.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.02);
      expect(fullPlayback.gainNode.gain.value).toBe(0);

      // 5. Stopping preview disconnects the preview gain node so subsequent volume changes do not touch stale nodes.
      instance.stopRangePreview();
      expect(fullPlayback.gainNode.disconnect).toHaveBeenCalledOnce();
      const callsBefore = fullPlayback.gainNode.gain.setTargetAtTime.mock.calls.length;
      await instance.setMasterVolume(0.8);
      expect(fullPlayback.gainNode.gain.setTargetAtTime.mock.calls.length).toBe(callsBefore);
    });

    it('ignores live setMasterVolume calls while an offline render is in flight so mid-render mute cannot zero the export', async () => {
      const harness = await installMonitorDecouplingHarness();
      let releaseRender!: () => void;
      const renderGate = new Promise<void>((resolve) => { releaseRender = resolve; });
      const origStart = OfflineAudioContext.prototype.startRendering;
      vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockImplementationOnce(async function (this: OfflineAudioContext) {
        await renderGate;
        return origStart.call(this);
      });

      const instance = await service(() => [{
        whole: { begin: 0 },
        duration: 1,
        hasOnset: () => true,
        ensureObjectValue: () => {},
        value: { s: 'piano', gain: 0.6 },
      }]);

      await instance.setMasterVolume(1);
      const exportJob = instance.exportAudio({
        filename: 'mid-render-mute',
        startMs: 0,
        endMs: 2000,
        sampleRate: 48000,
        format: 'wav',
      });
      await vi.waitFor(() => expect(current).toBeInstanceOf(OfflineAudioContext));

      // User clicks mute while export is rendering -> offline graph MUST stay at unity gain,
      // and rebuilt live graph MUST pick up the new muted state (0) afterward.
      await instance.setMasterVolume(0);
      releaseRender();
      await exportJob;

      expect(harness.offlineRenders).toHaveLength(1);
      expect(harness.offlineRenders[0].destGainValue).toBe(1);
      expect(harness.offlineRenders[0].masterGainValue).toBe(1);
      const wavPcm = await extractWavPcmBytes(vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob);
      expect(hasNonZeroPcm(wavPcm)).toBe(true);
      expect(harness.getLiveDestGain().gain.value).toBe(0);
    });

    it.each([
      { outcome: 'success' as const, label: '25% -> muted + LPF 20000 -> 1350', initialVol: 0.25, nextVol: 0, initialLpf: 20000, nextLpf: 1350 },
      { outcome: 'success' as const, label: 'muted -> 25% + LPF 1350 -> 20000', initialVol: 0, nextVol: 0.25, initialLpf: 1350, nextLpf: 20000 },
      { outcome: 'cancel' as const, label: '25% -> muted + LPF 20000 -> 1350', initialVol: 0.25, nextVol: 0, initialLpf: 20000, nextLpf: 1350 },
      { outcome: 'cancel' as const, label: 'muted -> 25% + LPF 1350 -> 20000', initialVol: 0, nextVol: 0.25, initialLpf: 1350, nextLpf: 20000 },
      { outcome: 'failure' as const, label: '25% -> muted + LPF 20000 -> 1350', initialVol: 0.25, nextVol: 0, initialLpf: 20000, nextLpf: 1350 },
      { outcome: 'failure' as const, label: 'muted -> 25% + LPF 1350 -> 20000', initialVol: 0, nextVol: 0.25, initialLpf: 1350, nextLpf: 20000 },
    ])(
      'preserves latest mid-export monitor volume and LPF across $outcome ($label) and applies them to live graph and next preview',
      async ({ outcome, initialVol, nextVol, initialLpf, nextLpf }) => {
        const harness = await installMonitorDecouplingHarness();
        let releaseRender!: () => void;
        let rejectRender!: (err: Error) => void;
        const renderGate = new Promise<void>((resolve, reject) => {
          releaseRender = resolve;
          rejectRender = reject;
        });
        const origStart = OfflineAudioContext.prototype.startRendering;
        vi.spyOn(OfflineAudioContext.prototype, 'startRendering').mockImplementationOnce(async function (this: OfflineAudioContext) {
          await renderGate;
          return origStart.call(this);
        });

        const instance = await service(() => [{
          whole: { begin: 0 },
          duration: 1,
          hasOnset: () => true,
          ensureObjectValue: () => {},
          value: { s: 'piano', gain: 0.6 },
        }]);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        Object.assign((instance as any).editorInstance, { code: 'setcps(0.5)\ns("piano").gain(0.6)' });

        await instance.setMasterVolume(initialVol);
        await instance.setMasterLPF(initialLpf);

        const controller = new AbortController();
        const exportJob = instance.exportAudio({
          filename: `mid-switch-${outcome}`,
          startMs: 0,
          endMs: 2000,
          sampleRate: 48000,
          format: 'wav',
          signal: controller.signal,
        });
        await vi.waitFor(() => expect(current).toBeInstanceOf(OfflineAudioContext));

        // Switch BOTH monitor volume and master LPF while offline rendering is in flight.
        await instance.setMasterVolume(nextVol);
        await instance.setMasterLPF(nextLpf);

        if (outcome === 'success') {
          releaseRender();
          await exportJob;
          expect(harness.offlineRenders).toHaveLength(1);
          expect(harness.offlineRenders[0].destGainValue).toBe(1);
          expect(harness.offlineRenders[0].masterGainValue).toBe(1);
          expect(harness.offlineRenders[0].lpfHz).toBe(initialLpf);
          const wavPcm = await extractWavPcmBytes(vi.mocked(URL.createObjectURL).mock.calls.at(-1)![0] as Blob);
          expect(hasNonZeroPcm(wavPcm)).toBe(true);
        } else if (outcome === 'cancel') {
          const assertion = expect(exportJob).rejects.toMatchObject({ name: 'AbortError' });
          controller.abort();
          await assertion;
          releaseRender();
          await Promise.resolve();
          expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
        } else {
          const assertion = expect(exportJob).rejects.toThrow('injected render failure');
          rejectRender(new Error('injected render failure'));
          await assertion;
          expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
        }

        // Live audio graph MUST be restored with the LATEST monitor volume & LPF (never reverted to initialVol/initialLpf).
        expect(current).not.toBeInstanceOf(OfflineContext);
        expect(current?.state).toBe('running');
        expect(harness.getLiveDestGain().gain.value).toBe(nextVol);
        expect(harness.getLiveLpfNode()?.frequency.value).toBe(nextLpf);

        // Next clip preview MUST start with the LATEST monitor gain (nextVol) and render with the LATEST LPF (nextLpf).
        await instance.playRangePreview({
          startMs: 0,
          endMs: 2000,
          sampleRate: 48000,
        });
        const nextPreview = harness.previewPlaybackRecords.at(-1)!;
        expect(nextPreview.initialGainAtStart).toBe(nextVol);
        expect(harness.offlineRenders.at(-1)?.lpfHz).toBe(nextLpf);
        expect(harness.getLiveDestGain().gain.value).toBe(nextVol);
        expect(harness.getLiveLpfNode()?.frequency.value).toBe(nextLpf);
      },
    );
  });
});
