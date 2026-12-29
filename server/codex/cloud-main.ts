import { mkdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { CloudModels } from './cloud-models';
import { AppRuntime } from './runtime';
import { accountGate } from './cloud-account';
import { listen } from './http';
import { Rpc } from './rpc';
import { defaultAgent, codexSettings } from './settings';
import { MusicService } from './service';
import { attachDecisionLogger } from './diagnostics';

attachDecisionLogger();

process.umask(0o077);
process.env.PATH = join(process.cwd(), '.tools/node_modules/.bin') + ':' + process.env.PATH;
process.env.NOVA_CHATGPT_ONLY = '1';
process.env.NOVA_CHROME = chromium.executablePath();
process.env.CODEX_HOME = join(homedir(), '.nova-codex');
const root = join(homedir(), '.oddenova', 'workspaces');
await mkdir(root, { recursive: true });
await mkdir(process.env.CODEX_HOME, { recursive: true });
const models = new CloudModels(join(process.env.CODEX_HOME, 'nova-model'));
let latest: string | undefined;
const service = new MusicService(root, {
  defaultAgent,
  runtime: (cwd, ds) => new AppRuntime(cwd, () => {
    latest = cwd;
    return () => {};
  }, models, ds),
});
const api = await listen(service, 0, undefined, accountGate(() => new Rpc(root), models), {
  root, latest: () => latest,
  settings: (selection, configured) => codexSettings(selection, undefined, process.env, configured),
});
const file = join(homedir(), '.nova-endpoint');
await writeFile(file + '.new', JSON.stringify({ url: api.url, token: api.token }));
await rename(file + '.new', file);
