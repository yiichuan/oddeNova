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

// Only the song subtree of each workspace is exposed. No ledger or arbitrary host paths.
export async function browseCodexFiles(project: string, workspaces: string, input: unknown): Promise<CodexFileResult> {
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
    parts.splice(1, 0, 'song');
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
    for (const name of await readdir(path)) {
      if (!visible(name) || (area === 'samples' && !sampleFiles.includes(name)) || (top && !workspace.test(name))) continue;
      try {
        let stat = await inspect(join(path, name));
        if (top) stat = await inspect(join(path, name, 'song'));
        if (top && !stat.isDirectory()) continue;
        entries.push({ name, directory: stat.isDirectory(), modified: stat.mtimeMs, size: stat.size });
      } catch { /* Skip links, special files and entries removed while browsing. */ }
    }
    entries.sort((a, b) => top ? b.modified - a.modified :
      Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
    return { entries };
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== info.dev || stat.ino !== info.ino || await realpath(path) !== path) throw Error();
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer);
    const truncated = bytesRead > limit;
    const bytes = buffer.subarray(0, Math.min(bytesRead, limit));
    if (!bytes.includes(0)) {
      try {
        return { content: new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated }), truncated };
      } catch { /* Non-UTF-8 content has no text preview. */ }
    }
    return { content: null, truncated: false };
  } finally {
    await file.close();
  }
}

export async function serveCodexFiles(req: IncomingMessage, res: ServerResponse, project: string, workspaces: string) {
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
    res.end(JSON.stringify(await browseCodexFiles(project, workspaces, JSON.parse(body))));
  } catch {
    res.writeHead(404).end('{}');
  }
}
