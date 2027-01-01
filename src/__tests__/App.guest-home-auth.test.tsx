// @vitest-environment happy-dom

import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session, SessionImportPayload } from '../hooks/useSessions';
import { setLanguagePreference } from '../lib/language-preferences';
import { t } from '../lib/i18n';
import { WELCOME_SEEN_KEY } from '../lib/welcome-modal';
import {
  ONBOARDING_ELIGIBLE_KEY,
  creationProgressKey,
  readCreationProgress,
  initialCreationProgress,
} from '../onboarding/first-creation-state';
import { FIRST_CREATION_CASE_ID, firstCreationContentHash } from '../onboarding/first-creation-case';
import type { GoogleOAuthErrorKey } from '../lib/google-oauth-return';

const mocks = vi.hoisted(() => {
  const initialSession: Session = {
    id: 'guest-initial',
    title: 'New Session',
    code: '',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  };

  const state = {
    isMobile: false,
    navDrawerOpen: false,
    setNavDrawerOpen: vi.fn((next: boolean | ((v: boolean) => boolean)) => {
      state.navDrawerOpen = typeof next === 'function' ? next(state.navDrawerOpen) : next;
    }),
    welcomeModalRenderCount: 0,
    accountModalRenderCount: 0,
    accountModalProps: null as Record<string, unknown> | null,
    sidebarProps: null as Record<string, unknown> | null,
    auth: {
      user: null as { id: string; email: string; name?: string | null } | null,
      configured: true,
      loading: true,
      recoveringPassword: false,
      oauthErrorKey: null as GoogleOAuthErrorKey | null,
      dismissOAuthError: vi.fn(() => {
        state.auth.oauthErrorKey = null;
      }),
    },
    strudel: {
      code: '',
      activeCode: '',
      play: vi.fn(async (code?: string) => {
        if (typeof code === 'string') {
          state.strudel.code = code;
          state.strudel.activeCode = code;
        }
        return true;
      }),
      pause: vi.fn(),
      stop: vi.fn(),
      setCode: vi.fn((code: string) => {
        state.strudel.code = code;
      }),
      getDisplayedCode: vi.fn(() => state.strudel.code),
      getCodeRangeRect: vi.fn(() => null),
      scrollCodeToBottomEased: vi.fn(),
      scrollCodePositionIntoViewEased: vi.fn(),
      setReadOnly: vi.fn(),
      setRoot: vi.fn(),
      update: vi.fn(),
      reinit: vi.fn(),
      isPlaying: false,
      isPaused: false,
      isStarting: false,
      isDirty: false,
      playbackMode: 'loop' as const,
      togglePlaybackMode: vi.fn(),
      getPlaybackPosition: vi.fn(() => 0),
      getTrackClock: vi.fn(() => ({ absoluteCycle: 0, cps: 0.5 })),
      seekPlayback: vi.fn(() => true),
      engineReady: true,
      engineStatus: 'ready' as const,
      accentColor: '#D9542B',
      error: '',
      exportState: { status: 'idle' as const, progress: 0 },
      exportAudio: vi.fn(),
      resetExportState: vi.fn(),
      setError: vi.fn(),
    },
    sessionList: [initialSession] as Session[],
    currentId: initialSession.id as string | null,
    sessionsLoading: false,
    sessionsPersistent: true,
    onSessionsMutated: null as (() => void) | null,
    cloudLibrary: {
      history: {
        items: [] as { id: string; title: string; updatedAt: number }[],
        nextCursor: null as string | null,
        initialStatus: 'ready' as const,
        moreStatus: 'idle' as const,
        initialError: null as Error | null,
        moreError: null as Error | null,
        retryInitial: vi.fn(),
        retryMore: vi.fn(),
      },
      favorites: {
        items: [] as { id: string; title: string; updatedAt: number; favoritedAt: number }[],
        nextCursor: null as string | null,
        initialStatus: 'ready' as const,
        moreStatus: 'idle' as const,
        initialError: null as Error | null,
        moreError: null as Error | null,
        retryInitial: vi.fn(),
        retryMore: vi.fn(),
      },
      details: new Map(),
      detailError: null,
      retryDetail: vi.fn(async () => undefined),
      loadHistory: vi.fn(async () => undefined),
      loadMoreHistory: vi.fn(async () => undefined),
      ensureFavorites: vi.fn(async () => undefined),
      loadMoreFavorites: vi.fn(async () => undefined),
      openSession: vi.fn(async () => undefined),
      readSession: vi.fn(),
      openFavorite: vi.fn(async () => undefined),
      favoriteSession: vi.fn(),
      unfavoriteSession: vi.fn(async () => undefined),
      removeSummary: vi.fn(),
      upsertHistorySummary: vi.fn(),
      historySearch: {
        query: '',
        setQuery: vi.fn(),
        active: false,
        collection: {
          items: [],
          nextCursor: null,
          initialStatus: 'idle' as const,
          moreStatus: 'idle' as const,
          initialError: null,
          moreError: null,
          retryInitial: vi.fn(),
          retryMore: vi.fn(),
        },
        loadMore: vi.fn(async () => undefined),
        invalidate: vi.fn(),
      },
      favoritesSearch: {
        query: '',
        setQuery: vi.fn(),
        active: false,
        collection: {
          items: [],
          nextCursor: null,
          initialStatus: 'idle' as const,
          moreStatus: 'idle' as const,
          initialError: null,
          moreError: null,
          retryInitial: vi.fn(),
          retryMore: vi.fn(),
        },
        loadMore: vi.fn(async () => undefined),
        invalidate: vi.fn(),
      },
      refreshSearches: vi.fn(),
    },
  };

  function makeSessionsApi() {
    const find = (id?: string | null) =>
      state.sessionList.find((s) => s.id === (id ?? state.currentId)) ?? null;

    return {
      isReadyForOwner: !state.sessionsLoading,
      isLoading: state.sessionsLoading,
      isPersistent: state.sessionsPersistent,
      sessions: state.sessionList,
      currentId: state.currentId,
      currentSession: find(state.currentId),
      currentDisplayTitle: find(state.currentId)?.title,
      liveRouterProgress: undefined,
      currentSyncStatus: 'synced' as const,
      currentManualSyncStatus: undefined,
      importSession: vi.fn(async (payload: SessionImportPayload, opts?: { activate?: boolean }) => {
        const id = payload.id ?? `imported-${state.sessionList.length + 1}`;
        const session: Session = {
          id,
          title: payload.title,
          code: payload.code,
          messages: [...payload.messages],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        const existingIdx = state.sessionList.findIndex((s) => s.id === id);
        if (existingIdx >= 0) state.sessionList = state.sessionList.map((s, idx) => (idx === existingIdx ? session : s));
        else state.sessionList = [session, ...state.sessionList];
        if (opts?.activate !== false) {
          state.currentId = id;
          state.strudel.code = session.code;
        }
        state.onSessionsMutated?.();
      }),
      addUserMessage: vi.fn((content: string, opts?: { sessionId?: string }) => {
        const target = find(opts?.sessionId);
        if (!target) return;
        target.messages = [...target.messages, { id: `u-${target.messages.length}`, role: 'user', content, timestamp: Date.now() }];
        state.onSessionsMutated?.();
      }),
      addProgress: vi.fn((_kind: string, content: string, opts?: { sessionId?: string }) => {
        const target = find(opts?.sessionId);
        if (!target) return;
        target.messages = [...target.messages, { id: `p-${target.messages.length}`, role: 'progress', content, timestamp: Date.now() }];
      }),
      updateLiveRouterProgress: vi.fn(),
      addAssistantMessage: vi.fn((content: string, code: string, sessionId?: string) => {
        const target = find(sessionId);
        if (!target) return;
        target.code = code;
        target.messages = [...target.messages, { id: `a-${target.messages.length}`, role: 'assistant', content, code, timestamp: Date.now() }];
        state.onSessionsMutated?.();
      }),
      setCurrentCode: vi.fn((code: string, sessionId?: string) => {
        const target = find(sessionId);
        if (!target) return;
        target.code = code;
        state.strudel.code = code;
        state.onSessionsMutated?.();
      }),
      setManualCode: vi.fn(async (code: string, sessionId?: string) => {
        const target = find(sessionId);
        if (target) target.code = code;
        state.strudel.code = code;
      }),
      flushLocalWrites: vi.fn(async () => undefined),
      checkpointSession: vi.fn(async () => undefined),
      flushCloudSaves: vi.fn(async () => undefined),
      clearSuggestions: vi.fn(),
      setSuggestions: vi.fn(),
      rollback: vi.fn(async () => undefined),
      holdsSnapshot: vi.fn(() => true),
      acceptCloudDetail: vi.fn(async (s: Session) => s),
      newSession: vi.fn(() => {
        const fresh: Session = {
          id: `new-${state.sessionList.length + 1}`,
          title: 'New Session',
          code: '',
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        state.sessionList = [fresh, ...state.sessionList];
        state.currentId = fresh.id;
        state.strudel.code = '';
        state.onSessionsMutated?.();
      }),
      switchTo: vi.fn((id: string) => {
        state.currentId = id;
        const target = find(id);
        if (target) state.strudel.code = target.code;
        state.onSessionsMutated?.();
      }),
      branchFromMessage: vi.fn(),
      truncateAndEdit: vi.fn(),
      truncate: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      renameSessionForFirstMessage: vi.fn(),
      setSessionFavorite: vi.fn(),
      importOddeNovaSession: vi.fn(),
      importOddeNovaBridgeSnapshot: vi.fn(),
      rebindOddeNovaBridgeSession: vi.fn(),
    };
  }

  return { state, makeSessionsApi };
});

vi.mock('@vercel/analytics/react', () => ({ Analytics: () => null }));
vi.mock('@vercel/speed-insights/react', () => ({ SpeedInsights: () => null }));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => mocks.state.auth,
}));

vi.mock('../hooks/useStrudel', () => ({
  useStrudel: () => mocks.state.strudel,
}));

vi.mock('../hooks/useSessions', () => ({
  useSessions: () => mocks.makeSessionsApi(),
  newMessageId: () => `msg-${Math.random()}`,
  makeGreetingMessage: () => ({
    id: `msg-${Math.random()}`,
    role: 'assistant',
    content: 'greeting',
    timestamp: 1,
    isGreeting: true,
  }),
}));

vi.mock('../hooks/useCloudSessionLibrary', () => ({
  useCloudSessionLibrary: () => mocks.state.cloudLibrary,
}));

vi.mock('../services/cloud-session-repository', () => ({
  deleteCloudSession: vi.fn(),
  saveCloudSession: vi.fn(),
  getCloudSession: vi.fn(),
}));

vi.mock('../hooks/useSuggestions', () => ({ useSuggestions: () => ({ suggestions: [], startersOnly: false }) }));
vi.mock('../hooks/useImportShare', () => ({ useImportShare: () => ({ status: 'idle' }) }));
vi.mock('../hooks/useOddeNovaImport', () => ({ useOddeNovaImport: () => ({ status: 'idle' }) }));
vi.mock('../hooks/useOddeNovaBridge', () => ({ useOddeNovaBridge: () => ({ status: 'idle' }) }));
vi.mock('../hooks/useReplay', () => ({ useReplay: () => ({ isReplaying: false, replayMessages: [], replayInputText: '', startReplay: vi.fn() }) }));
vi.mock('../hooks/useAgentRunner', () => ({ useAgentRunner: () => vi.fn() }));
vi.mock('../services/conversation-title', () => ({ generateConversationTitle: vi.fn() }));
vi.mock('../hooks/useVideoDemo', () => ({ useVideoDemo: () => ({ isVideoMode: false, videoDemoMsgs: null, videoConvScrollBottom: false, videoTitle: '' }) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.state.isMobile }));
vi.mock('../hooks/useLayout', () => ({
  VIZ_DIVIDER_HEIGHT: 6,
  useLayout: () => ({
    isMobile: mocks.state.isMobile,
    sidebarWidth: 360,
    sidebarCollapsed: false,
    vizHeight: 160,
    vizCollapsed: false,
    toggleVizCollapsed: vi.fn(),
    ensureEditorVisible: vi.fn(),
    isDragging: false,
    mainRef: { current: null },
    hDragHandlers: {},
    vDragHandlers: {},
    codeSheetOpen: false,
    setCodeSheetOpen: vi.fn(),
    navDrawerOpen: mocks.state.navDrawerOpen,
    setNavDrawerOpen: mocks.state.setNavDrawerOpen,
  }),
}));
vi.mock('../lib/session-storage', () => ({
  HUMMING_ASSET_STORE_NAME: 'assets',
  HUMMING_DRAFT_STORE_NAME: 'drafts',
  openDB: async () => undefined,
  getStorageDb: () => null,
  isSessionStoragePersistent: () => true,
  getAllSessions: vi.fn(async () => []),
  getSession: vi.fn(async () => undefined),
  putSession: vi.fn(async () => undefined),
  deleteSession: vi.fn(async () => undefined),
  normalizeGuestSessionForImport: vi.fn(async (session: Session) => session),
}));
vi.mock('../lib/soundfont-loader', () => ({ registerSoundfonts: vi.fn() }));
vi.mock('../services/llm-config', () => ({ hasApiKeyConfigured: () => true }));
vi.mock('../services/llm', () => ({ resetClient: vi.fn(), chatOnce: vi.fn() }));
vi.mock('../onboarding/onboarding-cloud', () => ({
  readCloudOnboardingSettled: vi.fn(async () => false),
  writeCloudOnboardingSettled: vi.fn(async () => undefined),
}));

vi.mock('../components/studio/CodePanel', () => ({
  default: (props: { code?: string }) => (
    <div data-onboarding-target="code" data-testid="code-panel">
      {props.code ?? ''}
    </div>
  ),
}));
vi.mock('../components/studio/StudioVisualizer', () => ({ default: () => null }));
vi.mock('../components/studio/VizPlaceholder', () => ({ default: () => null }));
vi.mock('../components/settings/SettingsSidebar', () => ({ default: () => null }));
vi.mock('../components/settings/AppearanceSettingsPanel', () => ({ default: () => null }));
vi.mock('../components/conversation/ConversationView', () => ({
  default: () => null,
  MarkdownText: ({ content }: { content: string }) => content,
  UserMessageBubble: ({ content }: { content: string }) => content,
  MessageHummingCards: () => null,
}));
vi.mock('../components/conversation/HistoryPanel', () => ({ default: () => null }));
vi.mock('../components/studio/TopActionBar', () => ({
  default: () => null,
  ShareButton: () => null,
  ExportPopover: () => null,
}));
vi.mock('../components/overlays/PersonaModal', () => ({ default: () => null }));
vi.mock('../components/overlays/OddeNovaImportNotice', () => ({ default: () => null }));
vi.mock('../components/overlays/OddeNovaBridgeNotice', () => ({ default: () => null }));

// Stateful composer stand-in that preserves its own draft text across parent
// re-renders, matching real ChatInput's lifecycle and presetLock send behavior.
function StatefulComposerStub(props: {
  presetLock?: { text: string; busy: boolean; onSend: () => void };
  onRequestSignIn?: () => void;
}) {
  const [draft, setDraft] = useState('');
  return (
    <div data-onboarding-target="composer">
      <textarea
        data-testid="composer-draft"
        value={props.presetLock ? props.presetLock.text : draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button
        type="button"
        data-testid="composer-send"
        disabled={props.presetLock?.busy}
        onClick={() => props.presetLock?.onSend()}
      >
        send
      </button>
      <button
        type="button"
        data-testid="composer-request-signin"
        onClick={() => props.onRequestSignIn?.()}
      >
        sign-in
      </button>
    </div>
  );
}

vi.mock('../components/conversation/ChatInput', () => ({
  default: (props: { presetLock?: { text: string; busy: boolean; onSend: () => void }; onRequestSignIn?: () => void }) => (
    <StatefulComposerStub presetLock={props.presetLock} onRequestSignIn={props.onRequestSignIn} />
  ),
}));

vi.mock('../components/conversation/Sidebar', () => ({
  default: (props: {
    presetLock?: { text: string; busy: boolean; onSend: () => void };
    onRequestSignIn?: () => void;
  } & Record<string, unknown>) => {
    mocks.state.sidebarProps = props;
    return <StatefulComposerStub presetLock={props.presetLock} onRequestSignIn={props.onRequestSignIn} />;
  },
}));

vi.mock('../components/overlays/WelcomeModal', () => ({
  default: () => {
    mocks.state.welcomeModalRenderCount += 1;
    return <div data-testid="welcome-modal" />;
  },
}));

vi.mock('../components/overlays/AccountModal', () => ({
  default: (props: { onClose: () => void; recoveringPassword?: boolean; oauthErrorKey?: string | null }) => {
    mocks.state.accountModalRenderCount += 1;
    mocks.state.accountModalProps = props;
    return (
      <div
        data-testid="account-modal"
        data-recovering={props.recoveringPassword ? 'true' : 'false'}
        data-oauth-error={props.oauthErrorKey ?? ''}
      >
        <button type="button" data-testid="close-account-modal" onClick={props.onClose}>
          close
        </button>
      </div>
    );
  },
}));

import App from '../App';
import ModelConsolePage from '../console/ModelConsolePage';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('Guest home entry and auth modal boundaries', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  const rerender = async () => {
    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });
  };

  const mountApp = async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await rerender();
  };

  const unmountApp = () => {
    if (root) act(() => root?.unmount());
    root = undefined;
    container?.remove();
    document.body.innerHTML = '';
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    setLanguagePreference('zh');
    window.history.replaceState({}, '', '/');

    mocks.state.isMobile = false;
    mocks.state.navDrawerOpen = false;
    mocks.state.welcomeModalRenderCount = 0;
    mocks.state.accountModalRenderCount = 0;
    mocks.state.accountModalProps = null;
    mocks.state.sidebarProps = null;
    mocks.state.auth.user = null;
    mocks.state.auth.configured = true;
    mocks.state.auth.loading = true;
    mocks.state.auth.recoveringPassword = false;
    mocks.state.auth.oauthErrorKey = null;
    mocks.state.strudel.code = '';
    mocks.state.strudel.activeCode = '';
    mocks.state.strudel.play.mockClear();
    mocks.state.strudel.stop.mockClear();
    mocks.state.strudel.setCode.mockClear();
    mocks.state.sessionList = [{
      id: 'guest-initial',
      title: 'New Session',
      code: '',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    }];
    mocks.state.currentId = 'guest-initial';
    mocks.state.sessionsLoading = false;
    mocks.state.sessionsPersistent = true;
    mocks.state.onSessionsMutated = () => {
      if (root) root.render(<App />);
    };
  });

  afterEach(() => {
    mocks.state.onSessionsMutated = null;
    vi.useRealTimers();
    unmountApp();
    vi.clearAllMocks();
  });

  it.each([false, true])(
    'never shows or flashes a login modal for a fresh guest on home (mobile=%s) across auth loading -> guest, and directly shows onboarding without autoplay',
    async (isMobile) => {
      mocks.state.isMobile = isMobile;
      await mountApp();

      // Phase 1: initial paint while auth is still resolving
      expect(mocks.state.welcomeModalRenderCount).toBe(0);
      expect(mocks.state.accountModalRenderCount).toBe(0);
      expect(container.querySelector('[data-testid="welcome-modal"]')).toBeNull();
      expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

      // Phase 2: auth resolves asynchronously as guest
      mocks.state.auth.loading = false;
      await rerender();

      expect(mocks.state.welcomeModalRenderCount).toBe(0);
      expect(mocks.state.accountModalRenderCount).toBe(0);
      expect(container.querySelector('[data-testid="welcome-modal"]')).toBeNull();
      expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

      // Four-step onboarding invitation appears directly, with no automatic playback
      expect(container.textContent).toContain(t('onboardingInviteTitle'));
      expect(mocks.state.strudel.play).not.toHaveBeenCalled();
      expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBe('1');
      expect(localStorage.getItem(ONBOARDING_ELIGIBLE_KEY)).toBe('1');
    },
  );

  it('never shows a login modal when opening /?agent=codex or returning to / via "回到首页"', async () => {
    // 1) Direct entry with ?agent=codex
    window.history.replaceState({}, '', '/?agent=codex');
    await mountApp();
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);

    mocks.state.auth.loading = false;
    await rerender();

    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
    expect(container.textContent).toContain(t('onboardingInviteTitle'));
    unmountApp();

    // 2) Fresh browser hitting an error page carrying a "回到首页" link back to /
    localStorage.clear();
    mocks.state.auth.loading = true;
    const errorHost = document.createElement('div');
    document.body.appendChild(errorHost);
    const errorRoot = createRoot(errorHost);
    await act(async () => {
      errorRoot.render(<ModelConsolePage />);
      await Promise.resolve();
    });
    const homeLink = [...errorHost.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/');
    expect(homeLink).toBeTruthy();
    act(() => errorRoot.unmount());
    errorHost.remove();

    // Clicking "回到首页" navigates to /
    window.history.replaceState({}, '', homeLink!.getAttribute('href')!);
    await mountApp();
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);

    mocks.state.auth.loading = false;
    await rerender();

    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
    expect(container.textContent).toContain(t('onboardingInviteTitle'));
  });

  it('does not show a login modal when skipping onboarding, and does not re-show onboarding or login modal after refresh', async () => {
    mocks.state.auth.loading = false;
    await mountApp();

    expect(container.textContent).toContain(t('onboardingInviteTitle'));
    const skipBtn = [...container.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === t('onboardingLater'),
    );
    expect(skipBtn).toBeTruthy();

    await act(async () => {
      skipBtn!.click();
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain(t('onboardingInviteTitle'));
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
    const saved = readCreationProgress('guest', initialCreationProgress(FIRST_CREATION_CASE_ID, firstCreationContentHash('zh')));
    expect(saved.status).toBe('skipped');

    // Simulate page refresh
    unmountApp();
    mocks.state.auth.loading = true;
    await mountApp();
    mocks.state.auth.loading = false;
    await rerender();

    expect(container.textContent).not.toContain(t('onboardingInviteTitle'));
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
  });

  it('does not show a login modal on onboarding completion, and stays quiet after refresh', async () => {
    vi.useFakeTimers();
    mocks.state.auth.loading = false;
    await mountApp();

    // Start onboarding
    const startBtn = [...container.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === t('onboardingStart'),
    );
    expect(startBtn).toBeTruthy();
    await act(async () => {
      startBtn!.click();
      await Promise.resolve();
    });

    // Complete all 4 turns
    for (let turn = 1; turn <= 4; turn++) {
      const sendBtn = container.querySelector<HTMLButtonElement>('[data-testid="composer-send"]');
      expect(sendBtn).toBeTruthy();
      await act(async () => {
        sendBtn!.click();
        await vi.advanceTimersByTimeAsync(15_000);
      });
      if (turn < 4) {
        const nextBtn = [...container.querySelectorAll('button')].find(
          (btn) => btn.textContent?.trim() === t('onboardingNext'),
        );
        expect(nextBtn).toBeTruthy();
        await act(async () => {
          nextBtn!.click();
          await Promise.resolve();
        });
      }
    }

    // Done card shown, zero login modals
    expect(container.textContent).toContain(t('firstCreationDoneTitle'));
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);

    const keepBtn = [...container.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === t('onboardingKeepEditing'),
    );
    expect(keepBtn).toBeTruthy();
    await act(async () => {
      keepBtn!.click();
      await Promise.resolve();
    });

    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
    const saved = readCreationProgress('guest', initialCreationProgress(FIRST_CREATION_CASE_ID, firstCreationContentHash('zh')));
    expect(saved.status).toBe('completed');

    // Simulate page refresh
    unmountApp();
    mocks.state.auth.loading = true;
    await mountApp();
    mocks.state.auth.loading = false;
    await rerender();

    expect(container.textContent).not.toContain(t('onboardingInviteTitle'));
    expect(container.textContent).not.toContain(t('firstCreationDoneTitle'));
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
  });

  it('preserves pre-onboarding returning guest behavior: neither onboarding nor login modal auto-opens', async () => {
    localStorage.setItem(WELCOME_SEEN_KEY, '1');
    mocks.state.auth.loading = false;
    await mountApp();

    expect(container.textContent).not.toContain(t('onboardingInviteTitle'));
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
  });

  it('preserves onboarding step and current piece when actively opening login mid-tour and cancelling', async () => {
    vi.useFakeTimers();
    mocks.state.auth.loading = false;
    await mountApp();

    // Start onboarding and deliver turn 1 -> lands on explain-1 with code in studio
    const startBtn = [...container.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === t('onboardingStart'),
    );
    await act(async () => {
      startBtn!.click();
      await Promise.resolve();
    });
    const sendBtn = container.querySelector<HTMLButtonElement>('[data-testid="composer-send"]');
    await act(async () => {
      sendBtn!.click();
      await vi.advanceTimersByTimeAsync(15_000);
    });

    const codeAfterTurn1 = mocks.state.strudel.code;
    expect(codeAfterTurn1.length).toBeGreaterThan(0);
    expect(container.textContent).toContain(t('firstCreationExplain1Title'));

    // Actively open login modal mid-tour
    const accountBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navAccount')}"]`);
    expect(accountBtn).toBeTruthy();
    await act(async () => {
      accountBtn!.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();
    expect(mocks.state.accountModalRenderCount).toBe(1);

    // Cancel login (close modal)
    const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="close-account-modal"]');
    expect(closeBtn).toBeTruthy();
    await act(async () => {
      closeBtn!.click();
      await Promise.resolve();
    });

    // Returns to exact same tour step and piece without re-opening login modal
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();
    expect(container.textContent).toContain(t('firstCreationExplain1Title'));
    expect(container.querySelector('[data-testid="code-panel"]')?.textContent).toBe(codeAfterTurn1);
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(1);
  });

  it('preserves composer draft and current piece when actively opening login during free creation and cancelling', async () => {
    // Returning guest in free creation with an active piece
    localStorage.setItem(WELCOME_SEEN_KEY, '1');
    localStorage.setItem(ONBOARDING_ELIGIBLE_KEY, '1');
    localStorage.setItem(
      creationProgressKey('guest'),
      JSON.stringify({
        ...initialCreationProgress(FIRST_CREATION_CASE_ID, firstCreationContentHash('zh')),
        status: 'skipped',
      }),
    );
    mocks.state.sessionList[0].code = 's("bd sd hh*4")';
    mocks.state.strudel.code = 's("bd sd hh*4")';
    mocks.state.auth.loading = false;
    await mountApp();

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="composer-draft"]');
    expect(textarea).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, '加一段温暖的电钢琴和弦');
      textarea!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(textarea!.value).toBe('加一段温暖的电钢琴和弦');

    // Open login via explicit account button
    const accountBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navAccount')}"]`);
    await act(async () => {
      accountBtn!.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();

    // Cancel login
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="close-account-modal"]')?.click();
      await Promise.resolve();
    });

    // Draft and piece remain intact; login modal does not re-open
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();
    expect(container.querySelector<HTMLTextAreaElement>('[data-testid="composer-draft"]')?.value).toBe('加一段温暖的电钢琴和弦');
    expect(container.querySelector('[data-testid="code-panel"]')?.textContent).toBe('s("bd sd hh*4")');
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(1);
  });

  it('keeps explicit login triggers, account-required gates, auth callbacks, and signed-in flow working', async () => {
    localStorage.setItem(WELCOME_SEEN_KEY, '1');
    mocks.state.auth.loading = false;
    await mountApp();

    // 1) Account-required feature (Favorites) opens AccountModal for guest
    const favBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navFavorites')}"]`);
    await act(async () => {
      favBtn?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="close-account-modal"]')?.click();
      await Promise.resolve();
    });
    expect(mocks.state.auth.dismissOAuthError).toHaveBeenCalled();
    await rerender();
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

    // 2) Composer sign-in request (image upload prompt) opens AccountModal
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="composer-request-signin"]')?.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="close-account-modal"]')?.click();
      await Promise.resolve();
    });

    // 3) Explicit password recovery callback opens AccountModal in recovery mode
    mocks.state.auth.recoveringPassword = true;
    await rerender();
    expect(container.querySelector('[data-testid="account-modal"]')?.getAttribute('data-recovering')).toBe('true');

    mocks.state.auth.recoveringPassword = false;
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="close-account-modal"]')?.click();
      await Promise.resolve();
    });
    expect(mocks.state.auth.dismissOAuthError).toHaveBeenCalled();
    await rerender();
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

    // 4) Explicit Google OAuth return error opens AccountModal with error key
    mocks.state.auth.oauthErrorKey = 'authErrorGoogleCancelled';
    await rerender();
    expect(container.querySelector('[data-testid="account-modal"]')?.getAttribute('data-oauth-error')).toBe('authErrorGoogleCancelled');

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="close-account-modal"]')?.click();
      await Promise.resolve();
    });
    expect(mocks.state.auth.dismissOAuthError).toHaveBeenCalled();
    await rerender();
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

    // 5) Signed-in user enters workspace normally without any login modal
    unmountApp();
    mocks.state.welcomeModalRenderCount = 0;
    mocks.state.accountModalRenderCount = 0;
    mocks.state.auth.user = { id: 'user-42', email: 'creator@example.com', name: 'Creator' };
    mocks.state.auth.loading = false;
    await mountApp();

    expect(container.querySelector('[data-testid="welcome-modal"]')).toBeNull();
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();
    expect(mocks.state.welcomeModalRenderCount).toBe(0);
    expect(mocks.state.accountModalRenderCount).toBe(0);
    expect(container.querySelector('[data-testid="code-panel"]')).not.toBeNull();
  });
});
