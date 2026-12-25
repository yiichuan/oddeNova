import { resolve } from 'node:path';
import { mkdir, rm, writeFile } from 'node:fs/promises';

// Publish the tool definitions to the admin file browser, without credentials.
export async function buildAgent(destination = resolve(import.meta.dirname, '../..')) {
  const { agentTools } = await import('../mcp/agent.ts');
  const outDir = resolve(destination, 'node_modules/.nova-agent');
  await mkdir(outDir, { recursive: true });
  for (const name of ['nova', 'nova.mjs', 'claude-deepseek.json']) await rm(resolve(outDir, name), { force: true });
  for (const [name, context] of [
    ['codex-openai', { links: new Set() }],
    ['codex-openai-gpt-6.3-astra', { links: new Set(), listening: true }],
    ['codex-deepseek', { humming: true, links: new Set() }],
  ]) {
    const tools = agentTools(true, context);
    await writeFile(resolve(outDir, name + '.json'), JSON.stringify(tools, null, 2) + '\n');
  }
}
