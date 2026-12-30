import type { CodexAgentConfig } from '../../shared/codex-agent';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, rename, writeFile, open, realpath, lstat, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { refresh } from '../../music/workspace/refresh';
import { init } from '../../music/workspace/init';
import { workspaceDir } from './workspace';

export type Entry = {
  legacyWebTurnId?: string;
  round?: { id: string; fingerprint: string; receipt?: import('../../shared/codex-run').RunReceipt };
  messageId: string;
  turnId: string;
  before: string;
  after: string;
  baseRevisionId: string | null;
  revisionId: string | null;
};
export type PersistedRunRecord = {
  webTurnId: string;
  messageId: string;
  fingerprint: string;
  confirmation?: string;
  state: import('../../shared/codex-run').RunState;
  updatedAt: number;
};

export type Ledger = {
  agent?: CodexAgentConfig;
  threadId?: string;
  /** Earlier snapshots have no corresponding turns in this Codex thread. */
  threadStart?: number;
  entries: Entry[];
  runs?: PersistedRunRecord[];
  pending?: { before: string; turnId?: string; keep: number };
};

export class MissingProject extends Error {}

export class Project {
  readonly cwd: string;
  readonly dir: string;
  readonly file: string;
  state: Ledger = { entries: [] };
  constructor(root: string, sessionId: string) {
    this.dir = workspaceDir(root, sessionId);
    this.cwd = join(this.dir, 'song');
    this.file = join(this.cwd, 'music.strudel');
  }
  private async git(...args: string[]) {
    const { stdout } = await promisify(execFile)(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=nova',
        '-c',
        'user.email=nova@localhost',
        ...args,
      ],
      {
        cwd: this.cwd,
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      },
    );
    return stdout.trim();
  }
  async load(create: boolean) {
    const file = join(this.dir, 'ledger.json');
    try {
      this.state = JSON.parse(await readFile(file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      if (!create) {
        try {
          await lstat(this.dir);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new MissingProject();
          throw err;
        }
        throw e;
      }
      const temp = await mkdtemp(this.dir + '-');
      try {
        const fresh = new Project(temp, 'init');
        await mkdir(fresh.dir, { mode: 0o700 });
        await init(fresh.cwd);
        await fresh.snapshot('Initialize music project');
        await fresh.save();
        await rename(fresh.dir, this.dir);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    }
    if (
      (await realpath(this.cwd)) !== this.cwd ||
      (await this.git('rev-parse', '--show-toplevel')) !== this.cwd
    )
      throw Error('工程根目录异常');
  }
  async save() {
    const temp = join(this.dir, randomUUID() + '.tmp');
    await writeFile(temp, JSON.stringify(this.state), { flag: 'wx', mode: 0o600 });
    await rename(temp, join(this.dir, 'ledger.json'));
  }
  async code() {
    const file = await open(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const s = await file.stat();
      if (!s.isFile() || s.size > 2_000_000) throw Error('音乐入口文件异常');
      return await file.readFile('utf8');
    } finally {
      await file.close();
    }
  }
  async replaceCode(code: string) {
    if (Buffer.byteLength(code) > 2_000_000) throw Error('音乐入口文件过大');
    const temp = join(this.dir, randomUUID() + '.strudel');
    await writeFile(temp, code, { flag: 'wx', mode: 0o600 });
    await rename(temp, this.file);
  }
  // Tracked projections follow the same snapshots as the entry file. Never
  // accept these files as evidence that a generated voice was not modified.
  async publishScore(view: { abc?: string; drums?: string; scored: string[]; written: string[] }) {
    const dir = join(this.cwd, 'score');
    const marker = join(dir, '.nova');
    try {
      await mkdir(dir, { mode: 0o700 });
      await writeFile(marker, '1', { flag: 'wx', mode: 0o444 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !(await lstat(dir)).isDirectory()
        || !(await lstat(marker)).isFile()) throw Error('Reserved score directory is not managed by Nova');
    }
    const { abc, drums, ...arrangement } = view;
    for (const [file, text] of Object.entries({
      'voices.abc': abc ?? '', 'drums.grid': drums ?? '', 'arrangement.json': JSON.stringify(arrangement, null, 2),
    })) {
      const tmp = join(this.dir, randomUUID() + '.tmp');
      await writeFile(tmp, text + (text ? '\n' : ''), { flag: 'wx', mode: 0o444 });
      await rename(tmp, join(dir, file));
    }
  }
  async sync(code: string, locale?: 'zh' | 'en', view?: Parameters<Project['publishScore']>[0]) {
    await refresh(this.cwd, this.dir, locale);
    if ((await this.code()) !== code) await this.replaceCode(code);
    if (view) await this.publishScore(view);
    return this.snapshot('Sync editor before turn');
  }
  async snapshot(label: string) {
    await this.git('add', '-A', '--', '.');
    if (await this.git('diff', '--cached', '--name-only')) await this.git('commit', '-q', '-m', label);
    return this.git('rev-parse', 'HEAD');
  }
  async restore(hash: string) {
    if (!/^[a-f0-9]{40,64}$/.test(hash) || !(await lstat(join(this.cwd, '.git'))).isDirectory())
      throw Error('工程快照异常');
    // Only the private, service-created repository. Include newly created files in
    // the index so restoring the snapshot also removes them. Leave cached media out.
    await this.git('add', '-A', '--', '.');
    await this.git('restore', '--source=' + hash, '--staged', '--worktree', '--', '.');
    await this.git('update-ref', 'HEAD', hash);
    // A rewind can restore a pre-migration snapshot before thread/resume.
    await refresh(this.cwd, this.dir);
    return this.code();
  }
}
