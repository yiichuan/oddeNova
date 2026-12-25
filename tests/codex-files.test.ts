import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { browseCodexFiles } from '../server/codex-files';

let base: string;
const hash = 'a'.repeat(64);
const read = (...path: string[]) => browseCodexFiles(base, join(base, 'projects'), path);
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'nova-files-'));
  await mkdir(join(base, 'projects', hash, 'song', '.agents'), { recursive: true });
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

it('lists only song directories and blocks private files, links and traversal', async () => {
  const project = join(base, 'projects', hash);
  const song = join(project, 'song');
  await writeFile(join(project, 'ledger.json'), 'private');
  await writeFile(join(song, 'music.strudel'), 'note("a")');
  await writeFile(join(song, '.env.local'), 'private');
  await symlink(project, join(song, 'outside'));
  await symlink(join(project, 'ledger.json'), join(song, 'file'));
  await link(join(project, 'ledger.json'), join(song, 'alias'));
  expect(await read('songs')).toMatchObject({ entries: [{ name: hash }] });
  expect(await read('songs', hash)).toMatchObject({ entries: [{ name: '.agents' }, { name: 'music.strudel' }] });
  expect(await read('songs', hash, 'music.strudel')).toEqual({ content: 'note("a")', truncated: false });
  for (const path of [['..', 'ledger.json'], ['../ledger.json'], ['outside', 'ledger.json'], ['file'], ['alias'],
    ['.env.local'], ['.codex'], ['/etc/passwd'], ['a\\b']]) {
    await expect(read('songs', hash, ...path)).rejects.toThrow();
  }
  await expect(read('projects', hash, 'ledger.json')).rejects.toThrow();
});

it('handles empty, binary, and long UTF-8 previews', async () => {
  const dir = join(base, 'node_modules', '.nova-knowledge');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'empty'), '');
  await writeFile(join(dir, 'binary'), Buffer.from([1, 0, 2]));
  await writeFile(join(dir, 'large'), '谱'.repeat(200000));
  expect(await read('knowledge', 'empty')).toEqual({ content: '', truncated: false });
  expect(await read('knowledge', 'binary')).toMatchObject({ content: null });
  const result = await read('knowledge', 'large');
  expect(result).toMatchObject({ truncated: true });
  if (!('content' in result) || !result.nextOffset) throw Error('Missing next page');
  expect(result.content?.length).toBe(Math.floor(512 * 1024 / 3));
  const next = await browseCodexFiles(base, base, ['knowledge', 'large'], result.nextOffset);
  expect('content' in next && result.content! + next.content).toBe('谱'.repeat(200000));
  await expect(browseCodexFiles(base, base, ['knowledge', 'large'], -1)).rejects.toThrow();
});

it('restricts project browsing to runtime assets', async () => {
  for (const dir of ['src', 'music', 'public/sample-annotations', 'node_modules/.nova-agent'])
    await mkdir(join(base, dir), { recursive: true });
  for (const area of ['src', 'music', 'node_modules']) await expect(read(area)).rejects.toThrow();
  await writeFile(join(base, 'node_modules/.nova-agent/codex-openai.json'), 'tool');
  expect(await read('tools', 'codex-openai.json')).toMatchObject({ content: 'tool' });
  await writeFile(join(base, 'public/sample-annotations/catalog.json'), '{}');
  await writeFile(join(base, 'public/sample-annotations/other.json'), '{}');
  expect(await read('samples')).toMatchObject({ entries: [{ name: 'catalog.json' }] });
  await expect(read('samples', 'other.json')).rejects.toThrow();
});

it('labels session folders from their own ledger without exposing private fields or following links', async () => {
  const project = join(base, 'projects', hash);
  const ledger = join(project, 'ledger.json');
  const agent = { engine: 'codex', provider: 'deepseek', model: 'deepseek-flash' };
  await writeFile(ledger, JSON.stringify({ agent: { ...agent, secret: 'private' }, threadId: 'hidden' }));
  const listing = await read('songs');
  expect(listing).toMatchObject({ entries: [{ name: hash, agent }] });
  expect(JSON.stringify(listing)).not.toMatch(/private|hidden/);
  await expect(read('songs', hash, '..', 'ledger.json')).rejects.toThrow();
  await writeFile(ledger, JSON.stringify({ threadId: 'legacy', entries: [] }));
  expect(await read('songs')).toMatchObject({ entries: [{ agent: { engine: 'codex' } }] });
  await writeFile(ledger, JSON.stringify({ agent: { ...agent, model: 'unknown' } }));
  expect((await read('songs'))).not.toHaveProperty('entries.0.agent');
  await rm(ledger);
  await writeFile(join(base, 'other'), JSON.stringify({ agent }));
  await symlink(join(base, 'other'), ledger);
  expect(await read('songs')).not.toHaveProperty('entries.0.agent');
});
