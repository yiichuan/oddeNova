import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import { groupRouterProcess, isCompletionTool, musicGroups } from '../router-progress-display';

describe('groupRouterProcess', () => {
  it('times the action process from the user message to the final reply', () => {
    const messages: ChatMessage[] = [
      { id: 'u', role: 'user', content: '加一段变奏', timestamp: 0 },
      { id: 'p1', role: 'progress', content: '构思', timestamp: 8_000,
        routerProgress: { kind: 'strategy', title: '构思', detail: '...', durationMs: 20_000 } },
      { id: 'p2', role: 'progress', content: '写入', timestamp: 25_000,
        routerProgress: { kind: 'tool', title: '写入', detail: '...' } },
      { id: 'a', role: 'assistant', content: '好了', code: 'x', revisionId: 'r', timestamp: 40_000 },
    ];
    expect(groupRouterProcess(messages).groups.get('p1')?.seconds).toBe(40);
  });
});

it('groups Codex writing and checks under completion while keeping listening visible', () => {
  for (const toolAction of ['writeScore', 'nova-edit', 'nova-score', 'nova-validate', 'commit'])
    expect(isCompletionTool({ kind: 'tool', title: 'step', toolAction })).toBe(true);
  for (const toolAction of ['nova-inspect', 'nova-listen', 'nova-analyze', 'nova-render'])
    expect(isCompletionTool({ kind: 'tool', title: 'step', toolAction })).toBe(false);
});

it('keeps adjustments inside the review in order, including across validation', () => {
  const steps = ['nova-arrange', 'nova-review-clip', 'nova-review-feedback', 'nova-validate', 'nova-review-change', 'nova-review-clip'];
  const groups = musicGroups(steps.map((toolAction, i) => ({
    id: String(i), role: 'progress', timestamp: i, content: '',
    routerProgress: { kind: 'tool', title: String(i), toolAction },
  })));
  expect(groups.get('0')?.kind).toBe('arrangement');
  expect(groups.get('1')?.entries.map(e => e.title)).toEqual(['1', '2', '4', '5']);
  expect(groups.get('5')).toBeNull();
});
