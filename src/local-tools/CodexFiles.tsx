import { useEffect, useState } from 'react';
import { ArrowUp, ChevronRight, FileText, Folder, FolderOpen, Library, Code2, Music, RefreshCw } from 'lucide-react';
import type { CodexFileResult } from '../../shared/codex-environment';

const locations = [
  { id: 'songs', name: '会话工作区', icon: FolderOpen },
  { id: 'knowledge', name: '共享知识库', icon: Library },
  { id: 'samples', name: '音色标注', icon: Music },
  { id: 'tools', name: 'nova 工具', icon: Code2 },
];

function useFiles(path: string[] | null, revision: number) {
  const body = JSON.stringify(path);
  const [result, setResult] = useState<{ body: string; revision: number; value: CodexFileResult | null }>();
  useEffect(() => {
    if (body === 'null') return;
    const controller = new AbortController();
    const finish = (value: CodexFileResult | null) => {
      if (!controller.signal.aborted) setResult({ body, revision, value });
    };
    fetch('/api/local/codex/files', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio' },
      body, signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw Error();
      finish(await response.json());
    }).catch(() => finish(null));
    return () => controller.abort();
  }, [body, revision]);
  return result?.body === body && result.revision === revision ? result.value : undefined;
}

function size(bytes: number) {
  return bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KB';
}

export default function CodexFiles({ current }: { current?: string }) {
  const [path, setPath] = useState(['songs']);
  const [selected, select] = useState('');
  const [revision, refresh] = useState(0);
  const listing = useFiles(path, revision);
  const entries = listing && 'entries' in listing ? listing.entries : undefined;
  const file = entries?.find(entry => !entry.directory && entry.name === selected);
  const preview = useFiles(file ? [...path, file.name] : null, revision);
  const songs = path[0] === 'songs';
  const title = (name: string, index: number) => index === 0 ? locations.find(loc => loc.id === name)?.name :
    songs && index === 1 ? name.slice(0, 12) + '… / song' : name;
  function navigate(next: string[]) {
    setPath(next);
    select('');
  }
  return <section className="codex-files" aria-label="文件浏览器">
    <nav aria-label="位置">
      {locations.map(({ id, name, icon: Icon }) => <button key={id} aria-pressed={path[0] === id}
        onClick={() => navigate([id])}><Icon size={17} />{name}</button>)}
      {current && <button onClick={() => navigate(['songs', current])}><Folder size={17} />最近运行的会话</button>}
    </nav>
    <div className="cf-toolbar">
      <button aria-label="上一级" disabled={path.length === 1} onClick={() => navigate(path.slice(0, -1))}><ArrowUp size={17} /></button>
      <div>{path.map((part, index) => <button title={part} key={index} onClick={() => navigate(path.slice(0, index + 1))}>
        {index > 0 && <ChevronRight size={14} />}{title(part, index)}
      </button>)}</div>
      <button aria-label="刷新文件" onClick={() => refresh(n => n + 1)}><RefreshCw size={16} /></button>
    </div>
    <div className="cf-list" key={JSON.stringify(path)}>
      {!entries && <p role="status">{listing === undefined ? '正在读取…' : '无法读取目录，请确认目录已生成后刷新。'}</p>}
      {entries?.length === 0 && <p>此目录为空</p>}
      {entries?.map(entry => <button key={entry.name} title={entry.name} aria-pressed={file === entry}
        onClick={() => entry.directory ? navigate([...path, entry.name]) : select(entry.name)}>
        {entry.directory ? <Folder size={18} /> : <FileText size={17} />}
        <span>{songs && path.length === 1 ? entry.name.slice(0, 12) + '…' : entry.name}
          {songs && path.length === 1 && <small>{new Date(entry.modified).toLocaleString('zh-CN')}{current === entry.name && ' · 最近运行'}</small>}
        </span>
        {entry.directory ? <ChevronRight size={14} /> : <small>{size(entry.size)}</small>}
      </button>)}
    </div>
    <article aria-label="文件预览" key={file?.name}>
      {!file ? <p>选择文件查看内容</p> : <>
        <header><strong>{file.name}</strong><small>{size(file.size)} · {new Date(file.modified).toLocaleString('zh-CN')}</small></header>
        {preview === undefined ? <p>正在读取…</p> : !preview || !('content' in preview) ? <p>无法读取文件，请刷新目录。</p> :
          preview.content === null ? <p>暂不支持预览二进制或非 UTF-8 文件。</p> : <>
            {preview.truncated && <p>仅显示前 512 KB</p>}
            {preview.content ? <pre>{preview.content}</pre> : <p>空文件</p>}
          </>}
      </>}
    </article>
  </section>;
}
