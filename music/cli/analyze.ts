import FFT from 'fft.js';

// PCM16 RIFF files, including extra LIST and metadata chunks.
export function readPcm16(wav: Buffer) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE')
    throw Error('需要 RIFF WAV 文件');
  let pcm: Buffer | undefined,
    rate = 0,
    channels = 0;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const tag = wav.toString('ascii', offset, offset + 4);
    const length = wav.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > wav.length) throw Error('WAV 文件不完整');
    if (tag === 'fmt ') {
      if (length < 16 || wav.readUInt16LE(offset) !== 1 || wav.readUInt16LE(offset + 14) !== 16)
        throw Error('仅支持 PCM16 WAV');
      channels = wav.readUInt16LE(offset + 2);
      rate = wav.readUInt32LE(offset + 4);
    }
    if (tag === 'data') pcm = wav.subarray(offset, offset + length);
    offset += length + (length % 2);
  }
  if (!pcm?.length || ![1, 2].includes(channels) || !rate || pcm.length % (2 * channels))
    throw Error('需要单声道或立体声 PCM16 数据');
  return { pcm, rate, channels };
}

export function analyze(wav: Buffer) {
  const { pcm, rate, channels } = readPcm16(wav);
  const frames = pcm.length / (2 * channels);
  const size = 4096,
    fft = new FFT(size),
    out = fft.createComplexArray();
  const window = Float64Array.from(
    { length: size },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
  );
  const input = new Float64Array(size);
  let power = 0,
    peak = 0,
    fullScaleSamples = 0,
    silentFrames = 0;
  const bands = [0, 0, 0];
  for (let start = 0; start < frames; start += size) {
    let block = 0;
    const count = Math.min(size, frames - start);
    for (let ch = 0; ch < channels; ch++) {
      input.fill(0);
      for (let i = 0; i < count; i++) {
        const raw = pcm.readInt16LE(2 * ((start + i) * channels + ch));
        const x = raw / 32768;
        if (raw === 32767 || raw === -32768) fullScaleSamples++;
        peak = Math.max(peak, Math.abs(x));
        block += x * x;
        input[i] = x * window[i];
      }
      fft.realTransform(out, input);
      for (let i = 1; i <= size / 2; i++) {
        const hz = (i * rate) / size;
        bands[hz < 250 ? 0 : hz < 4000 ? 1 : 2] += out[2 * i] ** 2 + out[2 * i + 1] ** 2;
      }
    }
    power += block;
    if (block / (count * channels) < 1e-6) silentFrames += count;
  }
  const db = (x: number) => (x ? Number((20 * Math.log10(x)).toFixed(2)) : null);
  const total = bands.reduce((a, b) => a + b, 0);
  const [low, mid, high] = bands.map((x) => (total ? Number((x / total).toFixed(4)) : 0));
  return {
    sampleRate: rate,
    channels,
    seconds: frames / rate,
    peakDbFS: db(peak),
    rmsDbFS: db(Math.sqrt(power / frames / channels)),
    fullScaleSamples,
    possibleClipping: fullScaleSamples > 0,
    silentSeconds: silentFrames / rate,
    energyRatio: { low, mid, high },
  };
}
