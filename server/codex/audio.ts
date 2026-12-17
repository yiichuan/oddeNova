import { normalizeWebUrl, userWebUrls } from '../../shared/web-reader';
import type { ScoreTurn } from './score';
import type { MusicStep } from '../../src/lib/codex-progress';
import { mkdtemp, open, readdir, rename, rm, writeFile, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, dirname } from 'node:path';
import { excerpt, listenRange } from '../../music/cli/listen';
import { execute } from '../../music/runtime/headless';

async function handle(path: string, signal: AbortSignal, report: (step: MusicStep) => void, score?: ScoreTurn, links: ReadonlySet<string> = new Set()) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const job = await (async () => {
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 2_000_000) throw Error('请求文件无效');
      return JSON.parse(await file.readFile('utf8'));
    } finally {
      await file.close();
    }
  })();
  const { code, action, duration, start } = job;
  if (action === 'page') {
    const url = typeof job.url === 'string' && normalizeWebUrl(job.url);
    if (!url || !links.has(url)) throw Error('只能读取用户本条消息中提供的网址');
    report({ type: 'musicStep', action: 'webpage', started: true });
    try {
      const { readWebPage } = await import('../web-reader');
      const result = await readWebPage(url, AbortSignal.any([signal, AbortSignal.timeout(20000)]), links);
      report({ type: 'musicStep', action: 'webpage', purpose: url });
      return { result };
    } catch (error) {
      report({ type: 'musicStep', action: 'failed' });
      throw error;
    }
  }
  if (action === 'choose' && score) return { result: await score.choose(job.index) };
  if (action === 'piece' && score) {
    report({ type: 'musicStep', action, started: true });
    try {
      const result = await score.query(job.mode, job.args, signal);
      report({ type: 'musicStep', action });
      return { result };
    } catch (error) {
      report({ type: 'musicStep', action: 'failed' });
      throw error;
    }
  }
  if (action === 'score' && score) {
    try {
      return { result: await score.command(job.input) };
    } catch (error) {
      report({ type: 'musicStep', action: 'failed', repair: job.input?.mode === 'write' });
      throw error;
    }
  }
  if (
    typeof code !== 'string' ||
    !['validate', 'render', 'inspect', 'listen'].includes(action) ||
    (duration !== undefined && !(typeof duration === 'number' && duration >= 0.01 && duration <= 300))
  )
    throw Error('无效的音频请求');
  const listen = action === 'listen';
  if (listen && (typeof start !== 'number' || typeof duration !== 'number')) throw Error('无效的试听范围');
  const end = listen ? listenRange(start, duration) : duration;
  const audition = listen && score ? await score.auditions.begin(code, start, duration, job.purpose) : undefined;
  const run = async () => {
    if (listen && score && job.entry === true) await score.checkEntry(code);
    if (action === 'validate' && score && job.entry === true) await score.checkEntry(code);
    report({ type: 'musicStep', action, started: true, ...audition?.meta });
    const validate = action === 'validate' && score && job.entry === true;
    const output = await execute(code, listen ? 'render' : validate ? score.validationAction : action, end, signal);
    if (validate) score.verifySound(code, output.result);
    return output;
  };
  const { result, wav } = await run().catch(error => {
    report({ type: 'musicStep', action: 'failed', repair: action === 'validate' });
    throw error;
  });
  const audio = audition && wav ? 'data:audio/mpeg;base64,' + excerpt(wav, start, duration).toString('base64') : undefined;
  if (audio) audition?.rendered(audio);
  const stats = result as { seconds: number; requestedSeconds?: number; cycles: number; tracks?: unknown[] };
  report({
    type: 'musicStep',
    action,
    ...audition?.meta,
    start: listen ? start : undefined,
    seconds: listen ? duration : (stats.requestedSeconds ?? stats.seconds),
    cycles: listen || action === 'render' ? undefined : stats.cycles,
    tracks: stats.tracks?.length,
  });
  if (audio) return { result: { audio } };
  return { result, wav: wav?.toString('base64') };
}

export async function audioQueue(cwd: string, report: (step: MusicStep) => void, score?: ScoreTurn) {
  let links = new Set<string>();
  const dir = await mkdtemp(join(dirname(cwd), 'audio-'));
  const controller = new AbortController();
  let busy: Promise<void> | undefined;
  async function poll() {
    const name = (await readdir(dir)).find((x) => /^[a-f0-9-]{36}\.in$/.test(x));
    if (!name) return;
    const key = join(dir, name.slice(0, -3));
    const response = await handle(key + '.in', controller.signal, report, score, links).catch((e) => ({
      error: e.message,
    }));
    await unlink(key + '.in');
    await writeFile(key + '.reply', JSON.stringify(response), { flag: 'wx' });
    await rename(key + '.reply', key + '.out');
  }
  const timer = setInterval(() => {
    busy ??= poll()
      .catch(() => {})
      .finally(() => {
        busy = undefined;
      });
  }, 100);
  return {
    dir,
    setMessage(text: string) { links = new Set(userWebUrls(text)); },
    async close() {
      clearInterval(timer);
      controller.abort();
      await busy;
      await rm(dir, { recursive: true, force: true });
    },
  };
}
