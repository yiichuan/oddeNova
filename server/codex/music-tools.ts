import { createReadTools } from '../../src/agent/read-tools';
import type { CodexReader } from '../../shared/codex-research';
import { defaultSeconds } from '../../music/mcp/listen-range';
import { userWebUrls } from '../../shared/web-reader';
import { beatsPerBar, headerBpm, headerMeter, parseScore } from '../../src/agent/parser';
import { applyScoreEdits } from '../../src/agent/score-edits';
import type { MusicStep, CodexActivity } from '../../src/lib/codex-progress';
import { runMusicJob } from './audio';
import { agentTools } from '../../music/mcp/agent';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { pickerCatalog, SampleLookup } from '../../music/mcp/samples';
import type { ScoreTurn } from './score';

function sampleSearchStep(value: unknown, sampleQueries: string[]): MusicStep {
  const results = (value as { results?: unknown[] } | null)?.results;
  const descriptions = Array.isArray(results) ? results.flatMap(row => {
    const description = (row as { description?: unknown } | null)?.description;
    return typeof description === 'string' && description.trim() ? [description.trim().slice(0, 220)] : [];
  }) : [];
  return { type: 'musicStep', action: 'samples', sampleQueries,
    ...(descriptions.length && { sampleDescriptions: [...new Set(descriptions)].slice(0, 6) }) };
}

type Context = {
  signal?: AbortSignal;
  report?: (step: MusicStep) => void;
  listening?: boolean;
  voice?: (id: string) => string | undefined;
  links?: ReadonlySet<string>;
};

function changeTempo(code: string, bpm: unknown) {
  if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm <= 0) throw Error('Expected positive bpm');
  const { setcpsMatch, cps } = parseScore(code);
  if (!setcpsMatch || !cps || cps <= 0) throw Error('Expected a single numeric tempo');
  const meter = headerMeter(code);
  const perBar = meter ? beatsPerBar(meter) : 4;
  const divisor = code.startsWith('setcpm', setcpsMatch.start) ? perBar : 60 * perBar;
  const value = bpm / divisor;
  if (!(value > 0)) throw Error('Invalid tempo');
  const result = applyScoreEdits(code, { tempo: String(value) });
  if (!result.ok) throw Error(result.error);
  if (headerBpm(code) === undefined) return result.code;
  return result.code.replace(/(BPM:\s*)\d+(?:\.\d+)?/i, (_, label) => label + bpm);
}

function notation(raw: unknown, voice?: Context['voice']) {
  if (typeof raw !== 'string' || !raw.includes('@sample:')) return raw;
  return raw.replace(/^V:.*$/gm, line => line.replace(/(\s)(\w+)\s*=\s*(?:"([^"]*)"|(\S+))/g,
    (match, space, field, quoted, plain) => {
      const value = quoted ?? plain;
      if (field !== 'sound' || !value.includes('@sample:')) return match;
      const marker = value.match(/^([^@{}]+)@sample:([0-9a-f]{12})$/);
      const sound = marker && voice?.(marker[2]);
      if (!sound || (marker[1] !== sound && marker[1] !== sound.split(':')[0]))
        throw Error('Use the exact sound from samples in V: lines. Preview markers are only for chat.');
      return space + 'sound=' + sound;
    }));
}

export async function musicOperation(project: ScoreTurn['project'], score: ScoreTurn, args: Record<string, unknown>,
  { signal = new AbortController().signal, report = () => {}, links, listening, voice }: Context = {}) {
  const { mode } = args;
  if (score.auditionOnly && mode !== 'piece') throw Error('Read-only audition');
  switch (mode) {
    case 'samples': {
      if (args.index === undefined) throw Error('Select a numbered preview by index. For new candidates delegate to the Sound Picker.');
      if (typeof args.index !== 'number') throw Error('Expected a preview index');
      return score.choose(args.index);
    }
    case 'edit': {
      const { oldText, newText } = args;
      const code = await project.code();
      if (typeof oldText !== 'string' || typeof newText !== 'string' || (!oldText && code) ||
        !code.includes(oldText) || code.indexOf(oldText) !== code.lastIndexOf(oldText)) throw Error('Expected one exact match');
      const next = code.replace(oldText, () => newText);
      score.check(next);
      if (await project.code() !== code) throw Error('Draft changed');
      signal.throwIfAborted();
      if (next !== code) await project.replaceCode(next);
      await project.publishScore?.(score.view(next));
      score.preview(next);
      return { changed: next !== code };
    }
    case 'mix':
      return score.command({ mode, layers: args.layers });
    case 'piece':
    case 'page':
    case 'validate': {
      if (mode === 'page' && !links) throw Error('Page access unavailable');
      const filters = args.args as Record<string, unknown> | undefined;
      if (mode === 'piece' && filters?.view !== undefined && args.view !== undefined && filters.view !== args.view)
        throw Error('Conflicting piece views. Send view at the top level.');
      const view = args.view ?? filters?.view ?? 'overview';
      if (mode === 'piece' && filters?.ranges !== undefined && view !== 'notes') throw Error('ranges requires view=notes');
      const output = await runMusicJob({
        action: mode === 'piece' && view === 'tracks' ? 'inspect' : mode, duration: args.seconds as number | undefined,
        mode: String(view), args: filters, url: args.url as string,
      }, signal, report, score, links);
      return mode === 'piece' && view === 'tracks' ? { ...output.result, view } : output.result;
    }
    case 'score': {
      if ('core' in args) throw Error('Send complete voices as abc or drums. Nothing was written.');
      const writing = args.abc !== undefined || args.drums !== undefined || args.sounds !== undefined;
      if (writing || args.bpm !== undefined) report({ type: 'musicStep', action: 'score', started: true });
      for (const field of ['details', 'feedback'] as const) {
        const value = args[field];
        if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value)))
          throw Error('Expected an object for ' + field);
      }
      if (args.plan !== undefined && !writing) throw Error('Send plan with abc or drums');
      if (args.bpm !== undefined && args.sounds !== undefined) throw Error('Use Q: in the score header. Reserve bpm for a separate tempo-only edit.');
      if (!listening && args.feedback !== undefined) throw Error('Listening unavailable');
      if (!writing && args.bpm === undefined && !args.details && !args.feedback)
        throw Error('Expected abc, drums, sounds, bpm, details or feedback');
      try {
        let result: unknown;
        if (args.feedback) result = await score.command({ mode: 'feedback', feedback: args.feedback });
        if (!writing && args.bpm !== undefined) {
          const code = await project.code();
          const next = changeTempo(code, args.bpm);
          score.check(next);
          if (await project.code() !== code) throw Error('Draft changed, read again');
          signal.throwIfAborted();
          if (next !== code) await project.replaceCode(next);
          await project.publishScore?.(score.view(next));
          score.preview(next);
          result = { bpm: args.bpm };
        }
        if (writing) {
          result = await score.command({
            mode: 'write', bpm: args.bpm, resetMix: args.resetMix, plan: args.plan, sounds: args.sounds,
            abc: notation(args.abc, voice), drums: notation(args.drums, voice),
          });
        }
        if (!args.details) return result;
        if ((result as { pendingSounds?: string[] })?.pendingSounds?.length)
          return { result, details: 'Send details after binding sounds' };
        const details = await score.command({ mode: 'finish', details: args.details });
        return { result, details };
      } catch (error) {
        report({ type: 'musicStep', action: 'failed' });
        throw error;
      }
    }
    default:
      if (args.plan !== undefined || mode === 'plan')
        throw Error('Use mode="score" and send plan together with abc or drums. Nothing was written.');
      if (args.abc !== undefined || args.drums !== undefined || args.sounds !== undefined)
        throw Error('Expected mode="score". Retry with the original notation and plan. Nothing was written.');
      throw Error('Missing or invalid mode. Choose a mode from the music tool schema.');
  }
}

// Both clients use a per-turn loopback endpoint. Serialize parallel model calls.
export async function musicEndpoint(project: ScoreTurn['project'], score: ScoreTurn, zh: boolean, signal: AbortSignal,
  client?: { readMaterial?: CodexReader; report?: (step: MusicStep) => void; listening: boolean; pages?: boolean; readHumming?: (takes?: number[]) => Promise<string> }, activity?: (step: CodexActivity) => void) {
  const token = randomBytes(32).toString('hex');
  const context: Context = { signal, report: client?.report, listening: client?.listening,
    links: client && client.pages !== false ? new Set<string>() : undefined };
  const catalog = await pickerCatalog();
  const read = client?.readMaterial;
  const materialTools = read && !score.auditionOnly ? createReadTools({
    readResearch: id => read('readResearch', { id }),
    readWebPage: url => read('readWebPage', { url }),
    readWebImage: (url, focus, page) => read('readImage', { url, focus, page }),
    readImage: (focus, images) => read('readImage', { focus, images }),
  }, zh ? 'zh' : 'en') : undefined;
  const tools = [...agentTools(zh, { ...context, auditionOnly: score.auditionOnly, humming: !!client?.readHumming }),
    ...(materialTools?.schemas.map(({ function: fn }) => ({ name: fn.name, description: fn.description, inputSchema: fn.parameters })) ?? [])];
  const pickerOnly = (name: string) => name === 'readSampleDetails' || name === 'returnCandidates';
  const names = tools.map(tool => tool.name);
  let pending = Promise.resolve();
  const reads = new Set<Promise<void>>();
  const lookupState = new SampleLookup();
  context.voice = id => lookupState.voice(id);
  let owner: string | undefined;
  let pickerThread: string | undefined;
  let seq = 0;
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + token || req.url !== '/music') return void res.writeHead(404).end();
    if (req.method !== 'POST') return void res.writeHead(405).end();
    try {
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        if ((size += chunk.length) > 2_000_000) throw Error();
        chunks.push(chunk);
      }
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString());
      if (id === undefined) return void res.writeHead(202).end();
      res.setHeader('Content-Type', 'application/json');
      const reply = (result: unknown) => res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      if (method === 'initialize') reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'nova', version: '1' } });
      else if (method === 'tools/list') {
        // Codex can discover tools before assigning the main thread. Authorize calls independently.
        const thread = params?._meta?.threadId;
        reply({ tools: owner && thread ? tools.filter(t => pickerOnly(t.name) === (thread !== owner)) : tools });
      } else if (method === 'ping') reply({});
      else if (method === 'tools/call' && names.includes(params.name)) {
        const lookup = pickerOnly(params.name) || params.name === 'getPickedSamples';
        const thread = params._meta?.threadId;
        const execute = async () => {
          const mode = params.name === 'readSampleDetails' ? 'details' : params.name === 'returnCandidates' ? 'resolve'
            : params.name === 'getPickedSamples' ? 'picked' : params.arguments?.mode;
          const kind = params.name === 'listen' || params.name === 'readHumming' ? params.name
            : (lookup ? 'samples' : 'music') + (typeof mode === 'string' && /^[a-z]{1,20}$/.test(mode) ? ' ' + mode : '');
          const start = Date.now();
          const call = { type: 'activity' as const, kind, id: String(++seq), sampleSearch: lookup || undefined };
          activity?.({ ...call, stage: 'started' });
          const metrics: Partial<CodexActivity> = {};
          let failure: string | undefined;
          try {
            signal.throwIfAborted();
            if (!owner || typeof thread !== 'string' || !thread ||
              (!lookup && (thread !== owner || params._meta?.['x-codex-turn-metadata']?.parent_thread_id)))
              throw Error('Only the main thread can use music and listen');
            if (materialTools?.schemas.some(t => t.function.name === params.name)) {
              const text = await materialTools.read(params.name, params.arguments ?? {});
              reply({ content: [{ type: 'text', text }] });
              return;
            }
            if (params.name === 'readHumming' && client?.readHumming) {
              const args = params.arguments ?? {};
              const { takes } = args;
              if (typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'takes')
                || (takes !== undefined && (!Array.isArray(takes) || !takes.length || !takes.every(n => Number.isSafeInteger(n) && n > 0))))
                throw Error('Expected take numbers from hummingTakes');
              const text = await client.readHumming(takes);
              reply({ content: [{ type: 'text', text }] });
              return;
            }
            if (lookup) {
              const args = params.arguments ?? {};
              if (typeof args !== 'object' || Array.isArray(args)) throw Error('Expected an argument object');
              if (pickerOnly(params.name) !== (thread !== owner))
                throw Error(pickerOnly(params.name) ? 'Only the Sound Picker can select sounds' : 'Only the main thread can get picks');
              if (thread !== owner) {
                pickerThread ??= thread;
                if (thread !== pickerThread) throw Error('Reuse the original Sound Picker');
              }
              let queries: string[] | undefined;
              const started = (terms: string[]) => {
                queries = terms;
                context.report?.({ type: 'musicStep', action: 'samples', started: true, sampleQueries: terms });
              };
              let value: unknown;
              if (mode === 'picked') {
                if (Object.keys(args).length) throw Error('getPickedSamples takes no arguments');
                const picks = lookupState.preview();
                value = !picks.verified ? { verified: false, choices: [] } : picks;
              } else if (mode === 'details') {
                const page = lookupState.readPickerDetails(catalog, args, started);
                value = page.value;
                if (queries) context.report?.(sampleSearchStep(page.progress, queries));
              } else {
                if (Object.keys(args).some(key => key !== 'roles')) throw Error('Expected roles only');
                if (lookupState.preview().verified) throw Error('Candidates already submitted');
                value = lookupState.resolve(args.roles);
              }
              if (score.auditionOnly && mode === 'resolve') score.picks = lookupState.preview();
              const text = JSON.stringify(value);
              metrics.resultChars = text.length;
              metrics.picker = thread !== owner;
              metrics.reused = !!(value as { repeated?: boolean }).repeated;
              metrics.candidates = lookupState.resolved.size;
              reply({ content: [{ type: 'text', text }] });
              return;
            }
            if (params.name === 'listen') {
              const { start = 0, seconds = defaultSeconds, purpose } = params.arguments ?? {};
              const output = await runMusicJob({ action: 'listen', start, duration: seconds, purpose },
                signal, context.report ?? (() => {}), score);
              if (!('audio' in output) || !output.audio) throw Error('Missing audition audio');
              reply({ content: [output.audio] });
              return;
            }
            const value = await musicOperation(project, score, params.arguments ?? {}, context);
            if (mode === 'score' && params.arguments.sounds) metrics.bound = true;
            if (mode === 'piece') metrics.reused = !!(value as { reused?: boolean }).reused;
            if (mode === 'score' || mode === 'mix') {
              const view = score.view(await project.code());
              const sounds = new Set(Array.from([view.abc, view.drums].join('\n').matchAll(/^V:.*?\bsound="?([^\s"]+)/gm), m => m[1]));
              metrics.adopted = [...lookupState.resolved].filter(s => sounds.has(s)).length;
            }
            const picks = mode === 'score' && (value as { pendingSounds?: string[] }).pendingSounds?.length
              ? lookupState.preview() : undefined;
            const response = picks?.verified ? { ...value as object, picked: picks.roles } : value;
            reply({ content: [{ type: 'text', text: JSON.stringify(response) }] });
          } catch (error) {
            failure = error instanceof Error ? error.message.slice(0, 1500) : 'Invalid input';
            reply({ isError: true, content: [{ type: 'text', text: failure }] });
          } finally {
            activity?.({ ...call, ...metrics, stage: 'completed', durationMs: Date.now() - start, error: failure });
          }
        };
        if (lookup) {
          const task = execute().finally(() => reads.delete(task));
          reads.add(task);
        } else pending = pending.then(execute);
      } else res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } }));
    } catch { res.writeHead(400).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('music_unavailable');
  return {
    names,
    guide: catalog.guide,
    setOwner(id: string) { owner = id; },
    setMessage(text: string) { if (context.links) context.links = new Set(userWebUrls(text)); },
    config: { mcpServers: { nova: { type: 'http', url: 'http://127.0.0.1:' + address.port + '/music', headers: { Authorization: 'Bearer ' + token } } } },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
      await Promise.all([pending, ...reads]);
    },
  };
}
