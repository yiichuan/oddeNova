import { pieceFacts, readPiece } from '../../src/agent/piece-query';
import type { PieceIntent } from '../../src/agent/piece-form';
import type { SoundingLayers } from '../../src/agent/groove';
import { execute } from '../runtime/headless';

const tools = { overview: 'pieceOverview', notes: 'pieceNotes', contour: 'pieceContour', time: 'pieceTime' } as const;

export async function queryPiece(code: string, mode: string, args: Record<string, unknown>,
  signal?: AbortSignal, intent?: PieceIntent, zh = true) {
  if (!Object.hasOwn(tools, mode) || !args || typeof args !== 'object' || Array.isArray(args))
    throw Error('需要 overview、notes、contour 或 time 和 JSON 参数');
  const tool = tools[mode as keyof typeof tools];
  const { result } = await execute(code, 'piece', undefined, signal);
  const { layers, bars } = result as { layers: SoundingLayers; bars: number };
  if (!layers || !bars) throw Error('请重新运行 npm run nova:build');
  const facts = pieceFacts(code, layers, bars, intent);
  return { bars, reading: readPiece(facts, tool, args, zh) };
}
