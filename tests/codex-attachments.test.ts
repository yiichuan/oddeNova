// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { codexMaterials } from '../src/services/codex-materials';
import type { ConversationRequest } from '../src/services/llm';
import { materials } from '../server/codex/materials';
import { getHummingAsset } from '../src/lib/humming-storage';

vi.mock('../src/lib/image-attachments', () => ({ imageUrl: async () => 'https://example.org/photo?signature=private' }));
vi.mock('../src/lib/humming-storage', () => ({ getHummingAsset: vi.fn() }));
vi.mock('../src/services/humming-audio', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/humming-audio')>(),
  decodeHummingRecording: async () => ({ sampleRate: 24000, samples: new Float32Array(12000) }),
}));

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('transfers image bytes and local recordings without signed URLs or account identifiers', async () => {
  const blob = new Blob([new Uint8Array([255, 216, 255, 224, 255, 217])]);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => blob })));
  vi.mocked(getHummingAsset).mockResolvedValue({ blob } as Awaited<ReturnType<typeof getHummingAsset>>);
  const media = await codexMaterials({
    ownerKey: 'current-owner', images: [{ size: blob.size }], signal: new AbortController().signal,
    humming: { id: 'first', additionalTakes: [{ id: 'second' }] },
  } as unknown as ConversationRequest);
  expect(getHummingAsset).toHaveBeenNthCalledWith(2, 'current-owner', 'second');
  expect(materials(media).recordings).toHaveLength(2);
  expect(media.images[0]).toMatch(/^data:image\/jpeg;base64,/);
  expect(JSON.stringify(media)).not.toMatch(/signature|current-owner/);
});

it('reports unavailable recordings rather than silently sending a text-only request', async () => {
  vi.mocked(getHummingAsset).mockResolvedValue(null);
  await expect(codexMaterials({ ownerKey: 'owner', humming: { id: 'missing' }, signal: new AbortController().signal } as ConversationRequest))
    .rejects.toThrow(/录音|Recording/);
});
