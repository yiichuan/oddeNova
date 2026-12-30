import { candidateSoundIds, findCandidateSound, keepCandidateSoundMarkers } from '../lib/conversation-sounds';
import { hummingTakes } from '../lib/humming-transfer';
import { HUMMING_WAVEFORM_SAMPLE_RATE } from '../lib/humming-waveform';
import { encodeWav16 } from '../lib/wav';
import { isWebSearchEnabled } from '../lib/web-search-preference';
import type { ConversationRequest } from './llm';
import { t } from '../lib/i18n';
import type { SystemNoticeKey } from '../lib/system-notice';

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export type CodexMaterialErrorCode = 'invalid_image' | 'unknown_take' | 'humming_failed' | 'material_unavailable';

const MATERIAL_CODE_TO_NOTICE: Readonly<Record<CodexMaterialErrorCode, SystemNoticeKey>> = {
  invalid_image: 'codexImageReadFailed',
  unknown_take: 'codexRecordingNotFound',
  humming_failed: 'codexHummingFailed',
  material_unavailable: 'codexMaterialUnavailable',
};

export class CodexMaterialError extends Error {
  readonly code: CodexMaterialErrorCode;
  readonly systemNotice: SystemNoticeKey;

  constructor(code: CodexMaterialErrorCode, uiLanguage?: string) {
    const notice = MATERIAL_CODE_TO_NOTICE[code];
    super(t(notice, uiLanguage));
    this.name = 'CodexMaterialError';
    this.code = code;
    this.systemNotice = notice;
  }
}

export async function codexMaterials(request: ConversationRequest, audioIds?: string[]) {
  const { signal, ownerKey, onProgress, uiLanguage } = request;
  const web = isWebSearchEnabled();
  const images: string[] = [];
  const recordings: string[] = [];
  if (request.images?.length) {
    onProgress?.({ kind: 'router_stage', stage: 'image' });
    const { imageUrl } = await import('../lib/image-attachments');
    for (const image of request.images) {
      const response = await fetch(await imageUrl(image), { signal, credentials: 'omit' });
      if (!response.ok) throw new CodexMaterialError('invalid_image', uiLanguage);
      const blob = await response.blob();
      if (blob.size !== image.size) throw new CodexMaterialError('invalid_image', uiLanguage);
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
      if (!asset) throw new CodexMaterialError('unknown_take', uiLanguage);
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
