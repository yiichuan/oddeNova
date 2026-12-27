// Export one traced agent turn as a Markdown file: a header with the turn's
// title, status and model, then every event in order with its timing, actors
// and full payload as JSON, so the run can be saved and read outside the page.

import { t } from '../lib/i18n';
import type { TraceActor } from '../lib/agent-trace';
import type { TracedTurn } from './AgentTraceTimeline';

export const ACTOR_NAMES: Record<TraceActor, string> = {
  client: '会话运行器',
  router: t('agentRouter', 'zh'),
  session: t('agentSession', 'zh'),
  model: '模型',
  tool: '工具',
};

/** JSON for a payload; inline attachments (data: URLs) are replaced by a placeholder, as on the page. */
export function serializeTracePayload(data: unknown): string {
  return JSON.stringify(data, (_key, value: unknown) => {
    if (typeof value === 'string' && value.startsWith('data:')) return '[内嵌附件]';
    return value;
  }, 2) ?? 'undefined';
}

/** A code fence longer than any backtick run inside the text, so payloads cannot break out of it. */
function fence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
  return '`'.repeat(longest + 1);
}

/** A model reply's reasoning is long prose; it is exported as its own text block instead of an escaped JSON string. */
function splitReasoning(data: unknown): { payload: unknown; reasoning?: string } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { payload: data };
  const { reasoning, ...rest } = data as Record<string, unknown>;
  return typeof reasoning === 'string' && reasoning ? { payload: rest, reasoning } : { payload: data };
}

export function formatTraceTurnMarkdown(turn: TracedTurn, meta: { model?: string; exportedAt: Date }): string {
  const lines = [
    `# 内置 Agent 工作流 · 回合 ${turn.id}`,
    '',
    `- 输入：${turn.title}`,
    `- 状态：${turn.ended ? '已结束' : '进行中（导出时尚未结束）'}`,
    ...(meta.model ? [`- 模型：${meta.model}`] : []),
    `- 事件：${turn.events.length} 条`,
    `- 导出时间：${meta.exportedAt.toISOString()}`,
    '',
  ];
  turn.events.forEach((event, index) => {
    const actors = ACTOR_NAMES[event.from] + (event.to ? ` → ${ACTOR_NAMES[event.to]}` : '');
    const timing = [`+${(event.elapsedMs / 1000).toFixed(3)}s`, ...(event.durationMs !== undefined ? [`${Math.round(event.durationMs)} ms`] : [])];
    lines.push(`## ${index + 1}. ${event.label}${event.failed ? ' ⚠ 失败' : ''}`, '', `${timing.join(' · ')} · ${actors}`, '');
    if (event.data !== undefined) {
      const { payload, reasoning } = splitReasoning(event.data);
      const json = serializeTracePayload(payload);
      const marks = fence(json);
      lines.push(`${marks}json`, json, marks, '');
      if (reasoning) {
        const textMarks = fence(reasoning);
        lines.push(`### 推理内容（${reasoning.length} 字符）`, '', `${textMarks}text`, reasoning, textMarks, '');
      }
    }
  });
  return lines.join('\n');
}

export function traceTurnFileName(turn: TracedTurn, exportedAt: Date): string {
  const stamp = exportedAt.toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `agent-turn-${turn.id}-${stamp}.md`;
}

/** Saves text as a file through a temporary download link. */
export function downloadTextFile(name: string, text: string, type = 'text/markdown;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
