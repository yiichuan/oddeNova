// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PROMPT_EDITOR_API, type PromptEditorDocument } from '../../shared/prompt-editor';
import PromptEditorPage from './PromptEditorPage';

it('shows a read-only translation and saves only the edited source', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const documentData: PromptEditorDocument = {
    file: { path: 'src/prompts/router.ts', category: 'Agent 主提示词' },
    revision: 'original',
    forksOnSave: false,
    sections: [{
      id: 'router:1', title: 'ROUTER_PROMPT', en: 'Write a melody.',
      zhTranslation: { text: '写一段旋律。', stale: false },
    }],
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === PROMPT_EDITOR_API) return Response.json([documentData.file]);
    if (url.startsWith(PROMPT_EDITOR_API) && init?.method === 'PUT') {
      return Response.json({
        ...documentData, revision: 'saved', sections: [{
          ...documentData.sections[0], en: 'Write a bass line.', zhTranslation: { text: '写一段旋律。', stale: true },
        }],
      });
    }
    if (url.startsWith(PROMPT_EDITOR_API)) return Response.json(documentData);
    throw new Error('Unexpected request: ' + url);
  });
  vi.stubGlobal('fetch', fetchMock);

  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const originalUrl = window.location.href;
  try {
    await act(async () => root.render(<PromptEditorPage />));
    await act(async () => container.querySelector<HTMLButtonElement>('nav button')!.click());
    const [chinese, english] = container.querySelectorAll('textarea');
    expect(chinese.value).toBe('写一段旋律。');
    expect(chinese.readOnly).toBe(true);
    expect(english.value).toBe('Write a melody.');
    expect(english.readOnly).toBe(false);
    expect(container.textContent).not.toContain('译文对应旧版');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(english, 'Write a bass line.');
      english.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = container.querySelector<HTMLButtonElement>('.prompt-editor__save')!;
    expect(save.disabled).toBe(false);
    expect(container.textContent).toContain('英文原文已修改，以下译文对应旧版。');
    await act(async () => save.click());
    const submitted = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')?.[1]?.body;
    expect(JSON.parse(String(submitted))).toEqual({
      revision: 'original', changes: [{ id: 'router:1', language: 'en', text: 'Write a bass line.' }],
    });
    expect(container.textContent).toContain('已保存到 src/prompts/router.ts');
    expect(container.textContent).toContain('英文原文已修改，以下译文对应旧版。');
    expect(chinese.value).toBe('写一段旋律。');
  } finally {
    act(() => root.unmount());
    container.remove();
    window.history.replaceState(null, '', originalUrl);
    vi.unstubAllGlobals();
  }
});
