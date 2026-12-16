import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'nova-smoke-'));
const cwd = join(dir, 'song');
const nova = resolve(import.meta.dirname, '../nova');
async function run(...args) {
  const { stdout } = await promisify(execFile)(nova, [...args, '--json'], {
    cwd: args[0] === 'init' ? dir : cwd,
    timeout: 90000,
  });
  return JSON.parse(stdout);
}
try {
  await run('init', cwd);
  const { directory } = await run('knowledge');
  const example = await readFile(join(directory, 'notation/example.md'), 'utf8');
  const [melody, grid] = [...example.matchAll(/~~~\w+\n([^~]+)~~~/g)].map((m) => m[1]);
  await writeFile(join(cwd, 'melody.abc'), melody);
  await writeFile(join(cwd, 'beat.txt'), grid);
  const score = await run('score', 'compile', 'melody.abc', '--drums', 'beat.txt');
  assert.equal(score.tracks.length, 2);
  await run('score', 'compile', 'melody.abc', '--output', 'music.strudel', '--force');
  assert.equal((await run('validate')).valid, true);
  const { tracks } = await run('inspect');
  assert.deepEqual(tracks[0].onsets, [0, 0.25, 0.5]);
  const { audio } = await run('render');
  assert.equal(audio.seconds, 2.5);
  assert.ok(audio.rmsDbFS !== null && !audio.possibleClipping);
  assert.deepEqual(await run('analyze'), audio);
  await assert.rejects(run('score', 'compile', 'melody.abc', '--output', 'music.strudel'), /EEXIST/);
  await writeFile(join(cwd, 'bad.strudel'), 'note("c4").madeUp()');
  await assert.rejects(run('validate', 'bad.strudel'), /madeUp/);
  console.log('nova smoke OK', audio);
} finally {
  await rm(dir, { force: true, recursive: true });
}
