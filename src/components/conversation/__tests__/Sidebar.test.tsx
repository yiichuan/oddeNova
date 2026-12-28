// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDemoMode } from '../../../demo/demo-config';
import type { CodeRevision, Session } from '../../../hooks/useSessions';
import { t } from '../../../lib/i18n';
import Sidebar from '../Sidebar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Provide localStorage mock for happy-dom (Sidebar renders ChatInput, which
// reads the web search preference on mount)
if (!globalThis.localStorage) {
  const store: Record<string, string> = {};
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
      removeItem: (key: string) => { delete store[key]; },
      clear: () => { Object.keys(store).forEach(k => delete store[k]); },
      key: (index: number) => Object.keys(store)[index] ?? null,
      length: () => Object.keys(store).length,
    },
  });
}


vi.mock('../../../demo/demo-config', () => ({
  isDemoMode: vi.fn(() => false),
  isPresentationMode: vi.fn(() => false),
}));

type SidebarTestSession = Omit<Session, 'mode'>;

function makeSession(overrides: Partial<SidebarTestSession> = {}): SidebarTestSession {
  return {
    id: 's-1',
    title: '+++快节奏鼓点++++++++++++',
    messages: [{ id: 'm-1', role: 'user', content: 'hello', timestamp: 1 }],
    code: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function renderSidebar(props: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const session = makeSession();

  const render = (next: typeof props = {}) => act(() => {
    root.render(
      <Sidebar
        title={session.title}
        messages={session.messages}
        isLoading={false}
        engineReady={true}
        sessions={[session as Session]}
        currentId={session.id}
        suggestions={[]}
        onSendText={vi.fn()}
        onNewSession={vi.fn()}
        onReinitEngine={vi.fn()}
        onSwitchSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onRenameSession={vi.fn()}
        onRollback={vi.fn()}
        onBranch={vi.fn()}
        onRetry={vi.fn()}
        {...props}
        {...next}
      />,
    );
  });

  render();
  return { container, root, render };
}

describe('Sidebar code revisions', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('keeps the desktop editor focused across an automatic fork but focuses normal switches', () => {
    const { root, render, container } = renderSidebar({ prefillTrigger: 1 });
    roots.push(root);
    const editor = document.createElement('div');
    editor.tabIndex = 0;
    document.body.append(editor);
    editor.focus();
    render({ currentId: 'copy', preserveEditorFocus: true });
    expect(document.activeElement).toBe(editor);
    expect(container.querySelector('textarea')?.value).toBe('');
    render({ currentId: 'another' });
    expect(document.activeElement).toBe(container.querySelector('textarea'));
  });

  it('forwards revisions so assistant messages render the diff toggle', () => {
    const messages: Session['messages'] = [
      { id: 'm-1', role: 'user', content: '改鼓点', timestamp: 1 },
      {
        id: 'm-2',
        role: 'assistant',
        content: '完成',
        code: 's("bd*2")',
        revisionId: 'rev-1',
        timestamp: 2,
      },
    ];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 's("bd")',
      afterCode: 's("bd*2")',
      playbackStatus: 'played',
      createdAt: 2,
    }];
    const { container, root } = renderSidebar({ messages, revisions });
    roots.push(root);

    const toggle = container.querySelector('[data-code-diff-toggle="m-2"]');
    expect(toggle).not.toBeNull();
  });

  /* The desktop studio draws the same widgets the phone does, and until now it
     forwarded no transport to them: the props existed on the shared view and
     stopped at this shell, so the key was never drawn on a desktop. */
  it('draws a key on both kinds of widget and plays the version each one names', () => {
    const messages: Session['messages'] = [
      { id: 'm-1', role: 'user', content: '改鼓点', timestamp: 1 },
      // A take from before revisions were recorded: a plain code widget.
      { id: 'm-2', role: 'assistant', content: 'V1', code: 's("bd")', timestamp: 2 },
      // A take with a diff behind it.
      {
        id: 'm-3',
        role: 'assistant',
        content: 'V2',
        code: 's("bd*2")',
        revisionId: 'rev-1',
        timestamp: 3,
      },
    ];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 's("bd")',
      afterCode: 's("bd*2")',
      playbackStatus: 'played',
      createdAt: 3,
    }];
    const onPlaySegment = vi.fn();
    const onStopCode = vi.fn();
    const { container, root } = renderSidebar({
      messages,
      revisions,
      onPlaySegment,
      onStopCode,
      isPlaying: false,
      playingCode: '',
    });
    roots.push(root);

    const plainKey = container.querySelector<HTMLButtonElement>('[data-code-bar-play="m-2"]')!;
    const diffKey = container.querySelector<HTMLButtonElement>('[data-code-diff-play="m-3"]')!;
    expect(plainKey).not.toBeNull();
    expect(diffKey).not.toBeNull();
    expect(plainKey.getAttribute('aria-label')).toBe(t('play'));
    expect(diffKey.getAttribute('aria-label')).toBe(t('play'));

    // Each key sounds its own version in full.
    act(() => plainKey.click());
    expect(onPlaySegment).toHaveBeenCalledWith('m-2', 's("bd")');
    act(() => diffKey.click());
    expect(onPlaySegment).toHaveBeenLastCalledWith('m-3', 's("bd*2")');
    expect(onStopCode).not.toHaveBeenCalled();
  });

  it('reads which version is sounding off activeCode, not the editor draft', () => {
    const messages: Session['messages'] = [
      { id: 'm-1', role: 'user', content: '改鼓点', timestamp: 1 },
      { id: 'm-2', role: 'assistant', content: 'V1', code: 's("bd")', timestamp: 2 },
      { id: 'm-3', role: 'assistant', content: 'V2', code: 's("bd*2")', revisionId: 'rev-1', timestamp: 3 },
    ];
    const revisions: CodeRevision[] = [{
      id: 'rev-1',
      beforeCode: 's("bd")',
      afterCode: 's("bd*2")',
      playbackStatus: 'played',
      createdAt: 3,
    }];
    const onPlaySegment = vi.fn();
    const onStopCode = vi.fn();
    const { container, root } = renderSidebar({
      messages,
      revisions,
      onPlaySegment,
      onStopCode,
      isPlaying: true,
      // V2 is what is sounding. `playingCode` is the engine's active script, not
      // the editor's draft — App hands down `strudel.activeCode`, and an
      // unexecuted edit in the window cannot light a widget.
      playingCode: 's("bd*2")',
    });
    roots.push(root);

    const plainKey = container.querySelector<HTMLButtonElement>('[data-code-bar-play="m-2"]')!;
    const diffKey = container.querySelector<HTMLButtonElement>('[data-code-diff-play="m-3"]')!;
    expect(diffKey.getAttribute('aria-label')).toBe(t('stop'));
    expect(plainKey.getAttribute('aria-label')).toBe(t('play'));

    // The one that is sounding stops; the other one starts.
    act(() => diffKey.click());
    expect(onStopCode).toHaveBeenCalledTimes(1);
    expect(onPlaySegment).not.toHaveBeenCalled();
    act(() => plainKey.click());
    expect(onPlaySegment).toHaveBeenCalledWith('m-2', 's("bd")');
  });

  it('draws no key at all when the shell forwards no transport', () => {
    const messages: Session['messages'] = [
      { id: 'm-1', role: 'user', content: '改鼓点', timestamp: 1 },
      { id: 'm-2', role: 'assistant', content: 'V1', code: 's("bd")', timestamp: 2 },
    ];
    const { container, root } = renderSidebar({ messages });
    roots.push(root);

    expect(container.querySelector('[data-code-bar-play="m-2"]')).toBeNull();
  });

  it('leaves expanding and copying alone — neither sounds anything', () => {
    const messages: Session['messages'] = [
      { id: 'm-1', role: 'user', content: '改鼓点', timestamp: 1 },
      { id: 'm-2', role: 'assistant', content: 'V1', code: 's("bd")', timestamp: 2 },
    ];
    const onPlaySegment = vi.fn();
    const onStopCode = vi.fn();
    const writeText = vi.fn(() => Promise.resolve());
    vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue({ writeText } as unknown as Clipboard);
    const { container, root } = renderSidebar({ messages, onPlaySegment, onStopCode });
    roots.push(root);

    const bar = container.querySelector<HTMLButtonElement>('[data-code-bar-play="m-2"]')!.parentElement!;
    const [expand, copy] = [...bar.querySelectorAll<HTMLButtonElement>('button')]
      .filter((button) => !button.hasAttribute('data-code-bar-play'));
    act(() => expand?.click());
    act(() => copy?.click());
    expect(writeText).toHaveBeenCalledWith('s("bd")');
    expect(onPlaySegment).not.toHaveBeenCalled();
    expect(onStopCode).not.toHaveBeenCalled();
  });
});

describe('Sidebar session title editing layout', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.mocked(isDemoMode).mockReturnValue(false);
  });

  it('keeps space between the edit input and the history actions', () => {
    const { container, root } = renderSidebar();
    roots.push(root);

    act(() => {
      container.querySelector<HTMLButtonElement>('button[data-session-title-edit]')?.click();
    });

    const input = container.querySelector<HTMLInputElement>('input[aria-label="Edit session title"]');
    expect(input).not.toBeNull();
    expect(input?.closest('[data-session-title-shell]')).not.toBeNull();
    expect(input?.closest('[data-session-title-shell]')?.parentElement?.className).toContain('flex-1');
  });

  it('does not show cloud save status beside the current session title', () => {
    const legacySyncProps = {
      syncStatus: 'offline',
      showSyncStatus: true,
    } as unknown as Partial<React.ComponentProps<typeof Sidebar>>;
    const { container, root } = renderSidebar(legacySyncProps);
    roots.push(root);

    expect(container.querySelector('[data-session-sync-status]')).toBeNull();
  });

  it('removes the mood suggestion from demo mode', () => {
    vi.mocked(isDemoMode).mockReturnValue(true);
    const { container, root } = renderSidebar({ suggestions: [], onMoodGenerate: vi.fn() });
    roots.push(root);

    expect(container.textContent).not.toContain(t('moodGenerate'));
  });

  it('shows choices in the conversation and the free-text placeholder in the composer', () => {
    const { container, root } = renderSidebar({
      inputMode: 'choice',
      messages: [{
        id: 'choice-checkpoint', role: 'assistant', inputMode: 'choice', timestamp: 1,
        content: 'The choir is in place.\n\n1. Add timpani\n2. Brighten the choir\n\nWhich direction should we take?',
      }],
      suggestions: ['Try a sparse jazz groove'],
    });
    roots.push(root);

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea?.placeholder).toBe(t('choiceInputPlaceholder'));
    const choices = container.querySelectorAll('[data-chat-choice-options] button');
    expect(Array.from(choices, (button) => button.textContent)).toEqual(['Add timpani', 'Brighten the choir']);
    expect(choices[0].closest('.conversation-scroll')).not.toBeNull();
  });

  it('ends the Sidebar outline at the top edge of ChatInput', () => {
    const { container, root } = renderSidebar();
    roots.push(root);

    expect(container.querySelector(`button[aria-label="${t('choosePersona')}"]`)).toBeNull();
    const sidebar = container.querySelector('aside');
    expect(sidebar?.className).toContain('rounded-region');
    expect(sidebar?.className).toContain('overflow-hidden');
    const messageRegion = container.querySelector('[data-sidebar-message-region]');
    expect(messageRegion?.className).toContain('rounded-t-region');
    expect(messageRegion?.className).toContain('rounded-b-none');
    expect(messageRegion?.className).toContain('border');
    expect(container.querySelector('form')?.parentElement?.className).toContain('-mt-px');
    expect(container.querySelector('form')?.parentElement?.className).toContain('w-full');
    expect(container.querySelector('form')?.parentElement?.className).not.toContain('px-region');
    expect(container.querySelector('form')?.parentElement?.className).not.toContain('pb-3');
  });
});

describe('Sidebar history panel', () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      act(() => root.unmount());
    }
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function renderWithRerender(props: Partial<React.ComponentProps<typeof Sidebar>> = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const session = makeSession();
    const render = (next: Partial<React.ComponentProps<typeof Sidebar>>) => {
      act(() => {
        root.render(
          <Sidebar
            title={session.title}
            messages={session.messages}
            isLoading={false}
            engineReady={true}
            sessions={[session as Session]}
            currentId={session.id}
            suggestions={[]}
            onSendText={vi.fn()}
            onNewSession={vi.fn()}
            onReinitEngine={vi.fn()}
            onSwitchSession={vi.fn()}
            onDeleteSession={vi.fn()}
            onRenameSession={vi.fn()}
            onRollback={vi.fn()}
            onBranch={vi.fn()}
            onRetry={vi.fn()}
            {...next}
          />,
        );
      });
    };
    render(props);
    return { container, root, rerender: render };
  }

  const panel = (container: HTMLElement) => container.querySelector('.history-panel-surface');
  const openHistory = (container: HTMLElement) => act(() => {
    container.querySelector<HTMLButtonElement>(`button[title="${t('viewHistory')}"]`)!.click();
  });

  it('folds away when the studio moves to another session', () => {
    const { container, root, rerender } = renderWithRerender();
    roots.push(root);
    openHistory(container);
    expect(panel(container)).not.toBeNull();

    // Keeping the open conversation starts a fresh session behind the notice.
    rerender({ currentId: 's-2' });

    expect(panel(container)).toBeNull();
  });

  it('folds away when a new session is started from the header', () => {
    const onNewSession = vi.fn();
    const { container, root } = renderWithRerender({ onNewSession });
    roots.push(root);
    openHistory(container);
    expect(panel(container)).not.toBeNull();

    act(() => {
      container.querySelector<HTMLButtonElement>(`button[title="${t('newSession')}"]`)!.click();
    });

    expect(onNewSession).toHaveBeenCalled();
    expect(panel(container)).toBeNull();
  });
});
