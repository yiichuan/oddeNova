export type StudioSound = {
  variantId: string;
  sound: string;
  description?: string;
  reason?: string;
  label?: string;
};

export type StudioAudition = {
  status: 'unavailable' | 'empty' | 'ready';
  candidates: StudioSound[];
  search?: {
    guideChars: number;
    reads: { names: string[]; midi: number; added: number }[];
    calls: { durationMs: number; inputTokens?: number; cachedTokens?: number }[];
  };
};

export type AuditionQuery = {
  style?: string;
  different?: boolean;
  useCurrentPiece?: boolean;
  register?: string;
  count?: number;
};

export interface AuditionRequest {
  userRequest: string;
  task: string;
  query: AuditionQuery;
  previous: string[];
  persona: string;
  evidence?: unknown;
  targetMidi?: number;
}

export function auditionFields(zh: boolean) {
  return {
    style: { type: 'string', description: zh ? '试听时可附上所需曲风的推荐标注。' : 'Optional genre for additional recommendations in preview details.' },
    different: { type: 'boolean', description: zh ? '换一批时为真，排除上次展示的音色。' : 'True for another batch, excluding the last displayed sounds.' },
    useCurrentPiece: { type: 'boolean', description: zh ? '需要结合现有作品选音时为真。' : 'True to match the current piece.' },
    register: { type: 'string', description: zh ? '目标试听音高，如 C3。未指定时省略。' : 'Target audition pitch such as C3. Omit when unspecified.' },
    count: { type: 'integer', minimum: 1, maximum: 32, description: zh ? '试听数量，默认 5。' : 'Number of previews, default 5.' },
  };
}

export function readAuditionQuery(raw: Record<string, unknown>): AuditionQuery {
  const query: AuditionQuery = {};
  if (typeof raw.style === 'string') query.style = raw.style.trim().slice(0, 80);
  for (const key of ['different', 'useCurrentPiece'] as const)
    if (typeof raw[key] === 'boolean') query[key] = raw[key];
  if (typeof raw.register === 'string') query.register = raw.register.slice(0, 8);
  if (typeof raw.count === 'number' && Number.isInteger(raw.count)) query.count = Math.max(1, Math.min(raw.count, 32));
  return query;
}
