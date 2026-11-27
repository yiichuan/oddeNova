import { describe, expect, it } from 'vitest';
import { ROUTER_PROMPT, ROUTER_RESULT_PROMPT } from '../router';

describe('router stepwise composition contract', () => {
  it('lets Router own stepwise pacing and reply mapping', () => {
    expect(ROUTER_PROMPT).toContain('Stepwise composition');
    expect(ROUTER_PROMPT).toContain('根据我的心情生成音乐');
    expect(ROUTER_PROMPT).toContain('a bare number selects that option');
    expect(ROUTER_PROMPT).toContain('for any stepwise step, set needsSynthesis');
  });

  it('asks checkpoint questions with tailored numbered options', () => {
    expect(ROUTER_RESULT_PROMPT).toContain('two to four numbered options');
    expect(ROUTER_RESULT_PROMPT).toContain('Vary the wording between checkpoints');
    expect(ROUTER_RESULT_PROMPT).toContain('without asking');
  });
});
