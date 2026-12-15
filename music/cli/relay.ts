import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

// Sandboxed CLI cannot launch a browser. Only text and bounded render options
// cross this boundary. All file selection and output writes stay in the CLI.
export async function relay(dir: string, code: string, action: string, duration?: number, start?: number) {
  const key = join(dir, randomUUID());
  await writeFile(key + '.tmp', JSON.stringify({ code, action, duration, start }), { flag: 'wx' });
  await rename(key + '.tmp', key + '.in');
  const deadline = Date.now() + 200000;
  while (Date.now() < deadline) {
    await wait(100);
    try {
      const response = JSON.parse(await readFile(key + '.out', 'utf8'));
      if (response.error) throw Error(response.error);
      return { result: response.result, wav: response.wav ? Buffer.from(response.wav, 'base64') : undefined };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  throw Error('音频服务超时');
}
