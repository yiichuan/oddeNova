import { build } from 'vite';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

const root = resolve(import.meta.dirname, '../..');
export async function buildAgent(destination = root) {
  const outDir = resolve(destination, 'node_modules/.nova-agent');
  await build({
    root, configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    ssr: { noExternal: true },
    build: {
      target: 'node22', outDir, emptyOutDir: true, minify: true,
      ssr: resolve(root, 'music/cli/agent.ts'),
      rolldownOptions: { output: { entryFileNames: 'nova.mjs', codeSplitting: false } },
    },
  });
  await writeFile(resolve(outDir, 'nova'), '#!/bin/sh\nexec node "${0%/*}/nova.mjs" "$@"\n', { mode: 0o755 });
}
