import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, unlink, symlink, mkdir, realpath, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once, EventEmitter } from 'node:events';
import { MusicService, type RequestTurn, type Update } from '../server/codex/service';
import type { Runtime } from '../server/codex/runtime';
import { listen } from '../server/codex/http';
import { Project } from '../server/codex/project';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const base: RequestTurn = {
  sessionId: 'owner/session',
  messageId: 'm1',
  code: 'original',
  revisionId: 'manual',
  text: 'new',
};
async function setup(acceptTimeout = 5000) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odde-music-')));
  roots.push(root);
  const project = new Project(root, base.sessionId);
  const history: string[] = [];
  const note = join(project.cwd, 'plan.md');
  let online = true;
  let seq = 0;
  let score: Parameters<Runtime['open']>[1];
  const runtime = (cwd: string): Runtime => ({
    async open(id, draft) {
      score = draft;
      if (!online) throw Error('offline');
      return id ?? 'thread';
    },
    async latest() {
      return history.at(-1);
    },
    async close() {},
    async revert(id) {
      history.splice(history.indexOf(id));
    },
    async run(text, signal, start, emit) {
      const id = 'turn-' + ++seq;
      history.push(id);
      await start(id);
      emit({ type: 'text', delta: 'working' });
      if (text === 'chat') return 'reply';
      if (text === 'revise form') {
        emit({ type: 'form', form: [] });
        emit({ type: 'activity', kind: 'music head', stage: 'completed' });
        emit({ type: 'activity', kind: 'samples details', picker: true, stage: 'completed' });
        emit({ type: 'form', form: [{ name: 'A', from: 1, to: 4 }] });
        emit({ type: 'activity', kind: 'music score', stage: 'completed' });
        emit({ type: 'form', form: [{ name: 'B', from: 1, to: 8 }] });
        return 'reply';
      }
      if (text === 'unexpected file') {
        await writeFile(note, text);
        return 'reply';
      }
      if (text === 'compose') {
        await score!.command({ mode: 'write', plan: { form: [{ name: 'A', bars: 1 }] }, abc: 'M:4/4\nL:1/4\nQ:1/4=96\nK:C\nV:keys sound=triangle\nC D E F |' });
        return '四个音逐步上行';
      }
      if (text === 'delete') await unlink(note);
      else await writeFile(note, text);
      if (text === 'link') {
        await unlink(project.file);
        await symlink(note, project.file);
      } else await writeFile(join(cwd, 'music.strudel'), text);
      if (text === 'fail') throw Error('failed');
      if (text === 'disconnect') {
        online = false;
        throw Error('disconnected');
      }
      if (text === 'pause') {
        signal.throwIfAborted();
        await once(signal, 'abort');
        signal.throwIfAborted();
      }
      return 'changed';
    },
  });
  const create = () =>
    new MusicService(root, {
      runtime,
      acceptTimeout,
      async validate(code) {
        if (code === 'invalid') throw Error('invalid');
      },
    });
  const service = create();
  const accept = (input: RequestTurn) => (e: Update) => {
    if (e.type === 'candidate')
      service.accept(input.sessionId, input.messageId, { ...input, token: e.token });
  };
  return {
    service,
    accept,
    history,
    project,
    note,
    create,
    reconnect() {
      online = true;
    },
  };
}

describe('Codex music service with actual Git workspaces', () => {
  it('removes the whole session folder and never follows a link into a different project', async () => {
    const { service, accept, project } = await setup();
    const root = dirname(project.dir);
    const other = new Project(root, 'other/session');
    await service.turn(base, accept(base));
    await other.load(true);
    await other.replaceCode('keep');
    await mkdir(join(project.dir, 'research'));
    await mkdir(join(project.dir, 'codex-deepseek'));
    await symlink(other.dir, join(project.dir, 'unrelated'));
    await writeFile(join(project.dir, 'ledger.json'), 'corrupt');
    await Promise.all([service.deleteWorkspace(base.sessionId), service.deleteWorkspace(base.sessionId)]);
    await expect(readdir(project.dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await other.code()).toBe('keep');
    expect(await service.runs.list()).toHaveLength(1);
    // Retrying on a fresh service must not initialize a missing workspace.
    await new MusicService(root).deleteWorkspace(base.sessionId);
    await expect(readdir(project.dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cancels an active turn, waits for recovery and prevents late writes from recreating its directory', async () => {
    const { service, project } = await setup();
    const started = Promise.withResolvers<void>();
    const turn = service.turn({ ...base, text: 'pause' }, event => {
      if (event.type === 'started') started.resolve();
    });
    const cancelled = expect(turn).rejects.toThrow('已取消');
    await started.promise;
    await service.deleteWorkspace(base.sessionId);
    await cancelled;
    await expect(service.turn(base, vi.fn())).rejects.toThrow('会话已删除');
    await expect(readdir(project.dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('also removes a workspace being initialized by the Router without ever starting a music turn', async () => {
    const { service, project } = await setup();
    const sessionId = '["user:a","chat"]';
    const scope = { web: false, refresh: false, refs: [] };
    const opening = service.research(sessionId, 'a', 'first', scope);
    await Promise.all([opening, service.deleteWorkspace(sessionId)]);
    await expect(service.research(sessionId, 'a', 'late', scope)).rejects.toThrow('会话已删除');
    await expect(readdir(new Project(dirname(project.dir), sessionId).dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a symlink instead of deleting an unexpected workspace root and permits a retry after repair', async () => {
    const { service, project } = await setup();
    const other = new Project(dirname(project.dir), 'other');
    await other.load(true);
    await symlink(other.dir, project.dir);
    await expect(service.deleteWorkspace(base.sessionId)).rejects.toThrow('工程根目录异常');
    expect(await other.code()).toBe('');
    await unlink(project.dir);
    await project.load(true);
    await service.deleteWorkspace(base.sessionId);
    await expect(readdir(project.dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('times only the first form from Session start across main and picker tools', async () => {
    const { service, accept } = await setup();
    const input = { ...base, text: 'revise form' };
    const forms: Extract<Update, { type: 'form' }>[] = [];
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      await service.turn(input, event => {
        if (event.type === 'started') now += 10_000;
        if (event.type === 'activity') now += event.picker ? 500 : 8_000;
        if (event.type === 'form') forms.push(event);
        accept(input)(event);
      });
    } finally { clock.mockRestore(); }
    expect(forms.map(event => event.form[0]?.name)).toEqual([undefined, 'A', 'B']);
    expect(forms.map(event => event.durationMs)).toEqual([undefined, 18_500, undefined]);
  });

  it('retires only bundled skills before a turn and again after restoring an old Git snapshot', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'nova-migration-')));
    roots.push(root);
    const song = new Project(root, 'legacy');
    await song.load(true);
    const skills = join(song.cwd, '.agents/skills');
    const builtIn = join(skills, 'styles/SKILL.md');
    const custom = join(skills, 'score/SKILL.md');
    await mkdir(join(skills, 'styles'), { recursive: true });
    await mkdir(join(skills, 'score'));
    const legacy = `---
name: styles
description: 按曲风查阅风格资料、配器手法和谱例，或为音色查询选择风格 ID。
---

# 风格

在 references/index.md 按中英文名和别名找风格。标有资料路径的条目有详细风格卡。谱例用来分析动机、律动与配器怎样互相支撑。混合风格时，先辨认哪种风格提供律动骨架，再从另一种借和声或音色，让各层共享重音。
`;
    await writeFile(builtIn, legacy);
    await writeFile(custom, 'user-defined score guide');
    await song.replaceCode('s("hh")');
    const before = await song.snapshot('old workspace');
    await song.sync('s("hh")', 'en');
    expect(await readFile(join(song.cwd, 'AGENTS.md'), 'utf8')).toContain('## References');
    await expect(readFile(builtIn)).rejects.toThrow('ENOENT');
    const backup = (await readdir(song.dir)).find(f => f.startsWith('nova-legacy-'))!;
    expect(await readFile(join(song.dir, backup, 'styles/SKILL.md'), 'utf8')).toBe(legacy);
    expect(await song.restore(before)).toBe('s("hh")');
    await expect(readFile(builtIn)).rejects.toThrow('ENOENT');
    expect(await readFile(custom, 'utf8')).toBe('user-defined score guide');
    await writeFile(join(song.cwd, 'AGENTS.md'), 'custom instructions');
    await song.sync('s("hh")', 'zh');
    expect(await readFile(join(song.cwd, 'AGENTS.md'), 'utf8')).toBe('custom instructions');
  });
  it('returns score metadata with a real workspace snapshot and rolls back an edit to the generated body', async () => {
    const { service, accept, history, project } = await setup();
    const first = { ...base, code: '', text: 'compose', revisionId: null };
    const events: Update[] = [];
    await service.turn(first, event => {
      events.push(event);
      accept(first)(event);
    });
    const candidate = events.find(e => e.type === 'candidate')!;
    expect(events.find(e => e.type === 'form')?.durationMs).toBeGreaterThanOrEqual(0);
    expect(candidate.intent?.form).toEqual([{ name: 'A', from: 1, to: 1 }]);
    expect(candidate.scoreSource?.voices.KEYS).toContain('C D E F');
    expect(events.map(e => e.type)).toEqual(['started', 'text', 'form', 'scoreWritten', 'draft', 'validating', 'candidate']);
    const edit = { ...base, messageId: 'm2', code: candidate.code, scoreSource: candidate.scoreSource,
      text: candidate.code.replace('D4', 'G4'), revisionId: 'rev-m1' };
    await expect(service.turn(edit, accept(edit))).rejects.toThrow(/KEYS/);
    expect(await project.code()).toBe(candidate.code);
    expect(history).toEqual(['turn-1']);
  });
  it('rewinds a verified suffix and retries under one turn lock, preserving local edits', async () => {
    const { service, history, accept, project } = await setup();
    await service.turn(base, accept(base));
    const follow = { ...base, messageId: 'm2', text: 'more' };
    await service.turn(follow, accept(follow));
    for (const rewind of [
      { messageIds: ['m1'] },
      { messageIds: ['m1', 'm2'], latestTurnId: 'stale' },
    ]) await expect(service.turn({ ...base, rewind }, accept(base))).rejects.toThrow(/版本/);
    expect(history).toEqual(['turn-1', 'turn-2']);
    const retry = { ...base, code: 'local edit', text: 'chat', webTurnId: 'retry',
      rewind: { messageIds: ['m2', 'm1'], latestTurnId: 'turn-2' } };
    await service.turn(retry, accept(retry));
    expect(history).toEqual(['turn-3']);
    expect(await project.code()).toBe('local edit');
    expect((await service.status(base.sessionId)).messageIds).toEqual(['m1']);
  });

  it('resumes, checkpoints manual edits, and reverts chat plus files before the selected message', async () => {
    const { service, history, accept, project, note, create } = await setup();
    const first = await service.turn(base, accept(base));
    expect(first.before).not.toBe(first.after);
    const manual = { ...base, code: 'my edit', revisionId: 'manual-2', messageId: 'm2', text: 'chat' };
    const chat = await service.turn(manual, accept(manual));
    expect(chat.changed).toBe(false);
    expect(chat.before).toBe(chat.after);
    expect(chat.before).not.toBe(first.after);
    const last = { ...manual, messageId: 'm3', text: 'delete' };
    await service.turn(last, accept(last));
    await expect(readFile(note)).rejects.toThrow('ENOENT');
    await expect(service.rewind(base.sessionId, 'm2', 'm2')).rejects.toThrow(/版本/);
    await expect(service.rewind(base.sessionId, 'm2', 'm3', 'old-turn')).rejects.toThrow(/版本/);
    expect(await create().rewind(base.sessionId, 'm2', 'm3')).toEqual({
      code: 'my edit',
      revisionId: 'manual-2',
      latestMessageId: 'm1',
    });
    expect(await project.code()).toBe('my edit');
    expect(await readFile(note, 'utf8')).toBe('new');
    expect(history).toEqual(['turn-1']);
    await service.rewind(base.sessionId, 'm1', 'm1');
    expect(history).toEqual([]);
    expect(await project.code()).toBe('original');
    await expect(readFile(note)).rejects.toThrow('ENOENT');
  });
  it.each(['invalid', 'fail', 'link', ''])('restores the baseline after %s', async (text) => {
    const { service, project, history, note } = await setup();
    await expect(service.turn({ ...base, text }, () => {})).rejects.toThrow();
    expect(await project.code()).toBe('original');
    expect(history).toEqual([]);
    await expect(readFile(note)).rejects.toThrow('ENOENT');
  });
  it('recovers an interrupted journal after a process restart', async () => {
    const { service, create, reconnect, project, history } = await setup();
    await expect(service.turn({ ...base, text: 'disconnect' }, () => {})).rejects.toThrow('offline');
    expect(await project.code()).toBe('original');
    reconnect();
    expect((await create().status(base.sessionId)).latest).toBeNull();
    expect(history).toEqual([]);
  });
  it('rejects duplicates, stale approval and client changes', async () => {
    const { service, project, history, accept } = await setup();
    await service.turn(base, accept(base));
    await expect(service.turn(base, accept(base))).rejects.toThrow(/消息已处理/);
    const next = { ...base, code: 'new', messageId: 'm2', text: 'another' };
    await expect(
      service.turn(next, (e) => {
        if (e.type !== 'candidate') return;
        expect(() => service.accept(base.sessionId, 'm2', { ...next, token: 'stale' })).toThrow(/失效/);
        expect(() =>
          service.accept(base.sessionId, 'm2', { ...next, code: 'manual', token: e.token }),
        ).toThrow(/变化/);
      }),
    ).rejects.toThrow(/变化/);
    expect(await project.code()).toBe('new');
    expect(history).toEqual(['turn-1']);
  });
  it('serializes a session and interrupts only the matching turn', async () => {
    const { service, project, history } = await setup();
    const ready = new EventEmitter();
    const running = service.turn({ ...base, text: 'pause', webTurnId: 'new' }, (e) => {
      if (e.type === 'started') ready.emit('start');
    });
    await once(ready, 'start');
    await expect(service.turn(base, () => {})).rejects.toThrow(/正在处理/);
    expect(service.cancel(base.sessionId, 'stale')).toBe(false);
    expect(service.cancel(base.sessionId, 'm1', 'old')).toBe(false);
    expect(service.cancel(base.sessionId, 'm1', 'new')).toBe(true);
    await expect(running).rejects.toThrow(/取消/);
    expect(await project.code()).toBe(base.code);
    expect(history).toEqual([]);
  });
  it('discards unconfirmed work on timeout', async () => {
    const { service, history, project } = await setup(15);
    await expect(service.turn(base, () => {})).rejects.toThrow();
    expect(history).toEqual([]);
    expect(await project.code()).toBe(base.code);
  });
  it('serves authenticated NDJSON with a separate acknowledgement', async () => {
    const { service } = await setup();
    const api = await listen(service);
    const post = (route: string, body: object, extra: Record<string, string> = {}) =>
      fetch(api.url + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + api.token, ...extra },
        body: JSON.stringify(body),
      });
    try {
      expect((await post('/turn', base, { authorization: 'bad' })).status).toBe(403);
      expect((await post('/turn', base, { origin: 'https://example.com' })).status).toBe(403);
      expect((await post('/turn', { ...base, revisionId: 42 })).status).toBe(400);
      expect((await post('/turn', { ...base, scoreSource: { voices: 17 } })).status).toBe(400);
      expect((await post('/turn', { ...base, intent: { form: 'bad' } })).status).toBe(400);
      for (const extra of [{ web: 'true' }, { images: ['file:///photo.jpg'] }, { recordings: ['broken'] }, { text: '' }])
        expect((await post('/turn', { ...base, ...extra })).status).toBe(400);
      for (const messageIds of [[], [''], [1], ['x'.repeat(257)]])
        expect((await post('/turn', { ...base, revisionId: undefined, rewind: { messageIds, revisionId: null } })).status).toBe(400);
      const response = await post('/turn', { ...base, revisionId: undefined,
        rewind: { messageIds: ['cancelled'], revisionId: base.revisionId } });
      const stream = response.body!.pipeThrough(new TextDecoderStream());
      const events: string[] = [];
      let pending = '';
      for await (const text of stream) {
        pending += text;
        const lines = pending.split('\n');
        pending = lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          events.push(e.type);
          if (e.type === 'candidate')
            expect((await post('/accept', { ...base, token: e.token })).ok).toBe(true);
        }
      }
      expect(events).toEqual(['started', 'text', 'draft', 'validating', 'candidate', 'completed']);
      expect((await (await post('/status', base)).json()).code).toBe('new');
      expect((await (await post('/rewind', { ...base, latestMessageId: 'm1' })).json()).code).toBe(
        'original',
      );
    } finally {
      await api.close();
    }
  });
});

it('keeps an audition in native history without changing the song revision and supports rewind', async () => {
  const { service, accept, history, project } = await setup();
  const input = { ...base, text: 'chat', sessionMode: 'audition' as const };
  const result = await service.turn(input, event => {
    if (event.type === 'candidate') expect(event).toMatchObject({
      changed: false, answer: '', audition: { status: 'unavailable', candidates: [] },
    });
    accept(input)(event);
  });
  expect(result).toMatchObject({ changed: false, revisionId: base.revisionId });
  expect(await project.code()).toBe(base.code);
  expect(history).toHaveLength(1);
  await service.rewind(base.sessionId, base.messageId, base.messageId, result.turnId);
  expect(history).toEqual([]);
});

it.each(['new', 'unexpected file'])('restores the baseline and thread after a read-only write (%s)', async text => {
  const { service, history, project } = await setup();
  await expect(service.turn({ ...base, text, sessionMode: 'audition' }, () => {})).rejects.toThrow(/Read-only/);
  expect(history).toEqual([]);
  expect(await project.code()).toBe(base.code);
});
