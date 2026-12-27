import { loadFiles } from './cloud-workspace';
import type { CodexModelSettings } from '../../shared/codex-models';
import { useEffect, useState } from 'react';
import { zh } from '../lib/i18n';
import { onAuthStateChange } from '../services/auth-service';
import CodexFiles from '../local-tools/CodexFiles';
import { cloudPost } from '../services/cloud-codex';

type Account = { state: 'offline' } | { state: 'pending'; code: string } |
  { state: 'connected'; email: string; plan: string; settings: CodexModelSettings | null };
type Action = 'account' | 'login' | 'logout' | 'model';
const text = (cn: string, en: string) => zh ? cn : en;

function CloudWorkspace() {
  const [open, setOpen] = useState(false);
  return <section className="mc-panel mt-5">
    <h2>{text('云端工作目录', 'Cloud workspace')}</h2>
    <p>{text('只读浏览云端作品、共享知识库、音色标注和 Nova 工具。', 'Browse cloud files, shared knowledge, sample annotations and Nova tools in read-only mode.')}</p>
    <button className="px-3" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? text('收起目录', 'Hide files') : text('浏览工作目录', 'Browse files')}
    </button>
    {open && <CodexFiles inConsole cloud={loadFiles} />}
  </section>;
}

export function CodexAccount({ onCatalog }: { onCatalog?: (settings: CodexModelSettings | null) => void } = {}) {
  const [ownerEpoch, resetWorkspace] = useState(0);
  const [account, setAccount] = useState<Account>();
  const [action, setAction] = useState<Action | undefined>('account');
  const [choice, setChoice] = useState('');
  const [saved, setSaved] = useState(false);
  const settings = account?.state === 'connected' ? account.settings : null;
  useEffect(() => { onCatalog?.(settings); }, [onCatalog, settings]);
  const missing = settings?.selected && !settings.models.includes(settings.selected);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let owner: string | undefined;
    return onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (owner && owner !== session?.user.id)) {
        setAction(undefined);
        setAccount(undefined);
        resetWorkspace(n => n + 1);
        setChoice('');
        setSaved(false);
        setFailure('');
      }
      owner = session?.user.id;
    });
  }, []);
  useEffect(() => {
    if (!action) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function run(route: Action) {
      try {
        const res = await cloudPost(route, route === 'model' ? { model: choice } : {}, AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]));
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setFailure(res.status === 409 ? text('请在创作结束后重试。', 'Try again after composing finishes.')
            : route === 'model' ? text('模型未保存，请刷新可用模型后重试。', 'Model not saved. Refresh the list and try again.')
            : text('连接失败，请检查管理员权限和云端配置后重试。', 'Check administrator access and cloud configuration, then retry.'));
          setAction(undefined);
          return;
        }
        const next: Account = await res.json();
        if (controller.signal.aborted) return;
        setAccount(next);
        setChoice(next.state === 'connected' ? next.settings?.selected ?? '' : '');
        setSaved(route === 'model' && next.state === 'connected');
        setFailure('');
        if (next.state === 'pending') {
          timer = setTimeout(() => void run('account'), 5000);
        } else {
          setAction(undefined);
        }
      } catch {
        if (!controller.signal.aborted) {
          setFailure(text('请求失败，请重新检查连接。', 'Request failed. Check the connection again.'));
          setAction(undefined);
        }
      }
    }
    void run(action);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [action, choice]);

  const button = (route: Action, label: string) => (
    <button type="button" className="rounded-md border px-3 py-1.5 disabled:opacity-50"
      disabled={!!action && !(route === 'logout' && account?.state === 'pending' && action !== 'logout')}
      onClick={() => { setFailure(''); setAction(route); }}>{label}</button>
  );
  return (
    <><section className="mc-panel mt-5">
      <h2 className="font-semibold">{text('Codex · ChatGPT 账号', 'Codex · ChatGPT account')}</h2>
      <p className="mt-2 mb-6 text-xs text-neutral-500">{text(
        '使用你自己的 ChatGPT 订阅额度。登录凭据保存在专属 Vercel 沙箱中，拥有沙箱管理权限的人可能访问这些凭据。退出本站不会断开 ChatGPT。',
        'Uses your ChatGPT plan. Credentials stay in your dedicated Vercel sandbox and may be accessible to sandbox administrators. Signing out of this site does not disconnect ChatGPT.',
      )}</p>
      <div className="flex flex-wrap items-center gap-3" aria-live="polite">
        {account?.state === 'connected' ? <>
          <span>{account.email} · {account.plan}</span>
          {button('logout', text('断开 ChatGPT', 'Disconnect ChatGPT'))}
        </> : account?.state === 'pending' ? <>
          <a className="underline" href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer">
            {text('到 OpenAI 输入设备码', 'Enter your code at OpenAI')}
          </a>
          <code className="select-all font-bold tracking-wider">{account.code}</code>
          {button('logout', text('取消授权', 'Cancel sign-in'))}
        </> : account ? button('login', text('连接 ChatGPT', 'Connect ChatGPT'))
          : action ? text('正在检查 ChatGPT 连接…', 'Checking ChatGPT connection…')
          : button('account', text('重新检查连接', 'Retry connection'))}
        {action && account && account.state !== 'pending' && text('处理中…', 'Working…')}
        {failure && <span role="alert">{failure}</span>}
        {failure && account && account.state !== 'connected' && button('account', text('刷新', 'Refresh'))}
      </div>
      {account?.state === 'connected' && onCatalog && button('account', text('刷新模型', 'Refresh models'))}
      {account?.state === 'connected' && !onCatalog && (
        <div className="mt-6 border-t border-neutral-200 pt-6 dark:border-neutral-700">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex flex-wrap items-center gap-2 font-medium">
              {text('创作 Agent 模型', 'Session Agent model')}
              {settings && <select className="max-w-full rounded-md border bg-transparent px-2 py-1.5 font-normal"
                value={choice} disabled={!!action}
                onChange={event => { setChoice(event.target.value); setSaved(false); setFailure(''); }}>
                <option value="">{text('跟随 Codex 默认', 'Use Codex default')}{settings.defaultModel && ` (${settings.defaultModel})`}</option>
                {missing && <option disabled value={settings.selected}>{settings.selected} · {text('不可用', 'Unavailable')}</option>}
                {settings.models.map(model => <option key={model} value={model}>{model}</option>)}
              </select>}
            </label>
            {settings && <button type="button" disabled={!!action || choice === settings.selected}
              className="mc-primary px-3 py-1.5 disabled:opacity-40"
              onClick={() => { setSaved(false); setAction('model'); }}>
              {text('保存模型', 'Save model')}
            </button>}
            {button('account', text('刷新模型', 'Refresh models'))}
          </div>
          <p role="status" className="mt-2 text-xs text-neutral-500">
            {!settings ? text('未能获取模型列表，请刷新。', 'Could not load models. Try refreshing.')
              : missing ? text('已保存的模型不可用，请重新选择。', 'Saved model unavailable. Choose another.')
              : <>
                {saved && text('已保存。', 'Saved. ')}
                {text('当前设置为 ', 'Current setting is ')}
                <code>{settings.selected || settings.defaultModel || text('Codex 默认', 'Codex default')}</code>
                {text('。保存后从下一条消息起生效，包括已有作品的续写。', '. Changes apply from the next message, including existing pieces.')}
              </>}
          </p>
        </div>
      )}
    </section>
    <CloudWorkspace key={ownerEpoch} /></>
  );
}
