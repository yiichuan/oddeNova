// The entry's own loading and failure views. Keep the entry light —
// no App, LearnPage, audio or views imported here — so the bootstrap screen
// does not drag the app it was hired to stand in for back into first paint.
import type { StorageOpenIssue } from './session-storage';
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

export function entryErrorView(_error: unknown): ReactNode {
  return recoveryView(isZh()
    ? 'oddeNova 未能启动，请重新加载页面。'
    : 'oddeNova failed to start. Please reload the page.');
}

const storageMessages: Record<StorageOpenIssue, [string, string]> = {
  blocked: [
    '同一网站较早打开的标签页正在占用本地数据。请先保存作品，再关闭那些标签页。本页会自动继续，无需刷新。',
    'An older tab on this site is using local data. Save your work and close the older tabs for this site. This page will continue automatically without reloading.',
  ],
  timeout: [
    '读取本地数据耗时较长，可能是同一网站较早打开的标签页仍在使用旧版数据。请先保存作品，再关闭那些标签页。本页会自动继续，无需刷新。',
    'Reading local data is taking longer than usual. Older tabs on this site may still be using the previous version. Save your work and close those tabs. This page will continue automatically without reloading.',
  ],
  upgrading: ['正在升级本地数据，请稍候…', 'Updating local data. Please wait…'],
  migrating: ['正在恢复本地历史，请稍候…', 'Restoring local history. Please wait…'],
  unavailable: [
    '无法打开本地数据。请重新加载页面，或选择临时模式。',
    'Local data could not be opened. Reload this page or continue in temporary mode.',
  ],
};

export function storageRecoveryView(issue: StorageOpenIssue, continueInMemory: () => void): ReactNode {
  return recoveryView(storageMessages[issue][isZh() ? 0 : 1], continueInMemory);
}

function recoveryView(message: string, continueInMemory?: () => void): ReactNode {
  return (
    <div
      data-entry-error
      data-nosnippet
      className="grid min-h-dvh place-items-center bg-[var(--color-bg-primary,#0D0D0D)] text-center"
    >
      <div className="max-w-md px-6">
        <p role="status" className="text-sm text-[var(--color-text-primary,#E5E5E5)]">{message}</p>
        {continueInMemory && (
          <p className="mt-2 text-sm text-[var(--color-text-secondary,#A3A3A3)]">
            {isZh()
              ? '临时模式下无法读取本地历史，新内容也不会保存在此设备上。'
              : 'Temporary mode cannot load local history or save new work on this device.'}
          </p>
        )}
        <button
          data-entry-reload
          onClick={() => { window.location.reload(); }}
          className="mt-4 rounded-lg bg-[#4d6a63] px-4 py-2 text-sm text-white transition-colors hover:bg-[#5d7d75]"
        >
          {isZh() ? '重新加载' : 'Reload'}
        </button>
        {continueInMemory && (
          <button
            data-entry-temporary
            onClick={continueInMemory}
            className="mt-4 rounded-lg px-4 py-2 text-sm text-[var(--color-text-primary,#E5E5E5)]"
          >
            {isZh() ? '进入临时模式' : 'Continue in temporary mode'}
          </button>
        )}
      </div>
    </div>
  );
}
