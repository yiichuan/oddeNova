import { parseCodexAgentConfig, type CodexAgentConfig } from '../shared/codex-agent';
import { agentTools, agentKnowledge, agentSamples, sampleFiles } from '../shared/codex-files';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CodexFileEntry, CodexFileResult } from '../shared/codex-environment';

const limit = 512 * 1024;
const workspace = /^[a-f0-9]{64}$/;
function visible(name: string) {
  return !!name && !/[\\/\0]/.test(name) &&
    (!name.startsWith('.') || ['.agents', '.gitignore', '.nova'].includes(name)) &&
    !/^(credentials|secrets?|auth|id_rsa|id_ed25519)(\.|$)|\.(pem|key|p12|pfx|env)$/i.test(name);
}

async function inspect(path: string) {
  const stat = await lstat(path);
  if (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1)) throw Error();
  return stat;
}

// Only return allowlisted engine/model labels, never the private ledger itself.
async function sessionAgent(dir: string): Promise<CodexAgentConfig | undefined> {
  const path = join(dir, 'ledger.json');
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024 || await realpath(path) !== path) return;
      const ledger = JSON.parse(await file.readFile('utf8'));
      if (ledger.agent !== undefined) return parseCodexAgentConfig(ledger.agent);
      if (ledger.threadId || (Array.isArray(ledger.entries) && ledger.entries.length)) return { engine: 'codex' };
    } finally {
      await file.close();
    }
  } catch { /* Missing or invalid metadata leaves the folder unclassified. */ }
}

// Only song files and immutable research records are exposed. No ledger or arbitrary host paths.
export async function browseCodexFiles(project: string, workspaces: string, input: unknown, offset = 0, includeResearch = true): Promise<CodexFileResult> {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error();
  if (!Array.isArray(input) || input.length > 64 || !input.every(s => typeof s === 'string' && visible(s))) throw Error();
  const [area, ...parts] = input as string[];
  const songs = area === 'songs';
  const base = await realpath(songs ? workspaces : project);
  const locations: Record<string, string> = { songs: '', knowledge: agentKnowledge, tools: agentTools, samples: agentSamples };
  if (!Object.hasOwn(locations, area)) throw Error();
  const prefix = songs ? [] : locations[area].split('/');
  if (area === 'samples' && parts.length && (parts.length !== 1 || !sampleFiles.includes(parts[0]))) throw Error();
  if (songs && parts.length) {
    if (!workspace.test(parts[0])) throw Error();
    if (parts[1] === 'research') {
      if (!includeResearch || parts.length > 3 || (parts[2] && !/^(index|[a-f0-9]{64})\.json$/.test(parts[2]))) throw Error();
    } else parts.splice(1, 0, 'song');
  }
  let path = base;
  for (const segment of [...prefix, ...parts]) {
    path = join(path, segment);
    await inspect(path);
  }
  const info = await inspect(path);
  if (await realpath(path) !== path) throw Error();
  if (info.isDirectory()) {
    const entries: CodexFileEntry[] = [];
    const top = songs && !parts.length;
    if (includeResearch && songs && parts.length === 2 && parts[1] === 'song') {
      const research = await inspect(join(base, parts[0], 'research')).catch(() => undefined);
      if (research?.isDirectory()) entries.push({ name: 'research', directory: true, modified: research.mtimeMs, size: research.size });
    }
    for (const name of await readdir(path)) {
      if (songs && parts[1] === 'research' && !/^(index|[a-f0-9]{64})\.json$/.test(name)) continue;
      if (!visible(name) || (area === 'samples' && !sampleFiles.includes(name)) || (top && !workspace.test(name))) continue;
      try {
        let stat = await inspect(join(path, name));
        if (top) stat = await inspect(join(path, name, 'song'));
        if (top && !stat.isDirectory()) continue;
        const agent = top ? await sessionAgent(join(path, name)) : undefined;
        entries.push({ name, ...(agent && { agent }), directory: stat.isDirectory(), modified: stat.mtimeMs, size: stat.size });
      } catch { /* Skip links, special files and entries removed while browsing. */ }
    }
    entries.sort((a, b) => top ? b.modified - a.modified :
      Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    return { entries, root: songs ? workspaces : join(base, ...prefix) };
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== info.dev || stat.ino !== info.ino || await realpath(path) !== path) throw Error();
    const buffer = Buffer.alloc(limit + 1);
    if (offset > stat.size) throw Error();
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    const truncated = bytesRead > limit;
    const bytes = buffer.subarray(0, Math.min(bytesRead, limit));
    if (!bytes.includes(0)) {
      try {
        // Count only complete UTF-8 characters so the next page starts at a character boundary.
        const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: truncated });
        return truncated ? { content, truncated, nextOffset: offset + Buffer.byteLength(content) } : { content, truncated };
      } catch { /* Non-UTF-8 content has no text preview. */ }
    }
    return { content: null, truncated: false };
  } finally {
    await file.close();
  }
}

export async function serveCodexFiles(req: IncomingMessage, res: ServerResponse, project: string, workspaces: string, includeResearch = false) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 8192) throw Error();
    }
    const input = JSON.parse(body);
    const { path, offset } = Array.isArray(input) ? { path: input, offset: 0 } : input;
    res.end(JSON.stringify(await browseCodexFiles(project, workspaces, path, offset, includeResearch)));
  } catch {
    res.writeHead(404).end('{}');
  }
}
