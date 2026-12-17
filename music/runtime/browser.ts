import {
  strudelService as engine,
  inspectTracks,
  soundingEvents,
  validateCodeRuntime,
  validateCodeTranspiler,
} from '../../src/services/strudel';
import { analyzeScore, trackViewIssues } from '../../src/agent/score-model';
import { getStrudelLoopCycles, getStrudelLoopDurationSeconds } from '../../src/lib/strudel-timing';
import { mountPlayer } from '../player/controls';

async function initialize() {
  await engine.attach(document.getElementById('engine')!);
  await new Promise<void>((resolve, reject) => {
    engine.onStateChange((state) => {
      if (state.engineReady) resolve();
      if (state.engineStatus === 'failed') reject(Error(state.error || '音频初始化失败'));
    });
  });
}

export async function check(code: string) {
  const runtime = await validateCodeRuntime(code);
  if (!runtime.ok) throw Error(runtime.error);
  const syntax = validateCodeTranspiler(code);
  if (!syntax.ok) throw Error(syntax.error);
  const model = analyzeScore(code);
  const issues = trackViewIssues(code, model);
  if (issues.length) throw Error(JSON.stringify(issues));
  const cycles = getStrudelLoopCycles(code);
  const seconds = getStrudelLoopDurationSeconds(code);
  if (!(cycles > 0 && seconds > 0 && Number.isFinite(seconds))) throw Error('速度或长度无效');
  return {
    valid: true,
    cycles,
    seconds,
    shape: model.shape,
    sections: model.sections.map(({ id, name, cycles, startCycle, trackNames }) => ({
      id,
      name,
      cycles,
      startCycle,
      trackNames,
    })),
  };
}

async function run(code: string, action: string, duration?: number) {
  await initialize();
  const stats = await check(code);
  if (action === 'validate') return stats;
  if (action === 'piece') {
    const bars = Math.max(1, Math.ceil(stats.cycles));
    return { bars, layers: await soundingEvents(code, bars) };
  }
  if (action === 'verifySound') return { ...stats, tracks: await inspectTracks(code, Math.max(1, stats.cycles)) };
  if (action === 'inspect') {
    const inspectedCycles = Math.min(64, stats.cycles);
    return { ...stats, inspectedCycles, tracks: await inspectTracks(code, inspectedCycles) };
  }
  engine.setCode(code);
  const seconds = duration ?? stats.seconds;
  if (seconds > 300) throw Error('单次最多渲染 300 秒，可用 --seconds 指定片段');
  await engine.exportAudio({
    filename: 'nova',
    beginCycle: 0,
    endCycle: (seconds * stats.cycles) / stats.seconds,
    sampleRate: 48000,
    onWav(bytes) {
      Object.assign(window, { novaWav: new Uint8Array(bytes) });
    },
  });
  return { ...stats, requestedSeconds: seconds };
}

Object.assign(window, { novaRun: run });
if (document.getElementById('player')) {
  mountPlayer(engine, initialize, check);
}
