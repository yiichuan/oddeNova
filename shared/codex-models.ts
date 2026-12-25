export interface CodexModelSettings {
  models: string[];
  efforts?: Record<string, string[]>;
  defaultModel: string | null;
  /** Empty selects the account's current Codex default. */
  selected: string;
}

export const codexEfforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const;
export type CodexOptions = { mainModel: string; effort: string; pickerModel: string; pickerEffort: string };
export const defaultCodexOptions: CodexOptions = { mainModel: '', effort: '', pickerModel: '', pickerEffort: '' };

export function parseCodexOptions(input: unknown): CodexOptions {
  if (!input || typeof input !== 'object') throw Error('invalid_agent');
  const result = { ...defaultCodexOptions };
  for (const field of Object.keys(result) as (keyof CodexOptions)[]) {
    const value = (input as Record<string, unknown>)[field];
    if (typeof value !== 'string' || (value && (field.endsWith('Model')
      ? !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)
      : !codexEfforts.some(level => level === value)))) throw Error('invalid_agent');
    result[field] = value;
  }
  return result;
}

export function validCodexOptions(settings: CodexModelSettings, options: CodexOptions) {
  const main = options.mainModel || settings.selected || settings.defaultModel;
  const valid = (model: string | null, effort: string) =>
    (!model || settings.models.includes(model)) && (!effort || !!(model && settings.efforts?.[model]?.includes(effort)));
  return valid(main, options.effort) && valid(options.pickerModel || main, options.pickerEffort);
}
