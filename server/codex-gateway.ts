import type { VercelRequest, VercelResponse } from '@vercel/node';
import { APIError, Sandbox } from '@vercel/sandbox';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { admin } from './model-console.js';

const routes = new Set(['access', 'account', 'login', 'logout', 'turn', 'accept', 'cancel', 'status', 'rewind', 'chunk']);
const validId = (id: unknown) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const index = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 15;

async function workspace(userId: string, snapshotId: string, route: string) {
  // Keep an upgraded workspace across compatible template rebuilds only.
  const namespace = process.env.CODEX_SANDBOX_NAMESPACE || snapshotId;
  const scope = [process.env.VERCEL_ENV, process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL, userId, namespace];
  const name = 'nova-' + createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0, 32);
  try {
    const vm = await Sandbox.get({ name, resume: true });
    const left = (vm.expiresAt?.getTime() ?? Infinity) - Date.now();
    const need = route === 'login' ? 17 * 60_000 : route === 'turn' ? 6 * 60_000 : 60_000;
    if (left < need) await vm.extendTimeout(need - left);
    return vm;
  } catch (error) {
    if (!(error instanceof APIError) || error.response.status !== 404) throw error;
    if (route !== 'login') return null;
    return Sandbox.create({
      name, source: { type: 'snapshot', snapshotId }, persistent: true,
      timeout: 20 * 60_000, keepLastSnapshots: { count: 1 },
    });
  }
}

export async function* frames(logs: AsyncIterable<{ stream: string; data: string }>, key: Buffer) {
  let pending = '';
  for await (const log of logs) {
    if (log.stream !== 'stdout') continue;
    pending += log.data.replace(/\s/g, '');
    const records = pending.split('.');
    pending = records.pop()!;
    if (pending.length > 24000) throw Error();
    for (const record of records) {
      const bytes = Buffer.from(record, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      yield Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
    }
  }
  if (pending) throw Error();
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  const route = req.query.codex;
  const snapshot = process.env.CODEX_SANDBOX_SNAPSHOT;
  if (!snapshot || req.method !== 'POST' || typeof route !== 'string' || !routes.has(route)
    || req.headers['content-type']?.split(';')[0] !== 'application/json') return res.status(404).end();
  const user = await admin(req);
  if (!user || user === 'unavailable') return res.status(user ? 503 : 404).end();
  if (route === 'access') return res.status(204).end();
  const body = req.body;
  const parts = body?.parts;
  if (parts && (route !== 'turn' || !validId(parts.id) || typeof parts.count !== 'number' || !index(parts.count - 1)))
    return res.status(400).end();
  try {
    const vm = await workspace(user.id, snapshot, route);
    if (!vm) {
      if (route === 'account' || route === 'logout') return res.json({ state: 'offline' });
      return res.status(401).json({ error: 'chatgpt_required' });
    }
    if (route === 'chunk') {
      if (!validId(body?.id) || !index(body.i) || typeof body.data !== 'string' || body.data.length > 4_000_000)
        return res.status(400).end();
      await vm.writeFiles([{ path: '/tmp/nova-' + body.id + '-' + body.i, content: Buffer.from(body.data, 'base64') }]);
      return res.status(204).end();
    }
    // A kernel lock serializes cold starts and disappears when the VM stops.
    await vm.runCommand({ cmd: 'flock', args: ['-n', '/tmp/nova.lock', 'node', '--import', 'tsx/esm', 'server/codex/cloud-main.ts'], detached: true });
    const key = randomBytes(32);
    const command = await vm.runCommand({
      cmd: 'node', args: ['server/codex/cloud-relay.mjs'], detached: true,
      stdin: Readable.from([Buffer.from(JSON.stringify({ key: key.toString('base64'), route, body, parts }))]),
    });
    const abort = new AbortController();
    res.once('close', () => {
      if (!res.writableEnded) {
        abort.abort();
        void command.kill().catch(() => {});
      }
    });
    let status = 0;
    for await (const chunk of frames(command.logs({ signal: abort.signal }), key)) {
      if (!status) {
        status = Number(chunk.toString());
        if (!Number.isInteger(status) || status < 200 || status > 599) throw Error();
        res.status(status);
        res.setHeader('Content-Type', route === 'turn' && status === 200 ? 'application/x-ndjson' : 'application/json');
        res.flushHeaders();
      } else res.write(chunk);
    }
    if (!status || (await command.wait()).exitCode !== 0) throw Error();
    res.end();
  } catch {
    if (res.destroyed) return;
    if (!res.headersSent) return res.status(502).json({ error: 'codex_unavailable' });
    res.destroy();
  }
}
