import { expect, it } from 'vitest';
import { studioDelivery } from '../server/codex/delivery';
import { musicTool } from '../music/mcp/agent';
import { suggestionHelp } from '../shared/studio-reply';

it.each(['zh', 'en'] as const)('exposes the MCP suggestion contract in %s', lang => {
  const field = musicTool(lang === 'zh').inputSchema.properties.details.properties.suggestions;
  expect(field.description).toBe(suggestionHelp[lang]);
  expect(field.maxItems).toBe(3);
});

it.each([
  ['四小节，96 BPM。', '接下来可以：', '加一条跟着底鼓走的贝斯。'],
  ['Four bars at 96 BPM.', 'Next steps:', 'Add a bass line that follows the kick.'],
])('keeps repeated requests in the input only (%s)', (summary, heading, request) => {
  expect(studioDelivery(summary + '\n\n' + heading + '\n- ' + request, [request, request])).toEqual({
    answer: summary, suggestions: [request],
  });
});

it('keeps technical explanations, partial failures and direct advice intact', () => {
  const answer = '峰值为 -1.49 dBFS。未能试听。\n\n接下来可以：\n- 降低音量\n- 比较两个版本';
  expect(studioDelivery(answer, ['比较两个版本'])).toEqual({ answer, suggestions: [] });
  expect(studioDelivery('加一条贝斯。', ['加一条贝斯'])).toEqual({ answer: '加一条贝斯。', suggestions: [] });
  expect(studioDelivery('速度从 96 调到 108 BPM。', [])).toEqual({ answer: '速度从 96 调到 108 BPM。', suggestions: [] });
});

it('does not present assistant offers as user requests', () => {
  expect(studioDelivery('完成', ['可以加贝斯，我会跟着鼓点弹', 'I’ll add a bass line.', '让底鼓轻一点。']).suggestions)
    .toEqual(['让底鼓轻一点。']);
});
