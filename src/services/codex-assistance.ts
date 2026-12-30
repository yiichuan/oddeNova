import type { Assistance } from '../../shared/codex-run';
import { normalizeWebUrl, userWebUrls } from '../../shared/web-reader';
import { isValidCandidateSoundId, findCandidateSound } from '../lib/conversation-sounds';
import { getStrudelLoopCycles } from '../lib/strudel-timing';
import { hummingTakes } from '../lib/humming-transfer';
import type { SystemNoticeKey } from '../lib/system-notice';
import { numberConversationImages, numberHummingTakes, type ConversationRequest } from './conversation';
import { codexMaterials } from './codex-materials';
import { readWebImageWithCache, readWebPage } from './web-reader';

function assistanceError(code: string, systemNotice: SystemNoticeKey) {
  const error = Error(code) as Error & { code?: string; systemNotice?: SystemNoticeKey };
  error.code = code;
  error.systemNotice = systemNotice;
  return error;
}

// Resolve identifiers against the captured turn, never against paths, URLs of
// uploaded files, code or a recording owner supplied by the remote service.
export async function assistRun(request: ConversationRequest, operation: Assistance, web: boolean) {
  const { signal, ref, history, images, earlierHumming, humming, ownerKey } = request;
  signal.throwIfAborted();
  const urls = web ? undefined : userWebUrls(request.text);
  const authorize = (raw: string) => {
    const url = normalizeWebUrl(raw);
    if (!url || (urls && !urls.includes(url))) throw assistanceError('link_not_authorized', 'codexMaterialUnavailable');
    return url;
  };
  switch (operation.kind) {
    case 'media': {
      const { images: pictures, recordings } = await codexMaterials({ ...request,
        images: operation.images ? images : undefined, humming: operation.audio ? humming : undefined }, operation.audioIds);
      return { images: pictures, recordings };
    }
    case 'take': {
      const permitted = numberHummingTakes(earlierHumming, ref.messageId, humming).find(item => item.id === operation.id);
      if (!permitted || !ownerKey) throw assistanceError('unknown_take', 'codexRecordingNotFound');
      const source = permitted.from === 'this message' ? humming
        : earlierHumming?.find(item => item.messageId === permitted.messageId)?.humming;
      const take = hummingTakes(source)[permitted.index];
      if (!take || take.id !== operation.id) throw assistanceError('unknown_take', 'codexRecordingNotFound');
      return (await import('./humming-reader')).readHummingTake(take, ownerKey, signal);
    }
    case 'images': {
      const offered = numberConversationImages(history, images);
      const chosen = operation.ids.map(id => offered.find(item => item.attachment.id === id)?.attachment);
      if (!chosen.length || chosen.length > offered.length || chosen.some(item => !item))
        throw assistanceError('unknown_image', 'codexImageReadFailed');
      return (await import('./image-understanding')).describeImages(chosen.filter(item => !!item), operation.focus, signal);
    }
    case 'piece': {
      const { code } = request.current;
      if (!code.trim()) throw assistanceError('empty_piece', 'codexMaterialUnavailable');
      const result = await (await import('./strudel')).soundingEvents(code, Math.max(1, Math.ceil(getStrudelLoopCycles(code))));
      signal.throwIfAborted();
      return result;
    }
    case 'sound':
      if (!isValidCandidateSoundId(operation.id)) throw assistanceError('invalid_sound', 'codexMaterialUnavailable');
      return findCandidateSound(operation.id);
    case 'page': return readWebPage(authorize(operation.url), signal, urls);
    case 'image': return readWebImageWithCache({ url: authorize(operation.url), focus: operation.focus,
      page: operation.page && authorize(operation.page), allowedUrls: urls }, signal);
    default: throw assistanceError('unknown_assistance', 'codexMaterialUnavailable');
  }
}
