import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IssueFailure } from '../../../shared/issue-report';
import type { ChatMessage } from '../../hooks/useChat';
import { t, zh } from '../../lib/i18n';
import { getActiveModelConfig } from '../../services/llm-config';
import { buildIssueReport, IssueReportError, sendIssueReport } from '../../services/issue-report';

interface IssueReportDialogProps {
  /** The failed reply being reported. */
  failure: IssueFailure;
  /** The conversation up to and including the failed reply. */
  messages: ChatMessage[];
  onClose: () => void;
  onSent: () => void;
}

type Status = 'idle' | 'sending' | 'failed' | 'rate_limited';

export default function IssueReportDialog({ failure, messages, onClose, onSent }: IssueReportDialogProps) {
  const titleId = useId();
  const [note, setNote] = useState('');
  const [includeContext, setIncludeContext] = useState(true);
  const [status, setStatus] = useState<Status>('idle');
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    noteRef.current?.focus();
    return () => { mounted.current = false; };
  }, []);

  async function send() {
    setStatus('sending');
    const code = [...messages].reverse().find(m => m.code)?.code;
    let apiKey: string | undefined;
    try { apiKey = getActiveModelConfig().apiKey; } catch { /* no key configured */ }
    try {
      await sendIssueReport(buildIssueReport({
        failure,
        note,
        includeContext,
        messages,
        code,
        apiKey,
        locale: zh ? 'zh-CN' : 'en',
        appVersion: import.meta.env.VITE_APP_BUILD_VERSION || 'unknown',
        userAgent: navigator.userAgent,
      }));
      if (mounted.current) onSent();
    } catch (error) {
      if (!mounted.current) return;
      setStatus(error instanceof IssueReportError && error.status === 429 ? 'rate_limited' : 'failed');
    }
  }

  const sending = status === 'sending';

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--color-overlay-backdrop)] p-4 backdrop-blur-sm"
      onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget && !sending) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-bg-secondary border border-border rounded-dialog p-6 w-[420px] max-w-[92vw] shadow-dialog-overlay"
        onKeyDown={event => {
          if (event.key === 'Escape' && !sending) { event.preventDefault(); onClose(); }
        }}
      >
        <h2 id={titleId} className="text-lg font-semibold text-text-primary mb-2">{t('issueReportTitle')}</h2>
        <p className="text-sm text-text-secondary mb-4">{t('issueReportIntro')}</p>
        <textarea
          ref={noteRef}
          name="issue-note"
          value={note}
          onChange={event => setNote(event.target.value)}
          placeholder={t('issueReportNotePlaceholder')}
          rows={4}
          maxLength={2000}
          disabled={sending}
          className="w-full resize-none bg-bg-primary text-text-primary text-sm rounded-lg px-3 py-2.5 outline-none border border-border focus:border-accent/50"
        />
        <label className="mt-3 flex items-center gap-2 text-sm text-text-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeContext}
            onChange={event => setIncludeContext(event.target.checked)}
            disabled={sending}
            className="accent-[var(--color-accent)]"
          />
          {t('issueReportIncludeContext')}
        </label>
        {(status === 'failed' || status === 'rate_limited') && (
          <p role="alert" className="mt-3 text-xs text-error">
            {t(status === 'rate_limited' ? 'issueReportRateLimited' : 'issueReportFailed')}
          </p>
        )}
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="flex-1 py-2.5 text-sm text-text-secondary bg-bg-tertiary rounded-lg hover:bg-border transition-colors disabled:opacity-40"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending}
            className="flex-1 py-2.5 text-sm text-on-accent bg-accent rounded-lg hover:bg-accent-light transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t(sending ? 'issueReportSending' : 'issueReportSend')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
