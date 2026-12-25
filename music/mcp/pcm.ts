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
