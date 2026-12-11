import { useEffect, useMemo, useState } from 'react';
import {
  PROMPT_EDITOR_API,
  type PromptEditorChange,
  type PromptEditorDocument,
  type PromptEditorFile,
  type PromptEditorSection,
} from '../../shared/prompt-editor';
import './local-tools.css';
import './prompt-editor.css';

function fileUrl(path: string) {
  return PROMPT_EDITOR_API + '?' + new URLSearchParams({ file: path });
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(result?.error ?? '本地提示词服务暂时不可用。');
  }
  return response.json() as Promise<T>;
}

function PromptTranslation({ translation, changed }: {
  translation: PromptEditorSection['zhTranslation'];
  changed: boolean;
}) {
  return (
    <div className="prompt-editor__language">
      <label htmlFor="prompt-translation">中文译文 <small>只读</small></label>
      {translation && (translation.stale || changed) && (
        <p className="prompt-editor__error" id="prompt-translation-status" role="status">英文原文已修改，以下译文对应旧版。</p>
      )}
      <textarea id="prompt-translation" value={translation?.text ?? ''} readOnly spellCheck={false}
        placeholder="暂无中文译文" aria-describedby={translation && (translation.stale || changed) ? 'prompt-translation-status' : undefined} />
    </div>
  );
}

function LanguageEditor({ section, language, readOnly, onChange }: {
  section: PromptEditorSection;
  language: 'zh' | 'en';
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  const source = section[language];
  const label = language === 'zh' ? '中文' : '英文';
  return (
    <div className="prompt-editor__language">
      <label htmlFor={'prompt-' + language}>{label} {source !== undefined && readOnly && <small>只读</small>}</label>
      <textarea id={'prompt-' + language} value={source ?? ''} spellCheck={false}
        placeholder={source === undefined ? '没有' + label + '原文' : undefined}
        readOnly={readOnly || source === undefined} onChange={event => onChange(event.target.value)} />
    </div>
  );
}

export default function PromptEditorPage() {
  const [files, setFiles] = useState<PromptEditorFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [path, setPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [document, setDocument] = useState<PromptEditorDocument>();
  const [draft, setDraft] = useState<PromptEditorSection[]>([]);
  const [sectionId, setSectionId] = useState('');
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const categories = useMemo(() => {
    const groups = new Map<string, PromptEditorFile[]>();
    const filter = query.trim().toLowerCase();
    for (const file of files) {
      if (!file.path.toLowerCase().includes(filter)) continue;
      const group = groups.get(file.category);
      if (group) group.push(file);
      else groups.set(file.category, [file]);
    }
    return groups;
  }, [files, query]);
  const section = draft.find(item => item.id === sectionId) ?? draft[0];
  const original = document?.sections.find(item => item.id === section?.id);
  const changes = draft.flatMap((item, index) => (['zh', 'en'] as const).flatMap(language => {
    const text = item[language];
    return text !== undefined && text !== document?.sections[index]?.[language]
      ? [{ id: item.id, language, text }]
      : [];
  }));
  const dirty = changes.length > 0;

  useEffect(() => {
    const controller = new AbortController();
    const startPath = new URLSearchParams(window.location.search).get('file');
    const catalog = request<PromptEditorFile[]>(PROMPT_EDITOR_API, { signal: controller.signal });
    catalog.then(
      data => { if (!controller.signal.aborted) { setFiles(data); setLoadingFiles(false); } },
      (failure: Error) => { if (!controller.signal.aborted) { setError(failure.message); setLoadingFiles(false); } },
    );
    if (startPath) {
      catalog.then(data => {
        if (!data.some(file => file.path === startPath) || controller.signal.aborted) return;
        setLoading(true);
        return request<PromptEditorDocument>(fileUrl(startPath), { signal: controller.signal }).then(value => {
          if (controller.signal.aborted) return;
          setDocument(value);
          setDraft(value.sections);
          setPath(value.file.path);
        });
      }).catch((failure: Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const leave = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', leave);
    return () => window.removeEventListener('beforeunload', leave);
  }, [dirty]);

  async function open(file: string) {
    if (loading || saving || (dirty && !window.confirm('放弃尚未保存的修改？'))) return;
    setLoading(true);
    setStatus('');
    setError('');
    try {
      const value = await request<PromptEditorDocument>(fileUrl(file));
      setDocument(value);
      setDraft(value.sections);
      setSectionId('');
      setPath(value.file.path);
      window.history.replaceState(null, '', '?' + new URLSearchParams({ file: value.file.path }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '读取失败。');
    } finally {
      setLoading(false);
    }
  }

  function edit(language: PromptEditorChange['language'], text: string) {
    setDraft(current => current.map(item => item.id === section?.id ? { ...item, [language]: text } : item));
    setStatus('');
  }

  async function save() {
    if (!dirty || !document || document.file.readOnly || saving) return;
    setSaving(true);
    setStatus('');
    setError('');
    try {
      const saved = await request<PromptEditorDocument>(fileUrl(document.file.path), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: document.revision, changes }),
      });
      setDocument(saved);
      setDraft(saved.sections);
      setPath(saved.file.path);
      window.history.replaceState(null, '', '?' + new URLSearchParams({ file: saved.file.path }));
      setStatus('已保存到 ' + saved.file.path);
      if (saved.file.path !== document.file.path) {
        setFiles(current => current.map(file => file.path === document.file.path ? saved.file : file));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="local-tools local-tools--compare prompt-editor">
      <header className="local-tools__masthead">
        <a className="local-tools__eyebrow" href="/local-tools">ODDENOVA <span>/</span> 本地工具</a>
        <h1>提示词编辑</h1>
        <a className="local-tools__back" href="/local-tools">返回工具 <span aria-hidden="true">↗</span></a>
      </header>
      <div className="prompt-editor__workspace">
        <aside className="prompt-editor__sidebar">
          <input type="search" aria-label="搜索提示词文件" placeholder="搜索文件路径" value={query}
            onChange={event => setQuery(event.target.value)} />
          <nav aria-label="提示词文件">
            {Array.from(categories, ([category, entries]) => (
              <details key={category} open>
                <summary>{category} <span>{entries.length}</span></summary>
                {entries.map(file => (
                  <button type="button" key={file.path} title={file.path} aria-current={path === file.path ? 'true' : undefined}
                    disabled={loading || saving} onClick={() => void open(file.path)}>
                    <span>{file.path.startsWith('src/prompts/') ? file.path.split('/').at(-1) : file.path}</span>
                    {file.active && <small>当前</small>}
                  </button>
                ))}
              </details>
            ))}
            {loadingFiles && <p role="status">正在读取文件…</p>}
            {!loadingFiles && files.length > 0 && categories.size === 0 && <p>没有匹配的文件。</p>}
          </nav>
        </aside>
        <section className="prompt-editor__main" aria-label="提示词编辑面板" aria-busy={loading || saving}>
          {error && <p className="prompt-editor__error" role="alert">{error}</p>}
          {!document && <p className="prompt-editor__empty">{loading ? '正在读取提示词…' : '选择一个提示词文件。'}</p>}
          {document && (
            <>
              <div className="prompt-editor__bar">
                <div>
                  <h2>{document.file.path.split('/').at(-1)}</h2>
                  <code>{document.file.path}</code>
                </div>
                <div className="prompt-editor__actions">
                  <button type="button" className="prompt-editor__secondary" disabled={saving || loading}
                    onClick={() => void open(document.file.path)}>重新读取</button>
                  <button type="button" className="prompt-editor__save" disabled={!dirty || document.file.readOnly || saving || loading}
                    onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
                </div>
              </div>
              <div className="prompt-editor__context">
                {draft.length > 1 && <label>段落 <select value={section?.id} onChange={event => setSectionId(event.target.value)}>
                  {draft.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select></label>}
                <p role="status">{status || (document.file.readOnly ? '此文件为只读。'
                  : document.forksOnSave ? '保存时创建并启用新的 Session 版本。'
                  : dirty ? '有未保存的修改。' : '')}</p>
              </div>
              {section && (
                <div className="prompt-editor__panes">
                  {original?.zh === undefined && original?.en !== undefined
                    ? <PromptTranslation translation={original.zhTranslation} changed={section.en !== original.en} />
                    : <LanguageEditor section={section} language="zh" onChange={text => edit('zh', text)}
                      readOnly={!!document.file.readOnly || saving || loading} />}
                  <LanguageEditor section={section} language="en" onChange={text => edit('en', text)}
                    readOnly={!!document.file.readOnly || saving || loading} />
                </div>
              )}
              {!section && <p>此文件没有可显示的提示词段落。</p>}
            </>
          )}
        </section>
      </div>
    </main>
  );
}
