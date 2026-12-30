// The entry's own loading and failure views. Keep the entry light —
// no App, LearnPage, audio or views imported here — so the bootstrap screen
// does not drag the app it was hired to stand in for back into first paint.
import { isZh } from './language-preferences';
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';

/** The React root the entry renders into, clearing the pre-module boot markup index.html painted inside #root. */
export function mountEntryRoot(): { render: (node: ReactNode) => void } {
  const element = document.getElementById('root');
  if (!element) throw new Error('Entry: #root not found');
  element.textContent = '';
  const root = createRoot(element);
  return { render: (node) => root.render(node) };
}

/**
 * The boot bar from index.html on the page's own ground, so the handoff to App
 * has no flash. Its `entry-bar` keyframes live in index.html, outside #root.
 */
export function entryLoadingView(): ReactNode {
  return (
    <div
      data-entry-loading
      data-nosnippet
      className="grid min-h-dvh place-items-center bg-[var(--browser-chrome-color,#0D0D0D)]"
    >
      <span
        aria-hidden="true"
        className="relative h-1 w-30 overflow-hidden rounded-full bg-[var(--color-border,#262626)]"
      >
        <span className="absolute inset-y-0 left-0 w-2/5 animate-[entry-bar_1.2s_ease-in-out_infinite] rounded-full bg-[var(--color-brand-accent,#D9542B)]" />
      </span>
    </div>
  );
}

/** Non-fatal failure view; a manual reload is the only exit it offers. */
export function entryErrorView(_error: unknown): ReactNode {
  return (
    <div
      data-entry-error
      data-nosnippet
      className="grid min-h-dvh place-items-center bg-[var(--color-bg-primary,#0D0D0D)] text-center"
    >
      <div>
        <p className="text-sm text-[var(--color-text-primary,#E5E5E5)]">
          {isZh()
            ? 'oddeNova 未能启动，请重新加载页面。'
            : 'oddeNova failed to start. Please reload the page.'}
        </p>
        <button
          data-entry-reload
          onClick={() => { window.location.reload(); }}
          className="mt-4 rounded-lg bg-[#4d6a63] px-4 py-2 text-sm text-white transition-colors hover:bg-[#5d7d75]"
        >
          {isZh() ? '重新加载' : 'Reload'}
        </button>
      </div>
    </div>
  );
}

/** Shown when studio access cannot be confirmed (hidden 404, timeout, or unavailable). */
export function studioAccessDeniedView(): ReactNode {
  return (
    <main className="p-8" data-studio-unavailable>
      {isZh()
        ? '暂时无法打开工作室，请稍后重试。'
        : 'The studio is temporarily unavailable. Please try again later.'}
      {' '}
      <a className="underline" href="/">
        {isZh() ? '回到首页' : 'Home'}
      </a>
    </main>
  );
}
