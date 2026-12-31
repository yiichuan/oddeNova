import { describe, expect, it, vi } from 'vitest';
const signed = vi.hoisted(() => vi.fn().mockResolvedValue({ data: { signedUrl: 'https://storage.test/signed' }, error: null }));
const getUser = vi.hoisted(() => vi.fn().mockResolvedValue({ data: { user: { id: 'owner-1' } } }));
const storageUpload = vi.hoisted(() => vi.fn().mockResolvedValue({ error: null }));
vi.mock('../../services/auth-service', () => ({
  requireSupabase: () => ({
    auth: { getUser },
    storage: { from: () => ({ createSignedUrl: signed, upload: storageUpload }) },
  }),
}));
import {
  ImageAttachmentError,
  imageUrl,
  isImageAttachmentError,
  mapImageAttachmentErrorKey,
  uploadImage,
  userContent,
  type ImageAttachment,
} from '../image-attachments';
import { t } from '../i18n';
const image: ImageAttachment = { id: 'one', name: 'score.png', path: 'owner/one.jpg', width: 100, height: 100, size: 100, mimeType: 'image/jpeg' };
describe('image attachments', () => {
  it('preserves text-only requests and serializes pictures as user content blocks', async () => {
    expect(await userContent('hello')).toBe('hello');
    expect(await userContent('score', [image])).toEqual([{ type: 'text', text: 'score' }, { type: 'image_url', image_url: { url: 'https://storage.test/signed' } }]);
    expect(signed).toHaveBeenCalledWith(image.path, 3600);
  });
  it('reads public shares without copying an object', async () => {
    signed.mockClear();
    expect(await imageUrl({ ...image, publicUrl: 'https://public.test/image.jpg' })).toBe('https://public.test/image.jpg');
    expect(signed).not.toHaveBeenCalled();
  });
  it('replaces deleted or expired attachments with context so follow-up requests still work', async () => {
    signed.mockResolvedValueOnce({ data: null, error: { message: 'Object not found' } });
    const content = await userContent('continue', [image, { ...image, id: 'two', path: 'owner/two.jpg' }]);
    expect(content).toEqual([
      { type: 'text', text: 'continue' },
      { type: 'text', text: '图片已过期' },
      { type: 'image_url', image_url: { url: 'https://storage.test/signed' } },
    ]);
  });
  it('does not hide permission or network failures as expiration', async () => {
    const error = { message: 'Unauthorized', status: 403 };
    signed.mockResolvedValueOnce({ data: null, error });
    await expect(userContent('continue', [image])).rejects.toEqual(error);
  });

  it('throws structured ImageAttachmentError codes instead of hardcoded Chinese or raw storage errors', async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    const unauth = await uploadImage(new File(['a'], 'a.png', { type: 'image/png' })).catch(err => err);
    expect(isImageAttachmentError(unauth, 'sign_in_required')).toBe(true);
    expect(t(mapImageAttachmentErrorKey(unauth), 'en')).toBe('Sign in to attach images.');
    expect(t(mapImageAttachmentErrorKey(unauth), 'zh')).toBe('请登录后添加图片。');

    const badType = await uploadImage(new File(['a'], 'a.svg', { type: 'image/svg+xml' })).catch(err => err);
    expect(isImageAttachmentError(badType, 'unsupported_type')).toBe(true);
    expect(t(mapImageAttachmentErrorKey(badType), 'en')).toBe('Only JPEG, PNG, WebP, and GIF images are supported.');

    const exactLimit = new File(['x'], 'exact.png', { type: 'image/png' });
    Object.defineProperty(exactLimit, 'size', { value: 20 * 1024 * 1024 });
    const atLimitErr = await uploadImage(exactLimit).catch(err => err);
    expect(isImageAttachmentError(atLimitErr, 'file_too_large')).toBe(false);

    const oversized = new File(['x'], 'big.png', { type: 'image/png' });
    Object.defineProperty(oversized, 'size', { value: 20 * 1024 * 1024 + 1 });
    const tooLarge = await uploadImage(oversized).catch(err => err);
    expect(isImageAttachmentError(tooLarge, 'file_too_large')).toBe(true);
    expect(t(mapImageAttachmentErrorKey(tooLarge), 'zh')).toBe('单张原图不能超过 20 MB。');
    expect(t(mapImageAttachmentErrorKey(tooLarge), 'en')).toBe('Each image must be 20 MB or less.');

    const compressedErr = new ImageAttachmentError('compressed_too_large');
    expect(t(mapImageAttachmentErrorKey(compressedErr), 'zh')).toBe('压缩后的图片仍超过 2 MB，请先缩小尺寸。');
    expect(t(mapImageAttachmentErrorKey(compressedErr), 'en')).toBe('The image is still over 2 MB after compression. Try a smaller image.');

    const unknownErr = new Error('Supabase Storage Bucket Policy Violation');
    expect(mapImageAttachmentErrorKey(unknownErr)).toBe('chatImageUploadFailed');
    expect(t(mapImageAttachmentErrorKey(unknownErr), 'en')).toBe('Could not upload the image. Please try again.');
  });
});
