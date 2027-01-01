import { isExplorePath } from '../shared/explore';
import { applyExploreMetadata, currentPage, navigateWorkspace, syncWorkspaceMetadata } from './lib/explore-navigation';
import { analyticsContext, analyticsMessageTurn, setAnalyticsWorkspace } from './lib/analytics-context';
import { emitTelemetry } from './lib/telemetry';
import { ownImage, type ImageAttachment } from './lib/image-attachments';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { chordNotes, noteNameOf, soundForLayer, strudelNoteName, voiceForChord, voiceForNote } from './lib/note-voice';
import type { CandidateSound } from './lib/conversation-sounds';
import { isAbortError, mapTurnSubmissionErrorKey, TurnSubmissionError } from './lib/errors';
import { DRAFT_SEGMENT_ID, codeBeforeMessage } from './lib/draft-diff';
import CodePanel from './components/studio/CodePanel';
import Sidebar from './components/conversation/Sidebar';
import StudioVisualizer from './components/studio/StudioVisualizer';
import VizPlaceholder from './components/studio/VizPlaceholder';
import { useStrudel } from './hooks/useStrudel';
import { useArrangeView } from './hooks/useArrangeView';
import {
  makeGreetingMessage,
  useSessions,
  type OddeNovaBridgeImportBinding,
  type OddeNovaBridgeImportContext,
  type OddeNovaBridgeImportResult,
} from './hooks/useSessions';
import type { AnyOddeNovaBridgeSnapshot } from './lib/oddenova-bridge';
import { normalizeOddeNovaBridgeBaseUrl } from './lib/oddenova-bridge';
import { resolveBridgeBinding, type BridgePageStateResolution, type OddeNovaBridgeBinding } from './lib/oddenova-bridge-state';
import type { OddeNovaImportPayload } from './lib/oddenova-import';
import { useSuggestions } from './hooks/useSuggestions';
import { useDailySuggestions } from './hooks/useDailySuggestions';
import { fetchMoodContext } from './services/airjelly';
import { generateSongTitle } from './services/song-title';
import { generateConversationTitle } from './services/conversation-title';
import { parseStepwiseChoice } from './services/suggestions';
import type { ConversationTurn } from './services/llm-loader';
import { conversationHistoryBefore, conversationHistoryFromMessages } from './lib/conversation-history';
import { createBatchedAgentProgressHandler } from './lib/agent-progress-handler';
import { isDemoMode, getActiveDemoSet, getDemoMoodInstruction } from './demo/demo-config';
import { getActiveModelConfig, hasApiKeyConfigured } from './services/llm-config';
import { beginLocalAgentTrace, exportLocalAgentTrace, maintainLocalAgentTraces, readLocalAgentTrace } from './lib/local-agent-trace';
import { isLoopbackHost } from './lib/routes';
import { chatOnce } from './services/llm-loader';
import { retryableLazy } from './components/async/retryable-lazy';
import { FeatureLoadBoundary } from './components/async/FeatureLoadBoundary';
import { DownloadIcon, EllipsisIcon, ListIcon, SquareTerminalIcon, XIcon } from './components/icons';
import { parseScore } from './agent/parser';
import { useImportShare } from './hooks/useImportShare';
import { useOddeNovaImport } from './hooks/useOddeNovaImport';
import { useOddeNovaBridge, type OddeNovaBridgePresentationReason } from './hooks/useOddeNovaBridge';
import { useReplay } from './hooks/useReplay';
import { useAgentRunner } from './hooks/useAgentRunner';
import { useHummingInput } from './hooks/useHummingInput';
import { useVideoDemo } from './hooks/useVideoDemo';
import { useLayout, VIZ_DIVIDER_HEIGHT } from './hooks/useLayout';
import type { TrackRevealTiming } from './components/studio/StudioVisualizer';
import { getPlaybackTimeline } from './lib/strudel-timing';
import ConversationView from './components/conversation/ConversationView';
import ChatInput, { type PendingDrafts } from './components/conversation/ChatInput';
import { ExportPopover, ShareButton } from './components/studio/TopActionBar';
import { useExportPopoverController } from './hooks/useExportPopoverController';
import OddeNovaImportNotice from './components/overlays/OddeNovaImportNotice';
import OddeNovaBridgeNotice from './components/overlays/OddeNovaBridgeNotice';
import { type FavoriteActionKind } from './components/overlays/FavoriteActionDialog';
import PrimaryNav, { type PrimaryNavItem } from './components/nav/PrimaryNav';
import MobileNavDrawer from './components/nav/MobileNavDrawer';
import { isNewSessionTitle, t } from './lib/i18n';
import { useLanguage } from './hooks/useLanguage';
import { getEngineUnavailableMessage } from './lib/engine-status';
import { hasSeenWelcome, markWelcomeSeen } from './lib/welcome-modal';
import type { AgentEntryPoint } from './lib/analytics';
import type { ChatEntryPoint } from './hooks/useChat';
import { useAccountActivity } from './hooks/useAccountActivity';
import type { HummingAttachment } from './types/humming';
import { conversationTitle, type FavoriteConversation } from './lib/favorite-conversations';
import { sessionAsFavorite } from './lib/session-favorites';
import { fullSessionTitle } from './lib/full-session-title';
import { deriveSessionTitle } from './lib/session-title';
import { imageOwner } from './lib/image-owner';
import type { Submission } from './lib/turn-storage';
import { withSessionTurnLock } from './lib/session-turn-lock';
import { useVisualViewportSync } from './hooks/useVisualViewport';
import { useBrowserChromeColor } from './hooks/useBrowserChromeColor';
import { useFeaturedPreview } from './hooks/useFeaturedPreview';
import { featuredPlayer } from './services/featured-player';
import { useFirstCreation, type CreationTurnWriter, type FirstCreation } from './onboarding/useFirstCreation';
import FirstCreationTour, { type TourTarget } from './onboarding/FirstCreationTour';
import MobileFirstCreationTour from './onboarding/MobileFirstCreationTour';
import OnboardingExitHint from './onboarding/OnboardingExitHint';
import { visibleRectOf } from './onboarding/tour-geometry';
import {
  isOnboardingEligible,
  markOnboardingEligible,
  shouldGrantGuestOnboardingEligibility,
} from './onboarding/first-creation-state';
import { ODDENOVA_BRIDGE_BOOTSTRAP_KEY } from './lib/oddenova-bridge';
import { ODDENOVA_IMPORT_HASH_PREFIX } from './lib/oddenova-import';
import { featuredSessionDraft } from './lib/featured-session';
import { FEATURED_PIECES, findFeaturedPiece, type FeaturedPiece } from './lib/featured-pieces';
import { requestDeviceTilt } from './components/featured/featured-device-tilt';
import { useCoverAccent } from './components/featured/featured-accent';
import { type SettingsSection } from './components/settings/SettingsSidebar';
import {
  useResolvedAnimation,
  useStudioAnimationVisible,
  useThemePreference,
} from './hooks/useAppearance';
import { ANIMATION_LABEL_KEYS, THEME_LABEL_KEYS } from './lib/appearance-preferences';
import { useAuth } from './hooks/useAuth';
import { accountInitials } from './lib/account-identity';
import {
  deleteCloudSession,
  getCloudSession,
  saveCloudSession,
} from './services/cloud-session-repository';
import { useCloudSessionLibrary } from './hooks/useCloudSessionLibrary';
import { useSessionActions } from './hooks/useSessionActions';
import type { FavoriteSummary, SessionSummary } from '../shared/session-api';
import {
  deleteSession,
  getAllSessions,
  getSession,
  putSession,
} from './lib/session-storage';
import {
  readSummaryCache,
  writeSummaryCache,
  type CachedSummaries,
} from './lib/session-summary-cache';
import {
  collectImportableGuestSessions,
  getNextImportPromptUserMarker,
  importGuestSessions,
} from './lib/session-import';
import { isOnline } from './lib/network-status';
import { type Session } from './hooks/useSessions';

/**
 * Destinations that take the whole content area, leaving no room for the
 * session column or the divider beside it.
 */
const FULL_WIDTH_PAGES = new Set<PrimaryNavItem>(['featured', 'favorites', 'audition']);

const LazyLocalToolsBubble = import.meta.env.DEV
  ? retryableLazy(() => import('./local-tools/LocalToolsBubble'))
  : null;

// Stable shells keep chunks lazy and renew failed loads on a boundary retry.
const LazyFeaturedPage = retryableLazy(() => import('./components/featured/FeaturedPage'), 'FeaturedPage');
const LazyFavoritesPage = retryableLazy(() => import('./components/favorites/FavoritesPage'), 'FavoritesPage');
const LazyAuditionPage = retryableLazy(() => import('./components/audition/AuditionPage'), 'AuditionPage');
const LazySettingsSidebar = retryableLazy(() => import('./components/settings/SettingsSidebar'), 'SettingsSidebar');
const LazyAppearanceSettingsPanel = retryableLazy(() => import('./components/settings/AppearanceSettingsPanel'), 'AppearanceSettingsPanel');
const LazyAccountModal = retryableLazy(() => import('./components/overlays/AccountModal'), 'AccountModal');
const LazyFavoriteActionDialog = retryableLazy(() => import('./components/overlays/FavoriteActionDialog'), 'FavoriteActionDialog');

/** Neutral block the lazy shells can suspend on; height set by the container. */
function LazyOverlayFallback() {
  return <div className="h-full w-full" aria-hidden="true" />;
}

/** How long the summary cache holds a change before writing it down. */
const SUMMARY_CACHE_WRITE_MS = 1000;

/* A failure this many times running stops asking and hands the rest to the
   ordinary sync queue instead — see the note on guestImportFailureCountRef.
   Two: one automatic attempt on discovery, one manual retry, and then no more
   standing in the reader's way. */
const GUEST_IMPORT_MAX_PROMPTS = 2;

function cloudErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('status' in error)) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

function favoriteNoticeFromSummary(summary: FavoriteSummary): FavoriteConversation {
  return {
    id: summary.id,
    title: summary.title,
    favoritedAt: summary.favoritedAt,
    turns: [],
    sessionId: summary.id,
    sourceSessionId: summary.id,
  };
}

/**
 * The move a conversation has just made, for as long as the dialog reporting
 * it is up.
 *
 * It carries the session itself rather than an id so that a deletion can be
 * undone from what is held here: the entry steps out of the Favorites list the
 * moment the bin is pressed, but nothing is written until the dialog is let go
 * of, which is what makes the undo an undo and not a re-import.
 */
interface FavoriteNotice {
  /**
   * One per move made, and never reused. The notice keeps itself on screen for
   * a few seconds and then lets the move stand; when one move follows another
   * the bar does not leave the page in between, so this is what tells the
   * component it is reporting something new and owes it a fresh few seconds.
   */
  id: number;
  kind: FavoriteActionKind;
  session?: Session;
  favorite: FavoriteConversation;
  /**
   * Whether the move this reports is already done.
   *
   * The desktop notice is half report and half held breath: the release it
   * announces has not been written yet, and letting the bar go is what writes
   * it, which is what makes its undo an undo. The phone asks before it acts
   * instead — see handleReleaseFavorite — so by the time a bar goes up there
   * the move is behind it, and there is nothing left for the dismissal to
   * commit. Saying so here keeps the commit from running a second time on a
   * move that has already been made.
   */
  settled?: boolean;
  /** Snapshot of the cloud row used to commit a deferred favorite change. */
  summary?: FavoriteSummary;
}

export default function App() {
  const { language } = useLanguage();
  const zh = language === 'zh';
  const strudel = useStrudel();
  const [mobileStudioView, setMobileStudioView] = useState<'code' | 'tracks'>('code');
  const auth = useAuth();
  useAccountActivity(auth.user?.id ?? null, auth.loading);
  const cloudRepository = useMemo(() => ({
    saveSession: saveCloudSession,
    getSession: getCloudSession,
    deleteSession: deleteCloudSession,
  }), []);
  const ownerKey = auth.user ? `user:${auth.user.id}` : 'guest';
  const draftCache = useMemo(() => ({ ownerKey, drafts: new Map() as PendingDrafts }), [ownerKey]);
  const [sending, setSending] = useState<Set<string>>(new Set());
  const titleOwnerScope = useMemo(() => Symbol(ownerKey), [ownerKey]);
  const [accountStartToken, setAccountStartToken] = useState(0);
  const lastAuthUserIdRef = useRef<string | null>(null);
  const { isReplaying, replayMessages, replayInputText, startReplay } = useReplay(
    (code) => { strudel.play(code, 'history'); }
  );
  const sessions = useSessions({
    ownerKey,
    syncEnabled: !!auth.user,
    cloud: cloudRepository,
    startNewSessionToken: accountStartToken,
  });
  const dailySuggestionDefaults = useDailySuggestions(zh);
  // Wait for the sign-in state too. Until it resolves the store is the guest's,
  // so a shared piece imported then lands in guest history: after sign-in the
  // guest-history sync carries it up without opening it, and the account opens
  // on a fresh session instead of the piece the link was for.
  const importStatus = useImportShare(
    sessions.importSession,
    !auth.loading && sessions.isReadyForOwner,
  );
  const [loadingSessions, setLoadingSessions] = useState<Set<string>>(new Set());
  const [commitSuggestions, setCommitSuggestions] = useState<string[] | null>(null);
  const [demoStep, setDemoStep] = useState(0);
  const [unreadSessions, setUnreadSessions] = useState<Set<string>>(new Set());
  const [rollbackDraft, setRollbackDraft] = useState<{ scope: string; text: string; images: ImageAttachment[] }>();
  const [inputFocusTrigger, setInputFocusTrigger] = useState(1);
  const [primaryNavItem, setPrimaryNavItem] = useState<PrimaryNavItem>(() => isExplorePath(location.pathname) ? 'featured' : 'home');
  useEffect(() => {
    setAnalyticsWorkspace(primaryNavItem, ownerKey, sessions.currentId);
  }, [primaryNavItem, ownerKey, sessions.currentId]);
  /* First-visit gates for the lazy full-width pages. A page is mounted on its
     first navigation and stays mounted (hidden) from then on — the pre-existing
     hidden-mount semantics; before that visit the JSX is absent entirely, so
     the chunk is never pulled by hovering or by a screen that is not looking. */
  const [featuredVisited, setFeaturedVisited] = useState(primaryNavItem === 'featured');
  const [favoritesVisited, setFavoritesVisited] = useState(false);
  const [auditionVisited, setAuditionVisited] = useState(false);
  const [settingsVisited, setSettingsVisited] = useState(false);
  const mobileNavigationRef = useRef(0);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance');
  // The Featured page opens on a piece rather than on an empty panel; there is
  // no browsing state worth preserving in an unpicked list.
  const [featuredId, setFeaturedId] = useState<string | null>(
    () => FEATURED_PIECES[0]?.id ?? null,
  );
  const [openingFeatured, setOpeningFeatured] = useState(false);
  // Which of Featured's two views is up, and which record if it is the
  // second one. The page owns that; the shell needs it for two reasons — the
  // primary nav breaks apart for the collection and re-forms into a column
  // for a piece, and a phone's own chrome takes the open record's own colour
  // (see useBrowserChromeColor) — so the piece is kept rather than a bare flag.
  const [openFeaturedPiece, setOpenFeaturedPiece] = useState<FeaturedPiece | null>(null);
  const featuredPieceOpen = openFeaturedPiece !== null;
  const featuredAccent = useCoverAccent(openFeaturedPiece?.coverUrl);
  // Mobile only: the code window standing over the Favorites page — see
  // MobileFavoritesPage's onCodeWindowChange and useBrowserChromeColor.
  const [favoritesCodeOpen, setFavoritesCodeOpen] = useState(false);
  const themePreference = useThemePreference();
  const animationPreference = useResolvedAnimation();
  const studioAnimationVisible = useStudioAnimationVisible();
  const [accountOpen, setAccountOpen] = useState(false);
  const [guestImportSessions, setGuestImportSessions] = useState<Session[] | null>(null);
  /* `null` while nothing has gone wrong; otherwise which of the two things
     went wrong, since the dialog reads differently for each — see the render
     below and GUEST_IMPORT_MAX_PROMPTS. */
  const [guestImportError, setGuestImportError] = useState<'offline' | 'rejected' | null>(null);
  const [importingGuestHistory, setImportingGuestHistory] = useState(false);
  const [guestImportGateUserId, setGuestImportGateUserId] = useState<string | null>(null);
  void guestImportGateUserId;
  const guestImportRunningRef = useRef(false);
  /* How many *consecutive* failures the reader has been asked about. The first
     failure gets a dialog with Retry and Later; a second failure right after
     it does not get a second dialog — see importGuestHistory. Zeroed on
     success and whenever a fresh check starts (sign-out, then a different
     account signing in). */
  const guestImportFailureCountRef = useRef(0);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const currentIdRef = useRef<string | null>(sessions.currentId);
  const authUserIdRef = useRef<string | null>(auth.user?.id ?? null);
  authUserIdRef.current = auth.user?.id ?? null;
  const activeTitleOwnerScopeRef = useRef(titleOwnerScope);
  const requestedTitleSessionIdsRef = useRef(new Set<string>());
  useEffect(() => {
    activeTitleOwnerScopeRef.current = titleOwnerScope;
    requestedTitleSessionIdsRef.current.clear();
    return () => {
      if (activeTitleOwnerScopeRef.current === titleOwnerScope) {
        activeTitleOwnerScopeRef.current = Symbol('inactive');
      }
    };
  }, [titleOwnerScope]);
  const skipNextManualSyncSessionRef = useRef<string | null>(null);
  const mobileCodeRestoreRef = useRef<{ id: string; code: string } | null>(null);
  /** Set once the guide is wired up below: shutting the code window can be its next step. */
  const prevLoadingRef = useRef<Set<string>>(new Set());
  const importPromptUserRef = useRef<string | null>(null);
  const latestGuestSessionsRef = useRef<Session[]>([]);
  const cloudLibraryEnabled = Boolean(
    auth.user
    && !auth.loading
    && !auth.recoveringPassword
    && !sessions.isLoading,
  );
  /* The cloud library's local half. Everything it reads for this account is
     kept where the account's own working copies are kept, under the same owner
     key, so a second visit opens on what the first one read. */
  const readCachedSummaries = useCallback(() => readSummaryCache(ownerKey), [ownerKey]);
  /* The lists move with every answered message — the conversation on screen
     keeps re-dating its own summary — and none of that is worth a write of its
     own. One write a second carries whatever the lists last said. */
  const summaryCacheTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const summaryCachePendingRef = useRef<CachedSummaries | null>(null);
  const writeCachedSummaries = useCallback((value: CachedSummaries) => {
    summaryCachePendingRef.current = value;
    if (summaryCacheTimerRef.current !== null) return;
    summaryCacheTimerRef.current = setTimeout(() => {
      summaryCacheTimerRef.current = null;
      const pending = summaryCachePendingRef.current;
      summaryCachePendingRef.current = null;
      if (pending) void writeSummaryCache(ownerKey, pending);
    }, SUMMARY_CACHE_WRITE_MS);
  }, [ownerKey]);
  useEffect(() => () => {
    if (summaryCacheTimerRef.current !== null) clearTimeout(summaryCacheTimerRef.current);
  }, []);
  const readCachedDetail = useCallback(
    (id: string) => getSession(id, ownerKey),
    [ownerKey],
  );
  const writeCachedDetail = useCallback((session: Session) => {
    void putSession(session, ownerKey);
  }, [ownerKey]);
  const cloudLibrary = useCloudSessionLibrary({
    enabled: cloudLibraryEnabled,
    ownerId: auth.user?.id,
    acceptCloudDetail: sessions.acceptCloudDetail,
    readCachedSummaries,
    writeCachedSummaries,
    readCachedDetail,
    writeCachedDetail,
  });
  const cloudHistory = cloudLibrary.history;
  const cloudFavorites = cloudLibrary.favorites;
  const historySearch = cloudLibrary.historySearch;
  const favoritesSearch = cloudLibrary.favoritesSearch;
  const cloudHistoryItems = cloudHistory.items;
  const cloudFavoriteItems = cloudFavorites.items;
  const displayedHistory = historySearch.active ? historySearch.collection : cloudHistory;
  const displayedFavoriteCollection = favoritesSearch.active
    ? favoritesSearch.collection
    : cloudFavorites;
  const displayedHistoryItems = displayedHistory.items;
  const displayedFavoriteItems = displayedFavoriteCollection.items;
  const cloudHistoryInitialError = cloudHistory.initialError;
  const cloudHistoryMoreError = cloudHistory.moreError;
  const cloudFavoritesInitialError = cloudFavorites.initialError;
  const cloudFavoritesMoreError = cloudFavorites.moreError;
  const cloudDetails = cloudLibrary.details;
  const cloudDetailError = cloudLibrary.detailError;
  const loadMoreCloudHistory = cloudLibrary.loadMoreHistory;
  const loadMoreCloudFavorites = cloudLibrary.loadMoreFavorites;
  const ensureCloudFavorites = cloudLibrary.ensureFavorites;
  const openCloudSession = cloudLibrary.openSession;
  const readCloudSession = cloudLibrary.readSession;
  const openCloudFavorite = cloudLibrary.openFavorite;
  const favoriteCloudSession = cloudLibrary.favoriteSession;
  const unfavoriteCloudSession = cloudLibrary.unfavoriteSession;
  const upsertCloudHistorySummary = cloudLibrary.upsertHistorySummary;
  const refreshCloudSearches = cloudLibrary.refreshSearches;
  const retryCloudDetail = cloudLibrary.retryDetail;
  // Use ref to prevent the postMessage handler from capturing a stale strudel closure
  const strudelRef = useRef(strudel);
  useEffect(() => { strudelRef.current = strudel; }, [strudel]);
  useEffect(() => {
    if (auth.recoveringPassword) setAccountOpen(true);
  }, [auth.recoveringPassword]);
  const { isVideoMode, videoDemoMsgs, videoConvScrollBottom, videoTitle } = useVideoDemo(strudelRef);

  const {
    isMobile,
    sidebarWidth,
    sidebarCollapsed,
    vizHeight,
    vizCollapsed,
    toggleVizCollapsed,
    ensureEditorVisible,
    isDragging,
    mainRef,
    hDragHandlers,
    vDragHandlers,
    codeSheetOpen,
    setCodeSheetOpen,
    navDrawerOpen,
    setNavDrawerOpen,
  } = useLayout();
  useLayoutEffect(() => {
    currentIdRef.current = sessions.currentId;
  }, [sessions.currentId]);

  useEffect(() => {
    const userId = auth.user?.id ?? null;
    if (userId && userId !== lastAuthUserIdRef.current) {
      setAccountStartToken((token) => token + 1);
    }
    lastAuthUserIdRef.current = userId;
  }, [auth.user?.id]);

  useEffect(() => {
    if (!auth.user && !sessions.isLoading) {
      latestGuestSessionsRef.current = sessions.sessions;
    }
  }, [auth.user, sessions.isLoading, sessions.sessions]);

  useEffect(() => {
    const nextMarker = getNextImportPromptUserMarker(auth.user?.id ?? null, importPromptUserRef.current);
    if (nextMarker !== importPromptUserRef.current) {
      importPromptUserRef.current = nextMarker;
      setGuestImportError(null);
      setGuestImportSessions(null);
      setGuestImportGateUserId(null);
      guestImportFailureCountRef.current = 0;
    }
  }, [auth.user]);

  useEffect(() => {
    const prev = prevLoadingRef.current;
    const curr = loadingSessions;
    // Find IDs that disappeared from loading in this round (i.e. sessions that finished generating)
    const completed = [...prev].filter((id) => !curr.has(id));
    if (completed.length > 0) {
      setUnreadSessions((prevUnread) => {
        const next = new Set(prevUnread);
        for (const id of completed) {
          // Only mark as unread if it is not the current session
          if (id !== currentIdRef.current) {
            next.add(id);
          }
        }
        return next;
      });
    }
    prevLoadingRef.current = curr;
  }, [loadingSessions]);

  const preflight = useRef(new Set<string>());
  const accepting = useRef(new Map<string, AbortController>());
  useLayoutEffect(() => {
    const id = sessions.currentId;
    const pending = accepting.current;
    return () => { if (id) pending.get(id)?.abort(); };
  }, [ownerKey, sessions.currentId]);
  const handleStop = useCallback(() => {
    const id = sessions.currentId;
    if (id) {
      accepting.current.get(id)?.abort();
      abortControllersRef.current.get(id)?.abort();
    }
  }, [sessions]);

  const dismissCodeSheet = useCallback(() => {
    setCodeSheetOpen(false);
  }, [setCodeSheetOpen]);

  /* The code window's export popover. Driven from here rather than from
     CodePanel because the two controls it belongs with — download and share —
     hang above the window on mobile rather than sitting on its control bar,
     and a popover has to be owned by whatever opens it. Restoring the master
     volume afterwards is the audio service's own job (it mirrors the current
     value and re-applies it when the live context comes back), so nothing is
     lost by not going through CodePanel's volume-aware wrapper. */
  const mobileExport = useExportPopoverController(strudel.exportAudio, strudel.resetExportState);

  // Read once on mount so first-time top-level non-share visitors receive
  // guest onboarding eligibility without auto-opening any login modal.
  const [isTopWindow] = useState(() => {
    try {
      return window.self === window.top;
    } catch {
      // Cross-origin frame access can throw; treat it as embedded and stay quiet.
      return false;
    }
  });
  const [firstVisitOnboardingEligible] = useState(() =>
    shouldGrantGuestOnboardingEligibility({
      isTopWindow,
      hasSeenWelcome: hasSeenWelcome(),
      pathname: window.location.pathname,
    }));
  // Only guests use browser eligibility. Signed-in users have account progress.
  const [guestOnboardingEligible] = useState(() => firstVisitOnboardingEligible || isOnboardingEligible());
  // Arriving to do something else — open a shared piece, take in an import or
  // a bridge pairing — is not the moment for a practice. Read off the URL
  // before anything consumes it.
  const [arrivedForTask] = useState(() => {
    if (/^\/s\/[^/]+$/.test(window.location.pathname)) return true;
    if (window.location.hash.startsWith(ODDENOVA_IMPORT_HASH_PREFIX)) return true;
    try {
      return sessionStorage.getItem(ODDENOVA_BRIDGE_BOOTSTRAP_KEY) !== null;
    } catch {
      return false;
    }
  });
  const [importErrorDismissed, setImportErrorDismissed] = useState(false);

  // Mark the browser's first visit immediately so refreshing before finishing
  // onboarding keeps guest eligibility without re-running first-visit detection.
  useEffect(() => {
    if (!firstVisitOnboardingEligible) return;
    markWelcomeSeen();
    markOnboardingEligible();
  }, [firstVisitOnboardingEligible]);

  // Each settings entry carries the value it is currently set to, so the column
  // still answers "what am I on?" without opening the section.
  const settingsHints = {
    appearance: `${t(THEME_LABEL_KEYS[themePreference])} · ${
      studioAnimationVisible ? t(ANIMATION_LABEL_KEYS[animationPreference]) : t('studioAnimationOff')
    }`,
  };

  // Auditioning a featured piece borrows the studio's engine; `borrowed` is
  // what tells the rest of this file that the code in the editor is on loan
  // and belongs to nobody's session.
  const featuredPreview = useFeaturedPreview(featuredPlayer);
  const stopFeaturedPreview = featuredPreview.stop;
  const featuredPlayingId = featuredPreview.playingId;
  const featuredPausedId = featuredPreview.pausedId;
  const stopStudio = strudel.stop;

  const handlePrimaryNavSelect = useCallback((item: PrimaryNavItem, restoring = false) => {
    if (isMobile) ++mobileNavigationRef.current;
    if (item === 'favorites' && !auth.user) {
      setAccountOpen(true);
      return;
    }
    if (item === 'account') {
      setAccountOpen(true);
      return;
    }
    if (!restoring) navigateWorkspace(primaryNavItem, item);
    // Explore and Studio have independent transports. Starting playback in
    // either one already hands off audio, so browsing can keep it playing.
    if (item !== 'featured' && primaryNavItem !== 'featured') {
      stopFeaturedPreview();
      if (item !== 'home') stopStudio();
    }
    // Mount-on-first-visit: the gates read as visited in the same commit that
    // moves the shell, so the first navigation renders the (lazy) page rather
    // than flashing the studio behind it for one frame.
    if (item === 'featured') setFeaturedVisited(true);
    if (item === 'favorites') setFavoritesVisited(true);
    if (item === 'audition') setAuditionVisited(true);
    if (item === 'settings') setSettingsVisited(true);
    setPrimaryNavItem(item);
  }, [auth.user, stopFeaturedPreview, stopStudio, isMobile, primaryNavItem]);

  useEffect(() => {
    if (primaryNavItem === 'featured') return applyExploreMetadata(language);
  }, [primaryNavItem, language]);

  useEffect(() => {
    syncWorkspaceMetadata();
    const restore = () => {
      const page = currentPage();
      if ((page === 'featured') === (primaryNavItem === 'featured')) return;
      setNavDrawerOpen(false);
      handlePrimaryNavSelect(page === 'favorites' && !auth.user ? 'home' : page, true);
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [auth.user, handlePrimaryNavSelect, primaryNavItem, setNavDrawerOpen]);

  useEffect(() => {
    // The phone layout has no sound library; a window narrowed into it while
    // the page is up goes back to the studio.
    if (isMobile && primaryNavItem === 'audition') setPrimaryNavItem('home');
  }, [isMobile, primaryNavItem]);

  useEffect(() => {
    // A sign-out or expired auth session must not leave the account-only page
    // visible while the auth state settles.
    if (!auth.user && primaryNavItem === 'favorites') {
      setPrimaryNavItem('home');
    }
  }, [auth.user, primaryNavItem]);

  useEffect(() => {
    const userId = auth.user?.id;
    if (!userId) {
      setGuestImportGateUserId(null);
      return;
    }
    // Wait for the account's own sessions to finish loading, like the share and
    // oddeNova import entry points do: importing into a half-loaded account
    // drops the imported session when the in-flight load replaces the list.
    if (
      !userId
      || auth.loading
      || auth.recoveringPassword
      || sessions.isLoading
      || importPromptUserRef.current === userId
    ) return;
    let cancelled = false;
    getAllSessions('guest').then((guestSessions) => {
      if (cancelled) return;
      const importable = collectImportableGuestSessions(guestSessions, latestGuestSessionsRef.current);
      if (importable.length > 0) {
        setGuestImportError(null);
        // The import starts automatically on the next effect. Put the blocking
        // state up in this commit so the old confirmation dialog never flashes
        // between discovering local history and beginning its cloud save.
        setImportingGuestHistory(true);
        setGuestImportSessions(importable);
      } else {
        setGuestImportGateUserId(userId);
      }
      importPromptUserRef.current = userId;
    }).catch((err) => {
      console.warn('[account] failed to inspect guest sessions for import.', err);
      importPromptUserRef.current = userId;
      setGuestImportGateUserId(userId);
    });
    return () => { cancelled = true; };
  }, [auth.user, auth.loading, auth.recoveringPassword, sessions.isLoading]);

  /* What both "Later" and the second failure do: stop treating the remaining
     guest sessions as something the app is blocked on.

     This does not lose anything. Every item that reaches this point already
     wrote its way into the *account's* local session list — importSession
     writes that row before it ever touches the cloud — so what remains
     outstanding is only the cloud copy, and session-cloud-sync.ts is already
     retrying that on its own ordinary schedule (see the 'retrying'/'offline'
     status it set when the checkpoint first failed). The guest-side row is
     also left alone rather than deleted, so the next sign-in re-offers
     exactly what never made it up. */
  const dismissGuestImportBlock = useCallback(() => {
    setGuestImportSessions(null);
    setGuestImportError(null);
    setGuestImportGateUserId(auth.user?.id ?? null);
  }, [auth.user?.id]);

  const importGuestHistory = useCallback(async () => {
    // The cloud save keeps the dialog up for as long as the request takes.
    // Guard on a ref set before the first await so an effect replay or a retry
    // cannot import the same history twice under fresh ids.
    if (guestImportRunningRef.current) return;
    guestImportRunningRef.current = true;
    setImportingGuestHistory(true);
    const items = guestImportSessions ?? [];
    setGuestImportError(null);
    try {
      const result = await importGuestSessions(
        items,
        (item) => sessions.importSession(item, { activate: false, awaitCloud: true }),
        (id) => deleteSession(id, 'guest'),
      );
      if (result.error) {
        console.warn('[account] failed to import guest sessions to cloud.', result.error);
        guestImportFailureCountRef.current += 1;
        if (guestImportFailureCountRef.current >= GUEST_IMPORT_MAX_PROMPTS) {
          dismissGuestImportBlock();
        } else {
          setGuestImportSessions(result.remaining.length > 0 ? result.remaining : null);
          setGuestImportError(isOnline() ? 'rejected' : 'offline');
        }
      } else {
        guestImportFailureCountRef.current = 0;
        setGuestImportSessions(result.remaining.length > 0 ? result.remaining : null);
        setGuestImportGateUserId(auth.user?.id ?? null);
      }
    } finally {
      guestImportRunningRef.current = false;
      setImportingGuestHistory(false);
    }
  }, [auth.user?.id, dismissGuestImportBlock, guestImportSessions, sessions]);

  useEffect(() => {
    if (!guestImportSessions || guestImportError || guestImportRunningRef.current) return;
    void importGuestHistory();
  }, [guestImportError, guestImportSessions, importGuestHistory]);

  const current = sessions.currentSession;
  const displayTitle = sessions.currentDisplayTitle ?? current?.title ?? t('newSessionTitle');
  /**
   * The older take the editor is showing instead of the working draft, named by
   * the segment in the reading that put it there.
   *
   * Deliberately not persisted and not part of the session: it says what is
   * being *read*, never what is being *changed*. The draft stays where it is —
   * in `session.code` — for the whole time, which is what lets an edit survive
   * going back to listen to an earlier version.
   */
  const [preview, setPreview] = useState<{ segmentId: string; code: string } | null>(null);
  /* A turn outlives renders, so it reads the preview through a ref. While an
     older take is on screen the draft is still `session.code`: that, not the
     take being read, is what a turn's revision baseline compares against. */
  const previewDraftRef = useRef<string | null>(null);

  /**
   * The arrange() version of the draft, shown separately on
   * request (see useArrangeView). Like `preview`, it is read, never saved:
   * `draftCode` is what the session, the agent and every save see.
   */
  const arrangeView = useArrangeView({
    sessionId: current?.id,
    trackCode: strudel.code,
    editorCode: strudel.code,
    engineReady: strudel.engineReady,
    busy: (!!current?.id && loadingSessions.has(current.id)) || isReplaying || isVideoMode || preview !== null,
    zh,
    editRevision: strudel.trackEditRevision,
    chat: isDemoMode() ? undefined : (system, user) => chatOnce(system, user, { thinking: 'disabled', maxTokens: 400 }),
  });
  const draftCode = strudel.code;
  const { available: arrangeAvailable, active: arrangeActive, pending: arrangePending, select: selectArrangeView, exit: exitArrangeView } = arrangeView;
  // The bridge resolver is intentionally stable. It reads these refs so a
  // long-poll/read barrier never closes over the session that happened to be
  // first in an older render.
  const bridgeSessionsRef = useRef<Session[]>([]);
  const bridgeCurrentRef = useRef<Session | null>(null);
  const bridgeEditorCodeRef = useRef('');
  const bridgeDisplayedCodeRef = useRef<string | undefined>(undefined);
  const bridgeDisplayedCodeReaderRef = useRef<() => string | undefined>(() => undefined);
  bridgeSessionsRef.current = sessions.sessions;
  bridgeCurrentRef.current = current;
  bridgeEditorCodeRef.current = draftCode;
  bridgeDisplayedCodeReaderRef.current = strudel.getDisplayedCode;
  bridgeDisplayedCodeRef.current = strudel.getDisplayedCode();
  const visibleSyncStatus = !sessions.isPersistent
    && sessions.currentManualSyncStatus === 'offline'
    ? 'retrying'
    : sessions.currentManualSyncStatus;
  const messages = isReplaying ? replayMessages : (current?.messages ?? []);
  // Session code = last committed/played code (used as agent context)
  // Fall back to live editor code so manually-pasted code is visible to the agent.
  const currentCode = draftCode || (current?.code ?? '');
  const currentBpm = parseScore(currentCode).bpm ?? 120;
  // The one timeline the playback bar and the track view share: it names the
  // code the transport measures (activeCode while a piece sounds), its loop
  // length and tempo. Without a setter the scheduler retains its last rate.
  const { getTrackClock } = strudel;
  const playbackTimeline = useMemo(
    () => getPlaybackTimeline(
      strudel.code, strudel.activeCode, strudel.isPlaying, strudel.isPaused,
      strudel.engineReady ? getTrackClock().cps : undefined,
    ),
    [strudel.code, strudel.activeCode, strudel.isPlaying, strudel.isPaused, strudel.engineReady, getTrackClock],
  );
  const trackSeekEnabled = strudel.engineReady && strudel.exportState.status !== 'exporting';
  const revealTrackInEditor = useCallback((): TrackRevealTiming => {
    if (isMobile) {
      // The code pane is hidden right now: swap panes first, and let the
      // visualizer's deferred reveal wait for the layout.
      setMobileStudioView('code');
      setCodeSheetOpen(true);
      return 'deferred';
    }
    ensureEditorVisible();
    return 'immediate';
  }, [ensureEditorVisible, isMobile, setCodeSheetOpen]);
  const isLoading = !!current?.id && loadingSessions.has(current.id);
  // Renaming writes through the live editor into the current session, so it
  // needs the same conditions the manual code sync already requires — plus an
  // engine that is not busy compiling, exporting or recovering playback.
  const trackRenameEnabled = trackSeekEnabled
    && !isLoading
    && !isReplaying
    && !isVideoMode
    && preview === null
    && Boolean(sessions.currentSession?.id);
  const { trackHistory, bindGrid } = strudel;
  const { setSessionGrid } = sessions;
  const gridSessionId = current?.id;
  useLayoutEffect(() => {
    if (!gridSessionId || !bindGrid) return;
    return bindGrid({ id: gridSessionId, save: settings => setSessionGrid(gridSessionId, settings) });
  }, [bindGrid, gridSessionId, ownerKey, setSessionGrid]);
  const codeViewControl = useMemo(() => ({
    available: arrangeAvailable,
    view: arrangeActive ? 'arrange' as const : 'tracks' as const,
    pending: arrangePending,
    projection: arrangeActive,
    history: trackRenameEnabled ? trackHistory : undefined,
    retry: arrangeView.retry,
    onSelect: (view: 'tracks' | 'arrange') => { void selectArrangeView(view); },
  }), [arrangeActive, arrangeAvailable, arrangePending, selectArrangeView, arrangeView.retry, trackHistory, trackRenameEnabled]);
  useEffect(() => {
    if (!trackRenameEnabled) return;
    const history = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest('input, textarea, [contenteditable=true]')) return;
      if (!target.closest('.track-panel, [data-testid="section-projection"], [data-testid="code-panel-view-toggle"]')
        && !(arrangeActive && target === document.body)) return;
      if (trackHistory(key === 'y' || event.shiftKey)) event.preventDefault();
    };
    window.addEventListener('keydown', history);
    return () => window.removeEventListener('keydown', history);
  }, [trackRenameEnabled, arrangeActive, trackHistory]);
  const historyItems: readonly (Session | SessionSummary)[] = auth.user
    ? displayedHistoryItems
    : sessions.sessions.filter((session) => session.favoritedAt === undefined);
  /* Loading is only ever the empty state's business: once there are rows to
     show — last visit's, or this one's — the list is drawn and the request
     that is still out corrects it in place. */
  const historyInitialLoading = auth.user
    ? (!cloudLibraryEnabled || displayedHistory.initialStatus === 'loading')
      && displayedHistoryItems.length === 0
    : sessions.isLoading;
  /* Same for the failure: a list this device could not check is still the list
     it has, and saying so where rows are already drawn would replace them with
     an apology. The error takes the panel only when there is nothing else. */
  const historyInitialError = auth.user && displayedHistoryItems.length === 0
    ? displayedHistory.initialError
    : null;
  const historyHasMore = auth.user ? displayedHistory.nextCursor !== null : false;
  const historyLoadingMore = Boolean(auth.user && displayedHistory.moreStatus === 'loading');
  const historyLoadMoreError = auth.user ? displayedHistory.moreError : null;
  const loadMoreDisplayedHistory = auth.user && historySearch.active
    ? historySearch.loadMore
    : loadMoreCloudHistory;
  const retryDisplayedHistory = auth.user && historySearch.active
    ? historySearch.collection.retryInitial
    : cloudLibrary.history.retryInitial;
  const retryMoreDisplayedHistory = auth.user && historySearch.active
    ? historySearch.collection.retryMore
    : cloudLibrary.history.retryMore;
  /** The featured piece the detail panel is showing. */
  const featuredPiece = findFeaturedPiece(featuredId) ?? null;
  const showSessionSyncStatus = Boolean(
    auth.user
    && current
    && !isLoading
    && visibleSyncStatus,
  );

  useEffect(() => {
    if (!auth.user?.id || !cloudLibraryEnabled || !current || current.favoritedAt !== undefined) return;
    // The local working copy intentionally keeps its pre-favorite marker. The
    // cloud library owns that transition; once its optimistic favorite is in
    // the favorites collection, do not let this content-sync bridge add the
    // same session back into history on the next render.
    if (cloudFavoriteItems.some((summary) => summary.id === current.id)) return;
    const hasSubstantiveContent = Boolean(current.code.trim())
      || current.messages.some((message) => (
        (message.role === 'user' || message.role === 'assistant') && !message.isGreeting
      ));
    if (!hasSubstantiveContent) return;
    upsertCloudHistorySummary({
      id: current.id,
      title: current.title,
      updatedAt: current.updatedAt,
    }, 0);
  }, [auth.user?.id, cloudFavoriteItems, cloudLibraryEnabled, current, upsertCloudHistorySummary]);

  /* The other half of opening on the working copy. When the history list turns
     out to know a later version of the conversation on screen — written on
     another device, or by a page that was open elsewhere — read it once and let
     the studio catch up. Once per version, so a read that comes back older than
     the summary claimed cannot ask for itself again; and never over a turn
     being answered here, which is the one thing the cloud cannot know about. */
  const revalidatedVersionRef = useRef<string | null>(null);
  const refreshWorkingCopy = useCallback(async (summary: SessionSummary, base: Session, navigation: number) => {
    const detail = base.gridVersion && auth.user
      ? await getCloudSession(base.id, auth.user.id) : await readCloudSession(summary);
    if (mobileNavigationRef.current !== navigation || !sessions.holdsSnapshot(base)) return;
    const accepted = await sessions.acceptCloudDetail(detail, { activate: false });
    if (!accepted || accepted.code === base.code || currentIdRef.current !== base.id
      || mobileNavigationRef.current !== navigation || !sessions.holdsSnapshot(accepted)) return;
    mobileCodeRestoreRef.current = { id: base.id, code: accepted.code };
    strudel.setCode(accepted.code);
  }, [auth.user, readCloudSession, sessions, strudel]);
  const { needsCloudGridRebase } = sessions;
  useEffect(() => {
    if (!auth.user || !cloudLibraryEnabled || !current || isLoading) return;
    const summary = cloudHistoryItems.find((candidate) => candidate.id === current.id);
    if (!summary) return;
    const needsGridRebase = current.gridVersion !== undefined && needsCloudGridRebase(current.id);
    if (summary.updatedAt <= current.updatedAt && !needsGridRebase) return;
    const version = `${summary.id}:${summary.updatedAt}`;
    if (revalidatedVersionRef.current === version) return;
    revalidatedVersionRef.current = version;
    void refreshWorkingCopy(summary, current, mobileNavigationRef.current).catch((error) => {
      if (error instanceof Error && error.name === 'AbortError') return;
      console.warn('[sessions] open conversation revalidation failed.', error);
    });
  }, [auth.user, cloudHistoryItems, cloudLibraryEnabled, current, isLoading, needsCloudGridRebase, refreshWorkingCopy]);

  const { suggestions, startersOnly } = useSuggestions({
    key: current?.id ?? '',
    currentCode: current?.code ?? '',
    defaults: dailySuggestionDefaults,
    commitSuggestions: commitSuggestions ?? undefined,
    persisted: current?.suggestions,
    onSuggestions: (items, forCode) => sessions.setSuggestions(items, forCode, current?.id),
  });
  const activeSet = getActiveDemoSet();
  const demoSuggestions = isDemoMode()
    ? (demoStep < activeSet.length ? [activeSet[demoStep].prompt] : [])
    : suggestions;
  const visibleSuggestions = demoSuggestions;
  // Demo prompts, like default chips, are requests rather than offered options.
  const suggestionsAreStarters = isDemoMode() || startersOnly;

  const openAccount = useCallback(() => setAccountOpen(true), []);
  const accountLabel = auth.user?.email || (auth.user ? t('account') : t('signIn'));
  const mobileStudioRef = useRef<HTMLDivElement>(null);
  const guestImportOverlayRef = useRef<HTMLDivElement>(null);
  useVisualViewportSync(guestImportOverlayRef, isMobile && Boolean(guestImportSessions));

  const accountOverlays = (
    <>
      {(accountOpen || auth.oauthErrorKey) && (
        <FeatureLoadBoundary fallback={null}>
          <LazyAccountModal
            user={auth.user}
            configured={auth.configured}
            recoveringPassword={auth.recoveringPassword}
            oauthErrorKey={auth.oauthErrorKey}
            beforeSignOut={sessions.flushCloudSaves}
            onClose={() => {
              auth.dismissOAuthError();
              setAccountOpen(false);
            }}
          />
        </FeatureLoadBoundary>
      )}
      {guestImportSessions && (
        // The editor's bottom fade uses z-index 240/250, so this app-level
        // progress dialog must sit above those masks.
        <div
          ref={guestImportOverlayRef}
          className={`fixed inset-0 z-[300] flex items-center justify-center bg-[var(--color-overlay-backdrop)] px-4 backdrop-blur-[2px] ${isMobile ? 'top-0 h-[100dvh] bottom-auto' : ''}`}
        >
          <div className={`bg-bg-secondary border border-border rounded-dialog w-[420px] max-w-[90vw] shadow-dialog-overlay ${isMobile ? 'p-4' : 'p-6'}`}>
            <h2 className="text-lg font-semibold text-text-primary mb-2">
              {guestImportError ? t('syncLocalHistoryFailed') : t('syncingLocalHistory')}
            </h2>
            <p className="text-xs text-text-muted">
              {guestImportError === 'offline'
                ? t('syncLocalHistoryOffline')
                : guestImportError === 'rejected'
                  ? t('syncLocalHistoryRejected')
                  : t('syncingLocalHistoryDesc')}
            </p>
            {importingGuestHistory && !guestImportError && (
              <div
                role="status"
                aria-label={t('syncingLocalHistory')}
                className="mt-5 flex justify-center"
              >
                <span
                  aria-hidden="true"
                  className="size-5 animate-spin rounded-full border-2 border-border border-t-brand-accent"
                />
              </div>
            )}
            {/* Two ways out rather than one: a stuck retry used to be the only
                door in the room. Later leaves quietly — see
                dismissGuestImportBlock for why that loses nothing. */}
            {guestImportError && (
              <div className="mt-5 flex gap-2">
                <button
                  onClick={dismissGuestImportBlock}
                  className="flex-1 rounded-lg border border-border py-2.5 text-sm text-text-secondary transition-colors hover:text-text-primary hover:border-accent/50"
                >
                  {t('syncLocalHistoryLater')}
                </button>
                <button
                  onClick={() => void importGuestHistory()}
                  className="flex-1 rounded-lg bg-accent py-2.5 text-sm text-on-accent transition-colors hover:bg-accent-light"
                >
                  {t('retry')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );


  /**
   * The key that started what is sounding, and the code it put on.
   *
   * Which widget is sounding cannot be read off the code alone: two versions in
   * one reading are often the same text — edit a take back to what an earlier
   * one produced and they match exactly — and a widget that answered to the
   * text would light both. The code is kept beside the id all the same, as what
   * was *played* rather than what the widget now shows, so playback moving
   * elsewhere puts the light out instead of stranding it.
   */
  const [soundingSegment, setSoundingSegment] = useState<{ id: string; code: string } | null>(null);
  /* The widget whose play key put on what is still loading. Matched on the
     editor's code too, so a key pressed long ago does not light up when
     something else (a commit, the code window) starts the transport. */
  const startingSegmentId = strudel.isStarting && soundingSegment && soundingSegment.code === strudel.code
    ? soundingSegment.id
    : null;

  const applyImportedCode = useCallback((sessionId: string, code: string) => {
    skipNextManualSyncSessionRef.current = sessionId;
    if (isMobile) mobileCodeRestoreRef.current = { id: sessionId, code };
    setPreview(null);
    setSoundingSegment(null);
    strudel.stop();
    strudel.setCode(code);
  }, [isMobile, strudel]);
  const [recoveringGrid, setRecoveringGrid] = useState(false);
  const [gridRecoveryError, setGridRecoveryError] = useState<{ draft: Session; changed: boolean }>();
  const recoverGrid = async () => {
    if (!current || recoveringGrid) return;
    setRecoveringGrid(true);
    setGridRecoveryError(undefined);
    try {
      const recovered = await sessions.recoverGrid(current);
      if (!recovered || currentIdRef.current !== current.id || !sessions.holdsSnapshot(recovered.remote)) return;
      const { remote, copy } = recovered;
      upsertCloudHistorySummary({ id: copy.id, title: copy.title, updatedAt: copy.updatedAt }, 0);
      applyImportedCode(remote.id, remote.code);
    } catch (error) {
      setGridRecoveryError({ draft: current, changed: cloudErrorStatus(error) === 409 });
    } finally {
      setRecoveringGrid(false);
    }
  };

  const importLegacyOddeNovaPayload = useCallback(async (
    payload: OddeNovaImportPayload,
  ) => {
    const existingId = sessions.sessions.find((session) =>
      session.externalSource?.type === 'oddenova-strudel-skill'
      && session.externalSource.projectId === payload.projectId
    )?.id;
    const outcome = await sessions.importOddeNovaSession(payload);
    if (outcome === 'updated' && existingId) applyImportedCode(existingId, payload.code);
    return outcome;
  }, [applyImportedCode, sessions]);
  const oddeNovaImportResult = useOddeNovaImport(
    importLegacyOddeNovaPayload,
    !sessions.isLoading,
    sessions.isPersistent,
  );
  const importBridgeSnapshot = useCallback(
    (
      snapshot: AnyOddeNovaBridgeSnapshot,
      binding?: OddeNovaBridgeImportBinding,
      context?: OddeNovaBridgeImportContext,
    ) => sessions.importOddeNovaBridgeSnapshot(
      snapshot,
      // v3 skill snapshots own the target code. The active editor draft is
      // still read by the page-change path, but must not delay or contaminate
      // a new-version presentation.
      snapshot.protocolVersion === 2
        && binding?.sessionId
        && bridgeCurrentRef.current?.id === binding.sessionId
        ? { sessionId: binding.sessionId, code: bridgeEditorCodeRef.current }
        : undefined,
      binding,
      context,
    ),
    [sessions],
  );
  const presentBridgeSnapshot = useCallback(async (
    snapshot: AnyOddeNovaBridgeSnapshot,
    result: OddeNovaBridgeImportResult,
    _presentation: { reason: OddeNovaBridgePresentationReason },
  ): Promise<void> => {
    const currentSession = bridgeCurrentRef.current;
    if (currentSession && currentSession.id !== result.sessionId) {
      // The editor is a live draft, not necessarily the last session.code
      // checkpoint. Save it before changing the active session so a Bridge
      // update can never erase work in the session the user was viewing.
      await sessions.setManualCode(bridgeEditorCodeRef.current, currentSession.id);
      await sessions.flushLocalWrites(currentSession.id);
      sessions.switchTo(result.sessionId);
    }
    setCommitSuggestions(null);
    sessions.clearSuggestions(result.sessionId);
    setPreview(null);
    setSoundingSegment(null);
    strudel.stop();
    strudel.setCode(snapshot.code);
  }, [sessions, strudel]);
  const resolveBridgePageState = useCallback((bridgeBinding: OddeNovaBridgeBinding): BridgePageStateResolution => {
    if (sessions.isLoading) return { status: 'loading' };
    const resolution = resolveBridgeBinding(bridgeSessionsRef.current, bridgeBinding);
    if (resolution.status !== 'ready') {
      return resolution.status === 'ambiguous'
        ? { status: 'ambiguous', candidates: resolution.candidates.map((session) => session.id), reason: '多个本地会话匹配同一 bridge 身份' }
        : { status: 'missing', reason: resolution.reason };
    }
    const { session } = resolution;
    const source = session.externalSource;
    if (!source) return { status: 'missing', reason: 'Bridge session source is missing' };
    return {
      status: 'ready',
      binding: resolution.binding,
      pageState: {
        sessionId: session.id,
        projectId: bridgeBinding.projectId,
        baseUrl: normalizeOddeNovaBridgeBaseUrl(bridgeBinding.baseUrl),
        revision: source.revision ?? 0,
        title: session.title,
        code: bridgeCurrentRef.current?.id === session.id ? bridgeEditorCodeRef.current : session.code,
        messages: session.messages,
        bridgeContentHash: source.bridgeContentHash,
        bridgeProtocolVersion: source.protocolVersion,
        storedTitle: session.title,
        storedCode: session.code,
        storedMessages: session.messages,
      },
      visibleSessionId: bridgeCurrentRef.current?.id,
      editorCode: bridgeDisplayedCodeReaderRef.current(),
    };
  }, [sessions.isLoading]);
  const bridgePageStateVersion = useMemo(() => JSON.stringify({
    currentId: current?.id,
    editorCode: draftCode,
    displayedCode: bridgeDisplayedCodeRef.current,
    sessions: sessions.sessions
      .filter((session) => session.externalSource?.type === 'oddenova-strudel-skill')
      .map((session) => ({
        id: session.id,
        title: session.title,
        code: session.code,
        updatedAt: session.updatedAt,
        source: session.externalSource,
        messages: session.messages,
      })),
  }), [current?.id, sessions.sessions, draftCode]);
  const bridgeResult = useOddeNovaBridge({
    importer: importBridgeSnapshot,
    isReady: !sessions.isLoading && !auth.loading && !auth.recoveringPassword,
    isBusy: loadingSessions.size > 0
      || isReplaying
      || isVideoMode
      || strudel.exportState.status === 'exporting',
    isPersistent: sessions.isPersistent,
    ownerKey,
    rebindSession: sessions.rebindOddeNovaBridgeSession,
    presentAppliedSnapshot: presentBridgeSnapshot,
    resolvePageState: resolveBridgePageState,
    pageStateVersion: bridgePageStateVersion,
  });
  // Keep the boundary tolerant of old test/integration adapters that returned
  // the status object directly while the production hook now returns
  // `{ status, binding }`.
  const oddeNovaBridgeStatus = (typeof bridgeResult.status === 'string'
    ? { status: bridgeResult.status }
    : bridgeResult.status) as import('./hooks/useOddeNovaBridge').OddeNovaBridgeStatus;

  /** Put the draft back in the editor and hand the typist their keys back. */
  const exitPreview = useCallback(() => {
    if (!preview) return;
    setPreview(null);
    strudel.setCode(current?.code ?? '');
  }, [preview, current?.code, strudel]);

  /* Reading an older take is reading, so the editor refuses edits for as long
     as it is showing one. CodeMirror's `readOnly` stops the typist and not the
     program, so `setCode` still puts the next version on screen. */
  useLayoutEffect(() => {
    previewDraftRef.current = preview ? current?.code ?? '' : null;
  }, [preview, current?.code]);

  useEffect(() => {
    strudel.setReadOnly(preview !== null);
  }, [preview, strudel]);

  // When the session switches, restore its code into the editor and stop audio
  useEffect(() => {
    if (!current) return;
    if (isMobile) mobileCodeRestoreRef.current = { id: current.id, code: current.code };
    skipNextManualSyncSessionRef.current = current.id;
    // Both belong to the reading they were opened from; the outgoing session
    // takes them with it.
    setPreview(null);
    setSoundingSegment(null);
    strudel.setCode(current.code);
    strudel.stop();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: only re-run when session ID changes
  }, [current?.id]);

  const setManualCode = sessions.setManualCode;
  const flushCloudSaves = sessions.flushCloudSaves;
  useEffect(() => {
    // `preview` is the one that protects unsaved work. The draft only ever
    // moves from the editor through this mirror, so while the editor is showing
    // somebody else's version, the mirror is off and the draft is frozen
    // exactly where the typist left it.
    if (!current?.id || isLoading || isReplaying || isVideoMode || preview) return;
    // The REPL publishes code asynchronously. Until it acknowledges the
    // incoming session, its previous value still belongs to the outgoing one.
    if (mobileCodeRestoreRef.current?.id === current.id) {
      if (strudel.code !== mobileCodeRestoreRef.current.code) return;
      mobileCodeRestoreRef.current = null;
    }
    if (skipNextManualSyncSessionRef.current === current.id) {
      skipNextManualSyncSessionRef.current = null;
      return;
    }
    if (strudel.code === current.code) return;
    void setManualCode(strudel.code, current.id);
  }, [
    current?.id,
    current?.code,
    isLoading,
    isReplaying,
    isVideoMode,
    preview,
    setManualCode,
    strudel.code,
    isMobile,
  ]);

  // Build the agent progress→UI handler for a given session. Shared verbatim by
  // handleInstruction and handleMoodInstruction.
  const makeAgentProgressHandler = useCallback(
    (sessionId: string, canPublish?: () => boolean) => createBatchedAgentProgressHandler(sessions, sessionId, canPublish),
    [sessions]
  );

  // One Agent turn (instruction → generation → playback + persistence), shared by
  // the text and mood entry points below. See src/hooks/useAgentRunner.ts.
  const [localToolsHidden, setLocalToolsHidden] = useState(false);
  const localTraceEnabled = import.meta.env.DEV
    && import.meta.env.VITE_APP_ENVIRONMENT === 'development'
    && isLoopbackHost(window.location.hostname);
  useEffect(() => {
    if (localTraceEnabled) return maintainLocalAgentTraces();
  }, [localTraceEnabled]);
  const runTurn = useAgentRunner({
    analyticsOwnerKey: ownerKey,
    beginLocalTrace: localTraceEnabled
      ? sessionId => beginLocalAgentTrace(ownerKey, sessionId, getActiveModelConfig().apiKey)
      : undefined,
    strudel,
    sessions,
    getLiveEditorCode: () => previewDraftRef.current ?? strudelRef.current.getDisplayedCode?.()
      ?? (strudelRef.current.code || sessions.currentSession?.code || ''),
    isPreviewing: () => previewDraftRef.current !== null,
    abortControllersRef,
    currentIdRef,
    setLoadingSessions,
    setCommitSuggestions,
    makeProgressHandler: makeAgentProgressHandler,
  });

  const imageScopeRef = useRef('');
  const agentTraceSessionId = sessions.currentId;
  const imageScope = `${auth.user?.id ?? 'guest'}:${agentTraceSessionId ?? ''}`;
  imageScopeRef.current = imageScope;
  const readCurrentAgentTrace = useCallback(async () => {
    if (!localTraceEnabled || !agentTraceSessionId) return null;
    return readLocalAgentTrace(ownerKey, agentTraceSessionId, () => imageScopeRef.current === imageScope);
  }, [agentTraceSessionId, imageScope, localTraceEnabled, ownerKey]);
  const currentAgentTraceActions = localTraceEnabled && agentTraceSessionId ? {
    key: imageScope,
    read: readCurrentAgentTrace,
    download: () => exportLocalAgentTrace(ownerKey, agentTraceSessionId, () => imageScopeRef.current === imageScope),
  } : undefined;

  const requestFirstMessageTitle = useCallback(async (
    sessionId: string,
    messageId: string,
    turnId: string,
    firstMessage: string,
    fallbackTitle: string,
    firstReply: string | undefined,
    attachmentSummary: string | undefined,
    uiLanguage: 'zh' | 'en',
    ownerScope: symbol,
  ): Promise<void> => {
    if (!hasApiKeyConfigured()) return;
    const ownerId = auth.user?.id ?? null;
    const isScopeActive = (): boolean => (
      activeTitleOwnerScopeRef.current === ownerScope
      && authUserIdRef.current === ownerId
    );

    try {
      const title = await generateConversationTitle({
        firstMessage,
        firstReply,
        attachmentSummary,
        uiLanguage,
      });
      if (!isScopeActive()) return;

      const updated = await sessions.renameSessionForFirstMessage(
        sessionId,
        messageId,
        firstMessage,
        fallbackTitle,
        title,
        turnId,
      );
      if (!updated || !isScopeActive()) return;

      if (!ownerId) return;
      upsertCloudHistorySummary({
        id: updated.id,
        title: updated.title,
        updatedAt: updated.updatedAt,
      }, 0);
      try {
        await sessions.flushCloudSaves(updated.id);
        if (isScopeActive()) refreshCloudSearches();
      } catch (error) {
        console.warn('[sessions] failed to sync generated conversation title', error);
      }
    } catch (error) {
      if (isScopeActive()) {
        console.warn('[sessions] failed to generate conversation title', error);
      }
    }
  }, [
    auth.user?.id,
    refreshCloudSearches,
    sessions,
    upsertCloudHistorySummary,
  ]);

  const handleInstruction = useCallback(
    async (text: string, options?: {
      submission?: Submission;
      entryPoint?: AgentEntryPoint;
      selectedChoice?: true;
      skipAddMessage?: boolean;
      messageId?: string;
      initialRevisionId?: string;
      initialCode?: string;
      history?: ConversationTurn[];
      images?: ImageAttachment[];
      humming?: HummingAttachment;
    }) => {
      if (isDemoMode() && activeSet[demoStep]?.prompt === text) {
        setDemoStep((s) => s + 1);
      }

      // A turn works on the draft (`getCurrentCode` reads the session), so the
      // editor has to be back on the draft before it starts — otherwise the
      // reader watches an older take sit there while something else is being
      // rewritten underneath it. The same holds for the arrange view.
      exitPreview();
      exitArrangeView();

      const scope = imageScopeRef.current;
      const source = sessions.currentSession?.externalSource;
      const signal = options?.submission?.signal;
      const owner = imageOwner();
      signal?.throwIfAborted();
      if (source && (options?.images?.length || sessions.currentSession?.messages.some(message => message.images?.length))) {
        if (!source.baseUrl) throw new TurnSubmissionError('bridge_image_unsupported');
        const response = await fetch(`${source.baseUrl.replace(/\/$/, '')}/v2/health`, { signal });
        const health = response.ok ? await response.json() as { capabilities?: string[] } : undefined;
        if (!health?.capabilities?.includes('image-attachments')) throw new TurnSubmissionError('bridge_image_unsupported');
      }
      if (scope !== imageScopeRef.current) throw new TurnSubmissionError('session_switched');
      const sessionId = sessions.currentId;
      const sessionBeforeMessage = sessions.sessions.find((session) => session.id === sessionId);
      const hasTitleMaterial = Boolean(text.trim() || options?.images?.length || options?.humming);
      const fallbackTitle = !text.trim() && options?.humming
        ? t('hummingRecording')
        : deriveSessionTitle(text, t('newSessionTitle'));
      const firstExistingUser = sessionBeforeMessage?.messages.find((message) => message.role === 'user');
      const isInitialFirstMessage = Boolean(
        !options?.skipAddMessage
        && sessionBeforeMessage
        && isNewSessionTitle(sessionBeforeMessage.title)
        && !firstExistingUser,
      );
      const isRetryingUnrenamedFirstMessage = Boolean(
        options?.skipAddMessage
        && sessionBeforeMessage
        && firstExistingUser
        && options.messageId === firstExistingUser.id
        && (isNewSessionTitle(sessionBeforeMessage.title) || sessionBeforeMessage.title === fallbackTitle),
      );
      const shouldGenerateTitle = Boolean(
        sessionId
        && !isDemoMode()
        && hasTitleMaterial
        && (isInitialFirstMessage || isRetryingUnrenamedFirstMessage),
      );
      const sharedImages = [...(sessions.currentSession?.messages ?? []).flatMap(message => message.images ?? []),
        ...(options?.images ?? [])].filter(image => image.publicUrl);
      const replacements = new Map<string, ImageAttachment>();
      for (const image of sharedImages) {
        signal?.throwIfAborted();
        if (!replacements.has(image.id)) replacements.set(image.id, await ownImage(image, owner));
      }
      signal?.throwIfAborted();
      if (scope !== imageScopeRef.current) throw new TurnSubmissionError('session_switched');
      const history = (options?.history ?? (replacements.size ? conversationHistoryFromMessages(sessions.currentSession?.messages ?? []) : undefined));
      return runTurn({
        text,
        submission: options?.submission,
        replacements,
        images: options?.images?.map(image => replacements.get(image.id) ?? image),
        entryPoint: options?.entryPoint ?? 'text',
        selectedChoice: options?.selectedChoice,
        includeHistory: true,
        skipAddMessage: options?.skipAddMessage,
        messageId: options?.messageId,
        initialRevisionId: options?.initialRevisionId,
        initialCode: options?.initialCode,
        suppliedHistory: history?.map(turn => ({ ...turn, images: turn.images?.map(image => replacements.get(image.id) ?? image) })),
        onFirstTurnCompleted: shouldGenerateTitle && sessionId
          ? ({ messageId, turnId, firstReply, attachmentSummary, uiLanguage }) => {
              const attemptKey = `${sessionId}:${turnId}`;
              if (activeTitleOwnerScopeRef.current !== titleOwnerScope
                || !hasApiKeyConfigured() || requestedTitleSessionIdsRef.current.has(attemptKey)) return;
              requestedTitleSessionIdsRef.current.add(attemptKey);
              void requestFirstMessageTitle(
                sessionId,
                messageId,
                turnId,
                text,
                fallbackTitle,
                firstReply,
                attachmentSummary,
                uiLanguage,
                titleOwnerScope,
              );
            }
          : undefined,
        humming: options?.humming,
      });
    },
    [
      runTurn,
      demoStep,
      activeSet,
      exitPreview,
      exitArrangeView,
      sessions,
      requestFirstMessageTitle,
      titleOwnerScope,
    ]
  );

  /**
   * The one way a version named in the reading reaches the transport.
   *
   * Pressing an older take's key shows it in the editor as well as sounding it:
   * what you are hearing and what you are looking at should be the same thing,
   * and with the draft held safe behind `preview` there is nothing to lose by
   * the editor going to look. The draft's own key is the way back.
   */
  const handlePlaySegment = useCallback(
    (segmentId: string, code: string, startCycle?: number) => {
      const context = analyticsContext(undefined, undefined, code);
      const draft = current?.code ?? '';
      // A take the draft still is — the latest one, untouched since — has
      // nothing to shield the draft from, so it plays as the draft does.
      if (segmentId === DRAFT_SEGMENT_ID || code === draft) {
        exitPreview();
        setSoundingSegment({ id: segmentId, code: draft });
        return strudel.play(draft, 'history', context, undefined, startCycle).then(ok => {
          emitTelemetry('creation_action', { action: 'version_preview', outcome: ok ? 'success' : 'failed' }, context);
        });
      }
      setPreview({ segmentId, code });
      setSoundingSegment({ id: segmentId, code });
      return strudel.play(code, 'history', context, undefined, startCycle).then(ok => {
        emitTelemetry('creation_action', { action: 'version_preview', outcome: ok ? 'success' : 'failed' }, context);
      });
    },
    [current?.code, exitPreview, strudel],
  );

  /**
   * A time key in a reply: the playhead goes to the start of `bar` of the
   * version the reply is about. Already sounding — just move. Otherwise the
   * version is put on as its own key would put it on, starting at that bar.
   */
  const handleSeekBar = useCallback(
    (segmentId: string, code: string, bar: number) => {
      const startCycle = bar - 1;
      const target = segmentId === DRAFT_SEGMENT_ID ? current?.code ?? '' : code;
      if (strudel.isPlaying && strudel.activeCode === target) {
        strudel.seekToCycle(startCycle);
        return;
      }
      return handlePlaySegment(segmentId, code, startCycle);
    },
    [current?.code, handlePlaySegment, strudel],
  );

  /** A note key in a reply: the note alone, on the instrument the reply's version plays it with. */
  // Engine not ready or the sound failed to load: a key press has nothing to
  // report, and the key's loading dots end either way.
  const handlePlayNote = useCallback((code: string, note: string, layer?: string) => {
    const voice = voiceForNote(code, note, layer);
    return strudel.previewSound(voice.sound, { variant: voice.variant, note: strudelNoteName(note) })
      .catch(() => {});
  }, [strudel]);

  /** An instrument key in a reply: the tagged layer's sound, as that version plays it. */
  const handlePlaySound = useCallback((code: string, layer: string) => {
    const voice = soundForLayer(code, layer);
    if (!voice) return;
    return strudel.previewSound(voice.sound, { variant: voice.variant, note: voice.note })
      .catch(() => {});
  }, [strudel]);

  const candidatePreview = useRef<AbortController | null>(null);
  useEffect(() => () => candidatePreview.current?.abort(), [ownerKey, sessions.currentId, primaryNavItem]);
  const { previewSound, setError: setPlaybackError } = strudel;
  const handlePlayCandidateSound = useCallback(async ({ sound, variant, note }: CandidateSound) => {
    candidatePreview.current?.abort();
    const controller = new AbortController();
    candidatePreview.current = controller;
    try {
      await previewSound(sound, { variant, note, exact: true, signal: controller.signal });
    } catch (error) {
      if (!isAbortError(error, controller.signal)) {
        console.warn('[sound audition] Playback failed', sound, error);
        setPlaybackError(t('auditionPlayFailed'));
      }
    } finally {
      if (candidatePreview.current === controller) candidatePreview.current = null;
    }
  }, [previewSound, setPlaybackError]);

  /** A chord key in a reply: the chord, on the instrument the reply's version plays chords with. */
  const handlePlayChord = useCallback((code: string, name: string) => {
    const notes = chordNotes(name);
    if (!notes.length) return;
    const voice = voiceForChord(code, notes);
    return strudel.previewChord(voice.sound, { variant: voice.variant, notes: notes.map(noteNameOf) })
      .catch(() => {});
  }, [strudel]);

  // Set once the guide is wired up below; a genuine instruction is what ends
  // a practice left at its last step, and what the funnel counts after it.
  const noteRealInstructionRef = useRef<() => void>(() => {});
  // The gate spans preparation, acceptance and completion (including the
  // checkpoint). Only the pre-acceptance work belongs to the visible scope.
  const withSubmission = useCallback(async (
    submit: (submission: Submission) => Promise<unknown>, input?: Submission,
  ) => {
    const id = sessions.currentId;
    const session = sessions.currentSession;
    if (!id || !session || session.id !== id || !sessions.isReadyForOwner) return false;
    const scope = imageScope;
    if (scope !== imageScopeRef.current || accepting.current.has(id)) throw new TurnSubmissionError('send_in_progress');
    const controller = new AbortController();
    const login = imageOwner().signal;
    const cancel = () => controller.abort();
    login.addEventListener('abort', cancel, { once: true });
    input?.signal?.addEventListener('abort', cancel, { once: true });
    accepting.current.set(id, controller);
    preflight.current.add(id);
    setSending(prev => new Set(prev).add(scope));
    let accepted = false;
    try {
      input?.signal?.throwIfAborted();
      await withSessionTurnLock(ownerKey, session, async id => {
        // Do not mistake our own pending edit for a conflicting tab.
        await sessions.flushLocalWrites(id);
        return readCachedDetail(id);
      }, async () => {
        controller.signal.throwIfAborted();
        noteRealInstructionRef.current();
        await submit({ ...input, uiLanguage: language, signal: controller.signal, onAccepted: () => {
          accepted = true;
          preflight.current.delete(id);
          input?.onAccepted?.();
        } });
      });
      return accepted;
    } catch (error) {
      if (accepted || controller.signal.aborted) return accepted;
      throw error;
    } finally {
      login.removeEventListener('abort', cancel);
      input?.signal?.removeEventListener('abort', cancel);
      preflight.current.delete(id);
      accepting.current.delete(id);
      setSending(prev => {
        const next = new Set(prev);
        next.delete(scope);
        return next;
      });
    }
  }, [imageScope, language, ownerKey, readCachedDetail, sessions]);

  const handleChatInstruction = useCallback(
    (text: string, entryPoint: ChatEntryPoint, images?: ImageAttachment[], humming?: HummingAttachment, input?: Submission) =>
      withSubmission(submission => handleInstruction(text, entryPoint === 'choice'
        ? { entryPoint: 'suggestion', selectedChoice: true, submission }
        : { entryPoint, images, humming, submission }), {
          ...input,
          onAccepted: () => {
            if (entryPoint !== 'choice' && rollbackDraft?.scope === imageScope) {
              // An identical rollback is still a fresh draft. The old receipt
              // can only consume the object the composer started with.
              setRollbackDraft(current => current === rollbackDraft ? undefined : current);
            }
            input?.onAccepted?.();
          },
        }),
    [handleInstruction, imageScope, rollbackDraft, withSubmission],
  );
  const hummingInput = useHummingInput({
    ownerKey,
    sessionId: sessions.currentId,
    busy: sending.has(imageScope) || isLoading || isReplaying || isVideoMode || isDemoMode(),
    pauseTransport: strudel.pause,
    onSend: handleChatInstruction,
  });
  const {
    stopRecording: stopHummingRecording,
    cancelSubmission: cancelHummingSubmission,
    restoreAttachment: restoreHummingAttachment,
    discard: discardHummingDraft,
  } = hummingInput;
  useEffect(() => {
    if (
      primaryNavItem !== 'home'
      || sidebarCollapsed
      || isVideoMode
      || isReplaying
      || isDemoMode()
    ) {
      stopHummingRecording();
      cancelHummingSubmission();
    }
  }, [
    cancelHummingSubmission,
    stopHummingRecording,
    isReplaying,
    isVideoMode,
    primaryNavItem,
    sidebarCollapsed,
  ]);

  // Abort any in-progress run and rewind strudel/session code state to before messageId was sent.
  // Retry rewinds only when its new task is accepted. Explicit rollback
  // instead owns a fresh draft immediately.
  const rewindBeforeMessage = useCallback(
    (previousCode: string) => {
      const currentSessionId = sessions.currentId;
      if (currentSessionId) accepting.current.get(currentSessionId)?.abort();
      const controller = currentSessionId ? abortControllersRef.current.get(currentSessionId) : undefined;
      if (currentSessionId && controller) {
        // Rollback discards the turn, so its cancellation cannot finalize a reply.
        abortControllersRef.current.delete(currentSessionId);
        controller.abort();
        sessions.updateLiveRouterProgress?.(currentSessionId);
        setLoadingSessions(previous => {
          const next = new Set(previous);
          next.delete(currentSessionId);
          return next;
        });
      }

      // Restore the rollback target as the session truth without auto-playing:
      // stop current audio (it belongs to the rolled-away version), put the
      // code back in the editor, and persist it. Playback stays a user action.
      strudel.stop();
      // Not `exitPreview` — a rewind is not a return to the draft, it replaces
      // it. Clearing the preview hands the editor back; the line below makes
      // the rollback target the draft it is now holding.
      setPreview(null);
      if (isMobile && currentSessionId) mobileCodeRestoreRef.current = { id: currentSessionId, code: previousCode };
      strudel.setCode(previousCode);
    },
    [isMobile, sessions, strudel]
  );

  const handleResend = useCallback(
    async (messageId: string, newContent: string, action: 'retry' | 'edit_resend' = 'edit_resend', sourceTurn?: string) => {
      const scope = imageScopeRef.current;
      try {
        await withSubmission(async submission => {
          if (scope !== imageScopeRef.current) return;
          const context = analyticsContext();
          const allMessages = sessions.currentSession?.messages ?? [];
          const targetIndex = allMessages.findIndex(message => message.id === messageId);
          const followingReply = targetIndex < 0 ? undefined : allMessages[targetIndex + 1];
          context.turn_id = sourceTurn ?? (followingReply ? analyticsMessageTurn(sessions.currentId, followingReply.id) : undefined);
          const history = conversationHistoryBefore(allMessages, messageId);

          const target = allMessages[targetIndex];
          const previousCode = codeBeforeMessage(allMessages, sessions.currentSession?.revisions, messageId, sessions.currentSession?.code ?? '');
          if (!target || previousCode === null) {
            emitTelemetry('creation_action', { action, outcome: 'invalid_target' }, context);
            return;
          }
          await handleInstruction(newContent, {
            submission,
            images: target.images,
            entryPoint: 'retry',
            skipAddMessage: true,
            messageId,
            initialRevisionId: allMessages.slice(0, targetIndex).findLast(message => message.revisionId)?.revisionId,
            initialCode: previousCode,
            history,
            humming: target.humming,
          });
        }, { onAccepted: () => {
          if (scope !== imageScopeRef.current) return;
          const session = sessions.currentSession;
          const previousCode = codeBeforeMessage(session?.messages ?? [], session?.revisions, messageId, session?.code ?? '');
          if (previousCode === null) return;
          strudelRef.current.stop();
          setPreview(null);
          strudelRef.current.setCode(previousCode);
          emitTelemetry('creation_action', { action, outcome: 'success' }, analyticsContext());
        } });
      } catch (error) {
        if (scope === imageScopeRef.current) strudelRef.current.setError(t(mapTurnSubmissionErrorKey(error, 'agentResponseFailed')));
      }
    },
    [sessions, handleInstruction, withSubmission]
  );

  const handleRollback = useCallback(
    async (messageId: string) => {
      const currentSessionId = sessions.currentId;
      const context = analyticsContext();
      const messages = sessions.currentSession?.messages ?? [];
      const index = messages.findIndex(message => message.id === messageId);
      const followingReply = index < 0 ? undefined : messages[index + 1];
      context.turn_id = analyticsMessageTurn(currentSessionId, followingReply?.id ?? messageId);
      const target = messages[index];
      const session = sessions.currentSession;
      const previousCode = codeBeforeMessage(messages, session?.revisions, messageId, session?.code ?? '');
      if (!session || !target || previousCode === null) {
        emitTelemetry('creation_action', { action: 'rollback', outcome: 'invalid_target' }, context);
        return;
      }
      if (preflight.current.has(session.id)) return;
      if (!await sessions.rollback(session, messageId, previousCode, restoreHummingAttachment)) return;
      ++mobileNavigationRef.current;
      rewindBeforeMessage(previousCode);
      emitTelemetry('creation_action', { action: 'rollback', outcome: 'success' }, context);
      setRollbackDraft({
        scope: imageScopeRef.current, text: target.selectedChoice ? '' : target.content,
        images: target.images ?? [],
      });
      setInputFocusTrigger(n => n + 1);
    },
    [restoreHummingAttachment, sessions, rewindBeforeMessage]
  );

  const handleRetry = useCallback(
    async (assistantMessageId: string) => {
      const allMessages = sessions.currentSession?.messages ?? [];
      const idx = allMessages.findIndex((m) => m.id === assistantMessageId);
      const userMsg = idx < 0 ? undefined : [...allMessages.slice(0, idx)].reverse().find((m) => m.role === 'user');
      if (!userMsg) {
        emitTelemetry('creation_action', { action: 'retry', outcome: 'invalid_target' });
        return;
      }
      await handleResend(userMsg.id, userMsg.content, 'retry', analyticsMessageTurn(sessions.currentId, assistantMessageId));
    },
    [sessions, handleResend]
  );

  const handleMoodInstruction = useCallback(async (onAccepted?: () => void) => {
    // Pre-flight engine check before the (potentially slow) mood fetch, so we don't
    // fire the mood request when audio is unavailable.
    const engineUnavailableMessage = getEngineUnavailableMessage(strudel.engineStatus);
    if (engineUnavailableMessage) {
      strudel.setError(engineUnavailableMessage);
      return false;
    }

    const instruction = getDemoMoodInstruction();
    try {
      return await withSubmission(async submission => {
        const moodContext = isDemoMode() ? null : await fetchMoodContext();
        submission.signal?.throwIfAborted();
        await runTurn({ text: instruction, entryPoint: 'mood',
          moodContext: moodContext ?? undefined, includeHistory: false, submission });
      }, { onAccepted });
    } catch (error) {
      strudel.setError(t(mapTurnSubmissionErrorKey(error, 'agentResponseFailed')));
      return false;
    }
  }, [strudel, runTurn, withSubmission]);

  const persistAndFlushOutgoingSession = useCallback(async (id: string, code: string) => {
    try {
      const restoring = isMobile && mobileCodeRestoreRef.current?.id === id
        ? mobileCodeRestoreRef.current : null;
      await setManualCode(restoring?.code ?? code, id);
      await flushCloudSaves(id);
    } catch (error) {
      // Local persistence and the durable pending marker remain authoritative;
      // the coordinator will retry while the user continues navigating.
      console.warn('[sessions] outgoing session flush failed.', error);
    }
  }, [flushCloudSaves, setManualCode, isMobile]);

  const handlePlay = useCallback(async () => {
    const context = analyticsContext(sessions.currentId, ownerKey, draftCode);
    if (sessions.currentId) {
      await setManualCode(draftCode, sessions.currentId);
      await flushCloudSaves(sessions.currentId);
    }
    const ok = await strudel.play(undefined, 'manual', context);
    if (strudel.isDirty) emitTelemetry('creation_action', { action: 'manual_run', outcome: ok ? 'success' : 'failed' }, context);
  }, [draftCode, flushCloudSaves, ownerKey, sessions.currentId, setManualCode, strudel]);

  const handlePlayCodeOnly = useCallback(async (code: string) => {
    const context = analyticsContext(sessions.currentId, ownerKey, code);
    if (sessions.currentId) {
      await setManualCode(code, sessions.currentId);
      await flushCloudSaves(sessions.currentId);
    }
    await strudel.play(code, 'manual', context);
  }, [flushCloudSaves, ownerKey, sessions.currentId, setManualCode, strudel]);

  // Live update: the edit is persisted the same way a play is, then handed to
  // the running transport instead of restarting it.
  const handleUpdate = useCallback(async () => {
    const context = analyticsContext(sessions.currentId, ownerKey, draftCode);
    if (sessions.currentId) {
      await setManualCode(draftCode, sessions.currentId);
      await flushCloudSaves(sessions.currentId);
    }
    const ok = await strudel.update();
    emitTelemetry('creation_action', { action: 'manual_run', outcome: ok ? 'success' : 'failed' }, context);
  }, [draftCode, flushCloudSaves, ownerKey, sessions.currentId, setManualCode, strudel]);

  const importSession = sessions.importSession;
  const playFeatured = featuredPreview.play;
  // Picking a tile is what parks the player bar on it, so the bar always shows
  // the piece you last reached for rather than trailing a separate selection.
  const handleFeaturedPlay = useCallback((piece: FeaturedPiece) => {
    setFeaturedId(piece.id);
    void playFeatured(piece);
  }, [playFeatured]);

  /* Reading a piece parks the bar on it too — opening a record, or turning its
     track column, is choosing what the transport points at. The audition goes
     quiet with it: the bar names one piece, so letting a different one carry on
     sounding underneath would make the bar say the wrong thing. Reaching for
     the piece already sounding, or the one holding a paused playhead, is not a
     change and leaves the transport alone. */
  const handleFeaturedSelect = useCallback((piece: FeaturedPiece) => {
    setFeaturedId(piece.id);
    if (featuredPlayingId !== piece.id && featuredPausedId !== piece.id) {
      stopFeaturedPreview();
    }
  }, [featuredPausedId, featuredPlayingId, stopFeaturedPreview]);

  const handleOpenFeaturedInStudio = useCallback(async (piece: FeaturedPiece) => {
    setOpeningFeatured(true);
    try {
      // The audition is over: what you are about to look at is the studio's
      // copy of this piece, which the studio's own transport plays.
      stopFeaturedPreview();
      await importSession(featuredSessionDraft(piece));
      handlePrimaryNavSelect('home');
    } finally {
      setOpeningFeatured(false);
    }
  }, [handlePrimaryNavSelect, importSession, stopFeaturedPreview]);

  const handleNewSession = useCallback(async () => {
    const navigation = ++mobileNavigationRef.current;
    if (sessions.currentId) {
      const save = persistAndFlushOutgoingSession(sessions.currentId, draftCode);
      if (!isMobile) await save;
    }
    if (isMobile && mobileNavigationRef.current !== navigation) return;
    strudel.stop();
    // The last turn's next-step chips belong to the conversation being left,
    // exactly as on a switch — a fresh session opens on its own placeholder.
    setCommitSuggestions(null);
    sessions.newSession();
    if (isDemoMode()) setDemoStep(0);
  }, [draftCode, strudel, sessions, persistAndFlushOutgoingSession, isMobile]);

  /* The notice delays release/delete writes long enough for Undo to remain a
     real cancellation while the session stays in its current collection. */
  const [favoriteNotice, setFavoriteNotice] = useState<FavoriteNotice | null>(null);
  const [favoritesFocus, setFavoritesFocus] = useState<{ id: string } | null>(null);
  const [selectedFavoriteId, setSelectedFavoriteId] = useState<string | null>(null);
  const selectedAccountFavoriteSummary = displayedFavoriteItems.find(
    (summary) => summary.id === selectedFavoriteId,
  ) ?? cloudFavoriteItems.find((summary) => summary.id === selectedFavoriteId) ?? null;
  const selectedAccountFavoriteDetail = selectedAccountFavoriteSummary
    ? cloudDetails.get(selectedAccountFavoriteSummary.id)?.session ?? null
    : null;
  /* Memoised for its identity, not for the work. `sessionAsFavorite` builds a
     new object out of the same two inputs every time it is called, and the
     Favorites page hands that object straight down to the archive as the
     conversation being read — where a fresh one is indistinguishable from a
     different favorite having been opened, and takes the reading back to its
     end. Any render of this component was enough: a track starting, a hover
     three panes away. So the object changes when the detail or the summary
     behind it does, and at no other time. */
  const selectedAccountFavorite = useMemo(
    () => (selectedAccountFavoriteDetail && selectedAccountFavoriteSummary
      ? sessionAsFavorite(isMobile ? {
        ...selectedAccountFavoriteDetail,
        title: fullSessionTitle(selectedAccountFavoriteDetail.title, selectedAccountFavoriteDetail.messages),
      } : selectedAccountFavoriteDetail, {
        favoritedAt: selectedAccountFavoriteSummary.favoritedAt,
      })
      : null),
    [isMobile, selectedAccountFavoriteDetail, selectedAccountFavoriteSummary],
  );
  const selectedAccountFavoriteError = cloudDetailError
    && cloudDetailError.id === selectedAccountFavoriteSummary?.id
    ? cloudDetailError.error
    : null;
  /* The selection outliving the row it points at — the entry was deleted, or
     let go of — is cleared here so the page falls back to its own first row.

     Written against the latest value rather than against the one this render
     closed over, because the page below has already answered the same event by
     the time this runs. A deletion re-renders both, and effects commit
     child-first: Favorites sees its open entry gone, picks the next row and
     asks for it through `onSelect`, and that queues the id of a row that is
     very much in the list. Reading `selectedFavoriteId` from the render's
     closure would then see the *deleted* id, still true of a value that no
     longer exists, and null the new pick straight back out — leaving the page
     open on a favorite nothing ever fetched, which is the spinner that never
     resolves. The updater form asks the question of the id that is actually
     set. */
  useEffect(() => {
    setSelectedFavoriteId((selected) => (
      selected
        && !displayedFavoriteItems.some((summary) => summary.id === selected)
        && !cloudFavoriteItems.some((summary) => summary.id === selected)
        && !cloudDetails.has(selected)
        ? null
        : selected
    ));
  }, [cloudDetails, cloudFavoriteItems, displayedFavoriteItems]);
  /* The row a notice is holding back — out of the collection while the undo
     behind the bar can still put it back. A settled notice holds nothing: its
     move is already written, and the library's own list is already the truth
     about where that conversation is. */
  const pendingFavoriteId = !favoriteNotice?.settled
    && (favoriteNotice?.kind === 'released' || favoriteNotice?.kind === 'deleted')
    ? favoriteNotice.favorite.id
    : null;
  const cloudFavoriteConversations = useMemo(
    () => displayedFavoriteItems.filter((summary) => summary.id !== pendingFavoriteId).map((summary) => {
      if (!isMobile) return summary;
      const detail = cloudDetails.get(summary.id)?.session
        ?? sessions.sessions.find((session) => session.id === summary.id);
      return detail ? { ...summary, title: fullSessionTitle(summary.title, detail.messages) } : summary;
    }),
    [displayedFavoriteItems, pendingFavoriteId, isMobile, cloudDetails, sessions.sessions],
  );

  const reportSessionActionError = useCallback((error: unknown) => {
    console.warn('[sessions] session action failed.', error);
    if (cloudErrorStatus(error) === 401) setAccountOpen(true);
    if (cloudErrorStatus(error) !== 404) strudel.setError(t('requestFailed'));
  }, [strudel]);
  const reportFavoriteDeleteError = useCallback((error: unknown) => {
    console.warn('[favorites] failed to delete session.', error);
    if (cloudErrorStatus(error) === 401) setAccountOpen(true);
    strudel.setError(t('favoriteActionFailed'));
  }, [strudel]);
  /* On a phone a name is written from a list the reader has not left, so the
     row is loaded without being opened: `openSession` would make it the
     current conversation and drop the studio the reader is still in. */
  const prepareForRename = useCallback(async (summary: SessionSummary) => {
    if (!isMobile) return openCloudSession(summary);
    if (sessions.sessions.some((session) => session.id === summary.id)) return undefined;
    const detail = await readCloudSession(summary);
    const accepted = await sessions.acceptCloudDetail(detail, { activate: false });
    if (!accepted || !sessions.holdsSnapshot(accepted)) throw new DOMException('Stale detail', 'AbortError');
    return accepted;
  }, [isMobile, openCloudSession, readCloudSession, sessions]);
  const { deleteSession: deleteSessionAction, renameSession: handleRenameSession } = useSessionActions({
    ownerId: auth.user?.id,
    sessions,
    library: cloudLibrary,
    onError: reportSessionActionError,
    prepareForRename,
  });

  const commitPendingDelete = useCallback(async (notice: FavoriteNotice | null): Promise<boolean> => {
    if (notice?.kind !== 'released' && notice?.kind !== 'deleted') return false;
    // Already written where it was asked for. See `settled`.
    if (notice.settled) return false;
    if (!auth.user) return false;
    if (notice.kind === 'deleted') {
      // Deletion already removes the source session. Updating its favorite
      // marker first would enqueue a checkpoint that could race the delete and
      // resurrect the session in the cloud.
      const sourceSessionId = notice.session?.id
        ?? notice.favorite.sourceSessionId
        ?? notice.favorite.sessionId
        ?? notice.favorite.id;
      deleteSessionAction(sourceSessionId, reportFavoriteDeleteError);
      return true;
    }
    try {
      await unfavoriteCloudSession(notice.summary ?? notice.favorite.id);
      return true;
    } catch (error) {
      console.warn('[favorites] failed to update session favorite state.', error);
      if (auth.user && cloudErrorStatus(error) === 401) setAccountOpen(true);
      strudel.setError(t('favoriteActionFailed'));
      return false;
    }
  }, [auth.user, deleteSessionAction, reportFavoriteDeleteError, strudel, unfavoriteCloudSession]);

  const noticeSeqRef = useRef(0);

  const noticeFor = useCallback((
    kind: FavoriteActionKind,
    session: Session | undefined,
    favorite: FavoriteConversation,
    summary?: FavoriteSummary,
    settled = false,
  ): number => {
    void commitPendingDelete(favoriteNotice);
    const id = ++noticeSeqRef.current;
    setFavoriteNotice({
      id,
      kind,
      session,
      favorite,
      summary,
      settled,
    });
    return id;
  }, [commitPendingDelete, favoriteNotice]);

  const handleFavoriteSession = useCallback(async (
    id: string,
    clickedItem?: Session | SessionSummary,
  ) => {
    const navigation = mobileNavigationRef.current;
    if (!auth.user) {
      setAccountOpen(true);
      return;
    }
    const userId = auth.user.id;
    if (authUserIdRef.current !== userId) return;
    const summary = clickedItem?.id === id
      ? clickedItem
      : displayedHistoryItems.find((candidate) => candidate.id === id)
      ?? cloudHistoryItems.find((candidate) => candidate.id === id);
    if (!summary) return;
    const isCurrentSession = sessions.currentId === id;
    try {
      if (isCurrentSession) {
        const restoring = isMobile && mobileCodeRestoreRef.current?.id === id
          ? mobileCodeRestoreRef.current : null;
        await setManualCode(restoring?.code ?? strudel.code, id);
        await flushCloudSaves(id);
      }
      const favoriteSummary = await favoriteCloudSession(summary);
      noticeFor('kept', undefined, favoriteNoticeFromSummary(favoriteSummary), favoriteSummary);
      /* Whenever the collection is next opened, it opens on this.
       *
       * The page remembers the entry it was last left on, which is right for
       * coming back to a collection and wrong for coming back to one that has
       * just grown: the thing that was kept a moment ago is the reason for the
       * visit, and finding the page on the entry before it reads as the keeping
       * not having taken. Saying so here covers every way in — the notice's
       * 'view', the nav, the drawer — rather than only the one with a button on
       * it. */
      setFavoritesFocus({ id: favoriteSummary.id });
      if (isCurrentSession && (!isMobile || (
        currentIdRef.current === id && mobileNavigationRef.current === navigation
      ))) await handleNewSession();
    } catch (error) {
      console.warn('[favorites] failed to favorite cloud session.', error);
      if (cloudErrorStatus(error) === 401) setAccountOpen(true);
      strudel.setError(t('favoriteActionFailed'));
    }
  }, [auth.user, cloudHistoryItems, displayedHistoryItems, favoriteCloudSession, flushCloudSaves, handleNewSession, noticeFor, sessions.currentId, setManualCode, strudel, isMobile]);

  const handleUnfavorite = useCallback((conversation: FavoriteConversation) => {
    if (!auth.user) {
      setAccountOpen(true);
      return;
    }
    const sourceId = conversation.sourceSessionId ?? conversation.sessionId ?? conversation.id;
    const summary = displayedFavoriteItems.find((candidate) => candidate.id === sourceId)
      ?? cloudFavoriteItems.find((candidate) => candidate.id === sourceId)
      ?? displayedFavoriteItems.find((candidate) => candidate.id === conversation.id)
      ?? cloudFavoriteItems.find((candidate) => candidate.id === conversation.id);
    if (!summary) return;
    const session = cloudDetails.get(summary.id)?.session
      ?? sessions.sessions.find((candidate) => candidate.id === sourceId);
    noticeFor('released', session, conversation, summary);
  }, [auth.user, cloudDetails, cloudFavoriteItems, displayedFavoriteItems, noticeFor, sessions.sessions]);

  /* The same act, for a layout that has already asked.
   *
   * The notice above is a report with an undo held open behind it: the release
   * is not committed when the star is pressed but when the strip is dismissed,
   * which is what makes "undo" mean anything. The mobile Favorites page puts
   * the question first instead — a panel in the middle of the page that nothing
   * happens without — so by the time this is called the answer is already in,
   * and a strip offering to take it back would be asking twice.
   *
   * `unfavoriteSession` carries the whole move on its own: the row leaves the
   * collection and arrives in the history at once, and goes back where it was
   * if the request fails.
   */
  const handleReleaseFavorite = useCallback((conversation: FavoriteConversation) => {
    if (!auth.user) {
      setAccountOpen(true);
      return;
    }
    const sourceId = conversation.sourceSessionId ?? conversation.sessionId ?? conversation.id;
    const summary = cloudFavoriteItems.find((candidate) => candidate.id === sourceId)
      ?? cloudFavoriteItems.find((candidate) => candidate.id === conversation.id);
    if (!summary) return;
    /* Said as the row leaves, not after the write lands. The question was
       answered a moment ago and the collection has already changed under it;
       a line that waited for the network would arrive after the reader had
       moved on, and would be reporting a request rather than the move. */
    const noticeId = noticeFor('released', undefined, conversation, summary, true);
    void unfavoriteCloudSession(summary).catch((error) => {
      console.warn('[favorites] failed to release favorite.', error);
      if (cloudErrorStatus(error) === 401) setAccountOpen(true);
      strudel.setError(t('favoriteActionFailed'));
      /* The row goes back into the collection, so the line that said it had
         left goes too — unless something else has since taken the bar. */
      setFavoriteNotice((notice) => (notice?.id === noticeId ? null : notice));
    });
  }, [auth.user, cloudFavoriteItems, noticeFor, strudel, unfavoriteCloudSession]);

  const handleDeleteFavorite = useCallback((conversation: FavoriteConversation) => {
    if (!auth.user) {
      setAccountOpen(true);
      return;
    }
    const sourceId = conversation.sourceSessionId ?? conversation.sessionId ?? conversation.id;
    deleteSessionAction(sourceId, reportFavoriteDeleteError);
  }, [auth.user, deleteSessionAction, reportFavoriteDeleteError]);

  const dismissFavoriteNotice = useCallback(() => {
    // Letting the notice go is what commits the deletion it was holding.
    void commitPendingDelete(favoriteNotice);
    setFavoriteNotice(null);
  }, [commitPendingDelete, favoriteNotice]);

  const undoFavoriteNotice = useCallback(() => {
    if (!favoriteNotice) return;
    if (favoriteNotice.kind === 'kept') {
      if (!auth.user) {
        setFavoriteNotice(null);
        return;
      }
      const undo = unfavoriteCloudSession(favoriteNotice.summary ?? favoriteNotice.favorite.id);
      void undo.catch((error) => {
        console.warn('[favorites] failed to undo session favorite.', error);
        strudel.setError(t('favoriteActionFailed'));
      });
    }
    setFavoriteNotice(null);
  }, [auth.user, favoriteNotice, strudel, unfavoriteCloudSession]);

  const handleSwitchSession = useCallback(async (id: string) => {
    const navigation = ++mobileNavigationRef.current;
    if (sessions.currentId !== id) {
      if (sessions.currentId) {
        const save = persistAndFlushOutgoingSession(sessions.currentId, draftCode);
        if (!isMobile) await save;
      }
    }
    setCommitSuggestions(null);
    setUnreadSessions((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    const workingCopy = sessions.sessions.find((session) => session.id === id);
    const summary = auth.user
      ? displayedHistoryItems.find((candidate) => candidate.id === id)
        ?? cloudHistoryItems.find((candidate) => candidate.id === id)
      : undefined;
    /* A conversation this device already holds opens on the copy it holds —
       the switch is a local one, and nothing waits on the network. What the
       cloud is asked for afterwards is only a correction: whether another
       device has written this conversation since. A turn still being answered
       is not asked about at all; its working copy is being written right now,
       and the cloud's idea of it is the past. */
    if (workingCopy) {
      sessions.switchTo(id);
      const cloudIsAhead = summary !== undefined && (summary.updatedAt > workingCopy.updatedAt || workingCopy.gridVersion !== undefined);
      if (cloudIsAhead && !loadingSessions.has(id)) {
        // Revalidation may update this copy, but cannot activate an old row.
        revalidatedVersionRef.current = `${summary.id}:${summary.updatedAt}`;
        void refreshWorkingCopy(summary, workingCopy, navigation).catch((error) => {
          if (error instanceof Error && error.name === 'AbortError') return;
          console.warn('[sessions] background session revalidation failed.', error);
          if (cloudErrorStatus(error) === 401) setAccountOpen(true);
        });
      }
      return;
    }
    // Nothing local to open: this device is seeing the conversation for the
    // first time, and the read is the switch.
    if (auth.user) {
      if (!summary) return;
      try {
        if (isMobile) {
          const detail = await readCloudSession(summary);
          if (mobileNavigationRef.current !== navigation) return;
          const accepted = await sessions.acceptCloudDetail(detail, { activate: false });
          if (!accepted || !sessions.holdsSnapshot(accepted) || mobileNavigationRef.current !== navigation) return;
          sessions.switchTo(id);
        } else {
          await openCloudSession(summary);
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        console.warn('[sessions] failed to open cloud session.', error);
        if (cloudErrorStatus(error) === 401) setAccountOpen(true);
        // Gone from the cloud is gone: the library has already dropped the
        // summary, and there is nothing to open.
        if (cloudErrorStatus(error) === 404) return;
        strudel.setError(t('requestFailed'));
      }
      return;
    }
    sessions.switchTo(id);
  }, [
    auth.user,
    cloudHistoryItems,
    displayedHistoryItems,
    loadingSessions,
    refreshWorkingCopy,
    openCloudSession,
    readCloudSession,
    isMobile,
    persistAndFlushOutgoingSession,
    sessions,
    strudel,
    draftCode,
  ]);

  /* The first-run guide: four preset turns of a first creation, on either
     layout (useFirstCreation; the phone ends in the code window). See
     src/onboarding/. */
  const leaveSessionForPractice = useCallback(async () => {
    if (sessions.currentId) {
      // Same as a switch: a phone does not wait on the network to move on.
      const save = persistAndFlushOutgoingSession(sessions.currentId, draftCode);
      if (!isMobile) await save;
    }
    setCommitSuggestions(null);
  }, [isMobile, persistAndFlushOutgoingSession, sessions.currentId, draftCode]);
  const focusChatInput = useCallback(() => setInputFocusTrigger((n) => n + 1), []);
  const guideEnabled = isTopWindow && !isVideoMode && !isDemoMode();
  const guideCanAutoInvite = !arrivedForTask
    && !auth.loading
    && !auth.recoveringPassword
    && !sessions.isLoading
    && importStatus !== 'loading'
    && !isReplaying;
  // Anything else that needs the screen — a sign-in, the guest import, a
  // settings dialog — takes it; the tour steps back and returns after.
  const guideStudioActive = primaryNavItem === 'home'
    && !auth.oauthErrorKey
    && !accountOpen
    && !guestImportSessions
    && !importingGuestHistory;

  /* A preset turn of the guide plays out through the same session writers,
     live Router state and thinking indicator as a real agent turn; its stop
     key aborts the controller registered here. */
  const creationWriter = useMemo((): CreationTurnWriter => ({
    addUserMessage: (text, sessionId) => sessions.addUserMessage(text, { sessionId }),
    addRouterProgress: (entry, sessionId) =>
      sessions.addProgress('router_progress', entry.title, { sessionId, routerProgress: entry }),
    updateLive: (sessionId, update) => sessions.updateLiveRouterProgress(sessionId, update),
    addAssistantMessage: (text, code, sessionId, revision) =>
      sessions.addAssistantMessage(text, code, sessionId, revision, 'normal'),
    setCurrentCode: (code, sessionId) => sessions.setCurrentCode(code, sessionId),
    checkpoint: (sessionId) => sessions.checkpointSession(sessionId),
    beginGenerating: (sessionId) => {
      sessions.updateLiveRouterProgress(sessionId);
      setLoadingSessions((prev) => new Set(prev).add(sessionId));
      const controller = new AbortController();
      abortControllersRef.current.set(sessionId, controller);
      return controller;
    },
    endGenerating: (sessionId, controller) => {
      if (abortControllersRef.current.get(sessionId) !== controller) return;
      sessions.updateLiveRouterProgress(sessionId);
      abortControllersRef.current.delete(sessionId);
      setLoadingSessions((prev) => {
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
    },
  }), [sessions]);
  const creationStudio = useMemo(() => ({
    play: (code: string) => strudel.play(code, 'onboarding'),
    stop: () => strudel.stop(),
  }), [strudel]);
  const firstCreation = useFirstCreation({
    ownerKey,
    layout: isMobile ? 'mobile' : 'desktop',
    enabled: guideEnabled,
    canAutoInvite: guideCanAutoInvite,
    studioActive: guideStudioActive,
    guestEligible: guestOnboardingEligible,
    sessions: sessions.sessions,
    currentId: sessions.currentId,
    isPersistent: sessions.isPersistent,
    importSession: sessions.importSession,
    switchToSession: handleSwitchSession,
    leaveCurrentSession: leaveSessionForPractice,
    startNewSession: handleNewSession,
    focusInput: focusChatInput,
    writer: creationWriter,
    studio: creationStudio,
  });

  const noteRealCreationInstruction = firstCreation.noteRealInstruction;
  useEffect(() => {
    noteRealInstructionRef.current = noteRealCreationInstruction;
  }, [noteRealCreationInstruction]);
  const openOnboarding = firstCreation.openFromMenu;
  const handleOpenOnboarding = useCallback(() => {
    setNavDrawerOpen(false);
    handlePrimaryNavSelect('home');
    openOnboarding();
  }, [handlePrimaryNavSelect, openOnboarding, setNavDrawerOpen]);

  /* ── The guide on a phone ──
     Each turn plays from its reply's widget on its own (a committed take is
     the one the widget lights for). After the fourth, the reader opens the
     code window with its own key; "Got it" on the code shuts it again, and
     the close comes up over the conversation. */
  // The conversation's scrollbars stay out of sight while the guide is on a step (see index.css).
  const guideOnStep = firstCreation.view === 'step';
  useEffect(() => {
    if (!guideOnStep) return;
    document.documentElement.setAttribute('data-guide-active', '');
    return () => document.documentElement.removeAttribute('data-guide-active');
  }, [guideOnStep]);

  const spacePlayPending = useRef(false);
  const handlePlaybackShortcut = useEffectEvent((event: KeyboardEvent) => {
    // Option + period mirrors Strudel's Alt + period binding.
    if (event.altKey && event.code === 'Period' && event.key !== '.') {
      event.preventDefault();
      if (strudel.isPlaying) strudel.pause();
      else if (strudel.engineReady) void strudel.play();
      return;
    }

    if (event.key !== ' ' || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!guideStudioActive || guideOnStep || navDrawerOpen || isVideoMode || auth.recoveringPassword) return;

    const target = event.target;
    if (target instanceof Element && target.closest(
      'input, textarea, select, button, summary, a[href], [contenteditable]:not([contenteditable="false"]), ' +
      '[role="textbox"], [role="button"], [role="checkbox"], [role="slider"], [role="switch"], ' +
      '[role="menuitem"], [role="tab"], [role="option"]',
    )) return;

    if (!strudel.isPlaying && (!strudel.engineReady || strudel.isStarting || !strudel.code.trim())) return;
    event.preventDefault();
    if (event.repeat) return;

    if (strudel.isPlaying) {
      strudel.pause();
    } else if (!spacePlayPending.current) {
      spacePlayPending.current = true;
      void handlePlay().finally(() => { spacePlayPending.current = false; });
    }
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handlePlaybackShortcut(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const creationPhoneStep = isMobile && firstCreation.view === 'step' ? firstCreation.step : null;
  const creationCodeOpened = firstCreation.codeOpened;
  useEffect(() => {
    if (creationPhoneStep === 'open-code' && codeSheetOpen) creationCodeOpened();
  }, [creationPhoneStep, codeSheetOpen, creationCodeOpened]);
  const lastPhoneStepRef = useRef(creationPhoneStep);
  useEffect(() => {
    const was = lastPhoneStepRef.current;
    lastPhoneStepRef.current = creationPhoneStep;
    if (was === 'read-code' && creationPhoneStep === 'done') setCodeSheetOpen(false);
  }, [creationPhoneStep, setCodeSheetOpen]);
  /** Slow enough to watch the whole piece go by. */
  const PHONE_CODE_SCROLL_MS = 3200;
  const revealPhoneCode = useCallback(() => {
    strudel.scrollCodeToBottomEased(PHONE_CODE_SCROLL_MS, 'inOut');
  }, [strudel]);

  /* ── The guide on a desktop ──
     Where the layers the explained turn added sit in the editor, by their
     markers — never a line number: from the first one's start to the last
     one's end. */
  const creationStep = !isMobile && firstCreation.view === 'step' ? firstCreation.step : null;
  const creationExplainTurn = creationStep !== null ? firstCreation.explainTurn : null;
  const creationAddedLayers = firstCreation.addedLayers;
  const creationAddedRange = useMemo(() => {
    if (creationExplainTurn === null || creationExplainTurn < 2) return null;
    const layers = parseScore(strudel.code).layers.filter((layer) => creationAddedLayers.includes(layer.name));
    if (!layers.length) return null;
    const first = layers[0];
    const last = layers[layers.length - 1];
    const firstSlot = strudel.code.slice(first.rawStart, first.rawEnd);
    const lastSlot = strudel.code.slice(last.rawStart, last.rawEnd);
    return {
      from: first.rawStart + (firstSlot.length - firstSlot.trimStart().length),
      to: last.rawStart + lastSlot.trimEnd().length,
    };
  }, [creationExplainTurn, creationAddedLayers, strudel.code]);

  const creationSending = firstCreation.sending;
  const creationComposeTurn = creationStep !== null ? firstCreation.composeTurn : null;
  const getCodeRangeRect = strudel.getCodeRangeRect;
  const scrollCodeToBottomEased = strudel.scrollCodeToBottomEased;
  const scrollCodePositionIntoViewEased = strudel.scrollCodePositionIntoViewEased;
  const CREATION_SCROLL_MS = 1400;
  /** Room round the framed lines, and the frame's least distance from the code window's top and bottom. */
  const CREATION_FRAME_PAD = 6;
  const CREATION_FRAME_INSET = 8;
  const creationTarget = useMemo((): TourTarget | null => {
    if (creationComposeTurn !== null) {
      return {
        key: `compose-${creationComposeTurn}`,
        resolve: () => visibleRectOf('[data-onboarding-target="composer"]'),
        interactive: !creationSending,
        // The field's own edge, not a margin round it.
        padding: 0,
        placement: 'above-start',
        matchWidth: true,
      };
    }
    if (creationExplainTurn === 1) {
      return {
        key: 'explain-1',
        resolve: () => visibleRectOf('[data-onboarding-target="code"]'),
        interactive: false,
      };
    }
    if (creationExplainTurn !== null) {
      const range = creationAddedRange;
      return {
        key: `explain-${creationExplainTurn}:${range?.from ?? 'none'}`,
        resolve: () => {
          const code = visibleRectOf('[data-onboarding-target="code"]');
          const lines = range ? getCodeRangeRect(range.from, range.to) : null;
          if (!code || !lines) return code;
          // The frame keeps its top and bottom edges inside the code window,
          // a little in from them, however tall the added layers are.
          const top = Math.max(lines.top - CREATION_FRAME_PAD, code.top + CREATION_FRAME_INSET);
          const bottom = Math.min(lines.top + lines.height + CREATION_FRAME_PAD, code.top + code.height - CREATION_FRAME_INSET);
          const left = lines.left - CREATION_FRAME_PAD;
          return { left, top, width: lines.width + CREATION_FRAME_PAD * 2, height: Math.max(0, bottom - top) };
        },
        padding: 0,
        interactive: false,
        // Once the spotlight is up it stays put; only the code scrolls under it.
        freezeHole: true,
        // The added layers are at the end of the piece: a scroll slow enough
        // to follow, and the spotlight only once it has come to rest.
        reveal: () => scrollCodeToBottomEased(CREATION_SCROLL_MS, 'inOut'),
        settleMs: CREATION_SCROLL_MS,
        // When the added layers are taller than the editor (turn 3), the
        // bottom leaves the first one's marker and comment above the fold:
        // once the spotlight is up, ease back to where they begin.
        afterShown: () => { if (range) scrollCodePositionIntoViewEased(range.from, CREATION_SCROLL_MS); },
      };
    }
    return null;
  }, [creationComposeTurn, creationExplainTurn, creationSending, creationAddedRange, getCodeRangeRect, scrollCodeToBottomEased, scrollCodePositionIntoViewEased]);

  // Every compose step, on either layout, holds the field to its preset,
  // which types itself in once that step's card has appeared.
  // While the guide runs, the field shows no placeholder or suggestions of its own.
  const creationGuiding = firstCreation.view !== 'hidden';
  const [creationCardShown, setCreationCardShown] = useState<FirstCreation['step'] | null>(null);
  const creationPresetTurn = firstCreation.view === 'step' ? firstCreation.composeTurn : null;
  const onboardingPresetLock = creationPresetTurn !== null && firstCreation.presetText !== null
    ? {
        text: firstCreation.presetText,
        busy: firstCreation.sending,
        onSend: () => { void firstCreation.sendTurn(); },
        startTyping: creationCardShown === firstCreation.step,
      }
    : undefined;
  const lastConversationMessage = current?.messages.findLast((message) => message.role !== 'progress');
  const pendingStepwiseChoice = !isLoading
    && !isReplaying
    && !isVideoMode
    && !creationGuiding
    && !onboardingPresetLock
    && lastConversationMessage?.role === 'assistant'
    && !lastConversationMessage.isGreeting
    ? parseStepwiseChoice(lastConversationMessage.content)
    : null;
  const composerInputMode = pendingStepwiseChoice ? 'choice' : 'normal';

  /* The phone's lists are reached through a stack this can unwind under the
     reader — a row deleted from the drawer must not leave a detail view open
     on it — so the navigation this delete belongs to is noted before the
     action runs. See mobileNavigationRef. */
  const handleDeleteSession = useCallback((id: string) => {
    if (isMobile) ++mobileNavigationRef.current;
    accepting.current.get(id)?.abort();
    const controller = abortControllersRef.current.get(id);
    if (controller) {
      abortControllersRef.current.delete(id);
      controller.abort();
      setLoadingSessions(previous => {
        if (!previous.has(id)) return previous;
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
    sessions.updateLiveRouterProgress?.(id);
    if (sessions.currentId === id) discardHummingDraft();
    deleteSessionAction(id);
  }, [deleteSessionAction, discardHummingDraft, isMobile, sessions]);


  const handleOpenFavoriteInStudio = useCallback((code: string) => {
    if (!auth.user) {
      setAccountOpen(true);
      return;
    }
    void sessions.importSession({
      /* A new session that happens to start on this code — nothing of the
         conversation that wrote it, not its name and not its exchange. What is
         kept is an archive: it is finished, it is read where it is kept, and it
         does not move. Carrying it over would put a second copy of it in the
         history to drift away from the one on the Favorites page, under a name
         that says it is that conversation when it is not one yet. So the studio
         opens the way it opens for anything: its own title, its own opening
         line, and the code loaded and ready to be played with. */
      title: t('newSessionTitle'),
      code,
      messages: [makeGreetingMessage()],
    }).then(() => handlePrimaryNavSelect('home')).catch((error) => {
      console.warn('[favorites] failed to continue snapshot.', error);
      strudel.setError(t('favoriteActionFailed'));
    });
  }, [auth.user, handlePrimaryNavSelect, sessions, strudel]);

  const handleSelectFavorite = useCallback((summary: FavoriteSummary) => {
    if (!auth.user) {
      setAccountOpen(true);
      return;
    }
    /* The studio session's flush runs alongside the open, not in front of it.
       Reading a favorite never touches the studio's session — the detail is
       not accepted into it — so the two have no order between them, and the
       flush is durable enough to finish on its own. Waiting on a network write
       before the first local read is what put a spinner on a page whose
       contents this device already has. */
    if (sessions.currentId && sessions.currentId !== summary.id) {
      void persistAndFlushOutgoingSession(sessions.currentId, draftCode);
    }
    setSelectedFavoriteId(summary.id);
    void openCloudFavorite(summary).catch((error) => {
      if (cloudErrorStatus(error) === 401) setAccountOpen(true);
    });
  }, [auth.user, openCloudFavorite, persistAndFlushOutgoingSession, sessions.currentId, draftCode]);

  const retrySelectedFavorite = useCallback(() => {
    void retryCloudDetail().catch((error) => {
      if (cloudErrorStatus(error) === 401) setAccountOpen(true);
    });
  }, [retryCloudDetail]);

  useEffect(() => {
    if (!auth.user || primaryNavItem !== 'favorites' || !cloudLibraryEnabled) return;
    void ensureCloudFavorites().catch((error) => {
      if (cloudErrorStatus(error) === 401) setAccountOpen(true);
    });
  }, [auth.user, cloudLibraryEnabled, ensureCloudFavorites, primaryNavItem]);

  useEffect(() => {
    const errors = [
      cloudHistoryInitialError,
      cloudHistoryMoreError,
      cloudFavoritesInitialError,
      cloudFavoritesMoreError,
      historySearch.collection.initialError,
      historySearch.collection.moreError,
      favoritesSearch.collection.initialError,
      favoritesSearch.collection.moreError,
      cloudDetailError?.error,
    ];
    if (auth.user && errors.some((error) => cloudErrorStatus(error) === 401)) {
      setAccountOpen(true);
    }
  }, [
    auth.user,
    cloudDetailError,
    cloudFavoritesInitialError,
    cloudFavoritesMoreError,
    cloudHistoryInitialError,
    cloudHistoryMoreError,
    favoritesSearch.collection.initialError,
    favoritesSearch.collection.moreError,
    historySearch.collection.initialError,
    historySearch.collection.moreError,
  ]);

  /* "Take me there" — the page the conversation is on now, opened on it. Only
     the two reversible moves have one; a deletion has nowhere to go. */
  const viewFavoriteNotice = useCallback(() => {
    if (!favoriteNotice) return;
    const noticeToView = favoriteNotice;
    const { kind, session, favorite } = noticeToView;
    setFavoriteNotice(null);
    if (kind === 'kept') {
      setFavoritesFocus({ id: favorite.id });
      setFavoritesVisited(true);
      handlePrimaryNavSelect('favorites');
      return;
    }
    if (kind === 'released' && session) {
      // "View" is another way of accepting the release, not an undo. Commit
      // the session state before returning to Studio so it re-enters history.
      void (async () => {
        const committed = await commitPendingDelete(noticeToView);
        if (!committed) return;
        if (auth.user) {
          const releasedSession = { ...session };
          delete releasedSession.favoritedAt;
          await sessions.acceptCloudDetail(releasedSession);
        } else {
          await handleSwitchSession(session.id);
        }
        handlePrimaryNavSelect('home');
      })().catch((error) => {
        console.warn('[favorites] failed to open released session.', error);
        if (auth.user && cloudErrorStatus(error) === 401) setAccountOpen(true);
        strudel.setError(t('requestFailed'));
      });
    }
  }, [auth.user, commitPendingDelete, favoriteNotice, handlePrimaryNavSelect, handleSwitchSession, sessions, strudel]);

  /* Wired once and hung in whichever shell is up. It is the same page on
     both — it works out for itself what a phone does with a gallery — and
     two copies of this many props would be two places to keep in step. */
  /* Which of the mobile shell's pages is up. Desktop reads `primaryNavItem`
     directly; these are the same question asked once, where the mobile tree
     asks it of every part of itself. */
  const onFavoritesPage = primaryNavItem === 'favorites';
  const onFeaturedPage = primaryNavItem === 'featured';
  /* Desktop only: a window narrowed to the phone layout while it is up is
     back in the studio (see the effect that resets it). */
  const onAuditionPage = !isMobile && primaryNavItem === 'audition';
  /* The studio stands behind the gallery pages and the sound library rather
     than in place of any of them: it holds the editor the audio engine is
     bound to. */
  const onStudioPage = !onFavoritesPage && !onFeaturedPage && !onAuditionPage;
  useVisualViewportSync(mobileStudioRef, isMobile && onStudioPage);
  /* Which conversation the history list draws as open — a question about the
     page in front of the reader, not about which session is loaded.
     `sessions.currentId` is the second of those and stays set while a gallery is
     up, because the studio behind it is still holding that conversation and
     anything still generating still belongs to it. So the highlight asks the
     narrower question, and asks it by naming the studio rather than by ruling
     out the pages that are not it: a page added later would arrive inside
     `onStudioPage` and inherit a highlight that is not about it. */
  const historyHighlightId = primaryNavItem === 'home' ? sessions.currentId : null;
  /* The system's own chrome follows the same question — see
     useBrowserChromeColor. Featured stands on its own ground; every other
     page (including the two full-width mobile pages folded into onStudioPage's
     opposite) shares the studio's. Two more things ride along on top of that
     base answer rather than needing a bucket of their own: a record open on
     Featured tints it with that record's own colour, and the code window's
     scrim — which as a `fixed inset-0` backdrop can only ever reach the
     document — is mixed in by hand so the phone's own notch and toolbar strips
     go dark with the rest of the page instead of staying lit. */
  const browserChromeOverlay = guestImportSessions || accountOpen || auth.oauthErrorKey
    ? 'auth'
    : codeSheetOpen || favoritesCodeOpen
      ? 'code'
      : null;
  useBrowserChromeColor(onFeaturedPage ? 'featured' : 'studio', {
    tint: onFeaturedPage ? featuredAccent : null,
    overlay: browserChromeOverlay,
  });

  /* Wired once and hung in whichever shell is up, the same as the collection
     below it: it is one page that works out for itself what a phone does with
     a shelf.

     First-visit gating: the page's chunk and mount both wait for its first
     navigation (or the business action that opens it). Afterwards the original
     hidden-mount behaviour returns — the shell below keeps rendering it, with
     `active` pausing tilt/animation/background work. */
  const featuredPage = featuredVisited ? (
    <FeatureLoadBoundary fallback={<LazyOverlayFallback />}>
      <LazyFeaturedPage
        pieces={FEATURED_PIECES}
        currentPiece={featuredPiece}
        playingId={featuredPreview.playingId}
        pausedId={featuredPreview.pausedId}
        engineReady={strudel.engineReady}
        opening={openingFeatured}
        /* Hidden rather than unmounted when you leave, so the page has to be
           told when it is the one being looked at. On a phone the shelf leans
           with the device, and a page behind another page has no business
           answering the device. */
        active={onFeaturedPage}
        onPlay={handleFeaturedPlay}
        onSelect={handleFeaturedSelect}
        onStop={featuredPreview.stop}
        onPause={featuredPreview.pause}
        onOpenInStudio={(piece) => void handleOpenFeaturedInStudio(piece)}
        onOpenChange={setOpenFeaturedPiece}
        /* Mobile only: on a phone this page draws its own top bar, and the key
           in it that reaches the rest of the app opens the shell's drawer. */
        onOpenNav={() => setNavDrawerOpen(true)}
      />
    </FeatureLoadBoundary>
  ) : null;

  const favoritesPage = favoritesVisited ? (
    <FeatureLoadBoundary fallback={<LazyOverlayFallback />}>
      <LazyFavoritesPage
        ownerKey={ownerKey}
        // Hidden rather than unmounted when you leave, so the page has
        // to be told when it is the one being looked at.
        active={primaryNavItem === 'favorites'}
        conversations={undefined}
        summaries={auth.user ? cloudFavoriteConversations : undefined}
        searchQuery={auth.user ? favoritesSearch.query : undefined}
        onSearchQueryChange={auth.user ? favoritesSearch.setQuery : undefined}
        selectedId={auth.user ? selectedFavoriteId : undefined}
        detail={auth.user ? selectedAccountFavorite : undefined}
        focus={favoritesFocus}
        /* Both are the empty page's business only, the way the history
           panel's are. Rows on screen — last visit's or this one's — are
           the page; a request still out behind them is not a spinner,
           and one that failed behind them is not an apology in place of
           what the device already has. Saying otherwise would also hold
           the first entry shut, since a page that is loading or broken
           has nothing to open. */
        isLoading={Boolean(
          auth.user
          && cloudFavoriteConversations.length === 0
          && (!cloudLibraryEnabled || displayedFavoriteCollection.initialStatus === 'loading'),
        )}
        error={auth.user && cloudFavoriteConversations.length === 0
          ? displayedFavoriteCollection.initialError
          : null}
        onRetry={auth.user ? displayedFavoriteCollection.retryInitial : undefined}
        detailLoading={Boolean(auth.user && selectedAccountFavoriteSummary && !selectedAccountFavorite && !selectedAccountFavoriteError)}
        detailError={auth.user ? selectedAccountFavoriteError : null}
        onRetryDetail={auth.user ? retrySelectedFavorite : undefined}
        hasMore={auth.user ? displayedFavoriteCollection.nextCursor !== null : false}
        isLoadingMore={Boolean(auth.user && displayedFavoriteCollection.moreStatus === 'loading')}
        loadMoreError={auth.user ? displayedFavoriteCollection.moreError : null}
        onLoadMore={auth.user
          ? (favoritesSearch.active ? favoritesSearch.loadMore : loadMoreCloudFavorites)
          : undefined}
        onRetryLoadMore={auth.user ? displayedFavoriteCollection.retryMore : undefined}
        /* Withheld until the library can actually answer: the page opens
           its first entry the moment one is on screen, and an open that
           throws because the library is still coming up is an open the
           page counts as done. Handing it down when the library is ready
           is what asks for that first entry again. */
        onSelect={auth.user && cloudLibraryEnabled ? handleSelectFavorite : undefined}
        isPlaying={strudel.isPlaying}
        playingCode={strudel.code}
        onPlayCode={auth.user ? (code) => { void strudel.play(code, 'favorite'); } : undefined}
        onStopCode={auth.user ? strudel.stop : undefined}
        /* The phone asks before it acts and so has nothing left to report;
           the desktop reports and holds the undo open. Two handlers, one
           act — see handleReleaseFavorite. */
        onUnfavorite={auth.user ? (isMobile ? handleReleaseFavorite : handleUnfavorite) : undefined}
        onDelete={auth.user ? handleDeleteFavorite : undefined}
        onOpenInStudio={auth.user ? handleOpenFavoriteInStudio : undefined}
        /* Mobile only: on a phone this page draws its own top bar, and the key
           in it that reaches the rest of the app opens the shell's drawer. */
        onOpenNav={() => setNavDrawerOpen(true)}
        onCodeWindowChange={setFavoritesCodeOpen}
      />
    </FeatureLoadBoundary>
  ) : null;

  /* The sound library — desktop only. It plays through the studio's engine,
     which has to be up for it to sound. Gated on its first visit like the
     pages above. */
  const auditionPage = auditionVisited ? (
    <FeatureLoadBoundary fallback={<LazyOverlayFallback />}>
      <LazyAuditionPage
        active={onAuditionPage}
        engineReady={strudel.engineReady}
        previewSound={strudel.previewSound}
        describeSounds={strudel.describeSounds}
      />
    </FeatureLoadBoundary>
  ) : null;

  /* Whether there is anything in the editor to play.
   *
   * The phone keeps the code out of sight behind one key in the corner, which
   * leaves that key saying only that a window exists — the same mark whether
   * there is a piece behind it or an empty buffer. So it takes the accent
   * while there is something to open, the way the star does on a kept
   * conversation: not a state to be changed, a fact about what is in there.
   *
   * Read off the buffer alone rather than off the engine as well. The
   * transport's own disabled state is the right place for "cannot play yet" —
   * an engine coming up is a second or two at the start of a session, and a
   * key that greyed out for it would report on the audio stack rather than on
   * the work.
   */
  const hasPlayableCode = strudel.code.trim().length > 0;

  const localTools = primaryNavItem === 'home' && currentAgentTraceActions && LazyLocalToolsBubble ? (
    <FeatureLoadBoundary fallback={null}>
      <LazyLocalToolsBubble
        key={currentAgentTraceActions.key}
        mobile={isMobile}
        hidden={localToolsHidden}
        onHiddenChange={setLocalToolsHidden}
        read={currentAgentTraceActions.read}
        download={currentAgentTraceActions.download}
      />
    </FeatureLoadBoundary>
  ) : null;

  const responsiveLayout = isMobile ? (
      /* The page stands on the conversation surface rather than on the page
         ground the desktop shell uses. On desktop that ground is what the
         raised panels — conversation column, composer, nav — are seen against,
         and every one of them sits a step above it. Mobile has no such
         arrangement: the stream is the page, so the page has to be the colour
         the stream would have been given, or the composer (which carries the
         same `.chat-input-surface` as desktop's, at the same #0D0D0D) reads as
         a lighter slab laid on a darker page instead of as part of the
         reading. */
      <div className="flex flex-col bg-conversation-surface overflow-hidden" style={{ height: '100%', width: '100%' }}>

        {/* ── Studio ── */}
        {/* The keyboard can pan and shrink the visible viewport independently.
            Size the whole column to it so only the conversation loses space. */}
        <div
          ref={mobileStudioRef}
          data-mobile-studio-viewport={onStudioPage ? 'active' : undefined}
          className={onStudioPage ? 'fixed inset-x-0 top-0 h-[100dvh] flex flex-col overflow-hidden' : 'hidden'}
        >
          {/* ── Top Nav ── */}
          {/* Two doors and the mark between them: the navigation drawer on the
              left, the code window on the right. Everything either of them used
              to be — a new-session key, a history dropdown, an overflow menu of
              settings and links — now lives inside whichever one it belongs to,
              so the bar itself holds nothing that has to be read. */}
          <div
            className="relative flex items-center justify-between px-2 shrink-0"
            style={{ paddingTop: 'max(12px, env(safe-area-inset-top))', paddingBottom: '12px' }}
          >
            <button
              onClick={() => setNavDrawerOpen(true)}
              data-onboarding-entry="more"
              className="w-9 h-9 flex items-center justify-center text-text-secondary hover:text-text-primary transition-colors"
              aria-label={t('navMore')}
              aria-expanded={navDrawerOpen}
              aria-haspopup="dialog"
              title={t('navMore')}
            >
              <EllipsisIcon size={20} />
            </button>
            {/* A step above the keys either side rather than level with them.
                Set at the glyphs' own 20px the wordmark read as a third control
                in the row instead of as the name of the thing the row belongs
                to; carrying it to 24 gives it the head's weight while staying
                well short of the banner a much larger mark would make of it. */}
            <h1 className="text-[24px] absolute left-1/2 -translate-x-1/2" style={{
              background: 'linear-gradient(to bottom, var(--color-logo-top), var(--color-logo-bottom))',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
              backgroundClip: 'text',
            }}>
              <span style={{ fontFamily: "'Baskervville', serif", fontStyle: 'italic' }}>odde</span>
              <span style={{ fontFamily: "'42dot Sans', sans-serif", fontWeight: 800 }}>Nova</span>
            </h1>
            {/* 44px to a thumb, 36px to the row: the negative margin gives
                back what the reach adds, so the bar lays out as it did. */}
            <button
              onClick={() => setCodeSheetOpen(true)}
              data-testid="mobile-code-key"
              data-onboarding-target="code-key"
              data-has-code={hasPlayableCode || undefined}
              className={`-m-1 w-11 h-11 flex items-center justify-center transition-colors ${
                hasPlayableCode
                  ? 'text-brand-accent'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
              aria-label={t('expandCode')}
              aria-expanded={codeSheetOpen}
              aria-haspopup="dialog"
              title={t('expandCode')}
            >
              <SquareTerminalIcon size={20} />
            </button>
          </div>

          {/* ── Conversation ── */}
          {/* mb-3 keeps the stream from clipping flush against the rule below —
              this is where messages get cut off as they scroll, so butting it
              straight up to the line read as cramped. */}
          {/* Nothing to re-declare here any more. Everything that paints over the
              stream — the end fades, the sticky reasoning header's band — fades
              out to `--color-conversation-surface`, and on this layout the page
              underneath is that colour, so those bands land on their own ground
              without being told to. */}
          <div className="flex-1 min-h-0 overflow-hidden mb-5">
            <ConversationView
              key={sessions.currentId ?? 'default'}
              ownerKey={ownerKey}
              messages={messages}
              liveRouterProgress={sessions.liveRouterProgress}
              pendingHumming={hummingInput.pendingSubmission}
              revisions={sessions.currentSession?.revisions}
              isLoading={isLoading}
              onSelectChoice={pendingStepwiseChoice && !sending.has(imageScope) && !hummingInput.isSubmitting ? text => handleChatInstruction(text, 'choice') : undefined}
              onRollback={handleRollback}
              onBranch={id => { ++mobileNavigationRef.current; sessions.branchFromMessage(id); }}
              onRetry={handleRetry}
              /* The phone only. Its code window is shut behind a key in the
                 corner, so the widget under a reply is the nearest thing the
                 reading has to a transport — the same key the Favorites
                 reading carries, doing the same job. The desktop's stream
                 (rendered from Sidebar) hands none of this down: the window is
                 already open beside it. */
              isPlaying={strudel.isPlaying}
              engineReady={strudel.engineReady}
              isStarting={strudel.isStarting}
              onPlayCode={handlePlayCodeOnly}
              onPauseCode={strudel.pause}
              /* What is sounding, not what is in the buffer. The studio's
                 window is editable while a take plays, so the two part company
                 the moment anything is typed in it — and a widget that
                 answered to the buffer would offer to stop a take the reader
                 has already edited away from. */
              playingCode={strudel.activeCode}
              onPlaySegment={handlePlaySegment}
              onSeekBar={handleSeekBar}
              onPlayNote={handlePlayNote}
              onPlaySound={handlePlaySound}
              onPlayCandidateSound={handlePlayCandidateSound}
              onPlayChord={handlePlayChord}
              onStopCode={strudel.stop}
              draftCode={current?.code ?? ''}
              pressedSegmentId={soundingSegment?.id ?? null}
              pressedSegmentCode={soundingSegment?.code ?? null}
              startingSegmentId={startingSegmentId}
              sessionTitle={displayTitle}
              exportState={strudel.exportState}
              onExport={strudel.exportAudio}
              onGenerateTitle={generateSongTitle}
              onResetExportState={strudel.resetExportState}
            />
          </div>

          {/* ── Bottom Bar ── */}
          {/* The input and nothing else. Playing, editing and exporting all
              belong to the code window now, and a transport left down here would
              be a second place to press play with no code in sight. */}
          <div
            data-mobile-bottom-bar
            className="relative shrink-0 px-3 pt-3"
            style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}
          >
            {/* No rule between the reading and the field. It was drawn for the
                row of controls that used to straddle it; with those gone the
                field's own outline is the only edge the eye needs, and a second
                line above it just cuts the page in two. */}
            {/* Suggestions ride inside the field as the animated placeholder,
                same as desktop — mobile adopts one by focusing the field rather
                than with Tab, so no separate chip row. */}
            <ChatInput
              key={`${auth.user?.id ?? "guest"}:${current?.id ?? "new"}`}
              recordingScope={`${ownerKey}:${sessions.currentId ?? ''}`}
              presetLock={onboardingPresetLock}
              guided={creationGuiding}
              isLoading={isLoading}
              engineReady={strudel.engineReady}
              engineStatus={strudel.engineStatus}
              pendingDrafts={draftCache.drafts}
              sendBusy={sending.has(imageScope)}
              onSendText={handleChatInstruction}
              humming={!isDemoMode() && !isVideoMode && !isReplaying ? hummingInput : undefined}
              onStop={handleStop}
              onReinitEngine={strudel.reinit}
              prefill={rollbackDraft?.scope === imageScope ? rollbackDraft.text : ''}
              prefillImages={rollbackDraft?.scope === imageScope ? rollbackDraft.images : undefined}
              focusTrigger={inputFocusTrigger}
              inputMode={composerInputMode}
              suggestions={isVideoMode ? [] : visibleSuggestions}
              starterSuggestions={suggestionsAreStarters}
              isVideoMode={isVideoMode}
              signedIn={Boolean(auth.user)}
              onRequestSignIn={openAccount}
            />
          </div>
        </div>

        {/* ── Favorites ── */}
        {/* The gallery page, folded down to a phone by the page itself. It
            stands beside the studio rather than in place of it, for the same
            reason the studio stays mounted: what is playing goes on playing
            while you read what you have kept. */}
        <div className={onFavoritesPage ? 'flex min-h-0 flex-1' : 'hidden'}>
          {favoritesPage}
        </div>

        {/* ── Featured ── */}
        {/* The shelf, folded down to a phone by the page itself. It stands
            beside the studio for the same reason the collection does: what is
            playing goes on playing while you go and look at something. */}
        <div className={onFeaturedPage ? 'flex min-h-0 flex-1' : 'hidden'}>
          {featuredPage}
        </div>

        {/* ── Code Window ── */}
        {/* Never unmounted, only hidden. The audio engine is bound to the
            editor this panel mounts, so tearing it down with the window would
            take the running piece with it — and keeping it laid out at full
            size means CodeMirror has nothing to re-measure when the window
            comes back. `inert` is what a hidden-but-laid-out panel needs so it
            stays out of the tab order while it is not on screen.

            The keyboard does not move it. It used to give the bottom of the
            screen up and shrink, which is the one thing the window cannot
            afford to do: the editor is the reason the window is open, and
            handing half the screen to the keyboard left it a handful of rows
            deep with the animation below still holding its share. The keyboard
            now covers the foot of the window instead of resizing it — the
            editor scrolls the caret into view inside its own scroller, the way
            it does on every other platform, and nothing above the caret moves. */}
        <div
          data-testid="mobile-code-sheet"
          className="fixed inset-0 z-50 flex items-center justify-center px-3 pt-14 pb-4"
          style={{
            visibility: codeSheetOpen ? 'visible' : 'hidden',
            transition: codeSheetOpen ? undefined : 'visibility 0s linear 240ms',
          }}
          inert={!codeSheetOpen}
        >
          <div
            data-testid="mobile-code-sheet-scrim"
            className="code-window-scrim absolute inset-0 backdrop-blur-[6px] transition-opacity duration-[240ms] ease-out motion-reduce:transition-none"
            style={{ opacity: codeSheetOpen ? 1 : 0 }}
            onClick={dismissCodeSheet}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('expandCode')}
            className="relative z-10 flex w-full max-w-[520px] flex-col transition-[opacity,transform] duration-[240ms] ease-out motion-reduce:transition-none"
            // Height taken from the room this overlay actually has rather than
            // from the viewport. The overlay's own top padding is what the row
            // of actions hangs in: it is placed above the window, so the window
            // may not be centred in ground the row would have to leave.
            //
            // Taller than it was, because it now holds two panes: the editor
            // gives up a third of itself to the animation, and taking that out
            // of the old height would have left the code with barely a screen.
            style={{
              height: '88%',
              maxHeight: 700,
              opacity: codeSheetOpen ? 1 : 0,
              transform: codeSheetOpen ? 'scale(1)' : 'scale(0.97)',
            }}
          >
            {/* Hung above the window rather than set on its control bar. Both
                act on the finished piece rather than on the transport, the bar
                is a phone's width and already holds a timeline, and up here
                they stand on the backdrop — so they are bare glyphs with no
                surface of their own, the way a caption is not a button. The
                way out of the window is the backdrop itself.

                What the window can do goes left, the way out goes right. The
                two are different kinds of act — one works on the piece, the
                other leaves — and putting them at opposite ends means a thumb
                reaching for one is nowhere near the other. */}
            <div
              data-testid="mobile-code-sheet-top-gap"
              className="absolute -top-11 left-0 right-0 flex items-center justify-between"
              onClick={dismissCodeSheet}
            >
              <div className="flex items-center gap-1" onClick={(event) => event.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => setMobileStudioView((view) => view === 'code' ? 'tracks' : 'code')}
                  className="code-window-action flex h-9 w-9 items-center justify-center"
                  aria-label={t('tracksView')}
                  aria-pressed={mobileStudioView === 'tracks'}
                  title={t('tracksView')}
                >
                  <ListIcon size={19} />
                </button>
                <button
                  type="button"
                  onClick={() => mobileExport.setExportOpen((open) => !open)}
                  disabled={!strudel.engineReady || !strudel.code.trim() || strudel.exportState.status === 'exporting'}
                  className="code-window-action flex h-9 w-9 items-center justify-center"
                  aria-label={t('download')}
                  aria-expanded={mobileExport.exportOpen}
                  title={t('download')}
                >
                  <DownloadIcon size={19} />
                </button>
                <ShareButton
                  session={sessions.currentSession}
                  code={strudel.code}
                  messages={messages}
                  disabled={!sessions.currentSession || strudel.exportState.status === 'exporting'}
                  variant="icon"
                  wrapperClassName="relative flex h-9 w-9 items-center justify-center"
                  buttonClassName="code-window-action flex h-9 w-9 items-center justify-center"
                />
              </div>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  dismissCodeSheet();
                }}
                data-onboarding-target="code-close"
                className="code-window-action -m-1 flex h-11 w-11 items-center justify-center"
                aria-label={t('close')}
                title={t('close')}
              >
                <XIcon size={19} />
              </button>
            </div>
            <ExportPopover
              open={mobileExport.exportOpen}
              onClose={() => mobileExport.setExportOpen(false)}
              exportState={strudel.exportState}
              onResetState={strudel.resetExportState}
              onExport={mobileExport.handleExport}
              onCancelExport={mobileExport.cancelExport}
              code={strudel.code}
              sessionTitle={displayTitle}
              messages={messages}
              onGenerateTitle={generateSongTitle}
              bpm={currentBpm}
            />
            {/* Takes whatever the animation below leaves. `min-h-0` because the
                panel's own scroller is inside it: without it the editor's
                content sets the flex base and pushes the animation off the
                bottom of the window instead of yielding to it. */}
            <div
              data-testid="mobile-code-pane"
              hidden={mobileStudioView !== 'code'}
              className="min-h-0 flex-1"
            >
              <CodePanel
                previewing={preview !== null}
                onExitPreview={exitPreview}
                code={strudel.code}
                codeView={codeViewControl}
                codeDraft={sessions.liveRouterProgress?.codeDraft}
                error={strudel.error}
                isPlaying={strudel.isPlaying}
                isPaused={strudel.isPaused}
                isStarting={strudel.isStarting}
                engineReady={strudel.engineReady}
                accentColor={strudel.accentColor}
                session={sessions.currentSession}
                messages={messages}
                exportState={strudel.exportState}
                onExport={strudel.exportAudio}
                onGenerateTitle={generateSongTitle}
                onResetExportState={strudel.resetExportState}
                bpm={currentBpm}
                onMount={strudel.setRoot}
                onPlay={handlePlay}
                onPause={strudel.pause}
                getPlaybackPosition={strudel.getPlaybackPosition}
                seekPlayback={strudel.seekPlayback}
                playbackMode={strudel.playbackMode}
                onTogglePlaybackMode={strudel.togglePlaybackMode}
                isDirty={strudel.isDirty}
                activeCode={strudel.activeCode}
                playbackTimeline={playbackTimeline}
                onUpdate={() => { void handleUpdate(); }}
                vizEnabled={studioAnimationVisible}
                vizCollapsed={vizCollapsed}
                onToggleViz={toggleVizCollapsed}
                syncStatus={visibleSyncStatus}
                showSyncStatus={showSessionSyncStatus}
              />
            </div>
            <div data-testid="mobile-track-pane" hidden={mobileStudioView !== 'tracks'} className="flex-1 min-h-0">
              <StudioVisualizer
                isPlaying={strudel.isPlaying}
                isPaused={strudel.isPaused}
                visible={codeSheetOpen && mobileStudioView === 'tracks'}
                animationEnabled={false}
                scopeKey={sessions.currentSession?.id ?? ''}
                scoreVersions={current?.messages}
                gridSettings={current?.gridSettings}
                hasCode={Boolean(strudel.code.trim())}
                engineReady={strudel.engineReady}
                seekEnabled={trackSeekEnabled}
                playbackTimeline={playbackTimeline}
                onTrackReveal={revealTrackInEditor}
                sectionView={Boolean(arrangeActive)}
                renameEnabled={trackRenameEnabled}
              />
            </div>

            {/* The studio's animation pane, under the code the way it is on
                desktop, and now at desktop's own share of the box rather than
                the third it was cut to. The third was taken back for the
                editor's rows, and on a phone that trade does not pay: a pane
                that short renders the field at a scale where the galaxy reads
                as texture instead of as a galaxy, and the rows it bought were
                being handed to the keyboard anyway (which no longer takes
                them — see the window above).
                Parted by more than the desktop's 6px seam: that gap is sized to
                be grabbed, and there is no split to drag here — what it has to
                do instead is keep two borderless panes from reading as one.

                Mounted only while the window is up. On desktop it stays alive
                through a collapse because remounting hands back a different
                galaxy; here the window is shut most of the time, and an unseen
                iframe still running its frames is a phone's battery spent on
                something nobody is looking at. `visibility: hidden` does not
                stop that — only not being there does.

                Collapsing is the other case, and it is desktop's: the bar's
                right-hand key slides this shut and gives the height to the
                editor, on the same curve and over the same 320ms the desktop
                pane travels. The frame stays mounted through it, so the galaxy
                that comes back is the one that went away — and it costs nothing
                to keep, because a pane clipped to zero height leaves the
                document inside it zero pixels tall, which is the case
                galaxy-ascii.html idles on. The margin travels with the height:
                it is the gap that keeps two borderless panes from reading as
                one, and a gap left standing under a shut pane is a step in the
                window's own floor. */}
            {studioAnimationVisible && codeSheetOpen && (
              <div
                data-testid="mobile-viz-pane"
                data-collapsed={vizCollapsed || undefined}
                className="min-h-0 shrink-0 overflow-hidden transition-[height,margin-top] duration-[320ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
                style={{ height: vizCollapsed ? 0 : '40%', marginTop: vizCollapsed ? 0 : 12 }}
              >
                <VizPlaceholder isPlaying={strudel.isPlaying} bordered={false} compact />
              </div>
            )}
          </div>
        </div>

        {/* ── Navigation Drawer ── */}
        <MobileNavDrawer
          open={navDrawerOpen}
          onClose={() => setNavDrawerOpen(false)}
          accountLabel={accountLabel}
          accountInitials={accountInitials(auth.user)}
          /* Both of these are studio acts reached from a drawer that opens on
             either page, so each carries the shell back to the studio with it —
             a new conversation started from the collection is one you would
             otherwise have to find your own way to. */
          onNewSession={() => { handlePrimaryNavSelect('home'); handleNewSession(); }}
          onOpenAccount={() => setAccountOpen(true)}
          current={onFavoritesPage ? 'favorites' : onFeaturedPage ? 'featured' : 'home'}
          onOpenFavorites={() => handlePrimaryNavSelect('favorites')}
          onOpenOnboarding={handleOpenOnboarding}
          /* The shelf's sleeves lean with the device, and on iOS the readings
             have to be asked for from inside a real gesture. This press is that
             gesture — the row that opens the page — and the ask is started
             *before* the page opens and without being waited on: the spec ties
             the request to a transient user activation, so anything awaited first
             spends it, and a reader who walks in and only turns the phone never
             produces another gesture to ask from. Nothing here depends on the
             answer; without readings the sleeves stand square. */
          onOpenFeatured={() => {
            void requestDeviceTilt();
            handlePrimaryNavSelect('featured');
          }}
          history={{
            sessions: historyItems,
            currentId: historyHighlightId,
            isLoading: historyInitialLoading,
            initialError: historyInitialError,
            onRetryInitial: auth.user ? retryDisplayedHistory : undefined,
            onSwitch: (id) => { handlePrimaryNavSelect('home'); void handleSwitchSession(id); },
            onDelete: handleDeleteSession,
            onRename: (id, title) => { void handleRenameSession(id, title); },
            onFavorite: (id, clicked) => { void handleFavoriteSession(id, clicked); },
            /* The same pair the desktop column gets: the drawer's field asks
               the account rather than the page of it this device has loaded. */
            searchQuery: auth.user ? historySearch.query : undefined,
            onSearchQueryChange: auth.user ? historySearch.setQuery : undefined,
            onLoadMore: auth.user ? loadMoreDisplayedHistory : undefined,
            hasMore: historyHasMore,
            isLoadingMore: historyLoadingMore,
            loadMoreError: historyLoadMoreError,
            onRetryLoadMore: auth.user ? retryMoreDisplayedHistory : undefined,
            loadingSessions,
            unreadSessions,
          }}
        />
        {importStatus === 'loading' && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-conversation-surface/80">
            <span className="text-text-secondary text-sm">{t('loadingShare')}</span>
          </div>
        )}
        {importStatus === 'error' && !importErrorDismissed && (
          <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-conversation-surface/90">
            <span className="text-red-400 text-sm">{t('shareLoadFailed')}</span>
            <div className="flex gap-3">
              <button
                onClick={() => { handleNewSession(); setImportErrorDismissed(true); }}
                className="px-4 py-1.5 text-sm rounded border border-border text-text-primary hover:border-accent/50 transition-colors"
              >
                {t('newSession')}
              </button>
              <button
                onClick={() => setImportErrorDismissed(true)}
                className="px-4 py-1.5 text-sm rounded border border-border text-text-secondary hover:text-text-primary hover:border-accent/50 transition-colors"
              >
                {t('close')}
              </button>
            </div>
          </div>
        )}
        {accountOverlays}
        {localTools}
      </div>
    ) : (
    <div
      // `relative z-0` owns the desktop layer stack. Featured then isolates its
      // background at 0, content at 10, player at 20 and PrimaryNav at 30.
      className="relative z-0 flex h-full w-full overflow-hidden bg-bg-primary p-region"
      style={{ cursor: isDragging === 'h' ? 'col-resize' : isDragging === 'v' ? 'row-resize' : undefined, userSelect: isDragging ? 'none' : undefined }}
    >
      {accountOverlays}
      {localTools}
      <PrimaryNav
        selectedItem={primaryNavItem}
        onSelect={handlePrimaryNavSelect}
        featuredPieceOpen={featuredPieceOpen}
        accountInitials={accountInitials(auth.user)}
        onOpenOnboarding={handleOpenOnboarding}
        onboardingExitHintOpen={firstCreation.exitHintVisible && !isMobile}
      />

      <>
        {/* The gallery pages run full width — they are not two-pane workspaces —
            so the column and its resize handle step aside there. Everything in
            them stays mounted, so drafts and local UI state survive the trip. */}
        <div
          style={{ width: sidebarCollapsed ? 0 : sidebarWidth, flexShrink: 0 }}
          className={FULL_WIDTH_PAGES.has(primaryNavItem) ? 'hidden' : 'h-full overflow-hidden'}
        >
          <div className={primaryNavItem === 'home' ? 'h-full' : 'hidden'}>
            <Sidebar
              key={auth.user?.id ?? "guest"}
              ownerKey={ownerKey}
              title={isVideoMode && videoTitle ? videoTitle : (isReplaying && !replayMessages.some((m) => m.role === 'user') ? t('newSessionTitle') : displayTitle)}
              messages={videoDemoMsgs ?? messages}
              liveRouterProgress={sessions.liveRouterProgress}
              revisions={current?.revisions}
              isLoading={isLoading || isReplaying}
              engineReady={strudel.engineReady}
              engineStatus={strudel.engineStatus}
              sessions={historyItems}
              currentId={sessions.currentId}
              inputMode={composerInputMode}
              starterSuggestions={suggestionsAreStarters}
              suggestions={isVideoMode ? [] : visibleSuggestions}  // [video] Hide suggestion chips in video mode to avoid obscuring the frame
              isVideoMode={isVideoMode}
              scrollBottom={videoConvScrollBottom}  // [video] Forward the scene-change scroll-to-bottom signal
              pendingDrafts={draftCache.drafts}
              sendBusy={sending.has(imageScope)}
              onSendText={handleChatInstruction}
              humming={!isDemoMode() && !isVideoMode && !isReplaying ? hummingInput : undefined}
              onStop={handleStop}
              onNewSession={handleNewSession}
              onMoodGenerate={handleMoodInstruction}
              signedIn={Boolean(auth.user)}
              onRequestSignIn={openAccount}
              onReinitEngine={strudel.reinit}
              loadingSessions={loadingSessions}
              unreadSessions={unreadSessions}
              onSwitchSession={handleSwitchSession}
              onDeleteSession={handleDeleteSession}
              onRenameSession={handleRenameSession}
              onFavoriteSession={handleFavoriteSession}
              isHistoryLoading={historyInitialLoading}
              historyInitialError={historyInitialError}
              onRetryHistory={auth.user ? retryDisplayedHistory : undefined}
              historyHasMore={historyHasMore}
              historyLoadingMore={historyLoadingMore}
              historyLoadMoreError={historyLoadMoreError}
              onLoadMoreHistory={auth.user ? loadMoreDisplayedHistory : undefined}
              onRetryLoadMoreHistory={auth.user ? retryMoreDisplayedHistory : undefined}
              historySearchQuery={auth.user ? historySearch.query : undefined}
              onHistorySearchQueryChange={auth.user ? historySearch.setQuery : undefined}
              onReplay={current ? () => { setPreview(null); strudel.stop(); strudel.setCode(''); startReplay(current); } : undefined}
              isReplaying={isReplaying}
              replayInputText={replayInputText}
              prefill={rollbackDraft?.scope === imageScope ? rollbackDraft.text : ''}
              prefillImages={rollbackDraft?.scope === imageScope ? rollbackDraft.images : undefined}
              prefillTrigger={inputFocusTrigger}
              onRollback={handleRollback}
              onBranch={id => { ++mobileNavigationRef.current; sessions.branchFromMessage(id); }}
              onRetry={handleRetry}
              isStarting={strudel.isStarting}
              isPlaying={strudel.isPlaying}
              onPlayCode={handlePlayCodeOnly}
              onPauseCode={strudel.pause}
              playingCode={strudel.activeCode}
              onPlaySegment={handlePlaySegment}
              onSeekBar={handleSeekBar}
              onPlayNote={handlePlayNote}
              onPlaySound={handlePlaySound}
              onPlayCandidateSound={handlePlayCandidateSound}
              onPlayChord={handlePlayChord}
              onStopCode={strudel.stop}
              draftCode={current?.code ?? ''}
              pressedSegmentId={soundingSegment?.id ?? null}
              pressedSegmentCode={soundingSegment?.code ?? null}
              presetLock={onboardingPresetLock}
              guided={creationGuiding}
              exportState={strudel.exportState}
              onExport={strudel.exportAudio}
              onGenerateTitle={generateSongTitle}
              onResetExportState={strudel.resetExportState}
            />
          </div>
          <div className={primaryNavItem === 'settings' ? 'h-full' : 'hidden'}>
            {settingsVisited && (
              <FeatureLoadBoundary fallback={<LazyOverlayFallback />}>
                <LazySettingsSidebar
                  selectedSection={settingsSection}
                  onSelect={setSettingsSection}
                  hints={settingsHints}
                />
              </FeatureLoadBoundary>
            )}
          </div>
        </div>

        {/* Horizontal resize handle. Dragged shut it gives up its own width
            too, so the studio's left edge lands exactly where the conversation
            column's left edge was — the grab strip then hangs over the studio
            instead of holding a gap open, and dragging it right brings the
            column back. */}
        <div
          {...hDragHandlers}
          data-resize-handle="horizontal"
          data-collapsed={sidebarCollapsed || undefined}
          className={
            FULL_WIDTH_PAGES.has(primaryNavItem)
              ? 'hidden'
              : `relative h-full shrink-0 ${sidebarCollapsed ? 'w-0' : 'w-divider'}`
          }
          style={{ cursor: 'col-resize' }}
        >
          {sidebarCollapsed && (
            /* Reaching back over the gutter PrimaryNav holds open (`mr-region`,
               which nothing else claims once the column is shut), so the whole
               strip of ground between the nav and the studio takes the
               col-resize cursor instead of a 6px seam at the studio's edge. */
            <span
              aria-hidden="true"
              className="absolute inset-y-0 z-20"
              style={{
                left: 'calc(-1 * var(--spacing-region))',
                width: 'calc(var(--spacing-region) + var(--spacing-divider))',
              }}
            />
          )}
        </div>

        <main ref={mainRef} className="flex min-w-0 flex-1 flex-col">
          {/* Hidden rather than unmounted on the other destinations: the audio
              engine is bound to CodePanel's editor, and unmounting it would
              tear that binding down — including under a featured audition,
              which plays through this very editor. */}
          <div className={primaryNavItem === 'home' ? 'flex h-full min-h-0 flex-col' : 'hidden'}>
            <div className="h-0 flex-1 min-h-0 overflow-hidden">
              <CodePanel
                previewing={preview !== null}
                onExitPreview={exitPreview}
                code={strudel.code}
                codeView={codeViewControl}
                codeDraft={sessions.liveRouterProgress?.codeDraft}
                error={strudel.error}
                isPlaying={strudel.isPlaying}
                isPaused={strudel.isPaused}
                isStarting={strudel.isStarting}
                engineReady={strudel.engineReady}
                accentColor={strudel.accentColor}
                session={sessions.currentSession}
                messages={messages}
                exportState={strudel.exportState}
                onExport={strudel.exportAudio}
                onGenerateTitle={generateSongTitle}
                onResetExportState={strudel.resetExportState}
                bpm={currentBpm}
                onMount={strudel.setRoot}
                onPlay={handlePlay}
                onPause={strudel.pause}
                getPlaybackPosition={strudel.getPlaybackPosition}
                seekPlayback={strudel.seekPlayback}
                playbackMode={strudel.playbackMode}
                onTogglePlaybackMode={strudel.togglePlaybackMode}
                isDirty={strudel.isDirty}
                activeCode={strudel.activeCode}
                playbackTimeline={playbackTimeline}
                onUpdate={() => { void handleUpdate(); }}
                vizEnabled
                vizAnimationEnabled={studioAnimationVisible}
                vizCollapsed={vizCollapsed}
                onToggleViz={toggleVizCollapsed}
                syncStatus={visibleSyncStatus}
                showSyncStatus={showSessionSyncStatus}
              />
            </div>

            {/* Resize handle + viz pane slide shut together, so CodePanel's
                footer travels down to the bottom edge of the window with them.
                The handle rides inside the animated box rather than beside it;
                clipped to zero height it also stops being grabbable.

                The transition is dropped mid-drag: there, every pointer move
                sets a new height, and easing would trail the cursor.

                Tracks remain available when the decorative animation is off. */}
            <div
              data-testid="viz-pane"
              className={`flex shrink-0 flex-col overflow-hidden ${
                isDragging === 'v'
                  ? ''
                  : 'transition-[height] duration-[320ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none'
              }`}
              style={{ height: vizCollapsed ? 0 : vizHeight + VIZ_DIVIDER_HEIGHT }}
            >
              <div
                {...vDragHandlers}
                data-resize-handle="vertical"
                className="h-divider shrink-0"
                style={{ cursor: 'row-resize' }}
              />

              {/* Always mounted, even collapsed: remounting rebuilds the
                  galaxy from scratch, so it would come back a different one. */}
              <div className="min-h-0 flex-1">
                <StudioVisualizer
                  isPlaying={strudel.isPlaying}
                  isPaused={strudel.isPaused}
                  visible={!vizCollapsed && primaryNavItem === 'home'}
                  animationEnabled={studioAnimationVisible}
                  scopeKey={sessions.currentSession?.id ?? ''}
                  scoreVersions={current?.messages}
                  gridSettings={current?.gridSettings}
                  hasCode={Boolean(strudel.code.trim())}
                  engineReady={strudel.engineReady}
                  seekEnabled={trackSeekEnabled}
                  playbackTimeline={playbackTimeline}
                  onTrackReveal={revealTrackInEditor}
                  sectionView={Boolean(arrangeActive)}
                  renameEnabled={trackRenameEnabled}
                />
              </div>
            </div>
          </div>
          <div className={onFeaturedPage ? 'flex h-full min-h-0' : 'hidden'}>
            {featuredPage}
          </div>
          <div className={onAuditionPage ? 'flex h-full min-h-0' : 'hidden'}>
            {auditionPage}
          </div>
          <div className={primaryNavItem === 'favorites' ? 'flex h-full min-h-0' : 'hidden'}>
            {favoritesPage}
          </div>
          <div className={primaryNavItem === 'settings' ? 'flex h-full min-h-0' : 'hidden'}>
            {settingsVisited && (
              <FeatureLoadBoundary fallback={<LazyOverlayFallback />}>
                <LazyAppearanceSettingsPanel />
              </FeatureLoadBoundary>
            )}
          </div>
        </main>
      </>
      {importStatus === 'loading' && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-bg-primary/80">
          <span className="text-text-secondary text-sm">{t('loadingShare')}</span>
        </div>
      )}
      {importStatus === 'error' && !importErrorDismissed && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-bg-primary/90">
          <span className="text-red-400 text-sm">{t('shareLoadFailed')}</span>
          <div className="flex gap-3">
            <button
              onClick={() => { handleNewSession(); setImportErrorDismissed(true); }}
              className="px-4 py-1.5 text-sm rounded border border-border text-text-primary hover:border-accent/50 transition-colors"
            >
              {t('newSession')}
            </button>
            <button
              onClick={() => setImportErrorDismissed(true)}
              className="px-4 py-1.5 text-sm rounded border border-border text-text-secondary hover:text-text-primary hover:border-accent/50 transition-colors"
            >
              {t('close')}
            </button>
          </div>
        </div>
      )}
      <Analytics />
      <SpeedInsights />
    </div>
  );

  return (
    <>
      <OddeNovaImportNotice result={oddeNovaImportResult} />
      <OddeNovaBridgeNotice status={oddeNovaBridgeStatus} />
      {responsiveLayout}
      {current && sessions.currentSyncStatus === 'conflict' && <div role="alert" data-grid-conflict
        className="fixed inset-x-3 top-4 z-[110] mx-auto w-fit rounded-lg border border-warning bg-popover-surface px-3 py-2 text-sm shadow-lg">
        {t('gridConflict')} {gridRecoveryError?.draft === current && t(gridRecoveryError.changed ? 'gridCopyChanged' : 'gridRecoveryError')}
        <button type="button" className="underline" disabled={recoveringGrid || !trackRenameEnabled || !!sessions.retryLocalSave || strudel.code !== current.code}
          onClick={recoverGrid}>{t('gridKeepBoth')}</button>
      </div>}
      {sessions.retryLocalSave && <div role="alert" className="fixed inset-x-2 bottom-4 z-[110] mx-auto w-fit rounded-lg border border-error bg-popover-surface px-3 py-2 text-sm shadow-lg">
        {t('trackSaveFailed')} <button type="button" className="underline" onClick={sessions.retryLocalSave}>{t('retry')}</button>
      </div>}
      {/* Outside both layouts: it is about a conversation rather than about a
          page, and it blurs whichever one you were on when you moved it. */}
      {favoriteNotice && (
        <FeatureLoadBoundary fallback={null}>
          <LazyFavoriteActionDialog
            key={favoriteNotice.id}
            kind={favoriteNotice.kind}
            title={conversationTitle(favoriteNotice.favorite)}
            /* The phone gets the line and nothing else: it asked before it acted,
               so the bar has nothing left to offer. See `reportOnly`. */
            reportOnly={isMobile}
            onView={isMobile || favoriteNotice.kind === 'deleted' ? undefined : viewFavoriteNotice}
            onUndo={undoFavoriteNotice}
            onClose={dismissFavoriteNotice}
          />
        </FeatureLoadBoundary>
      )}
      {/* Over both layouts: it points at whichever one is showing. */}
      {isMobile ? (
        <MobileFirstCreationTour
          guide={firstCreation}
          codeWindowOpen={codeSheetOpen}
          suspended={navDrawerOpen}
          onRevealCode={revealPhoneCode}
          onCardShown={setCreationCardShown}
        />
      ) : (
        <FirstCreationTour guide={firstCreation} target={creationTarget} onCardShown={setCreationCardShown} />
      )}
      {firstCreation.exitHintVisible && (
        <OnboardingExitHint
          open
          mobile={isMobile}
          onClose={firstCreation.dismissExitHint}
        />
      )}
    </>
  );
}
