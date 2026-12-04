import { Disc3, Ghost, Glasses, Headphones, Microscope, Pen, Search, WandSparkles, type IconNode } from 'lucide';
import type { ReactNode } from 'react';
import { MorphIcon } from 'morphicons/react';
import type { RouterStage } from '../../agent/progress';
import type { ChatMessage } from '../../hooks/useChat';
import './agent-stage-indicator.css';

// Lucide's `bot-check` (added after the lucide version installed here) without
// its tick, which the overlay below draws so it can animate on its own.
const BotFrame: IconNode = [
  ['path', { d: 'M12 8V4H8' }],
  ['path', { d: 'M15 13v2' }],
  ['path', { d: 'M2 14h2' }],
  ['path', { d: 'M20 13.5V10a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h6' }],
  ['path', { d: 'M9 13v2' }],
];

// Each animated icon is split in two: MorphIcon draws the still part, so stage
// changes keep morphing, and an overlay draws the moving part. The overlay's
// viewBox maps lucide's 24 units onto the 16px glyph centred in the 20px box.
const nodeOf = (icon: IconNode, keep: (d: string) => boolean): IconNode =>
  icon.filter(([, attrs]) => keep(String(attrs.d ?? '')));
const wandSparks = ['M5 6v4M7 8H3', 'M10 2v2M11 3H9', 'M19 14v4M21 16h-4'];
const ghostEyes = 'M9 10h.01M15 10h.01';
const microscopeSlide = 'M6 18h8';
const botTick = 'm16 19 2 2 4-4';

const icons = {
  thinking: nodeOf(WandSparkles, d => !wandSparks.some(spark => spark.includes(d))),
  understanding: nodeOf(Ghost, d => !ghostEyes.includes(d)),
  planning: nodeOf(Ghost, d => !ghostEyes.includes(d)),
  analysis: nodeOf(Microscope, d => d !== microscopeSlide),
  checking: BotFrame,
  search: Search, humming: Headphones, image: Glasses, writing: Pen, drawing: Pen, playback: Disc3,
};
type StageAnimation = keyof typeof icons;

function Overlay({ children }: { children: ReactNode }) {
  return (
    <svg className="agent-stage-overlay" viewBox="-3 -3 30 30" width="20" height="20"
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

// A single stroke keeps the pen tip and the revealed ink on the same curve.
const drawingPath = 'M3.8 12 C5.2 9.9 8 7.1 8.7 8.5 C10.1 9.9 7.3 14.8 8.7 15.5 C10.1 16.2 12.2 14.1 13.6 12.7';

const stageAnimation = {
  routing: 'understanding',
  search: 'search',
  humming: 'humming',
  image: 'image',
  analysis: 'analysis',
  composition: 'drawing',
  structure: 'planning',
  validation: 'checking',
  repair: 'writing',
  reply: 'writing',
  playback: 'playback',
} as const satisfies Record<RouterStage, StageAnimation>;

const toolAnimation: Partial<Record<string, StageAnimation>> = {
  searchSamples: 'search',
  validate: 'checking',
  analyzeHummingWaveform: 'humming',
  setCode: 'drawing',
  editCode: 'drawing',
  writeScore: 'drawing',
};

export default function AgentStageIndicator({ stage, operation, status }: {
  stage?: RouterStage;
  operation?: string;
  status?: ChatMessage;
}) {
  const fallback = status?.progressKind === 'commit' ? 'playback' : toolAnimation[status?.toolName ?? ''];
  const animation = operation ? 'drawing' : (stage ? stageAnimation[stage] : fallback) ?? 'thinking';
  return (
    <div aria-hidden="true" data-agent-stage-animation={animation}
      className="agent-stage-indicator inline-grid size-5 shrink-0 place-items-center text-text-secondary">
      {animation === 'humming' && (
        <svg className="agent-stage-waves" viewBox="0 0 20 20" width="20" height="20">
          <path d="M3 11.5 Q1 13.7 3 15.9 M17 11.5 Q19 13.7 17 15.9" fill="none" stroke="currentColor" strokeLinecap="round" />
        </svg>
      )}
      {animation === 'drawing' && (
        <svg className="agent-stage-ink" viewBox="0 0 20 20" width="20" height="20">
          <path d={drawingPath} pathLength="1" fill="none" stroke="currentColor" strokeLinecap="round" />
        </svg>
      )}
      {animation === 'thinking' && (
        <Overlay>{wandSparks.map(d => <path key={d} className="agent-stage-spark" d={d} />)}</Overlay>
      )}
      {(animation === 'understanding' || animation === 'planning') && (
        <Overlay><path className="agent-stage-ghost-eyes" d={ghostEyes} strokeWidth="2.5" /></Overlay>
      )}
      {animation === 'analysis' && (
        <Overlay><path className="agent-stage-microscope-slide" d={microscopeSlide} /></Overlay>
      )}
      {animation === 'checking' && (
        <Overlay><path className="agent-stage-tick" d={botTick} pathLength="1" /></Overlay>
      )}
      <MorphIcon
        className="agent-stage-morph"
        icon={icons[animation]}
        size={16}
        strokeWidth={1.75}
        reducedMotion="user"
        spring="smooth"
        style={animation === 'drawing' ? { offsetPath: `path("${drawingPath}")` } : undefined}
      />
    </div>
  );
}
