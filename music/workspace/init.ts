import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildPersonaBlock } from '../../src/prompts/persona/oddenova';
import { STYLE_CATALOG } from '../../src/agent/styles/catalog';
import { STYLE_CARDS, STYLE_EXEMPLARS } from '../../src/agent/styles';
import { functionIndexText, lookupFunction, type JsdocData } from '../../src/agent/knowledge';
import { ABSENT, FUNCTION_NOTES, REPL_NAMES, TOPICS } from '../../src/agent/knowledge/annotations';
import { COMPOSITION } from '../../src/prompts/modules/composition';
import { SOUND_DESIGN } from '../../src/prompts/modules/sound-design';

const music = resolve(import.meta.dirname, '..');
function excerpt(from: string, to: string) {
  const start = COMPOSITION.zh.indexOf(from);
  const end = COMPOSITION.zh.indexOf(to, start + 1);
  if (start < 0 || end < 0) throw Error('作曲资料标题已变化，请更新导出范围');
  return COMPOSITION.zh.slice(start, end).trim();
}

// Outside each song's Git repository and the directory Vite empties on build.
export const knowledgeRoot = resolve(music, '../node_modules/.nova-knowledge');

async function references() {
  const guide = (path: string) => readFile(resolve(music, 'knowledge', path + '.md'), 'utf8');
  async function put(path: string, body: string) {
    const target = resolve(knowledgeRoot, path);
    await mkdir(dirname(target), { recursive: true });
    // Readers in other sessions always see a complete file, including during rebuilds.
    const temp = target + '.' + randomUUID();
    await writeFile(temp, body.trimEnd() + '\n', { flag: 'wx', mode: 0o444 });
    await rename(temp, target);
  }
  for (const path of ['notation/example', 'samples/selection', 'sound-design/mixing'])
    await put(path + '.md', await guide(path));
  const jsdoc: JsdocData = JSON.parse(
    await readFile(resolve(music, '../src/agent/knowledge/strudel-jsdoc.generated.json'), 'utf8'),
  );
  const names = new Set([
    ...jsdoc.functions.map((f) => f.name),
    ...Object.keys(FUNCTION_NOTES),
    ...REPL_NAMES,
    ...Object.keys(ABSENT),
  ]);
  await put('strudel/jsdoc.jsonl', jsdoc.functions.map((f) => JSON.stringify(f)).join('\n'));
  await put(
    'strudel/functions.jsonl',
    [...names].map((name) => JSON.stringify(lookupFunction(name, jsdoc))).join('\n'),
  );
  await put('strudel/index.md', await guide('strudel/guide') + '\n' + functionIndexText() + '\n\n' + Object.keys(TOPICS).join(', '));
  await put(
    'strudel/topics.md',
    Object.entries(TOPICS)
      .map(([id, t]) => '## ' + id + ' · ' + t.title + '\n' + t.text)
      .join('\n\n'),
  );
  await put('composition/arrangement.md', await guide('composition/guide') + '\n' + excerpt('### 三、各个维度', '**构思的记录**'));
  await put(
    'notation/abc.md',
    excerpt('- **头部**', '- **调与和弦**')
      .replace('《依据声音特征选择采样》', 'samples/selection.md')
      .replace('《音色设计》', 'sound-design/tone.md'),
  );
  await put(
    'sound-design/tone.md',
    SOUND_DESIGN.zh.replace('《Strudel 速查表》与 `strudelDocs`', 'strudel/functions.jsonl'),
  );
  await put(
    'styles/index.md',
    await guide('styles/guide') + '\n' + STYLE_CATALOG.map((s) =>
      [s.id, s.name, ...s.aliases, STYLE_CARDS[s.id] ? s.id + '.md' : ''].join(' · '),
    ).join('\n'),
  );
  for (const [id, card] of Object.entries(STYLE_CARDS)) {
    const examples = (STYLE_EXEMPLARS[id] ?? []).map((e) =>
      ['## ' + e.title, e.notes, '~~~abc', e.abc, '~~~'].join('\n'),
    );
    await put('styles/' + id + '.md', ['# 风格资料 · ' + id, card, ...examples].join('\n\n'));
  }
  return {
    functions: names.size,
    topics: Object.keys(TOPICS).length,
    styles: STYLE_CATALOG.length,
    cards: Object.keys(STYLE_CARDS).length,
  };
}

let shared: ReturnType<typeof references> | undefined;

export function ensureKnowledge() {
  return shared ??= references().catch(error => {
    shared = undefined;
    throw error;
  });
}

export async function projectInstructions(locale: 'zh' | 'en' = 'zh') {
  const file = locale === 'en' ? 'agent.en.md' : 'agent.md';
  const template = await readFile(resolve(music, 'workspace', file), 'utf8');
  return template.replace('{{persona}}', () => buildPersonaBlock(locale));
}

export async function init(dir: string) {
  const [agent, counts] = await Promise.all([projectInstructions(), ensureKnowledge()]);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(resolve(dir, 'AGENTS.md'), agent);
  await writeFile(resolve(dir, '.gitignore'), '.nova/cache/\n*.wav\n.env*\n');
  await writeFile(resolve(dir, 'music.strudel'), '');
  await promisify(execFile)('git', ['init', '-q', dir]);
  return { directory: dir, knowledge: knowledgeRoot, ...counts };
}
