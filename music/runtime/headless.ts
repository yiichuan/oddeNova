import { chromium } from 'playwright-core';
import { serve } from './host';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';

type Runtime = Window & {
  novaRun: (code: string, action: string, duration?: number) => Promise<object>;
  novaWav: Uint8Array;
};
export async function execute(code: string, action: string, duration?: number, signal?: AbortSignal, failedSamples?: Map<string, string>) {
  signal?.throwIfAborted();
  await access(resolve(import.meta.dirname, '../../node_modules/.nova/nova.js'));
  const server = await serve(failedSamples);
  try {
    const browser = await chromium.launch({
      ...(process.env.NOVA_CHROME ? { executablePath: process.env.NOVA_CHROME } : { channel: 'chrome' }),
      chromiumSandbox: true,
      headless: true,
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    const abort = () => void browser.close();
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => void browser.close(), 180_000);
    try {
      signal?.throwIfAborted();
      const page = await browser.newPage({ serviceWorkers: 'block', acceptDownloads: false });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('requestfailed', (r) => errors.push(r.url().split('?')[0] + ' ' + r.failure()?.errorText));
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.url().split('?')[0] + ' ' + r.status());
      });
      await page.goto(server.url);
      if (errors.length) throw Error(errors.join('\n'));
      const result = await Promise.race([
        server.sampleFailure.then(error => { throw error; }),
        page.evaluate(
          ([code, action, seconds]) => (window as unknown as Runtime).novaRun(code, action, seconds),
          [code, action, duration] as const,
        ),
      ]);
      if (errors.length) throw Error(errors.join('\n'));
      if (action !== 'render') return { result };
      const length = await page.evaluate(() => (window as unknown as Runtime).novaWav.length);
      if (length < 44 || length > 64 * 1024 * 1024) throw Error('WAV 长度异常');
      const chunks: Buffer[] = [];
      for (let start = 0; start < length; start += 524288) {
        const data = await page.evaluate((offset) => {
          const bytes = (window as unknown as Runtime).novaWav.subarray(offset, offset + 524288);
          let text = '';
          for (let i = 0; i < bytes.length; i += 8192)
            text += String.fromCharCode(...bytes.subarray(i, i + 8192));
          return btoa(text);
        }, start);
        chunks.push(Buffer.from(data, 'base64'));
      }
      return { result, wav: Buffer.concat(chunks) };
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      await browser.close();
    }
  } finally {
    server.close();
  }
}
