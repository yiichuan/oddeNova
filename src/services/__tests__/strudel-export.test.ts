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
    return { numberOfChannels: 2, sampleRate: 48000, getChannelData: () => new Float32Array(8) };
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
});
