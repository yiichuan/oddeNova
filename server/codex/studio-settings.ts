import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseStudioAgent, type StudioAgent, type StudioSettings } from '../../shared/studio-agent';

const defaultsFile = join(homedir(), '.oddenova', 'studio-agent.json');

// Only persisted preferences and ledgers can use this migration. API input stays Codex-only.
export function storedAgent(saved: unknown): StudioAgent {
  if (saved && typeof saved === 'object' && 'engine' in saved && saved.engine === 'claude-code')
    return parseStudioAgent({ ...saved, engine: 'codex', provider: 'deepseek' });
  return parseStudioAgent(saved);
}

export async function defaultAgent(file = defaultsFile): Promise<StudioAgent> {
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'));
    return storedAgent(saved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { engine: 'codex' };
    throw error;
  }
}

export async function studioSettings(selection?: unknown, file = defaultsFile, env = process.env,
  keyConfigured = !!env.DEEPSEEK_API_KEY?.trim()): Promise<StudioSettings> {
  const agent = selection === undefined ? await defaultAgent(file) : parseStudioAgent(selection);
  if (selection !== undefined) {
    if (!keyConfigured) throw Error('deepseek_unavailable');
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + '.' + randomUUID();
    await writeFile(temp, JSON.stringify(agent), { flag: 'wx', mode: 0o600 });
    await rename(temp, file);
  }
  return { agent, keyConfigured };
}
