import type { ImageAttachment } from '../../lib/image-attachments';
import { useEffect, useRef, useState } from 'react';
import type { CandidateSound } from '../../lib/conversation-sounds';
import type { SessionSummary } from '../../../shared/session-api';
import type { ChatEntryPoint, ChatMessage, InputMode } from '../../hooks/useChat';
import { t } from '../../lib/i18n';
import type { CodeRevision, Session } from '../../hooks/useSessions';
import { MessageCirclePlusIcon, HistoryIcon, PlayIcon } from '../icons';
import ConversationView from './ConversationView';
import ChatInput, { type PendingDrafts, type PresetLock } from './ChatInput';
import { isDemoMode, isPresentationMode } from '../../demo/demo-config';
import HistoryPanel from './HistoryPanel';
import EditableSessionTitle from './EditableSessionTitle';
import type { HummingInputController } from '../../hooks/useHummingInput';
import type { HummingAttachment } from '../../types/humming';
import type { LiveRouterProgress } from '../../agent/progress';
import type { ExportParams } from '../../hooks/useExportPopoverController';
import type { GenerateTitleParams } from '../studio/TopActionBar';

interface SidebarProps {
  ownerKey?: string;
  pendingDrafts?: PendingDrafts;
  sendBusy?: boolean;
  title: string;
  messages: ChatMessage[];
  liveRouterProgress?: LiveRouterProgress;
  revisions?: CodeRevision[];
  isLoading: boolean;
  engineReady: boolean;
  engineStatus?: 'initializing' | 'ready' | 'failed';
  sessions: readonly (Session | SessionSummary)[];
  currentId: string | null;
  inputMode?: InputMode;
  suggestions: string[];
  /** The suggestions start a new piece; see ChatInput's prop of the same name. */
  starterSuggestions?: boolean;
  onSendText: (
    text: string,
    entryPoint: ChatEntryPoint,
    images?: ImageAttachment[],
    humming?: HummingAttachment,
    submission?: import('../../lib/turn-storage').Submission,
  ) => boolean | Promise<boolean>;
  humming?: HummingInputController;
  onStop?: () => void;
  onNewSession: () => void;
  onMoodGenerate?: (onAccepted?: () => void) => Promise<boolean> | boolean;
  onReinitEngine: () => void;
  onSwitchSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onFavoriteSession?: (id: string, session?: Session | SessionSummary) => void;
  isHistoryLoading?: boolean;
  historyInitialError?: Error | null;
  onRetryHistory?: () => void;
  historyHasMore?: boolean;
  historyLoadingMore?: boolean;
  historyLoadMoreError?: Error | null;
  onLoadMoreHistory?: () => void;
  onRetryLoadMoreHistory?: () => void;
  historySearchQuery?: string;
  onHistorySearchQueryChange?: (value: string) => void;
  loadingSessions?: Set<string>;
  unreadSessions?: Set<string>;
  onReplay?: () => void;
  isReplaying?: boolean;
  replayInputText?: string;
  isVideoMode?: boolean;
  scrollBottom?: boolean;
  prefill?: string;
  prefillImages?: ImageAttachment[];
  prefillTrigger?: number;
  onRollback: (messageId: string) => void;
  onBranch: (messageId: string) => void;
  onRetry: (messageId: string) => void;
  onPlaySegment?: (segmentId: string, code: string) => void;
  onSeekBar?: (segmentId: string, code: string, bar: number) => void | Promise<unknown>;
  onPlayNote?: (code: string, note: string, layer?: string) => void | Promise<unknown>;
  onPlaySound?: (code: string, layer: string) => void | Promise<unknown>;
  onPlayCandidateSound?: (sound: CandidateSound) => void | Promise<unknown>;
  onPlayChord?: (code: string, name: string) => void | Promise<unknown>;
  onPlayCode?: (code: string) => void;
  onPauseCode?: () => void;
  isStarting?: boolean;
  onStopCode?: () => void;
  isPlaying?: boolean;
  playingCode?: string;
  /** The working draft, and the key that started what is sounding — both
   *  straight through to the reading. See ConversationView. */
  draftCode?: string;
  pressedSegmentId?: string | null;
  pressedSegmentCode?: string | null;
  /** The first-run guide's practice turn — see ChatInput. */
  presetLock?: PresetLock;
  /** The first-run guide is running — see ChatInput. */
  guided?: boolean;
  signedIn?: boolean;
  onRequestSignIn?: () => void;
  exportState?: { status: 'idle' | 'exporting' | 'error'; progress: number; error?: string };
  onExport?: (params: ExportParams) => Promise<boolean>;
  onGenerateTitle?: (params: GenerateTitleParams) => Promise<string>;
  onResetExportState?: () => void;
}

export default function Sidebar({
  ownerKey,
  sendBusy,
  pendingDrafts,
  title,
  messages,
  liveRouterProgress,
  revisions,
  isLoading,
  engineReady,
  engineStatus = engineReady ? 'ready' : 'initializing',
  sessions,
  currentId,
  inputMode = 'normal',
  suggestions,
  starterSuggestions,
  onSendText,
  humming,
  onStop,
  onNewSession,
  onMoodGenerate,
  onReinitEngine,
  onSwitchSession,
  onDeleteSession,
  onRenameSession,
  onFavoriteSession,
  isHistoryLoading = false,
  historyInitialError = null,
  onRetryHistory,
  historyHasMore = false,
  historyLoadingMore = false,
  historyLoadMoreError = null,
  onLoadMoreHistory,
  onRetryLoadMoreHistory,
  historySearchQuery,
  onHistorySearchQueryChange,
  loadingSessions = new Set<string>(),
  unreadSessions = new Set<string>(),
  onReplay,
  isReplaying = false,
  replayInputText,
  isVideoMode = false,
  scrollBottom = false,
  prefill,
  prefillImages,
  prefillTrigger,
  onRollback,
  onBranch,
  onRetry,
  onPlaySegment,
  onSeekBar,
  onPlayNote,
  onPlaySound,
  onPlayCandidateSound,
  onPlayChord,
  onPlayCode,
  onPauseCode,
  isStarting = false,
  onStopCode,
  isPlaying = false,
  playingCode = '',
  draftCode = '',
  pressedSegmentId = null,
  pressedSegmentCode = null,
  presetLock,
  guided,
  signedIn,
  onRequestSignIn,
  exportState,
  onExport,
  onGenerateTitle,
  onResetExportState,
}: SidebarProps) {
  const [showHistory, setShowHistory] = useState(false);
  const historyScrollRef = useRef<HTMLDivElement>(null);
  const [focusTrigger, setFocusTrigger] = useState(1);
  const prevIsLoadingRef = useRef(false);
  const prevPrefillTriggerRef = useRef(prefillTrigger);

  useEffect(() => {
    if (prevIsLoadingRef.current && !isLoading) {
      setFocusTrigger((v) => v + 1);
    }
    prevIsLoadingRef.current = isLoading;
  }, [isLoading]);

  /* The list is a way into another conversation, not a place to stand: once the
     studio is showing a different session it has done its job and folds away.
     That covers the session it never sent you to itself — keeping the
     conversation you are in starts a fresh one behind the notice, and a list
     still hanging over an empty studio would be pointing at where you were.
     Keeping some *other* conversation is the case this deliberately misses:
     the studio stays where it is, and so does the list, because undoing has to
     have a row to put back. */
  useEffect(() => {
    setShowHistory(false);
  }, [currentId]);

  // When a rollback prefill arrives (prefillTrigger changes), trigger input prefill + focus
  useEffect(() => {
    if (prefillTrigger !== undefined && prefillTrigger !== prevPrefillTriggerRef.current) {
      prevPrefillTriggerRef.current = prefillTrigger;
      setFocusTrigger((v) => v + 1);
    }
  }, [prefillTrigger]);

  return (
    <aside className="w-full h-full flex flex-col overflow-hidden rounded-region bg-conversation-surface">
      <div
        data-sidebar-message-region
        className="w-full flex-1 min-h-0 flex flex-col overflow-hidden rounded-t-region rounded-b-none border border-border"
      >
        {/* Title row */}
        <div className="pl-2 pr-2 pt-[10px] pb-3 flex items-center justify-between gap-3">
          <EditableSessionTitle
            title={title}
            canEdit={!!currentId && messages.length > 0}
            className="min-w-0 flex-1 text-left"
            titleTextClassName="text-base font-bold text-text-primary"
            inputClassName="text-base font-bold text-text-primary"
            onRename={(nextTitle) => {
              if (currentId) onRenameSession(currentId, nextTitle);
            }}
          />
          <div className="flex items-center gap-2 shrink-0">
            {isPresentationMode() && onReplay && !isReplaying && (
              <button
                onClick={onReplay}
                className="w-7 h-7 text-text-secondary hover:text-text-primary transition-colors flex items-center justify-center"
                title={t('replaySession')}
              >
                <PlayIcon size={18} />
              </button>
            )}
            <button
              onClick={() => setShowHistory(v => !v)}
              className={`flex h-7 w-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors ${
                showHistory ? 'bg-surface-selected' : 'hover:bg-surface-hover'
              }`}
              title={t('viewHistory')}
            >
              <HistoryIcon size={18} />
            </button>
            <button
              /* Also closed here, not only by the effect above: an empty
                 session is reused rather than replaced, so starting a new one
                 twice over leaves the id — and the effect — unmoved. */
              onClick={() => { onNewSession(); setShowHistory(false); setFocusTrigger(v => v + 1); }}
              className="flex h-7 w-7 items-center justify-center rounded-[6px] text-text-secondary transition-colors hover:bg-surface-hover"
              title={t('newSession')}
            >
              <MessageCirclePlusIcon size={18} />
            </button>
          </div>
        </div>

        {/* Conversation flow + history overlay */}
        <div className="flex-1 min-h-0 flex flex-col pt-[10px] pb-[20px] relative">
          {showHistory && (
            <>
              <div className="fixed inset-0 z-[9]" onClick={() => setShowHistory(false)} />
              <div ref={historyScrollRef} className="history-panel-surface absolute top-0 left-3 right-3 max-h-[33.333%] z-10 overflow-y-auto rounded-region border border-border bg-conversation-surface">
                <HistoryPanel
                  scrollContainerRef={historyScrollRef}
                  sessions={sessions}
                  currentId={currentId}
                  isLoading={isHistoryLoading}
                  initialError={historyInitialError}
                  onRetryInitial={onRetryHistory}
                  onSwitch={(id) => { onSwitchSession(id); setShowHistory(false); }}
                  onDelete={onDeleteSession}
                  onRename={onRenameSession}
                  /* The list stays open behind the dialog on purpose: undoing
                     puts the row back, and a panel that shut on the way out
                     would have nowhere to put it back to. */
                  onFavorite={onFavoriteSession}
                  loadingSessions={loadingSessions}
                  unreadSessions={unreadSessions}
                  hasMore={historyHasMore}
                  isLoadingMore={historyLoadingMore}
                  loadMoreError={historyLoadMoreError}
                  onLoadMore={onLoadMoreHistory}
                  onRetryLoadMore={onRetryLoadMoreHistory}
                  searchQuery={historySearchQuery}
                  onSearchQueryChange={onHistorySearchQueryChange}
                />
              </div>
            </>
          )}
          <ConversationView
            key={currentId ?? 'default'}
            ownerKey={ownerKey}
            messages={messages}
            liveRouterProgress={liveRouterProgress}
            pendingHumming={humming?.pendingSubmission}
            revisions={revisions}
            isLoading={isLoading && !isReplaying}
            isVideoMode={isVideoMode}
            scrollBottom={scrollBottom}
            onSelectChoice={inputMode === 'choice' && !sendBusy && !humming?.isSubmitting ? text => onSendText(text, 'choice') : undefined}
            onRollback={onRollback}
            onBranch={onBranch}
            onRetry={onRetry}
            onPlaySegment={onPlaySegment}
            onSeekBar={onSeekBar}
            onPlayNote={onPlayNote}
            onPlaySound={onPlaySound}
            onPlayCandidateSound={onPlayCandidateSound}
            onPlayChord={onPlayChord}
            onPlayCode={onPlayCode}
            onPauseCode={onPauseCode}
            engineReady={engineReady}
            isStarting={isStarting}
            onStopCode={onStopCode}
            isPlaying={isPlaying}
            playingCode={playingCode}
            draftCode={draftCode}
            pressedSegmentId={pressedSegmentId}
            pressedSegmentCode={pressedSegmentCode}
            sessionTitle={title}
            exportState={exportState}
            onExport={onExport}
            onGenerateTitle={onGenerateTitle}
            onResetExportState={onResetExportState}
          />
        </div>
      </div>

      <div data-sidebar-composer className="-mt-px w-full shrink-0">
        <ChatInput sendBusy={sendBusy} pendingDrafts={pendingDrafts} recordingScope={`${ownerKey ?? ""}:${currentId ?? ""}`} key={`${ownerKey ?? ""}:${currentId ?? ""}`} isLoading={isLoading} engineReady={engineReady} engineStatus={engineStatus} onSendText={onSendText} humming={humming} onStop={onStop} onReinitEngine={onReinitEngine} prefill={prefill} prefillImages={prefillImages} focusTrigger={focusTrigger} replayValue={replayInputText} isVideoMode={isVideoMode} inputMode={inputMode} suggestions={suggestions} starterSuggestions={starterSuggestions} onMoodGenerate={isDemoMode() ? undefined : onMoodGenerate} presetLock={presetLock} guided={guided} signedIn={signedIn} onRequestSignIn={onRequestSignIn} />
      </div>
    </aside>
  );
}
