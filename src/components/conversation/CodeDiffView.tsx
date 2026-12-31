import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { CodeRevision } from '../../hooks/useSessions';
import { buildCodeDiff, type DiffRow } from '../../lib/code-diff';
import { t } from '../../lib/i18n';
import { turnStatus } from '../../lib/turn-status';
import { useIsMobile } from '../../hooks/useIsMobile';
import { CheckIcon, ChevronRightIcon, CopyIcon, DownloadIcon, PlayOutlineIcon, PlayStartingMark, StopIcon } from '../icons';

interface CodeDiffViewProps {
  messageId: string;
  revision: CodeRevision;
  expanded: boolean;
  onToggle: () => void;
  /** Whether the take this widget reports is the one currently sounding. */
  playing?: boolean;
  /**
   * Sound this take, where the surface has somewhere to press for it.
   *
   * The key is drawn only when this is given, and both layouts now give it. It
   * was a phone's affordance first — there the code is folded behind one key in
   * the corner, so the widget naming a take was the only place to hear it — but
   * the desktop's transport plays whatever the editor is holding, which is the
   * latest take and not this one. A version named in the reading is a version
   * you should be able to press, wherever you are reading it.
   */
  onPlay?: () => void;
  onStop?: () => void;
  /** Open the compact download popover for this revision's exact code. */
  onDownload?: (anchor: HTMLElement) => void;
  downloadOpen?: boolean;
  downloadDisabled?: boolean;
  /**
   * Play was pressed here and the take's opening is still loading: the key
   * turns into the code window's spinner until the transport starts.
   */
  starting?: boolean;
  /**
   * `draft` is the segment at the tail of the reading that reports the typist's
   * own edit rather than a turn's. It is still moving, and nothing generated
   * it, so it names itself differently and has no playback result to report.
   */
  variant?: 'turn' | 'draft';
  animateOnMount?: boolean;
  /**
   * The first-run guide is pointing at this widget on a phone: its play key
   * reaches a thumb's 44px — round the key, without the widget changing size,
   * so the reading does not move when the guide arrives or leaves — and play
   * waits for the guide's sounds (`playDisabled`).
   * While the guide is timing a listen, stop is held too (`stopDisabled`): the
   * take plays its 5 seconds through and the guide stops it at the end.
   */
  guided?: { playDisabled: boolean; stopDisabled: boolean };
}

function counterpartFor(rows: DiffRow[], index: number): string | undefined {
  const row = rows[index];
  if (row.kind !== 'add' && row.kind !== 'remove') return undefined;
  let start = index;
  while (start > 0 && (rows[start - 1].kind === 'add' || rows[start - 1].kind === 'remove')) start--;
  let end = index + 1;
  while (end < rows.length && (rows[end].kind === 'add' || rows[end].kind === 'remove')) end++;
  const block = rows.slice(start, end);
  const sameKindBefore = block
    .slice(0, index - start)
    .filter((candidate) => candidate.kind === row.kind).length;
  const otherKind = row.kind === 'add' ? 'remove' : 'add';
  const counterpart = block.filter((candidate) => candidate.kind === otherKind)[sameKindBefore];
  return counterpart && counterpart.kind !== 'skip' ? counterpart.text : undefined;
}

function highlightedText(text: string, counterpart: string | undefined, kind: 'add' | 'remove'): ReactNode {
  if (counterpart == null) return text;
  let prefix = 0;
  while (prefix < text.length && prefix < counterpart.length && text[prefix] === counterpart[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < text.length - prefix &&
    suffix < counterpart.length - prefix &&
    text[text.length - 1 - suffix] === counterpart[counterpart.length - 1 - suffix]
  ) suffix++;
  const changedEnd = suffix === 0 ? text.length : text.length - suffix;
  const changed = text.slice(prefix, changedEnd);
  if (!changed) return text;
  return (
    <>
      {text.slice(0, prefix)}
      <span className={kind === 'add' ? 'bg-diff-add/20' : 'bg-diff-remove/20'}>{changed}</span>
      {text.slice(changedEnd)}
    </>
  );
}

export function CodeDiffView({
  messageId,
  revision,
  expanded,
  onToggle,
  playing = false,
  onPlay,
  onStop,
  onDownload,
  downloadOpen = false,
  downloadDisabled = false,
  starting = false,
  variant = 'turn',
  animateOnMount = true,
  guided,
}: CodeDiffViewProps) {
  const [copied, setCopied] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const diff = useMemo(
    () => buildCodeDiff(revision.beforeCode, revision.afterCode),
    [revision.beforeCode, revision.afterCode],
  );

  const isMobile = useIsMobile();
  // On a phone the bar's text is set four sizes under the reading (text-base),
  // its marks two under, and its keys grow to match; on a desktop it stays the
  // small caption it has always been.
  const bar = isMobile
    ? { text: 'text-[12px]', pad: 'px-2.5 py-2', gap: 'gap-1.5', play: 'w-9', mark: 14, stop: 13, chevron: 14 }
    : { text: 'text-[11px]', pad: 'px-2 py-1.5', gap: 'gap-1.5', play: 'w-7', mark: 13, stop: 12, chevron: 14 };

  /* The fill has moved off the outer box and onto the keys inside it, so that
     the hairline between them shows the reading through rather than more of
     the same plate. The box keeps the rounding and the clip, which is what
     turns the pair into one shape: the left key's outer corners and the right
     key's are cut by this radius, and the seam between them is the only
     straight edge either of them has. Same object as the widget on the
     Favorites page's reading (`ArchiveCodeChip`), built the other way up —
     there two keys are given a shared radius, here one shape is split. */
  return (
    <div
      data-code-diff={messageId}
      data-code-diff-variant={variant}
      data-code-diff-sounding={playing || undefined}
      /* `mt-4` sets the widget off the paragraph it hangs under inside a reply.
         The draft variant hangs under nothing — it is a block of the reading in
         its own right — so it drops the margin and takes its distance from the
         reply above it the way every other block does.

         Guided, the box does not clip: the play key's reach runs past the bar,
         and a clip would cut the reach off with it. Each key rounds its own
         outer corners already (`.conversation-code-bar-part`), and the opened
         changes below round theirs, so nothing square shows.

         `overflow-clip`, not `overflow-hidden`: a hidden box is a scroll
         container of its own, and the bar below could only stick inside it —
         which is to say never. A clip trims the same corners without one. */
      className={`conversation-code-bar -ml-1 ${guided ? '' : 'overflow-clip '}rounded-md${animateOnMount ? ' animate-fade-in' : ''}${
        variant === 'draft' ? '' : ' mt-4'
      }${playing ? ' conversation-code-bar--sounding' : ''}`}
    >
      {/* Opened out, the bar sticks to the top of the stream the way the
          reasoning header does, so a long set of changes can be closed from
          wherever it has been read to. It is filled with the stream's own
          surface — at rest that is what the seam between the keys showed
          anyway — and its cap covers the scrollport's top inset above it.
          Guided, the box is not clipped and the cap would lie over the reply
          above, so the guide's widget goes without one. */}
      <div
        ref={barRef}
        className={`sticky top-0 z-10 flex w-full scroll-mt-[var(--spacing-conversation-top-inset)] items-stretch gap-0.5 bg-conversation-surface ${bar.text} text-text-primary${
          guided ? '' : ' before:absolute before:inset-x-0 before:bottom-full before:h-[var(--spacing-conversation-top-inset)] before:bg-conversation-surface'
        }`}
      >
        <div className="conversation-code-bar-part flex min-w-0 flex-1 items-stretch bg-settings-surface">
          <button
            type="button"
            data-code-diff-toggle={messageId}
            aria-expanded={expanded}
            onClick={() => {
              onToggle();
              // Closed from where it was stuck, the bar would be left far above
              // the view; bring it back to the inset it stuck at.
              if (expanded) requestAnimationFrame(() => barRef.current?.scrollIntoView({ block: 'nearest' }));
            }}
            className={`flex min-w-0 flex-1 items-center ${bar.gap} ${bar.pad} text-left transition-colors hover:bg-surface-hover hover:text-text-primary`}
          >
            <ChevronRightIcon
              size={bar.chevron}
              className={`shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
            />
            <span>{variant === 'draft' ? t('yourEdits') : t('viewChanges')}</span>
            <span data-code-diff-counts className={`ml-1.5 inline-flex items-baseline gap-0.5 opacity-70 ${isMobile ? 'text-[11px]' : 'text-[10px]'}`}>
              <span className="text-diff-add">+{diff.additions}</span>
              <span className="text-diff-remove">−{diff.deletions}</span>
            </span>
            {variant === 'turn' && revision.playbackStatus === 'failed' && (
              <span data-code-diff-playback-failed className="ml-1 truncate text-amber-300/70">{turnStatus('revisionPlaybackFailed')}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(revision.afterCode).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              });
            }}
            className={`${bar.pad} transition-colors hover:bg-surface-hover hover:text-text-primary`}
            title={t('copyCode')}
            aria-label={t('copyCode')}
          >
            {copied ? <CheckIcon size={bar.mark} /> : <CopyIcon size={bar.mark} />}
          </button>
        </div>
        {onDownload && !guided && (
          <button
            type="button"
            data-code-diff-download={messageId}
            aria-label={t('download')}
            aria-expanded={downloadOpen}
            title={t('download')}
            disabled={downloadDisabled}
            onClick={(event) => onDownload(event.currentTarget)}
            className={`conversation-code-bar-part grid ${bar.play} shrink-0 cursor-pointer place-items-center transition-colors disabled:cursor-not-allowed disabled:text-text-muted ${
              downloadOpen
                ? 'bg-surface-selected text-brand-accent'
                : 'bg-settings-surface hover:bg-surface-hover hover:text-text-primary'
            }`}
          >
            <DownloadIcon size={bar.mark} />
          </button>
        )}
        {onPlay && (
          <button
            type="button"
            data-code-diff-play={messageId}
            aria-label={playing ? t('stop') : starting ? t('playStarting') : t('play')}
            aria-busy={starting || undefined}
            onClick={playing ? onStop : onPlay}
            disabled={playing ? guided?.stopDisabled : starting || guided?.playDisabled}
            /* A width of its own and no height of its own: it takes the line
               beside it, so the two keys stop at the same edge however the
               reading is set, and it stays the height of that line when the
               changes are opened out underneath. */
            /* The guide's reach runs 8px past the key above, below and to the
               right, and 4px into the gap on the left — short of the copy key. */
            className={`conversation-code-bar-part grid ${bar.play} shrink-0 place-items-center bg-settings-surface transition-colors hover:bg-surface-hover hover:text-text-primary disabled:cursor-not-allowed disabled:text-text-muted${
              guided ? " relative before:absolute before:-inset-y-2 before:-right-2 before:-left-1 before:content-['']" : ''
            }`}
          >
            {playing
              ? <StopIcon size={bar.stop} />
              : starting ? <PlayStartingMark size={bar.mark - 2} /> : <PlayOutlineIcon size={bar.mark} />}
          </button>
        )}
      </div>

      {expanded && (
        <div className={`border-t border-border bg-auth-field py-1 animate-fade-in${guided ? ' overflow-hidden rounded-b-md' : ''}`}>
          {diff.groups.length === 0 && (
            <div data-code-diff-empty className="px-3 py-3 text-[11px] text-text-muted">{t('noCodeChanges')}</div>
          )}
          {diff.groups.map((group) => (
            <section key={group.key} data-diff-group={group.name} className="py-1.5 first:pt-0 last:pb-0">
              <div className="sticky top-0 z-[1] flex items-center gap-2 border-y border-border bg-settings-surface px-2.5 py-1 font-mono text-[10px] tracking-[0.16em] text-text-muted">
                <span>{group.name.toUpperCase()}</span>
                <span className="tracking-normal text-diff-add/60">+{group.additions}</span>
                <span className="tracking-normal text-diff-remove/60">−{group.deletions}</span>
              </div>
              <div className="overflow-x-auto py-1 font-mono text-[11px] leading-[1.65]">
                {/* w-max makes every row span the widest line, so row tints
                    keep painting when the block is scrolled horizontally. */}
                <div className="w-max min-w-full">
                {group.rows.map((row, index) => {
                  if (row.kind === 'skip') {
                    return (
                      <div key={`skip-${index}`} className="grid grid-cols-[2.25rem_2.25rem_1.25rem_minmax(max-content,1fr)] text-text-muted/60">
                        <span /><span /><span className="text-center">···</span>
                        <span className="px-1.5 italic">{t('unchangedLines').replace('{count}', String(row.count))}</span>
                      </div>
                    );
                  }
                  const tone = row.kind === 'add'
                    ? 'bg-diff-add/[0.075] text-text-secondary'
                    : row.kind === 'remove'
                      ? 'bg-diff-remove/[0.075] text-text-secondary'
                      : 'text-text-muted';
                  const sign = row.kind === 'add' ? '+' : row.kind === 'remove' ? '−' : ' ';
                  const counterpart = counterpartFor(group.rows, index);
                  return (
                    <div
                      key={`${row.kind}-${index}`}
                      data-diff-kind={row.kind}
                      className={`grid min-w-full grid-cols-[2.25rem_2.25rem_1.25rem_minmax(max-content,1fr)] ${tone}`}
                    >
                      <span className="select-none border-r border-border pr-1.5 text-right text-text-muted/60">{row.oldLine ?? ''}</span>
                      <span className="select-none border-r border-border pr-1.5 text-right text-text-muted/60">{row.newLine ?? ''}</span>
                      <span className="select-none text-center">{sign}</span>
                      <code className="whitespace-pre pr-3">
                        {row.kind === 'add' || row.kind === 'remove'
                          ? highlightedText(row.text, counterpart, row.kind)
                          : row.text}
                      </code>
                    </div>
                  );
                })}
                </div>
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
