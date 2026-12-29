import { imageOwner, type ImageOwner } from './image-owner';
import { requireSupabase } from '../services/auth-service';

import type { ImageAttachment, UserContent } from './image-types';
export type { ImageAttachment, UserContent } from './image-types';
const BUCKET = 'chat-images';

export type ImageAttachmentErrorCode =
  | 'sign_in_required'
  | 'owner_changed'
  | 'unsupported_type'
  | 'file_too_large'
  | 'compressed_too_large'
  | 'processing_failed'
  | 'upload_failed'
  | 'shared_unavailable';

export class ImageAttachmentError extends Error {
  readonly code: ImageAttachmentErrorCode;

  constructor(code: ImageAttachmentErrorCode, cause?: unknown) {
    super(code, cause !== undefined ? { cause } : undefined);
    this.name = 'ImageAttachmentError';
    this.code = code;
  }
}

export function isImageAttachmentError(
  error: unknown,
  code?: ImageAttachmentErrorCode,
): error is ImageAttachmentError {
  if (!(error instanceof ImageAttachmentError)) return false;
  return code === undefined || error.code === code;
}

const IMAGE_ERROR_TO_I18N: Readonly<Record<ImageAttachmentErrorCode, string>> = {
  sign_in_required: 'chatImageSignInRequired',
  owner_changed: 'chatImageOwnerChanged',
  unsupported_type: 'chatImageUnsupportedType',
  file_too_large: 'chatImageTooLarge',
  compressed_too_large: 'chatImageCompressedTooLarge',
  processing_failed: 'chatImageProcessingFailed',
  upload_failed: 'chatImageUploadFailed',
  shared_unavailable: 'chatImageSharedUnavailable',
};

export function mapImageAttachmentErrorKey(error: unknown): string {
  if (error instanceof ImageAttachmentError) {
    return IMAGE_ERROR_TO_I18N[error.code];
  }
  return 'chatImageUploadFailed';
}

export async function imageUrl(image: ImageAttachment): Promise<string> {
  if (image.publicUrl) return image.publicUrl;
  const { data, error } = await requireSupabase().storage.from(BUCKET).createSignedUrl(image.path, 3600);
  if (error) throw error;
  return data.signedUrl;
}
export async function userContent(text: string, images?: ImageAttachment[]): Promise<UserContent> {
  if (!images?.length) return text;
  return [{ type: 'text', text }, ...await Promise.all(images.map(async image => {
    try {
      return { type: 'image_url' as const, image_url: { url: await imageUrl(image) } };
    } catch (error) {
      // Expired attachments must not prevent follow-up messages in old conversations.
      const missing = error && typeof error === 'object' && (
        ('code' in error && error.code === 'NoSuchKey') ||
        ('status' in error && Number(error.status) === 404) ||
        ('message' in error && typeof error.message === 'string' && /^object not found\.?$/i.test(error.message))
      );
      if (!missing) throw error;
      return { type: 'text' as const, text: '图片已过期' };
    }
  }))];
}

async function requireImageOwner(owner: ImageOwner, signal?: AbortSignal) {
  owner.signal.throwIfAborted();
  signal?.throwIfAborted();
  const { data: { user } } = await requireSupabase().auth.getUser();
  owner.signal.throwIfAborted();
  signal?.throwIfAborted();
  if (!user) throw new ImageAttachmentError('sign_in_required');
  if (owner.uid !== undefined && owner.uid !== user.id) throw new ImageAttachmentError('owner_changed');
  return user.id;
}

export async function uploadImage(file: File, owner = imageOwner(), signal?: AbortSignal): Promise<ImageAttachment> {
  const client = requireSupabase();
  const uid = await requireImageOwner(owner, signal);
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
    throw new ImageAttachmentError('unsupported_type');
  }
  if (file.size > 20 * 1024 * 1024) throw new ImageAttachmentError('file_too_large');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (cause) {
    throw new ImageAttachmentError('processing_failed', cause);
  }
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) { bitmap.close(); throw new ImageAttachmentError('processing_failed'); }
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(b => b ? resolve(b) : reject(new ImageAttachmentError('processing_failed')), 'image/jpeg', .9),
  );
  if (blob.size > 2 * 1024 * 1024) throw new ImageAttachmentError('compressed_too_large');
  const id = crypto.randomUUID();
  await requireImageOwner({ ...owner, uid }, signal);
  const path = `${uid}/${id}.jpg`;
  const { error } = await client.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
  if (error) {
    console.warn('[images] storage upload failed', error);
    throw new ImageAttachmentError('upload_failed', error);
  }
  owner.signal.throwIfAborted();
  signal?.throwIfAborted();
  return { id, path, name: file.name, mimeType: 'image/jpeg', size: blob.size, width: canvas.width, height: canvas.height };
}

const adoptions = new WeakMap<AbortSignal, Map<string, Promise<ImageAttachment>>>();
/** Called only on a creative action or publishing, never while viewing a share. */
export async function ownImage(image: ImageAttachment, owner = imageOwner()): Promise<ImageAttachment> {
  if (!image.publicUrl) return image;
  const uid = await requireImageOwner(owner);
  const key = JSON.stringify([uid, image.publicUrl]);
  let adopted = adoptions.get(owner.signal);
  if (!adopted) {
    adopted = new Map();
    adoptions.set(owner.signal, adopted);
  }
  let pending = adopted.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetch(image.publicUrl!, { signal: owner.signal });
      if (!response.ok) throw new ImageAttachmentError('shared_unavailable');
      const blob = await response.blob();
      return uploadImage(new File([blob], image.name, { type: blob.type }), { ...owner, uid });
    })();
    adopted.set(key, pending);
    pending.catch(() => adopted.delete(key));
  }
  const result = await pending;
  owner.signal.throwIfAborted();
  if (!result.path.startsWith(uid + '/')) throw new ImageAttachmentError('owner_changed');
  return result;
}
