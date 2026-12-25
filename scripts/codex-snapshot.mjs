// Create an unauthenticated runtime image. Only runtime sources in the following paths are
// eligible. Never include .git, local config, credentials or user projects.
import { execFileSync } from 'node:child_process';
import { Sandbox } from '@vercel/sandbox';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'music', 'src', 'shared', 'server', 'patches',
  'public/sample-annotations', 'public/sample-index', 'tsconfig*.json', 'package*.json'], { encoding: 'utf8' })
  .split('\0').filter(path => existsSync(path) && /\.(?:tsx?|m?js|json|patch|md|html)$/.test(path));
for (const required of ['server/codex/cloud-main.ts', 'server/codex/native-router.ts', 'server/codex/music-tools.ts', 'music/mcp/agent.ts', 'server/codex/studio-settings.ts', 'shared/studio-agent.ts', 'server/codex/cloud-relay.mjs', 'music/mcp/piece.ts', 'server/codex/materials.ts']) {
  if (!files.includes(required)) throw Error('Missing runtime file: ' + required);
}

const vm = await Sandbox.create({
  persistent: false, timeout: 30 * 60_000,
  // Respect Node's proxy configuration on build machines behind a proxy.
  ...(process.env.NODE_USE_ENV_PROXY === '1' && {
    fetch: (url, options) => fetch(url, { ...options, dispatcher: undefined }),
  }),
});
console.log('Preparing runtime in', vm.name);
try {
  async function run(cmd, ...args) {
    const result = await vm.runCommand({ cmd, args, stdout: process.stdout, stderr: process.stderr });
    if (result.exitCode !== 0) throw Error(cmd + ' failed');
  }
  for (let i = 0; i < files.length; i += 100) {
    await vm.writeFiles(await Promise.all(files.slice(i, i + 100).map(async path => ({
      path, content: await readFile(path),
    }))));
  }
  await run('bash', '-ec', 'test "$(id -u)" != 0; git --version; flock --version');
  await run('node', '-e', "if (Number(process.versions.node.split('.')[0]) < 22) process.exit(1)");
  await run('env', 'HUSKY=0', 'npm', 'ci', '--include=dev', '--no-audit', '--no-fund');
  await run('npm', 'install', '--prefix', '.tools', '--no-audit', '--no-fund', '@openai/codex@0.177.1');
  await run('.tools/node_modules/.bin/codex', '--version');
  await run('node_modules/.bin/playwright-core', 'install', '--with-deps', 'chromium');
  await run('npm', 'run', 'nova:build');
  await run('node', '--import', 'tsx/esm', '--input-type=module', '-e', `
    import { chromium } from 'playwright-core';
    import { execute } from './music/runtime/headless.ts';
    import { Rpc } from './server/codex/rpc.ts';
    import './server/codex/cloud-account.ts';
    process.env.NOVA_CHROME = chromium.executablePath();
    process.env.NOVA_CHATGPT_ONLY = '1';
    process.env.PATH = process.cwd() + '/.tools/node_modules/.bin:' + process.env.PATH;
    const rpc = new Rpc(process.cwd());
    try {
      await rpc.connect();
      if (await rpc.account()) throw Error('Refusing authenticated snapshot');
    } finally { await rpc.close(); }
    await execute('stack(note("c4").s("sine"))', 'validate');
  `);
  const snapshot = await vm.snapshot({ expiration: 0 });
  console.log('CODEX_SANDBOX_SNAPSHOT=' + snapshot.snapshotId);
} finally {
  await vm.stop().catch(() => {});
}
