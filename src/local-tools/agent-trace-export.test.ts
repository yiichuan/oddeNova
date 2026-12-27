import { describe, expect, it } from 'vitest';
import { formatTraceTurnMarkdown, serializeTracePayload, traceTurnFileName } from './agent-trace-export';
import type { TracedTurn } from './AgentTraceTimeline';

const exportedAt = new Date('2026-12-02T08:30:15.000Z');

const turn: TracedTurn = {
  id: 3,
  title: '写一首雨夜的歌',
  ended: true,
  events: [
    { from: 'client', to: 'router', label: '发送给对话 Agent', elapsedMs: 12, data: { text: '写一首雨夜的歌' } },
    { from: 'session', to: 'tool', label: '调用 writeScore', elapsedMs: 1530.4, durationMs: 41.6, data: { abc: 'K:C\nC8 |]' } },
    { from: 'tool', label: 'validate 失败', elapsedMs: 2100, failed: true },
  ],
};

describe('formatTraceTurnMarkdown', () => {
  const markdown = formatTraceTurnMarkdown(turn, { model: 'claude-opus-5-5', exportedAt });

  it('opens with the turn, its status, the model and the export time', () => {
    expect(markdown.split('\n').slice(0, 7)).toEqual([
      '# 内置 Agent 工作流 · 回合 3',
      '',
      '- 输入：写一首雨夜的歌',
      '- 状态：已结束',
      '- 模型：claude-opus-5-5',
      '- 事件：3 条',
      '- 导出时间：2026-12-02T08:30:15.000Z',
    ]);
  });

  it('lists every event in order with its timing, actors and full payload', () => {
    expect(markdown).toContain('## 1. 发送给对话 Agent\n\n+0.012s · 会话运行器 → 对话 Agent\n\n```json\n{\n  "text": "写一首雨夜的歌"\n}\n```');
    expect(markdown).toContain('## 2. 调用 writeScore\n\n+1.530s · 42 ms · 创作 Agent → 工具\n\n```json\n{\n  "abc": "K:C\\nC8 |]"\n}\n```');
    expect(markdown).toContain('## 3. validate 失败 ⚠ 失败\n\n+2.100s · 工具');
    expect(markdown.indexOf('## 1.')).toBeLessThan(markdown.indexOf('## 2.'));
  });

  it('exports a reply reasoning as its own text block after the payload', () => {
    const text = formatTraceTurnMarkdown({ ...turn, events: [
      { from: 'model', to: 'session', label: '创作 Agent 模型 · 响应 1', elapsedMs: 1, data: { content: null, reasoning: '先定调：C 大调。\n再写变奏。' } },
    ] }, { exportedAt });
    expect(text).toContain('```json\n{\n  "content": null\n}\n```\n\n### 推理内容（15 字符）\n\n```text\n先定调：C 大调。\n再写变奏。\n```');
  });

  it('marks a turn that was still running when exported', () => {
    expect(formatTraceTurnMarkdown({ ...turn, ended: false }, { exportedAt })).toContain('- 状态：进行中（导出时尚未结束）');
  });

  it('keeps a payload holding backticks inside its code block', () => {
    const text = formatTraceTurnMarkdown({ ...turn, events: [{ from: 'model', label: '回复', elapsedMs: 1, data: '```js\ncode\n```' }] }, { exportedAt });
    expect(text).toContain('````json\n');
    expect(text.trimEnd().endsWith('````')).toBe(true);
  });
});

describe('serializeTracePayload', () => {
  it('replaces inline attachments as the page does', () => {
    expect(serializeTracePayload({ image: 'data:image/png;base64,AAAA', note: 'ok' })).toBe('{\n  "image": "[内嵌附件]",\n  "note": "ok"\n}');
  });
});

describe('traceTurnFileName', () => {
  it('names the file after the turn and the export time', () => {
    expect(traceTurnFileName(turn, exportedAt)).toBe('agent-turn-3-2026-12-02-08-30-15.md');
  });
});
