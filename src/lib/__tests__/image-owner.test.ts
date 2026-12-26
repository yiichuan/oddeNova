// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { changeImageOwner, imageOwner } from '../image-owner';
import { ownImage, uploadImage } from '../image-attachments';

const mocks = vi.hoisted(() => ({ uid: 'A', upload: vi.fn(async () => ({ error: null })) }));
vi.mock('../../services/auth-service', () => ({
  requireSupabase: () => ({
    auth: { getUser: async () => ({ data: { user: { id: mocks.uid } } }) },
    storage: { from: () => ({ upload: mocks.upload }) },
  }),
}));
const image = { id: 'source', name: 'score.jpg', mimeType: 'image/jpeg', width: 100, height: 100,
  size: 100, path: 'old/path', publicUrl: 'https://example.invalid/shared' };

afterEach(() => {
  changeImageOwner(null);
  mocks.uid = 'A';
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('rejects queued uploads when the authenticated UID differs from the captured account', async () => {
  changeImageOwner('A');
  const scope = imageOwner();
  mocks.uid = 'B';
  await expect(uploadImage(new File(['a'], 'a.jpg'), scope)).rejects.toThrow();
  expect(mocks.upload).not.toHaveBeenCalled();
});

it('never uploads or caches a pending public adoption across A → B → A', async () => {
  changeImageOwner('A');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const download = vi.fn(async () => {
    await pending;
    return { ok: true, blob: () => new Blob(['a'], { type: 'image/jpeg' }) };
  });
  vi.stubGlobal('fetch', download);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 10, close() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    (() => ({ drawImage() {}, fillRect() {} })) as unknown as HTMLCanvasElement['getContext'],
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(new Blob(['compressed'])));
  const first = ownImage(image);
  await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
  mocks.uid = 'B';
  changeImageOwner('B');
  release();
  await expect(first).rejects.toThrow();
  expect(mocks.upload).not.toHaveBeenCalled();
  mocks.uid = 'A';
  changeImageOwner('A');
  const result = await ownImage(image);
  expect(result.path).toMatch(/^A\//);
  expect(await ownImage(image)).toBe(result);
  expect(download).toHaveBeenCalledTimes(2);
  changeImageOwner('B');
  changeImageOwner('A');
  expect(await ownImage(image)).not.toBe(result);
  expect(download).toHaveBeenCalledTimes(3);
});
