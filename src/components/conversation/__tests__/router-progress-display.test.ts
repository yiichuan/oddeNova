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
  for (const toolAction of ['writeScore', 'nova-edit', 'nova-score', 'nova-validate', 'commit', 'nova-listen', 'nova-analyze', 'nova-render'])
    expect(isCompletionTool({ kind: 'tool', title: 'step', toolAction })).toBe(true);
  for (const toolAction of ['nova-inspect'])
    expect(isCompletionTool({ kind: 'tool', title: 'step', toolAction })).toBe(false);
});

it('keeps adjustments inside the review in order, including across validation', () => {
  const steps = ['nova-arrange', 'nova-review-clip', 'nova-review-feedback', 'nova-validate', 'nova-review-change', 'nova-review-clip'];
  const { rows: groups } = musicGroups(steps.map((toolAction, i) => ({
    id: String(i), role: 'progress', timestamp: i, content: '',
    routerProgress: { kind: 'tool', title: String(i), toolAction },
  })));
  expect(groups.has('0')).toBe(false);
  expect(groups.get('1')?.entries.map(e => e.title)).toEqual(['1', '2', '4', '5']);
  expect(groups.get('5')).toBeNull();
});

it('collapses adjacent bare score reads in saved turns without losing details or reads after writes', () => {
  const read = (id: string, detail?: string): ChatMessage => ({
    id, role: 'progress', timestamp: 0, content: '',
    routerProgress: { kind: 'tool', toolAction: 'inspect score versions', title: '读取当前编曲', detail },
  });
  const result = groupRouterProcess([read('a'), read('b'), read('c', '钢琴'),
    { ...read('d'), routerProgress: { kind: 'tool', toolAction: 'writeScore', title: '写入声部' } },
    read('e'), { id: 'user', role: 'user', timestamp: 1, content: '再来一次' }, read('f')]);
  expect(result.groups.get('a')?.entries.map(row => row.id)).toEqual(['a', 'c', 'd', 'e']);
  expect(result.groupOf.get('b')).toBe('a');
  expect(result.groups.get('f')?.entries).toHaveLength(1);
});

it('separates score checks from measurements and waits for listening feedback', () => {
  const steps = ['nova-render', 'nova-inspect', 'inspect score versions', 'nova-review-clip',
    'writeScore', 'nova-inspect', 'nova-render', 'nova-review-diff'];
  const { rows, completion } = musicGroups(steps.map((toolAction, i) => ({
    id: String(i), role: 'progress', timestamp: i, content: '',
    routerProgress: { kind: 'tool', title: String(i), toolAction },
  })));
  for (const id of ['1', '2', '5']) expect(rows.has(id)).toBe(false);
  expect(rows.get('7')?.kind).toBe('arrangement');
  expect(completion.map(e => e.title)).toEqual(['0', '3', '4', '6']);
  expect([...rows.values()].some(group => group?.kind === 'review')).toBe(false);
});
