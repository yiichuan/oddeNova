import type { ChatMsg, LLMCaller, LLMUsage } from './loop';
import { loadSampleCatalog } from '../lib/sample-search';
import { createSampleGuide, loadGenreEnglish, loadSampleEnglish, loadSampleGenres, loadSampleOverviews } from '../lib/sample-guide';
import { SAMPLE_GUIDE_RESULT_TOOL, READ_SAMPLE_DETAILS_TOOL, resolveModelSearchResults } from '../lib/sample-model-candidates';
import { SAMPLE_GUIDE_SEARCH_PROMPT } from '../prompts/sample-search';
import type { PromptLanguage } from '../prompts/modules/types';
import { parseSampleSearchInput, type SampleBatchQuery } from '../lib/sample-search-batch';

/** A fresh, tool-scoped conversation per lookup; never shares the composition history. */
export function createSampleRetriever(llm: LLMCaller, options: {
  signal?: AbortSignal;
  onUsage?: (usage: LLMUsage) => void;
  timeoutMs?: number;
  /** Language of the retrieval prompt sent; only that language's text reaches the model. */
  locale?: PromptLanguage;
} = {}) {
  let context: ReturnType<typeof createSampleGuide> | undefined;
  return async (input: SampleBatchQuery) => {
    const { queries } = parseSampleSearchInput(input);
    const styles = new Set(queries.flatMap(query => query.styles ?? []));
    const signal = AbortSignal.any([options.signal ?? new AbortController().signal,
      AbortSignal.timeout(options.timeoutMs ?? 180_000)]);
    signal.throwIfAborted();
    // These loads are shared; an aborted lookup must not cancel another caller's load.
    const [catalog, overviews, english, genres, genreEnglish] = await abortable(Promise.all([
      loadSampleCatalog(), loadSampleOverviews(), loadSampleEnglish(),
      styles.size ? loadSampleGenres() : null, styles.size ? loadGenreEnglish() : undefined,
    ]), signal);
    signal.throwIfAborted();
    context ??= createSampleGuide(catalog, overviews, english);
    const lookup = context.startLookup(styles, genres, genreEnglish);
    const messages: ChatMsg[] = [
      {role:'system',content:SAMPLE_GUIDE_SEARCH_PROMPT[options.locale ?? 'zh']},
      {role:'user',content:context.guide,cachePrefix:true},
      {role:'user',content:JSON.stringify({
        queries,
        ...(Object.keys(lookup.genreMatches).length ? { genreMatches: lookup.genreMatches } : {}),
      })},
    ];
    const tools = [READ_SAMPLE_DETAILS_TOOL, SAMPLE_GUIDE_RESULT_TOOL];
    while (true) {
      signal.throwIfAborted();
      const response = await abortable(llm.chatWithTools([...messages], tools, undefined, undefined, signal, false), signal);
      if (response.usage) options.onUsage?.(response.usage);
      signal.throwIfAborted();

      const calls = response.toolCalls;
      if (calls.length === 1 && calls[0].name === 'returnCandidates') {
        const args: unknown = JSON.parse(calls[0].arguments);
        if (!args || typeof args !== 'object' || !('results' in args)) throw Error('Missing results');
        return resolveModelSearchResults(args.results, lookup.allowed, queries, 'variantIds', { overviews, english });
      }
      if (!calls.length || calls.some(call => call.name !== 'readSampleDetails')) {
        throw Error('Expected readSampleDetails calls or one returnCandidates call');
      }
      messages.push({
        role: 'assistant',
        content: response.content,
        reasoning_content: response.reasoning_content,
        thinking_blocks: response.thinking_blocks,
        ...(response.reasoning_details?.length && { reasoning_details: response.reasoning_details }),
        tool_calls: calls.map(call => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      });
      for (const call of calls) {
        let args: unknown;
        try { args = JSON.parse(call.arguments); } catch { args = null; }
        messages.push({
          role: 'tool', tool_call_id: call.id, name: call.name, content: lookup.read(args),
        });
      }
    }
  };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve,reject)=>{
    const aborted=()=>reject(signal.reason ?? new DOMException('Aborted','AbortError'));
    signal.addEventListener('abort',aborted,{once:true});
    if(signal.aborted)aborted();
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',aborted));
  });
}
