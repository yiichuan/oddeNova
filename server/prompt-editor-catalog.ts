import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PromptEditorFile } from '../shared/prompt-editor';

export interface PromptSource extends PromptEditorFile {
  names?: string[];
  returns?: string[];
  properties?: string[];
  nestedNames?: string[];
  pairedPath?: string;
  text?: 'zh' | 'en';
  bilingual?: boolean;
  refreshReferences?: boolean;
  version?: number;
}

export async function promptCatalog(root: string, active: number): Promise<PromptSource[]> {
  const modules = (await readdir(join(root, 'src/prompts/modules'), { withFileTypes: true }))
    .filter(file => file.isFile() && file.name.endsWith('.ts') && file.name !== 'types.ts')
    .map(({ name }) => ({
      path: 'src/prompts/modules/' + name, category: 'Session 知识模块', bilingual: true, refreshReferences: true,
    }));

  const versions = (await readdir(join(root, 'src/prompts/versions'), { withFileTypes: true }))
    .filter(file => file.isFile() && /^v[1-9]\d*\.ts$/.test(file.name))
    .map(({ name }) => Number(name.slice(1, -3)))
    .sort((a, b) => b - a)
    .map(version => ({
      path: 'src/prompts/versions/v' + version + '.ts', category: version === active ? 'Agent 主提示词' : 'Session 历史版本',
      active: version === active, readOnly: version !== active || version < 32, version,
      ...(version >= 32 ? { bilingual: true } : {
        names: ['AGENT_SYSTEM_PROMPT', 'AGENT_SYSTEM_PROMPT_OPENAI', 'AGENT_SYSTEM_PROMPT_EN',
          'IMPROVISE_SYSTEM_PROMPT', 'STRUDEL_CHEATSHEET_CONCISE', 'STRUDEL_CHEATSHEET_EN',
          'REFERENCE_COMPOSITION', 'DRUM_MACHINE_BANKS', 'SAMPLE_REFERENCE_SECTION', 'SAMPLE_REFERENCE_EN'],
        returns: ['AGENT_SYSTEM_PROMPT_OPENAI', 'AGENT_SYSTEM_PROMPT_EN'],
      }),
    }));

  const sources = (
    category: string,
    entries: Array<[string, Pick<PromptSource, 'names' | 'returns' | 'properties' | 'text' | 'bilingual' | 'readOnly' | 'pairedPath' | 'nestedNames'>]>,
  ) => entries.map(([path, options]) => ({ path, category, ...options }));

  return [
    ...sources('Agent 主提示词', [
      ['src/prompts/router.ts', { bilingual: true }],
      ['src/prompts/session-execution.ts', { bilingual: true }],
      ['src/prompts/persona/oddenova.ts', { bilingual: true }],
      ['src/prompts/sample-search.ts', { bilingual: true }],
    ]),
    ...versions.filter(file => file.active),
    ...modules,
    ...sources('工具与业务提示词', [
      ['src/agent/router.ts', { names: ['SELECTED_OPTION_CHECK'], properties: ['description'] }],
      ['src/agent/tools.ts', { properties: ['description'] }],
      ['src/agent/loop.ts', { names: ['TOOL_NUDGE_ZH', 'TOOL_NUDGE_EN'] }],
      ['src/services/llm.ts', { properties: ['instruction'] }],
      ['src/services/web-search.ts', { names: ['SEARCH_PROMPT'] }],
      ['src/agent/read-tools.ts', { names: ['READ_DESCRIPTIONS_ZH'], properties: ['description'] }],
      ['server/official-vision.ts', { names: ['VISION_SYSTEM_PROMPT'] }],
      ['shared/humming-evidence.ts', { names: ['EVIDENCE_GUIDE', 'HUMMING_TRANSCRIPTION_INSTRUCTIONS'], returns: ['formatHummingEvidenceMessage'] }],
      ['shared/humming-waveform-tool.ts', { properties: ['description'] }],
      ['api/official/v1/tools/music-understanding.ts', { names: ['task'] }],
      ['src/services/song-title.ts', { returns: ['buildSystemPrompt', 'buildUserPrompt'] }],
      ['src/services/conversation-title.ts', { names: ['system'] }],
      ['src/lib/arrange-labels.ts', { returns: ['sectionLabelPrompt', 'sectionLabelInput'] }],
      ['server/daily-suggestions-generation.ts', { names: ['DAILY_SUGGESTION_SYSTEM_PROMPT'] }],
    ]),
    ...sources('音乐参考', [
      ['src/agent/styles/cards/city-pop.ts', { names: ['card'] }],
      ['src/agent/knowledge/annotations.ts', { properties: ['summary', 'example', 'pitfalls', 'text', 'title'] }],
      ['skills/oddenova-strudel/SKILL.md', { text: 'en' }],
      ...['composition-guide', 'strudel-api', 'samples'].flatMap(name => (['zh', 'en'] as const).map(language => {
        const base = 'skills/oddenova-strudel/references/' + name;
        const counterpart = language === 'zh' ? 'en' : 'zh';
        return [base + '.' + language + '.md', {
          text: language, readOnly: true, pairedPath: base + '.' + counterpart + '.md',
        }] satisfies [string, Partial<PromptSource>];
      })),
    ]),
    ...sources('评测、标注与探测', [
      ['server/model-probe.ts', { names: ['PROMPT'] }],
      ['scripts/eval/agent-runner.ts', { names: ['AGENT_SYSTEM_PROMPT', 'IMPROVISE_SYSTEM_PROMPT'] }],
      ['scripts/run-agent-testcases.ts', { names: ['AGENT_SYSTEM_PROMPT', 'IMPROVISE_SYSTEM_PROMPT'] }],
      ['scripts/eval/evaluator.ts', { names: ['SINGLE_JUDGE_PROMPT', 'MULTI_JUDGE_PROMPT'] }],
      ['scripts/eval/real/score-first.eval.ts', { names: ['ABC_GUIDE'], returns: ['composerSystemPrompt'] }],
      ['scripts/eval/real/sound-design-ab.eval.ts', { nestedNames: ['BEFORE_SOUND_DESIGN'] }],
      ['scripts/eval/real/official-route.eval.ts', { names: ['PROMPT'] }],
      ['scripts/sample-annotations/prompt.txt', { text: 'zh' }],
      ['scripts/sample-annotations/build-guide.ts', { names: ['OVERVIEW_PROMPT'] }],
      ['scripts/sample-annotations/translate-english.ts', { names: ['PROMPT'] }],
      ['scripts/sample-annotations/hierarchical-eval.ts', { names: ['overviewPrompt', 'browsePrompt'] }],
      ['scripts/sample-annotations/full-catalog.ts', { names: ['FULL_SELECTION_PROMPT'], returns: ['fullCompositionPrompt'] }],
      ['tests/sample-selection-controlled.eval.test.ts', { properties: ['content'] }],
    ]),
    ...versions.filter(file => !file.active),
  ];
}
