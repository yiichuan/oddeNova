import { parseSampleSearchInput, type SampleBatchQuery, type SampleSearchResult } from '../lib/sample-search-batch';
import type { ToolArgs } from './tools';

/** Shared by the composing agent's tool and read-only session inspections. */
export async function searchSamples<Candidate>(args: ToolArgs, ctx: {
  isZh?: boolean;
  sampleSearch?: (input: SampleBatchQuery) => Promise<SampleSearchResult<Candidate>[]>;
}) {
  const zh = ctx.isZh ?? true;
  let input: ReturnType<typeof parseSampleSearchInput>;
  try {
    input = parseSampleSearchInput(args);
  } catch {
    return { ok: false, error: zh
      ? '无效的采样查询：queries 需为非空数组且 id 唯一，limit 需为正整数。请检查听感条件与曲风 ID。'
      : 'Invalid sample queries: provide a nonempty queries array with unique ids, positive integer target limits, and valid listening features and style IDs.' };
  }
  if (!ctx.sampleSearch) {
    return { ok: false, error: zh ? '当前会话未启用音色检索。' : 'Sample search is unavailable in this session.' };
  }
  try {
    const results = await ctx.sampleSearch({ queries: input.queries });
    const withNotices = results.map(result => result.ok ? {
      ...result, notice: result.candidates.length ? undefined : zh
        ? '没有匹配候选，可调整此组条件补查，或改用速查表中的内置合成器与常用鼓名。'
        : 'No matches; refine this query, or fall back to the built-in synths and common drum names in the cheat sheet.',
    } : result);
    // Historical calls/replays keep their single-query result shape.
    if (input.legacy) {
      const result = withNotices[0];
      return result.ok
        ? { ok: true, data: { candidates: result.candidates, notice: result.notice } }
        : { ok: false, error: result.error };
    }
    return { ok: true, data: { results: withNotices } };
  } catch {
    return { ok: false, error: zh ? '音色检索暂不可用，可稍后补查，或改用速查表中的内置合成器与常用鼓名继续创作。' : 'Sample search unavailable; retry later, or continue with the built-in synths and common drum names in the cheat sheet.' };
  }
}
