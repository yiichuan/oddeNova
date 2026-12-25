import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t, zh } from '../../lib/i18n';
import type { LocalAgentTraceReport } from '../../lib/local-agent-trace';
import AgentTraceTimeline from '../../local-tools/AgentTraceTimeline';
import { RetryIcon, XIcon } from '../icons';

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' });

function turnTitle(turn: LocalAgentTraceReport['turns'][number], number: number) {
  const data = turn.events.find(event => event.label === '开始回合')?.data;
  const text = data && typeof data === 'object' && 'text' in data && typeof data.text === 'string'
    ? data.text.trim().replace(/\s+/g, ' ').slice(0, 100)
    : '';
  return [zh ? `第 ${number} 轮` : `Turn ${number}`, timeFormat.format(turn.startedAt), text]
    .filter(Boolean).join(' · ');
}

export default function AgentTraceDialog({ read, onClose }: {
  read: () => Promise<LocalAgentTraceReport | null>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{
    request: number;
    report: LocalAgentTraceReport | null;
    failed: boolean;
  }>();
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    let current = true;
    void read().then(
      report => { if (current) setResult({ request, report, failed: false }); },
      () => { if (current) setResult({ request, report: null, failed: true }); },
    );
    return () => { current = false; };
  }, [read, request]);

  const report = result?.report;
  useEffect(() => {
    if (!report?.active || result?.request !== request) return;
    const timer = window.setTimeout(() => setRequest(value => value + 1), 1500);
    return () => window.clearTimeout(timer);
  }, [report, request, result?.request]);
  const turns = useMemo(() => report?.turns.map((turn, index) => ({
    id: turn.id,
    title: turnTitle(turn, index + 1),
    events: turn.events,
    ended: turn.finishedAt !== null,
    omittedEvents: turn.omittedEvents,
  })) ?? [], [report]);
  const loading = result?.request !== request;
  const keyClass = 'flex size-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-50';

  return createPortal(
    <dialog
      className="agent-trace-dialog"
      ref={dialog}
      aria-label={t('agentTraceView')}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onKeyDown={event => event.stopPropagation()}
    >
      <AgentTraceTimeline
        turns={turns}
        snapshot={{ loading, failed: !loading && Boolean(result?.failed), removed: report?.lastRecordsRemovedAt != null }}
        actions={<>
          <button type="button" className={keyClass} title={t('agentTraceRefresh')} aria-label={t('agentTraceRefresh')}
            disabled={loading} onClick={() => setRequest(value => value + 1)}>
            <RetryIcon size={16} />
          </button>
          <button type="button" className={keyClass} title={t('close')} aria-label={t('close')} onClick={onClose}>
            <XIcon size={18} />
          </button>
        </>}
      />
    </dialog>,
    document.body,
  );
}
