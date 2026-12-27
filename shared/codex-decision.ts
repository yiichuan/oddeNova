import { isValidCandidateSoundId } from './candidate-sound-id';

export const routerTimeouts = {
  decision: { generation: 35_000, server: 210_000, client: 225_000 },
  progress: { generation: 8_000, server: 15_000, client: 20_000 },
  delivery: { generation: 35_000, server: 35_000, client: 45_000 },
};

export class DecisionError extends Error {}

export interface DecisionFailure {
  raw: string;
  reason: string;
  retryCount: number;
  durationMs: number;
}

export type RouterFunction = { name: string; description?: string; parameters: object };
export type RouterRead = { type: 'routerRead'; token: string; tool: string; args: Record<string, unknown> };
type Field = { type: string; minimum?: number; items?: Field; maxItems?: number };

// Router tools use scalar fields and arrays of scalars. Reject unknown types.
function matchesField(value: unknown, field: Field): boolean {
  switch (field.type) {
    case 'string': return typeof value === 'string' && !!value.trim();
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return typeof value === 'number' && Number.isInteger(value) && value >= (field.minimum ?? -Infinity);
    case 'array': return Array.isArray(value) && value.length <= (field.maxItems ?? Infinity)
      && value.every(item => field.items && matchesField(item, field.items));
    default: return false;
  }
}

export function validateDecision(text: string, functions: RouterFunction[], zh: boolean) {
  function invalid(reasonZh: string, reasonEn: string): never {
    // Only application-owned diagnostics enter the retry instructions.
    throw new DecisionError(zh ? reasonZh : reasonEn);
  }
  if (text.length > 100000) invalid('输出超过 100000 个字符。', 'Output exceeded 100000 characters.');
  const trimmed = text.trim();
  const json = trimmed.length >= 6 && trimmed.startsWith('```') && trimmed.endsWith('```')
    ? trimmed.slice(3, -3).replace(/^json/i, '').trim() : trimmed;
  let data;
  try { data = JSON.parse(json); }
  catch (error) {
    // Never quote parser messages: they can contain model or retrieved text.
    const offset = error instanceof SyntaxError && /position (\d+)/.exec(error.message);
    if (offset) {
      const n = Number(offset[1]) + 1;
      if (/after JSON/.test(error.message)) {
        return invalid(`第 ${n} 个字符起有多余内容。`, `Unexpected content after JSON at character ${n}.`);
      }
      return invalid(`第 ${n} 个字符处 JSON 语法错误。`, `Invalid JSON at character ${n}.`);
    }
    return invalid('无法解析 JSON，需要完整的 JSON 对象。', 'Expected a complete JSON object.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) invalid('需要一个对象。', 'Expected an object.');
  const count = Object.keys(data).length;
  if ('reply' in data) {
    if (count !== 1 || typeof data.reply !== 'string' || !data.reply.trim()) {
      invalid('直接回答只含非空字符串 reply。', 'A direct answer contains only a nonempty reply string.');
    }
    return { reply: data.reply.trim() as string };
  }
  const fn = functions.find(f => f.name === data.name);
  if (!fn) return invalid('name 必须是本轮可用的函数名。', 'Use a function name available this turn.');
  const args = data.arguments;
  if (count !== 2 || !args || typeof args !== 'object' || Array.isArray(args)) {
    invalid('函数调用顶层只含 name 和 arguments，所有参数都放在 arguments 对象中。',
      'Use only name and arguments at the top level. Put all parameters inside the arguments object.');
  }
  const { properties, required = [] } = fn.parameters as { properties: Record<string, Field>; required?: string[] };
  for (const name of required) {
    if (!Object.hasOwn(args, name)) invalid(`缺少 arguments.${name}。`, `Missing arguments.${name}.`);
  }
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) invalid('arguments 中含未定义的字段。', 'Unexpected field in arguments.');
    if (!matchesField(value, properties[name]) ||
      (name === 'sampleCandidateId' && !isValidCandidateSoundId(String(value)))) {
      invalid(`arguments.${name} 不符合参数定义。`, `Invalid arguments.${name}. Check its schema.`);
    }
  }
  return { name: fn.name, arguments: args as Record<string, unknown> };
}
