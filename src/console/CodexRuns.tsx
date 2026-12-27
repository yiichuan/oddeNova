import { History } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CodexRun } from '../../shared/codex-agent';
import { zh } from '../lib/i18n';
import CodexFiles from '../local-tools/CodexFiles';
import { getAccessToken } from '../services/auth-service';
import { cloudPost } from '../services/cloud-codex';
import { loadFiles } from './cloud-workspace';

const text = (cn: string, en: string) => zh ? cn : en;
const statuses = {
  running: text('运行中', 'Running'), completed: text('已完成', 'Completed'),
  cancelled: text('已取消', 'Cancelled'), failed: text('失败', 'Failed'),
};
const sources = {
  thread: text('Codex 线程回执', 'Codex thread'),
  requested: text('启动参数，未确认', 'Requested, unconfirmed'),
  unknown: text('无模型回执', 'No model reported'),
};

async function readRuns(cloud: boolean, signal: AbortSignal): Promise<CodexRun[]> {
  const token = cloud ? undefined : await getAccessToken();
  if (!cloud && !token) throw Error();
  const response = cloud ? await cloudPost('runs', {}, signal) : await fetch('/api/local/codex/runs', {
    method: 'POST', signal, cache: 'no-store', body: '{}',
    headers: { 'X-Nova-Client': 'studio', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
  });
  if (!response.ok) throw Error();
  const { runs } = await response.json();
  if (!Array.isArray(runs)) throw Error();
  return runs;
}

function RunList({ cloud }: { cloud: boolean }) {
  const [runs, setRuns] = useState<CodexRun[]>();
  const [failed, setFailed] = useState(false);
  const [revision, refresh] = useState(0);
  const [folder, setFolder] = useState('');
  const [limit, setLimit] = useState(10);
  useEffect(() => {
    const controller = new AbortController();
    readRuns(cloud, AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])).then(data => {
      if (!controller.signal.aborted) setRuns(data);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [cloud, revision]);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2 my-4">
      <p>{text('保留最近 100 条已结束的运行。启动参数仅代表请求的模型。', 'Last 100 finished runs. Launch parameters show the requested model only.')}</p>
      <button className="px-3" disabled={!runs && !failed} onClick={() => {
        setRuns(undefined);
        setFailed(false);
        setFolder('');
        refresh(n => n + 1);
      }}>{text('刷新记录', 'Refresh runs')}</button>
    </div>
    {failed ? <p role="alert">{text('读取失败，请刷新重试。', 'Could not load runs. Refresh to retry.')}</p>
      : !runs ? <p role="status">{text('读取中…', 'Loading…')}</p>
      : !runs.length ? <p>{text('暂无记录。下次创作时会自动记录。', 'New runs will appear here.')}</p>
      : runs.slice(0, limit).map(run => (
        <article key={run.id} className="mc-run">
          <div className="mc-run-row">
            <div><strong>{run.title || run.workspace.slice(0, 12)}</strong>
              <small>{new Date(run.startedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</small></div>
            <div>Codex Agent · {run.provider === 'openai' ? 'OpenAI' : 'DeepSeek'}
              <small>{run.models.join(', ') || '—'} · {sources[run.source]}</small></div>
            <div>{statuses[run.status]}
              <small>{cloud ? text('云端', 'Cloud') : text('本机', 'Local')}
                {run.endedAt && ' · ' + ((run.endedAt - run.startedAt) / 1000).toFixed(1) + ' s'}</small></div>
            <button className="px-3" aria-expanded={folder === run.id} onClick={() => setFolder(folder === run.id ? '' : run.id)}>
              {folder === run.id ? text('关闭目录', 'Close folder') : text('工作目录', 'Workspace')}
            </button>
          </div>
          {run.metrics && <small>
            {run.metrics.firstScoreMs !== undefined && text('首笔写谱 ', 'First score ') + (run.metrics.firstScoreMs / 1000).toFixed(1) + ' s · '}
            {run.metrics.pickerStartedMs !== undefined && text('选音助手 · ', 'Sound Picker · ')}
            {text('音色查询 ', 'Lookups ')}{run.metrics.queries}
            {text('（重复 ', ' (repeated ')}{run.metrics.repeated}{text('）', ') ')}
            {text('候选命中 ', 'Matching sounds ')}{run.metrics.adopted}/{run.metrics.resolved}
            {' · '}{text('写谱 ', 'Writes ')}{run.metrics.scores}
            {' · '}{text('混音 ', 'Mixes ')}{run.metrics.mixes}
            {run.metrics.listeningClips !== undefined && <> · {text('试听片段 ', 'Listening clips ')}{run.metrics.listeningClips}</>}
          </small>}
          {folder === run.id && <CodexFiles inConsole workspace={run.workspace} cloud={cloud ? loadFiles : undefined} />}
        </article>
      ))}
    {runs && runs.length > limit && <button className="px-3" onClick={() => setLimit(limit + 10)}>{text('显示更多', 'Show more')}</button>}
  </>;
}

export function CodexRuns({ environment }: { environment: 'local' | 'cloud' }) {
  const [open, setOpen] = useState(false);
  return <section className="mc-panel mc-codex-tool">
    <div className="mc-tool-heading">
      <History size={19} aria-hidden />
      <h2>{text('实际运行记录', 'Run history')}</h2>
      <button className="px-3" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? text('收起记录', 'Hide runs') : text('查看记录', 'View runs')}
      </button>
    </div>
    {open && <RunList cloud={environment === 'cloud'} />}
  </section>;
}
