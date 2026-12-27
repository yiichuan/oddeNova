import { useEffect, useState } from 'react';
import type { CodexEnvironment } from '../../shared/codex-environment';
import CodexFiles from './CodexFiles';
import { CODEX_AGENT_URL } from '../lib/routes';
import './local-tools.css';

function Fields({ title, values }: { title: string; values: Record<string, string> }) {
  return <section>
    <h2>{title}</h2>
    <dl>{Object.entries(values).map(([key, value]) => (
      <div key={key}><dt>{key}</dt><dd>{value}</dd></div>
    ))}</dl>
  </section>;
}

const access: Record<string, string> = { read: '只读', write: '读写', deny: '禁止访问' };
const date = (timestamp: number) => new Date(timestamp).toLocaleString('zh-CN', { hour12: false });

function Snapshot({ data }: { data: CodexEnvironment }) {
  const { thread } = data;
  return <>
    <p>{thread
      ? `最近一次通过校验的线程 · ${date(thread.openedAt)} 打开 · ${thread.closedAt ? date(thread.closedAt) + ' 已关闭' : '尚未关闭'}`
      : <>默认启动配置 · 本次服务启动后尚无已校验的线程。<a href={CODEX_AGENT_URL} target="_blank" rel="noreferrer">进入本机 Codex Agent ↗</a> 发送消息后刷新。</>}
    </p>
    <Fields title="本机服务" values={{
      '系统架构': data.host, 'Node.js': data.node, '启动时登录方式': data.login, '工作区根目录': data.workspaceRoot,
    }} />
    <Fields title="Codex Agent" values={{
      '模型提供方': data.provider, '模型': thread?.model ?? (thread ? '未返回' : '等待线程启动'),
      '工作目录': data.cwd, '指令来源': thread?.instructions.join('\n') ?? '等待线程启动',
      '权限配置': data.permissions, '审批策略': data.approval,
      '脚本网络': data.network ? '开启' : '关闭', '网页搜索': thread?.webSearch ?? '由每次请求指定',
    }} />
    <Fields title="Shell 环境变量" values={data.shell} />
    <Fields title="文件访问权限" values={Object.fromEntries(Object.entries(data.filesystem)
      .map(([path, mode]) => [path, access[mode] ?? mode]))} />
  </>;
}

export default function CodexEnvironmentPage() {
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<CodexEnvironment>();
  const [error, setError] = useState(false);
  const loading = !error && !data;
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/local/codex/environment', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio' },
      body: '{}', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(65000)]),
    }).then(async response => {
      if (!response.ok) throw Error();
      const snapshot = await response.json();
      if (!controller.signal.aborted) setData(snapshot);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [revision]);

  return <main className="local-tools local-tools--home">
    <header className="local-tools__header">
      <a className="local-tools__eyebrow" href="/local-tools">← 返回本地工具</a>
      <h1>本机 Codex Agent 运行环境</h1>
    </header>
    <CodexFiles current={data?.thread ? data.cwd.match(/\/([a-f0-9]{64})\/song$/)?.[1] : undefined} />
    <details className="codex-environment">
      <summary>运行信息</summary>
      <button disabled={loading} onClick={() => { setError(false); setData(undefined); refresh(n => n + 1); }}>
        {loading ? '正在读取…' : '刷新'}
      </button>
      {error && <p role="alert">无法读取本机服务。请检查 Codex CLI 是否已安装并登录，更新服务后请重启再试。</p>}
      {data && <Snapshot data={data} />}
    </details>
  </main>;
}
