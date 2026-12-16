import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import type { ScoreEvent } from '../../src/lib/codex-progress';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');

export function prose(value: unknown, max = 360) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

// App Server 0.177 emits command completion before the tool audio is delivered.
// Look only at newly appended tool results in this thread, never at narration.
async function delivered(path: string, offset: number, expected: string) {
  const file = await open(path, 'r');
  try {
    const length = (await file.stat()).size - offset;
    if (length <= 0 || length > 8_000_000) return false;
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await file.read(bytes, 0, length, offset);
    for (const line of bytes.toString('utf8', 0, bytesRead).split('\n')) {
      if (!line.includes('"input_audio"')) continue;
      try {
        const { type, payload } = JSON.parse(line);
        if (type !== 'response_item' || !['custom_tool_call_output', 'function_call_output'].includes(payload.type)) continue;
        if (Array.isArray(payload.output) && payload.output.some((item: {type?: string; audio_url?: string}) =>
          item?.type === 'input_audio' && typeof item.audio_url === 'string' && digest(item.audio_url) === expected)) return true;
      } catch { /* A trailing partial line isn't a receipt. */ }
    }
    return false;
  } finally {
    await file.close();
  }
}

export class Auditions {
  path?: string;
  private seq = 0;
  private latest?: { id: number; draft: string; start: number; seconds: number; offset: number; audio: string; reviewed: boolean };

  async begin(code: string, start: number, seconds: number, purpose: unknown) {
    const draft = digest(code);
    const last = this.latest;
    const replayOf = last && last.draft !== draft && last.start === start && last.seconds === seconds ? last.id : undefined;
    const id = ++this.seq;
    const offset = this.path ? await stat(this.path).then(s => s.size).catch(() => -1) : -1;
    return {
      meta: { auditionId: id, replayOf, purpose: prose(purpose, 160) },
      rendered: (url: string) => {
        this.latest = { id, draft, start, seconds, offset, audio: digest(url), reviewed: false };
      },
    };
  }

  async feedback(value: unknown): Promise<Extract<ScoreEvent, {type:'feedback'}> | undefined> {
    const last = this.latest;
    if (!last || last.reviewed || !value || typeof value !== 'object' || !this.path || last.offset < 0) return;
    const fields = value as Record<string, unknown>;
    const observation = prose(fields.observation);
    const decision = prose(fields.decision);
    if (!observation || !decision || (fields.auditionId !== undefined && fields.auditionId !== last.id)) return;
    if (!await delivered(this.path, last.offset, last.audio).catch(() => false)) return;
    last.reviewed = true;
    return { type: 'feedback', auditionId: last.id, observation, decision };
  }
}
