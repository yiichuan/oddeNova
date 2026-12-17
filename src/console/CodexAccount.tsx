import { useEffect, useState } from 'react';
import { zh } from '../lib/i18n';
import { onAuthStateChange } from '../services/auth-service';
import { cloudPost } from '../services/cloud-codex';

type Account = { state: 'offline' } | { state: 'pending'; code: string } |
  { state: 'connected'; email: string; plan: string };
type Action = 'account' | 'login' | 'logout';
const text = (cn: string, en: string) => zh ? cn : en;

export function CodexAccount() {
  const [account, setAccount] = useState<Account>();
  const [action, setAction] = useState<Action>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let owner: string | undefined;
    return onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (owner && owner !== session?.user.id)) {
        setAction(undefined);
        setAccount(undefined);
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
        const res = await cloudPost(route, {}, AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]));
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setFailure(res.status === 409 ? text('创作结束后再切换账号。', 'Finish composing before switching accounts.')
            : text('连接失败，请检查管理员权限和云端配置后重试。', 'Check administrator access and cloud configuration, then retry.'));
          setAction(undefined);
          return;
        }
        const next: Account = await res.json();
        if (controller.signal.aborted) return;
        setAccount(next);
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
  }, [action]);

  const button = (route: Action, label: string) => (
    <button type="button" className="rounded-md border px-3 py-1.5 disabled:opacity-50"
      disabled={!!action && (route !== 'logout' || action === 'logout')}
      onClick={() => setAction(route)}>{label}</button>
  );
  return (
    <section className="mt-5 rounded-xl border border-neutral-300 p-4 text-sm dark:border-neutral-700">
      <h2 className="font-semibold">{text('云端 Codex', 'Cloud Codex')}</h2>
      <p className="my-2 text-xs text-neutral-500">{text(
        '使用你自己的 ChatGPT 订阅额度。登录凭据保存在专属 Vercel 沙箱中，拥有沙箱管理权限的人可能访问这些凭据。退出本站不会断开 ChatGPT。',
        'Uses your ChatGPT plan. Credentials stay in your dedicated Vercel sandbox and may be accessible to sandbox administrators. Signing out of this site does not disconnect ChatGPT.',
      )}</p>
      <div className="flex flex-wrap items-center gap-3" aria-live="polite">
        {account?.state === 'connected' ? <>
          <span>{account.email} · {account.plan}</span>
          <a href="/?agent=codex" className="underline">{text('进入创作', 'Open studio')}</a>
          {button('logout', text('断开 ChatGPT', 'Disconnect ChatGPT'))}
        </> : account?.state === 'pending' ? <>
          <a className="underline" href="https://auth.openai.com/codex/device" target="_blank" rel="noreferrer">
            {text('到 OpenAI 输入设备码', 'Enter your code at OpenAI')}
          </a>
          <code className="select-all font-bold tracking-wider">{account.code}</code>
          {button('logout', text('取消授权', 'Cancel sign-in'))}
        </> : account ? button('login', text('连接 ChatGPT', 'Connect ChatGPT'))
          : button('account', text('检查连接', 'Check connection'))}
        {action && account?.state !== 'pending' && text('处理中…', 'Working…')}
        {failure && <span role="alert">{failure}</span>}
        {failure && account && button('account', text('刷新', 'Refresh'))}
      </div>
    </section>
  );
}
