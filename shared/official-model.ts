export const DEFAULT_OFFICIAL_MODEL = 'deepseek/deepseek-v4-flash';

export function isOpenRouterModelId(value: string): boolean {
  return /^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/.test(value);
}
