import { afterEach, expect, it, vi } from 'vitest';
import { runOfficialVision } from '../../../server/official-vision';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('uses the image role settings when a connection failure switches to direct Qwen', async () => {
  vi.stubEnv('AI_GATEWAY_API_KEY', 'router-secret');
  vi.stubEnv('OFFICIAL_VISION_API_KEY', 'vision-secret');
  vi.stubEnv('OFFICIAL_VISION_BASE_URL', 'https://vision.test/compatible-mode/v1/');
  vi.stubEnv('QWEN_OMNI_API_KEY', 'audio-secret');
  const send = vi.fn()
    .mockRejectedValueOnce(new TypeError('fetch failed'))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Bar 1: C4:1' } }] }));
  vi.stubGlobal('fetch', send);
  const messages = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,test' } }] }];
  await expect(runOfficialVision({
    role: 'image', messages, maxTokens: 8192,
    settings: {
      models: { image: { model: 'gateway:alibaba/vision', providers: ['alibaba'] } },
      visionFallbacks: { image: { model: 'qwen:qwen-vision' } },
      changes: {}, maxTokens: 4000,
    },
  })).resolves.toBe('Bar 1: C4:1');
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
    model: 'alibaba/vision', providerOptions: { gateway: { order: ['alibaba'], only: ['alibaba'] } }, max_tokens: 4000,
  });
  expect(send.mock.calls[1][0]).toBe('https://vision.test/compatible-mode/v1/chat/completions');
  expect(send.mock.calls[1][1].headers.Authorization).toBe('Bearer vision-secret');
  expect(JSON.parse(send.mock.calls[1][1].body)).toMatchObject({ model: 'qwen-vision', messages, max_tokens: 4000 });
});

it('stops if the caller cancels during the primary request', async () => {
  const cancel = new AbortController();
  vi.stubEnv('AI_GATEWAY_API_KEY', 'router-secret');
  vi.stubEnv('OFFICIAL_VISION_API_KEY', 'vision-secret');
  vi.stubEnv('OFFICIAL_VISION_BASE_URL', 'https://vision.test/compatible-mode/v1');
  const send = vi.fn(async () => {
    cancel.abort();
    throw new Error('connection closed');
  });
  vi.stubGlobal('fetch', send);
  await expect(runOfficialVision({ role: 'image', messages: [], maxTokens: 20, signal: cancel.signal }))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(send).toHaveBeenCalledTimes(1);
});
