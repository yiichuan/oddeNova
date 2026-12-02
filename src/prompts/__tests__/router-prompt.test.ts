import { describe, expect, it } from 'vitest';
import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../router';
import { SESSION_EXECUTION_PROMPT } from '../session-execution';

describe('router stepwise composition contract', () => {
  it('lets Router own stepwise pacing and reply mapping', () => {
    expect(ROUTER_PROMPT).toContain('Stepwise composition');
    expect(ROUTER_PROMPT).toContain('根据我的心情生成音乐');
    expect(ROUTER_PROMPT).toContain('a bare number selects the option at that position');
    expect(ROUTER_PROMPT).toContain('for any stepwise step, set needsSynthesis');
    expect(ROUTER_PROMPT).toContain('Every stepwise brief names its step');
  });

  it('gives the Session Agent the stepwise step guidance without the step choice', () => {
    expect(SESSION_EXECUTION_PROMPT).toContain('Direction sketch');
    expect(SESSION_EXECUTION_PROMPT).toContain('Development of form');
    expect(SESSION_EXECUTION_PROMPT).toContain('does not name the step or its target');
  });

  it('offers checkpoint options as a block built from the Session suggestions, never as a numbered list', () => {
    expect(ROUTER_RESULT_PROMPT).toContain('a line holding only [[options]]');
    expect(ROUTER_RESULT_PROMPT).toContain('Build checkpoint options from sessionResult.suggestions');
    expect(ROUTER_RESULT_PROMPT).toContain('without options or a list of next steps');
    expect(ROUTER_RESULT_PROMPT).toContain('keep the recommended one and its mark');
    expect(ROUTER_RESULT_PROMPT).toContain('never ask the user to reply with a number');
    expect(ROUTER_RESULT_PROMPT).toContain('without asking');
  });
});
