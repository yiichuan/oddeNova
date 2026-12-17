import { buildAgent } from './build-agent.mjs';
import { build } from 'vite';
import { resolve } from 'node:path';

import 'tsx/esm';
const { ensureKnowledge } = await import('../workspace/init.ts');
await ensureKnowledge();

const root = resolve(import.meta.dirname, '../..');
await build({
  root,
  configFile: false,
  envFile: false,
  publicDir: false,
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    target: 'esnext',
    outDir: 'node_modules/.nova',
    emptyOutDir: true,
    lib: { entry: resolve(root, 'music/runtime/browser.ts'), formats: ['es'], fileName: () => 'nova.js' },
  },
});
await buildAgent();
