// Extracts the Strudel function reference from the JSDoc comments shipped in
// the installed @strudel/* and superdough packages (the same comments the
// strudel.cc reference pages are generated from) and writes
// src/agent/knowledge/strudel-jsdoc.generated.json.
//
// The generated file is data only; the hand-written English annotations in
// src/agent/knowledge/annotations.ts sit on top of it. Re-run after upgrading
// Strudel: the knowledge tests fail when the recorded versions drift.
//
//   npm run gen:strudel-knowledge

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const outFile = resolve(root, 'src/agent/knowledge/strudel-jsdoc.generated.json');

const SOURCES: Record<string, string[]> = {
  '@strudel/core': ['pattern.mjs', 'controls.mjs', 'signal.mjs', 'euclid.mjs', 'pick.mjs', 'repl.mjs', 'util.mjs', 'evaluate.mjs'],
  '@strudel/mini': ['mini.mjs'],
  '@strudel/tonal': ['tonal.mjs', 'voicings.mjs'],
  superdough: ['superdough.mjs', 'sampler.mjs'],
};

export interface JsdocParam { name: string; type?: string; description?: string }
export interface JsdocEntry {
  name: string;
  synonyms: string[];
  description: string;
  params: JsdocParam[];
  examples: string[];
  source: string;
  /** Tagged @superdirtOnly: accepted, but superdough (the browser engine) ignores it. */
  superdirtOnly?: boolean;
  deprecated?: boolean;
}

/** The identifier declared right after a JSDoc block, when the block has no @name. */
function declaredName(after: string): string | undefined {
  const text = after.replace(/^\s+/, '');
  const patterns = [
    /^export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    /^export\s+const\s+\{\s*([A-Za-z_$][\w$]*)/,
    /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
    /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
    /^function\s+([A-Za-z_$][\w$]*)/,
    /^Pattern\.prototype\.([A-Za-z_$][\w$]*)/,
    /^(?:static\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/,
    /^([A-Za-z_$][\w$]*)\s*[:=]/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return undefined;
}

function parseBlock(body: string, after: string, source: string): JsdocEntry | undefined {
  const lines = body.split('\n').map(line => line.replace(/^\s*\*\s?/, ''));
  const description: string[] = [];
  const params: JsdocParam[] = [];
  const examples: string[] = [];
  let name: string | undefined;
  const synonyms: string[] = [];
  let superdirtOnly = false;
  let deprecated = false;
  let internal = false;
  let current: 'description' | 'example' | 'other' = 'description';
  let example: string[] = [];
  const flushExample = () => {
    const code = example.join('\n').trim();
    if (code) examples.push(code);
    example = [];
  };

  for (const line of lines) {
    const tag = line.match(/^@(\w+)\s*(.*)$/);
    if (tag) {
      if (current === 'example') flushExample();
      const [, key, rest] = tag;
      current = key === 'example' ? 'example' : 'other';
      if (key === 'name') name = rest.trim().split(/\s+/)[0];
      else if (key === 'synonyms' || key === 'alias') synonyms.push(...rest.split(/[\s,]+/).filter(Boolean));
      else if (key === 'param') {
        const param = rest.match(/^(?:\{([^}]*)\}\s*)?(\[?[\w.$]+\]?)\s*(.*)$/);
        if (param) params.push({ name: param[2].replace(/[[\]]/g, ''), type: param[1]?.trim() || undefined, description: param[3]?.trim() || undefined });
      } else if (key === 'superdirtOnly') superdirtOnly = true;
      else if (key === 'deprecated') deprecated = true;
      else if (key === 'noAutocomplete' || key === 'private') internal = true;
      continue;
    }
    if (current === 'example') example.push(line);
    else if (current === 'description') description.push(line);
  }
  if (current === 'example') flushExample();

  name ??= declaredName(after);
  if (!name || internal) return undefined;
  const text = description.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text && !examples.length && !params.length) return undefined;
  return {
    name,
    synonyms: [...new Set(synonyms.filter(synonym => synonym !== name))],
    description: text,
    params,
    examples,
    source,
    ...(superdirtOnly ? { superdirtOnly } : {}),
    ...(deprecated ? { deprecated } : {}),
  };
}

export function extractJsdoc(code: string, source: string): JsdocEntry[] {
  const entries: JsdocEntry[] = [];
  const block = /\/\*\*([\s\S]*?)\*\//g;
  let match: RegExpExecArray | null;
  while ((match = block.exec(code)) !== null) {
    const after = code.slice(block.lastIndex, block.lastIndex + 300);
    const entry = parseBlock(match[1], after, source);
    if (entry) entries.push(entry);
  }
  return entries;
}

export function main(): void {
  const versions: Record<string, string> = {};
  const byName = new Map<string, JsdocEntry>();
  for (const [pkg, files] of Object.entries(SOURCES)) {
    const dir = resolve(root, 'node_modules', pkg);
    versions[pkg] = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')).version;
    for (const file of files) {
      for (const entry of extractJsdoc(readFileSync(resolve(dir, file), 'utf8'), `${pkg}/${file}`)) {
        const existing = byName.get(entry.name);
        // Keep the richer entry when one name is documented twice.
        if (!existing || existing.description.length + existing.examples.length * 50
          < entry.description.length + entry.examples.length * 50) byName.set(entry.name, entry);
      }
    }
  }
  const functions = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, `${JSON.stringify({ versions, functions }, null, 1)}\n`, 'utf8');
  console.log(`wrote ${functions.length} functions to ${outFile}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
