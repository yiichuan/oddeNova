import { CircleCheck, Cog, Ear, FileCheck, FileMusic, FilePenLine, Glasses, Globe, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ToolImageViewer, ToolThumbnailList, ToolThumbnails } from './ToolImages';
import type { RouterProgress } from '../../agent/progress';
import { musicCommentary, readableMusicDetail } from '../../lib/codex-progress';
import { zh } from '../../lib/i18n';
import { turnStatus } from '../../lib/turn-status';
import { ChevronRightIcon } from '../icons';
import { handleExternalLinkClick } from '../../lib/open-external';
import { MusicText } from './music-text';
import { musicGroups, type MusicSection, routerStrategySeconds, type RouterProcess } from './router-progress-display';

const icons = {
  image: Glasses,
  score: FileMusic,
  humming: Ear,
  search: Search,
  web: Globe,
  write: FilePenLine,
  validate: FileCheck,
  commit: CircleCheck,
  generic: Cog,
};

type ToolIconName = keyof typeof icons;

const knownToolIcons = new Map<string, ToolIconName>([
  ['inspect images', 'image'],
  ['inspect score versions', 'score'],
  ['read the piece', 'score'],
  ['transcribe humming', 'humming'],
  ['analyzeHummingWaveform', 'humming'],
  ['search the web', 'web'],
  ['read a score page', 'web'],
  ['read a web page', 'web'],
  ['readImage', 'image'],
  ['readHumming', 'humming'],
  ['searchSamples', 'search'],
  ['strudelDocs', 'search'],
  ['styleGuide', 'search'],
  ['setCode', 'write'],
  ['editCode', 'write'],
  ['writeScore', 'write'],
  ['nova-edit', 'write'],
  ['nova-score', 'score'],
  ['nova-inspect', 'score'],
  ['nova-render', 'humming'],
  ['nova-listen', 'humming'],
  ['nova-analyze', 'humming'],
  ['nova-validate', 'validate'],
  ['validate', 'validate'],
  ['validate final draft', 'validate'],
  ['commit', 'commit'],
]);

// Older conversations may only have the user-facing tool title.
const legacyToolIcons: [RegExp, ToolIconName][] = [
  [/图片|参考图|图像|\bimages?\b/i, 'image'],
  [/哼唱|波形|读谱|\b(?:humming|waveform)\b/i, 'humming'],
  [/联网|\bweb\b/i, 'web'],
  [/(?:查找|搜索|检索).*(?:音色|采样)|\bsearch\b.*\b(?:samples?|sounds?)\b/i, 'search'],
  [/(?:读取|查看).*(?:作品|乐谱|编曲)|\bread(?:ing)?\b.*\b(?:score|arrangement)\b/i, 'score'],
  [/校验|验证|\bvalidat\w*\b|\b(?:check|test\w*)\b.*\b(?:syntax|code|draft)\b/i, 'validate'],
  [/提交|\bcommit\w*\b/i, 'commit'],
  [/(?:写入|编写|生成).*(?:代码|草稿)|\bwrit\w*\b.*\b(?:code|draft)\b/i, 'write'],
];

function ToolIcon({ entry }: { entry: RouterProgress }) {
  const name = entry.toolAction !== undefined
    ? knownToolIcons.get(entry.toolAction)
    : legacyToolIcons.find(([pattern]) => pattern.test(entry.title))?.[1];
  const Icon = icons[name ?? 'generic'];
  return <Icon aria-hidden size={14} className="shrink-0" />;
}

/** The pages a web search drew on; each opens in a new tab. */
function SourceLinks({ sources }: { sources: NonNullable<RouterProgress['sources']> }) {
  return (
    <ul data-router-tool-sources className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-text-secondary/70">
      {sources.map(({ title, url }) => (
        <li key={url} className="min-w-0 max-w-full">
          <a href={url} target="_blank" rel="noopener noreferrer" title={url} onClick={handleExternalLinkClick}
            className="block truncate underline decoration-border underline-offset-2 hover:text-text-primary">
            {title}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Disclosure({ kind, label, live = false, children }: {
  kind: string;
  label: string;
  live?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={live} className="peer group/router min-w-0 px-2 text-sm text-text-secondary [@media(max-width:460px)]:text-base"
      data-router-progress={kind} data-live-router-progress={live ? kind : undefined}>
      <summary
        className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded py-0.5 hover:text-text-primary [&::-webkit-details-marker]:hidden"
        onClick={live ? event => event.preventDefault() : undefined}
      >
        <span className="font-bold text-text-primary">{label}</span>
        <ChevronRightIcon size={14} className="shrink-0 transition-transform group-open/router:rotate-90" />
      </summary>
      {children}
    </details>
  );
}

const bodyClass = 'whitespace-pre-wrap break-words text-sm leading-relaxed [@media(max-width:460px)]:text-base';
const quoteClass = 'border-l border-border/60 pl-3';
const detailClass = `mt-1.5 py-1 text-text-secondary ${bodyClass} ${quoteClass}`;
const primaryTextClass = `${bodyClass} px-2 text-text-primary`;

function ProgressSummary({ text }: { text: string }) {
  return text ? (
    <p data-router-progress-summary className={`mt-1 ${primaryTextClass}`}>
      <MusicText text={text} />
    </p>
  ) : null;
}

function ProgressList({ kind, label, entries, replyLanguage }: {
  kind: string; label: string; entries: RouterProgress[]; replyLanguage?: string | null;
}) {
  const disclosure = (
    <Disclosure kind={kind} label={label}>
      <ul className={`${detailClass} space-y-2`}>
        {entries.map((entry, index) => {
          const tool = entry.kind === 'tool';
          const music = tool && entry.toolAction?.startsWith('nova-');
          const detail = readableMusicDetail(entry.toolAction, entry.detail ?? '');
          // Older sessions stored separate titles for repeat measurements.
          const title = entry.toolAction === 'nova-render'
            ? entry.title.replace(/^重新检查音频$/, '检查音频').replace(/^Rechecked audio$/, 'Checked audio')
            : entry.title;
          return <li key={index} data-router-tool-action={entry.toolAction}>
            <div className={tool ? 'flex items-center gap-1.5' : undefined}>
              {tool && <ToolIcon entry={entry} />}
              <MusicText text={title} />
            </div>
            {music && entry.summary && !detail.includes(entry.summary) && <div><MusicText text={entry.summary} /></div>}
            {music && entry.application && <div><MusicText text={entry.application} /></div>}
            {(!tool || music) && detail && <div><MusicText text={detail} /></div>}
          </li>;
        })}
      </ul>
    </Disclosure>
  );
  if (kind === 'completion') return disclosure;
  const eastAsian = replyLanguage ? ['zh', 'ja'].includes(replyLanguage.split('-')[0]) : zh;
  const summaries = [...new Set(entries.filter(entry => entry.kind === 'operation').map(entry => entry.summary || entry.title))]
    .map(text => /[.!?。！？]$/.test(text) ? text : text + (eastAsian ? '。' : '.'));
  return <div>{disclosure}<ProgressSummary text={summaries.join(eastAsian ? '' : ' ')} /></div>;
}

export function MusicGroup({ kind, entries, live = false, formatDuration, replyLanguage }: {
  replyLanguage?: string | null; kind: MusicSection; entries: RouterProgress[]; live?: boolean; formatDuration?: (seconds: number) => string;
}) {
  const last = entries.at(-1);
  if (!last) return null;
  if (kind === 'strategy') {
    const seconds = routerStrategySeconds(last);
    const detail = entries.map(e => e.detail).filter(Boolean).join('\n\n');
    return <RouterProgressView replyLanguage={replyLanguage} entry={{ ...last, detail, summary: last.summary || (entries.length > 1 ? last.detail : undefined) }} live={live}
      durationLabel={seconds === undefined ? undefined : formatDuration?.(seconds)} />;
  }
  if (kind !== 'review') return <ProgressList replyLanguage={replyLanguage} kind={kind} entries={entries}
    label={turnStatus(kind === 'completion' ? 'routerCompletion' : 'routerArrangement', replyLanguage)} />;
  const label = turnStatus('routerReview', replyLanguage);
  const feedback = entries.findLast(e => e.toolAction === 'nova-review-feedback');
  const summary = feedback?.summary || feedback?.detail || '';
  return <div data-music-group={kind}>
    <Disclosure kind={kind} label={label} live={live}>
      <div className={`${detailClass} space-y-3`}>
        {entries.map((entry, i) => {
          if (entry.kind === 'plan') return <p key={i}><MusicText text={musicCommentary(entry.title)} /></p>;
          const clip = entry.toolAction === 'nova-review-clip';
          if (entry.toolAction === 'nova-review-diff') return (
            <details key={i}>
              <summary className="cursor-pointer">{entry.title}</summary>
              <div className="mt-1 font-mono text-xs">{entry.detail}</div>
            </details>
          );
          return <div key={i}>
            <div className="flex items-center gap-1.5">
              {clip && <Ear size={14} className="shrink-0" />}
              <MusicText text={entry.title} />
            </div>
            {entry.application && <div><MusicText text={entry.application} /></div>}
            {entry.detail && <div><MusicText text={entry.detail} /></div>}
          </div>;
        })}
      </div>
    </Disclosure>
    {!live && <div className="peer-open:hidden"><ProgressSummary text={summary} /></div>}
  </div>;
}

export default function RouterProgressView({ entry, live = false, durationLabel, replyLanguage }: {
  replyLanguage?: string | null;
  entry: RouterProgress;
  live?: boolean;
  durationLabel?: string;
}) {
  if (entry.kind === 'plan') {
    const title = musicCommentary(entry.title);
    if (!title) return null;
    entry = { ...entry, title };
  }
  const plain = entry.kind === 'plan' || entry.kind === 'operation';
  const strategy = entry.kind === 'strategy';
  const label = strategy ? [turnStatus('reasoningTitle', replyLanguage), durationLabel].filter(Boolean).join(' · ') : entry.title;
  const detail = readableMusicDetail(entry.toolAction, entry.detail ?? '');
  const toolText = entry.kind === 'tool' ? [detail, entry.application].filter(Boolean).join(' ') : '';
  if (plain) {
    return (
      <p data-router-progress={entry.kind} data-live-router-progress={live || undefined}
        className={primaryTextClass}>
        <MusicText text={entry.kind === 'operation' ? entry.detail ?? entry.title : entry.title} />
      </p>
    );
  }
  if (strategy) {
    const disclosure = (
      <Disclosure kind={entry.kind} label={label} live={live}>
        <div className={`font-mono ${detailClass}`}>
          <MusicText text={detail} />
        </div>
      </Disclosure>
    );
    if (live) return disclosure;
    // Saved entries can predate the summary field. Use a short excerpt.
    const excerpt = detail.match(/^.+?(?:[。！？]|[.!?](?=\s|$)|\n|$)/)?.[0]?.trim() ?? '';
    const summary = entry.summary || (excerpt.length > 100 ? `${excerpt.slice(0, 100)}…` : excerpt);
    return <div>{disclosure}<ProgressSummary text={summary} /></div>;
  }
  return <ToolRow entry={entry} live={live} label={label} toolText={toolText} />;
}

/** A tool step: its title, what it found, the pages it drew on and the score images it found or read. */
function ToolRow({ entry, live, label, toolText }: { entry: RouterProgress; live: boolean; label: string; toolText: string }) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const [stackOpen, setStackOpen] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const images = (entry.images ?? []).filter(image => !broken.has(image.url));
  const listed = stackOpen && images.length > 1;
  const markBroken = (url: string) => setBroken(current => new Set(current).add(url));
  return (
    <div data-router-progress={entry.kind} data-live-router-progress={live || undefined}
      data-router-tool-action={entry.toolAction} className="min-w-0 px-2 text-sm leading-relaxed [@media(max-width:460px)]:text-base">
      <div data-router-tool-title className="flex items-start gap-1.5 text-text-secondary/60 [&>svg]:mt-[calc((1lh_-_14px)/2)]">
        <ToolIcon entry={entry} />
        <span className="min-w-0"><MusicText text={label} /></span>
        {images.length > 0 && (
          <ToolThumbnails images={images} expanded={listed} onToggle={() => setStackOpen(!listed)}
            onOpen={setViewing} onBroken={markBroken} />
        )}
      </div>
      {listed && (
        <ToolThumbnailList images={images} onOpen={setViewing} onBroken={markBroken} />
      )}
      {toolText && (
        <p data-router-tool-text className={`mt-1 ${bodyClass} text-text-primary`}>
          <MusicText text={toolText} />
        </p>
      )}
      {entry.sources?.length ? <SourceLinks sources={entry.sources} /> : null}
      {viewing !== null && images[viewing] && (
        <ToolImageViewer images={images} initialIndex={viewing} onClose={() => setViewing(null)} />
      )}
    </div>
  );
}

export function ActionProcessHeader({ id, duration, expanded, onToggle, markSize, replyLanguage }: {
  replyLanguage?: string;
  id: string;
  duration?: string;
  expanded: boolean;
  onToggle: () => void;
  markSize: number;
}) {
  return (
    <div className="px-2">
      <button type="button" data-action-process-toggle={id} aria-expanded={expanded} onClick={onToggle}
        className="flex items-center gap-1.5 text-sm text-text-secondary/60 hover:text-text-secondary transition-colors [@media(max-width:460px)]:text-base">
        <span>{turnStatus('actionsTitle', replyLanguage)}</span>
        {duration && <span>· {duration}</span>}
        <ChevronRightIcon size={markSize}
          className={`flex-shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
      </button>
      <div className="mt-2 border-b border-border/60" />
    </div>
  );
}

export function RouterProcessView({ id, process, expanded, onToggle, markSize, formatDuration, renderNarration }: {
  id: string;
  process: RouterProcess;
  expanded: boolean;
  onToggle: () => void;
  markSize: number;
  formatDuration: (seconds: number) => string;
  renderNarration: (content: string) => ReactNode;
}) {
  const { replyLanguage } = process;
  const { rows, completion } = musicGroups(process.entries);
  return (
    <div className="animate-fade-in" style={{
      marginBlockEnd: expanded ? 'var(--spacing-action-expanded-content-gap)' : 'var(--spacing-action-divider-to-body)',
    }}>
      <ActionProcessHeader id={id} replyLanguage={replyLanguage} duration={formatDuration(process.seconds)} expanded={expanded}
        markSize={markSize} onToggle={onToggle} />
      {expanded && (
        <div className="mt-3 space-y-5">
          {process.entries.map(({ id, content, routerProgress: entry }) => {
            if (!entry) return <div key={id} data-message-id={id} className="px-2 text-sm text-text-primary [@media(max-width:460px)]:text-base">
              {renderNarration(content)}
            </div>;
            const group = rows.get(id);
            if (group === null || group?.kind === 'completion') return null;
            if (group) return <MusicGroup key={id} {...group} replyLanguage={replyLanguage} formatDuration={formatDuration} />;
            const seconds = routerStrategySeconds(entry);
            return <RouterProgressView key={id} entry={entry} replyLanguage={replyLanguage}
              durationLabel={seconds === undefined ? undefined : formatDuration(seconds)} />;
          })}
          {completion.length > 0 && <ProgressList kind="completion" replyLanguage={replyLanguage} label={turnStatus('routerCompletion', replyLanguage)} entries={completion} />}
        </div>
      )}
    </div>
  );
}
