// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FavoriteSummary, SessionSummary } from '../../shared/session-api';
import type { Session } from '../hooks/useSessions';
import type { FavoriteConversation } from '../lib/favorite-conversations';
import { setLanguagePreference } from '../lib/language-preferences';
import { t } from '../lib/i18n';
import * as codexMode from '../lib/codex-mode';
import * as rollback from '../services/codex-rollback';
import { hummingRecording } from '../lib/__tests__/fixtures/humming';
import { DRAFT_SEGMENT_ID } from '../lib/draft-diff';
import { LEAVING_MS, REPORT_LINGER_MS } from '../components/overlays/FavoriteActionDialog';
import { resetDeviceTiltStateForTests } from '../components/featured/featured-device-tilt';

const mocks = vi.hoisted(() => ({
  getAllSessions: vi.fn(),
  generateConversationTitle: vi.fn(),
  deleteSession: vi.fn(async () => undefined),
  importSession: vi.fn(async () => undefined),
  strudel: {
    code: '',
    play: vi.fn(async () => true),
    pause: vi.fn(),
    stop: vi.fn(),
    setCode: vi.fn(),
    getDisplayedCode: vi.fn(() => ''),
    setReadOnly: vi.fn(),
    setRoot: vi.fn(),
    isPlaying: false,
    playbackMode: 'loop',
    togglePlaybackMode: vi.fn(),
    engineReady: true,
    engineStatus: 'ready',
    error: '',
    exportState: { status: 'idle', progress: 0 },
    exportAudio: vi.fn(),
    resetExportState: vi.fn(),
    setError: vi.fn(),
  },
  session: {
    id: 's-1',
    title: 'Session',
    code: 's("bd")',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
  } as Session,
  sessions: {
    isReadyForOwner: true,
    isLoading: false,
    isPersistent: true,
    sessions: [] as Session[],
    currentId: 's-1' as string | null,
    currentSession: null as Session | null,
    currentSyncStatus: 'synced' as 'synced' | 'dirty' | 'saving' | 'offline' | 'retrying',
    currentManualSyncStatus: undefined as
      | 'synced'
      | 'dirty'
      | 'saving'
      | 'offline'
      | 'retrying'
      | undefined,
    importSession: vi.fn(async () => undefined),
    importOddeNovaSession: vi.fn(),
    importOddeNovaBridgeSnapshot: vi.fn(),
    rebindOddeNovaBridgeSession: vi.fn(async () => ({
      sessionId: 's-1',
      previousBindingId: 'binding-old',
      bindingId: 'binding-new',
    })),
    clearSuggestions: vi.fn(),
    setSuggestions: vi.fn(),
    setCurrentCode: vi.fn(),
    setManualCode: vi.fn(async () => undefined),
    flushLocalWrites: vi.fn(async () => undefined),
    checkpointSession: vi.fn(async () => undefined),
    flushCloudSaves: vi.fn(async () => undefined),
    rollback: vi.fn(async (base: Session, id: string, _code: string, restore: (take?: import('../types/humming').HummingAttachment) => Promise<boolean>) =>
      restore(base.messages.find(message => message.id === id)?.humming)),
    holdsSnapshot: vi.fn(() => true),
    acceptCloudDetail: vi.fn(async (session: Session): Promise<Session | undefined> => session),
    newSession: vi.fn(),
    switchTo: vi.fn(),
    branchFromMessage: vi.fn(),
    truncateAndEdit: vi.fn(),
    truncate: vi.fn(),
    deleteSession: vi.fn(),
    renameSession: vi.fn(),
    renameSessionForFirstMessage: vi.fn(),
    setSessionFavorite: vi.fn(),
  },
  favorites: {
    favorites: [] as FavoriteConversation[],
    sourceSessionIds: new Set<string>(),
    isLoading: false,
    error: null,
    create: vi.fn(),
    remove: vi.fn(async () => undefined),
  },
  deleteCloudSession: vi.fn(),
  cloudLibrary: {
    history: {
      items: [] as { id: string; title: string; updatedAt: number }[],
      nextCursor: null as string | null,
      initialStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
      moreStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
      initialError: null as Error | null,
      moreError: null as Error | null,
      retryInitial: vi.fn(),
      retryMore: vi.fn(),
    },
    favorites: {
      items: [] as { id: string; title: string; updatedAt: number; favoritedAt: number }[],
      nextCursor: null as string | null,
      initialStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
      moreStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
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
    readSession: vi.fn(async (summary: SessionSummary): Promise<Session> => ({
      ...summary, code: '', messages: [], createdAt: 1,
    })),
    openFavorite: vi.fn(async () => undefined),
    favoriteSession: vi.fn(async (summary: SessionSummary): Promise<FavoriteSummary> => ({
      ...summary,
      favoritedAt: summary.updatedAt,
    })),
    unfavoriteSession: vi.fn(async () => undefined),
    removeSummary: vi.fn(),
    upsertHistorySummary: vi.fn(),
    historySearch: {
      query: '',
      setQuery: vi.fn(),
      active: false,
      collection: {
        items: [] as { id: string; title: string; updatedAt: number }[],
        nextCursor: null as string | null,
        initialStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
        moreStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
        initialError: null as Error | null,
        moreError: null as Error | null,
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
        items: [] as { id: string; title: string; updatedAt: number; favoritedAt: number }[],
        nextCursor: null as string | null,
        initialStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
        moreStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
        initialError: null as Error | null,
        moreError: null as Error | null,
        retryInitial: vi.fn(),
        retryMore: vi.fn(),
      },
      loadMore: vi.fn(async () => undefined),
      invalidate: vi.fn(),
    },
    refreshSearches: vi.fn(),
  },
  codePanelProps: null as Record<string, unknown> | null,
  conversationProps: null as Record<string, unknown> | null,
  sidebarProps: null as Record<string, unknown> | null,
  historyProps: null as Record<string, unknown> | null,
  accountModalProps: null as Record<string, unknown> | null,
  runAgent: vi.fn(async (_input: import('../hooks/useAgentRunner').AgentTurnInput) => {}),
  agentRunnerConfig: null as Record<string, unknown> | null,
  bridgeOptions: null as Record<string, unknown> | null,
  isMobile: true,
  setCodeSheetOpen: vi.fn(),
  auth: {
    user: { id: 'user-1', email: 'listener@example.com' } as
      | { id: string; email: string }
      | null,
    configured: true,
    loading: false,
    recoveringPassword: false,
    oauthErrorKey: null,
    dismissOAuthError: vi.fn(),
  },
}));

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => mocks.auth,
}));

vi.mock('../hooks/useStrudel', () => ({
  useStrudel: () => mocks.strudel,
}));

vi.mock('../hooks/useSessions', () => ({
  useSessions: () => mocks.sessions,
  // The featured session draft mints message ids through the store's own
  // helper rather than growing a second id convention.
  newMessageId: () => `msg-${Math.random()}`,
  // What a favorite opened in the studio arrives on: the code, and the
  // studio's own opening line above it.
  makeGreetingMessage: () => ({
    id: `msg-${Math.random()}`,
    role: 'assistant',
    content: 'greeting',
    timestamp: 1,
    isGreeting: true,
  }),
}));

vi.mock('../hooks/useFavorites', () => ({
  useFavorites: () => mocks.favorites,
}));

vi.mock('../hooks/useCloudSessionLibrary', () => ({
  useCloudSessionLibrary: () => mocks.cloudLibrary,
}));

vi.mock('../services/cloud-session-repository', () => ({
  deleteCloudSession: mocks.deleteCloudSession,
  saveCloudSession: vi.fn(),
}));

vi.mock('../hooks/useSuggestions', () => ({ useSuggestions: () => ({ suggestions: [] }) }));
vi.mock('../hooks/useImportShare', () => ({ useImportShare: () => ({ status: 'idle' }) }));
vi.mock('../hooks/useOddeNovaImport', () => ({ useOddeNovaImport: () => ({ status: 'idle' }) }));
vi.mock('../hooks/useOddeNovaBridge', () => ({
  useOddeNovaBridge: (options: Record<string, unknown>) => {
    mocks.bridgeOptions = options;
    return { status: 'idle' };
  },
}));
vi.mock('../hooks/useReplay', () => ({ useReplay: () => ({ isReplaying: false, replayMessages: [], replayInputText: '', startReplay: vi.fn() }) }));
vi.mock('../hooks/useAgentRunner', () => ({
  useAgentRunner: (config: Record<string, unknown>) => {
    mocks.agentRunnerConfig = config;
    return mocks.runAgent;
  },
}));
vi.mock('../services/conversation-title', () => ({ generateConversationTitle: mocks.generateConversationTitle }));
vi.mock('../hooks/useVideoDemo', () => ({ useVideoDemo: () => ({ isVideoMode: false, videoDemoMsgs: [], videoConvScrollBottom: false, videoTitle: '' }) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock('../hooks/useLayout', () => ({
  VIZ_DIVIDER_HEIGHT: 6,
  useLayout: () => ({
    isMobile: mocks.isMobile, sidebarWidth: 0, sidebarCollapsed: false, vizHeight: 0, isDragging: false,
    vizCollapsed: false, toggleVizCollapsed: vi.fn(),
    mainRef: { current: null }, topActionsRef: { current: null }, hDragHandlers: {}, vDragHandlers: {},
    codeSheetOpen: false, setCodeSheetOpen: mocks.setCodeSheetOpen, navDrawerOpen: false, setNavDrawerOpen: vi.fn(),
  }),
}));
vi.mock('../lib/session-storage', () => ({
  HUMMING_ASSET_STORE_NAME: 'assets',
  HUMMING_DRAFT_STORE_NAME: 'drafts',
  openDB: async () => undefined,
  getStorageDb: () => null,
  isSessionStoragePersistent: () => false,
  getAllSessions: mocks.getAllSessions,
  deleteSession: mocks.deleteSession,
  normalizeGuestSessionForImport: vi.fn(async (session: Session) => session),
}));
vi.mock('../lib/soundfont-loader', () => ({ registerSoundfonts: vi.fn() }));
vi.mock('../services/llm-config', () => ({ hasApiKeyConfigured: () => true }));
vi.mock('../services/llm', () => ({ resetClient: vi.fn() }));
vi.mock('../lib/welcome-modal', () => ({
  hasSeenWelcome: () => true,
  markWelcomeSeen: vi.fn(),
  shouldAutoOpenWelcomeModal: () => false,
}));

vi.mock('../components/studio/CodePanel', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.codePanelProps = props;
    return null;
  },
}));
vi.mock('../components/settings/SettingsSidebar', () => ({ default: () => null }));
vi.mock('../components/settings/AppearanceSettingsPanel', () => ({ default: () => null }));
vi.mock('../components/conversation/Sidebar', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.sidebarProps = props;
    return null;
  },
}));
vi.mock('../components/studio/VizPlaceholder', () => ({ default: () => null }));
vi.mock('../components/overlays/ApiKeyModal', () => ({ default: () => null }));
// ArchivedConversationView (rendered under the Favorites tab) imports these
// named exports from the real module; the mock must carry them too or it
// throws on any render that reaches the favorites workspace.
vi.mock('../components/conversation/ConversationView', () => ({
  default: (props: Record<string, unknown>) => { mocks.conversationProps = props; return null; },
  MarkdownText: ({ content }: { content: string }) => content,
  UserMessageBubble: ({ content }: { content: string }) => content,
  MessageHummingCards: () => null,
}));
vi.mock('../components/conversation/HistoryPanel', () => ({ default: (props: Record<string, unknown>) => {
  mocks.historyProps = props;
  return null;
} }));
vi.mock('../components/conversation/ChatInput', () => ({ default: () => null }));
// ShareButton too: the featured player bar shares a piece on the studio's own
// button, so it comes through this module.
vi.mock('../components/studio/TopActionBar', () => ({
  default: () => null,
  ShareButton: () => null,
  ExportPopover: () => null,
}));
vi.mock('../components/overlays/AccountModal', () => ({
  default: (props: Record<string, unknown>) => {
    mocks.accountModalProps = props;
    return <div data-testid="account-modal" />;
  },
}));
vi.mock('../components/overlays/WelcomeModal', () => ({ default: () => null }));
vi.mock('../components/overlays/PersonaModal', () => ({ default: () => null }));
vi.mock('../components/overlays/OddeNovaImportNotice', () => ({ default: () => null }));

import App from '../App';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe('App password recovery', () => {
  let root: Root | undefined;

  beforeEach(() => {
    mocks.strudel.code = '';
    mocks.session.code = 's("bd")';
    mocks.session.messages = [];
    mocks.sessions.currentId = 's-1';
    mocks.sessions.currentSession = mocks.session;
    mocks.sessions.sessions = [mocks.session];
    mocks.sessions.isLoading = false;
    mocks.sessions.isPersistent = true;
    mocks.sessions.currentSyncStatus = 'synced';
    mocks.sessions.currentManualSyncStatus = undefined;
    mocks.importSession.mockImplementation(async () => undefined);
    mocks.sessions.importSession = mocks.importSession;
    mocks.codePanelProps = null;
    mocks.sidebarProps = null;
    mocks.accountModalProps = null;
    mocks.agentRunnerConfig = null;
    mocks.bridgeOptions = null;
    mocks.favorites.create.mockResolvedValue({
      id: 'favorite-1',
      sourceSessionId: 's-1',
      sessionId: 's-1',
      title: 'Session',
      favoritedAt: 100,
      turns: [],
      messages: [],
      code: 's("bd")',
    });
    mocks.favorites.favorites = [];
    mocks.favorites.sourceSessionIds = new Set<string>();
    mocks.isMobile = true;
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
    mocks.auth.recoveringPassword = false;
    vi.clearAllMocks();
  });

  it('does not start the guest-history import during password recovery', async () => {
    mocks.auth.recoveringPassword = true;
    mocks.getAllSessions.mockResolvedValue([{
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    } satisfies Session]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    expect(mocks.importSession).not.toHaveBeenCalled();
  });

  it('does not start the guest-history import when recovery begins during inspection', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    let resolveGuestSessions!: (sessions: Session[]) => void;
    mocks.getAllSessions.mockImplementation(() => new Promise<Session[]>((resolve) => {
      resolveGuestSessions = resolve;
    }));
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    expect(mocks.getAllSessions).toHaveBeenCalledWith('guest');

    mocks.auth.recoveringPassword = true;
    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    await act(async () => {
      resolveGuestSessions([guestSession]);
      await Promise.resolve();
    });

    expect(mocks.importSession).not.toHaveBeenCalled();
  });

  it('waits for the account sessions to load before importing guest history', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    mocks.sessions.isLoading = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    // Importing into a half-loaded account drops the imported session: the
    // in-flight load replaces the session list once it lands.
    expect(mocks.importSession).not.toHaveBeenCalled();

    mocks.sessions.isLoading = false;
    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    expect(mocks.importSession).toHaveBeenCalledWith(
      guestSession,
      { activate: false, awaitCloud: true },
    );
  });

  it('keeps the guest-history sync dialog above the playback layer', async () => {
    mocks.isMobile = false;
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    let finishImport!: () => void;
    mocks.importSession.mockImplementation(
      () => new Promise<undefined>((resolve) => { finishImport = () => resolve(undefined); }),
    );
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    const importDialog = [...container.querySelectorAll('div.fixed.inset-0')].find((element) =>
      element.textContent?.includes('Syncing local history'),
    );
    expect(importDialog?.classList.contains('z-[300]')).toBe(true);
    expect(importDialog?.classList.contains('items-center')).toBe(true);
    expect(importDialog?.classList.contains('backdrop-blur-[2px]')).toBe(true);

    await act(async () => {
      finishImport();
      await Promise.resolve();
    });
  });

  it('automatically imports once and shows progress until cloud sync finishes', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: '来个简单的鼓点',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    let finishImport!: () => void;
    mocks.importSession.mockImplementation(
      () => new Promise<undefined>((resolve) => { finishImport = () => resolve(undefined); }),
    );
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    expect(mocks.importSession).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Syncing local history');
    expect(container.textContent).not.toContain('Sync local history?');
    expect(container.textContent).not.toContain('Import and sync');

    await act(async () => {
      finishImport();
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain('Syncing local history');
  });

  it('removes a guest source after importing it to the signed-in account', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });

    // Syncing guest history must not pull the user off the session they are on.
    expect(mocks.importSession).toHaveBeenCalledWith(guestSession, { activate: false, awaitCloud: true });
    expect(mocks.deleteSession).toHaveBeenCalledWith('guest-session', 'guest');
  });

  /* The bug: a cloud save that fails once used to be retried under the same
     item forever, and the dialog's only door was that retry button — so a
     server that would never accept one particular payload parked the whole
     app in front of it. These four cover the fix: the app gives up asking
     after a second failure in a row, a reader can leave sooner than that on
     their own, and the two reasons a save can fail get told apart. */
  it('gives up asking after a second consecutive failure, instead of leaving the app stuck in the dialog', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    // Every attempt fails — a payload the server will never accept, say.
    mocks.importSession.mockRejectedValue(new Error('rejected'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // First failure: the dialog stays up and offers a retry.
    expect(container.textContent).toContain(t('syncLocalHistoryFailed'));
    const retryButton = () => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === t('retry'));
    expect(retryButton()).not.toBeUndefined();
    // The cloud library reads as still loading while the dialog holds it shut
    // — see cloudLibraryEnabled in App.tsx.
    expect(mocks.historyProps?.isLoading).toBe(false);

    await act(async () => {
      retryButton()?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Second consecutive failure: no third prompt, and the app is not left
    // parked on it. The old code either stayed here forever or, if the
    // dialog were simply dismissed, left the account's own history
    // permanently unloaded — this checks both did not happen.
    expect(container.textContent).not.toContain(t('syncLocalHistoryFailed'));
    expect(container.textContent).not.toContain(t('syncingLocalHistory'));
    expect(mocks.historyProps?.isLoading).toBe(false);
    // Never having succeeded, the guest copy is left in place for next time.
    expect(mocks.deleteSession).not.toHaveBeenCalled();
  });

  it('opens the cloud library the moment the reader chooses to leave it for later', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    mocks.importSession.mockRejectedValueOnce(new Error('rejected'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const laterButton = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === t('syncLocalHistoryLater'));
    expect(laterButton).not.toBeUndefined();
    expect(mocks.historyProps?.isLoading).toBe(false);

    await act(async () => {
      laterButton?.click();
      await Promise.resolve();
    });

    expect(container.textContent).not.toContain(t('syncLocalHistoryFailed'));
    // Closing the dialog alone reopens no gate; this is the second half of the
    // fix, not just "the dialog goes away."
    expect(mocks.historyProps?.isLoading).toBe(false);
  });

  it('tells a rejected save apart from a lost connection', async () => {
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    mocks.importSession.mockRejectedValueOnce(new Error('rejected'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(t('syncLocalHistoryRejected'));
    expect(container.textContent).not.toContain(t('syncLocalHistoryOffline'));
  });

  it('names a lost connection as one, while the device is offline', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const guestSession: Session = {
      id: 'guest-session',
      title: 'Guest history',
      code: 'sound("bd")',
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.getAllSessions.mockResolvedValue([guestSession]);
    mocks.importSession.mockRejectedValueOnce(new Error('network request failed'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(t('syncLocalHistoryOffline'));
    expect(container.textContent).not.toContain(t('syncLocalHistoryRejected'));
    onLine.mockRestore();
  });
});

describe('App session sync boundaries', () => {
  let root: Root | undefined;
  let container: HTMLDivElement;

  beforeEach(() => {
    mocks.auth.user = null;
    mocks.cloudLibrary.history.items = [];
    mocks.cloudLibrary.history.initialStatus = 'idle';
    mocks.cloudLibrary.history.nextCursor = null;
    mocks.cloudLibrary.historySearch.query = '';
    mocks.cloudLibrary.historySearch.active = false;
    mocks.cloudLibrary.historySearch.collection.items = [];
    mocks.cloudLibrary.historySearch.collection.initialStatus = 'idle';
    mocks.cloudLibrary.historySearch.collection.nextCursor = null;
    mocks.cloudLibrary.favorites.items = [];
    mocks.cloudLibrary.favorites.initialStatus = 'idle';
    mocks.cloudLibrary.favorites.nextCursor = null;
    mocks.cloudLibrary.favoritesSearch.query = '';
    mocks.cloudLibrary.favoritesSearch.active = false;
    mocks.cloudLibrary.favoritesSearch.collection.items = [];
    mocks.cloudLibrary.favoritesSearch.collection.initialStatus = 'idle';
    mocks.cloudLibrary.favoritesSearch.collection.nextCursor = null;
    mocks.cloudLibrary.details.clear();
    mocks.cloudLibrary.detailError = null;
    mocks.cloudLibrary.refreshSearches.mockReset();
    mocks.getAllSessions.mockResolvedValue([]);
    mocks.strudel.code = 's("bd")';
    mocks.strudel.isPlaying = false;
    mocks.session.code = 's("bd")';
    mocks.session.messages = [];
    mocks.session.updatedAt = 1;
    mocks.sessions.currentId = 's-1';
    mocks.sessions.currentSession = mocks.session;
    mocks.sessions.sessions = [mocks.session];
    mocks.sessions.isLoading = false;
    mocks.sessions.isPersistent = true;
    mocks.sessions.currentSyncStatus = 'synced';
    mocks.sessions.currentManualSyncStatus = undefined;
    mocks.codePanelProps = null;
    mocks.sidebarProps = null;
    mocks.accountModalProps = null;
    mocks.agentRunnerConfig = null;
    mocks.bridgeOptions = null;
    mocks.favorites.create.mockResolvedValue({
      id: 'favorite-1',
      sourceSessionId: 's-1',
      sessionId: 's-1',
      title: 'Session',
      favoritedAt: 100,
      turns: [],
      messages: [],
      code: 's("bd")',
    });
    mocks.favorites.favorites = [];
    mocks.favorites.sourceSessionIds = new Set<string>();
    mocks.isMobile = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  async function renderApp(): Promise<void> {
    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
    });
  }

  it('switches UI language in place without touching playing audio, edits, drafts, messages or a running turn', async () => {
    mocks.isMobile = false;
    mocks.strudel.isPlaying = true;
    mocks.session.messages = [{ id: 'u', timestamp: 1, role: 'user', content: 'hello' }];
    setLanguagePreference('en');
    try {
      await renderApp();
      act(() => {
        (mocks.agentRunnerConfig?.setLoadingSessions as (value: Set<string>) => void)(new Set(['s-1']));
      });
      expect(mocks.sidebarProps?.isLoading).toBe(true);
      mocks.strudel.code = 'live edits';
      const messages = mocks.sidebarProps?.messages;
      const drafts = mocks.sidebarProps?.pendingDrafts;
      expect(drafts).toBeDefined();
      mocks.strudel.stop.mockClear();
      mocks.strudel.setCode.mockClear();
      const toggle = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('switchLanguage')}"]`)!;
      await act(async () => toggle.click());
      expect(document.activeElement).toBe(toggle);
      expect(document.documentElement.lang).toBe('zh-CN');
      expect(mocks.sidebarProps?.messages).toEqual(messages);
      expect(mocks.sidebarProps?.pendingDrafts).toBe(drafts);
      expect(mocks.sidebarProps?.isLoading).toBe(true);
      expect(mocks.strudel.code).toBe('live edits');
      expect(mocks.strudel.stop).not.toHaveBeenCalled();
      expect(mocks.strudel.setCode).not.toHaveBeenCalled();
      expect(mocks.strudel.pause).not.toHaveBeenCalled();
      expect(mocks.runAgent).not.toHaveBeenCalled();
      expect(mocks.sessions.switchTo).not.toHaveBeenCalled();
    } finally {
      act(() => setLanguagePreference('system'));
    }
  });

  it('names the first turn from first message and first reply once per attempt without retargeting on session switch', async () => {
    mocks.isMobile = false;
    const first = { ...mocks.session, title: t('newSessionTitle') };
    mocks.sessions.currentSession = first;
    mocks.sessions.sessions = [first];
    mocks.generateConversationTitle.mockResolvedValueOnce('Open Jam');
    await renderApp();
    await act(async () => {
      await (mocks.sidebarProps!.onSendText as (text: string, entry: string) => Promise<unknown>)('try some music', 'text');
    });
    const turn = mocks.runAgent.mock.calls[0][0];
    expect(mocks.generateConversationTitle).not.toHaveBeenCalled();
    const second = { ...mocks.session, id: 's-2' };
    mocks.sessions.currentId = second.id;
    mocks.sessions.currentSession = second;
    mocks.sessions.sessions = [first, second];
    await renderApp();
    await act(async () => {
      turn.onFirstTurnCompleted!({ messageId: 'first', turnId: 'turn-1', firstReply: 'Sure, let us jam!', uiLanguage: 'zh' });
      turn.onFirstTurnCompleted!({ messageId: 'first', turnId: 'turn-1', firstReply: 'Duplicate call', uiLanguage: 'zh' });
    });
    expect(mocks.generateConversationTitle).toHaveBeenCalledOnce();
    expect(mocks.generateConversationTitle).toHaveBeenCalledWith({
      firstMessage: 'try some music',
      firstReply: 'Sure, let us jam!',
      attachmentSummary: undefined,
      uiLanguage: 'zh',
    });
    expect(mocks.sessions.renameSessionForFirstMessage)
      .toHaveBeenCalledWith('s-1', 'first', 'try some music', 'try some music', 'Open Jam', 'turn-1');
  });

  it('generates and syncs the first-message title in Codex mode without retargeting on a session switch', async () => {
    const mode = vi.spyOn(codexMode, 'isCodexMode').mockReturnValue(true);
    try {
      mocks.auth.user = { id: 'admin-1', email: 'admin@example.com' };
      mocks.isMobile = false;
      const first = { ...mocks.session, id: 's-1', title: t('newSessionTitle') };
      mocks.sessions.currentId = first.id;
      mocks.sessions.currentSession = first;
      mocks.sessions.sessions = [first];
      mocks.generateConversationTitle.mockResolvedValueOnce('Midnight Lo-Fi');
      mocks.sessions.renameSessionForFirstMessage.mockResolvedValueOnce({
        ...first,
        title: 'Midnight Lo-Fi',
        updatedAt: 42,
      });
      await renderApp();
      await act(async () => {
        await (mocks.sidebarProps!.onSendText as (text: string, entry: string) => Promise<unknown>)('make a midnight lo-fi beat', 'text');
      });
      const turn = mocks.runAgent.mock.calls[0][0];
      expect(turn.onFirstTurnCompleted).toBeTypeOf('function');
      expect(mocks.generateConversationTitle).not.toHaveBeenCalled();
      const second = { ...mocks.session, id: 's-2', title: 'Other' };
      mocks.sessions.currentId = second.id;
      mocks.sessions.currentSession = second;
      mocks.sessions.sessions = [first, second];
      await renderApp();
      await act(async () => {
        turn.onFirstTurnCompleted!({ messageId: 'first', turnId: 'turn-1', firstReply: 'Here is a midnight lo-fi beat.', uiLanguage: 'en' });
        turn.onFirstTurnCompleted!({ messageId: 'first', turnId: 'turn-1', firstReply: 'Duplicate', uiLanguage: 'zh' });
      });
      await vi.waitFor(() => {
        expect(mocks.cloudLibrary.refreshSearches).toHaveBeenCalledOnce();
      });
      expect(mocks.generateConversationTitle).toHaveBeenCalledOnce();
      expect(mocks.generateConversationTitle).toHaveBeenCalledWith({
        firstMessage: 'make a midnight lo-fi beat',
        firstReply: 'Here is a midnight lo-fi beat.',
        attachmentSummary: undefined,
        uiLanguage: 'en',
      });
      expect(mocks.sessions.renameSessionForFirstMessage).toHaveBeenCalledWith(
        's-1', 'first', 'make a midnight lo-fi beat', 'make a midnight lo-fi beat', 'Midnight Lo-Fi', 'turn-1',
      );
      expect(mocks.cloudLibrary.upsertHistorySummary).toHaveBeenCalledWith(
        { id: 's-1', title: 'Midnight Lo-Fi', updatedAt: 42 }, 0,
      );
      expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
    } finally {
      mode.mockRestore();
    }
  });

  it('silently keeps the fallback title when Codex title generation fails', async () => {
    const mode = vi.spyOn(codexMode, 'isCodexMode').mockReturnValue(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mocks.isMobile = false;
      const first = { ...mocks.session, id: 's-1', title: t('newSessionTitle') };
      mocks.sessions.currentId = first.id;
      mocks.sessions.currentSession = first;
      mocks.sessions.sessions = [first];
      mocks.generateConversationTitle.mockRejectedValueOnce(new Error('timeout'));
      await renderApp();
      await act(async () => {
        await (mocks.sidebarProps!.onSendText as (text: string, entry: string) => Promise<unknown>)('rainy piano sketch', 'text');
      });
      const turn = mocks.runAgent.mock.calls[0][0];
      await act(async () => {
        turn.onFirstTurnCompleted!({ messageId: 'first', turnId: 'turn-1', firstReply: 'A rainy piano sketch is ready.', uiLanguage: 'en' });
      });
      expect(mocks.generateConversationTitle).toHaveBeenCalledWith({
        firstMessage: 'rainy piano sketch',
        firstReply: 'A rainy piano sketch is ready.',
        attachmentSummary: undefined,
        uiLanguage: 'en',
      });
      expect(mocks.sessions.renameSessionForFirstMessage).not.toHaveBeenCalled();
      expect(mocks.sessions.flushCloudSaves).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith('[sessions] failed to generate conversation title', expect.any(Error));
    } finally {
      warn.mockRestore();
      mode.mockRestore();
    }
  });

  it.each([
    ['development', false, true],
    ['development', true, true],
    ['preview', false, false],
    ['production', true, false],
  ])('only enables session tracing and the local tool bubble during local development (%s, mobile=%s)', async (environment, mobile, enabled) => {
    mocks.isMobile = mobile;
    vi.stubEnv('VITE_APP_ENVIRONMENT', environment);
    try {
      await renderApp();
      expect(Boolean(mocks.agentRunnerConfig?.beginLocalTrace)).toBe(enabled);
      if (enabled) {
        await vi.waitFor(async () => {
          await act(async () => {});
          expect(container.querySelector(`button[aria-label="${t('localTools')}"]`)).not.toBeNull();
        });
      } else {
        expect(container.querySelector(`button[aria-label="${t('localTools')}"]`)).toBeNull();
      }
      expect(mocks.sidebarProps?.traceActions).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['你选一个，我再往下走。', 'choice'],
    ['你觉得这版怎么样？', 'normal'],
  ])('detects actionable choices in a saved reply with normal input mode (%s)', async (ending, expected) => {
    mocks.isMobile = false;
    mocks.session.messages = [{
      id: 'saved-options', role: 'assistant', inputMode: 'normal', timestamp: 2,
      content: `关于鼓组。\n\n1. 换成 808 音色\n2. 只换踩镲\n\n${ending}`,
    }];
    await renderApp();
    expect(mocks.sidebarProps?.inputMode).toBe(expected);
  });

  async function pressSpace(target: HTMLElement, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true, ...options });
    await act(async () => { target.dispatchEvent(event); });
    return event;
  }

  it('plays from the studio with Space and pauses on the next press', async () => {
    mocks.isMobile = false;
    await renderApp();
    mocks.sessions.setManualCode.mockClear();

    const playEvent = await pressSpace(document.body);
    expect(playEvent.defaultPrevented).toBe(true);
    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("bd")', 's-1');
    expect(mocks.strudel.play).toHaveBeenCalledOnce();

    mocks.strudel.isPlaying = true;
    await renderApp();
    await pressSpace(document.body, { repeat: true });
    expect(mocks.strudel.pause).not.toHaveBeenCalled();

    const pauseEvent = await pressSpace(document.body);
    expect(pauseEvent.defaultPrevented).toBe(true);
    expect(mocks.strudel.pause).toHaveBeenCalledOnce();
  });

  it('leaves Space available to typing, focused controls, and composition', async () => {
    mocks.isMobile = false;
    await renderApp();
    const input = document.createElement('textarea');
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    const button = document.createElement('button');
    container.append(input, editor, button);

    for (const target of [input, editor, button]) {
      target.focus();
      expect((await pressSpace(target)).defaultPrevented).toBe(false);
    }
    expect((await pressSpace(document.body, { isComposing: true })).defaultPrevented).toBe(false);
    expect(mocks.strudel.play).not.toHaveBeenCalled();
    expect(mocks.strudel.pause).not.toHaveBeenCalled();
  });

  /* The favorites workspace is a lazy chunk: once its gate opens, the page
     arrives on a later task. Waiting for its own root keeps the real loading
     boundary — no synchronous mock of the page. Each round hands React one
     scheduler turn (a macrotask under real timers, one tick under fake) so
     the resolved module's retry actually renders. */
  async function awaitFavoritesShell(): Promise<void> {
    // Coverage instruments this dynamic import while other test files run too;
    // 100 scheduler turns can expire before the page module settles in CI.
    for (let i = 0; i < 1_000; i++) {
      if (container.querySelector('[data-testid="favorites-page"]')) return;
      await act(async () => {
        if (vi.isFakeTimers()) {
          vi.advanceTimersByTime(0);
          await Promise.resolve();
        } else {
          await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
        }
      });
    }
    throw new Error('The lazy favorites page never mounted');
  }

  /* Desktop entry (the nav rail). */
  async function goToFavorites(): Promise<void> {
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navFavorites')}"]`)?.click();
    });
    await awaitFavoritesShell();
  }

  it('opens the account modal from desktop navigation without changing the selected workspace', async () => {
    mocks.isMobile = false;
    await renderApp();

    const accountButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('navAccount')}"]`,
    );
    const homeButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('navHome')}"]`,
    );

    expect(accountButton).not.toBeNull();
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

    await act(async () => {
      accountButton?.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();
    expect(mocks.accountModalProps).not.toBeNull();
    expect(homeButton?.getAttribute('aria-current')).toBe('page');
    expect(accountButton?.getAttribute('aria-current')).toBeNull();
  });

  it('opens the account modal instead of entering Favorites for a guest', async () => {
    mocks.auth.user = null;
    mocks.isMobile = false;
    await renderApp();

    const favoritesButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('navFavorites')}"]`,
    );
    const homeButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('navHome')}"]`,
    );

    expect(favoritesButton).not.toBeNull();
    expect(container.querySelector('[data-testid="account-modal"]')).toBeNull();

    await act(async () => {
      favoritesButton?.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();
    expect(homeButton?.getAttribute('aria-current')).toBe('page');
    expect(favoritesButton?.getAttribute('aria-current')).toBeNull();
  });

  it('opens the account modal instead of creating a local favorite for a guest', async () => {
    mocks.auth.user = null;
    mocks.isMobile = false;
    await renderApp();
    mocks.favorites.create.mockClear();
    mocks.sessions.setManualCode.mockClear();
    mocks.sessions.flushCloudSaves.mockClear();
    mocks.sessions.newSession.mockClear();

    await act(async () => {
      await (mocks.sidebarProps?.onFavoriteSession as ((id: string) => Promise<void>))('s-1');
    });

    expect(container.querySelector('[data-testid="account-modal"]')).not.toBeNull();
    expect(mocks.favorites.create).not.toHaveBeenCalled();
    expect(mocks.sessions.setManualCode).not.toHaveBeenCalled();
    expect(mocks.sessions.flushCloudSaves).not.toHaveBeenCalled();
    expect(mocks.sessions.newSession).not.toHaveBeenCalled();
  });

  it('uses cloud history summaries for an account instead of local full sessions', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = { id: 'cloud-1', title: 'Cloud history', updatedAt: 20 };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.isMobile = false;

    await renderApp();

    expect(mocks.sidebarProps?.sessions).toEqual([cloudSummary]);
  });

  it('keeps a cloud favorite summary when direct deletion fails', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudFavorite = {
      id: 'cloud-favorite-delete-fails',
      title: 'Cloud favorite',
      updatedAt: 20,
      favoritedAt: 30,
    };
    mocks.cloudLibrary.favorites.items = [cloudFavorite];
    mocks.cloudLibrary.favorites.initialStatus = 'ready';
    mocks.cloudLibrary.details.set(cloudFavorite.id, {
      updatedAt: cloudFavorite.updatedAt,
      session: {
        id: cloudFavorite.id,
        title: cloudFavorite.title,
        code: 's("bd")',
        messages: [{ id: 'message-1', role: 'user', content: '保留这段', timestamp: 1 }],
        createdAt: 1,
        updatedAt: cloudFavorite.updatedAt,
        favoritedAt: cloudFavorite.favoritedAt,
      },
    });
    mocks.deleteCloudSession.mockRejectedValueOnce(new Error('offline'));
    mocks.isMobile = false;
    await renderApp();

    await goToFavorites();
    const remove = container.querySelector<HTMLButtonElement>('[data-favorites-delete]');
    expect(remove).not.toBeNull();

    act(() => { remove?.click(); });
    // The bin asks first; the delete is what the answer does.
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-testid="favorites-delete-accept"]')?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.deleteCloudSession).toHaveBeenCalledWith(cloudFavorite.id, 'user-1');
    expect(mocks.cloudLibrary.removeSummary).not.toHaveBeenCalledWith(cloudFavorite.id);
    expect(mocks.strudel.setError).toHaveBeenCalledWith(t('favoriteActionFailed'));
  });

  /* The favorite under the reader is deleted and the page hands itself to the
     next row — which only works if the id that row's open is made under
     survives the clean-up of the id it replaced. It did not: both ran in the
     same commit, and the clean-up read the deleted id out of a stale closure
     and nulled the new pick with it, leaving the page on a favorite nothing
     had been asked for. See the selection effect in App.tsx. */
  it('opens the next favorite when the open one is deleted', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const kept = [
      { id: 'fav-1', title: 'First kept', updatedAt: 20, favoritedAt: 40 },
      { id: 'fav-2', title: 'Second kept', updatedAt: 10, favoritedAt: 30 },
    ];
    mocks.cloudLibrary.favorites.items = kept;
    mocks.cloudLibrary.favorites.initialStatus = 'ready';
    for (const summary of kept) {
      mocks.cloudLibrary.details.set(summary.id, {
        updatedAt: summary.updatedAt,
        session: {
          id: summary.id,
          title: summary.title,
          code: 's("bd")',
          messages: [{ id: `${summary.id}-m1`, role: 'user', content: summary.title, timestamp: 1 }],
          createdAt: 1,
          updatedAt: summary.updatedAt,
          favoritedAt: summary.favoritedAt,
        },
      });
    }
    // The library's own removal, which is what the page sees of a deletion.
    mocks.cloudLibrary.removeSummary.mockImplementation((id: string) => {
      mocks.cloudLibrary.favorites.items = mocks.cloudLibrary.favorites.items
        .filter((summary) => summary.id !== id);
    });
    mocks.deleteCloudSession.mockResolvedValue(undefined);
    mocks.isMobile = false;
    await renderApp();

    await goToFavorites();
    expect(mocks.cloudLibrary.openFavorite).toHaveBeenCalledWith(kept[0]);

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-favorites-delete]')?.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="favorites-delete-accept"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The library answering, and the page re-reading it.
    await act(async () => {
      root?.render(<App />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.cloudLibrary.openFavorite).toHaveBeenCalledWith(kept[1]);
    expect(container.querySelector('[data-testid="favorites-detail-loading"]')).toBeNull();
    expect(container.querySelector('[data-testid="favorites-caption"]')?.textContent)
      .toContain(kept[1].title);
  });

  it('keeps a cloud history summary when direct deletion fails', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = {
      id: 'cloud-history-delete-fails',
      title: 'Cloud history',
      updatedAt: 20,
    };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.deleteCloudSession.mockRejectedValueOnce(new Error('offline'));
    mocks.isMobile = false;
    await renderApp();

    await act(async () => {
      (mocks.sidebarProps?.onDeleteSession as ((id: string) => void))(cloudSummary.id);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.deleteCloudSession).toHaveBeenCalledWith(cloudSummary.id, 'user-1');
    expect(mocks.cloudLibrary.removeSummary).not.toHaveBeenCalledWith(cloudSummary.id);
    expect(mocks.strudel.setError).toHaveBeenCalledWith(t('requestFailed'));
  });

  it('does not show an old account deletion failure after switching accounts', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    let rejectDelete!: (error: Error) => void;
    mocks.deleteCloudSession.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectDelete = reject;
    }));
    mocks.isMobile = false;
    await renderApp();
    act(() => {
      (mocks.sidebarProps?.onDeleteSession as ((id: string) => void))('cloud-only');
    });
    mocks.auth.user = { id: 'user-2', email: 'other@example.com' };
    await act(async () => { root?.render(<App />); });
    mocks.strudel.setError.mockClear();
    await act(async () => { rejectDelete(new Error('old account offline')); });
    expect(mocks.strudel.setError).not.toHaveBeenCalled();
  });

  it('refreshes searches only after a summary-only cloud deletion succeeds', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = {
      id: 'cloud-history-delete-refreshes',
      title: 'Cloud history',
      updatedAt: 20,
    };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.deleteCloudSession.mockResolvedValueOnce(undefined);
    mocks.isMobile = false;
    await renderApp();

    await act(async () => {
      (mocks.sidebarProps?.onDeleteSession as ((id: string) => void))(cloudSummary.id);
      await Promise.resolve();
    });

    expect(mocks.cloudLibrary.refreshSearches).toHaveBeenCalledOnce();
  });

  it('waits for the loaded session delete to reach the cloud before refreshing searches', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = {
      id: mocks.session.id,
      title: 'Cloud history',
      updatedAt: 20,
    };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    let notifyDeleted!: () => void;
    mocks.sessions.deleteSession.mockImplementationOnce(
      (_id: string, onCloudDeleted?: () => void) => { notifyDeleted = onCloudDeleted ?? (() => {}); },
    );
    mocks.isMobile = false;
    await renderApp();

    act(() => {
      (mocks.sidebarProps?.onDeleteSession as ((id: string) => void))(cloudSummary.id);
    });
    expect(mocks.cloudLibrary.refreshSearches).not.toHaveBeenCalled();

    act(() => { notifyDeleted(); });
    expect(mocks.cloudLibrary.refreshSearches).toHaveBeenCalledOnce();
    expect(mocks.deleteCloudSession).not.toHaveBeenCalled();
  });

  it('refreshes searches after the rename save is flushed', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = {
      id: 'cloud-history-rename-refreshes',
      title: '旧标题',
      updatedAt: 20,
    };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    let finishFlush!: () => void;
    mocks.sessions.flushCloudSaves.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => { finishFlush = () => resolve(undefined); }),
    );
    mocks.isMobile = false;
    await renderApp();

    let rename!: Promise<void>;
    await act(async () => {
      rename = (mocks.sidebarProps?.onRenameSession as ((id: string, title: string) => Promise<void>))(
        cloudSummary.id,
        '新标题',
      );
      await Promise.resolve();
    });
    expect(mocks.sessions.renameSession).toHaveBeenCalledWith(cloudSummary.id, '新标题');
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith(cloudSummary.id);
    expect(mocks.cloudLibrary.refreshSearches).not.toHaveBeenCalled();

    await act(async () => {
      finishFlush();
      await rename;
    });
    expect(mocks.cloudLibrary.refreshSearches).toHaveBeenCalledOnce();
  });

  /* The gallery pages are lazy and gated on their first visit: unseen, they
     mount nothing at all (a hidden container is not enough — it would still
     pull the chunk); visited, they load for real and stay mounted. */
  describe('lazy page first-visit mounting', () => {
    const settle = async (rounds = 12) => {
      for (let i = 0; i < rounds; i++) {
        await act(async () => {
          await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
        });
      }
    };

    it('mounts nothing for unseen gallery pages on desktop', async () => {
      mocks.isMobile = false;
      await renderApp();
      await settle();
      expect(container.querySelector('[data-testid="favorites-page"]')).toBeNull();
      expect(container.querySelector('[data-testid="featured-page"]')).toBeNull();
      // Nothing about the studio changed: the code panel is still up.
      expect(mocks.codePanelProps).not.toBeNull();
    });

    it('mounts the favorites page only after its first navigation, then keeps it', async () => {
      mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
      mocks.cloudLibrary.favorites.items = [{ id: 'fav-1', title: 'Kept', updatedAt: 10, favoritedAt: 5 }];
      mocks.cloudLibrary.favorites.initialStatus = 'ready';
      mocks.isMobile = false;
      await renderApp();

      // Still unseen: even after the scheduler turns, nothing arrives.
      await settle();
      expect(container.querySelector('[data-testid="favorites-page"]')).toBeNull();

      await goToFavorites();
      expect(container.querySelector('[data-testid="favorites-page"]')).not.toBeNull();

      // Leaving for the studio hides the page rather than unmounting it.
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navHome')}"]`)?.click();
      });
      await act(async () => { await Promise.resolve(); });
      expect(container.innerHTML).toContain('data-testid="favorites-page"');
      // Hidden by the shell, not gone — closest() climbs past the boundary's wrapper spans.
      expect(container.querySelector('[data-testid="favorites-page"]')?.closest('.hidden')).not.toBeNull();
    });

    it('mounts nothing on mobile for unseen gallery pages too', async () => {
      mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
      mocks.cloudLibrary.favorites.items = [{ id: 'fav-m1', title: 'Kept mobile', updatedAt: 10, favoritedAt: 5 }];
      mocks.cloudLibrary.favorites.initialStatus = 'ready';
      await renderApp();
      await settle();
      expect(container.querySelector('[data-testid="favorites-page"]')).toBeNull();
    });
  });

  it('shows the undo and view notice after favoriting an account history session', async () => {
    vi.useFakeTimers();
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = { id: 'cloud-favorite-1', title: 'Cloud favorite', updatedAt: 20 };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.cloudLibrary.favoriteSession.mockResolvedValueOnce({
      ...cloudSummary,
      favoritedAt: 30,
    });
    mocks.isMobile = false;
    await renderApp();

    await act(async () => {
      await (mocks.sidebarProps?.onFavoriteSession as ((id: string) => Promise<void>))(
        cloudSummary.id,
      );
    });

    const dialog = container.querySelector('[data-testid="favorite-action-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(t('favoriteDoneTitle'));
    expect([...dialog!.querySelectorAll('button')]
      .some((button) => button.textContent === t('favoriteActionUndo'))).toBe(true);
    expect([...dialog!.querySelectorAll('button')]
      .some((button) => button.textContent === t('favoriteActionView'))).toBe(true);

    const undo = [...dialog!.querySelectorAll('button')]
      .find((button) => button.textContent === t('favoriteActionUndo'));
    act(() => { undo?.click(); });
    act(() => { vi.advanceTimersByTime(180); });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.cloudLibrary.unfavoriteSession).toHaveBeenCalledWith(expect.objectContaining({
      id: cloudSummary.id,
      title: cloudSummary.title,
      updatedAt: cloudSummary.updatedAt,
      favoritedAt: 30,
    }));
  });

  it('shows the undo and view notice when releasing an account favorite', async () => {
    vi.useFakeTimers();
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudFavorite = {
      id: 'cloud-unfavorite-1',
      title: 'Cloud favorite',
      updatedAt: 20,
      favoritedAt: 30,
    };
    mocks.cloudLibrary.favorites.items = [cloudFavorite];
    mocks.cloudLibrary.favorites.initialStatus = 'ready';
    mocks.cloudLibrary.details.set(cloudFavorite.id, {
      updatedAt: cloudFavorite.updatedAt,
      session: {
        ...cloudFavorite,
        code: 's("bd")',
        messages: [{ id: 'message-1', role: 'user', content: '保留这段', timestamp: 1 }],
        createdAt: 1,
      },
    });
    mocks.isMobile = false;
    await renderApp();

    await goToFavorites();
    const unfavorite = container.querySelector<HTMLButtonElement>('[data-favorites-unfavorite]');
    expect(unfavorite).not.toBeNull();

    act(() => { unfavorite?.click(); });

    const dialog = container.querySelector('[data-testid="favorite-action-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(t('unfavoriteDoneTitle'));
    expect([...dialog!.querySelectorAll('button')]
      .some((button) => button.textContent === t('favoriteActionUndo'))).toBe(true);
    expect([...dialog!.querySelectorAll('button')]
      .some((button) => button.textContent === t('favoriteActionView'))).toBe(true);

    const undo = [...dialog!.querySelectorAll('button')]
      .find((button) => button.textContent === t('favoriteActionUndo'));
    act(() => { undo?.click(); });
    act(() => { vi.advanceTimersByTime(180); });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.cloudLibrary.unfavoriteSession).not.toHaveBeenCalled();

    const secondUnfavorite = container.querySelector<HTMLButtonElement>('[data-favorites-unfavorite]');
    expect(secondUnfavorite).not.toBeNull();
    act(() => { secondUnfavorite?.click(); });
    const close = container.querySelector<HTMLButtonElement>(
      `[data-testid="favorite-action-dialog"] button[aria-label="${t('close')}"]`,
    );
    expect(close).not.toBeNull();
    act(() => { close?.click(); });
    act(() => { vi.advanceTimersByTime(180); });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.cloudLibrary.unfavoriteSession).toHaveBeenCalledWith(expect.objectContaining({
      id: cloudFavorite.id,
      title: cloudFavorite.title,
      updatedAt: cloudFavorite.updatedAt,
      favoritedAt: cloudFavorite.favoritedAt,
    }));

    mocks.cloudLibrary.unfavoriteSession.mockClear();
    mocks.sessions.acceptCloudDetail.mockClear();
    const thirdUnfavorite = container.querySelector<HTMLButtonElement>('[data-favorites-unfavorite]');
    expect(thirdUnfavorite).not.toBeNull();
    act(() => { thirdUnfavorite?.click(); });
    const view = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === t('favoriteActionView'));
    expect(view).toBeDefined();
    act(() => { view?.click(); });
    act(() => { vi.advanceTimersByTime(180); });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.sessions.acceptCloudDetail).toHaveBeenCalledWith(expect.objectContaining({
      id: cloudFavorite.id,
    }));
    expect(mocks.sessions.acceptCloudDetail.mock.calls[0]?.[0]).not.toHaveProperty('favoritedAt');
  });

  /* Keeping a conversation and then going to look at the collection — by
     either road — has to land on the thing that was just kept, not on whatever
     the page was last left open at. */
  describe('opening the collection on a fresh favorite', () => {
    const older = { id: 'fav-older', title: 'Older kept', updatedAt: 10, favoritedAt: 100 };
    const toKeep = { id: 'sess-fresh', title: 'Just kept', updatedAt: 20 };

    const detailFor = (id: string, title: string, updatedAt: number) => ({
      updatedAt,
      session: {
        id,
        title,
        code: 's("bd")',
        messages: [{ id: `${id}-m1`, role: 'user', content: title, timestamp: 1 }],
        createdAt: 1,
        updatedAt,
      },
    });

    const openOn = () => container
      .querySelector('[data-testid="favorites-caption"] h2')?.textContent;
    const goTo = async (label: string) => {
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      // Only the collections arrive lazily; the studio is eager.
      if (label === t('navFavorites')) await awaitFavoritesShell();
    };

    /** Signed in, one favorite already kept, one history session to keep. */
    const setUp = async () => {
      mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
      mocks.cloudLibrary.favorites.items = [older];
      mocks.cloudLibrary.favorites.initialStatus = 'ready';
      mocks.cloudLibrary.history.items = [toKeep];
      mocks.cloudLibrary.history.initialStatus = 'ready';
      mocks.cloudLibrary.details.set(older.id, detailFor(older.id, older.title, older.updatedAt));
      mocks.cloudLibrary.details.set(
        toKeep.id,
        detailFor(toKeep.id, toKeep.title, toKeep.updatedAt),
      );
      // The library's own move: the new favorite arrives at the top of the
      // collection and leaves the history.
      mocks.cloudLibrary.favoriteSession.mockImplementation(async (item: SessionSummary) => {
        const kept = { ...item, favoritedAt: 300 };
        mocks.cloudLibrary.favorites.items = [kept, ...mocks.cloudLibrary.favorites.items];
        mocks.cloudLibrary.history.items = mocks.cloudLibrary.history.items
          .filter((candidate) => candidate.id !== item.id);
        return kept;
      });
      mocks.isMobile = false;
      await renderApp();

      // The precondition for the bug: the page has been here before and
      // remembers what was open.
      await goTo(t('navFavorites'));
      expect(openOn()).toBe(older.title);
      await goTo(t('navHome'));

      await act(async () => {
        await (mocks.sidebarProps?.onFavoriteSession as ((id: string) => Promise<void>))(toKeep.id);
      });
    };

    it('follows the notice through to the conversation it reports', async () => {
      vi.useFakeTimers();
      await setUp();

      const view = [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === t('favoriteActionView'));
      act(() => { view?.click(); });
      act(() => { vi.advanceTimersByTime(LEAVING_MS); });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(openOn()).toBe(toKeep.title);
    });

    it('opens on it by any other road into the collection too', async () => {
      await setUp();

      await goTo(t('navFavorites'));

      expect(openOn()).toBe(toKeep.title);
    });
  });

  /* The phone asks before it acts, so the bar it puts up afterwards has
     nothing left to offer: one line saying what happened, and no way to argue
     with it. */
  it('reports a release on a phone without offering to take it back', async () => {
    vi.useFakeTimers();
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudFavorite = {
      id: 'cloud-unfavorite-mobile',
      title: 'Cloud favorite',
      updatedAt: 20,
      favoritedAt: 30,
    };
    mocks.cloudLibrary.favorites.items = [cloudFavorite];
    mocks.cloudLibrary.favorites.initialStatus = 'ready';
    mocks.cloudLibrary.details.set(cloudFavorite.id, {
      updatedAt: cloudFavorite.updatedAt,
      session: {
        ...cloudFavorite,
        code: 's("bd")',
        messages: [{ id: 'message-1', role: 'user', content: '保留这段', timestamp: 1 }],
        createdAt: 1,
      },
    });
    mocks.isMobile = true;
    await renderApp();

    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navMore')}"]`)?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...container.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === t('navFavorites'))?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // The phone's own question, answered.
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-favorites-unfavorite]')?.click();
    });
    act(() => {
      container.querySelector<HTMLButtonElement>(
        '[data-testid="favorites-mobile-confirm-accept"]',
      )?.click();
    });

    const dialog = container.querySelector('[data-testid="favorite-action-dialog"]');
    expect(dialog?.textContent).toContain(t('unfavoriteDoneTitle'));
    expect(dialog?.querySelectorAll('button')).toHaveLength(0);
    // The release is written where it was answered, once.
    expect(mocks.cloudLibrary.unfavoriteSession).toHaveBeenCalledTimes(1);

    // And letting the bar go writes nothing further — it was only ever a
    // report.
    // The wait running out sets the bar going; it is gone once it has gone.
    act(() => { vi.advanceTimersByTime(REPORT_LINGER_MS); });
    act(() => { vi.advanceTimersByTime(LEAVING_MS); });
    await act(async () => { await Promise.resolve(); });
    expect(mocks.cloudLibrary.unfavoriteSession).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="favorite-action-dialog"]')).toBeNull();
  });

  it('flushes before opening an account detail and keeps the current session on failure', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = { id: 'cloud-2', title: 'Cloud detail', updatedAt: 20 };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.isMobile = false;
    await renderApp();

    mocks.sessions.setManualCode.mockClear();
    mocks.sessions.flushCloudSaves.mockClear();
    mocks.cloudLibrary.openSession.mockClear();
    await act(async () => {
      await (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))(cloudSummary.id);
    });

    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("bd")', 's-1');
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
    expect(mocks.cloudLibrary.openSession).toHaveBeenCalledWith(cloudSummary);
    expect(mocks.sessions.flushCloudSaves.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.cloudLibrary.openSession.mock.invocationCallOrder[0]);

    mocks.cloudLibrary.openSession.mockRejectedValueOnce(Object.assign(new Error('offline'), { status: 500 }));
    mocks.strudel.setError.mockClear();
    await act(async () => {
      await (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))(cloudSummary.id);
    });

    expect(mocks.sessions.currentId).toBe('s-1');
    expect(mocks.strudel.setError).toHaveBeenCalledWith(t('requestFailed'));
  });

  /**
   * An account conversation this device already holds a working copy of, beside
   * the summary the history list carries for it.
   */
  function heldAccountSession(
    workingCopyUpdatedAt: number,
    summaryUpdatedAt = 20,
  ): Session {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const held: Session = {
      id: 'cloud-held',
      title: 'Held conversation',
      code: 's("bd")',
      messages: [{ id: 'message-1', role: 'user', content: '来点鼓', timestamp: 1 }],
      createdAt: 1,
      updatedAt: workingCopyUpdatedAt,
    };
    mocks.cloudLibrary.history.items = [
      { id: held.id, title: held.title, updatedAt: summaryUpdatedAt },
    ];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.sessions.sessions = [mocks.session, held];
    mocks.isMobile = false;
    return held;
  }

  it('opens a held conversation from the working copy without waiting on the cloud', async () => {
    const held = heldAccountSession(20);
    await renderApp();
    mocks.cloudLibrary.openSession.mockClear();
    mocks.sessions.acceptCloudDetail.mockClear();

    await act(async () => {
      await (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))(held.id);
    });

    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(held.id);
    expect(mocks.cloudLibrary.openSession).not.toHaveBeenCalled();
    expect(mocks.sessions.acceptCloudDetail).not.toHaveBeenCalled();
    // The conversation being left is still saved on the way out.
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
  });

  it('returns to a conversation still being answered without re-reading the cloud', async () => {
    // Ahead in the history list, so only the run in flight can hold the read off.
    const held = heldAccountSession(20, 40);
    await renderApp();

    act(() => {
      (mocks.agentRunnerConfig?.setLoadingSessions as (value: Set<string>) => void)(
        new Set([held.id]),
      );
    });
    mocks.cloudLibrary.openSession.mockClear();
    mocks.strudel.setError.mockClear();

    await act(async () => {
      await (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))(held.id);
    });

    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(held.id);
    expect(mocks.cloudLibrary.openSession).not.toHaveBeenCalled();
    expect(mocks.strudel.setError).not.toHaveBeenCalled();
  });

  it('revalidates a held conversation in the background when the cloud is ahead', async () => {
    const held = heldAccountSession(20, 40);
    let releaseRead!: () => void;
    mocks.cloudLibrary.readSession.mockImplementationOnce(
      () => new Promise((resolve) => { releaseRead = () => resolve(held); }),
    );
    await renderApp();

    await act(async () => {
      await (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))(held.id);
    });

    // The switch has already happened while the read is still outstanding.
    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(held.id);
    expect(mocks.cloudLibrary.readSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: held.id }),
    );
    await act(async () => { releaseRead(); });
  });

  it('reads the open conversation again when the history list turns out to be ahead', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    mocks.session.updatedAt = 20;
    // What the list knows about the conversation on screen: a later version,
    // written somewhere else.
    mocks.cloudLibrary.history.items = [
      { id: mocks.session.id, title: mocks.session.title, updatedAt: 55 },
    ];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.isMobile = false;

    await renderApp();

    await vi.waitFor(() => {
      expect(mocks.cloudLibrary.readSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: mocks.session.id, updatedAt: 55 }),
      );
    });
    // Once per version, however many renders the conversation goes through.
    expect(mocks.cloudLibrary.readSession).toHaveBeenCalledTimes(1);
  });

  it('leaves the open conversation alone while its own turn is being answered', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    mocks.session.updatedAt = 20;
    mocks.cloudLibrary.history.items = [
      { id: mocks.session.id, title: mocks.session.title, updatedAt: 55 },
    ];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.isMobile = false;

    await renderApp();
    act(() => {
      (mocks.agentRunnerConfig?.setLoadingSessions as (value: Set<string>) => void)(
        new Set([mocks.session.id]),
      );
    });
    mocks.cloudLibrary.readSession.mockClear();

    await act(async () => { await Promise.resolve(); });
    expect(mocks.cloudLibrary.readSession).not.toHaveBeenCalled();
  });

  it('keeps a held conversation open when its background revalidation fails', async () => {
    const held = heldAccountSession(20, 40);
    mocks.cloudLibrary.readSession.mockRejectedValueOnce(
      Object.assign(new Error('offline'), { status: 500 }),
    );
    await renderApp();
    mocks.strudel.setError.mockClear();

    await act(async () => {
      await (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))(held.id);
      await Promise.resolve();
    });

    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(held.id);
    expect(mocks.strudel.setError).not.toHaveBeenCalledWith(t('requestFailed'));
  });

  it.each([false, true])('opens Explore directly on mobile=%s', async mobile => {
    mocks.isMobile = mobile;
    window.history.replaceState(null, '', mobile ? '/explore/?demo=true' : '/explore');
    await renderApp();
    const link = container.querySelector('a[href="/explore"]');
    expect(link?.getAttribute('aria-current')).toBe('page');
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(container.querySelector(mobile ? '[data-testid="featured-page-mobile"]' : '[data-testid="featured-page"]')).not.toBeNull();
    expect(mocks.sessions.switchTo).not.toHaveBeenCalled();
  });

  it('restores the workspace and canonical on Back and Forward without pushing', async () => {
    mocks.isMobile = false;
    const canonical = document.createElement('link');
    canonical.rel = 'canonical';
    canonical.href = 'https://www.oddenova.com/';
    document.head.append(canonical);
    const originalTitle = document.title;
    document.title = 'Studio';
    setLanguagePreference('en');
    try {
      await renderApp();
      const explore = container.querySelector<HTMLAnchorElement>('a[href="/explore"]')!;
      const settings = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navSettings')}"]`)!;
      await act(async () => settings.click());
      await act(async () => explore.click());
      const depth = history.length;
      await act(async () => explore.click());
      expect(canonical.href).toBe('https://www.oddenova.com/explore');
      expect(document.title).toBe('Featured Music | oddeNova');
      act(() => setLanguagePreference('zh'));
      expect(document.title).toBe('精选音乐 | oddeNova');
      await act(async () => history.back());
      expect(settings.getAttribute('aria-current')).toBe('page');
      expect(canonical.href).toBe('https://www.oddenova.com/');
      expect(document.title).toBe('Studio');
      await act(async () => history.forward());
      expect(document.title).toBe('精选音乐 | oddeNova');
      act(() => setLanguagePreference('en'));
      expect(document.title).toBe('Featured Music | oddeNova');
      expect(explore.getAttribute('aria-current')).toBe('page');
      expect(history.length).toBe(depth);
      await act(async () => settings.click());
      const home = container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navHome')}"]`)!;
      await act(async () => home.click());
      await act(async () => history.back());
      expect(explore.getAttribute('aria-current')).toBe('page');
      await act(async () => history.forward());
      expect(home.getAttribute('aria-current')).toBe('page');
    } finally {
      act(() => setLanguagePreference('system'));
      document.title = originalTitle;
      canonical.remove();
    }
  });

  it('keeps the studio playing across Explore and retains parameters', async () => {
    window.history.replaceState({ source: 'test' }, '', '/?demo=true#section');
    mocks.isMobile = false;
    mocks.strudel.isPlaying = true;
    await renderApp();
    const drafts = mocks.sidebarProps?.pendingDrafts;
    expect(drafts).toBeDefined();
    mocks.strudel.code = 'unsaved edits';
    mocks.strudel.stop.mockClear();

    const navButton = (labelKey: 'navFeatured' | 'navHome' | 'navSettings') =>
      container.querySelector<HTMLElement>(`[aria-label="${t(labelKey)}"]`);

    expect(navButton('navFeatured')?.getAttribute('href')).toBe('/explore');
    await act(async () => navButton('navFeatured')?.click());
    expect(location.pathname + location.search + location.hash).toBe('/explore?demo=true#section');
    expect(history.state.source).toBe('test');
    expect(mocks.strudel.stop).not.toHaveBeenCalled();

    mocks.strudel.stop.mockClear();
    await act(async () => {
      navButton('navHome')?.click();
      await Promise.resolve();
    });
    expect(location.pathname + location.search + location.hash).toBe('/?demo=true#section');
    expect(mocks.strudel.stop).not.toHaveBeenCalled();

    expect(mocks.sidebarProps?.pendingDrafts).toBe(drafts);
    expect(mocks.strudel.code).toBe('unsaved edits');
    expect(mocks.sessions.switchTo).not.toHaveBeenCalled();
    await act(async () => {
      navButton('navSettings')?.click();
      await Promise.resolve();
    });
    expect(mocks.strudel.stop).toHaveBeenCalled();
  });

  it('applies a bridge revision by stopping old audio, replacing code, and never autoplaying', async () => {
    mocks.strudel.isPlaying = true;
    await renderApp();
    expect(mocks.bridgeOptions?.isBusy).toBe(false);
    mocks.strudel.stop.mockClear();
    mocks.strudel.setCode.mockClear();
    mocks.strudel.play.mockClear();

    act(() => {
      (mocks.bridgeOptions?.presentAppliedSnapshot as (snapshot: unknown, result: unknown, presentation: unknown) => void)({
        protocolVersion: 2,
        source: 'oddenova-strudel-skill',
        projectId: 'p-1',
        revision: 2,
        title: 'Piece',
        code: 'stack(s("sd"))',
        messages: [],
        contentHash: 'hash',
      }, { outcome: 'updated', sessionId: 's-1' }, { reason: 'new-skill-version' });
    });

    expect(mocks.strudel.stop).toHaveBeenCalledTimes(1);
    expect(mocks.strudel.setCode).toHaveBeenCalledWith('stack(s("sd"))');
    expect(mocks.strudel.play).not.toHaveBeenCalled();
    mocks.strudel.isPlaying = false;
  });

  it('passes the session hook exact rebind callback into the Bridge hook', async () => {
    await renderApp();
    expect(mocks.bridgeOptions?.rebindSession).toBe(mocks.sessions.rebindOddeNovaBridgeSession);
  });

  it('repaints the system\'s own chrome for whichever page is in front of the reader', async () => {
    localStorage.setItem('vibe_theme', 'dark');
    document.head.querySelector('meta[name="theme-color"]')?.remove();
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.append(meta);
    mocks.isMobile = false;

    try {
      await renderApp();

      const chromeVar = () => document.documentElement.style.getPropertyValue('--browser-chrome-color');
      const navButton = (labelKey: 'navFeatured' | 'navHome' | 'navFavorites') =>
        container.querySelector<HTMLElement>(`[aria-label="${t(labelKey)}"]`);

      // The studio's own colour, on the page the app always opens on.
      expect(meta.content).toBe('#0D0D0D');
      expect(chromeVar()).toBe('#0D0D0D');

      // Featured stands on its own ground, and the system's own strips follow
      // it there — this is the fix: they used to stay on the studio's colour.
      await act(async () => {
        navButton('navFeatured')?.click();
        await Promise.resolve();
      });
      expect(meta.content).toBe('#05070a');
      expect(chromeVar()).toBe('#05070a');

      // Favorites shares the studio's ground, not Featured's.
      await act(async () => {
        navButton('navHome')?.click();
        await Promise.resolve();
      });
      expect(meta.content).toBe('#0D0D0D');
    } finally {
      localStorage.removeItem('vibe_theme');
      meta.remove();
      document.documentElement.style.removeProperty('--browser-chrome-color');
    }
  });

  it('asks for the device readings from the press that opens the shelf, before it opens', async () => {
    mocks.isMobile = true;
    /* iOS hands out the readings only after a request made from inside a real
       gesture. Entering the shelf from the drawer and then only *turning* the
       phone produces no further gesture — so the row that opens the page is the
       gesture, and the ask goes out on it rather than waiting for a touch that
       may never come. Started, not awaited: an await here would spend the
       activation the request needs. */
    const requestPermission = vi.fn(async () => 'granted');
    vi.stubGlobal('DeviceOrientationEvent', Object.assign(
      function DeviceOrientationEvent() {},
      { requestPermission },
    ));
    resetDeviceTiltStateForTests();
    await renderApp();

    const row = [...container
      .querySelectorAll<HTMLElement>('[data-testid="mobile-nav-drawer"] :is(button, a)')]
      .find((button) => button.textContent?.includes(t('navFeatured')))!;
    expect(row).not.toBeUndefined();

    await act(async () => {
      row.click();
      await Promise.resolve();
    });

    expect(row.getAttribute('href')).toBe('/explore');
    expect(location.pathname).toBe('/explore');
    expect(requestPermission).toHaveBeenCalledTimes(1);
    /* And the shelf opened without waiting on the answer — the highlight going
       out is the studio no longer being the page in front of the reader. */
    expect(mocks.historyProps?.currentId).toBeNull();

    resetDeviceTiltStateForTests();
    vi.unstubAllGlobals();
  });

  it('drops the history highlight when a phone leaves the studio, and gets it back on return', async () => {
    mocks.isMobile = true;
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    mocks.cloudLibrary.history.items = [{ id: 's-1', title: 'Session', updatedAt: 1 }];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    await renderApp();
    const activeStudio = () => container.querySelector('[data-mobile-studio-viewport="active"]');

    /* A phone navigates from the drawer: there is no PrimaryNav on this layout,
       and these rows are the only way to either gallery. */
    const goToGallery = async (label: string) => {
      const row = [...container
        .querySelectorAll<HTMLElement>('[data-testid="mobile-nav-drawer"] :is(button, a)')]
        .find((button) => button.textContent?.includes(label));
      expect(row).not.toBeUndefined();
      await act(async () => {
        row?.click();
        await Promise.resolve();
      });
    };

    expect(mocks.historyProps?.currentId).toBe('s-1');
    expect(activeStudio()).not.toBeNull();

    /* The studio stays mounted behind a gallery and keeps holding the
       conversation — which is what the list used to read, and why a row stayed
       lit on a page it had nothing to do with. The session itself is untouched:
       nothing switches away, nothing is cleared. */
    await goToGallery(t('navFavorites'));
    expect(mocks.historyProps?.currentId).toBeNull();
    expect(activeStudio()).toBeNull();
    expect(mocks.sessions.switchTo).not.toHaveBeenCalled();

    await goToGallery(t('navFeatured'));
    expect(mocks.historyProps?.currentId).toBeNull();
    expect(activeStudio()).toBeNull();
    expect(mocks.sessions.switchTo).not.toHaveBeenCalled();

    // Picking a row out of the drawer carries the shell back to the studio
    // first, and the highlight follows the conversation that actually opens.
    await act(async () => {
      (mocks.historyProps!.onSwitch as (id: string) => void)('s-1');
      await Promise.resolve();
    });
    expect(mocks.historyProps?.currentId).toBe('s-1');
    expect(activeStudio()).not.toBeNull();
  });

  it.each(['s("bd sd")', ''])(
    'routes a manual editor change (%s) through setManualCode',
    async (code) => {
      await renderApp();
      mocks.sessions.setManualCode.mockClear();
      mocks.strudel.code = code;

      await renderApp();

      expect(mocks.sessions.setManualCode).toHaveBeenCalledWith(code, 's-1');
    },
  );

  it('does not route editor changes through the manual path while the Agent is loading', async () => {
    await renderApp();
    const setLoadingSessions = mocks.agentRunnerConfig?.setLoadingSessions as
      | ((value: Set<string>) => void)
      | undefined;
    expect(setLoadingSessions).toBeDefined();

    act(() => {
      setLoadingSessions?.(new Set(['s-1']));
    });
    mocks.sessions.setManualCode.mockClear();
    mocks.strudel.code = 's("hh")';
    await renderApp();

    expect(mocks.sessions.setManualCode).not.toHaveBeenCalled();
  });

  it('persists and flushes the latest editor code before playing', async () => {
    await renderApp();
    mocks.strudel.code = 's("bd sd")';
    await renderApp();
    mocks.sessions.setManualCode.mockClear();
    mocks.sessions.flushCloudSaves.mockClear();
    mocks.strudel.play.mockClear();

    await act(async () => {
      await (mocks.codePanelProps?.onPlay as (() => Promise<void>))();
    });

    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("bd sd")', 's-1');
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
    const manualOrder = mocks.sessions.setManualCode.mock.invocationCallOrder[0];
    const flushOrder = mocks.sessions.flushCloudSaves.mock.invocationCallOrder[0];
    const playOrder = mocks.strudel.play.mock.invocationCallOrder[0];
    expect(manualOrder).toBeLessThan(flushOrder);
    expect(flushOrder).toBeLessThan(playOrder);
  });

  /* The whole point of the preview state. An edit the typist has not committed
     lives in one place — the session's code — and going back to listen to an
     earlier take used to walk straight over it: play() puts its argument in the
     editor, and the mirror below wrote the editor back to the session. */
  describe('reading an older take', () => {
    const older = 's("bd")';
    const edit = 's("bd sd hh")';

    const playSegment = () =>
      mocks.sidebarProps?.onPlaySegment as (segmentId: string, code: string) => void;

    async function withUnsavedEdit() {
      mocks.isMobile = false;
      await renderApp();
      mocks.strudel.code = edit;
      await renderApp();
      mocks.sessions.currentSession = { ...mocks.session, code: edit };
      await renderApp();
      mocks.sessions.setManualCode.mockClear();
      mocks.strudel.setCode.mockClear();
      mocks.strudel.setReadOnly.mockClear();
    }

    it('leaves the unsaved edit where it is while an older take is on screen', async () => {
      await withUnsavedEdit();

      await act(async () => { playSegment()('assistant-1', older); });
      // The editor went to look at the older take...
      expect(mocks.strudel.play).toHaveBeenCalledWith(older, 'history', expect.any(Object), undefined, undefined);
      mocks.strudel.code = older;
      await renderApp();

      // ...and the draft did not follow it. Nothing wrote the older take back
      // over the session's code, which is where the edit lives.
      expect(mocks.sessions.setManualCode).not.toHaveBeenCalled();
      expect(mocks.sidebarProps?.draftCode).toBe(edit);
    });

    it('refuses edits for as long as it is showing one', async () => {
      await withUnsavedEdit();

      await act(async () => { playSegment()('assistant-1', older); });
      await renderApp();
      expect(mocks.strudel.setReadOnly).toHaveBeenLastCalledWith(true);

      await act(async () => { playSegment()(DRAFT_SEGMENT_ID, edit); });
      await renderApp();
      expect(mocks.strudel.setReadOnly).toHaveBeenLastCalledWith(false);
    });

    it('hands the edit back when the draft\'s own key is pressed', async () => {
      await withUnsavedEdit();
      await act(async () => { playSegment()('assistant-1', older); });
      mocks.strudel.code = older;
      await renderApp();
      mocks.strudel.setCode.mockClear();

      await act(async () => { playSegment()(DRAFT_SEGMENT_ID, edit); });
      await renderApp();

      expect(mocks.strudel.setCode).toHaveBeenCalledWith(edit);
      expect(mocks.strudel.play).toHaveBeenLastCalledWith(edit, 'history', expect.any(Object), undefined, undefined);
    });

    it('says the window is read-only, and offers the way back', async () => {
      await withUnsavedEdit();
      expect(mocks.codePanelProps?.previewing).toBe(false);

      await act(async () => { playSegment()('assistant-1', older); });
      mocks.strudel.code = older;
      await renderApp();
      expect(mocks.codePanelProps?.previewing).toBe(true);

      mocks.strudel.setCode.mockClear();
      await act(async () => { (mocks.codePanelProps?.onExitPreview as (() => void))(); });
      await renderApp();

      expect(mocks.strudel.setCode).toHaveBeenCalledWith(edit);
      expect(mocks.codePanelProps?.previewing).toBe(false);
    });

    it('plays the latest take as the draft when nothing has been edited since', async () => {
      await withUnsavedEdit();

      await act(async () => { playSegment()('assistant-1', edit); });
      await renderApp();

      expect(mocks.strudel.play).toHaveBeenLastCalledWith(edit, 'history', expect.any(Object), undefined, undefined);
      expect(mocks.codePanelProps?.previewing).toBe(false);
      expect(mocks.strudel.setReadOnly).not.toHaveBeenCalledWith(true);
    });

    it('takes the reading back to the draft before a turn works on it', async () => {
      await withUnsavedEdit();
      await act(async () => { playSegment()('assistant-1', older); });
      mocks.strudel.code = older;
      await renderApp();
      mocks.strudel.setCode.mockClear();

      await act(async () => {
        await (mocks.sidebarProps?.onSendText as ((text: string, entryPoint: string) => Promise<unknown>))('再响一点', 'text');
      });
      await renderApp();

      expect(mocks.strudel.setCode).toHaveBeenCalledWith(edit);
    });
  });

  it('checkpoints the live editor code before creating an account favorite', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const cloudSummary = { id: 's-1', title: 'Session', updatedAt: 1 };
    mocks.cloudLibrary.history.items = [cloudSummary];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.isMobile = false;
    await renderApp();
    mocks.strudel.code = 's("bd, hh*8")';
    await renderApp();
    mocks.sessions.setManualCode.mockClear();
    mocks.sessions.flushCloudSaves.mockClear();
    mocks.cloudLibrary.favoriteSession.mockClear();
    mocks.sessions.newSession.mockClear();

    await act(async () => {
      await (mocks.sidebarProps?.onFavoriteSession as ((id: string) => Promise<void>))('s-1');
    });

    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("bd, hh*8")', 's-1');
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
    expect(mocks.cloudLibrary.favoriteSession).toHaveBeenCalledWith(cloudSummary);
    expect(mocks.sessions.flushCloudSaves.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.cloudLibrary.favoriteSession.mock.invocationCallOrder[0]);
    expect(mocks.sessions.newSession).toHaveBeenCalledOnce();
  });

  it('does not replace the Studio conversation when favoriting another account history entry', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const other = {
      id: 's-2',
      title: 'Other session',
      updatedAt: 2,
    };
    mocks.cloudLibrary.history.items = [other];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    mocks.isMobile = false;
    await renderApp();
    mocks.sessions.newSession.mockClear();
    mocks.cloudLibrary.favoriteSession.mockClear();

    await act(async () => {
      await (mocks.sidebarProps?.onFavoriteSession as ((id: string) => Promise<void>))('s-2');
    });

    expect(mocks.cloudLibrary.favoriteSession).toHaveBeenCalledWith(other);
    expect(mocks.sessions.newSession).not.toHaveBeenCalled();
  });

  it('opens only the selected favorite script in a new Studio session', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const favorite = {
      id: 'favorite-1',
      sourceSessionId: 's-1',
      sessionId: 's-1',
      title: 'Session',
      favoritedAt: 100,
      turns: [{ id: 'a-1', role: 'assistant' as const, text: '完成', code: 's("hh")' }],
      messages: [{ id: 'a-1', role: 'assistant' as const, content: '完成', code: 's("hh")', timestamp: 1 }],
      code: 's("bd")',
    };
    mocks.favorites.favorites = [favorite];
    mocks.favorites.sourceSessionIds = new Set(['s-1']);
    mocks.cloudLibrary.favorites.items = [{
      id: 's-1', title: 'Session', updatedAt: 1, favoritedAt: 100,
    }];
    mocks.cloudLibrary.favorites.initialStatus = 'ready';
    mocks.cloudLibrary.details.set('s-1', {
      updatedAt: 1,
      session: {
        id: 's-1', title: 'Session', code: 's("bd")', messages: favorite.messages,
        createdAt: 1, updatedAt: 1, favoritedAt: 100,
      },
    });
    mocks.isMobile = false;
    await renderApp();

    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[aria-label="${t('navFavorites')}"]`)?.click();
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[data-favorites-chip="a-1"]')?.click();
    });
    const open = container.querySelector<HTMLButtonElement>(
      '[data-testid="favorites-script-open-in-studio"]',
    );
    expect(open).not.toBeNull();
    await act(async () => { open?.click(); });

    expect(mocks.sessions.importSession).toHaveBeenCalledWith({
      title: t('newSessionTitle'),
      code: 's("hh")',
      messages: [expect.objectContaining({
        role: 'assistant',
        content: 'greeting',
        isGreeting: true,
      })],
    });
  });

  it('keeps the mobile studio inside the visual viewport as the keyboard opens and closes', async () => {
    mocks.isMobile = true;
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      offsetLeft: 0,
      width: 390,
      height: 780,
    });
    vi.stubGlobal('visualViewport', viewport);
    try {
      await renderApp();
      const studio = container.querySelector<HTMLElement>('[data-mobile-studio-viewport="active"]')!;
      const composer = studio.querySelector<HTMLElement>('[data-mobile-bottom-bar]')!;
      expect(studio.querySelector('[data-testid="mobile-code-key"]')).not.toBeNull();
      expect(studio.style.height).toBe('780px');

      act(() => {
        viewport.height = 455;
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(studio.style.height).toBe('455px');

      act(() => {
        viewport.offsetTop = 84;
        viewport.dispatchEvent(new Event('scroll'));
      });
      expect(studio.style.top).toBe('84px');
      expect(composer.style.transform).toBe('');

      act(() => {
        viewport.offsetTop = 0;
        viewport.height = 780;
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(studio.style.top).toBe('0px');
      expect(studio.style.height).toBe('780px');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /* The phone keeps the code behind one key, so the key has to say whether
     there is anything behind it. */
  it('lights the mobile code key while there is a piece to open', async () => {
    mocks.isMobile = true;
    mocks.strudel.code = '';
    await renderApp();
    const key = () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-code-key"]');

    expect(key()?.className).toContain('text-text-secondary');
    expect(key()?.className).not.toContain('text-brand-accent');

    mocks.strudel.code = 's("bd*4")';
    await renderApp();

    expect(key()?.className).toContain('text-brand-accent');
    expect(key()?.getAttribute('data-has-code')).toBe('true');
    // Still the same key, doing the same thing.
    expect(key()?.getAttribute('aria-label')).toBe(t('expandCode'));
  });

  it('dismisses the mobile code window without stopping playback', async () => {
    mocks.isMobile = true;
    mocks.strudel.isPlaying = true;
    await renderApp();

    const sheet = container.querySelector<HTMLElement>('[data-testid="mobile-code-sheet"]')!;
    const backdrop = sheet.querySelector<HTMLElement>('[data-testid="mobile-code-sheet-scrim"]')!;
    const topGap = sheet.querySelector<HTMLElement>('[data-testid="mobile-code-sheet-top-gap"]')!;
    const close = sheet.querySelector<HTMLButtonElement>(`button[aria-label="${t('close')}"]`)!;

    mocks.strudel.stop.mockClear();
    for (const target of [backdrop, topGap, close]) {
      mocks.setCodeSheetOpen.mockClear();
      act(() => target.click());
      expect(mocks.setCodeSheetOpen).toHaveBeenCalledWith(false);
      expect(mocks.setCodeSheetOpen).toHaveBeenCalledTimes(1);
      expect(mocks.strudel.stop).not.toHaveBeenCalled();
    }
    mocks.strudel.isPlaying = false;
  });

  it('persists and flushes the outgoing code when creating a new session', async () => {
    mocks.isMobile = false;
    await renderApp();
    mocks.strudel.code = '';
    await renderApp();
    mocks.sessions.setManualCode.mockClear();

    act(() => {
      (mocks.sidebarProps?.onNewSession as (() => void))();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('', 's-1');
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
    expect(mocks.sessions.newSession).toHaveBeenCalledOnce();
  });

  it('waits for the outgoing flush before creating a new session', async () => {
    let releaseFlush!: () => void;
    mocks.sessions.flushCloudSaves.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => {
        releaseFlush = () => resolve(undefined);
      }),
    );
    mocks.isMobile = false;
    await renderApp();

    let transition!: Promise<void>;
    act(() => {
      transition = (mocks.sidebarProps?.onNewSession as (() => Promise<void>))();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.sessions.newSession).not.toHaveBeenCalled();

    await act(async () => {
      releaseFlush();
      await transition;
    });
    expect(mocks.sessions.newSession).toHaveBeenCalledOnce();
  });

  it('persists and flushes the outgoing code when switching sessions', async () => {
    mocks.isMobile = false;
    await renderApp();
    mocks.strudel.code = 's("hh")';
    await renderApp();
    mocks.sessions.setManualCode.mockClear();

    act(() => {
      (mocks.sidebarProps?.onSwitchSession as ((id: string) => void))('s-2');
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("hh")', 's-1');
    expect(mocks.sessions.flushCloudSaves).toHaveBeenCalledWith('s-1');
    expect(mocks.sessions.switchTo).toHaveBeenCalledWith('s-2');
  });

  it('waits for the outgoing flush before switching sessions', async () => {
    let releaseFlush!: () => void;
    mocks.sessions.flushCloudSaves.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => {
        releaseFlush = () => resolve(undefined);
      }),
    );
    mocks.isMobile = false;
    await renderApp();

    let transition!: Promise<void>;
    act(() => {
      transition = (mocks.sidebarProps?.onSwitchSession as ((id: string) => Promise<void>))('s-2');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.sessions.switchTo).not.toHaveBeenCalled();

    await act(async () => {
      releaseFlush();
      await transition;
    });
    expect(mocks.sessions.switchTo).toHaveBeenCalledWith('s-2');
  });

  it('switches mobile history immediately while the outgoing cloud write is pending', async () => {
    const held = heldAccountSession(20);
    mocks.isMobile = true;
    let release!: () => void;
    mocks.sessions.flushCloudSaves.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    }));
    await renderApp();
    await act(async () => {
      (mocks.historyProps!.onSwitch as (id: string) => void)(held.id);
    });
    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(held.id);
    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("bd")', 's-1');
    await act(async () => release());
  });

  it('invalidates a delayed mobile refresh immediately when branching', async () => {
    const held = heldAccountSession(20, 40);
    mocks.isMobile = true;
    let release!: (session: Session) => void;
    mocks.cloudLibrary.readSession.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await renderApp();
    await act(async () => { (mocks.historyProps!.onSwitch as (id: string) => void)(held.id); });
    act(() => { (mocks.conversationProps!.onBranch as (id: string) => void)('answer'); });
    expect(mocks.sessions.branchFromMessage).toHaveBeenCalledWith('answer');
    mocks.strudel.setCode.mockClear();
    await act(async () => { release({ ...held, updatedAt: 40, code: 'late' }); });
    expect(mocks.sessions.acceptCloudDetail).not.toHaveBeenCalled();
    expect(mocks.strudel.setCode).not.toHaveBeenCalledWith('late');
  });

  it('never activates a stale mobile refresh after navigation to a different working copy', async () => {
    const held = heldAccountSession(20, 40);
    mocks.isMobile = true;
    let release!: (session: Session) => void;
    mocks.cloudLibrary.readSession.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await renderApp();
    const select = mocks.historyProps!.onSwitch as (id: string) => void;
    await act(async () => { select(held.id); });
    await act(async () => { select(mocks.session.id); });
    await act(async () => { release({ ...held, updatedAt: 40 }); });
    expect(mocks.cloudLibrary.openSession).not.toHaveBeenCalled();
    expect(mocks.sessions.acceptCloudDetail).not.toHaveBeenCalled();
    expect(mocks.sessions.switchTo).toHaveBeenLastCalledWith(mocks.session.id);
  });

  it('keeps the last mobile selection when cloud reads resolve in reverse order', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    const first = { id: 'remote-a', title: 'Remote A', updatedAt: 10 };
    const last = { id: 'remote-b', title: 'Remote B', updatedAt: 10 };
    mocks.cloudLibrary.history.items = [first, last];
    mocks.cloudLibrary.history.initialStatus = 'ready';
    let resolveFirst!: (session: Session) => void;
    let resolveLast!: (session: Session) => void;
    mocks.cloudLibrary.readSession
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveLast = resolve; }));
    await renderApp();
    await act(async () => {
      (mocks.historyProps!.onSwitch as (id: string) => void)(first.id);
      (mocks.historyProps!.onSwitch as (id: string) => void)(last.id);
    });
    const lastDetail = { ...last, code: 's("hh")', messages: [], createdAt: 1 };
    await act(async () => resolveLast(lastDetail));
    await act(async () => resolveFirst({ ...first, code: 's("bd")', messages: [], createdAt: 1 }));
    expect(mocks.sessions.acceptCloudDetail).toHaveBeenCalledTimes(1);
    expect(mocks.sessions.acceptCloudDetail).toHaveBeenCalledWith(lastDetail, { activate: false });
    expect(mocks.sessions.switchTo).toHaveBeenCalledTimes(1);
    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(last.id);
  });

  it('does not let a late mobile favorite completion leave a newer history selection', async () => {
    const held = heldAccountSession(20);
    mocks.isMobile = true;
    const source = { id: mocks.session.id, title: mocks.session.title, updatedAt: 1 };
    mocks.cloudLibrary.history.items.push(source);
    let finishFavorite!: (summary: FavoriteSummary) => void;
    mocks.cloudLibrary.favoriteSession.mockImplementationOnce(() => new Promise((resolve) => {
      finishFavorite = resolve;
    }));
    await renderApp();
    await act(async () => {
      (mocks.historyProps!.onFavorite as (id: string) => void)(source.id);
    });
    await act(async () => {
      (mocks.historyProps!.onSwitch as (id: string) => void)(held.id);
    });
    await act(async () => finishFavorite({ ...source, favoritedAt: 100 }));
    expect(mocks.sessions.switchTo).toHaveBeenCalledWith(held.id);
    expect(mocks.sessions.newSession).not.toHaveBeenCalled();
  });

  it('renames another mobile history row without activating it or replacing editor code', async () => {
    const held = heldAccountSession(20);
    mocks.isMobile = true;
    await renderApp();
    mocks.strudel.setCode.mockClear();
    await act(async () => {
      (mocks.historyProps!.onRename as (id: string, title: string) => void)(held.id, 'Renamed');
    });
    expect(mocks.sessions.renameSession).toHaveBeenCalledWith(held.id, 'Renamed');
    expect(mocks.cloudLibrary.openSession).not.toHaveBeenCalled();
    expect(mocks.sessions.switchTo).not.toHaveBeenCalled();
    expect(mocks.strudel.setCode).not.toHaveBeenCalled();
  });

  it('does not save the previous mobile editor code into the incoming session before restoration', async () => {
    await renderApp();
    const incoming = { ...mocks.session, id: 'incoming', code: 's("hh")' };
    mocks.sessions.sessions = [mocks.session, incoming];
    mocks.sessions.currentId = incoming.id;
    mocks.sessions.currentSession = incoming;
    await renderApp();
    mocks.sessions.setManualCode.mockClear();
    // An unrelated session update arrives before the REPL publishes its new code.
    mocks.sessions.currentSession = { ...incoming, code: 's("hh").gain(.8)' };
    await renderApp();
    expect(mocks.sessions.setManualCode).not.toHaveBeenCalled();
    mocks.strudel.code = incoming.code;
    await renderApp();
    mocks.strudel.code = 's("hh").gain(.5)';
    await renderApp();
    expect(mocks.sessions.setManualCode).toHaveBeenCalledWith('s("hh").gain(.5)', incoming.id);
  });

  it('keeps history, editor and input untouched when rollback cannot restore the recording', async () => {
    mocks.isMobile = false;
    mocks.session.messages = [
      { id: 'user-turn', role: 'user', content: 'missing audio', timestamp: 2, humming: hummingRecording() },
    ];
    await renderApp();
    const previousImages = mocks.sidebarProps?.prefillImages;
    const previousText = mocks.sidebarProps?.prefill;
    mocks.sessions.setCurrentCode.mockClear();
    await act(async () => {
      await (mocks.sidebarProps?.onRollback as (id: string) => Promise<void>)('user-turn');
    });
    expect(mocks.sessions.truncate).not.toHaveBeenCalled();
    expect(mocks.sessions.checkpointSession).not.toHaveBeenCalled();
    expect(mocks.sessions.setCurrentCode).not.toHaveBeenCalled();
    expect(mocks.sidebarProps?.prefill).toBe(previousText);
    expect(mocks.sidebarProps?.prefillImages).toBe(previousImages);
  });

  it('hands the previous code and target to the atomic rollback', async () => {
    mocks.isMobile = false;
    mocks.session.messages = [
      { id: 'assistant-code', role: 'assistant', content: 'old', code: 's("bd")', timestamp: 1 },
      { id: 'user-turn', role: 'user', content: 'change it', timestamp: 2 },
    ];
    await renderApp();

    await act(async () => {
      await (mocks.sidebarProps?.onRollback as ((id: string) => Promise<void>))('user-turn');
    });

    expect(mocks.sessions.rollback).toHaveBeenCalledWith(mocks.session, 'user-turn', 's("bd")', expect.any(Function));
    expect(mocks.sessions.truncate).not.toHaveBeenCalled();
  });

  it('retries locally and accepts an immediate send even while the discarded turn is still stopping', async () => {
    const mode = vi.spyOn(codexMode, 'isCodexMode').mockReturnValue(true);
    const stage = vi.spyOn(rollback, 'stageCodexRollback').mockImplementation(() => {});
    const sync = vi.spyOn(rollback, 'queueCodexRollback').mockReturnValue(new Promise<void>(() => {}));
    const flush = vi.spyOn(rollback, 'flushCodexRollbacks').mockReturnValue(new Promise<void>(() => {}));
    let finish!: () => void;
    const previous = new Promise<void>(resolve => { finish = resolve; });
    mocks.runAgent.mockImplementationOnce(input => { input.submission?.onAccepted?.(); return previous; });
    try {
      mocks.isMobile = false;
      mocks.session.messages = [
        { id: 'old', role: 'assistant', content: 'old', code: 's("bd")', timestamp: 1 },
        { id: 'user-turn', role: 'user', content: 'change it', codexTurnId: 'attempt', timestamp: 2 },
        { id: 'answer', role: 'assistant', content: 'new', code: 's("hh")', timestamp: 3 },
      ];
      await renderApp();
      await act(async () => {
        void (mocks.sidebarProps?.onRetry as (id: string) => Promise<void>)('answer');
      });
      expect(stage).toHaveBeenCalledWith(expect.any(String), 's-1', ['user-turn'], ['attempt']);
      expect(mocks.sessions.truncateAndEdit).not.toHaveBeenCalled();
      expect(mocks.runAgent).toHaveBeenCalledWith(expect.objectContaining({
        messageId: 'user-turn', initialCode: 's("bd")', skipAddMessage: true,
      }));
      await act(async () => {
        (mocks.sidebarProps?.onRollback as (id: string) => void)('user-turn');
      });
      await act(async () => {
        void (mocks.sidebarProps?.onSendText as (text: string, entry: string) => Promise<void>)('new idea', 'text');
      });
      expect(mocks.runAgent).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'new idea' }));
      expect(flush).not.toHaveBeenCalled();
    } finally {
      finish();
      flush.mockRestore();
      sync.mockRestore();
      stage.mockRestore();
      mode.mockRestore();
    }
  });

  it('restores the code, chat and input while the Codex sandbox is still pending', async () => {
    const mode = vi.spyOn(codexMode, 'isCodexMode').mockReturnValue(true);
    const sync = vi.spyOn(rollback, 'queueCodexRollback').mockReturnValue(new Promise<void>(() => {}));
    try {
      mocks.isMobile = false;
      mocks.session.messages = [
        { id: 'old', role: 'assistant', content: 'old', code: 's("bd")', timestamp: 1 },
        { id: 'user-turn', role: 'user', content: 'change it', timestamp: 2 },
        { id: 'new', role: 'assistant', content: 'new', code: 's("hh")', revisionId: 'rev-older', timestamp: 3 },
        { id: 'later', role: 'user', content: 'again', codexTurnId: 'newer', timestamp: 4 },
      ];
      await renderApp();
      await act(async () => {
        (mocks.sidebarProps?.onRollback as (id: string) => void)('user-turn');
      });
      expect(sync).toHaveBeenCalledWith(expect.any(String), 's-1', ['user-turn', 'later'], undefined, ['older', 'newer']);
      expect(mocks.strudel.setCode).toHaveBeenCalledWith('s("bd")');
      expect(mocks.sessions.rollback).toHaveBeenCalledWith(mocks.session, 'user-turn', 's("bd")', expect.any(Function));
      expect(mocks.sidebarProps?.prefill).toBe('change it');
    } finally {
      sync.mockRestore();
      mode.mockRestore();
    }
  });

  it('hands the rolled-back instruction to the input without waiting for the cloud', async () => {
    mocks.isMobile = false;
    mocks.session.messages = [
      { id: 'assistant-code', role: 'assistant', content: 'old', code: 's("bd")', timestamp: 1 },
      { id: 'user-turn', role: 'user', content: 'change it', timestamp: 2 },
    ];
    await renderApp();

    await act(async () => {
      await (mocks.sidebarProps?.onRollback as ((id: string) => Promise<void>))('user-turn');
    });

    expect(mocks.sessions.checkpointSession).not.toHaveBeenCalled();
    // The text is back in the input all the same, ready to be typed over.
    expect(mocks.sidebarProps?.prefill).toBe('change it');
  });

  it('passes only manual save state to Code Plane without overstating fallback storage', async () => {
    mocks.auth.user = { id: 'user-1', email: 'listener@example.com' };
    mocks.sessions.currentSyncStatus = 'synced';
    mocks.sessions.currentManualSyncStatus = 'offline';
    mocks.sessions.isPersistent = false;
    await renderApp();

    expect(mocks.codePanelProps).toMatchObject({
      syncStatus: 'retrying',
      showSyncStatus: true,
    });
  });

  it('hides manual save state while the Agent is loading', async () => {
    mocks.sessions.currentManualSyncStatus = 'saving';
    await renderApp();
    const setLoadingSessions = mocks.agentRunnerConfig?.setLoadingSessions as
      | ((value: Set<string>) => void)
      | undefined;
    expect(setLoadingSessions).toBeDefined();

    act(() => {
      setLoadingSessions?.(new Set(['s-1']));
    });

    expect(mocks.codePanelProps).toMatchObject({
      syncStatus: 'saving',
      showSyncStatus: false,
    });
  });
});
