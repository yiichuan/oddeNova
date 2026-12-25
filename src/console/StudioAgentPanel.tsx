import { defaultCodexOptions, validCodexOptions, type CodexModelSettings } from '../../shared/codex-models';
import { ArrowUpRight, ChevronDown, FolderOpen, Info, AudioLines, Music2, ArrowRight, Layers, MessageCircleMore } from 'lucide-react';
import { useEffect, useState } from 'react';
import { defaultRouterSettings, defaultDeepSeekOptions, deepSeekEfforts, deepSeekModels, parseStudioAgent, type DeepSeekModel, type StudioAgent, type StudioSettings } from '../../shared/studio-agent';
import { StudioRuns } from './StudioRuns';
import CodexFiles from '../local-tools/CodexFiles';
import { getAccessToken, onAuthStateChange } from '../services/auth-service';
import { cloudPost } from '../services/cloud-codex';
import { zh } from '../lib/i18n';

const text = (cn: string, en: string) => zh ? cn : en;

type Environment = 'local' | 'cloud';

async function settings(environment: Environment, signal: AbortSignal, agent?: StudioAgent): Promise<StudioSettings> {
  if (environment === 'cloud') {
    const response = await cloudPost('agent', agent ? { agent } : {}, signal);
    if (!response.ok) throw Error();
    const data = await response.json();
    return { agent: parseStudioAgent(data.agent), keyConfigured: data.keyConfigured === true };
  }
  return localRequest({ agent }, signal);
}

async function localRequest<T>(body: object, signal: AbortSignal): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw Error();
  const response = await fetch('/api/local/codex/agent', {
    method: 'POST', cache: 'no-store', signal,
    headers: { 'X-Nova-Client': 'studio', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error();
  return response.json();
}

function LocalWorkspace() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let owner: string | undefined;
    return onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (owner && owner !== session?.user.id)) setOpen(false);
      owner = session?.user.id;
    });
  }, []);
  return <section className="mc-panel mc-studio-tool">
    <div className="mc-tool-heading">
      <FolderOpen size={19} aria-hidden />
      <div>
        <h2>{text('本机工作目录', 'Local workspace')}</h2>
        <p>{text('每个会话的作品单独保存，可只读查看本机工作区文件。',
          'Each session has its own folder. Browse local files in read-only mode.')}</p>
      </div>
      <button className="px-3" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? text('收起目录', 'Hide files') : text('浏览工作目录', 'Browse files')}
      </button>
    </div>
    {open && <CodexFiles studio />}
  </section>;
}

const levels: Record<string, string> = {
  none: text('关闭', 'Off'), minimal: text('极低', 'Minimal'), low: text('低', 'Low'), medium: text('中', 'Medium'),
  high: text('高', 'High'), xhigh: text('很高', 'Extra high'), max: 'Max', ultra: 'Ultra', persistent: 'Persistent',
};

export function StudioAgentPanel({ environment, cloudCatalog }: { environment: Environment; cloudCatalog?: CodexModelSettings | null }) {
  const [localCatalog, setLocalCatalog] = useState<CodexModelSettings | null>();
  const [openai, setOpenai] = useState(defaultCodexOptions);
  const local = environment === 'local';
  const [session, setSession] = useState<AbortController>();
  const [current, setCurrent] = useState<StudioSettings>();
  const [router, setRouter] = useState(defaultRouterSettings);
  const [provider, setProvider] = useState<'openai' | 'deepseek'>('openai');
  const [model, setModel] = useState<DeepSeekModel>('deepseek-flash');
  const [options, setOptions] = useState(defaultDeepSeekOptions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSession(controller);
    let owner: string | undefined;
    const unsubscribe = onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (owner && owner !== session?.user.id)) {
        controller.abort();
        setCurrent(undefined);
        setError(true);
      }
      owner = session?.user.id;
    });
    if (local) {
      localRequest<CodexModelSettings>({ catalog: true }, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]))
        .then(data => { if (!controller.signal.aborted) setLocalCatalog(data.models ? data : null); })
        .catch(() => { if (!controller.signal.aborted) setLocalCatalog(null); });
    }
    settings(environment, AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])).then(value => {
      if (controller.signal.aborted) return;
      setCurrent(value);
      setRouter(value.agent.router ?? defaultRouterSettings);
      setProvider(value.agent.provider ?? 'openai');
      setOpenai('openai' in value.agent ? value.agent.openai ?? defaultCodexOptions : defaultCodexOptions);
      setOptions('model' in value.agent
        ? value.agent.options ?? defaultDeepSeekOptions : defaultDeepSeekOptions);
      if ('model' in value.agent) setModel(value.agent.model);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => { controller.abort(); unsubscribe(); };
  }, [reload, environment, local]);

  const custom = Object.values(openai).some(Boolean);
  const selection: StudioAgent = provider === 'deepseek'
    ? { engine: 'codex', provider, model, options } : { engine: 'codex', ...(custom && { openai }) };

  async function save() {
    if (!session || session.signal.aborted) return;
    setBusy(true);
    setError(false);
    try {
      const next = await settings(environment, AbortSignal.any([session.signal, AbortSignal.timeout(90000)]),
        JSON.stringify(router) === JSON.stringify(defaultRouterSettings) ? selection : { ...selection, router });
      if (!session.signal.aborted) setCurrent(next);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (!current) return <section className="mc-panel" role="status">{error
    ? <button className="px-3" onClick={() => { setError(false); setReload(n => n + 1); }}>{text('读取失败，重试', 'Failed to load. Retry')}</button>
    : text('读取中…', 'Loading…')}</section>;
  const deepSeek = 'model' in selection;
  const catalog = local ? localCatalog : cloudCatalog;
  const main = openai.mainModel || catalog?.selected || catalog?.defaultModel || '';
  const ready = current.keyConfigured && (deepSeek || !custom || (catalog && validCodexOptions(catalog, openai)));
  const saved = 'model' in current.agent ? current.agent.options ?? defaultDeepSeekOptions : defaultDeepSeekOptions;
  const savedOpenAI = 'openai' in current.agent ? current.agent.openai ?? defaultCodexOptions : defaultCodexOptions;
  const changed = JSON.stringify(router) !== JSON.stringify(current.agent.router ?? defaultRouterSettings) || (deepSeek
    ? !('model' in current.agent) || model !== current.agent.model || options.effort !== saved.effort ||
      options.pickerModel !== saved.pickerModel || options.pickerEffort !== saved.pickerEffort
    : 'model' in current.agent || JSON.stringify(openai) !== JSON.stringify(savedOpenAI));
  function chooseModel(picker: boolean, value: string) {
    if (deepSeek) {
      if (picker) setOptions({ ...options, pickerModel: value as DeepSeekModel });
      else setModel(value as DeepSeekModel);
    } else {
      const next = { ...openai, [picker ? 'pickerModel' : 'mainModel']: value };
      const effective = next.mainModel || catalog?.selected || catalog?.defaultModel || '';
      if (!catalog?.efforts?.[effective]?.includes(next.effort)) next.effort = '';
      if (!catalog?.efforts?.[next.pickerModel || effective]?.includes(next.pickerEffort)) next.pickerEffort = '';
      setOpenai(next);
    }
  }
  const selected = deepSeek ? { ...options, mainModel: model } : openai;
  const modelChoices = deepSeek ? deepSeekModels : catalog?.models ?? [];
  return <><section className="mc-panel mc-studio">
    <h2>{text('创作设置', 'Studio settings')} <span>Codex{'model' in current.agent ? ' / ' + current.agent.model : ' / ' + (savedOpenAI.mainModel || 'ChatGPT')}</span></h2>
    <div className="mc-agent-flow">
      <span><Layers aria-hidden />{text('需求决策', 'Decision')}</span>
      <ArrowRight aria-hidden />
      <span><Music2 aria-hidden />{text('按需创作与同步进度', 'Create as needed and share progress')}</span>
      <ArrowRight aria-hidden />
      <span><MessageCircleMore aria-hidden />{text('最终回复', 'Final reply')}</span>
    </div>
    <fieldset disabled={busy} className="mc-panel mc-agent-fields" aria-labelledby="studio-router">
      <div className="mc-agent-heading">
        <h3 id="studio-router">Router · Codex + DeepSeek</h3>
        <p>{text('所有会话从下一轮对话起生效 · 由服务端 DeepSeek 账户计费',
          'Applies to all sessions from the next turn · Billed to the server’s DeepSeek account')}</p>
      </div>
      <AgentColumns title={text('阶段', 'Stage')} />
      {([
        ['decision', text('需求决策', 'Decision')],
        ['progress', text('行动过程', 'Progress')],
        ['delivery', text('最终回复', 'Final reply')],
      ] as const).map(([phase, title]) => (
        <div className="mc-agent-row" key={phase} role="group" aria-label={title}>
          <div className="mc-agent-role">{title}</div>
          {(['model', 'effort'] as const).map(field => (
            <label key={field}>
              <span className="mc-field-label">
                {field === 'model' ? text('模型', 'Model') : text('思考程度', 'Reasoning')}
              </span>
              <span className="mc-agent-select">
                <select name={phase + '.' + field} value={router[phase][field]} onChange={e =>
                  setRouter({ ...router, [phase]: { ...router[phase], [field]: e.target.value } })}>
                  {(field === 'model' ? deepSeekModels : deepSeekEfforts).map(id =>
                    <option key={id} value={id}>{id === 'max' ? text('最高', 'Max') : levels[id] ?? id}</option>)}
                </select>
                <ChevronDown size={16} aria-hidden />
              </span>
            </label>
          ))}
        </div>
      ))}
      {!deepSeek && !current.keyConfigured && <p role="alert">{local
          ? text('Router 需要 DEEPSEEK_API_KEY，请在 .env.local 配置后重启服务。', 'Router requires DEEPSEEK_API_KEY in .env.local. Restart the service after adding it.')
          : text('Router 需要 DEEPSEEK_API_KEY，请在 Vercel 配置后重新部署。', 'Router requires DEEPSEEK_API_KEY in Vercel. Redeploy after adding it.')}</p>}
    </fieldset>
    <fieldset disabled={busy} className="mc-panel mc-agent-fields" aria-labelledby="studio-creation">
      <div className="mc-agent-heading">
        <h3 id="studio-creation">{text('创作执行', 'Creation')}</h3>
        <p>{text('仅对新会话生效', 'Applies to new sessions only')}</p>
        <label className="mc-agent-provider">{text('模型供应商', 'Model provider')}
          <span className="mc-agent-select">
            <select name="provider" value={provider} onChange={e => setProvider(e.target.value === 'deepseek' ? 'deepseek' : 'openai')}>
              <option value="openai">{local ? text('OpenAI（本机登录）', 'OpenAI (local sign-in)') : 'ChatGPT'}</option>
              <option value="deepseek">DeepSeek API</option>
            </select>
            <ChevronDown size={16} aria-hidden />
          </span>
        </label>
      </div>
      <AgentColumns title={text('角色', 'Role')} />
      {([
        { title: text('主创作', 'Main agent'), detail: text('负责作曲与编曲', 'Composes and arranges'), Icon: Music2, picker: false },
        { title: text('选音助手', 'Sound picker'), detail: text('为主创作筛选音色', 'Finds sounds for the main agent'), Icon: AudioLines, picker: true },
      ] as const).map(({ title, detail, Icon, picker }) => {
        const chosen = picker ? selected.pickerModel : selected.mainModel;
        const effort = picker ? selected.pickerEffort : selected.effort;
        const efforts = deepSeek ? deepSeekEfforts : catalog?.efforts?.[chosen || main] ?? [];
        return (
        <div className="mc-agent-row" key={title} role="group" aria-label={title}>
          <div className="mc-agent-role">
            <Icon aria-hidden size={21} />
            <div>{title}<small>{detail}</small></div>
          </div>
          <label><span className="mc-field-label">{text('模型', 'Model')}</span>
            <span className="mc-agent-select">
              <select name={picker ? 'pickerModel' : 'mainModel'} value={chosen} disabled={!deepSeek && !catalog && !chosen}
                onChange={e => chooseModel(picker, e.target.value)}>
                {!deepSeek && <option value="">{picker ? text('跟随主创作', 'Same as main')
                  : text('跟随 Codex 默认', 'Use Codex default') + (catalog?.selected || catalog?.defaultModel ? ' (' + (catalog.selected || catalog.defaultModel) + ')' : '')}</option>}
                {chosen && !modelChoices.some(id => id === chosen) && <option disabled value={chosen}>{chosen} · {text('不可用', 'Unavailable')}</option>}
                {modelChoices.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
              <ChevronDown size={16} aria-hidden />
            </span>
          </label>
          <label><span className="mc-field-label">{text('思考程度', 'Reasoning')}</span>
            <span className="mc-agent-select">
              <select name={picker ? 'pickerEffort' : 'effort'} value={effort} disabled={!efforts.length && !effort} onChange={e => {
                const field = picker ? 'pickerEffort' : 'effort';
                if (deepSeek) setOptions({ ...options, [field]: e.target.value });
                else setOpenai({ ...openai, [field]: e.target.value });
              }}>
                {!deepSeek && <option value="">{text('跟随默认', 'Default')}</option>}
                {effort && !efforts.some(id => id === effort) && <option disabled value={effort}>{effort} · {text('不可用', 'Unavailable')}</option>}
                {efforts.map(id => <option key={id} value={id}>{deepSeek && id === 'max' ? text('最高', 'Max') : levels[id]}</option>)}
              </select>
              <ChevronDown size={16} aria-hidden />
            </span>
          </label>
        </div>
        );
      })}
      <div className="mc-agent-note" aria-live="polite">
        <Info size={16} aria-hidden />
        {deepSeek ? <>
          <p><strong>{text('计费', 'Billing')}</strong>{text('使用服务端密钥，费用计入 DeepSeek 账户，无需登录 ChatGPT。', 'Billed to the server’s DeepSeek account. No ChatGPT sign-in required.')}</p>
          <p><strong>{text('功能', 'Features')}</strong>{text('支持哼唱输入，仅 Flash 支持图片。暂不支持音频试听。', 'Humming is supported. Images require Flash. Listening is unavailable.')}</p>
          <p className="mc-agent-state" role={ready ? undefined : 'alert'}>
            DEEPSEEK_API_KEY · {current.keyConfigured ? text('已配置', 'Configured') : local
              ? text('未配置，添加到 .env.local 后重启服务', 'Missing. Add to .env.local and restart')
              : text('未配置，请在 Vercel 设置服务端变量并重新部署', 'Missing. Configure the server variable in Vercel and redeploy')}
          </p>
        </> : <p>{catalog ? text('使用当前 Codex 账号。思考程度随模型而定。', 'Reasoning options depend on the model available to your Codex account.')
          : local ? localCatalog === undefined ? text('正在读取本机模型…', 'Loading local models…')
            : text('未能读取本机模型，请检查 Codex 登录后刷新。', 'Check your local Codex sign-in and refresh.')
          : text('请在下方连接 ChatGPT 或刷新模型列表。', 'Connect ChatGPT or refresh the model list below.')}</p>}
      </div>
    </fieldset>
    <div className="mc-agent-actions">
      {error && <p role="alert">{text('保存失败，请检查管理员登录和服务配置。', 'Save failed. Check admin access and service configuration.')}</p>}
      <button className="mc-primary px-4 disabled:opacity-60" disabled={!ready || busy || !changed} onClick={() => void save()}>
        {busy ? text('保存中…', 'Saving…') : text('保存设置', 'Save settings')}
      </button>
      <a href="/?agent=studio">{local ? text('进入本机创作', 'Open local studio') : text('进入云端创作', 'Open cloud studio')}<ArrowUpRight size={16} aria-hidden /></a>
    </div>
  </section>
    <StudioRuns environment={environment} />
    {local && <LocalWorkspace />}
  </>;
}

function AgentColumns({ title }: { title: string }) {
  return <div className="mc-agent-columns" aria-hidden="true">
    <span>{title}</span>
    <span>{text('模型', 'Model')}</span>
    <span>{text('思考程度', 'Reasoning')}</span>
  </div>;
}
