import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { ResearchEvent } from '../../shared/studio-research';
import { normalizeWebUrl } from '../../shared/web-reader';
import { digest, Research } from './research';

type Request = { commands: Record<string, unknown>; settings?: unknown; max_output_tokens?: number };
type Result = { query?: string; results?: { url: string; title: string; snippet: string }[]; url?: string; title?: string; content?: string };
const endpoint = 'https://api.deepseek.com';

function summarize(item: Result, query: string) {
  const rows = item.results ?? (item.url ? [{ url: item.url, title: item.title ?? '', snippet: item.content ?? '' }] : []);
  const sources = rows.filter(r => typeof r.url === 'string' && r.url.length <= 2000 && normalizeWebUrl(r.url)).slice(0, 12)
    .map(r => ({ url: r.url, title: (r.title || r.url).slice(0, 500) }));
  const answer = rows.map(r => r.snippet || r.title).join('\n').slice(0, 12000);
  return { query: query.slice(0, 1000), sources, answer };
}

export async function alphaCommands(body: Request, research: Research, notify: (event: ResearchEvent) => void,
  forward: (body: Request) => Promise<{output: string; results: { status: string }[]}>) {
  const results: { status: string }[] = [];
  const output: Result[] = [];
  const options = Object.fromEntries(Object.entries(body.commands).filter(([type]) => !['search_query', 'open', 'find'].includes(type)));
  for (const [type, commands] of Object.entries(body.commands)) {
    if (Object.hasOwn(options, type)) continue;
    if (commands == null) continue;
    if (!Array.isArray(commands)) throw Error('invalid_alpha_command');
    for (const command of commands) {
      const start = performance.now();
      const action = type === 'search_query' ? 'search' : type === 'open' ? 'open' : 'find';
      const query = action === 'search' ? command?.q : command?.ref_id;
      if (typeof query !== 'string' || !query.trim()) throw Error('invalid_alpha_query');
      // Fragments locate a position in the same document. Preserve the original
      // command for Codex, including find patterns, page offsets and filters.
      const identity = action === 'search' ? { ...command, q: query.trim() }
        : { ...command, ref_id: normalizeWebUrl(query) ?? query };
      const key = digest(JSON.stringify([type, identity, options, body.settings, body.max_output_tokens]));
      const failure = () => notify({ type: 'researchStatus', action, phase: 'failed' });
      const { entry, cached } = await research.resolve(key, async () => {
        notify({ type: 'researchStatus', action, phase: 'started' });
        const raw = await forward({ ...body, commands: { ...options, [type]: [command] } });
        const rows: Result[] = JSON.parse(raw.output);
        if (!Array.isArray(rows) || !Array.isArray(raw.results) || !raw.results.length) throw Error('invalid_alpha_result');
        return { kind: action === 'search' ? 'searches' : 'pages', title: (command.pattern ? query + ' · ' + command.pattern : query).slice(0, 500),
          key, value: raw.output, statuses: raw.results };
      }).catch(error => { failure(); throw error; });
      const rows: Result[] = JSON.parse(entry.value);
      output.push(...rows);
      results.push(...(entry.statuses ?? []).map(status => cached ? { ...status, command } : status));
      if (entry.statuses?.some(result => result.status !== 'success')) { failure(); continue; }
      notify({ type: 'research', action, cached, durationMs: Math.round(performance.now() - start), id: entry.id,
        record: summarize(rows[0] ?? {}, query) });
    }
  }
  if (!results.length) throw Error('invalid_alpha_command');
  return { output: JSON.stringify(output), results };
}

// One loopback capability per Codex process. Forward only provider requests;
// the model stream and conversation input never enter the research directory.
export async function alphaRelay(key: string, research: Research, notify: (event: ResearchEvent) => void,
  signal: AbortSignal, searching?: (active: boolean) => void) {
  const token = randomUUID();
  const stop = new AbortController();
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== 'Bearer ' + token ||
      !['/responses', '/alpha/search'].includes(req.url ?? '')) return void res.writeHead(403).end();
    const cancel = new AbortController();
    res.once('close', () => { if (!res.writableEnded) cancel.abort(); });
    const requestSignal = AbortSignal.any([signal, stop.signal, cancel.signal]);
    const send = (path: string, body: string) => fetch(endpoint + path, {
      method: 'POST', redirect: 'error', signal: requestSignal, body,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: req.headers.accept ?? '*/*' },
    });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 64_000_000) throw Error('oversize');
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      if (req.url === '/responses') {
        const response = await send(req.url, raw.toString());
        res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/json' });
        if (response.body) for await (const chunk of response.body) res.write(chunk);
        res.end();
        return;
      }
      if (!research.scope.web) return void res.writeHead(403).end();
      searching?.(true);
      try {
        const result = await alphaCommands(JSON.parse(raw.toString()), research, notify, async body => {
          const response = await send('/alpha/search', JSON.stringify(body));
          if (!response.ok) throw Error('alpha_' + response.status);
          return response.json();
        });
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
      } finally { searching?.(false); }
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end('Search provider unavailable');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('alpha_unavailable');
  return { url: 'http://127.0.0.1:' + address.port + '/', token, close() {
    stop.abort();
    server.close();
    server.closeAllConnections();
  } };
}
