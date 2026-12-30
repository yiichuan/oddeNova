import { userContent, type ImageAttachment } from '../lib/image-attachments';
import { t } from '../lib/i18n';
import { getAccessToken } from './auth-service';

const observations = new WeakMap<ImageAttachment, { key: string; text: string }>();

/** What a vision model saw in some images, looked at for one request. */
export interface ImageDescription {
  /** Absent when none of the images could be loaded. */
  observation?: string;
  /** Images that have expired or could not be found. */
  missing: number;
}

/**
 * Has a vision model look at the images for `focus` (the request that says
 * what to look for). The same images and focus are looked at only once.
 */
export async function describeImages(
  images: ImageAttachment[],
  focus: string,
  signal?: AbortSignal,
): Promise<ImageDescription> {
  const firstImage = images[0];
  if (!firstImage) return { missing: 0 };

  signal?.throwIfAborted();
  const content = await userContent(focus, images);
  if (typeof content === 'string') return { missing: 0 };

  const missing = content.slice(1).filter(block => block.type === 'text').length;
  if (!content.some(block => block.type === 'image_url')) return { missing };

  const accessToken = await getAccessToken();
  if (!accessToken) throw new Error(t('imageUnderstandingSignInRequired'));
  signal?.throwIfAborted();

  const key = JSON.stringify([focus, images.map(image => [image.id, image.path, image.publicUrl]), missing]);
  const cached = observations.get(firstImage);
  if (cached?.key === key) return { observation: cached.text, missing };

  const errorMessage = t('imageUnderstandingFailed');
  let status: number;
  let result: {
    code?: unknown;
    error?: unknown;
    choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>;
  };
  try {
    const response = await fetch('/api/official/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content }] }),
      signal,
    });
    status = response.status;
    result = await response.json();
  } catch {
    signal?.throwIfAborted();
    throw new Error(errorMessage);
  }
  if (status < 200 || status >= 300) {
    if (result?.code === 'VISION_AUTH_UNAVAILABLE') {
      throw new Error(t('imageUnderstandingAuthUnavailable'));
    }
    if (status === 401 && result?.error === 'Unauthorized') {
      throw new Error(t('imageUnderstandingSessionExpired'));
    }
    if (result?.code === 'VISION_LIMIT_REACHED') {
      throw new Error(t('imageUnderstandingLimitReached'));
    }
    if (result?.code === 'VISION_UPSTREAM_UNAVAILABLE') {
      throw new Error(t('imageUnderstandingUnavailable'));
    }
    throw new Error(errorMessage);
  }
  const choice = result?.choices?.[0];
  const extracted = choice?.message?.content;
  if (typeof extracted !== 'string' || !extracted.trim() || choice?.finish_reason === 'length') {
    throw new Error(errorMessage);
  }
  const observation = extracted.trim();
  observations.set(firstImage, { key, text: observation });
  return { observation, missing };
}
