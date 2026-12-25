import { pieceFacts, readPiece, type PieceFacts } from '../../src/agent/piece-query';
import type { PieceIntent } from '../../src/agent/piece-form';
import type { SoundingLayers } from '../../src/agent/groove';
import { execute } from '../runtime/headless';

const tools = { overview: 'pieceOverview', notes: 'pieceNotes', contour: 'pieceContour', time: 'pieceTime' } as const;
type Args = Record<string, unknown>;
export type NoteRange = { from: number; to: number; layers?: string[] };

function noteRanges(args: Args, bars: number) {
  const batch = args.ranges !== undefined;
  if (batch && (args.from !== undefined || args.to !== undefined || args.layers !== undefined))
    throw Error('Put from, to and layers inside each range');
  const ranges = batch ? args.ranges : [args];
  if (!Array.isArray(ranges) || !ranges.length || ranges.length > 16) throw Error('Expected 1–16 ranges');
  let total = 0;
  return ranges.map((row): NoteRange => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Expected a bar range');
    const { from = batch ? undefined : 1, to = from, layers } = row;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > bars)
      throw Error('Expected inclusive bars within 1–' + bars);
    if ((total += to - from + 1) > 16) throw Error('Read at most 16 bars total');
    if (layers !== undefined && (!Array.isArray(layers) || !layers.length || layers.length > 64 ||
      layers.some(name => typeof name !== 'string' || !name.trim() || name.length > 100)))
      throw Error('Expected layer names');
    return { from, to, layers };
  });
}

// One event snapshot per turn. The caller decides whether the source is stable.
// Rebuild the view (including intent and language) on every request.
export class PieceReader {
  private snapshot?: { code: string; layers: SoundingLayers; bars: number };

  async facts(code: string, signal?: AbortSignal, intent?: PieceIntent, stable = false) {
    signal?.throwIfAborted();
    if (!stable || this.snapshot?.code !== code) this.snapshot = undefined;
    const reused = !!this.snapshot;
    let data = this.snapshot;
    if (!data) {
      const { result } = await execute(code, 'piece', undefined, signal);
      signal?.throwIfAborted();
      const { layers, bars } = result as { layers: SoundingLayers; bars: number };
      if (!layers || !bars) throw Error('请重新运行 npm run nova:build');
      data = { code, layers, bars };
      if (stable) this.snapshot = data;
    }
    return { facts: pieceFacts(code, data.layers, data.bars, intent), reused };
  }

  async query(code: string, mode: string, args: Args, signal?: AbortSignal, intent?: PieceIntent, zh = true, stable = false) {
    if (!Object.hasOwn(tools, mode) || !args || typeof args !== 'object' || Array.isArray(args))
      throw Error('需要 overview、notes、contour 或 time 和 JSON 参数');
    if (args.ranges !== undefined && mode !== 'notes') throw Error('ranges requires view=notes');
    const { facts, reused } = await this.facts(code, signal, intent, stable);
    const ranges = mode === 'notes' ? noteRanges(args, facts.bars) : undefined;
    return { view: mode, bars: facts.bars, reused, ranges, reading: read(facts, mode, args, ranges, zh) };
  }
}

function read(facts: PieceFacts, mode: string, args: Args, ranges: NoteRange[] | undefined, zh: boolean) {
  const tool = tools[mode as keyof typeof tools];
  const reading = ranges ? ranges.map(row => readPiece(facts, tool, row, zh)).join('\n\n') : readPiece(facts, tool, args, zh);
  if (ranges && reading.length > 14000) throw Error('Reading too large. Narrow the ranges or layers.');
  return reading;
}

export function queryPiece(...args: Parameters<PieceReader['query']>) {
  return new PieceReader().query(...args);
}
