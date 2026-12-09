import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../../../hooks/useChat';
import { groupRouterProcess } from '../router-progress-display';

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
