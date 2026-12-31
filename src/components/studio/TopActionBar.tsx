import { useRef, useState } from 'react';
import type { UploadShareInput } from '../../services/share';
import type { ComponentType } from 'react';
import type { ShareDialogProps } from '../overlays/ShareDialog';
import { useIsMobile } from '../../hooks/useIsMobile';
import { BookOpenIcon, DownloadIcon, MenuIcon, SettingsIcon, ShareIcon, UserIcon } from '../icons';
import type { Session } from '../../hooks/useSessions';
import type { ChatMessage } from '../../hooks/useChat';
import { zh, t } from '../../lib/i18n';
import { GITHUB_URL as githubUrl, LEARN_URL as learnUrl } from '../../lib/external-links';
import { useExportPopoverController, type ExportParams } from '../../hooks/useExportPopoverController';
import ControlHoverLabel from './ControlHoverLabel';
import type { ControlHoverLabelAnchor } from './control-hover-anchor';
import {
  ExportPopover,
  type ExportPopoverProps,
  type GenerateTitleParams,
} from './ExportPopover';

export { ExportPopover, type ExportPopoverProps, type GenerateTitleParams };
export type { ExportParams } from '../../hooks/useExportPopoverController';

// ─── Share ───────────────────────────────────────────────────────────────────

export interface ShareButtonProps {
  session: Session | null;
  code?: string;
  messages?: ChatMessage[];
  /** Title for a share that has no session behind it yet — see `code`. */
  title?: string;
  /** Icon variant only: the button's classes, and the box it sits in, when the
   *  bar it belongs to styles or sizes its controls differently from the
   *  studio's. The box is what the hover label is anchored to. */
  buttonClassName?: string;
  wrapperClassName?: string;
  disabled?: boolean;
  variant?: 'inline' | 'menu' | 'icon';
  onClose?: () => void;
}

export function ShareButton({
  session,
  code,
  messages,
  title,
  buttonClassName,
  wrapperClassName,
  disabled,
  variant = 'inline',
  onClose,
}: ShareButtonProps) {
  const [panel, setPanel] = useState<{ Component: ComponentType<ShareDialogProps>; snapshot: UploadShareInput } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const opening = useRef(false);
  const [hoverAnchor, setHoverAnchor] = useState<ControlHoverLabelAnchor | null>(null);

  async function handleShare() {
    if (opening.current || panel) return;
    const shareCode = session?.code || code || '';
    const shareMessages = session?.messages ?? messages ?? [];
    if (!shareCode && shareMessages.length === 0) return;
    // Capture before loading the panel: subsequent edits cannot change this share.
    const snapshot: UploadShareInput = structuredClone({
      title: session?.title?.trim() || title?.trim() || t('newSessionTitle'),
      code: shareCode,
      messages: shareMessages,
      revisions: session?.revisions,
      locale: zh ? 'zh-CN' : 'en',
    });
    opening.current = true;
    setLoading(true);
    setError(false);
    setHoverAnchor(null);
    try {
      const { default: Component } = await import('../overlays/ShareDialog');
      setPanel({ Component, snapshot });
    } catch {
      setError(true);
    } finally {
      opening.current = false;
      setLoading(false);
    }
  }

  return (
    <>
      <div className={variant === 'icon' ? wrapperClassName ?? 'relative flex h-8 w-8 items-center justify-center' : 'relative'}
        onMouseEnter={event => {
          if (panel || loading) return;
          const rect = event.currentTarget.getBoundingClientRect();
          setHoverAnchor({ left: rect.left + rect.width / 2, bottom: window.innerHeight - rect.top + 8 });
        }}
        onMouseLeave={() => setHoverAnchor(null)}
        onFocusCapture={event => {
          if (panel || loading) return;
          const rect = event.currentTarget.getBoundingClientRect();
          setHoverAnchor({ left: rect.left + rect.width / 2, bottom: window.innerHeight - rect.top + 8 });
        }}
        onBlurCapture={() => setHoverAnchor(null)}>
        <button type="button" onClick={() => void handleShare()} disabled={disabled || loading}
          aria-label={t('share')}
          className={variant === 'icon'
            ? buttonClassName ?? 'flex h-8 w-8 cursor-pointer items-center justify-center text-icon-idle transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:text-text-muted disabled:opacity-100'
            : variant === 'menu' ? 'mobile-menu-item disabled:opacity-35 disabled:cursor-not-allowed'
              : 'h-7 flex items-center text-[14px] text-text-secondary hover:text-text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed px-1.5'}>
          {variant !== 'icon' && <span>{loading ? t('sharing') : t('share')}</span>}
          {variant !== 'inline' && <ShareIcon size={variant === 'icon' ? 18 : 19} />}
        </button>
        {variant === 'icon' && <ControlHoverLabel anchor={panel || loading ? null : hoverAnchor} label={t('share')} testId="code-panel-share-hover-label" />}
        {error && <p role="alert" className="text-error text-xs">{t('shareFailedRetry')}</p>}
      </div>
      {panel && <panel.Component snapshot={panel.snapshot} onClose={() => { setPanel(null); onClose?.(); }} />}
    </>
  );
}

// ─── TopActionBar (default export) ───────────────────────────────────────────

interface TopActionBarProps {
  onOpenSettings: () => void;
  onOpenAccount: () => void;
  accountLabel: string;
  session: Session | null;
  code: string;
  messages: ChatMessage[];
  engineReady: boolean;
  hasCode: boolean;
  exportState: { status: 'idle' | 'exporting' | 'error'; progress: number; error?: string };
  onExport: (p: ExportParams) => Promise<boolean>;
  onGenerateTitle: (p: GenerateTitleParams) => Promise<string>;
  onResetExportState: () => void;
  bpm: number;
}

export default function TopActionBar({
  onOpenSettings,
  onOpenAccount,
  accountLabel,
  session,
  code,
  messages,
  engineReady,
  hasCode,
  exportState,
  onExport,
  onGenerateTitle,
  onResetExportState,
  bpm,
}: TopActionBarProps) {
  const { exportOpen, setExportOpen, handleExport, cancelExport } = useExportPopoverController(onExport, onResetExportState);
  const [menuOpen, setMenuOpen] = useState(false);
  const isMobile = useIsMobile();
  const actionDisabled = !engineReady || !hasCode;
  const shareCode = session?.code || code || '';
  const shareMessages = session?.messages ?? messages ?? [];
  const canShare = !!session && (shareCode.trim().length > 0 || shareMessages.length > 0);
  const shareDisabled = !canShare || exportState.status === 'exporting';
  const exportDisabled = actionDisabled || exportState.status === 'exporting';

  if (isMobile) {
    return (
      <div className="h-full relative flex items-center justify-end">
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          className="w-8 h-8 flex items-center justify-center text-text-secondary hover:text-text-primary transition-colors"
          aria-label={t('openMenu')}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title={t('menu')}
        >
          <MenuIcon size={20} />
        </button>

        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30 bg-[var(--color-overlay-backdrop)] backdrop-blur-[6px]" onClick={() => setMenuOpen(false)} />
            <div
              role="menu"
              className="mobile-dropdown-panel fixed right-3 z-40 w-[min(244px,calc(100vw-24px))] rounded-region p-2 text-text-primary shadow-menu-overlay"
              style={{ top: 'calc(max(12px, env(safe-area-inset-top)) + 44px)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenAccount(); }}
                className="mobile-menu-item"
              >
                <span>{accountLabel}</span>
                <UserIcon size={19} />
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); onOpenSettings(); }}
                className="mobile-menu-item"
              >
                <span>{t('settings')}</span>
                <SettingsIcon size={19} />
              </button>
              <ShareButton
                session={session}
                code={code}
                messages={messages}
                disabled={shareDisabled}
                variant="menu"
                onClose={() => setMenuOpen(false)}
              />
              <button
                type="button"
                role="menuitem"
                onClick={() => { setMenuOpen(false); setExportOpen(true); }}
                disabled={exportDisabled}
                className="mobile-menu-item disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <span>{t('export')}</span>
                <DownloadIcon size={19} />
              </button>
              <div className="my-2 h-px bg-border" />
              <a
                role="menuitem"
                href={learnUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMenuOpen(false)}
                className="mobile-menu-item"
              >
                <span>{t('learn')}</span>
                <BookOpenIcon size={19} />
              </a>
              <a
                role="menuitem"
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMenuOpen(false)}
                className="mobile-menu-item"
              >
                <span>GitHub</span>
                <span className="primary-nav-github-logo size-[19px]" aria-hidden="true" />
              </a>
            </div>
          </>
        )}

        <ExportPopover
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          exportState={exportState}
          onResetState={onResetExportState}
          onExport={handleExport}
          onCancelExport={cancelExport}
          code={code}
          sessionTitle={session?.title}
          messages={messages}
          onGenerateTitle={onGenerateTitle}
          bpm={bpm}
        />
      </div>
    );
  }

  return (
    <div className="h-full relative flex items-center justify-end gap-3">
      {/* Account */}
      <button
        onClick={onOpenAccount}
        className="h-7 flex items-center text-[14px] text-text-secondary hover:text-text-primary transition-colors px-1.5 max-w-[180px]"
        title={accountLabel}
      >
        <span className="truncate">{accountLabel}</span>
      </button>

      {/* Settings */}
      <button
        onClick={onOpenSettings}
        className="h-7 flex items-center text-[14px] text-text-secondary hover:text-text-primary transition-colors px-1.5"
      >
        {t('settings')}
      </button>

      {/* Share */}
      <ShareButton
        session={session}
        code={code}
        messages={messages}
        disabled={shareDisabled}
      />

      {/* Export */}
      <button
        onClick={() => setExportOpen((v) => !v)}
        disabled={exportDisabled}
        className="h-7 flex items-center text-[14px] text-text-secondary hover:text-text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed px-1.5"
      >
        {t('export')}
      </button>

      {/* Learn */}
      <a
        href={learnUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="h-7 flex items-center text-[14px] text-text-secondary hover:text-text-primary transition-colors px-1.5"
      >
        {t('learn')}
      </a>

      {/* GitHub */}
      <a
        href={githubUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="h-7 flex items-center text-[14px] text-text-secondary hover:text-text-primary transition-colors px-1.5"
      >
        GitHub
      </a>

      <ExportPopover
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        exportState={exportState}
        onResetState={onResetExportState}
        onExport={handleExport}
        onCancelExport={cancelExport}
        code={code}
        sessionTitle={session?.title}
        messages={messages}
        onGenerateTitle={onGenerateTitle}
        bpm={bpm}
        placement="below"
      />
    </div>
  );
}
