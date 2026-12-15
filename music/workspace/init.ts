import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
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

async function references(skills: string) {
  async function put(path: string, body: string) {
    const [skill, file] = path.split('/');
    const dir = resolve(skills, skill, 'references');
    await mkdir(dir, { recursive: true });
    await writeFile(resolve(dir, file), body + '\n');
  }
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
  await put('strudel/index.md', functionIndexText() + '\n\n' + Object.keys(TOPICS).join(', '));
  await put(
    'strudel/topics.md',
    Object.entries(TOPICS)
      .map(([id, t]) => '## ' + id + ' · ' + t.title + '\n' + t.text)
      .join('\n\n'),
  );
  await put('composition/arrangement.md', excerpt('### 三、各个维度', '**构思的记录**'));
  await put(
    'score/notation.md',
    excerpt('- **头部**', '- **调与和弦**')
      .replace('《依据声音特征选择采样》', 'samples Skill')
      .replace('《音色设计》', 'sound-design Skill'),
  );
  await put(
    'sound-design/tone.md',
    SOUND_DESIGN.zh.replace('《Strudel 速查表》与 `strudelDocs`', 'strudel 的 references/functions.jsonl'),
  );
  await put(
    'styles/index.md',
    STYLE_CATALOG.map((s) =>
      [s.id, s.name, ...s.aliases, STYLE_CARDS[s.id] ? s.id + '.md' : ''].join(' · '),
    ).join('\n'),
  );
  for (const [id, card] of Object.entries(STYLE_CARDS)) {
    const examples = (STYLE_EXEMPLARS[id] ?? []).map((e) =>
      ['## ' + e.title, e.notes, '~~~abc', e.abc, '~~~'].join('\n'),
    );
    await put('styles/' + id + '.md', [card, ...examples].join('\n\n'));
  }
  return {
    functions: names.size,
    topics: Object.keys(TOPICS).length,
    styles: STYLE_CATALOG.length,
    cards: Object.keys(STYLE_CARDS).length,
  };
}

export async function init(dir: string) {
  const agent = (await readFile(resolve(music, 'workspace/agent.md'), 'utf8')).replace('{{persona}}', () =>
    buildPersonaBlock('zh'),
  );
  await mkdir(dir, { mode: 0o700 });
  const skills = resolve(dir, '.agents/skills');
  await cp(resolve(music, 'skills'), skills, { recursive: true });
  const counts = await references(skills);
  await writeFile(resolve(dir, 'AGENTS.md'), agent);
  await writeFile(resolve(dir, '.gitignore'), '.nova/cache/\n*.wav\n.env*\n');
  await writeFile(resolve(dir, 'music.strudel'), '');
  await promisify(execFile)('git', ['init', '-q', dir]);
  return { directory: dir, ...counts };
}
