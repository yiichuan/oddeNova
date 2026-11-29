import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../hooks/useChat';
import { resolveSectionCode } from '../section-view';

const message = (code: string, sectionCode?: string, role: ChatMessage['role'] = 'assistant'): ChatMessage =>
  ({ id: code, role, content: '', code, sectionCode, timestamp: 0 });

describe('resolveSectionCode', () => {
  it('returns the section view committed with exactly this code', () => {
    expect(resolveSectionCode('a', [message('a', 'A'), message('b', 'B')])).toBe('A');
  });

  it('uses the latest turn that committed the code, even when it had none', () => {
    expect(resolveSectionCode('a', [message('a', 'A'), message('a')])).toBeUndefined();
  });

  it('has none for hand-edited, pasted or empty code', () => {
    expect(resolveSectionCode('a2', [message('a', 'A')])).toBeUndefined();
    expect(resolveSectionCode('', [message('', 'A')])).toBeUndefined();
  });
});
