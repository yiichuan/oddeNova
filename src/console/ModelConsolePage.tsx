import type { CodexModelSettings } from '../../shared/codex-models';
// The model console (/console): which model each role of the official
// experience uses in this deployment, and the limits on AI Gateway calls.
// A model is tested live from the server before it can be saved; a save takes
// effect within about 30 seconds, with no redeploy.

import { useEffect, useState } from 'react';
import { ArrowLeft, AudioLines, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Gauge, Image, LockKeyhole, Mic, Music2, Route, Server, ShieldCheck, SlidersHorizontal, Waves } from 'lucide-react';
import './console.css';
import { CodexAgentPanel } from './CodexAgentPanel';
import { cloudCodex } from '../lib/codex-mode';
import { CodexAccount } from './CodexAccount';
import { t, zh } from '../lib/i18n';
import { consoleApi, ConsoleError, type ConsoleRole, type ConsoleState, type ProbeResult, type SettingSource } from './console-api';

const text = (zhText: string, en: string) => (zh ? zhText : en);

const ROLE_INFO: Record<ConsoleRole, { name: string; note: string }> = {
  session: { name: t('agentSession'), note: text('写谱、编曲和修改代码', 'Writes scores, arrangements and code') },
  router: { name: t('agentRouter'), note: text('理解消息、回复和读取资料', 'Reads messages, replies and gathers material') },
  samples: { name: t('agentSoundPicker'), note: text('从采样库里挑音色', 'Picks sounds from the sample library') },
  image: { name: text('图片识别', 'Image analysis'), note: text('读取对话附件和网页图片', 'Reads attached and public web images') },
  humming: { name: text('哼唱转音符', 'Humming transcription'), note: text('根据波形测量估计音高和时值', 'Estimates pitches and durations from waveform measurements') },
};
const ROLE_ORDER: ConsoleRole[] = ['session', 'router', 'samples', 'humming', 'image'];

const SOURCE: Record<SettingSource, string> = {
  console: text('控制台', 'console'),
  environment: text('环境变量', 'environment'),
  default: text('默认', 'default'),
};

const DEFAULT_CHOICE = '';

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const tones = {
    neutral: 'bg-neutral-200 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
    good: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
    warn: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
    bad: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  };
  return <span className={`inline-block rounded px-1.5 py-0.5 text-xs ${tones[tone]}`}>{children}</span>;
}

const roleIcons = { session: Music2, router: Route, samples: Waves, humming: Mic, image: Image };

function ReadOnly() {
  return <span className="mc-lock"><LockKeyhole size={13} />{text('只读', 'Read only')}</span>;
}

function HummingAudioRow({ audio }: { audio: ConsoleState['hummingAudio'] }) {
  return (
    <tr>
      <th scope="row"><div className="mc-name"><AudioLines /><div>{text('哼唱风格识别', 'Humming style analysis')}
        <small>{text('从录音中提取旋律风格', 'Analyzes the melody style of a recording')}</small></div></div></th>
      <td><code>{audio.model}</code>{!audio.configured && <small><Badge tone="warn">{text('音频服务未配置', 'Audio service unconfigured')}</Badge></small>}</td>
      <td><Badge>{text('百炼直连', 'Alibaba Cloud direct')}</Badge></td>
      <td><ReadOnly /></td>
    </tr>
  );
}

function ProbeView({ result }: { result: ProbeResult }) {
  return (
    <div className={`mt-2 rounded border p-2 text-xs ${result.ok ? 'border-emerald-300 dark:border-emerald-800' : 'border-red-300 dark:border-red-800'}`}>
      <div className="font-medium">
        {result.ok ? text('测试通过', 'Test passed') : text('测试未通过', 'Test failed')}
        {' · '}{(result.durationMs / 1000).toFixed(1)} s{result.rounds.length > 0 && ` · ${result.rounds.length} ${text('轮', 'rounds')}`}
      </div>
      {result.answer && result.rounds.length === 0 && <div className="mt-1">{result.answer}</div>}
      {result.error && <div className="mt-1 text-red-700 dark:text-red-400">{result.error}</div>}
      {result.rounds.length > 0 && (
        <ol className="mt-1 list-decimal pl-5 text-neutral-600 dark:text-neutral-400">
          {result.rounds.map((round, index) => (
            <li key={index}>
              {round.toolCalls.join(' ') || text('（回答）', '(answer)')}
              {round.reasoned && ` · ${text('有思考', 'reasoned')}`}
              {round.details > 0 && ` · reasoning_details ×${round.details}`}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function RoleRow({ entry, choices, canSave, onSaved }: {
  entry: ConsoleState['roles'][number];
  choices: ConsoleState['choices'];
  canSave: boolean;
  onSaved: (state: ConsoleState) => void;
}) {
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState(entry.source === 'console' ? entry.model ?? DEFAULT_CHOICE : DEFAULT_CHOICE);
  const [providers, setProviders] = useState(entry.source === 'console' ? entry.providers.join(', ') : '');
  const [probe, setProbe] = useState<{ key: string; result: ProbeResult }>();
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [error, setError] = useState<string>();

  const providerList = providers.split(',').map(item => item.trim()).filter(Boolean);
  const key = `${model}|${providerList.join(',')}`;
  const viaAiGateway = model.startsWith('gateway:');
  const tested = probe?.key === key && probe.result.ok;
  const savedAlready = entry.source === 'console' ? key === `${entry.model}|${entry.providers.join(',')}` : model === DEFAULT_CHOICE;

  const run = async (kind: 'test' | 'save') => {
    setBusy(kind);
    setError(undefined);
    try {
      if (kind === 'test') setProbe({ key, result: await consoleApi.test(entry.role, model, viaAiGateway ? providerList : []) });
      else onSaved(await consoleApi.setModel(entry.role, model || null, viaAiGateway ? providerList : []));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(undefined);
    }
  };

  const Icon = roleIcons[entry.role];
  const info = ROLE_INFO[entry.role];
  return (
    <>
      <tr className={open ? 'mc-open' : undefined}>
        <th scope="row"><div className="mc-name"><Icon /><div>{info.name}
          <small>{entry.fallback ? text('官方备用', 'Official fallback') : info.note}</small>
        </div></div></th>
        <td>
          <code>{entry.model ?? 'DeepSeek'}</code>
          {!entry.model && <small>{text('由客户端指定模型', 'Model specified by client')}</small>}
          {entry.providers.length > 0 && <small>{text('上游', 'Upstreams')} · {entry.providers.join(', ')}</small>}
        </td>
        <td><Badge tone={entry.source === 'console' ? 'good' : 'neutral'}>{SOURCE[entry.source]}</Badge>
          {entry.changed && <small>{new Date(entry.changed.at).toLocaleString()}</small>}
        </td>
        <td>{entry.fallback ? <ReadOnly /> :
          <button className="mc-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? text('收起', 'Close') : text('配置', 'Edit')}<ChevronDown size={14} />
          </button>}
        </td>
      </tr>
      {open && <tr className="mc-editor"><td colSpan={4}>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="px-2 py-1"
            aria-label={info.name} disabled={!!busy}
            value={model}
            onChange={event => setModel(event.target.value)}
          >
            <option value={DEFAULT_CHOICE}>{text('跟随环境变量或默认值', 'Use environment or default')}</option>
            {choices.map(choice => (
              <option key={choice.model} value={choice.model}>{choice.label}{choice.note ? ` — ${choice.note}` : ''}</option>
            ))}
          </select>
          {viaAiGateway && (
            <input
              className="w-56 px-2 py-1"
              disabled={!!busy} aria-label={text('上游', 'Upstreams')}
              placeholder={text('上游（可选，逗号分隔）', 'Upstreams (optional, comma-separated)')}
              value={providers}
              onChange={event => setProviders(event.target.value)}
            />
          )}
          {model !== DEFAULT_CHOICE && (
            <button
              className="px-3 py-1 disabled:opacity-50"
              disabled={Boolean(busy)}
              onClick={() => void run('test')}
            >{busy === 'test' ? text('测试中…（约 1 分钟）', 'Testing… (about a minute)') : text('测试', 'Test')}</button>
          )}
          <button
            className="mc-primary px-3 py-1 disabled:opacity-40"
            disabled={!canSave || Boolean(busy) || savedAlready || (model !== DEFAULT_CHOICE && !tested)}
            title={model !== DEFAULT_CHOICE && !tested ? text('先测试通过才能保存', 'Pass the test before saving') : undefined}
            onClick={() => void run('save')}
          >{busy === 'save' ? text('保存中…', 'Saving…') : model === DEFAULT_CHOICE ? text('清除设置', 'Clear') : text('保存', 'Save')}</button>
        </div>
        {error && <div className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</div>}
        {probe?.key === key && <ProbeView result={probe.result} />}
      </td></tr>}
    </>
  );
}

function LimitsForm({ state, canSave, onSaved }: { state: ConsoleState; canSave: boolean; onSaved: (state: ConsoleState) => void }) {
  const initial = (value: number, source: SettingSource) => (source === 'console' ? String(value) : '');
  const [daily, setDaily] = useState(initial(state.limits.dailyRequests, state.limits.dailyRequestsSource));
  const [tokens, setTokens] = useState(initial(state.limits.maxTokens, state.limits.maxTokensSource));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const parse = (value: string) => (value.trim() === '' ? null : Number(value));

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await consoleApi.setLimits({ dailyRequests: parse(daily), maxTokens: parse(tokens) }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const field = (label: string, value: string, set: (value: string) => void, now: number, source: SettingSource) => (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="w-56">{label}</span>
      <input className="w-32 px-2 py-1" disabled={busy} inputMode="numeric" value={value} onChange={event => set(event.target.value)} placeholder={String(now)} />
      <span className="text-xs text-neutral-500">{text('当前', 'now')} {now} <Badge>{SOURCE[source]}</Badge></span>
    </label>
  );

  return (
    <section className="mc-panel">
      <h2 className="text-base font-semibold">{text('AI Gateway 调用上限', 'AI Gateway limits')}</h2>
      <p className="mt-1 text-xs text-neutral-500">
        {text('每日额度用完后，文本任务改用 DeepSeek，视觉任务暂停到次日。留空则用环境变量或默认值。',
          'At the daily limit, text calls use DeepSeek and vision calls pause until the next day. Leave blank for the environment or default.')}
      </p>
      <div className="my-5 space-y-4">
        {field(text('每位用户每天的调用次数', 'Calls per user per day'), daily, setDaily, state.limits.dailyRequests, state.limits.dailyRequestsSource)}
        {field(text('单次调用的输出 token 上限', 'Output tokens per call'), tokens, setTokens, state.limits.maxTokens, state.limits.maxTokensSource)}
      </div>
      <button
        className="mt-3 mc-primary px-3 py-1 disabled:opacity-40"
        disabled={!canSave || busy}
        onClick={() => void save()}
      >{busy ? text('保存中…', 'Saving…') : text('保存上限', 'Save limits')}</button>
      {error && <div className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</div>}
    </section>
  );
}

export default function ModelConsolePage() {
  const [state, setState] = useState<ConsoleState>();
  const [failure, setFailure] = useState<{ status: number; message: string }>();

  useEffect(() => {
    let live = true;
    consoleApi.state().then(
      next => { if (live) setState(next); },
      error => {
        if (live) setFailure({ status: error instanceof ConsoleError ? error.status : 0, message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => { live = false; };
  }, []);

  let body: React.ReactNode;
  if (failure) {
    body = failure.status === 401
      ? <p>{text('请先在本站登录（同一浏览器），再打开这个页面。', 'Sign in on this site in this browser, then open this page again.')} <a className="underline" href="/">{text('回到首页', 'Home')}</a></p>
      : failure.status === 404
        ? <p>{text('没有找到这个页面。', 'This page was not found.')}</p>
        : <p className="text-red-700 dark:text-red-400">{failure.message}</p>;
  } else if (!state) {
    body = <p className="text-neutral-500">{text('读取中…', 'Loading…')}</p>;
  } else {
    return <Dashboard state={state} onSaved={setState} />;
  }

  return (
    <main className="mc mc-loading">
      <section className="mc-panel" role="status">
        <h1>oddeNova · {text('管理后台', 'Admin console')}</h1>
        {body}
      </section>
    </main>
  );
}

type Page = 'agent' | 'models' | 'limits' | 'services';
const pages = [
  { id: 'models', icon: SlidersHorizontal, title: t('builtInAgent') },
  { id: 'agent', icon: Music2, title: 'Codex Agent' },
  { id: 'limits', icon: Gauge, title: text('调用上限', 'Usage limits') },
  { id: 'services', icon: Server, title: text('服务状态', 'Services') },
] as const;

function Dashboard({ state, onSaved }: { state: ConsoleState; onSaved: (next: ConsoleState) => void }) {
  const [page, setPage] = useState<Page>('models');
  // Mount on first visit, then keep pending device sign-in and unsaved choices alive.
  const [catalog, setCatalog] = useState<CodexModelSettings | null>(null);
  const [visitedAgent, setVisitedAgent] = useState(false);
  const [editableOnly, setEditableOnly] = useState(false);
  const roles = ROLE_ORDER.flatMap(role => state.roles.filter(entry => entry.role === role));
  const services = [
    { name: text('配置存储', 'Settings storage'), detail: 'SUPABASE_SERVICE_ROLE_KEY', ready: state.storeConfigured },
    { name: 'AI Gateway', detail: 'AI_GATEWAY_API_KEY', ready: state.aiGatewayConfigured },
    { name: text('官方视觉备用', 'Official vision fallback'), detail: roles.find(entry => entry.fallback)?.model, ready: state.officialVisionConfigured },
    { name: text('哼唱音频服务', 'Humming audio'), detail: state.hummingAudio.model, ready: state.hummingAudio.configured },
  ];
  const missing = services.filter(service => !service.ready).length;
  const group = state.environmentGroup === 'production' ? text('生产配置', 'Production group') : text('非生产配置', 'Nonproduction group');
  const title = pages.find(item => item.id === page)?.title;

  return (
    <div className="mc mc-shell">
      <aside>
        <div className="mc-brand"><img src="/logo/logo-oddenova.svg" alt="oddeNova" /><span>ADMIN</span></div>
        <nav aria-label={text('后台导航', 'Admin navigation')}>
          {pages.filter(item => item.id !== 'agent' || cloudCodex || import.meta.env.DEV).map(({ id, icon: Icon, title }) => (
            <button key={id} aria-current={page === id ? 'page' : undefined}
              onClick={() => {
                if (id === 'agent') setVisitedAgent(true);
                setPage(id);
              }}>
              <Icon size={17} />{title}
              {id === 'services' && missing > 0 && <b>{missing}</b>}
            </button>
          ))}
        </nav>
        <a href="/"><ArrowLeft size={16} />{text('返回首页', 'Back home')}</a>
      </aside>
      <main>
        <header>
          <div><ShieldCheck size={17} />{text('管理后台', 'Admin console')}<ChevronRight size={14} />{title}</div>
          <div><code>{window.location.host}</code><span>{group}</span><Badge tone={state.environment === 'production' ? 'warn' : 'neutral'}>{state.environment}</Badge></div>
        </header>
        <div className="mc-content">
          <div className="mc-heading">
            <h1>{title}</h1>
            {page === 'models' && <div className="mc-filter">
              <button aria-pressed={!editableOnly} onClick={() => setEditableOnly(false)}>{text('全部', 'All')} {roles.length + 1}</button>
              <button aria-pressed={editableOnly} onClick={() => setEditableOnly(true)}>{text('可配置', 'Editable')} {roles.filter(entry => !entry.fallback).length}</button>
            </div>}
          </div>
          {!state.storeConfigured && (page === 'models' || page === 'limits') &&
            <button className="mc-notice" onClick={() => setPage('services')}>
              <CircleAlert size={17} />{text('配置存储未启用，无法保存角色模型和调用上限。', 'Storage is unavailable. Role models and limits cannot be saved.')}
              <span>{text('查看服务状态', 'View services')}<ChevronRight size={15} /></span>
            </button>}
          <section hidden={page !== 'models'}>
            <div className="mc-table">
              <table aria-label={text('官方模型配置', 'Official model settings')}>
                <thead><tr>
                  <th>{text('角色', 'Role')}</th><th>{text('生效模型', 'Active model')}</th>
                  <th>{text('配置来源', 'Source')}</th><th>{text('操作', 'Action')}</th>
                </tr></thead>
                <tbody>
                  {roles.filter(entry => !editableOnly || !entry.fallback).map(entry => (
                    <RoleRow key={JSON.stringify(entry)} entry={entry}
                      choices={entry.role === 'image' ? state.visionChoices : state.choices}
                      canSave={state.storeConfigured} onSaved={onSaved} />
                  ))}
                  {!editableOnly && <HummingAudioRow audio={state.hummingAudio} />}
                </tbody>
              </table>
            </div>
            <footer>
              <p>{text('这里配置内置 Agent 的官方模型。新模型须通过服务器测试才能保存，约 30 秒内生效，无需重新部署。', 'These settings apply to the official models for the Built-in Agent. New models must pass a server test. Saved changes take effect within about 30 seconds without redeployment.')}</p>
              <p>{text('AI Gateway 仅对已登录用户开放。联网搜索固定使用 DeepSeek。', 'AI Gateway requires sign-in. Web search always uses DeepSeek.')}</p>
            </footer>
          </section>
          {visitedAgent && <div hidden={page !== 'agent'}>
            <CodexAgentPanel cloudCatalog={catalog} environment={cloudCodex ? 'cloud' : 'local'} />
            {cloudCodex && <CodexAccount onCatalog={setCatalog} />}
          </div>}
          <div hidden={page !== 'limits'}>
            <LimitsForm key={JSON.stringify(state.limits)} state={state} canSave={state.storeConfigured} onSaved={onSaved} />
          </div>
          <section hidden={page !== 'services'} className="mc-panel">
            <h2>{group} · {state.environment}</h2>
            <p>{text('以下仅显示配置是否存在，未测试服务连通性。', 'These checks show configuration only, not connectivity.')}</p>
            {services.map(({ name, ready, detail }) => (
              <div className="mc-service" key={name}>
                <div>{name}<small><code>{detail}</code></small></div>
                {ready ? <span><CircleCheck size={16} />{text('已配置', 'Configured')}</span>
                  : <span className="mc-warn"><CircleAlert size={16} />{text('未配置', 'Missing')}</span>}
              </div>
            ))}
          </section>
        </div>
      </main>
    </div>
  );
}
