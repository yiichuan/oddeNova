import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { PROMPT_EDITOR_API, type PromptEditorChange, type PromptEditorDocument, type PromptEditorSection } from '../shared/prompt-editor';
import { promptCatalog, type PromptSource } from './prompt-editor-catalog';
import translations from './prompt-editor-translations.zh.json';
import { parsePromptSource } from './prompt-editor-source';

const exec = promisify(execFile);
const activePath = 'src/prompts/active.ts';
const activePattern = /\.\/versions\/v([1-9]\d*)/;
const referencePaths = ['composition-guide', 'strudel-api', 'samples'].flatMap(name =>
  ['zh', 'en'].map(language => name + '.' + language + '.md'));

function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}

function sameOrigin(req: IncomingMessage) {
  if (!req.headers.origin || req.headers['content-type']?.split(';')[0] !== 'application/json') return false;
  const scheme = 'encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http';
  return req.headers.origin === scheme + '://' + req.headers.host;
}

async function readChanges(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 1024 * 1024) throw new Error('保存内容过大。');
    chunks.push(buffer);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    revision?: unknown;
    changes?: Array<Partial<PromptEditorChange>> | null;
  } | null;
  if (typeof data?.revision !== 'string' || !Array.isArray(data.changes) || data.changes.length === 0
      || data.changes.some(change => !change || typeof change.id !== 'string' || typeof change.text !== 'string'
        || (change.language !== 'zh' && change.language !== 'en'))) {
    throw new Error('无效的修改内容。');
  }
  return { revision: data.revision, changes: data.changes as PromptEditorChange[] };
}

async function replaceFile(path: string, text: string) {
  const { mode } = await lstat(path);
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, text, { mode, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function createPromptEditor(
  projectRoot: string,
  beforeWrite: (path: string) => (() => void) | undefined = () => undefined,
) {
  let writes = Promise.resolve();

  async function workspacePath(path: string, newFile = false) {
    const root = await realpath(projectRoot);
    const target = resolve(root, path);
    const parent = dirname(target);
    const fromRoot = relative(root, target);
    // The catalog supplies every path. Refuse symlinks as well.
    if (!fromRoot || isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep)
      || await realpath(parent) !== parent
      || (!newFile && await realpath(target) !== target)) throw new Error('提示词文件路径无效。');
    return target;
  }

  function info({ path, category, readOnly, active }: PromptSource) {
    return { path, category, readOnly, active };
  }

  async function inventory() {
    const pointer = await readFile(await workspacePath(activePath), 'utf8');
    const active = Number(activePattern.exec(pointer)?.[1]);
    return { pointer, catalog: await promptCatalog(projectRoot, active) };
  }

  async function open(file: PromptSource, pointer: string) {
    const path = await workspacePath(file.path);
    const source = await readFile(path, 'utf8');
    const parsed = parsePromptSource(file, source);
    const revision = createHash('sha256').update(source).update(file.version ? pointer : '').digest('hex');
    let forksOnSave = false;
    if (file.active && !file.readOnly) {
      const { stdout } = await exec('git', ['ls-tree', '--name-only', 'HEAD', '--', file.path], { cwd: projectRoot });
      forksOnSave = !!stdout.trim();
    }
    const sections: PromptEditorSection[] = parsed.sections;
    if (file.pairedPath && file.readOnly && sections[0]) {
      const otherLanguage = file.text === 'zh' ? 'en' : 'zh';
      sections[0][otherLanguage] = await readFile(await workspacePath(file.pairedPath), 'utf8');
    }
    const translated = (translations as Record<string, Record<string, { hash: string; text: string }>>)[file.path];
    for (const section of sections) {
      const entry = translated?.[section.id];
      if (section.zh === undefined && section.en !== undefined && entry) {
        section.zhTranslation = {
          text: entry.text,
          stale: createHash('sha256').update(section.en).digest('hex') !== entry.hash,
        };
      }
    }
    const document: PromptEditorDocument = { file: info(file), revision, sections, forksOnSave };
    return { path, source, parsed, document };
  }

  async function refreshReferences(undo: Array<() => Promise<void>>) {
    const temporary = await mkdtemp(join(tmpdir(), 'oddenova-prompt-refs-'));
    try {
      await exec(process.execPath, ['--import=tsx/esm', 'scripts/generate-skill-references.ts', temporary],
        { cwd: projectRoot, timeout: 30_000 });
      for (const name of referencePaths) {
        const output = await readFile(join(temporary, name), 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        if (output === undefined) continue;
        const path = await workspacePath('skills/oddenova-strudel/references/' + name);
        const previous = await readFile(path, 'utf8');
        if (output === previous) continue;
        await replaceFile(path, output);
        undo.push(() => replaceFile(path, previous));
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  async function save(res: ServerResponse, requested: string, data: Awaited<ReturnType<typeof readChanges>>) {
    const { pointer, catalog } = await inventory();
    const file = catalog.find(item => item.path === requested);
    if (!file) return reply(res, 404, { error: '找不到所选提示词。' });
    const opened = await open(file, pointer);
    if (opened.document.revision !== data.revision) {
      return reply(res, 409, { error: '文件已在其他地方修改。请重新打开文件，再应用你的修改。' });
    }
    if (file.readOnly) return reply(res, 403, { error: '该文件为只读。' });

    let updated: string;
    try {
      updated = opened.parsed.apply(data.changes);
    } catch (error) {
      return reply(res, 400, { error: error instanceof Error ? error.message : '无效的修改内容。' });
    }
    if (updated === opened.source) return reply(res, 200, opened.document);

    const undo: Array<() => Promise<void>> = [];
    const finishWrite = beforeWrite(opened.path);
    try {
      if (opened.document.forksOnSave) {
        const version = Math.max(...catalog.map(item => item.version ?? 0)) + 1;
        file.path = 'src/prompts/versions/v' + version + '.ts';
        file.version = version;
        const date = new Date().toISOString().slice(0, 10);
        const header = '/**\n * @version v' + version + '\n * @date ' + date + '\n * @description 更新 Session 基础提示词。\n */\n';
        updated = header + updated.replace(/^\/\*\*[\s\S]*?\*\/\r?\n/, '');
        const newPath = await workspacePath(file.path, true);
        await writeFile(newPath, updated, { flag: 'wx' });
        undo.push(() => rm(newPath));
        const pointerPath = await workspacePath(activePath);
        if (await readFile(pointerPath, 'utf8') !== pointer) throw new Error('当前版本已切换。');
        await replaceFile(pointerPath, pointer.replace(activePattern, './versions/v' + version));
        undo.push(() => replaceFile(pointerPath, pointer));
      } else {
        if (await readFile(opened.path, 'utf8') !== opened.source) throw new Error('文件已被修改。');
        await replaceFile(opened.path, updated);
        undo.push(() => replaceFile(opened.path, opened.source));
      }

      if (file.active || file.refreshReferences) await refreshReferences(undo);
      const refreshed = await inventory();
      const saved = await open(file, refreshed.pointer);
      reply(res, 200, saved.document);
    } catch (error) {
      for (const restore of undo.reverse()) {
        try {
          await restore();
        } catch (restoreError) {
          console.error('[prompt-editor] rollback failed', restoreError);
        }
      }
      throw error;
    } finally {
      finishWrite?.();
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    try {
      const requested = url.searchParams.get('file');
      if (req.method === 'PUT') {
        if (!sameOrigin(req)) return reply(res, 403, { error: '保存请求必须来自本地编辑页。' });
        if (!requested) return reply(res, 400, { error: '请选择文件。' });
        const data = await readChanges(req).catch(() => undefined);
        if (!data) return reply(res, 400, { error: '无效的修改内容。' });
        const write = writes.then(() => save(res, requested, data));
        writes = write.catch(() => undefined);
        return await write;
      }
      if (req.method !== 'GET') return reply(res, 405, { error: '不支持此操作。' });
      await writes;
      const { catalog, pointer } = await inventory();
      if (!requested) return reply(res, 200, catalog.filter(file => file.version === undefined || file.active).map(info));
      const file = catalog.find(item => item.path === requested);
      if (!file) return reply(res, 404, { error: '找不到所选提示词。' });
      const opened = await open(file, pointer);
      return reply(res, 200, opened.document);
    } catch (error) {
      console.error('[prompt-editor]', PROMPT_EDITOR_API, error);
      return reply(res, 500, { error: '读取或保存提示词失败，请查看本地开发服务日志。' });
    }
  };
}
