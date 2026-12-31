import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENT_SYSTEM_PROMPT_OPENAI, AGENT_SYSTEM_PROMPT_EN } from '../src/prompts/active';
import { extractSkillReferences } from '../src/prompts/skill-references';
import { buildPersonaBlock } from '../src/prompts/persona/oddenova';

const here = dirname(fileURLToPath(import.meta.url));
const refsDir = resolve(here, '../skills/oddenova-strudel/references');

// References are persona-independent, so render with the built-in default
// persona — the same one buildSystemPrompt falls back to.
const targets = [
  { lang: 'zh' as const, prompt: AGENT_SYSTEM_PROMPT_OPENAI(buildPersonaBlock('zh'), 'oddeNova') },
  { lang: 'en' as const, prompt: AGENT_SYSTEM_PROMPT_EN(buildPersonaBlock('en'), 'oddeNova') },
];

export function main(outputDir = refsDir): void {
  mkdirSync(outputDir, { recursive: true });
  for (const { lang, prompt } of targets) {
    const refs = extractSkillReferences(prompt, lang);
    writeFileSync(resolve(outputDir, `composition-guide.${lang}.md`), `${refs.guide}\n`, 'utf8');
    writeFileSync(resolve(outputDir, `strudel-api.${lang}.md`), `${refs.api}\n`, 'utf8');
    // Without a sample section, leave the committed samples reference as is.
    if (refs.samples !== undefined) writeFileSync(resolve(outputDir, `samples.${lang}.md`), `${refs.samples}\n`, 'utf8');
  }
}

// Only write when run directly, not when imported by the staleness test.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]);
}
