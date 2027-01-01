import { type CSSProperties, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  DownloadIcon,
  MaximizeIcon,
  MinimizeIcon,
  MutedVolumeIcon,
  PauseIcon,
  PlayIcon,
  PlayStartingMark,
  LoopPlaybackIcon,
  SinglePlaybackIcon,
  UpdateIcon,
  VolumeIcon,
} from '../icons';
import { t } from '../../lib/i18n';
import { strudelService, type PlaybackMode } from '../../services/strudel';
import { useTransportRevision } from '../../hooks/useStrudel';
import { isDemoMode } from '../../demo/demo-config';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useScrollActivity } from '../../hooks/useScrollActivity';
import {
  type PlaybackTimeline,
  formatPlaybackTime,
  getPlaybackTimeline,
  projectPlaybackCycle,
} from '../../lib/strudel-timing';
import {
  ExportPopover,
  ShareButton,
  type GenerateTitleParams,
} from './TopActionBar';
import { useExportPopoverController, type ExportParams } from '../../hooks/useExportPopoverController';
import type { Session } from '../../hooks/useSessions';
import type { ChatMessage } from '../../hooks/useChat';
import ControlHoverButton from './ControlHoverButton';
import ControlHoverLabel from './ControlHoverLabel';
import { anchorAbove, type ControlHoverLabelAnchor } from './control-hover-anchor';
import ControlBarParticles from './ControlBarParticles';
import SessionSyncStatus from './SessionSyncStatus';
import type { SessionSyncStatus as SyncStatus } from '../../lib/session-cloud-sync';
import type { LiveCodeDraft } from '../../agent/progress';
import ReadOnlyCodeView from '../common/ReadOnlyCodeView';
import LiveCodePreview from './LiveCodePreview';
import { CodeViewToggle, type CodeView } from './CodeViewToggle';

export interface CodeViewControl {
  /** The arrangement is complex enough to offer the arrange() version. */
  available: boolean;
  view: CodeView;
  pending: boolean;
  projection?: { code: string; failed: boolean; refreshing: boolean } | null;
  retry?: () => void;
  history?: (redo: boolean, probe?: boolean) => boolean;
  onSelect: (view: CodeView) => void;
}

interface CodePanelProps {
  code: string;
  /**
   * The section projection never replaces the live editor document.
   */
  codeView?: CodeViewControl;
  codeDraft?: LiveCodeDraft;
  error: string | null;
  isPlaying: boolean;
  isPaused: boolean;
  /**
   * Play was pressed and the piece's opening is still loading; the transport
   * starts when it has. The play key turns into a spinner meanwhile, so a
   * press that has not sounded yet reads as taken rather than ignored.
   */
  isStarting?: boolean;
  engineReady: boolean;
  /**
   * The hued colour the playing piece's own `.color()` set, if any — null the
   * rest of the time. Recolours the playback progress bar and the control
   * bar's particle field; both fall back to the studio's own orange on their
   * own when this is absent. See `StrudelState.accentColor`.
   */
  accentColor?: string | null;
  session: Session | null;
  messages: ChatMessage[];
  exportState: { status: 'idle' | 'exporting' | 'error'; progress: number; error?: string };
  onExport: (params: ExportParams) => Promise<boolean>;
  onGenerateTitle: (params: GenerateTitleParams) => Promise<string>;
  onResetExportState: () => void;
  bpm: number;
  onMount: (el: HTMLDivElement) => void;
  onPlay: () => void;
  onPause: () => void;
  /** Reads the transport cycle used by both the progress bar and track view. */
  getPlaybackPosition: (frameTime?: number) => number;
  /** Accepts a normalized seek and returns whether the service applied it. */
  seekPlayback: (progress: number, loopCycles: number) => boolean;
  playbackMode: PlaybackMode;
  onTogglePlaybackMode: () => void;
  /**
   * The editor holds an edit the sounding pattern hasn't heard yet
   * (`StrudelState.isDirty`). Together with `isPlaying` this is what puts the
   * update button on screen — see the footer.
   */
  isDirty?: boolean;
  /**
   * The code the sounding pattern was compiled from (`StrudelState.activeCode`)
   * — unlike `code`, it only moves when an evaluate succeeds. The progress bar
   * runs off this so an unheard edit leaves the running piece's duration and
   * playhead alone; both follow once the edit is played or updated in.
   */
  activeCode?: string;
  /**
   * The shared timeline the playback bar and the track view both read: the
   * code the transport measures, its estimated loop length, duration and
   * tempo. App derives it once from `code`/`activeCode`/`isPlaying`/`isPaused`
   * so both displays can never disagree about where the piece ends.
   */
  playbackTimeline?: PlaybackTimeline;
  /**
   * Re-evaluates the edited code into the running transport, without stopping
   * it. Only reachable while that swap would change something.
   */
  onUpdate: () => void;
  onEditorFocusChange?: (focused: boolean) => void;
  /** Whether a collapsible visualizer pane is available. */
  vizEnabled?: boolean;
  /** Decorative particles follow the appearance setting independently of tracks. */
  vizAnimationEnabled?: boolean;
  /** Whether the visualizer pane below this panel is currently collapsed. */
  vizCollapsed?: boolean;
  /** Collapses/expands that pane; the footer then sits at the page bottom. */
  onToggleViz?: () => void;
  syncStatus?: SyncStatus;
  showSyncStatus?: boolean;
  /**
   * Set while the window is showing an older take from the reading rather than
   * the working draft. The editor refuses edits for as long as it is — so it
   * has to say so, or a press that does nothing reads as a broken window.
   * `onExitPreview` is the way back to the draft, which has been sitting
   * untouched the whole time.
   */
  previewing?: boolean;
  onExitPreview?: () => void;
  /**
   * The phone's first-run guide is pointing at the play key. It grows to a
   * thumb's 44px, waits for the guide's sounds (`playDisabled`), and once
   * pressed cannot pause: the listen plays its 5 seconds through, and the
   * guide stops it at the end. The timeline beside it holds still too: a
   * listen is the first 5 seconds from the top, and a seek would move it.
   */
  guidePlay?: { playDisabled: boolean };
}

interface Metaball {
  cx: number;
  cy: number;
  r: number;
  x: readonly number[];
  y: readonly number[];
  duration: number;
  delay: number;
}

interface MetaballGroup {
  balls: readonly Metaball[];
  motionScale?: number;
}

const ORGANIC_LIGHT_GROUPS: readonly MetaballGroup[] = [
  { balls: [
    { cx: 70, cy: 80, r: 46, x: [0, 24, 60, 38, -14, -8, 0], y: [0, -18, 6, 22, 13, -9, 0], duration: 8.6, delay: -4.1 },
    { cx: 130, cy: 80, r: 44, x: [0, -22, -60, -34, 16, 9, 0], y: [0, 17, -5, -20, -12, 11, 0], duration: 9.1, delay: -5.3 },
  ] },
  // Diagonal, not vertical: stacked on one x these two land on the same spot
  // once the viewBox is squashed into a 48px bar, reading as a single clump
  // that occupies no width — which is what opened the 204px gaps either side.
  { balls: [
    { cx: 78, cy: 54, r: 43, x: [0, -20, 8, 22, 13, -15, 0], y: [0, 24, 54, 35, -13, -9, 0], duration: 8.9, delay: -5.2 },
    { cx: 122, cy: 108, r: 47, x: [0, 18, -9, -20, -12, 14, 0], y: [0, -22, -54, -32, 15, 10, 0], duration: 9.4, delay: -2.8 },
  ] },
  { balls: [
    { cx: 68, cy: 59, r: 45, x: [0, 29, 64, 43, -13, -8, 0], y: [0, 5, 42, 54, 18, -16, 0], duration: 9.2, delay: -4.5 },
    { cx: 132, cy: 101, r: 48, x: [0, -27, -64, -40, 15, 9, 0], y: [0, -7, -42, -51, -16, 18, 0], duration: 9.8, delay: -5.4 },
  ] },
  { motionScale: 1.25, balls: [
    { cx: 100, cy: 45, r: 41, x: [0, -18, -38, 0, 38, 20, 0], y: [0, 25, 60, 53, 61, 28, 0], duration: 9.7, delay: -3.6 },
    { cx: 62, cy: 105, r: 45, x: [0, 34, 76, 57, 38, 14, 0], y: [0, -12, 1, -29, -60, -32, 0], duration: 10.1, delay: -4.8 },
    { cx: 138, cy: 106, r: 43, x: [0, -18, -38, -57, -76, -38, 0], y: [0, -28, -61, -33, -1, 14, 0], duration: 10.5, delay: -6.2 },
  ] },
  { motionScale: 1.25, balls: [
    { cx: 47, cy: 82, r: 41, x: [0, 24, 53, 78, 106, 49, 0], y: [0, -18, -5, 13, 1, 17, 0], duration: 9.3, delay: -3.7 },
    { cx: 100, cy: 77, r: 37, x: [0, 28, 53, 25, -53, -27, 0], y: [0, 16, 6, -15, 5, -14, 0], duration: 9.8, delay: -6.1 },
    { cx: 153, cy: 83, r: 40, x: [0, -27, -53, -80, -106, -51, 0], y: [0, -15, -6, 14, -1, 16, 0], duration: 10.2, delay: -2.2 },
  ] },
  { motionScale: 1.25, balls: [
    { cx: 66, cy: 52, r: 41, x: [0, 7, 2, 35, 64, 30, 0], y: [0, 31, 59, 62, 53, 19, 0], duration: 9.6, delay: -5.4 },
    { cx: 68, cy: 111, r: 45, x: [0, 31, 62, 31, -2, -12, 0], y: [0, -18, -6, -35, -59, -28, 0], duration: 10, delay: -4.9 },
    { cx: 130, cy: 105, r: 42, x: [0, -32, -64, -63, -62, -30, 0], y: [0, -26, -53, -25, 6, 15, 0], duration: 10.4, delay: -7.3 },
  ] },
] as const;

// Scale each metaball's area to 1.5× its previous size: √2 × √1.5 = √3.
const METABALL_LINEAR_SCALE = Math.sqrt(3);
const METABALL_DURATION_SCALE = 2;
const COMPOSITE_LIGHT_GROUP_ORDER = [0, 3, 1, 4, 2, 5] as const;
/** Net height of the desktop controls row in CodePanel's flex column. */
const DESKTOP_CONTROLS_ONLY_HEIGHT = 47;



/**
 * The per-ball half of `code-panel-ball-drift`: the five interior stops of the
 * path this ball walks, plus its own tempo. The path is stated as offsets from
 * where the ball already sits, so it becomes a `transform` on the circle rather
 * than an animation of `cx`/`cy` — which is what lets CSS drive it at all.
 *
 * Stops 0 and 6 are both zero, the seam the loop closes on, so only 1..5 need
 * naming. The circle's transform composes inside the group's `scale()`, exactly
 * as an offset applied to `cx` used to, so the motion is unchanged in size.
 */
function ballDriftVars(ball: Metaball, motionScale = 1): CSSProperties {
  const vars: Record<string, string> = {
    '--ball-duration': `${ball.duration * METABALL_DURATION_SCALE}s`,
    '--ball-delay': `${ball.delay}s`,
  };
  for (let stop = 1; stop <= 5; stop += 1) {
    vars[`--ball-x${stop}`] = `${ball.x[stop] * motionScale}px`;
    vars[`--ball-y${stop}`] = `${ball.y[stop] * motionScale}px`;
  }
  return vars as CSSProperties;
}

function usePrefersReducedMotion() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );

  useEffect(() => {
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!media) return;
    const handleChange = (event: MediaQueryListEvent) => setPrefersReducedMotion(event.matches);
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  return prefersReducedMotion;
}

/**
 * The light behind the control bar: six blurred, drifting blobs read through a
 * metaball filter, so the bar looks lit from within rather than filled.
 *
 * Its own component because both bars want it — the desktop footer and the
 * mobile code window's — and the blobs are placed in percentages of the bar
 * they sit in, so the same field lays itself out across a phone's bar as
 * happily as across a desktop's. Every SVG filter needs an id unique in the
 * document, and both bars can be mounted at once, so the prefix is a parameter
 * rather than a constant.
 */
function ControlsLightField({ idPrefix }: { idPrefix: string }) {
  return (
    <div
      data-testid="code-panel-light-field"
      className="code-panel-light-field"
      aria-hidden="true"
    >
      {COMPOSITE_LIGHT_GROUP_ORDER.map((groupIndex, index) => {
        const group = ORGANIC_LIGHT_GROUPS[groupIndex];
        return (
          <span className="code-panel-light-blob" key={groupIndex}>
            <svg viewBox="0 0 200 160" preserveAspectRatio="none" focusable="false">
              <defs>
                <filter id={`${idPrefix}-${index}`} x="-35%" y="-35%" width="170%" height="170%">
                  <feGaussianBlur in="SourceGraphic" stdDeviation="7.5" result="blur" />
                  <feColorMatrix
                    in="blur"
                    mode="matrix"
                    values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 24 -10"
                  />
                </filter>
              </defs>
              <g
                filter={`url(#${idPrefix}-${index})`}
                transform={`translate(100 80) scale(${METABALL_LINEAR_SCALE}) translate(-100 -80)`}
              >
                {group.balls.map((ball, ballIndex) => (
                  <circle
                    key={ballIndex}
                    cx={ball.cx}
                    cy={ball.cy}
                    r={ball.r}
                    className="code-panel-light-ball"
                    style={ballDriftVars(ball, group.motionScale)}
                  />
                ))}
              </g>
            </svg>
          </span>
        );
      })}
    </div>
  );
}

function PlaybackKeyGlyph({ isPlaying, isStarting, size }: {
  isPlaying: boolean;
  isStarting: boolean;
  size: number;
}) {
  const glyphClass = isPlaying
    ? 'col-start-1 row-start-1 transition-opacity duration-100 motion-reduce:transition-none'
    : 'col-start-1 row-start-1';

  return (
    <span aria-hidden="true" className="grid place-items-center">
      <PlayIcon
        size={size}
        className={`${glyphClass} ${isPlaying ? 'opacity-0' : isStarting ? 'code-panel-play-glyph-loading' : ''}`}
      />
      <PauseIcon size={size} className={`${glyphClass} ${isPlaying ? '' : 'opacity-0'}`} />
      {isStarting && !isPlaying && (
        <span className="code-panel-play-spinner col-start-1 row-start-1">
          <PlayStartingMark size={size - 2} />
        </span>
      )}
    </span>
  );
}

const PLAY_KEY_TOOLTIP_DELAY_MS = 1000;

function PlaybackModeButton({
  mode,
  onToggle,
  mobile = false,
  folded = false,
}: {
  mode: PlaybackMode;
  onToggle: () => void;
  mobile?: boolean;
  /** Merged into the share/export capsule: takes the capsule's icon colours. */
  folded?: boolean;
}) {
  const label = t(mode === 'loop' ? 'playbackLoop' : 'playbackOnce');
  const Icon = mode === 'loop' ? LoopPlaybackIcon : SinglePlaybackIcon;
  // On desktop the disc is drawn by the right-hand group's goo layer, so the
  // button itself is only the glyph.
  const size = mobile
    ? 'control-button-surface ml-1 h-7 w-7 text-action-fill'
    : folded
      ? 'h-8 w-8 text-icon-idle hover:text-text-primary'
      : 'h-8 w-8 text-control-icon hover:text-control-icon-hover';

  return (
    <ControlHoverButton
      label={label}
      onClick={(event) => {
        // A pointer click should leave Space available to the studio transport.
        // Keyboard activation keeps focus on this button.
        if (event.detail > 0) event.currentTarget.blur();
        onToggle();
      }}
      className={`flex shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${size}`}
    >
      <Icon size={mobile ? 13 : 16} />
    </ControlHoverButton>
  );
}

/* Apple-style continuous capsule: the curve begins more gradually than a
   semicircular border-radius, smoothing the transition into the straight run.
   One shape for any button count — 32px keys, 4px apart, 4px inset, 16px
   corners — since the capsule grows as the studio animation toggle comes and
   goes and as volume and loop/once fold in. path() takes no percentages, so the
   width is written in. */
function capsuleClipPath(buttons: number): string {
  const w = buttons * 36 + 4;
  return `path('M 16 0 H ${w - 16} C ${w - 5.2} 0 ${w} 5.2 ${w} 16 C ${w} 26.8 ${w - 5.2} 32 ${w - 16} 32 H 16 C 5.2 32 0 26.8 0 16 C 0 5.2 5.2 0 16 0 Z')`;
}

/* As the bar narrows the right-hand keys give the timeline room back, one
   stage at a time: volume merges into the capsule, then loop/once, then the
   gap after the time closes up, and last the time readout itself goes (the
   slider still announces it). Each stage is triggered by the track falling
   below MIN_TRACK_PX, and undone only once the track would still clear that by
   UNFOLD_MARGIN_PX without the stage's saving — so no width flips back and
   forth. Stages are not re-judged mid-transition, while the track is still
   moving towards its new width. */
const FOLD_MS = 360;
const MIN_TRACK_PX = 96;
const UNFOLD_MARGIN_PX = 16;
const MAX_FOLD_STAGE = 4;
/** A loose key leaves 32px plus its 20px gap and costs the capsule 36px. */
const KEY_FOLD_SAVING_PX = 16;
/** `--code-panel-time-to-volume-gap`: 72px down to 24px. */
const COMPACT_SAVING_PX = 48;
const COMPACT_TIME_GAP_PX = 24;
/** `--code-panel-progress-to-time-gap`, which leaves with the time. */
const TIME_GAP_PX = 24;

function foldSaving(step: number, timeWidth: number): number {
  if (step < 2) return KEY_FOLD_SAVING_PX;
  if (step === 2) return COMPACT_SAVING_PX;
  return timeWidth + TIME_GAP_PX;
}

function PlaybackProgress({
  timeline,
  isPlaying,
  isPaused,
  accentColor,
  getPlaybackPosition,
  seekPlayback,
  locked = false,
  compact = false,
  hideTime = false,
}: {
  timeline: PlaybackTimeline;
  isPlaying: boolean;
  isPaused: boolean;
  accentColor?: string | null;
  getPlaybackPosition: (frameTime?: number) => number;
  seekPlayback: (progress: number, loopCycles: number) => boolean;
  /** Shown but not seekable. */
  locked?: boolean;
  /** Narrow bar: the gap after the time closes up. */
  compact?: boolean;
  /** Narrower still: the readout goes; the slider still announces the time. */
  hideTime?: boolean;
}) {
  const { code, loopCycles, durationSeconds: totalSeconds } = timeline;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const seekInputRef = useRef<HTMLInputElement>(null);
  const pointerFocusedRef = useRef(false);

  const elapsedFromCycle = useCallback((cycle: number): number => {
    if (totalSeconds <= 0 || loopCycles <= 0 || !Number.isFinite(cycle)) return 0;
    // The same projection the track view runs: a playing transport wraps each
    // pass back onto [0, L); a stopped/paused seek to the exact loop end is
    // an intentional endpoint and keeps 100%.
    return (projectPlaybackCycle(cycle, loopCycles, isPlaying).displayNow / loopCycles) * totalSeconds;
  }, [isPlaying, loopCycles, totalSeconds]);

  const sampleElapsed = useCallback((frameTime?: number) => {
    setElapsedSeconds(elapsedFromCycle(getPlaybackPosition(frameTime)));
  }, [elapsedFromCycle, getPlaybackPosition]);

  // Every discrete transport event — an accepted seek from either entry
  // point, a pause, a stop, a code rewind, the pending seek a play applied —
  // carries the authoritative cycle. Resampling on its revision keeps this
  // bar on the same clock as the track view; there is no local time origin
  // that could drift away from the transport.
  const transportRevision = useTransportRevision();

  useLayoutEffect(() => {
    // Match TrackPanel's pre-paint sample. A seek can itself arrive inside
    // RAF, so deferring this read would paint the previous position against
    // the new playhead or even the next piece's duration. This external
    // scheduler sample must commit before paint, not in the next frame.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    sampleElapsed();
    if (!isPlaying || totalSeconds <= 0 || loopCycles <= 0) return;

    const update = (frameTime: number) => {
      // Register before flushing so a synchronous stop can cancel this frame.
      frame = window.requestAnimationFrame(update);
      flushSync(() => sampleElapsed(frameTime));
    };
    let frame = window.requestAnimationFrame(update);
    return () => window.cancelAnimationFrame(frame);
  }, [code, isPaused, isPlaying, loopCycles, sampleElapsed, totalSeconds, transportRevision]);

  // A seek from elsewhere (a time key in a reply) moves the scheduler and
  // notifies onSeek in addition to transportRevision; re-sampling here keeps
  // any caller or test driving onSeek directly synchronized as well.
  useEffect(() => strudelService.onSeek((cycle) => {
    setElapsedSeconds(elapsedFromCycle(cycle));
  }), [elapsedFromCycle]);

  const progress = totalSeconds > 0 ? Math.min(1, Math.max(0, elapsedSeconds / totalSeconds)) : 0;
  const elapsedLabel = formatPlaybackTime(elapsedSeconds);
  const totalLabel = formatPlaybackTime(totalSeconds);
  const seekDisabled = locked || totalSeconds <= 0 || loopCycles <= 0;

  const handleSeek = (nextProgress: number) => {
    if (seekDisabled) return;
    const normalizedProgress = Math.min(1, Math.max(0, nextProgress));
    // The service owns the position: it applies the seek and notifies, and
    // the notification re-samples from the authoritative cycle. A rejected
    // seek must not paint an optimistic position, so re-read it either way.
    seekPlayback(normalizedProgress, loopCycles);
    sampleElapsed();
  };

  return (
    <div
      data-testid="code-panel-playback-progress"
      className="code-panel-playback-layout relative z-10 flex min-w-0 flex-1 items-center"
      // Falls back to the studio's own orange via the CSS `var(..., #D9542B)`
      // default below whenever there is no playback accent to show — pause,
      // stop, or a piece with no hued `.color()`. Leaving the property unset
      // rather than writing the fallback value here too means there is one
      // place (the CSS itself) that says what "no accent" paints as.
      style={{
        ...(accentColor ? { '--code-panel-accent': accentColor } : {}),
        ...(compact ? { '--code-panel-time-to-volume-gap': `${COMPACT_TIME_GAP_PX}px` } : {}),
      } as CSSProperties}
    >
      <div
        data-testid="code-panel-playback-room"
        className="group relative flex h-6 min-w-0 flex-1 items-center"
        onPointerLeave={() => {
          if (isDragging || !pointerFocusedRef.current) return;
          seekInputRef.current?.blur();
          pointerFocusedRef.current = false;
        }}
      >
        <div
          data-testid="code-panel-playback-track"
          className={`code-panel-playback-track relative w-full rounded-full bg-current text-text-primary transition-[height] duration-[160ms] ease-out motion-reduce:transition-none group-hover:h-[4px] group-focus-within:h-[4px] ${isDragging ? 'h-[4px]' : 'h-[2px]'}`}
        >
          <span
            data-testid="code-panel-playback-progress-fill"
            className="absolute inset-y-0 left-0 rounded-full bg-[var(--code-panel-accent,var(--color-playback-accent))]"
            style={{ width: `${progress * 100}%` }}
          />
          <span
            data-testid="code-panel-playback-progress-thumb"
            className={`code-panel-playback-thumb pointer-events-none absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-current bg-[var(--code-panel-accent,var(--color-playback-accent))] text-text-primary transition-[width,height,opacity] duration-[160ms] ease-out motion-reduce:transition-none group-hover:h-4 group-hover:w-4 group-hover:opacity-100 group-focus-within:h-4 group-focus-within:w-4 group-focus-within:opacity-100 ${isDragging ? 'h-4 w-4 opacity-100' : 'h-[10px] w-[10px] opacity-0'}`}
            style={{ left: `${progress * 100}%` }}
          />
        </div>
        <input
          ref={seekInputRef}
          data-testid="code-panel-playback-seek"
          type="range"
          min={0}
          max={1000}
          step={1}
          value={Math.round(progress * 1000)}
          disabled={seekDisabled}
          onChange={(event) => handleSeek(Number(event.target.value) / 1000)}
          onPointerDown={() => {
            pointerFocusedRef.current = true;
            setIsDragging(true);
          }}
          onPointerUp={() => setIsDragging(false)}
          onPointerCancel={() => {
            pointerFocusedRef.current = false;
            setIsDragging(false);
          }}
          onBlur={() => {
            pointerFocusedRef.current = false;
            setIsDragging(false);
          }}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
          aria-label={t('playbackProgress')}
          aria-valuetext={`${elapsedLabel}/${totalLabel}`}
        />
      </div>
      {!hideTime && (
        <span
          data-testid="code-panel-playback-time"
          className="shrink-0 text-[12px] leading-none tabular-nums text-text-primary"
        >
          {elapsedLabel}/{totalLabel}
        </span>
      )}
    </div>
  );
}

export default function CodePanel({
  code,
  codeView,
  codeDraft,
  error,
  isPlaying,
  isPaused,
  isStarting = false,
  engineReady,
  accentColor,
  session,
  messages,
  exportState,
  onExport,
  onGenerateTitle,
  onResetExportState,
  bpm,
  onMount,
  isDirty = false,
  activeCode = '',
  onPlay,
  onPause,
  getPlaybackPosition,
  seekPlayback,
  playbackMode,
  onTogglePlaybackMode,
  onUpdate,
  onEditorFocusChange,
  playbackTimeline,
  vizEnabled = true,
  vizAnimationEnabled = true,
  vizCollapsed = false,
  onToggleViz,
  syncStatus,
  showSyncStatus = false,
  previewing = false,
  onExitPreview,
  guidePlay,
}: CodePanelProps) {
  const sessionId = session?.id;
  const [lastEdit, setLastEdit] = useState<{ sessionId?: string; draft: LiveCodeDraft }>();
  const retainedEdit = !codeDraft && lastEdit?.sessionId === sessionId && lastEdit?.draft.code === code
    ? lastEdit.draft : undefined;
  if (codeDraft?.baseline && (lastEdit?.draft !== codeDraft || lastEdit.sessionId !== sessionId)) {
    setLastEdit({ sessionId, draft: codeDraft });
  } else if (lastEdit && !retainedEdit && (!codeDraft || !codeDraft.baseline)) {
    setLastEdit(undefined);
  }
  const releaseEdit = useCallback((settled: LiveCodeDraft) => {
    setLastEdit(current => current?.draft === settled ? undefined : current);
  }, []);
  const draft = previewing ? undefined : codeDraft ?? retainedEdit;
  // The arrange() version is offered only for a complex enough arrangement,
  // and never over a live edit or an older take.
  const projection = !draft && !previewing ? codeView?.projection : null;
  const showToggle = Boolean(codeView?.available) && !draft && !previewing;
  const panelRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const controlsLayerRef = useRef<HTMLDivElement>(null);
  // 0: all standing; 1: volume merged; 2: loop/once too; 3: gap after the
  // time closed; 4: time hidden. See FOLD_MS above.
  const [foldStage, setFoldStage] = useState(0);
  const gooFilterId = `code-panel-goo-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const volumeButtonRef = useRef<HTMLButtonElement>(null);
  const volumePopoverRef = useRef<HTMLDivElement>(null);
  const volumeCloseTimerRef = useRef<number | null>(null);
  const exportButtonRef = useRef<HTMLButtonElement>(null);
  const [volume, setVolume] = useState(() => isDemoMode() ? 0.1 : 1);
  const lastNonzeroVolumeRef = useRef(volume > 0 ? volume : 1);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [volumeAnchor, setVolumeAnchor] = useState<{ right: number; bottom: number } | null>(null);
  const [exportHoverAnchor, setExportHoverAnchor] = useState<ControlHoverLabelAnchor | null>(null);
  const [updateHoverAnchor, setUpdateHoverAnchor] = useState<ControlHoverLabelAnchor | null>(null);
  const [vizHoverAnchor, setVizHoverAnchor] = useState<ControlHoverLabelAnchor | null>(null);

  const isMobile = useIsMobile();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [controlsOnly, setControlsOnly] = useState(false);

  const { exportOpen, setExportOpen, handleExport, cancelExport } = useExportPopoverController(
    onExport,
    onResetExportState,
  );

  const clearVolumeCloseTimer = useCallback(() => {
    if (volumeCloseTimerRef.current === null) return;
    window.clearTimeout(volumeCloseTimerRef.current);
    volumeCloseTimerRef.current = null;
  }, []);

  const openVolumePopover = useCallback((element: HTMLElement) => {
    clearVolumeCloseTimer();
    const rect = element.getBoundingClientRect();
    setVolumeAnchor({
      right: window.innerWidth - rect.right - 6,
      bottom: window.innerHeight - rect.top + 8,
    });
    setVolumeOpen(true);
  }, [clearVolumeCloseTimer]);

  const scheduleVolumeClose = useCallback(() => {
    clearVolumeCloseTimer();
    volumeCloseTimerRef.current = window.setTimeout(() => {
      volumeCloseTimerRef.current = null;
      setVolumeOpen(false);
    }, 150);
  }, [clearVolumeCloseTimer]);

  const setMasterVolume = useCallback((nextVolume: number) => {
    if (nextVolume > 0) lastNonzeroVolumeRef.current = nextVolume;
    setVolume(nextVolume);
    void strudelService.setMasterVolume(nextVolume).catch(() => {});
  }, []);

  const toggleMute = useCallback(() => {
    setMasterVolume(volume > 0 ? 0 : lastNonzeroVolumeRef.current);
  }, [setMasterVolume, volume]);

  useEffect(() => clearVolumeCloseTimer, [clearVolumeCloseTimer]);

  useEffect(() => {
    if (containerRef.current) {
      onMount(containerRef.current);
    }
  // onMount is stable (useCallback), so this fires only once on mount
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    strudelService.setAutocompletionEnabled(!isMobile);
    // Wrap instead of scrolling sideways in the narrow mobile drawer.
    strudelService.setLineWrappingEnabled(isMobile);
  }, [isMobile]);

  // The desktop resize limit leaves only this footer mounted. The code layer's
  // own border would otherwise remain as a stray line above the controls even
  // though its editor content has flexed to zero; restore it as soon as the
  // pane grows again.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || isMobile || typeof ResizeObserver === 'undefined') {
      setControlsOnly(false);
      return;
    }

    const updateControlsOnly = () => {
      const height = panel.getBoundingClientRect().height;
      setControlsOnly(height > 0 && height <= DESKTOP_CONTROLS_ONLY_HEIGHT);
    };

    updateControlsOnly();
    const resizeObserver = new ResizeObserver(updateControlsOnly);
    resizeObserver.observe(panel);
    return () => resizeObserver.disconnect();
  }, [isMobile]);

  /* Mobile: the editor's bar shows itself while the code is moving and then
     goes away, the way a phone's own scrollbars do. A permanent rule down the
     right of a window that is already floating over a dimmed page is one line
     too many, but a window with no bar at all never says how much code is
     below the fold — so it says it at the moment the question is being asked
     and stops afterwards.

     `useScrollActivity` is the rule itself, shared with the read-only window the
     Favorites page opens: two code windows showing the same script should not
     disagree about when their bars are up. */
  useScrollActivity(containerRef, isMobile);

  // Demo mode plays at a quiet 10% by default; the master engine otherwise
  // starts at full, so push the demo default down on mount.
  useEffect(() => {
    if (isDemoMode()) void strudelService.setMasterVolume(0.1);
  }, []);

  useEffect(() => {
    if (!volumeOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (volumeButtonRef.current?.contains(target) || volumePopoverRef.current?.contains(target)) return;
      setVolumeOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [volumeOpen]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !onEditorFocusChange) return;

    let focusOutTimer: number | null = null;

    const clearFocusOutTimer = () => {
      if (focusOutTimer === null) return;
      window.clearTimeout(focusOutTimer);
      focusOutTimer = null;
    };

    const handleFocusIn = () => {
      clearFocusOutTimer();
      onEditorFocusChange(true);
    };

    const handleFocusOut = (event: FocusEvent) => {
      clearFocusOutTimer();
      const nextTarget = event.relatedTarget;
      if (nextTarget instanceof Node && container.contains(nextTarget)) return;

      focusOutTimer = window.setTimeout(() => {
        focusOutTimer = null;
        const activeElement = document.activeElement;
        if (activeElement instanceof Node && container.contains(activeElement)) return;
        onEditorFocusChange(false);
      }, 0);
    };

    container.addEventListener('focusin', handleFocusIn);
    container.addEventListener('focusout', handleFocusOut);

    return () => {
      clearFocusOutTimer();
      container.removeEventListener('focusin', handleFocusIn);
      container.removeEventListener('focusout', handleFocusOut);
    };
  }, [onEditorFocusChange]);

  useEffect(() => {
    const bar = controlsLayerRef.current;
    if (isMobile || !bar || typeof ResizeObserver === 'undefined') return;
    let stage = 0;
    let timeWidth = 64;
    let lockTimer: number | undefined;

    const evaluate = () => {
      if (lockTimer !== undefined) return;
      const track = bar.querySelector<HTMLElement>('[data-testid="code-panel-playback-room"]');
      if (!track) return;
      const time = bar.querySelector<HTMLElement>('[data-testid="code-panel-playback-time"]');
      if (time) timeWidth = time.clientWidth;

      let next = stage;
      let room = track.clientWidth;
      if (room < MIN_TRACK_PX) {
        while (room < MIN_TRACK_PX && next < MAX_FOLD_STAGE) {
          room += foldSaving(next, timeWidth);
          next += 1;
        }
      } else {
        while (next > 0 && room - foldSaving(next - 1, timeWidth) > MIN_TRACK_PX + UNFOLD_MARGIN_PX) {
          next -= 1;
          room -= foldSaving(next, timeWidth);
        }
      }
      if (next === stage) return;
      stage = next;
      setFoldStage(next);
      lockTimer = window.setTimeout(() => {
        lockTimer = undefined;
        evaluate();
      }, FOLD_MS + 40);
    };

    const observer = new ResizeObserver(evaluate);
    observer.observe(bar);
    const track = bar.querySelector('[data-testid="code-panel-playback-room"]');
    if (track) observer.observe(track);
    return () => {
      observer.disconnect();
      window.clearTimeout(lockTimer);
    };
  }, [isMobile]);

  // Keep the bottom fade above the horizontal scrollbar only when that
  // scrollbar actually exists. Without overflow, the fade reaches the edge.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let resizeObserver: ResizeObserver | null = null;
    let scroller: HTMLElement | null = null;

    const updateScrollbarState = () => {
      if (!scroller) return;
      const editor = scroller.closest<HTMLElement>('.cm-editor');
      if (!editor) return;
      editor.dataset.hasHorizontalScrollbar = String(scroller.scrollWidth > scroller.clientWidth + 1);
    };

    const attachScroller = (nextScroller: HTMLElement) => {
      if (scroller === nextScroller) {
        updateScrollbarState();
        return;
      }
      resizeObserver?.disconnect();
      scroller = nextScroller;
      resizeObserver = new ResizeObserver(updateScrollbarState);
      resizeObserver.observe(nextScroller);
      const content = nextScroller.querySelector('.cm-content');
      if (content instanceof HTMLElement) resizeObserver.observe(content);
      updateScrollbarState();
    };

    const mutationObserver = new MutationObserver(() => {
      const nextScroller = container.querySelector('.cm-scroller');
      if (nextScroller instanceof HTMLElement) attachScroller(nextScroller);
    });
    mutationObserver.observe(container, { childList: true, subtree: true, characterData: true });

    const existingScroller = container.querySelector('.cm-scroller');
    if (existingScroller instanceof HTMLElement) attachScroller(existingScroller);

    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
    };
  }, []);

  const handlePlayClick = () => {
    if (isPlaying) {
      onPause();
    } else if (engineReady && !isStarting) {
      onPlay();
    }
  };

  // Hover labels are portalled to <body>, so they need viewport coordinates:
  // centred on the control, sitting just above it.
  const hasPlayableCode = code.trim().length > 0;
  // Pausing is always open, except to the guide's listen (see `guidePlay`).
  const playKeyDisabled = isPlaying
    ? Boolean(guidePlay)
    : !engineReady || !hasPlayableCode || Boolean(guidePlay?.playDisabled);
  const playKeyLabel = isPlaying ? t('pause') : t('play');
  const playKeyShortcut = !guidePlay ? t('spaceKey') : undefined;
  const actionDisabled = !engineReady || !hasPlayableCode || exportState.status === 'exporting';
  // Only a playing piece with an unheard edit has anything to update into.
  const canUpdate = isPlaying && isDirty;
  // What the transport measures is the shared timeline's business (activeCode
  // while a piece sounds, the buffer otherwise). App derives it once so the
  // progress bar and the track view cannot disagree; a caller that does not
  // supply it (or the component on its own) falls back to the same rule.
  const timeline = useMemo(
    () => playbackTimeline ?? getPlaybackTimeline(code, activeCode, isPlaying, isPaused),
    [playbackTimeline, code, activeCode, isPlaying, isPaused],
  );

  const volumeFolded = foldStage >= 1;
  const modeFolded = foldStage >= 2;
  const baseCapsuleKeys = vizEnabled ? 3 : 2;
  const baseCapsuleWidth = baseCapsuleKeys * 36 + 4;
  const mergedCapsuleKeys = baseCapsuleKeys + Math.min(foldStage, 2);
  // Where each loose key's disc sits, measured from the capsule's right end:
  // the margins below are the same ones the buttons stand on, so the discs
  // and the glyphs travel together.
  const looseGap = 'var(--code-panel-volume-to-actions-gap)';
  const volumeMargin = volumeFolded ? '0px' : looseGap;
  const modeMargin = modeFolded ? '4px' : looseGap;
  const volumeDiscRight = `calc(${baseCapsuleWidth}px + ${volumeMargin})`;
  const modeDiscRight = `calc(${baseCapsuleWidth + 32}px + ${volumeMargin} + ${modeMargin})`;
  const volumeButton = (
    <button
      ref={volumeButtonRef}
      type="button"
      onClick={() => {
        clearVolumeCloseTimer();
        toggleMute();
      }}
      onMouseEnter={(event) => openVolumePopover(event.currentTarget)}
      onMouseLeave={scheduleVolumeClose}
      onFocus={(event) => openVolumePopover(event.currentTarget)}
      onBlur={scheduleVolumeClose}
      className={`flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors ${
        volumeFolded
          ? 'text-icon-idle hover:text-text-primary'
          : 'text-control-icon hover:text-control-icon-hover'
      }`}
      aria-label={volume > 0 ? t('mute') : t('unmute')}
      aria-expanded={volumeOpen}
      aria-pressed={volume === 0}
    >
      {volume > 0 ? <VolumeIcon size={18} /> : <MutedVolumeIcon size={18} />}
    </button>
  );

  return (
    <div ref={panelRef} className="h-full flex flex-col overflow-hidden rounded-region">
      <style>{`
        @keyframes cmFadeIn { from { opacity: 0; } to { opacity: 1; } }
        .video-fade-in { animation: cmFadeIn 0.6s ease-out forwards; }
      `}</style>

      {/* StrudelMirror mounts here. `isolate` keeps CodeMirror's own layering
          scale — the gutter at 200, the top and bottom fades at 240, the scrollbar mask
          at 250 — inside this box. Those numbers are chosen against each other,
          not against the app, and without a stacking context of their own they
          escape into the desktop layer stack and paint over the modals and
          menus that sit at 50. */}
      <div
        data-testid="code-panel-code-layer"
        // No outline on mobile. There the panel is a window floating on a
        // dimmed page, and a window is already told from its ground by standing
        // off it — a drawn edge on top of that reads as a second frame inside
        // the first. On desktop the panel is inlaid in the page and the line is
        // the only thing saying where it starts.
        className={`relative isolate flex flex-1 min-h-0 flex-col overflow-hidden rounded-t-region bg-conversation-surface${
          isMobile ? '' : controlsOnly ? ' border-0' : ' border border-border'
        }`}
      >
        {previewing && (
          <div
            data-testid="code-panel-preview-banner"
            /* Left of the error banner's corner and below nothing: a broken
               script and a read-only window are separate pieces of news and
               both have to be readable at once.

               In the flow above the editor rather than laid over it: the band
               takes its height out of the editor's, so the first line starts
               beneath it instead of hiding behind it.

               Opaque, and no backdrop filter. The panel's outline is drawn on
               the box that clips this one, and `backdrop-filter` paints its
               result as a rectangle that the clip's rounded corners do not cut —
               so a blurred band across the top squared off the two corners and
               took that much of the outline with them. The rounding is its own
               as well, so the band keeps out of the corners whatever happens to
               the clip. */
            className="relative z-[255] flex shrink-0 items-center gap-3 rounded-t-region border-b border-border bg-conversation-surface px-3 py-1.5 text-[11px] text-text-secondary"
          >
            <span className="min-w-0 truncate">{t('viewingVersion')}</span>
            {onExitPreview && (
              <button
                type="button"
                data-code-panel-exit-preview
                onClick={onExitPreview}
                className="ml-auto shrink-0 rounded-[4px] px-2 py-0.5 text-text-primary transition-colors hover:bg-surface-hover"
              >
                {t('backToMyEdits')}
              </button>
            )}
          </div>
        )}

        <div data-nosnippet="" className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={containerRef}
            data-testid="code-panel-editor-root"
            data-onboarding-target="code"
            inert={Boolean(draft || projection)}
            style={projection ? { visibility: 'hidden' } : undefined}
            className={`code-editor-fade-top flex-1 min-h-0 flex flex-col justify-stretch items-stretch overflow-hidden *:h-full${
              isMobile ? ' code-scroll-autohide' : ''
            }`}
          />
          {projection && <div className="absolute inset-0" data-testid="section-projection">
            <div className="absolute left-3 top-2 z-10 flex gap-2 text-xs">
              <button type="button" className="disabled:opacity-40" disabled={!codeView?.history?.(false, true)} onClick={() => codeView?.history?.(false)}>{t('trackUndo')}</button>
              <button type="button" className="disabled:opacity-40" disabled={!codeView?.history?.(true, true)} onClick={() => codeView?.history?.(true)}>{t('trackRedo')}</button>
            </div>
            <div className="h-full pt-10" hidden={!projection.code} inert={!projection.code}>
              <ReadOnlyCodeView code={projection.code} preserveScroll active={Boolean(projection.code)} />
            </div>
            {!projection.code &&
              <div role="status" className="flex h-full items-center justify-center gap-2 px-4 text-sm">
                {projection.failed ? <>{t(projection.refreshing ? 'sectionRefreshFailed' : 'sectionBuildFailed')}
                  <button type="button" className="underline" onClick={codeView?.retry}>{t('retry')}</button></> : t('codeViewGenerating')}
              </div>}
          </div>}
          {draft && <LiveCodePreview key={sessionId} draft={draft} editorRoot={containerRef}
            onSettled={retainedEdit ? releaseEdit : undefined} />}
          {showToggle && codeView && <CodeViewToggle view={codeView.view} pending={codeView.pending} onChange={codeView.onSelect} />}
        </div>

        {error && (
          <div
            data-testid="code-panel-runtime-error"
            // Above CodeMirror's whole scale, top fade included: the banner
            // lands in exactly the strip the top mask covers, and an error is
            // never the thing that should be washed out.
            // Below the view toggle when there is one: both live in the top-right corner.
            className={`absolute right-[8px] ${showToggle ? 'top-[40px]' : 'top-[8px]'} z-[260] w-fit rounded-[4px] border border-diff-remove bg-diff-remove/10 p-2.5 text-xs text-diff-remove font-mono whitespace-pre-wrap wrap-break-word`}
            style={{ maxWidth: 'min(420px, calc(100% - 24px))' }}
          >
            {error}
          </div>
        )}

        {/* Sync status floats over the code without resizing it. The error
            banner lives at the top-right, so the capsule's position can never
            depend on whether the code is broken. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end">
          <SessionSyncStatus
            status={syncStatus}
            visible={!!showSyncStatus}
            className="ml-auto shrink-0 mr-3 mb-2"
          />
        </div>
      </div>

      {/* Footer — desktop playback control. On mobile transport lives next to
          App's code-pill toggle.

          The negative margins all serve one end — the bar's glass rim, not the
          bar's box, is what the eye takes for its edge, so the rim has to land
          on the panel's own outline rather than inside it. The bar is grown a
          pixel past the root on three sides and the root's clip takes that
          pixel back, cutting away the bar's own transparent border and leaving
          the rim flush against the panel edge. Hence the 2px-wider box with
          `-ml-px`, and the 1px-taller box with `-mb-px`; both are clips, not
          overhangs. Miss either one and the rim on that side sits a pixel in
          from the others, which reads as a rim of uneven width.

          `-mt-px` is the odd one out — nothing clips there. It pulls the bar's
          transparent top border onto the code layer's bottom border so the
          bar's ground paints over it, leaving the seam as one line — the rim's
          top stroke — rather than two, with the code layer's own rule hidden
          beneath it.

          The height is the plain 48px bar plus that one clipped pixel. Net
          contribution to the column is unchanged at 47px — 49 less the two
          negative margins — so the code layer keeps the height it had. */}
      {!isMobile && (
        <div
          ref={controlsLayerRef}
          data-testid="code-panel-controls-layer"
          className="code-panel-controls relative z-10 -mt-px -mb-px -ml-px flex h-[calc(3rem+1px)] w-[calc(100%+2px)] shrink-0 items-stretch rounded-b-region border bg-conversation-surface"
          style={{ borderColor: 'transparent', fontFamily: "'ABeeZee', monospace" }}
        >
          <ControlsLightField idPrefix="code-panel-metaball" />

          {/* Stands in for the particle galaxy while it is collapsed: its motes
              falling through the bar like snow, some of them burning orange on
              the beat while a piece plays, more of them the louder it sounds.
              Draws nothing under the ASCII animation, whose characters belong
              to its own pane rather than across the transport. */}
          <ControlBarParticles
            active={vizEnabled && vizAnimationEnabled && vizCollapsed}
            isPlaying={isPlaying}
            bpm={bpm}
            sampleSpectrum={strudelService.sampleAudioSpectrum}
            motionless={prefersReducedMotion}
            accentColor={accentColor}
          />

          <span
            data-testid="code-panel-controls-light-border"
            className="code-panel-controls-light-border"
            aria-hidden="true"
            style={{ borderTopColor: controlsOnly ? 'transparent' : undefined }}
          />

          {/* Playback position is anchored to the controls boundary, not CodeMirror's gutter. */}
          <div
            data-testid="code-panel-play-control"
            className="code-panel-transport relative z-10 flex items-center justify-center py-[6px]"
            style={{ marginLeft: 'var(--code-panel-play-button-offset)' }}
          >
            <ControlHoverButton
              onClick={handlePlayClick}
              data-onboarding-target="play"
              disabled={playKeyDisabled}
              className="control-button-surface flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-control-icon transition-colors hover:text-control-icon-hover disabled:cursor-not-allowed disabled:text-control-icon-disabled disabled:opacity-100"
              label={playKeyLabel}
              shortcutLabel={playKeyShortcut}
              hoverDelayMs={PLAY_KEY_TOOLTIP_DELAY_MS}
              aria-keyshortcuts={!playKeyDisabled && playKeyShortcut ? 'Space' : undefined}
              aria-busy={isStarting || undefined}
              aria-disabled={isStarting || undefined}
            >
              <PlaybackKeyGlyph isPlaying={isPlaying} isStarting={isStarting} size={16} />
            </ControlHoverButton>

            {/* Live update: re-evaluates the edited code into the pattern that
                is already running, so a change lands on the next cycle instead
                of costing a pause/replay.

                Present only while it would do something — a piece is sounding
                *and* the editor holds an edit that pattern hasn't heard. Both
                halves matter: stopped, there is nothing to swap into and
                starting is the play button's job; unedited, the swap would put
                back the pattern already playing. So this is a button that
                shows up when the edit does, rather than a permanently greyed
                one. It sits after play so its coming and going leaves the
                transport where it was and is absorbed by the progress bar. */}
            {canUpdate && (
              <div
                onMouseEnter={(event) => setUpdateHoverAnchor(anchorAbove(event.currentTarget))}
                onMouseLeave={() => setUpdateHoverAnchor(null)}
                onFocusCapture={(event) => setUpdateHoverAnchor(anchorAbove(event.currentTarget))}
                onBlurCapture={() => setUpdateHoverAnchor(null)}
                className="code-panel-update-enter flex items-center"
              >
                <button
                  type="button"
                  onClick={onUpdate}
                  className="control-button-surface flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-control-icon transition-colors hover:text-control-icon-hover"
                  aria-label={t('updatePattern')}
                >
                  <UpdateIcon size={16} />
                </button>
                <ControlHoverLabel
                  anchor={updateHoverAnchor}
                  label={t('updatePattern')}
                  testId="code-panel-update-hover-label"
                />
              </div>
            )}
          </div>
          {/* Not remounted per script: a swap lands on the next cycle boundary
              with the transport still running, so the playhead carries over
              rather than snapping to zero under sound that never restarted.
              The rewind cases — stop, and an edit that resets a paused piece —
              come through `isPlaying`/`isPaused` instead. */}
          <PlaybackProgress
            timeline={timeline}
            isPlaying={isPlaying}
            isPaused={isPaused}
            accentColor={accentColor}
            getPlaybackPosition={getPlaybackPosition}
            seekPlayback={seekPlayback}
            compact={foldStage >= 3}
            hideTime={foldStage >= 4}
          />

          <div
            data-testid="code-panel-right-actions"
            data-fold-stage={foldStage}
            className="code-panel-right-actions relative z-10 ml-auto flex shrink-0 items-center"
          >
            {/* The grounds of loop/once, volume and the capsule, drawn as one
                goo field: blurred and thresholded together, a disc sliding
                into the capsule necks out to meet it and is swallowed, rather
                than one shape crossing another. The buttons above carry only
                glyphs. Standing apart (20px gaps) the blur never bridges. */}
            <svg aria-hidden="true" width="0" height="0" className="absolute">
              <filter id={gooFilterId} x="-10%" y="-50%" width="120%" height="200%">
                <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
                <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9" result="goo" />
                <feComposite in="SourceGraphic" in2="goo" operator="atop" />
              </filter>
            </svg>
            <div
              aria-hidden="true"
              data-testid="code-panel-goo-field"
              className="pointer-events-none absolute inset-y-0 left-0"
              style={{ right: 'var(--code-panel-actions-to-edge-gap)', filter: `url(#${gooFilterId})` }}
            >
              <span
                className="code-panel-fold-motion control-button-surface absolute top-1/2 h-8 w-8 -translate-y-1/2 rounded-full"
                style={{ right: modeDiscRight }}
              />
              <span
                className="code-panel-fold-motion control-button-surface absolute top-1/2 h-8 w-8 -translate-y-1/2 rounded-full"
                style={{ right: volumeDiscRight }}
              />
              <span
                data-testid="code-panel-capsule-ground"
                className="code-panel-fold-motion control-button-surface absolute top-1/2 right-0 h-8 -translate-y-1/2"
                style={{ width: mergedCapsuleKeys * 36 + 4, clipPath: capsuleClipPath(mergedCapsuleKeys) }}
              />
            </div>

            {/* Left of volume: a setting for how the piece plays, not a key
                that acts now like play and update. */}
            <span className="code-panel-fold-motion relative flex" style={{ marginRight: modeMargin }}>
              <PlaybackModeButton mode={playbackMode} onToggle={onTogglePlaybackMode} folded={modeFolded} />
            </span>

            <span className="code-panel-fold-motion relative flex" style={{ marginRight: volumeMargin }}>
              {volumeButton}
            </span>

            {/* Two buttons instead of three when the studio animation is off:
                the capsule loses exactly the toggle's 32px plus the 4px gap
                that `justify-between` held either side of it, so the pair
                keeps the spacing the trio had rather than drifting apart.
                Narrowing it also carries the volume button — and with it the
                popover, which is measured off the button — 36px to the right,
                since the group is anchored to the bar's right edge. */}
            <div
              data-testid="code-panel-share-export-capsule"
              className="relative flex h-8 items-center justify-between px-1"
              style={{ width: baseCapsuleWidth }}
            >
              <ShareButton
                session={session}
                code={code}
                messages={messages}
                disabled={!session || !hasPlayableCode || exportState.status === 'exporting'}
                variant="icon"
              />

              <div
                className="flex h-8 w-8 items-center justify-center"
                onMouseEnter={(event) => setExportHoverAnchor(anchorAbove(event.currentTarget))}
                onMouseLeave={() => setExportHoverAnchor(null)}
                onFocusCapture={(event) => setExportHoverAnchor(anchorAbove(event.currentTarget))}
                onBlurCapture={() => setExportHoverAnchor(null)}
              >
                <button
                  ref={exportButtonRef}
                  type="button"
                  onClick={() => {
                    setExportHoverAnchor(null);
                    setExportOpen((open) => !open);
                  }}
                  disabled={actionDisabled}
                  className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:text-text-muted disabled:opacity-100 ${
                    exportOpen ? 'text-brand-accent' : 'text-icon-idle hover:text-text-primary'
                  }`}
                  aria-label={t('download')}
                  aria-expanded={exportOpen}
                >
                  <DownloadIcon size={18} />
                </button>
                <ControlHoverLabel
                  anchor={exportOpen ? null : exportHoverAnchor}
                  label={t('download')}
                  testId="code-panel-export-hover-label"
                />
              </div>

              {vizEnabled && (
                <div
                  className="flex h-8 w-8 items-center justify-center"
                  onMouseEnter={(event) => setVizHoverAnchor(anchorAbove(event.currentTarget))}
                  onMouseLeave={() => setVizHoverAnchor(null)}
                  onFocusCapture={(event) => setVizHoverAnchor(anchorAbove(event.currentTarget))}
                  onBlurCapture={() => setVizHoverAnchor(null)}
                >
                  <button
                    type="button"
                    onClick={onToggleViz}
                    className="flex h-8 w-8 cursor-pointer items-center justify-center text-icon-idle transition-colors hover:text-text-primary"
                    aria-label={vizCollapsed ? t('expandViz') : t('collapseViz')}
                    aria-pressed={vizCollapsed}
                  >
                    {vizCollapsed ? <MaximizeIcon size={16} /> : <MinimizeIcon size={16} />}
                  </button>
                  <ControlHoverLabel
                    anchor={vizHoverAnchor}
                    label={vizCollapsed ? t('expandViz') : t('collapseViz')}
                    testId="code-panel-viz-toggle-hover-label"
                  />
                </div>
              )}

              <ExportPopover
                open={exportOpen}
                onClose={() => setExportOpen(false)}
                exportState={exportState}
                onResetState={onResetExportState}
                onExport={handleExport}
                onCancelExport={cancelExport}
                code={code}
                sessionTitle={session?.title}
                messages={messages}
                onGenerateTitle={onGenerateTitle}
                bpm={bpm}
                placement="above"
                anchorElement={exportButtonRef.current}
              />
            </div>
          </div>
        </div>
      )}

      {/* Footer — mobile playback control, inside the code window App floats
          over the conversation. The transport, the timeline, and the one key
          that changes the window itself: the ways of taking the piece away with
          you are hung above the window by App, where there is room for them,
          and everything the desktop bar carries that a finger cannot reach is
          gone — no hover labels (nothing to hover with), no volume popover (the
          phone has its own volume keys).

          The ground is not the desktop bar's. That bar is glass: a translucent
          fill over a backdrop blur, grain on top of it and six lit blobs
          drifting behind, all of which describe a strip standing above the page
          it lets through. A phone has no page under this bar — the window is
          opaque from the editor's top edge to here — so there was nothing for
          the glass to be glass over, and what the lights actually did was cover
          the one strip of the window that has to stay legible at a thumb's
          distance. It is a flat fill of its own colour instead, one step off
          the editor it closes, which is the whole of what this bar needs to
          say. `.code-panel-mobile-controls` carries it, and is later in the
          stylesheet than `.code-panel-controls` so it wins both that and the
          spacing variables the shared progress layout reads.

          No rim and no border, and so none of the desktop bar's negative
          margins either — those exist only to clip a transparent border away so
          the glass rim can land flush on the panel's outline, and there is
          neither here. 47px is stated outright, which is what the desktop box
          nets out to, so dropping the borders leaves the bar exactly as tall as
          it was. */}
      {isMobile && (
        <div
          data-testid="code-panel-mobile-controls"
          className={`code-panel-controls code-panel-mobile-controls relative z-10 flex h-[47px] w-full shrink-0 items-center rounded-b-region pl-3 ${
            vizEnabled ? 'pr-2' : 'pr-4'
          }`}
          style={{ fontFamily: "'ABeeZee', monospace" }}
        >
          {/* Both transport keys are plain discs — a fill, no ring — wearing
              the desktop bar's own `control-button-surface`, so a cap on this
              bar is literally the same colour as a cap on that one: near-black
              in the dark room, pale grey on paper.

              Neither takes `--color-control-icon`, and that is not incidental:
              the token is near-white on the light theme (#F6F6FB) because every
              desktop control wearing it stands on that black cap. Worn without
              a cap underneath it lands white-on-white and the button
              disappears. These carry the caps instead and take their glyph from
              the action ramp, which reads in both themes.

              `relative z-10` on the cluster, as on the progress layout beside
              it. Nothing is painted under them on this bar any more, but the
              layers are the shared `.code-panel-controls` scale and the desktop
              bar does put scenery at 0 and 1, so the controls stay where that
              scale puts them rather than drifting apart by platform. */}
          {/* Raised over the timeline while the guide points here, so the
              play key's widened reach wins the few pixels it shares with the
              seek track's start. */}
          <div className={`relative ${guidePlay ? 'z-20' : 'z-10'} flex shrink-0 items-center`}>
            <ControlHoverButton
              onClick={handlePlayClick}
              data-onboarding-target="play"
              disabled={playKeyDisabled}
              className={`control-button-surface flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed ${
                playKeyDisabled ? 'text-text-muted' : 'text-action-fill'
              }${guidePlay ? " relative before:absolute before:-inset-2 before:content-['']" : ''}`}
              label={playKeyLabel}
              shortcutLabel={playKeyShortcut}
              hoverDelayMs={PLAY_KEY_TOOLTIP_DELAY_MS}
              aria-keyshortcuts={!playKeyDisabled && playKeyShortcut ? 'Space' : undefined}
              aria-busy={isStarting || undefined}
              aria-disabled={isStarting || undefined}
            >
              <PlaybackKeyGlyph isPlaying={isPlaying} isStarting={isStarting} size={13} />
            </ControlHoverButton>

            {!guidePlay && (
              <PlaybackModeButton mode={playbackMode} onToggle={onTogglePlaybackMode} mobile />
            )}

            {/* Same condition as the desktop bar: a piece is sounding and the
                editor holds an edit it hasn't heard. The pair reads as one
                cluster — same disc, same size — with play the lit one and this
                the quieter answer beside it. It arrives mid-playback the moment
                an edit outruns the sound, so it fades in over its own width
                rather than appearing whole in a bar that is otherwise still. */}
            {canUpdate && (
              <div className="code-panel-update-enter ml-2 flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={onUpdate}
                  className="control-button-surface flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-text-secondary transition-colors"
                  aria-label={t('updatePattern')}
                >
                  <UpdateIcon size={13} />
                </button>
              </div>
            )}
          </div>

          <PlaybackProgress
            timeline={timeline}
            isPlaying={isPlaying}
            isPaused={isPaused}
            accentColor={accentColor}
            getPlaybackPosition={getPlaybackPosition}
            seekPlayback={seekPlayback}
            locked={Boolean(guidePlay)}
          />

          {/* The window's own key, not the transport's: it puts the editor over
              the whole window and takes the animation out, which is the desktop
              toggle's act on a layout where the two panes are stacked the same
              way. It shares that toggle's state and labels, and deliberately
              not its shape — the two keys to its left are discs because they
              act on the sound, and a third disc beside them would read as a
              third transport key. A bare glyph at the far end says it belongs
              to the frame instead.

              The glyph runs the other way round from the desktop bar's, and
              that is not a slip. Up there the key sits in a row of actions
              beside share and download, and what it reports on is the pane it
              opens and shuts: collapsed, it offers to bring the animation back,
              so it shows the outward arrows. Down here it is the only thing on
              the window that changes the window, and what a thumb reaching for
              it is after is the editor — so the arrows describe what happens to
              the code. With the animation up, pressing this expands the editor
              over it: outward. With the animation gone, pressing it gives the
              height back: inward. The labels still name the pane, which is what
              actually moves, and the two are the same act said from the two
              ends of it.

              `relative z-10` for the same reason the transport carries it —
              the shared bar's layer scale keeps its controls above a 0 and a 1
              this bar no longer paints. */}
          {vizEnabled && (
            <button
              type="button"
              onClick={onToggleViz}
              data-testid="code-panel-mobile-viz-toggle"
              className="relative z-10 ml-2.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center text-text-secondary transition-colors"
              aria-label={vizCollapsed ? t('expandViz') : t('collapseViz')}
              aria-pressed={vizCollapsed}
            >
              {vizCollapsed ? <MinimizeIcon size={15} /> : <MaximizeIcon size={15} />}
            </button>
          )}
        </div>
      )}

      {volumeOpen && volumeAnchor && typeof document !== 'undefined' && createPortal(
        <div
          ref={volumePopoverRef}
          data-testid="code-panel-volume-popover"
          className="fixed z-50 flex w-[44px] flex-col items-center gap-1 rounded-[6px] border border-border bg-popover-surface px-2 py-2 shadow-menu-overlay"
          onMouseEnter={clearVolumeCloseTimer}
          onMouseLeave={scheduleVolumeClose}
          onFocusCapture={clearVolumeCloseTimer}
          onBlurCapture={scheduleVolumeClose}
          style={{
            ...volumeAnchor,
            fontFamily: "'ABeeZee', monospace",
          }}
        >
          <span className="text-[10px] tabular-nums text-text-primary">{Math.round(volume * 100)}%</span>
          <input
            data-testid="code-panel-volume-slider"
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(volume * 100)}
            onChange={(event) => {
              const nextVolume = Number(event.target.value) / 100;
              setMasterVolume(nextVolume);
            }}
            aria-label={t('volume')}
            aria-orientation="vertical"
            className="code-panel-volume-slider h-20 w-4 cursor-pointer"
            style={{
              writingMode: 'vertical-lr',
              direction: 'rtl',
              '--volume-progress': `${Math.round(volume * 100)}%`,
              // Falls back to `#D9542B` via the rule's own `var(..., #D9542B)`
              // default when unset — same accent, same fallback, as the
              // playback progress bar right below this control.
              ...(accentColor ? { '--volume-slider-fill': accentColor } : {}),
            } as React.CSSProperties}
          />
        </div>,
        document.body,
      )}
    </div>
  );
}
