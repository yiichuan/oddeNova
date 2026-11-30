import { describe, expect, it } from 'vitest';
import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../router';
import { SESSION_EXECUTION_PROMPT } from '../session-execution';

describe('router stepwise composition contract', () => {
  it('lets Router own stepwise pacing and reply mapping', () => {
    expect(ROUTER_PROMPT).toContain('Stepwise composition');
    expect(ROUTER_PROMPT).toContain('根据我的心情生成音乐');
    expect(ROUTER_PROMPT).toContain('a bare number selects that option');
    expect(ROUTER_PROMPT).toContain('for any stepwise step, set needsSynthesis');
    expect(ROUTER_PROMPT).toContain('Every stepwise brief names its step');
  });

  it('gives the Session Agent the stepwise step guidance without the step choice', () => {
    expect(SESSION_EXECUTION_PROMPT).toContain('Direction sketch');
    expect(SESSION_EXECUTION_PROMPT).toContain('Development of form');
    expect(SESSION_EXECUTION_PROMPT).toContain('does not name the step or its target');
  });

  it('asks checkpoint questions with tailored numbered options', () => {
    expect(ROUTER_RESULT_PROMPT).toContain('two to four numbered options');
    expect(ROUTER_RESULT_PROMPT).toContain('Vary the wording between checkpoints');
    expect(ROUTER_RESULT_PROMPT).toContain('without asking');
  });
});
