import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, Wrench } from 'lucide-react';
import { FeatureLoadBoundary } from '../components/async/FeatureLoadBoundary';
import { retryableLazy } from '../components/async/retryable-lazy';
import { DownloadIcon, ListIcon, XIcon } from '../components/icons';
import { t } from '../lib/i18n';
import type { LocalAgentTraceReport } from '../lib/local-agent-trace';

const AgentTraceDialog = retryableLazy(() => import('../components/conversation/AgentTraceDialog'));

interface LocalToolsBubbleProps {
  mobile: boolean;
  hidden: boolean;
  onHiddenChange: (hidden: boolean) => void;
  download: () => Promise<boolean>;
  read: () => Promise<LocalAgentTraceReport | null>;
}

const itemClass = 'flex min-h-10 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:opacity-50';

export default function LocalToolsBubble({ mobile, hidden, onHiddenChange, download, read }: LocalToolsBubbleProps) {
  const [open, setOpen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'empty' | 'failed'>('idle');
  const [dragOffset, setDragOffset] = useState(0);
  const drag = useRef<{ pointerId: number; startX: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const bubble = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const triggerLabel = t(hidden ? 'localToolsReveal' : 'localTools');

  useEffect(() => {
    if (!open || viewOpen) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !bubble.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open, viewOpen]);

  function dock(nextHidden: boolean) {
    setViewOpen(false);
    setOpen(false);
    onHiddenChange(nextHidden);
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || drag.current) return;
    suppressClick.current = false;
    drag.current = { pointerId: event.pointerId, startX: event.clientX, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const gesture = drag.current;
    if (gesture?.pointerId !== event.pointerId) return;
    const distance = event.clientX - gesture.startX;
    gesture.moved ||= Math.abs(distance) >= 6;
    if (gesture.moved) {
      setDragOffset(hidden ? Math.max(-44, Math.min(0, distance)) : Math.min(44, Math.max(0, distance)));
    }
  }

  function finishDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const gesture = drag.current;
    if (gesture?.pointerId !== event.pointerId) return;
    drag.current = null;
    setDragOffset(0);
    if (event.type !== 'pointerup') return;

    const distance = event.clientX - gesture.startX;
    suppressClick.current = gesture.moved || Math.abs(distance) >= 6;
    if (hidden && distance <= -20) dock(false);
    if (!hidden && (distance >= 20 || (distance >= 6 && event.clientX >= window.innerWidth - 12))) dock(true);
  }

  async function exportTrace() {
    setStatus('loading');
    try {
      setStatus(await download() ? 'idle' : 'empty');
    } catch {
      setStatus('failed');
    }
  }

  return (
    <div
      ref={bubble}
      className={`fixed z-40 ${mobile ? 'top-[calc(max(0.75rem,env(safe-area-inset-top))+3.5rem)]' : 'bottom-4'} ${
        hidden ? 'right-[env(safe-area-inset-right)]' : mobile ? 'right-[max(0.75rem,env(safe-area-inset-right))]' : 'right-4'
      }`}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setViewOpen(false);
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <button
        ref={trigger}
        type="button"
        className={`flex h-11 touch-none select-none cursor-grab items-center justify-center border border-border bg-settings-surface text-text-secondary shadow-md transition-colors hover:bg-surface-hover hover:text-text-primary active:cursor-grabbing ${
          hidden ? 'w-6 rounded-l-full' : 'w-11 rounded-full'
        }`}
        style={{ translate: dragOffset ? `${dragOffset}px 0` : undefined }}
        aria-label={triggerLabel}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-keyshortcuts={hidden ? 'ArrowLeft' : 'ArrowRight'}
        title={triggerLabel}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onKeyDown={event => {
          if (event.key !== (hidden ? 'ArrowLeft' : 'ArrowRight')) return;
          event.preventDefault();
          event.stopPropagation();
          dock(!hidden);
        }}
        onClick={event => {
          if (event.detail > 0 && suppressClick.current) return;
          if (hidden) {
            dock(false);
          } else {
            setViewOpen(false);
            setOpen(value => !value);
          }
        }}
      >
        {hidden ? <ChevronLeft size={15} /> : open ? <XIcon size={18} /> : <Wrench size={17} />}
      </button>
      {open && (
        <section
          id={panelId}
          aria-label={t('localTools')}
          className={`absolute right-0 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-settings-surface p-1.5 shadow-lg ${mobile ? 'top-full mt-2' : 'bottom-full mb-2'}`}
        >
          <button type="button" className={itemClass} aria-haspopup="dialog" onClick={() => setViewOpen(true)}>
            <ListIcon size={16} className="shrink-0" />
            {t('agentTraceView')}
          </button>
          <button type="button" className={itemClass} disabled={status === 'loading'} onClick={() => void exportTrace()}>
            <DownloadIcon size={16} className="shrink-0" />
            {t('agentTraceExport')}
          </button>
          {status === 'empty' && <p role="status" className="px-2.5 py-1 text-xs text-text-muted">{t('agentTraceEmpty')}</p>}
          {status === 'failed' && <p role="alert" className="px-2.5 py-1 text-xs text-error">{t('agentTraceExportFailed')}</p>}
          {viewOpen && (
            <FeatureLoadBoundary fallback={<p role="status" className="px-2.5 py-1 text-xs text-text-muted">{t('loading')}</p>}>
              <AgentTraceDialog read={read} onClose={() => setViewOpen(false)} />
            </FeatureLoadBoundary>
          )}
        </section>
      )}
    </div>
  );
}
