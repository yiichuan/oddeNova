import type { SampleQuery } from './sample-search';
import { measuredEnvelopeTextEn } from './measured-envelope';
import { categoryEn, descriptionEn, overviewOf, type SampleEnglish } from './sample-guide';
import { serializeFullCatalog } from './sample-catalog-context';
import type { SampleRoleQuery, SampleSearchResult } from './sample-search-batch';

export const MODEL_SEARCH_TOOL = {type:'function' as const,function:{name:'returnCandidates',description:'返回本次音色需求的候选文件及理由。',parameters:{type:'object',additionalProperties:false,required:['candidates'],properties:{candidates:{type:'array',maxItems:10,items:{type:'object',additionalProperties:false,required:['variantId','reason'],properties:{variantId:{type:'string'},reason:{type:'string'}}}}}}}};

// Keep the single-query exports above for the existing offline experiments
// (their prompt lives in src/prompts/sample-search.ts).

export const MODEL_BATCH_SEARCH_TOOL = {
  type: 'function' as const,
  function: {
    name: 'returnCandidates',
    description: '按输入 id 返回每组音色需求的候选文件及理由，无匹配时保留空组。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['results'],
      properties: {
        results: {
          type: 'array', minItems: 1,
          items: {
            type: 'object', additionalProperties: false, required: ['id', 'candidates'],
            properties: {
              id: { type: 'string' },
              candidates: { type: 'array', items: MODEL_SEARCH_TOOL.function.parameters.properties.candidates.items },
            },
          },
        },
      },
    },
  },
};

export const SAMPLE_GUIDE_RESULT_TOOL = {
  type: 'function' as const,
  function: {
    name: 'returnCandidates',
    description: '按查询 id 返回已读取的候选 variantId，无匹配时返回空数组。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['results'],
      properties: {
        results: {
          type: 'array', minItems: 1,
          items: {
            type: 'object', additionalProperties: false, required: ['id', 'variantIds'],
            properties: {
              id: { type: 'string' },
              variantIds: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
  },
};

/** Preserve valid groups; missing, duplicate or invalid groups can be searched again. */
/** What a candidate is described with: the guide's overviews and the English for catalog text. */
export interface CandidateText {
  overviews?: ReadonlyMap<string, string>;
  english?: SampleEnglish;
}

export function resolveModelSearchResults(
  value: unknown, rows: ReturnType<typeof serializeFullCatalog>['rows'], queries: SampleRoleQuery[],
  format: 'candidates' | 'variantIds' = 'candidates', text: CandidateText = {},
): SampleSearchResult<ReturnType<typeof resolveCandidateFiles>[number]>[] {
  if (!Array.isArray(value)) throw Error('Missing results');
  const ids = new Set(queries.map(query => query.id));
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const group of value) {
    if (!group || typeof group !== 'object' || Array.isArray(group) || typeof group.id !== 'string' || !ids.has(group.id)) {
      throw Error('Invalid or unknown query id');
    }
    const entries = groups.get(group.id) ?? [];
    entries.push(group);
    groups.set(group.id, entries);
  }
  return queries.map(query => {
    const entries = groups.get(query.id) ?? [];
    if (entries.length !== 1) return {
      id: query.id, ok: false, error: entries.length ? 'Duplicate query result; retry this id.' : 'Missing query result; retry this id.',
    };
    try {
      const candidates = format === 'variantIds' ? readVariantIds(entries[0].variantIds, rows) : entries[0].candidates;
      return { id: query.id, ok: true, candidates: resolveCandidateFiles(candidates, rows, format, text) };
    } catch (error) {
      return { id: query.id, ok: false, error: error instanceof Error ? error.message : 'Invalid candidates; retry this id.' };
    }
  });
}

/**
 * The retrieval model sometimes answers with the `name:index` it sees in each
 * file's playback column (`s("gm_piano:11")`) instead of the variantId. Map
 * those to the opened file, and drop ids that match nothing, so one bad id
 * does not discard the group's valid candidates.
 */
function readVariantIds(value: unknown, rows: ReturnType<typeof serializeFullCatalog>['rows']): string[] {
  if (!Array.isArray(value)) throw Error('Invalid candidates');
  let byPlayback: Map<string, string> | undefined;
  const ids = new Set<string>();
  const unknown: string[] = [];
  for (const candidate of value) {
    if (typeof candidate !== 'string') throw Error('Invalid or duplicate candidate');
    if (rows[candidate]) { ids.add(candidate); continue; }
    byPlayback ??= playbackIndex(rows);
    const id = byPlayback.get(candidate.trim());
    if (id) ids.add(id);
    else unknown.push(candidate);
  }
  if (!ids.size && unknown.length) throw Error(`Unknown variantId: ${unknown.join(', ')}`);
  return [...ids];
}

function playbackIndex(rows: ReturnType<typeof serializeFullCatalog>['rows']) {
  const index = new Map<string, string>();
  for (const [id, { sample, variant }] of Object.entries(rows)) {
    const key = `${sample.key}:${variant.index}`;
    if (!index.has(key)) index.set(key, id);
  }
  return index;
}

export function resolveModelCandidates(value: unknown, rows: ReturnType<typeof serializeFullCatalog>['rows'], input: SampleQuery) {
  const limit=input.limit??5;
  if(!Array.isArray(value)||value.length>limit||value.length>10)throw Error('Invalid candidate count');
  return resolveCandidateFiles(value, rows);
}

function resolveCandidateFiles(
  value: unknown,
  rows: ReturnType<typeof serializeFullCatalog>['rows'],
  format: 'candidates' | 'variantIds' = 'candidates',
  { overviews = new Map(), english = new Map() }: CandidateText = {},
) {
  if (!Array.isArray(value)) throw Error('Invalid candidates');
  const seen=new Set<string>();
  return value.map(candidate => {
    const variantId = format === 'variantIds' ? candidate : candidate?.variantId;
    const reason = format === 'candidates' ? candidate?.reason : undefined;
    if (typeof variantId !== 'string' || seen.has(variantId) ||
        (format === 'candidates' && (typeof reason !== 'string' || !reason.trim()))) {
      throw Error('Invalid or duplicate candidate');
    }
    seen.add(variantId);
    const row = rows[variantId];
    if (!row) throw Error(`Unknown variantId: ${variantId}`);
    const {sample,variant}=row;
    const description = descriptionEn(variant, english);
    return {variantId:variant.id,name:sample.key,category:categoryEn(sample, english),overview:overviewOf(sample, overviews),
      index:variant.index,rootNote:variant.rootNote,
      articulation:variant.articulation,features:variant.features,annotationStatus:variant.annotationStatus,
      ...(variant.measuredEnvelope && { envelope: measuredEnvelopeTextEn(variant.measuredEnvelope) }),
      ...(description && { description: description.text, associations: description.associations }),
      playback:variant.playback,variantCount:sample.variants.length,alternatives:[],
      ...(reason === undefined ? {} : { selectionReason: reason })};
  });
}

export const READ_SAMPLE_DETAILS_TOOL = {
  type: 'function' as const,
  function: {
    name: 'readSampleDetails',
    description: '批量展开导览中尚未读取的准确音色名称，返回文件级标注、variantId 和全部已读音色名称。已读详情保留在对话中，可直接比较。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['names'],
      properties: { names: { type: 'array', minItems: 1, items: { type: 'string' } } },
    },
  },
};
