// The model console (/console): which model each role of the official
// experience uses in this deployment, and the limits on OpenRouter calls.
// A model is tested live from the server before it can be saved; a save takes
// effect within about 30 seconds, with no redeploy.

import { Fragment, useEffect, useState } from 'react';
import { zh } from '../lib/i18n';
import { consoleApi, ConsoleError, type ConsoleRole, type ConsoleState, type ProbeResult, type SettingSource } from './console-api';

const text = (zhText: string, en: string) => (zh ? zhText : en);

const ROLE_INFO: Record<ConsoleRole, { name: string; note: string }> = {
  session: { name: text('Session（作曲）', 'Session (composing)'), note: text('写谱、编曲、改代码，决定作曲质量', 'Writes the score and the code; sets the music\'s quality') },
  router: { name: 'Router', note: text('理解用户、回复、读资料；每句话都经过它，宜快', 'Reads each message, replies, gathers material; keep it fast') },
  samples: { name: text('选音色', 'Sample search'), note: text('从采样库里挑音色', 'Picks sounds from the sample library') },
  image: { name: text('用户识图', 'User image analysis'), note: text('读取用户上传的图片', 'Reads uploaded images') },
  score: { name: text('乐谱转写', 'Score transcription'), note: text('逐小节读取谱图', 'Transcribes score images measure by measure') },
  humming: { name: text('哼唱转音符', 'Humming transcription'), note: text('根据波形测量估计音高和时值', 'Estimates pitches and durations from waveform measurements') },
};
const ROLE_ORDER: ConsoleRole[] = ['session', 'router', 'samples', 'humming', 'image', 'score'];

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

function HummingAudioRow({ audio }: { audio: ConsoleState['hummingAudio'] }) {
  return (
    <div className="border-b border-neutral-200 py-4 dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{text('哼唱风格识别', 'Humming style analysis')}</span>
        <span className="text-xs text-neutral-500">{text('直接听录音，提取旋律风格', 'Listens to the recording to describe the melody style')}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
        <code>{audio.model}</code>
        <Badge>{text('百炼直连', 'Alibaba Cloud direct')}</Badge>
        <Badge tone={audio.configured ? 'good' : 'warn'}>
          {audio.configured ? text('音频服务已配置', 'Audio service configured') : text('音频服务未配置', 'Audio service unconfigured')}
        </Badge>
      </div>
    </div>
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
  const [model, setModel] = useState(entry.source === 'console' ? entry.model ?? DEFAULT_CHOICE : DEFAULT_CHOICE);
  const [providers, setProviders] = useState(entry.source === 'console' ? entry.providers.join(', ') : '');
  const [probe, setProbe] = useState<{ key: string; result: ProbeResult }>();
  const [busy, setBusy] = useState<'test' | 'save'>();
  const [error, setError] = useState<string>();

  const providerList = providers.split(',').map(item => item.trim()).filter(Boolean);
  const key = `${model}|${providerList.join(',')}`;
  const viaOpenRouter = model.startsWith('openrouter:');
  const tested = probe?.key === key && probe.result.ok;
  const savedAlready = entry.source === 'console' ? key === `${entry.model}|${entry.providers.join(',')}` : model === DEFAULT_CHOICE;

  const run = async (kind: 'test' | 'save') => {
    setBusy(kind);
    setError(undefined);
    try {
      if (kind === 'test') setProbe({ key, result: await consoleApi.test(entry.role, model, viaOpenRouter ? providerList : []) });
      else onSaved(await consoleApi.setModel(entry.role, model || null, viaOpenRouter ? providerList : []));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="border-b border-neutral-200 py-4 last:border-0 dark:border-neutral-800">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{ROLE_INFO[entry.role].name}</span>
        <span className="text-xs text-neutral-500">{ROLE_INFO[entry.role].note}</span>
      </div>
      <div className="mt-1 text-sm">
        {text('当前', 'Now')}: <code>{entry.model ?? text('DeepSeek（前端发来的模型）', 'DeepSeek (as the client sends)')}</code>
        {entry.providers.length > 0 && <> · {text('上游', 'upstreams')} <code>{entry.providers.join(', ')}</code></>}
        {' '}<Badge>{SOURCE[entry.source]}</Badge>
        {entry.changed && <span className="ml-2 text-xs text-neutral-500">{new Date(entry.changed.at).toLocaleString()}</span>}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select
          className="rounded border border-neutral-300 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
          value={model}
          onChange={event => setModel(event.target.value)}
        >
          <option value={DEFAULT_CHOICE}>{text('不在控制台设置（用环境变量或默认）', 'Not set here (environment or default)')}</option>
          {choices.map(choice => (
            <option key={choice.model} value={choice.model}>{choice.label}{choice.note ? ` — ${choice.note}` : ''}</option>
          ))}
        </select>
        {viaOpenRouter && (
          <input
            className="w-48 rounded border border-neutral-300 bg-transparent px-2 py-1 text-sm dark:border-neutral-700"
            placeholder={text('上游（可选，逗号分隔）', 'Upstreams (optional, comma-separated)')}
            value={providers}
            onChange={event => setProviders(event.target.value)}
          />
        )}
        {model !== DEFAULT_CHOICE && (
          <button
            className="rounded border border-neutral-300 px-3 py-1 text-sm disabled:opacity-50 dark:border-neutral-700"
            disabled={Boolean(busy)}
            onClick={() => void run('test')}
          >{busy === 'test' ? text('测试中…（约 1 分钟）', 'Testing… (about a minute)') : text('测试', 'Test')}</button>
        )}
        <button
          className="rounded bg-neutral-900 px-3 py-1 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
          disabled={!canSave || Boolean(busy) || savedAlready || (model !== DEFAULT_CHOICE && !tested)}
          title={model !== DEFAULT_CHOICE && !tested ? text('先测试通过才能保存', 'Pass the test before saving') : undefined}
          onClick={() => void run('save')}
        >{busy === 'save' ? text('保存中…', 'Saving…') : model === DEFAULT_CHOICE ? text('清除设置', 'Clear') : text('保存', 'Save')}</button>
      </div>
      {error && <div className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</div>}
      {probe?.key === key && <ProbeView result={probe.result} />}
    </div>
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
      <input className="w-32 rounded border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-700" inputMode="numeric" value={value} onChange={event => set(event.target.value)} placeholder={String(now)} />
      <span className="text-xs text-neutral-500">{text('当前', 'now')} {now} <Badge>{SOURCE[source]}</Badge></span>
    </label>
  );

  return (
    <section className="mt-8">
      <h2 className="text-base font-semibold">{text('OpenRouter 调用上限', 'OpenRouter limits')}</h2>
      <p className="mt-1 text-xs text-neutral-500">
        {text('每日额度用完后，文本任务改用 DeepSeek，视觉任务暂停到次日。留空则用环境变量或默认值。',
          'At the daily limit, text calls use DeepSeek and vision calls pause until the next day. Leave blank for the environment or default.')}
      </p>
      <div className="mt-3 space-y-2">
        {field(text('每位用户每天的调用次数', 'Calls per user per day'), daily, setDaily, state.limits.dailyRequests, state.limits.dailyRequestsSource)}
        {field(text('单次调用的输出 token 上限', 'Output tokens per call'), tokens, setTokens, state.limits.maxTokens, state.limits.maxTokensSource)}
      </div>
      <button
        className="mt-3 rounded bg-neutral-900 px-3 py-1 text-sm text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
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
    const roles = ROLE_ORDER.flatMap(role => state.roles.filter(entry => entry.role === role));
    body = (
      <>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {text('环境', 'Environment')}: <Badge tone={state.environment === 'production' ? 'bad' : 'warn'}>{state.environment}</Badge>
          <Badge>{state.environmentGroup === 'production' ? text('生产配置', 'Production group') : text('非生产配置', 'Nonproduction group')}</Badge>
          {!state.officialVisionConfigured && <Badge tone="warn">{text('官方视觉备用未配置', 'Official vision fallback unavailable')}</Badge>}
          {!state.storeConfigured && <Badge tone="bad">{text('未配置 SUPABASE_SERVICE_ROLE_KEY，无法保存', 'SUPABASE_SERVICE_ROLE_KEY missing: cannot save')}</Badge>}
          {!state.openRouterConfigured && <Badge tone="warn">{text('未配置 OPENROUTER_API_KEY', 'OPENROUTER_API_KEY missing')}</Badge>}
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          {text('选好模型先点“测试”，测试从服务器发出，通过后才能保存。保存后约 30 秒内生效，不用重新部署。走 OpenRouter 的角色只对已登录用户开放。联网搜索固定用 DeepSeek，不在这里设置。',
            'Test a model before saving it; the test runs from the server. A save takes effect within about 30 seconds, with no redeploy. Roles on OpenRouter serve signed-in users only. Web search always uses DeepSeek.')}
        </p>
        <section className="mt-4">
          {roles.map(entry => (
            <Fragment key={`${entry.role}:${entry.fallback}:${entry.source}:${entry.model}`}>
              {entry.role === 'humming' && <HummingAudioRow audio={state.hummingAudio} />}
              {entry.fallback ? (
                <div className="border-b border-neutral-200 py-4 last:border-0 dark:border-neutral-800">
                  <div className="font-medium">{ROLE_INFO[entry.role].name}{text(' · 官方备用', ' · Official fallback')}</div>
                  <code className="mt-1 block text-sm">{entry.model}</code>
                </div>
              ) : (
                <RoleRow entry={entry} choices={entry.role === 'image' || entry.role === 'score' ? state.visionChoices : state.choices} canSave={state.storeConfigured} onSaved={setState} />
              )}
            </Fragment>
          ))}
        </section>
        <LimitsForm key={JSON.stringify(state.limits)} state={state} canSave={state.storeConfigured} onSaved={setState} />
      </>
    );
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 text-neutral-900 dark:text-neutral-100">
      <h1 className="text-xl font-semibold">{text('模型控制台', 'Model console')}</h1>
      <div className="mt-4">{body}</div>
    </main>
  );
}
