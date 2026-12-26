// End-to-end local MCP test with a disposable song and real Strudel engine.
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { Project } from '../../server/codex/project.ts';
import { ScoreTurn } from '../../server/codex/score.ts';
import { musicEndpoint } from '../../server/codex/music-tools.ts';
import { knowledgeRoot } from '../workspace/init.ts';

const dir = await realpath(await mkdtemp(join(tmpdir(), 'music-mcp-smoke-')));
let endpoint;
try {
  const project = new Project(dir, 'smoke');
  await project.load(true);
  async function open(code = '') {
    await endpoint?.close();
    const score = new ScoreTurn(project, { code }, () => {});
    await project.sync(code, 'zh', score.view(code));
    endpoint = await musicEndpoint(project, score, true, AbortSignal.timeout(180000), {
      listening: true, report: () => {},
    });
    endpoint.setOwner('main');
  }
  await open();
  let id = 0;
  async function rpc(method, params) {
    const { url, headers } = endpoint.config.mcpServers.nova;
    const response = await fetch(url, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: { ...params, _meta: { threadId: 'main' } } }),
    });
    assert.equal(response.status, 200);
    const { result, error } = await response.json();
    if (error || result.isError) throw Error(error?.message ?? result.content[0].text);
    return result;
  }
  async function music(args) {
    const { content } = await rpc('tools/call', { name: 'music', arguments: args });
    return JSON.parse(content[0].text);
  }
  await rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.deepEqual((await rpc('tools/list')).tools.map(tool => tool.name), ['music', 'getPickedSamples', 'listen']);
  const example = await readFile(join(knowledgeRoot, 'notation/example.md'), 'utf8');
  const [abc, drums] = [...example.matchAll(/~~~\w+\n([^~]+)~~~/g)].map(m => m[1]);
  const plan = { form: [{ name: 'A', bars: 1 }] };
  const both = await music({ mode: 'score', plan, abc, drums });
  assert.equal(both.voices.length, 2);
  await open();
  // Render only the synthesized voice so the smoke test needs no sample downloads.
  assert.deepEqual((await music({ mode: 'score', plan, abc: abc.replace('sound=triangle', 'sound=pending') })).pendingSounds, ['KEYS']);
  const listen = (start, seconds) => rpc('tools/call', { name: 'listen', arguments: { start, seconds } });
  await assert.rejects(music({ mode: 'render' }), /invalid mode/);
  await assert.rejects(listen(0, 1), /pending/);
  await music({ mode: 'score', sounds: { KEYS: 'triangle' } });
  assert.equal((await music({ mode: 'validate' })).valid, true);
  const { tracks } = await music({ mode: 'piece', view: 'tracks' });
  assert.deepEqual(tracks[0].onsets, [0, 0.25, 0.5]);
  assert.equal((await music({ mode: 'piece', args: { view: 'tracks' } })).reused, true);
  const voice = tracks[0].track;
  const notes = await music({ mode: 'piece', view: 'notes', args: { ranges: [{ from: 1, layers: [voice] }] } });
  assert.ok(!notes.reused && notes.reading.includes('C4'));
  assert.equal((await music({ mode: 'piece', view: 'overview' })).reused, true);
  const mix = await music({ mode: 'mix', layers: { [voice]: { gain: 0.35 } } });
  assert.equal(mix.layers[voice].gain, 0.35);
  assert.equal((await music({ mode: 'validate' })).valid, true);
  assert.equal((await listen(1, 0.5)).content[0].mimeType, 'audio/mpeg');
  // The note and its delay start before the requested window.
  await open('setcpm(30)\nstack(note("c4 ~").s("sine").delay(0.5).delaytime(0.4).delayfeedback(0.6).room(0.2))');
  const tail = await listen(1.1, 0.2);
  assert.ok(Buffer.from(tail.content[0].data, 'base64').length > 3000);
  await open('note("c4").madeUp()');
  await assert.rejects(music({ mode: 'validate' }), /madeUp/);
  // A 28-cycle piece at 23 cpm used to lose one frame at 72.98 s.
  await open('setcpm(23)\nstack(note("c4").s("sine").slow(28))');
  const { content } = await rpc('tools/call', { name: 'listen', arguments: { start: 65, seconds: 7.98 } });
  assert.equal(content[0].mimeType, 'audio/mpeg');
  assert.ok(Buffer.from(content[0].data, 'base64').length > 150000);
  await open('setcpm(30)\nstack(note("c4").s("sine"))');
  const full = await listen(0, 300);
  assert.equal(full.content[0].mimeType, 'audio/mpeg');
  const size = Buffer.from(full.content[0].data, 'base64').length;
  assert.ok(size >= 6_000_000 && size < 6_010_000);
  console.log('Music MCP smoke OK, 300s MP3 bytes:', size);
} finally {
  await endpoint?.close();
  await rm(dir, { force: true, recursive: true });
}
