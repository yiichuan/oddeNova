import './index.css'
import { CODEX_ENVIRONMENT_PATH, isAgentWorkflowPath, isConsolePath, isConversationPreviewPath, isLoopbackHost, isLearnPath, isLocalToolsPath, isPromptComparePath, isPromptEditorPath, isSampleLibraryPath } from './lib/routes';
import { loadEditorPreferences } from './lib/editor-preferences';
import { loadAppearancePreferences } from './lib/appearance-preferences';
import { initPersonaCache } from './lib/persona-storage';
import { analyticsError } from './lib/analytics-context';
import { emitTelemetry } from './lib/telemetry';
import { installAppErrorTelemetry } from './lib/app-error-telemetry';
import { initializeAnalytics } from './lib/analytics';
import { cloudCodex, isCodexMode } from './lib/codex-mode';
import { subscribeLanguage, zh } from './lib/language-preferences';
import { consumeOddeNovaBridgeBootstrapHash } from './lib/oddenova-bridge';
import { mountEntryRoot, entryLoadingView, entryErrorView } from './lib/entry-view';

// Restore user preferences before rendering to avoid layout shift. Appearance
// goes first: it paints the app theme the editor falls back to when the user
// has never picked an editor theme of their own.
loadAppearancePreferences()
loadEditorPreferences()
const unsubscribeLanguage = subscribeLanguage();
if (import.meta.hot) import.meta.hot.dispose(unsubscribeLanguage);
consumeOddeNovaBridgeBootstrapHash()
const localCodexEnvironment = import.meta.env.DEV && isLoopbackHost(window.location.hostname)
  && [CODEX_ENVIRONMENT_PATH, CODEX_ENVIRONMENT_PATH + '/'].includes(window.location.pathname);
const localAgentWorkflow = import.meta.env.DEV && isAgentWorkflowPath() && isLoopbackHost(window.location.hostname);
const localConversationPreview = import.meta.env.DEV && isConversationPreviewPath() && isLoopbackHost(window.location.hostname);
const localPromptEditor = import.meta.env.DEV && isPromptEditorPath() && isLoopbackHost(window.location.hostname);
const modelConsole = isConsolePath();
if (!localCodexEnvironment && !localAgentWorkflow && !localConversationPreview && !localPromptEditor && !modelConsole) {
  initializeAnalytics(zh ? 'zh-CN' : 'en');
  installAppErrorTelemetry();
}

if (modelConsole) {
  // The administrators' model console: no audio, sessions or analytics.
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void import('./console/ModelConsolePage')
    .then(module => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (localCodexEnvironment) {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void import('./local-tools/CodexEnvironmentPage')
    .then(module => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (localConversationPreview) {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void import('./local-tools/ConversationPreviewPage')
    .then(module => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (localAgentWorkflow) {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void Promise.all([
    import('./local-tools/AgentWorkflowPage'),
    initPersonaCache().catch(() => undefined),
  ]).then(([module]) => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (localPromptEditor) {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void import('./local-tools/PromptEditorPage')
    .then(module => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (import.meta.env.DEV && (isLocalToolsPath() || isPromptComparePath())) {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void import('./local-tools/LocalToolsPage')
    .then(module => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (import.meta.env.DEV && isSampleLibraryPath()) {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  void import('./sample-library/SampleLibraryPage')
    .then(module => root.render(<module.default />))
    .catch(error => root.render(entryErrorView(error)));
} else if (isLearnPath()) {
  // Standalone docs page — skip audio/session bootstrap entirely.
  const root = mountEntryRoot();
  void import('./learn/LearnPage')
    .then((module) => {
      root.render(<module.default />)
    })
    .catch((error) => {
      emitTelemetry('feature_load_finished', { feature: 'learn', source: 'initial', outcome: 'failed', ...analyticsError(error) }, { page: 'learn' });
      console.error('[entry] failed to load the tutorial.', error);
      root.render(entryErrorView(error));
    })
} else {
  const root = mountEntryRoot();
  root.render(entryLoadingView());
  // The App chunk download and persona (IndexedDB) initialisation run side by
  // side — neither waits on the slowest — while the render itself still waits
  // for both, keeping the persona-ready-before-first-render contract.
  // initPersonaCache is settled into a status instead of awaited raw: the old
  // .finally contract renders the app even when persona init fails.
  const appReady = import('./App');
  const personaReady = initPersonaCache().catch((error) => {
    console.error('[entry] persona initialisation failed; continuing with defaults.', error);
    return undefined as unknown as void;
  });
  const access = cloudCodex && isCodexMode()
    ? import('./services/cloud-codex').then(async ({ cloudPost }) =>
        (await cloudPost('access', {}, AbortSignal.timeout(15000))).ok).catch(() => false)
    : true;
  void Promise.all([personaReady, appReady, access])
    .then(([, appModule, allowed]) => {
      if (!allowed) {
        root.render(<main className="p-8">
          {zh ? '请先使用管理员账号登录，并检查云端 Codex Agent 是否已启用。' : 'Sign in as an administrator and check that the cloud Codex Agent is enabled.'}
          {' '}<a className="underline" href="/">{zh ? '回到首页' : 'Home'}</a>
        </main>);
        return;
      }
      root.render(<appModule.default />)
    })
    .catch((error) => {
      emitTelemetry('feature_load_finished', { feature: 'studio', source: 'initial', outcome: 'failed', ...analyticsError(error) });
      console.error('[entry] failed to mount the app.', error);
      root.render(entryErrorView(error));
    });
}
