import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ABSENT, FUNCTION_CATEGORIES, FUNCTION_NOTES, REPL_NAMES, SKIP_JSDOC_EXAMPLES, TOPICS } from '../annotations';
import { TOPIC_IDS, functionIndexText, isBrowserExample, loadJsdoc, lookupFunction, lookupKnowledge, type JsdocData } from '../index';

let data: JsdocData;
let runtime: { has: (name: string) => boolean; run: (code: string) => Promise<number> };

beforeAll(async () => {
  const core = await import('@strudel/core');
  await core.evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  const { transpiler } = await import('@strudel/transpiler');
  const inert = new Set(['samples', 'setcps', 'setcpm', 'hush', 'all', 'each']);
  const scope = new Proxy({}, {
    has: () => true,
    get(_target, key) {
      if (typeof key === 'symbol') return (globalThis as Record<symbol, unknown>)[key];
      if (inert.has(key)) return async () => {};
      const value = (globalThis as Record<string, unknown>)[key];
      if (value === undefined) throw new ReferenceError(`${key} is not defined`);
      return value;
    },
  });
  const proto = core.Pattern.prototype as unknown as Record<string, unknown>;
  const has = (name: string) => (globalThis as Record<string, unknown>)[name] !== undefined || proto[name] !== undefined;
  // Visual helpers live in @strudel/draw / webaudio, which this test does not
  // load; `$:` voices register through `.p()`, which the REPL supplies.
  let registered: unknown[] = [];
  const visuals = ['_scope', 'scope', '_pianoroll', 'pianoroll', '_punchcard', 'punchcard', '_spiral', 'spiral', '_pitchwheel', 'pitchwheel'];
  const inertMethods = Object.fromEntries(visuals.filter(name => proto[name] === undefined).map(name => [name, function (this: unknown) { return this; }]));
  runtime = {
    has: name => has(name),
    async run(code) {
      const { output } = transpiler(code, { id: undefined, emitMiniLocations: false });
      registered = [];
      Object.assign(proto, inertMethods, { p(this: unknown) { registered.push(this); return this; } });
      try {
        const returned = await new Function('__s__', `with (__s__) {\nreturn (async () => {\n${output}\n})()\n}`)(scope);
        const pattern = registered.length ? core.stack(...(registered as never[])) : returned;
        if (!pattern || typeof pattern.queryArc !== 'function') throw new Error('not a pattern');
        return pattern.queryArc(0, 8).length;
      } finally {
        for (const name of [...Object.keys(inertMethods), 'p']) delete proto[name];
      }
    },
  };
  data = await loadJsdoc();
});

const codeBlocks = (text: string) => [...text.matchAll(/```js\n([\s\S]*?)```/g)].map(match => match[1]);

describe('Strudel knowledge base', () => {
  it('matches the installed Strudel versions (re-run gen:strudel-knowledge after upgrading)', () => {
    for (const [pkg, version] of Object.entries(data.versions)) {
      const installed = JSON.parse(readFileSync(resolve('node_modules', pkg, 'package.json'), 'utf8')).version;
      expect(`${pkg}@${version}`).toBe(`${pkg}@${installed}`);
    }
  });

  it('indexes only names that exist in the runtime or the REPL', () => {
    const missing = Object.values(FUNCTION_CATEGORIES).flat().filter(name => !REPL_NAMES.has(name) && !runtime.has(name));
    expect(missing).toEqual([]);
  });

  it('lists as absent only names the runtime really lacks', () => {
    expect(Object.keys(ABSENT).filter(name => runtime.has(name))).toEqual([]);
  });

  it('runs every hand-written example and topic snippet', async () => {
    const snippets = [
      ...Object.entries(FUNCTION_NOTES).flatMap(([name, note]) => (note.example ? [[name, note.example]] : [])),
      ...Object.entries(TOPICS).flatMap(([id, topic]) => codeBlocks(topic.text).map(code => [id, code])),
    ];
    const failures: string[] = [];
    for (const [name, code] of snippets) {
      try {
        if (await runtime.run(code) === 0) failures.push(`${name}: no events`);
      } catch (error) {
        failures.push(`${name}: ${(error as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('runs the JSDoc examples it shows, and skips only ones that really fail', async () => {
    const failing = new Set<string>();
    for (const entry of data.functions) {
      for (const example of entry.examples.filter(isBrowserExample)) {
        try {
          await runtime.run(example);
        } catch {
          failing.add(entry.name);
        }
      }
    }
    const shown = [...failing].filter(name => !SKIP_JSDOC_EXAMPLES.has(name)).sort();
    const stale = [...SKIP_JSDOC_EXAMPLES].filter(name => !failing.has(name)).sort();
    expect({ shown, stale }).toEqual({ shown: [], stale: [] });
  });

  it('looks up by alias, flags absent and unknown names with suggestions', () => {
    expect(lookupFunction('sz', data)).toMatchObject({ name: 'roomsize', status: 'ok', asked: 'sz' });
    expect(lookupFunction('by', data)).toMatchObject({ status: 'absent' });
    expect(lookupFunction('sometimesBy', data)).toMatchObject({ status: 'ok' });
    const typo = lookupFunction('duckorbitt', data);
    expect(typo.status).toBe('unknown');
    expect(typo.status === 'unknown' && typo.suggestions).toContain('duckorbit');
    expect(lookupFunction('squiz', data)).toMatchObject({ status: 'ok', noEffect: true });
  });

  it('returns topics and reports unknown ones', async () => {
    const result = await lookupKnowledge({ topics: ['effects-orbit', 'nope'], functions: ['arrange'] });
    expect(result.topics?.map(topic => topic.id)).toEqual(['effects-orbit']);
    expect(result.unknownTopics).toEqual(['nope']);
    expect(result.functions?.[0]).toMatchObject({ name: 'arrange', status: 'ok' });
  });

  it('keeps the tool schema topic list in sync with the topics', () => {
    expect([...TOPIC_IDS].sort()).toEqual(Object.keys(TOPICS).sort());
  });

  it('keeps the prompt index compact', () => {
    const text = functionIndexText();
    expect(Object.values(FUNCTION_CATEGORIES).flat().length).toBeGreaterThan(200);
    expect(text.length).toBeLessThan(4000);
  });
});
