import { normalizeWebUrl } from '../../shared/web-reader';
import type { ScoreTurn } from './score';
import type { MusicStep } from '../../src/lib/codex-progress';
import { excerpt, listenRange } from '../../music/mcp/listen';
import { execute } from '../../music/runtime/headless';

export async function runMusicJob(job: {
  action: 'page' | 'piece' | 'inspect' | 'validate' | 'listen';
  duration?: number; start?: number; purpose?: string;
  url?: string; mode?: string; args?: Record<string, unknown>;
}, signal: AbortSignal, report: (step: MusicStep) => void, score: ScoreTurn, links: ReadonlySet<string> = new Set()) {
  const { action, duration, start } = job;
  if (action === 'page') {
    const url = typeof job.url === 'string' && normalizeWebUrl(job.url);
    if (!url || !links.has(url)) throw Error('只能读取用户本条消息中提供的网址');
    report({ type: 'musicStep', action: 'webpage', started: true });
    try {
      const { readWebPage } = await import('../web-reader');
      const result = await readWebPage(url, AbortSignal.any([signal, AbortSignal.timeout(20000)]), links);
      report({ type: 'musicStep', action: 'webpage', purpose: url, observation: (result.text || result.title).slice(0, 600) });
      return { result };
    } catch (error) {
      report({ type: 'musicStep', action: 'failed' });
      throw error;
    }
  }
  if (action === 'piece') {
    report({ type: 'musicStep', action, started: true });
    try {
      const result = await score.query(job.mode ?? 'overview', job.args ?? {}, signal);
      report({ type: 'musicStep', action, view: result.view, ranges: result.ranges, observation: result.reading.slice(0, 1200) });
      return { result };
    } catch (error) {
      report({ type: 'musicStep', action: 'failed' });
      throw error;
    }
  }
  score.requireSounds();
  const code = await score.project.code();
  if (
    typeof code !== 'string' ||
    (duration !== undefined && !(typeof duration === 'number' && duration >= 0.01 && duration <= 300))
  )
    throw Error('无效的音频请求');
  const listen = action === 'listen';
  if (listen && (typeof start !== 'number' || typeof duration !== 'number')) throw Error('无效的试听范围');
  const end = listen ? listenRange(start!, duration!) : duration;
  const audition = listen ? await score.auditions.begin(code, start!, duration!, job.purpose) : undefined;
  const run = async () => {
    if (listen) await score.checkRender(code, signal);
    if (action === 'validate') await score.checkEntry(code);
    report({ type: 'musicStep', action, started: true, ...audition?.meta });
    if (action === 'validate') return score.validate(code, signal);
    if (action === 'inspect') return { ...await score.inspect(code, signal), wav: undefined };
    return execute(code, listen ? 'render' : action, end, signal, score.failedSamples);
  };
  const { result, wav } = await run().catch(error => {
    report({ type: 'musicStep', action: 'failed', repair: action === 'validate' && score.needsRepair(code),
      ...(action === 'validate' && { failedAction: action }) });
    throw error;
  });
  if (listen && !wav) throw Error('Missing audition audio');
  const audio = audition && wav ? {
    type: 'audio' as const, mimeType: 'audio/mpeg', data: excerpt(wav, start!, duration!).toString('base64'),
  } : undefined;
  if (audio) audition?.rendered('data:' + audio.mimeType + ';base64,' + audio.data);
  const stats = result as { seconds: number; requestedSeconds?: number; cycles: number; tracks?: unknown[] };
  report({
    type: 'musicStep',
    action,
    ...audition?.meta,
    start: listen ? start : undefined,
    seconds: listen ? duration : (stats.requestedSeconds ?? stats.seconds),
    cycles: listen ? undefined : stats.cycles,
    tracks: stats.tracks?.length,
    ...(action === 'inspect' && { view: 'tracks', observation: JSON.stringify(stats.tracks ?? []).slice(0, 1200) }),
  });
  if (audio) return { result, audio };
  return { result, wav };
}
