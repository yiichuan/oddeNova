import './index.css'
import { isAgentWorkflowPath, isConsolePath, isConversationPreviewPath, isLoopbackHost, isLearnPath, isLocalToolsPath, isPromptComparePath, isPromptEditorPath, isSampleLibraryPath } from './lib/routes';
import { loadEditorPreferences } from './lib/editor-preferences';
import { loadAppearancePreferences } from './lib/appearance-preferences';
import { initPersonaCache } from './lib/persona-storage';
import { getStorageOpenIssue } from './lib/session-storage';
import { analyticsError } from './lib/analytics-context';
import { emitTelemetry } from './lib/telemetry';
import { installAppErrorTelemetry } from './lib/app-error-telemetry';
import { initializeAnalytics } from './lib/analytics';
import { subscribeLanguage, zh } from './lib/language-preferences';
import { consumeOddeNovaBridgeBootstrapHash } from './lib/oddenova-bridge';
import { mountEntryRoot, entryLoadingView, entryErrorView, storageRecoveryView } from './lib/entry-view';

// Restore user preferences before rendering to avoid layout shift. Appearance
// goes first: it paints the app theme the editor falls back to when the user
// has never picked an editor theme of their own.
loadAppearancePreferences()
loadEditorPreferences()
const unsubscribeLanguage = subscribeLanguage();
if (import.meta.hot) import.meta.hot.dispose(unsubscribeLanguage);
consumeOddeNovaBridgeBootstrapHash()
const localAgentWorkflow = import.meta.env.DEV && isAgentWorkflowPath() && isLoopbackHost(window.location.hostname);
const localConversationPreview = import.meta.env.DEV && isConversationPreviewPath() && isLoopbackHost(window.location.hostname);
const localPromptEditor = import.meta.env.DEV && isPromptEditorPath() && isLoopbackHost(window.location.hostname);
const modelConsole = isConsolePath();
if (!localAgentWorkflow && !localConversationPreview && !localPromptEditor && !modelConsole) {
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
  void Promise.all([personaReady, appReady])
    .then(([, appModule]) => {
      const issue = getStorageOpenIssue();
      const renderApp = () => root.render(<appModule.default />);
      if (issue) root.render(storageRecoveryView(issue, renderApp));
      else renderApp();
    })
    .catch((error) => {
      emitTelemetry('feature_load_finished', { feature: 'studio', source: 'initial', outcome: 'failed', ...analyticsError(error) });
      console.error('[entry] failed to mount the app.', error);
      root.render(entryErrorView(error));
    });
}
