import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import RouterProgressView, { MusicGroup } from '../RouterProgressView';

it('hides troubleshooting in saved plans and grouped progress without changing history', () => {
  const plan = { kind: 'plan', title: '工作台还是空的，`nova` 入口的链接有点偏。我先找到正确命令，再继续搭曲式和声部。' } as const;
  expect(renderToStaticMarkup(<RouterProgressView entry={plan} />)).toBe('');
  const group = renderToStaticMarkup(<MusicGroup kind="review" entries={[
    { kind: 'operation', title: '听感与取舍', detail: '保留笛声。' }, plan,
  ]} />);
  expect(group).not.toMatch(/nova|命令|工作台/);
  expect(group).toContain('保留笛声');
  expect(plan.title).toContain('nova');
});

it('shows saved note readings as standalone tool rows and retains historical measurement details', () => {
  const html = renderToStaticMarkup(<>
    <RouterProgressView entry={{
      kind: 'tool', toolAction: 'nova-inspect', title: '核对音符与节奏', summary: '第 4 小节', detail: '第 4 小节 · HATS',
    }} />
    <MusicGroup kind="completion" entries={[
      { kind: 'tool', toolAction: 'nova-render', title: '检查音频', summary: '全曲 · 可能有削波', detail: '满幅区域起始小节 13' },
      { kind: 'tool', toolAction: 'nova-render', title: '重新检查音频', summary: '全曲 · 未发现削波或静音', detail: '峰值 -12 → -9 dBFS' },
    ]} />
  </>);
  expect(html.match(/<details/g)).toHaveLength(1);
  expect(html).not.toContain('data-router-progress-summary');
  expect(html).not.toContain('重新检查音频');
  expect(html.match(/检查音频/g)).toHaveLength(2);
  expect(html).toMatch(/第 4 小节 · HATS.*<details.*可能有削波.*起始小节 13.*检查音频.*峰值 -12 → -9 dBFS/);
});
