import { useEffect, useState } from 'react';
import { ArrowUp, ChevronRight, FileText, Folder, FolderOpen, Library, Code2, Music, RefreshCw } from 'lucide-react';
import type { CodexFileResult } from '../../shared/codex-environment';

import { zh } from '../lib/i18n';
import './codex-files.css';

type Load = (body: string, signal: AbortSignal, offset: number) => Promise<Response>;
const localFiles: Load = async (body, signal, offset) => {
  const token = await (await import('../services/auth-service')).getAccessToken();
  return fetch('/api/local/codex/files', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nova-Client': 'studio', ...(token && { Authorization: 'Bearer ' + token }) },
    body: offset ? JSON.stringify({ path: JSON.parse(body), offset }) : body, signal,
  });
};

const locations = [
  { id: 'songs', name: '会话工作区', en: 'Sessions', icon: FolderOpen },
  { id: 'knowledge', name: '共享知识库', en: 'Shared knowledge', icon: Library },
  { id: 'samples', name: '音色标注', en: 'Sample annotations', icon: Music },
  { id: 'tools', name: 'Nova 工具', en: 'Nova tools', icon: Code2 },
];

function useFiles(path: string[] | null, revision: number, load: Load, offset = 0) {
  const body = JSON.stringify(path);
  const [result, setResult] = useState<{ body: string; offset: number; revision: number; value: CodexFileResult | null }>();
  useEffect(() => {
    if (body === 'null') return;
    const controller = new AbortController();
    const finish = (value: CodexFileResult | null) => {
      if (!controller.signal.aborted) setResult({ body, offset, revision, value });
    };
    load(body, controller.signal, offset).then(async response => {
      if (!response.ok) throw Error();
      finish(await response.json());
    }).catch(() => finish(null));
    return () => controller.abort();
  }, [body, revision, load, offset]);
  return result?.body === body && result.offset === offset && result.revision === revision ? result.value : undefined;
}

function size(bytes: number) {
  return bytes < 1024 ? bytes + ' B' : (bytes / 1024).toFixed(1) + ' KB';
}

export default function CodexFiles({ current, cloud, studio = false, workspace }: { workspace?: string; current?: string; cloud?: Load; studio?: boolean }) {
  const inConsole = studio || !!cloud;
  const [path, setPath] = useState(workspace ? ['songs', workspace] : ['songs']);
  const [selected, setSelected] = useState('');
  const [pages, setPages] = useState([0]);
  const offset = pages[pages.length - 1];
  function select(name: string) {
    setSelected(name);
    setPages([0]);
  }
  const [revision, refresh] = useState(0);
  const text = (cn: string, en: string) => inConsole && !zh ? en : cn;
  const load = cloud ?? localFiles;
  const listing = useFiles(path, revision, load);
  const directory = listing && 'entries' in listing ? listing : undefined;
  const recent = directory?.latest?.match(/\/([a-f0-9]{64})\/song$/)?.[1] ?? current;
  const sessions = studio && path[0] === 'songs' && path.length === 1;
  const entries = directory?.entries;
  const file = entries?.find(entry => !entry.directory && entry.name === selected);
  const preview = useFiles(file ? [...path, file.name] : null, revision, load, offset);
  const songs = path[0] === 'songs';
  const location = locations.find(loc => loc.id === path[0])!;
  const title = (name: string, index: number) => index === 0 ? text(location.name, location.en) :
    songs && index === 1 ? name.slice(0, 12) + '… / song' : name;
  const buttons = locations.map(({ id, name, en, icon: Icon }) => (
    <button key={id} aria-pressed={path[0] === id} onClick={() => navigate([id])}>
      <Icon size={17} />{text(name, en)}
    </button>
  ));
  const next = preview && 'content' in preview ? preview.nextOffset : undefined;
  function navigate(next: string[]) {
    setPath(next);
    select('');
  }
  return <>
    {inConsole && <div className="mc-locations" role="group" aria-label={text('位置', 'Locations')}>{buttons}</div>}
    {inConsole && directory && <div className="mc-path">
      <p>{path.length === 1 ? text('工作区根目录', 'Workspace root') : text('当前目录', 'Folder')} <code>
        {[directory.root, ...(songs && path.length > 1 ? [path[1], 'song', ...path.slice(2)] : path.slice(1))].join('/')}
      </code></p>
      {directory.latest && <p>{text('最近运行的工作目录', 'Latest working directory')} <code>{directory.latest}</code></p>}
    </div>}
    <section className="codex-files" aria-label={text('文件浏览器', 'File browser')}>
      {!inConsole && <nav aria-label="位置">
        {buttons}
        {current && <button onClick={() => navigate(['songs', current])}><Folder size={17} />{text('最近运行的会话', 'Latest session')}</button>}
      </nav>}
      <div className="cf-toolbar">
        {inConsole && recent && <button onClick={() => navigate(['songs', recent])}><Folder size={17} />{text('最近运行的会话', 'Latest session')}</button>}
        <button aria-label={text('上一级', 'Up one level')} disabled={path.length === 1} onClick={() => navigate(path.slice(0, -1))}><ArrowUp size={17} /></button>
        <div>{path.map((part, index) => <button title={part} key={index} onClick={() => navigate(path.slice(0, index + 1))}>
          {index > 0 && <ChevronRight size={14} />}{title(part, index)}
        </button>)}</div>
        <button aria-label={text('刷新文件', 'Refresh files')} onClick={() => { setPages([0]); refresh(n => n + 1); }}><RefreshCw size={16} /></button>
      </div>
      <div className="cf-list" key={JSON.stringify(path)}>
        {!entries && <p role="status">{listing === undefined ? text('正在读取…', 'Loading…') : text('无法读取目录，请确认目录已生成后刷新。', 'Cannot read this folder. Check that it exists and refresh.')}</p>}
        {entries?.length === 0 && <p>{text('此目录为空', 'This folder is empty')}</p>}
        {entries?.map(entry => <button key={entry.name} title={entry.name} aria-pressed={file === entry}
          onClick={() => entry.directory ? navigate([...path, entry.name]) : select(entry.name)}>
          {entry.directory ? <Folder size={18} /> : <FileText size={17} />}
          <span>{songs && path.length === 1 ? entry.name.slice(0, 12) + '…' : entry.name}
            {sessions && <small>{entry.agent ? (entry.agent.provider === 'deepseek' ? 'Codex · ' + entry.agent.model : 'Codex') : text('未识别 Agent', 'Unknown agent')}</small>}
            {songs && path.length === 1 && <small>{new Date(entry.modified).toLocaleString(text('zh-CN', 'en'))}{recent === entry.name && text(' · 最近运行', ' · Latest')}</small>}
          </span>
          {entry.directory ? <ChevronRight size={14} /> : <small>{size(entry.size)}</small>}
        </button>)}
      </div>
      <article aria-label={text('文件预览', 'File preview')} key={JSON.stringify([file?.name, offset])}>
        {!file ? <p>{text('选择文件查看内容', 'Select a file to preview')}</p> : <>
          <header><strong>{file.name}</strong><small>{size(file.size)} · {new Date(file.modified).toLocaleString(text('zh-CN', 'en'))}</small>
            {inConsole && (offset > 0 || next !== undefined) && <div className="mc-pages">
              <button disabled={!offset} onClick={() => setPages(pages.slice(0, -1))}>{text('上一页', 'Previous')}</button>
              <span>{text('第 ' + pages.length + ' 页', 'Page ' + pages.length)}</span>
              <button disabled={next === undefined} onClick={() => next !== undefined && setPages([...pages, next])}>{text('下一页', 'Next')}</button>
            </div>}
          </header>
          {preview === undefined ? <p>{text('正在读取…', 'Loading…')}</p> : !preview || !('content' in preview) ? <p>{text('无法读取文件，请刷新目录。', 'Cannot read this file. Refresh the folder.')}</p> :
            preview.content === null ? <p>{text('暂不支持预览二进制或非 UTF-8 文件。', 'Preview requires a UTF-8 text file.')}</p> : <>
              {preview.truncated && (!inConsole || next === undefined) && <p>{text('仅显示前 512 KB', 'Showing the first 512 KB')}</p>}
              {preview.content ? <pre>{preview.content}</pre> : <p>{text('空文件', 'Empty file')}</p>}
            </>}
        </>}
      </article>
    </section>
  </>;
}
