import { readFile, rename, writeFile } from 'node:fs/promises';
import { codexEfforts, type CodexModelSettings } from '../../shared/codex-models';
import type { Rpc } from './rpc';

type Catalog = {
  data: { model: string; hidden: boolean; isDefault: boolean; supportedReasoningEfforts?: { reasoningEffort: string }[] }[];
  nextCursor: string | null;
};

// One preference per administrator sandbox, outside all agent-readable roots.
export class CloudModels {
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
  }

  private async load() {
    try {
      return (await readFile(this.file, 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  async settings(rpc: Pick<Rpc, 'request'>, selection?: string): Promise<CodexModelSettings> {
    const catalog = await codexCatalog(rpc);
    if (selection !== undefined) {
      if (selection && !catalog.models.includes(selection)) throw Error('model_unavailable');
      // accountGate serializes saves and excludes active music operations.
      await writeFile(this.file + '.new', selection, { mode: 0o600 });
      await rename(this.file + '.new', this.file);
    }
    return { ...catalog, selected: selection ?? await this.load() };
  }

  async resolve(rpc: Pick<Rpc, 'request'>) {
    const { models, selected, defaultModel } = await this.settings(rpc);
    if (selected && !models.includes(selected)) throw Error('model_unavailable');
    return selected || defaultModel || undefined;
  }
}

export async function codexCatalog(rpc: Pick<Rpc, 'request'>): Promise<CodexModelSettings> {
  const efforts: Record<string, string[]> = Object.create(null);
  const models = new Set<string>();
  let defaultModel: string | null = null;
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page: Catalog = await rpc.request('model/list', {
      modelProvider: 'openai', includeHidden: false, cursor, limit: 100,
    });
    for (const item of page.data) {
      if (item.hidden || !item.model) continue;
      models.add(item.model);
      if (item.supportedReasoningEfforts) efforts[item.model] = codexEfforts.filter(level =>
        item.supportedReasoningEfforts?.some(entry => entry.reasoningEffort === level));
      if (item.isDefault) defaultModel = item.model;
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw Error('Invalid Codex model cursor');
    if (cursor) seen.add(cursor);
  } while (cursor);
  if (!models.size) throw Error('Empty Codex catalog');

  return { models: [...models], defaultModel, selected: '', ...(Object.keys(efforts).length && { efforts }) };
}

export async function localCodexCatalog(rpc: Pick<Rpc, 'request'>) {
  const result = await codexCatalog(rpc);
  const { config } = await rpc.request<{ config: { model?: string } }>('config/read', { includeLayers: false });
  if (config.model && result.models.includes(config.model)) result.selected = config.model;
  return result;
}
