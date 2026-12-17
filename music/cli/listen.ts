import { listenRange } from './listen-range';
import { Mp3Encoder } from '@breezystack/lamejs';
import { readPcm16 } from './analyze';

export { defaultSeconds, maxSeconds, maxEnd, listenRange } from './listen-range';

// Render through the excerpt end first, retaining prior attacks and effect tails.
export function excerpt(wav: Buffer, start: number, seconds: number) {
  listenRange(start, seconds);
  const { pcm, rate, channels } = readPcm16(wav);
  const stride = channels * 2;
  const first = Math.round(start * rate);
  const end = Math.round((start + seconds) * rate);
  if (end * stride > pcm.length || ![44100, 48000].includes(rate))
    throw Error('试听片段不完整或采样率不支持');
  const encoder = new Mp3Encoder(channels, rate, 160);
  const chunks: Buffer[] = [];
  for (let frame = first; frame < end; frame += 1152) {
    const count = Math.min(1152, end - frame);
    const left = new Int16Array(count);
    const right = channels === 2 ? new Int16Array(count) : left;
    for (let i = 0; i < count; i++) {
      const pos = (frame + i) * stride;
      left[i] = pcm.readInt16LE(pos);
      if (channels === 2) right[i] = pcm.readInt16LE(pos + 2);
    }
    chunks.push(Buffer.from(encoder.encodeBuffer(left, right)));
  }
  chunks.push(Buffer.from(encoder.flush()));
  return Buffer.concat(chunks);
}
