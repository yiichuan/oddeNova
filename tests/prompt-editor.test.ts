import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promptCatalog } from '../server/prompt-editor-catalog';
import { parsePromptSource } from '../server/prompt-editor-source';
import { createPromptEditor } from '../server/prompt-editor';
import { PROMPT_EDITOR_API, type PromptEditorDocument } from '../shared/prompt-editor';

describe('prompt editor source', () => {
  it('finds editable or readable prompt text in every catalog entry', async () => {
    const root = process.cwd();
    const active = Number((await readFile(join(root, 'src/prompts/active.ts'), 'utf8')).match(/\.\/versions\/v(\d+)/)?.[1]);
    const files = await promptCatalog(root, active);
    for (const file of files) {
      const source = await readFile(join(root, file.path), 'utf8');
      expect(parsePromptSource(file, source).sections.length, file.path).toBeGreaterThan(0);
    }
  });

  it('keeps the Chinese lookup for the shared selected-sound instruction', async () => {
    const path = 'src/services/conversation.ts';
    const active = Number((await readFile('src/prompts/active.ts', 'utf8')).match(/\.\/versions\/v(\d+)/)?.[1]);
    const file = (await promptCatalog(process.cwd(), active)).find(item => item.path === path)!;
    const { sections } = parsePromptSource(file, await readFile(path, 'utf8'));
    const instruction = sections.find(s => s.id.includes('selectedSound / instruction'))!;
    const translations = JSON.parse(await readFile('server/prompt-editor-translations.zh.json', 'utf8'));
    expect(translations[path][instruction.id]?.hash).toBe(createHash('sha256').update(instruction.en!).digest('hex'));
  });

  it('pairs the two source languages and preserves interpolations and surrounding code', () => {
    const file = { path: 'module.ts', category: '', bilingual: true };
    const source = [
      'export const MODULE = {',
      '  zh: ["目标", "格式"].join("\\n"),',
      '  en: ["Goal", `Use ${name}.`].join("\\n"),',
      '};',
      'const other = "leave alone";',
    ].join('\n');
    const parsed = parsePromptSource(file, source);
    expect(parsed.sections).toEqual([{ title: 'MODULE', id: 'MODULE:1', zh: '目标\n格式', en: 'Goal\nUse ⟦1: name⟧.' }]);

    const text = 'Use ⟦1: name⟧ with `notation` and literal ${example}.';
    const updated = parsed.apply([{ id: 'MODULE:1', language: 'en', text }]);
    expect(updated).toContain('zh: ["目标", "格式"].join("\\n")');
    expect(updated).toContain('const other = "leave alone";');
    expect(updated).toContain('literal \\${example}');
    expect(parsePromptSource(file, updated).sections[0].en).toBe(text);
    expect(() => parsed.apply([{ id: 'MODULE:1', language: 'en', text: 'No variable.' }])).toThrow('占位符');
  });
});

describe('local prompt editor API', () => {
  // An English-only prompt that has a Chinese translation in the editor's catalogue.
  const file = 'src/services/web-search.ts';
  const original = 'export const SEARCH_PROMPT = "Original instruction.";\n';
  let root = '';
  let handler: ReturnType<typeof createPromptEditor>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'prompt-editor-test-'));
    await Promise.all(['src/prompts/modules', 'src/prompts/versions', 'src/services'].map(path => mkdir(join(root, path), { recursive: true })));
    await writeFile(join(root, 'src/prompts/active.ts'), "import * as version from './versions/v35';");
    await writeFile(join(root, file), original);
    handler = createPromptEditor(root);
  });

  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  async function call(path: string, body?: unknown, origin = 'http://localhost:5173') {
    const stream = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
    const req = Object.assign(stream, {
      method: body === undefined ? 'GET' : 'PUT',
      headers: { host: 'localhost:5173', origin, 'content-type': 'application/json' },
      socket: {},
    }) as unknown as IncomingMessage;
    const response = {
      status: 0,
      data: undefined as unknown,
      writeHead(status: number) { response.status = status; },
      end(body: string) { response.data = JSON.parse(body); },
    };
    const url = new URL(PROMPT_EDITOR_API, origin);
    if (path) url.searchParams.set('file', path);
    await handler(req, response as unknown as ServerResponse, url);
    return response;
  }

  it('writes only the selected prompt, then rejects a stale revision', async () => {
    const opened = await call(file);
    expect(opened.status).toBe(200);
    const document = opened.data as PromptEditorDocument;
    expect(document.sections[0].zhTranslation).toMatchObject({ stale: true });
    const modification = { revision: document.revision, changes: [
      { id: document.sections[0].id, language: 'en', text: 'New instruction.' },
    ] };
    expect((await call(file, modification)).status).toBe(200);
    expect(await readFile(join(root, file), 'utf8')).toBe(original.replace('Original', 'New'));
    expect((await call(file, modification)).status).toBe(409);
  });

  it('rejects foreign origins, arbitrary paths, and edits to historical versions', async () => {
    const document = (await call(file)).data as PromptEditorDocument;
    const modification = { revision: document.revision, changes: [
      { id: document.sections[0].id, language: 'en', text: 'New instruction.' },
    ] };
    expect((await call(file, modification, 'http://example.test')).status).toBe(403);
    expect((await call('src/prompts/active.ts', modification)).status).toBe(404);
    const historical = 'src/prompts/versions/v31.ts';
    await writeFile(join(root, historical), 'export const AGENT_SYSTEM_PROMPT_EN = "Historical version.";');
    const archived = (await call(historical)).data as PromptEditorDocument;
    expect((await call(historical, { ...modification, revision: archived.revision })).status).toBe(403);
    expect(await readFile(join(root, file), 'utf8')).toBe(original);
  });

  it('forks the committed Session version, reuses the draft, and syncs generated references', async () => {
    const active = 'src/prompts/active.ts';
    const version = 'src/prompts/versions/v35.ts';
    const reference = 'skills/oddenova-strudel/references/composition-guide.en.md';
    const generator = 'scripts/generate-skill-references.ts';
    const base = 'export const BASE = { zh: "原文", en: "Original instruction." };';
    await Promise.all([reference, generator].map(path => mkdir(dirname(join(root, path)), { recursive: true })));
    await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(join(root, version), base);
    await writeFile(join(root, reference), 'Original references');
    await writeFile(join(root, generator), [
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'writeFileSync(join(process.argv[2], "composition-guide.en.md"), "Generated reference");',
    ].join('\n'));
    // Isolate from outer git hook variables (e.g. GIT_INDEX_FILE during pre-commit).
    const gitEnvKeys = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES'] as const;
    const savedGitEnv = gitEnvKeys.map(key => [key, process.env[key]] as const);
    for (const key of gitEnvKeys) delete process.env[key];
    try {
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['add', version], { cwd: root });
      execFileSync('git', ['-c', 'user.name=Prompt Editor Test', '-c', 'user.email=test@example.test',
        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Archive the active version'], { cwd: root });

      const opened = (await call(version)).data as PromptEditorDocument;
      expect(opened.forksOnSave).toBe(true);
      const save = (document: PromptEditorDocument, text: string) => call(document.file.path, {
        revision: document.revision,
        changes: [{ id: document.sections[0].id, language: 'en', text }],
      });
      const first = await save(opened, 'Draft instruction.');
      expect(first.status).toBe(200);
      const draft = first.data as PromptEditorDocument;
      expect(draft.file.path).toBe('src/prompts/versions/v36.ts');
      const listed = (await call('')).data as Array<{ path: string }>;
      expect(listed.filter(item => item.path.startsWith('src/prompts/versions/')).map(item => item.path))
        .toEqual([draft.file.path]);
      expect(draft.forksOnSave).toBe(false);
      expect(await readFile(join(root, active), 'utf8')).toContain('./versions/v36');
      expect(await readFile(join(root, version), 'utf8')).toBe(base);
      expect(await readFile(join(root, reference), 'utf8')).toBe('Generated reference');

      const second = await save(draft, 'Revised instruction.');
      expect(second.status).toBe(200);
      expect((second.data as PromptEditorDocument).file.path).toBe(draft.file.path);
      const draftSource = await readFile(join(root, draft.file.path), 'utf8');
      expect(draftSource).toContain('Revised instruction.');

      await writeFile(join(root, generator), 'throw new Error("generation failed");');
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        expect((await save(second.data as PromptEditorDocument, 'Invalid change.')).status).toBe(500);
      } finally {
        log.mockRestore();
      }
      expect(await readFile(join(root, draft.file.path), 'utf8')).toBe(draftSource);
    } finally {
      for (const [key, value] of savedGitEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('refuses catalog entries that resolve to symlinks', async () => {
    const alternative = join(root, 'src/agent/router.ts');
    await mkdir(dirname(alternative), { recursive: true });
    await symlink(join(root, file), alternative);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await call('src/agent/router.ts')).status).toBe(500);
    } finally {
      log.mockRestore();
    }
  });
});
