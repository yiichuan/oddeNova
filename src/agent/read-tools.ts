import { researchTool } from '../../shared/codex-research';
import { searchDomains } from '../../shared/web-reader';
import type { LLMCaller } from './loop';
import { PIECE_READ_TOOLS, type PieceReadTool } from './piece-query';

export type PieceReader = (tool: PieceReadTool, args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;
export type ImageReader = (focus: string, numbers?: number[], signal?: AbortSignal) => Promise<string>;
export type HummingReader = (takes?: number[], signal?: AbortSignal) => Promise<string>;

export interface ReadCallbacks {
  readResearch?: (id?: string, signal?: AbortSignal) => Promise<string>;
  readPiece?: PieceReader;
  searchWeb?: (query: string, allowedDomains?: string[], signal?: AbortSignal) => Promise<string>;
  readWebPage?: (url: string, signal?: AbortSignal) => Promise<string>;
  readImage?: ImageReader;
  readWebImage?: (url: string, focus: string, page?: string, signal?: AbortSignal) => Promise<string>;
  readHumming?: HummingReader;
}

const BAR = { type: 'integer', minimum: 1, description: 'Bar number, counted from 1.' };
const LAYERS = { type: 'array', items: { type: 'string' }, description: 'Layer names to read; all layers when left out.' };

/** Read-only queries of the current piece; Router reads before it answers or briefs. */
const PIECE_TOOLS: Parameters<LLMCaller['chatWithTools']>[1] = [
  {
    type: 'function',
    function: {
      name: 'pieceOverview',
      description: 'Read the current piece: tempo, seconds per bar, number of bars and length; each layer\'s sound, range and the bars where it sounds; the sections planned when it was composed, with their bars and times (the composer\'s intent); the lead voice and motif.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pieceContour',
      description: 'Read how the piece develops bar by bar (a few bars per row over long stretches): time, the layers sounding, onsets, range and loudness, as the code actually plays. Shows where the music builds, peaks, thins out, and where a layer enters or leaves.',
      parameters: { type: 'object', properties: { from: BAR, to: BAR, layers: LAYERS }, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pieceNotes',
      description: 'Read the notes and hits of up to 16 bars, beat by beat, with their time.',
      parameters: { type: 'object', properties: { from: BAR, to: BAR, layers: LAYERS }, required: ['from'], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pieceTime',
      description: 'Convert bars to times and times to bars, so no counting or arithmetic is needed.',
      parameters: {
        type: 'object',
        properties: {
          bars: { type: 'array', items: BAR },
          times: { type: 'array', items: { type: 'string' }, description: 'Times as m:ss or seconds.' },
        },
        additionalProperties: false,
      },
    },
  },
];

/** Looks things up on the web; offered only when the provider can search. */
const WEB_SEARCH_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'webSearch',
    description: 'Search the web and get a sourced answer: facts about songs, artists, albums, genres, instruments, music history, events, or anything else outside this session. Use it when you cannot answer or are unsure. A search that returns no results means the answer is unknown.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A standalone question with the context needed to answer it, since the search model sees only the query; in the language most likely to find good sources.' },
        allowedDomains: {
          type: 'array', maxItems: 10, items: { type: 'string' },
          description: 'Domain names to search when the user specifies a site. Use names without schemes or paths.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
};

/** Opens one web page; offered whenever pages can be read. */
const WEB_PAGE_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'readWebPage',
    description: 'Read a web page by URL. Returns its text and image references in page order. Use readImage to inspect any of those images.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The page address, http(s), exactly as given or found.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
};

/** Looks at images the user attached; offered only when the conversation has some. */
const IMAGE_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'readImage',
    description: 'Ask a vision model to inspect attached images by number, or one public image by URL, for a specific purpose. Returns the model\'s observations, including uncertainty it reports.',
    parameters: {
      type: 'object',
      properties: {
        focus: { type: 'string', description: 'What to look for or read out, self-contained, since it decides what the model looks at: e.g. "transcribe the score exactly, bar by bar" or "describe the mood, colours and setting".' },
        images: { type: 'array', items: { type: 'integer' }, description: 'Attachment numbers from the conversation. Omit to read this message\'s attachments when url is absent.' },
        url: { type: 'string', description: 'Public image address from a page or supplied by the user. Omit when reading attachments.' },
        page: { type: 'string', description: 'Address of the page containing the image, if known.' },
      },
      required: ['focus'],
      additionalProperties: false,
    },
  },
};

/** Reads hummed takes the user recorded; offered only when the conversation has some. */
const HUMMING_TOOL: Parameters<LLMCaller['chatWithTools']>[1][number] = {
  type: 'function',
  function: {
    name: 'readHumming',
    description: 'Transcribe hummed takes the user recorded (listed in session.hummingTakes; you do not hear them) and return a summary of each: estimated tempo and meter, the number of notes and their range, the opening pitches, and the melody\'s style. For composition the result includes the full transcription with note timing, rests and pitch contours. Stored transcriptions can be reused.',
    parameters: {
      type: 'object',
      properties: {
        takes: { type: 'array', items: { type: 'integer' }, description: 'Numbers from session.hummingTakes; omit to read the takes attached to this message.' },
      },
      additionalProperties: false,
    },
  },
};

export const READ_TOOL_NAMES = new Set([...PIECE_TOOLS, WEB_SEARCH_TOOL, WEB_PAGE_TOOL, IMAGE_TOOL, HUMMING_TOOL]
  .map(tool => tool.function.name).concat('readResearch'));

function trimmed(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function numbers(value: unknown): number[] | undefined {
  return Array.isArray(value) && value.length ? value.filter((n): n is number => Number.isInteger(n)) : undefined;
}

const READ_DESCRIPTIONS_ZH: Record<string, string> = {
  pieceOverview: '查看基线作品的速度、总时长、音层、段落、主奏和动机。',
  pieceContour: '查看基线作品逐小节实际演奏的音层、起音、音域和力度。',
  pieceNotes: '逐拍读取基线作品的音符和击打时间，每次最多 16 小节。',
  pieceTime: '换算基线作品的小节号和时间。',
  webSearch: '按查询搜索网页，返回结果摘要和出处。',
  readWebPage: '按 URL 读取网页，返回正文和按页面顺序排列的图片引用。用 readImage 查看图片。',
  readImage: '让视觉模型按 focus 查看编号附件或一张公开 URL 图片，返回观察结果和识别不确定处。',
  readHumming: '读取编号录音的哼唱转写。Router 获得摘要，Session 获得音高、时值、休止和音高轮廓。',
};

export function createReadTools(callbacks: ReadCallbacks, locale: 'zh' | 'en' = 'en') {
  return {
    schemas: [
      ...(callbacks.readResearch ? [{ type: 'function' as const, function: researchTool(locale === 'zh') }] : []),
      ...(callbacks.readPiece ? PIECE_TOOLS : []),
      ...(callbacks.searchWeb ? [WEB_SEARCH_TOOL] : []),
      ...(callbacks.readWebPage ? [WEB_PAGE_TOOL] : []),
      ...(callbacks.readImage || callbacks.readWebImage ? [IMAGE_TOOL] : []),
      ...(callbacks.readHumming ? [HUMMING_TOOL] : []),
    ].map(tool => {
      if (tool === IMAGE_TOOL && !callbacks.readWebImage) {
        const parameters = tool.function.parameters as { properties: Record<string, unknown> };
        const { focus, images } = parameters.properties;
        return { ...tool, function: { ...tool.function,
          description: locale === 'zh' ? '让视觉模型按 focus 查看编号附件，返回观察结果。'
            : 'Ask a vision model to inspect attached images by number for a specific purpose.',
          parameters: { ...parameters, properties: { focus, images } },
        } };
      }
      if (locale !== 'zh' || tool.function.name === 'readResearch') return tool;
      const description = READ_DESCRIPTIONS_ZH[tool.function.name];
      if (tool !== WEB_SEARCH_TOOL) return { ...tool, function: { ...tool.function, description } };
      const parameters = tool.function.parameters as { properties: Record<string, object> };
      return { ...tool, function: { ...tool.function, description, parameters: { ...parameters, properties: {
        ...parameters.properties,
        allowedDomains: { ...parameters.properties.allowedDomains, description: '用户指定网站时填域名，省略协议和路径。' },
      } } } };
    }),
    async read(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
      switch (tool) {
        case 'readResearch':
          if (!callbacks.readResearch) throw Error('Research unavailable');
          return signal
            ? callbacks.readResearch(trimmed(args.id) || undefined, signal)
            : callbacks.readResearch(trimmed(args.id) || undefined);
        case 'webSearch': {
          const query = trimmed(args.query);
          if (!query || !callbacks.searchWeb) throw new Error('webSearch is unavailable or missing a query');
          const domains = searchDomains(args.allowedDomains);
          if (!domains || query.length > 1000) throw new Error('Invalid webSearch query or domains');
          if (signal) return domains.length ? callbacks.searchWeb(query, domains, signal) : callbacks.searchWeb(query, undefined, signal);
          return domains.length ? callbacks.searchWeb(query, domains) : callbacks.searchWeb(query);
        }
        case 'readWebPage': {
          const url = trimmed(args.url);
          if (!/^https?:\/\//i.test(url) || !callbacks.readWebPage) throw new Error('readWebPage needs an http(s) url');
          return signal ? callbacks.readWebPage(url, signal) : callbacks.readWebPage(url);
        }
        case 'readImage': {
          const focus = trimmed(args.focus);
          if (!focus) throw new Error('readImage needs a focus');
          if (args.url !== undefined) {
            const url = trimmed(args.url);
            if (!/^https?:\/\//i.test(url) || !callbacks.readWebImage || args.images !== undefined) {
              throw new Error('readImage needs a public image URL or attachment numbers');
            }
            const page = trimmed(args.page) || undefined;
            return signal ? callbacks.readWebImage(url, focus, page, signal) : callbacks.readWebImage(url, focus, page);
          }
          if (!callbacks.readImage) throw new Error('No attached images; use a public image URL');
          const chosen = numbers(args.images);
          const selected = chosen?.length ? chosen : undefined;
          return signal ? callbacks.readImage(focus, selected, signal) : callbacks.readImage(focus, selected);
        }
        case 'readHumming': {
          if (!callbacks.readHumming) throw new Error('This conversation has no hummed takes');
          const chosen = numbers(args.takes);
          const selected = chosen?.length ? chosen : undefined;
          return signal ? callbacks.readHumming(selected, signal) : callbacks.readHumming(selected);
        }
        default:
          if (!callbacks.readPiece || !(PIECE_READ_TOOLS as readonly string[]).includes(tool)) {
            throw new Error(`Unknown read ${tool}`);
          }
          return signal ? callbacks.readPiece(tool as PieceReadTool, args, signal) : callbacks.readPiece(tool as PieceReadTool, args);
      }
    },
  };
}

export type ReadTools = ReturnType<typeof createReadTools>;
