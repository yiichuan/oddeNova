// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { runCodexTurn } from '../src/services/codex-client';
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

it('sends both attachments and keeps loading stages without receipt tool rows', async () => {
  const blob = new Blob([new Uint8Array([255, 216, 255, 224, 255, 217])]);
  vi.mocked(getHummingAsset).mockResolvedValue({ blob } as Awaited<ReturnType<typeof getHummingAsset>>);
  const onProgress = vi.fn();
  const events = [
    { type: 'started', threadId: 't', turnId: 'native' },
    { type: 'candidate', code: '', answer: 'Done', changed: false, token: 'ticket' },
    { type: 'completed', turnId: 'native', messageId: 'm', changed: false, revisionId: null },
  ];
  const postTurn = vi.fn();
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.startsWith('https://example.org/')) return { ok: true, blob: async () => blob };
    if (!path.endsWith('/turn')) return Response.json({});
    postTurn(JSON.parse(String(init.body)));
    return new Response(events.map(event => JSON.stringify(event)).join('\n'), {
      headers: { 'content-type': 'application/x-ndjson' },
    });
  });
  await runCodexTurn({
    ref: { sessionId: 'attachments', messageId: 'm', turnId: 'w' }, text: 'test', ownerKey: 'owner',
    images: [{ size: blob.size }], humming: { id: 'first' }, signal: AbortSignal.timeout(3000), onProgress,
  } as unknown as ConversationRequest, { code: '', revisionId: null }, () => true, 'brief');
  expect(postTurn).toHaveBeenCalledWith(expect.objectContaining({
    images: [expect.stringMatching(/^data:image\/jpeg;/)], recordings: [expect.stringMatching(/^data:audio\/wav;/)],
  }));
  const progress = onProgress.mock.calls.map(([event]) => event);
  expect(progress.filter(e => e.kind === 'router_stage').map(e => e.stage)).toEqual(expect.arrayContaining(['image', 'humming']));
  expect(progress.filter(e => e.entry?.kind === 'tool')).toEqual([]);
});

it('sends no WAV for DeepSeek and reads only requested takes through the existing Session reader', async () => {
  const read = vi.fn().mockRejectedValueOnce(Error('missing')).mockResolvedValueOnce('{"takes":[2]}');
  const replies: object[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (path.endsWith('/humming')) replies.push(body);
    if (!path.endsWith('/turn')) return Response.json({});
    expect(body).toMatchObject({ hummingReader: true, recordings: [], sessionBrief: 'brief' });
    expect(read).not.toHaveBeenCalled();
    return new Response([
      { type: 'started', threadId: 't', turnId: 'native' },
      { type: 'readHumming', token: 'first' },
      { type: 'readHumming', token: 'second', takes: [2] },
      { type: 'candidate', code: '', answer: 'ok', changed: false, token: 'ticket' },
      { type: 'completed', turnId: 'native', messageId: 'm', changed: false, revisionId: null },
    ].map(event => JSON.stringify(event)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  });
  await runCodexTurn({
    ref: { sessionId: 'hum', messageId: 'm', turnId: 'w' }, ownerKey: 'owner', text: '',
    humming: { id: 'first' }, signal: AbortSignal.timeout(3000),
  } as ConversationRequest, { code: '', revisionId: null }, () => true, 'brief', read);
  expect(getHummingAsset).not.toHaveBeenCalled();
  expect(read.mock.calls).toEqual([[undefined], [[2]]]);
  expect(replies).toMatchObject([{ token: 'first', failed: 'yes', result: expect.stringMatching(/未能识别哼唱|couldn’t transcribe the humming/) }, { token: 'second', result: '{"takes":[2]}' }]);
});
