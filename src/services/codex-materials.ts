import { candidateSoundIds, findCandidateSound, keepCandidateSoundMarkers } from '../lib/conversation-sounds';
import { hummingTakes } from '../lib/humming-transfer';
import { HUMMING_WAVEFORM_SAMPLE_RATE } from '../lib/humming-waveform';
import { encodeWav16 } from '../lib/wav';
import { isWebSearchEnabled } from '../lib/web-search-preference';
import type { ConversationRequest } from './llm';
import { zh } from '../lib/i18n';

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export class CodexMaterialError extends Error {}

export async function codexMaterials(request: ConversationRequest, audioIds?: string[]) {
  const { signal, ownerKey, onProgress } = request;
  const web = isWebSearchEnabled();
  const images: string[] = [];
  const recordings: string[] = [];
  if (request.images?.length) {
    onProgress?.({ kind: 'router_stage', stage: 'image' });
    const { imageUrl } = await import('../lib/image-attachments');
    for (const image of request.images) {
      const response = await fetch(await imageUrl(image), { signal, credentials: 'omit' });
      if (!response.ok) throw new CodexMaterialError(zh ? '无法读取图片，请重新上传。' : 'Please attach the image again.');
      const blob = await response.blob();
      if (blob.size !== image.size) throw new CodexMaterialError(zh ? '图片大小不符。' : 'Unexpected image size.');
      images.push(await dataUrl(blob.slice(0, blob.size, 'image/jpeg')));
    }
  }
  if (request.humming) {
    onProgress?.({ kind: 'router_stage', stage: 'humming' });
    const { getHummingAsset } = await import('../lib/humming-storage');
    const { decodeHummingRecording, resampleMono } = await import('./humming-audio');
    for (const take of hummingTakes(request.humming)) {
      if (audioIds && !audioIds.includes(take.id)) continue;
      const asset = ownerKey && await getHummingAsset(ownerKey, take.id);
      signal.throwIfAborted();
      if (!asset) throw new CodexMaterialError(zh ? '此设备上找不到哼唱录音，请重新录制。' : 'Recording unavailable on this device. Please record again.');
      const pcm = await decodeHummingRecording(asset.blob);
      signal.throwIfAborted();
      const rate = HUMMING_WAVEFORM_SAMPLE_RATE;
      const wav = encodeWav16([resampleMono(pcm.samples, pcm.sampleRate, rate)], rate);
      recordings.push(await dataUrl(new Blob([wav], { type: 'audio/wav' })));
    }
  }
  const menu = request.history?.findLast(m => m.role === 'assistant' && candidateSoundIds(m.content).length);
  const choices = menu ? candidateSoundIds(menu.content).slice(0, 32) : [];
  return { web, images, recordings, choices };
}

export async function playableAnswer(answer: string) {
  const ids = candidateSoundIds(answer).slice(0, 32);
  if (!ids.length) return keepCandidateSoundMarkers(answer);
  const allowed = new Set<string>();
  await Promise.all(ids.map(async id => {
    if (await findCandidateSound(id).catch(() => undefined)) allowed.add(id);
  }));
  return keepCandidateSoundMarkers(answer, allowed);
}
