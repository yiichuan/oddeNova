import { describe, expect, it } from 'vitest';
import { ROUTER_PROGRESS_PROMPT, ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../router';
import { SESSION_EXECUTION_PROMPT } from '../session-execution';
import { MODEL_BATCH_SEARCH_PROMPT, MODEL_SEARCH_PROMPT, SAMPLE_GUIDE_SEARCH_PROMPT } from '../sample-search';

describe('router stepwise composition contract', () => {
  it('lets Router own stepwise pacing and reply mapping', () => {
    expect(ROUTER_PROMPT.en).toContain('Stepwise composition');
    expect(ROUTER_PROMPT.en).toContain('Generate music based on my mood');
    expect(ROUTER_PROMPT.en).toContain('a bare number selects the option at that position');
    expect(ROUTER_PROMPT.en).toContain('for any stepwise step, set needsSynthesis');
    expect(ROUTER_PROMPT.en).toContain('Every stepwise brief names its step');
    expect(ROUTER_PROMPT.zh).toContain('分步创作');
    expect(ROUTER_PROMPT.zh).toContain('根据我的心情生成音乐');
    expect(ROUTER_PROMPT.zh).toContain('单独一个数字表示选择你上一次回复中该位置的选项');
    expect(ROUTER_PROMPT.zh).toContain('每份分步简报写明它的步骤');
  });

  it('gives the Session Agent the stepwise step guidance without the step choice', () => {
    expect(SESSION_EXECUTION_PROMPT.en).toContain('Direction sketch');
    expect(SESSION_EXECUTION_PROMPT.en).toContain('Development of form');
    expect(SESSION_EXECUTION_PROMPT.en).toContain('does not name the step or its target');
    expect(SESSION_EXECUTION_PROMPT.zh).toContain('方向草稿');
    expect(SESSION_EXECUTION_PROMPT.zh).toContain('发展曲式');
    expect(SESSION_EXECUTION_PROMPT.zh).toContain('分步简报没有写明步骤或其目标时');
  });

  it('offers checkpoint options as a block built from the Session suggestions, never as a numbered list', () => {
    expect(ROUTER_RESULT_PROMPT.en).toContain('a line holding only [[options]]');
    expect(ROUTER_RESULT_PROMPT.en).toContain('Build checkpoint options from sessionResult.suggestions');
    expect(ROUTER_RESULT_PROMPT.en).toContain('without options or a list of next steps');
    expect(ROUTER_RESULT_PROMPT.en).toContain('keep the recommended one and its mark');
    expect(ROUTER_RESULT_PROMPT.en).toContain('the user is not asked to reply with a number');
    expect(ROUTER_RESULT_PROMPT.en).toContain('without asking');
    expect(ROUTER_RESULT_PROMPT.zh).toContain('一行只写 [[options]]');
    expect(ROUTER_RESULT_PROMPT.zh).toContain('有 sessionResult.suggestions 时据此构建检查点选项');
    expect(ROUTER_RESULT_PROMPT.zh).toContain('不要求用户回复数字');
  });
});

describe('prompt languages', () => {
  const prompts = {
    ROUTER_PROMPT, ROUTER_RESULT_PROMPT, ROUTER_PROGRESS_PROMPT, SESSION_EXECUTION_PROMPT,
    SAMPLE_GUIDE_SEARCH_PROMPT, MODEL_SEARCH_PROMPT, MODEL_BATCH_SEARCH_PROMPT,
  };
  it('keeps English routing, progress examples and replies free of Chinese text', () => {
    for (const prompt of [ROUTER_PROMPT, ROUTER_PROGRESS_PROMPT, ROUTER_RESULT_PROMPT]) {
      expect(prompt.en).not.toMatch(/\p{Script=Han}/u);
    }
  });

  const han = (text: string) => text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = (text: string) => text.match(/[a-z]/gi)?.length ?? 0;

  it.each(Object.entries(prompts))('%s has a Chinese and an English version', (_, prompt) => {
    // Code, field and tool names stay Latin in Chinese.
    expect(han(prompt.zh)).toBeGreaterThan(latin(prompt.zh));
    expect(latin(prompt.en)).toBeGreaterThan(han(prompt.en) * 10);
    // Both versions interpolate the same shared fragments, so neither falls back to the other language.
    expect(prompt.zh).not.toContain('Wording follows');
    expect(prompt.en).not.toContain('措辞跟随');
  });

  it('removes all online replyLanguage protocol requirements and defines 3-tier fallback for no-text inputs', async () => {
    const { AGENT_SYSTEM_PROMPT_OPENAI, AGENT_SYSTEM_PROMPT_EN } = await import('../active');
    for (const text of [
      ROUTER_PROMPT.zh,
      ROUTER_PROMPT.en,
      ROUTER_RESULT_PROMPT.zh,
      ROUTER_RESULT_PROMPT.en,
      ROUTER_PROGRESS_PROMPT.zh,
      ROUTER_PROGRESS_PROMPT.en,
      AGENT_SYSTEM_PROMPT_OPENAI('', 'oddeNova'),
      AGENT_SYSTEM_PROMPT_EN('', 'oddeNova'),
    ]) {
      expect(text).not.toMatch(/\breplyLanguage\b/i);
    }
    expect(ROUTER_PROMPT.zh).toContain('session.uiLanguage');
    expect(ROUTER_PROMPT.en).toContain('session.uiLanguage');
    expect(ROUTER_PROGRESS_PROMPT.zh).toContain('recentContext');
    expect(ROUTER_PROGRESS_PROMPT.zh).toContain('uiLanguage');
    expect(ROUTER_PROGRESS_PROMPT.en).toContain('recentContext');
    expect(ROUTER_PROGRESS_PROMPT.en).toContain('uiLanguage');
    expect(ROUTER_RESULT_PROMPT.zh).toContain('uiLanguage');
    expect(ROUTER_RESULT_PROMPT.en).toContain('uiLanguage');
  });
});
