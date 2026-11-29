// Strudel knowledge for the session agent: a function index for the prompt
// (always loaded, small) and on-demand lookups for the strudelDocs tool, whose
// JSDoc data is imported only on first use.

import {
  ABSENT, FUNCTION_CATEGORIES, FUNCTION_NOTES, NO_EFFECT, REPL_NAMES, SKIP_JSDOC_EXAMPLES, TOPICS,
} from './annotations';

export interface JsdocEntry {
  name: string;
  synonyms: string[];
  description: string;
  params: { name: string; type?: string; description?: string }[];
  examples: string[];
  source: string;
  superdirtOnly?: boolean;
  deprecated?: boolean;
}

export interface JsdocData {
  versions: Record<string, string>;
  functions: JsdocEntry[];
}

export type FunctionLookup =
  | {
    name: string;
    status: 'ok';
    /** The name asked for, when it is an alias of `name`. */
    asked?: string;
    synonyms?: string[];
    signature?: string;
    summary: string;
    examples: string[];
    pitfalls?: string[];
    related?: string[];
    noEffect?: true;
    deprecated?: true;
  }
  | { name: string; status: 'absent'; note: string; suggestions: string[] }
  | { name: string; status: 'unknown'; suggestions: string[] };

import { MAX_FUNCTIONS_PER_LOOKUP, MAX_TOPICS_PER_LOOKUP } from './topic-ids';

export { MAX_FUNCTIONS_PER_LOOKUP, MAX_TOPICS_PER_LOOKUP, TOPIC_IDS } from './topic-ids';

let cached: Promise<JsdocData> | undefined;

/** The generated JSDoc reference, loaded on first use (kept out of the main bundle). */
export function loadJsdoc(): Promise<JsdocData> {
  cached ??= import('./strudel-jsdoc.generated.json').then(module => (module.default ?? module) as JsdocData);
  return cached;
}

/** The always-on index for the prompt: names grouped by category, no descriptions. */
export function functionIndexText(): string {
  return Object.entries(FUNCTION_CATEGORIES)
    .map(([category, names]) => `- ${category}: ${names.join(', ')}`)
    .join('\n');
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

function knownNames(data: JsdocData): string[] {
  const names = new Set<string>([...REPL_NAMES, ...Object.values(FUNCTION_CATEGORIES).flat()]);
  for (const entry of data.functions) {
    names.add(entry.name);
    entry.synonyms.forEach(synonym => names.add(synonym));
  }
  return [...names];
}

function nearest(name: string, data: JsdocData, count = 3): string[] {
  const lower = name.toLowerCase();
  return knownNames(data)
    .map(candidate => ({
      candidate,
      score: editDistance(lower, candidate.toLowerCase())
        - (candidate.toLowerCase().includes(lower) || lower.includes(candidate.toLowerCase()) ? 1.5 : 0),
    }))
    .sort((a, b) => a.score - b.score || a.candidate.length - b.candidate.length)
    .slice(0, count)
    .map(({ candidate }) => candidate);
}

/** JSDoc examples that target SuperDirt, MIDI or OSC instead of the browser engine. */
export function isBrowserExample(example: string): boolean {
  return !/\.(?:osc|midi|mqtt)\s*\(|superpiano|superzow|midiport|\bcsound\b/i.test(example);
}

const firstSentence = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  const match = flat.match(/^(.{20,}?[.!?])(\s|$)/);
  return (match ? match[1] : flat).slice(0, 300);
};

function signatureOf(entry: JsdocEntry): string | undefined {
  if (!entry.params.length) return undefined;
  const params = entry.params.map(param => (param.type ? `${param.name}: ${param.type}` : param.name)).join(', ');
  return `${entry.name}(${params})`;
}

/** Looks up one function by name or alias, merging JSDoc with the hand-written notes. */
export function lookupFunction(name: string, data: JsdocData): FunctionLookup {
  const trimmed = name.trim().replace(/^\./, '').replace(/\(.*$/, '');
  if (Object.hasOwn(ABSENT, trimmed)) {
    return { name: trimmed, status: 'absent', note: ABSENT[trimmed], suggestions: nearest(trimmed, data).filter(n => !Object.hasOwn(ABSENT, n)) };
  }
  const entry = data.functions.find(candidate => candidate.name === trimmed)
    ?? data.functions.find(candidate => candidate.synonyms.includes(trimmed));
  const canonical = entry?.name ?? trimmed;
  const note = FUNCTION_NOTES[canonical] ?? FUNCTION_NOTES[trimmed];
  if (!entry && !note && !REPL_NAMES.has(trimmed)) {
    return { name: trimmed, status: 'unknown', suggestions: nearest(trimmed, data) };
  }
  const jsdocExamples = entry && !SKIP_JSDOC_EXAMPLES.has(entry.name) ? entry.examples.filter(isBrowserExample) : [];
  const examples = [...new Set([note?.example, ...jsdocExamples].filter((example): example is string => Boolean(example)))].slice(0, 2);
  const noEffect = NO_EFFECT.has(canonical) || entry?.superdirtOnly;
  const pitfalls = [
    ...(note?.pitfalls ?? []),
    ...(noEffect ? ['Accepted but ignored by superdough (the browser engine); it only affects SuperDirt/OSC.'] : []),
  ];
  return {
    name: canonical,
    status: 'ok',
    ...(trimmed !== canonical ? { asked: trimmed } : {}),
    ...(entry?.synonyms.length ? { synonyms: entry.synonyms } : {}),
    ...(entry && signatureOf(entry) ? { signature: signatureOf(entry) } : {}),
    summary: note?.summary ?? (entry ? firstSentence(entry.description) : ''),
    examples,
    ...(pitfalls.length ? { pitfalls } : {}),
    ...(note?.related ? { related: note.related } : {}),
    ...(noEffect ? { noEffect: true as const } : {}),
    ...(entry?.deprecated ? { deprecated: true as const } : {}),
  };
}

export interface KnowledgeLookup {
  functions?: FunctionLookup[];
  topics?: { id: string; title: string; text: string }[];
  unknownTopics?: string[];
  truncated?: true;
}

export async function lookupKnowledge(input: { functions?: string[]; topics?: string[] }): Promise<KnowledgeLookup> {
  const result: KnowledgeLookup = {};
  const names = [...new Set(input.functions ?? [])];
  const topicIds = [...new Set(input.topics ?? [])];
  if (names.length > MAX_FUNCTIONS_PER_LOOKUP || topicIds.length > MAX_TOPICS_PER_LOOKUP) result.truncated = true;
  if (names.length) {
    const data = await loadJsdoc();
    result.functions = names.slice(0, MAX_FUNCTIONS_PER_LOOKUP).map(name => lookupFunction(name, data));
  }
  const known = topicIds.filter(id => Object.hasOwn(TOPICS, id)).slice(0, MAX_TOPICS_PER_LOOKUP);
  if (known.length) result.topics = known.map(id => ({ id, ...TOPICS[id] }));
  const unknown = topicIds.filter(id => !Object.hasOwn(TOPICS, id));
  if (unknown.length) result.unknownTopics = unknown;
  return result;
}
