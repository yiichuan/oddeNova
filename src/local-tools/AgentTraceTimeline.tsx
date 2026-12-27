import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { TimedTraceEvent, TraceActor } from '../lib/agent-trace';
import { t, zh } from '../lib/i18n';
import { ACTOR_NAMES, downloadTextFile, formatTraceTurnMarkdown, serializeTracePayload, traceTurnFileName } from './agent-trace-export';
import './agent-workflow.css';

export type TracedTurn = {
  id: number | string;
  title: string;
  events: TimedTraceEvent[];
  ended?: boolean;
  omittedEvents?: number;
};

const englishActors: Record<TraceActor, string> = {
  client: 'Client', router: t('agentRouter', 'en'), session: t('agentSession', 'en'), model: 'Model', tool: 'Tool',
};

function Actor({ name }: { name: TraceActor }) {
  return <span className="agent-trace__actor" data-actor={name}>{(zh ? ACTOR_NAMES : englishActors)[name]}</span>;
}

export default function AgentTraceTimeline({ turns, model, snapshot, actions }: {
  turns: TracedTurn[];
  model?: string;
  snapshot?: { loading: boolean; failed: boolean; removed: boolean };
  actions?: ReactNode;
}) {
  const heading = useId();
  const [selected, setSelected] = useState('');
  const turn = turns.find(item => String(item.id) === selected) ?? turns.at(-1);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(!snapshot);
  const snapshotTurnId = snapshot ? turn?.id : undefined;
  useLayoutEffect(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [turn]);
  useLayoutEffect(() => {
    if (snapshotTurnId !== undefined && scroller.current) scroller.current.scrollTop = 0;
  }, [snapshotTurnId]);

  return (
    <section className="agent-workflow__trace" aria-labelledby={heading}>
      <header className="agent-workflow__panel-header">
        <div>
          <h2 id={heading}>{snapshot ? t('agentTraceView') : '内置 Agent 工作流'}</h2>
          {!snapshot && <p>按实际发生顺序排列。展开查看请求、代码和返回值。</p>}
        </div>
        <div className="agent-trace__controls">
          {(!snapshot || turns.length > 0) && <label>
            <span className="sr-only">{t('agentTraceSelectTurn')}</span>
            <select value={turns.some(item => String(item.id) === selected) ? selected : ''}
              onChange={event => { follow.current = !snapshot && !event.target.value; setSelected(event.target.value); }}>
              <option value="">{t('agentTraceLatestTurn')}</option>
              {[...turns].reverse().map(item => <option key={item.id} value={item.id}>
                {snapshot ? item.title : item.id + ' · ' + item.title}
              </option>)}
            </select>
          </label>}
          {!snapshot && <button type="button" className="agent-trace__export" disabled={!turn?.events.length}
            title="把当前回合的完整执行记录导出为 Markdown 文件"
            onClick={() => {
              if (!turn) return;
              const exportedAt = new Date();
              downloadTextFile(traceTurnFileName(turn, exportedAt), formatTraceTurnMarkdown(turn, { model, exportedAt }));
            }}>导出回合</button>}
          {actions}
        </div>
      </header>
      <div className="agent-trace__scroll" ref={scroller} onScroll={event => {
        const node = event.currentTarget;
        if (!snapshot) follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 72;
      }}>
        {snapshot?.failed && <p className="agent-trace__empty" role="alert">{t('agentTraceReadFailed')}</p>}
        {snapshot?.loading && !turn && <p className="agent-trace__empty" role="status">{t('loading')}</p>}
        {snapshot?.removed && <p className="agent-trace__notice">{t('agentTraceRecordsRemoved')}</p>}
        {!turn && !snapshot?.failed && !snapshot?.loading && (
          <p className="agent-trace__empty">{snapshot ? t('agentTraceEmpty') : '发送一条消息后，这里会出现完整的执行记录。'}</p>
        )}
        {turn && (
          <>
            <div className="agent-trace__turn">
              <span>{turn.title}</span>
              <span role="status">
                {turn.ended ? t('agentTraceEnded') : snapshot ? t('agentTraceNoEnd') : (zh ? '进行中' : 'In progress')}
                {' · '}{turn.events.length} {t('agentTraceEvents')}
              </span>
            </div>
            {Boolean(turn.omittedEvents) && <p className="agent-trace__notice">{t('agentTraceEventsOmitted')} {turn.omittedEvents}</p>}
            <ol className="agent-trace__timeline" key={turn.id}>
              {turn.events.map((event, index) => (
                <li className="agent-trace__event" key={turn.id + ':' + index} data-actor={event.from} data-failed={event.failed || undefined}>
                  <div className="agent-trace__meta">
                    <time>+{(event.elapsedMs / 1000).toFixed(3)}s</time>
                    <Actor name={event.from} />
                    {event.to && <><span aria-hidden="true">→</span><Actor name={event.to} /></>}
                    {event.durationMs !== undefined && <span className="agent-trace__duration">{Math.round(event.durationMs)} ms</span>}
                  </div>
                  {event.data === undefined ? <p>{event.label}</p> : (
                    <EventDetails event={event} />
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </section>
  );
}

function EventDetails({ event }: { event: TimedTraceEvent }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{event.label}</summary>
      {open && <TracePayload data={event.data} />}
    </details>
  );
}

function TracePayload({ data }: { data: unknown }) {
  const [expanded, setExpanded] = useState(false);
  const serialized = serializeTracePayload(data);
  const canExpand = (serialized?.length ?? 0) > 18000;
  return (
    <>
      <pre>{canExpand && !expanded ? serialized?.slice(0, 18000) : serialized}</pre>
      {canExpand && <button type="button" onClick={() => setExpanded(value => !value)}>
        {t(expanded ? 'agentTraceCollapseData' : 'agentTraceExpandData')}
      </button>}
    </>
  );
}
