import { translateAbc } from '../../src/agent/abc-score';
import { translateDrums } from '../../src/agent/drum-grid';
import { codeTopComment } from '../../src/agent/parser';

export function compile(abc?: string, drums?: string) {
  const score = abc === undefined ? undefined : translateAbc(abc);
  const grid = drums === undefined ? undefined : translateDrums(drums, score?.meter);
  const meter = score?.meter ?? grid?.meter;
  if (!meter) throw Error('请提供 ABC 文件或 --drums 文件');
  if (score && grid) {
    if (score.bars !== grid.bars) throw Error('ABC 与鼓谱小节数不一致');
    if (grid.tempo && Math.abs(score.cpm - grid.tempo.cpm) > 0.001) throw Error('ABC 与鼓谱速度不一致');
  }
  const cpm = score?.cpm ?? grid?.tempo?.cpm ?? 30;
  const tracks = [...(score?.tracks ?? []), ...(grid?.tracks ?? [])];
  if (new Set(tracks.map((t) => t.name)).size !== tracks.length) throw Error('声部名字重复');
  const code = [
    codeTopComment(score?.title, cpm, meter),
    'setcpm(' + cpm + ')',
    '',
    'stack(',
    tracks.map((t) => t.code.replace(/^/gm, '  ')).join(',\n\n'),
    ')',
    '',
  ].join('\n');
  return {
    code,
    warnings: score?.warnings ?? [],
    bars: score?.bars ?? grid?.bars,
    tracks: tracks.map((t) => t.name),
  };
}
