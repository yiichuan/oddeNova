import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { AGENT_SYSTEM_PROMPT_OPENAI, AGENT_SYSTEM_PROMPT_EN } from '../active';
import { splitSections, extractSkillReferences, ADAPTER_PREAMBLE_ZH } from '../skill-references';
import { buildPersonaBlock } from '../persona/oddenova';

describe('splitSections', () => {
  it('splits a prompt into heading/body pairs on ## lines', () => {
    const prompt = ['intro line', '## First', 'a', 'b', '## Second', 'c'].join('\n');
    const sections = splitSections(prompt);
    expect(sections).toEqual([
      { heading: 'First', body: 'a\nb' },
      { heading: 'Second', body: 'c' },
    ]);
  });

  it('ignores ### subheadings as section boundaries', () => {
    const prompt = ['## Outer', 'x', '### Inner', 'y', '## Next', 'z'].join('\n');
    const sections = splitSections(prompt);
    expect(sections.map((s) => s.heading)).toEqual(['Outer', 'Next']);
    expect(sections[0].body).toBe('x\n### Inner\ny');
  });
});

const FAKE_ZH = [
  '## 语言', 'lang body',
  '## 作曲与编曲', 'composition body',
  '## Strudel 速查表（精简版）', 'cheatsheet body',
  '## 全量采样名称参考（单一权威来源）', 'samples body',
  '## 提交前检查', 'selfcheck head',
  '### Commit 规则', 'commit rule body that must be removed',
  '### 其他', 'other subsection kept',
].join('\n');

describe('extractSkillReferences', () => {
  it('keeps the composition and pre-commit sections, drops the tool loop, and prepends the adapter preamble', () => {
    const refs = extractSkillReferences(FAKE_ZH, 'zh');
    expect(refs.guide.startsWith(ADAPTER_PREAMBLE_ZH)).toBe(true);
    expect(refs.guide).toContain('composition body');
    expect(refs.guide).toContain('selfcheck head');
    expect(refs.guide).toContain('other subsection kept');
    expect(refs.guide).not.toContain('commit rule body');
    expect(refs.guide).not.toContain('lang body');
    expect(refs.api).toBe('cheatsheet body');
    expect(refs.samples).toBe('samples body');
  });

  it('adds the sound design section, with its heading, between composition and the pre-commit check', () => {
    const withSoundDesign = FAKE_ZH.replace('## Strudel 速查表', '## 音色设计\nsound design body\n## Strudel 速查表');
    const { guide } = extractSkillReferences(withSoundDesign, 'zh');
    expect(guide).toContain('## 音色设计\nsound design body');
    expect(guide.indexOf('composition body')).toBeLessThan(guide.indexOf('sound design body'));
    expect(guide.indexOf('sound design body')).toBeLessThan(guide.indexOf('selfcheck head'));
    expect(extractSkillReferences(FAKE_ZH, 'zh').guide).not.toContain('音色设计');
  });

  it('throws when an expected section is missing', () => {
    expect(() => extractSkillReferences('## 语言\nx', 'zh')).toThrow(/section not found/);
  });
});

// Repo layout: src/prompts/__tests__ -> ../../../skills/oddenova-strudel/references
const refsDir = fileURLToPath(new URL('../../../skills/oddenova-strudel/references/', import.meta.url));

describe('committed references are in sync with the active prompt', () => {
  // Same default-persona rendering as scripts/generate-skill-references.ts.
  const cases = [
    { lang: 'zh' as const, prompt: AGENT_SYSTEM_PROMPT_OPENAI(buildPersonaBlock('zh'), 'oddeNova') },
    { lang: 'en' as const, prompt: AGENT_SYSTEM_PROMPT_EN(buildPersonaBlock('en'), 'oddeNova') },
  ];
  for (const { lang, prompt } of cases) {
    it(`resolves all sections and matches files for ${lang}`, () => {
      const refs = extractSkillReferences(prompt, lang); // throws if a heading is renamed
      const onDisk = (name: string) =>
        readFileSync(`${refsDir}${name}.${lang}.md`, 'utf8').replaceAll('\r\n', '\n');
      expect(onDisk('composition-guide')).toBe(`${refs.guide}\n`);
      expect(onDisk('strudel-api')).toBe(`${refs.api}\n`);
      if (refs.samples !== undefined) expect(onDisk('samples')).toBe(`${refs.samples}\n`);
    });
  }
});

describe('active prompt sample validation guidance', () => {
  const zhPrompt = AGENT_SYSTEM_PROMPT_OPENAI(buildPersonaBlock('zh'), 'oddeNova');
  const enPrompt = AGENT_SYSTEM_PROMPT_EN(buildPersonaBlock('en'), 'oddeNova');

  it('describes scoped custom samples and still forbids undeclared names in both languages', () => {
    expect(zhPrompt).toContain('以 `searchSamples` 返回的 playback 为准');
    expect(zhPrompt).toContain('通过内联字面量 `samples({...})` 注册声明的自定义采样名称');
    expect(zhPrompt).toContain('禁止使用虚构、猜测、未声明或动态生成的名称');
    expect(zhPrompt).not.toContain('全量采样名称参考');

    expect(enPrompt).toContain('take the name and playback from the `searchSamples` results');
    expect(enPrompt).toContain('declared in it by an inline literal `samples({...})` registration');
    expect(enPrompt).toContain('Do not invent, guess, or use undeclared or dynamically generated names');
    expect(enPrompt).not.toContain('Sample Name Reference');
  });
});
