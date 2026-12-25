import { parseScore } from '../agent/parser';
import { normalizeTrack } from '../agent/score-integrity';

export type HummingWaveformEvent = {
  type: 'hummingWaveform';
  takes: import('../types/humming').HummingWaveformEstimate[];
};

export type StudioActivity = {
  type: 'activity';
  kind: string;
  stage: 'started' | 'completed';
  sampleSearch?: boolean;
  tokens?: number;
  resultChars?: number;
  reused?: boolean;
  picker?: boolean;
  candidates?: number;
  adopted?: number;
  bound?: boolean;
  command?: string;
  files?: string[];
  exitCode?: number | null;
  id?: string;
  durationMs?: number;
  error?: string;
};


export type MusicStep = {
  type: 'musicStep';
  action:
    | 'web'
    | 'webpage'
    | 'piece'
    | 'style'
    | 'samples'
    | 'score'
    | 'validate'
    | 'inspect'
    | 'listen'
    | 'edit'
    | 'failed';
  sampleQueries?: string[];
  sampleDescriptions?: string[];
  purpose?: string;
  auditionId?: number;
  replayOf?: number;
  start?: number;
  seconds?: number;
  cycles?: number;
  tracks?: number;
  lines?: number;
  failedAction?: 'validate';
  repair?: boolean;
  started?: boolean;
  view?: string;
  observation?: string;
  ranges?: { from: number; to: number; layers?: string[] }[];
};

function duration(value: number, zh: boolean) {
  const rounded = value < 1 ? +value.toFixed(2) : Math.round(value);
  const minutes = Math.floor(rounded / 60);
  const seconds = minutes ? rounded % 60 : rounded;
  const parts = [];
  if (minutes) parts.push(minutes + (zh ? ' 分' : ' min'));
  if (seconds || !minutes) parts.push(seconds + (zh ? ' 秒' : ' s'));
  return parts.join(' ');
}

function position(seconds: number) {
  const time = Math.round(seconds * 100);
  const rest = (time % 6000) / 100;
  return Math.floor(time / 6000) + ':' + (rest < 10 ? '0' : '') + rest;
}

export function musicStepDetail(step: MusicStep, zh: boolean): string {
  const { action, tracks, seconds, start, lines } = step;
  if (action === 'validate' || action === 'inspect') {
    const count =
      tracks === undefined
        ? ''
        : zh
          ? '识别出 ' + tracks + ' 条音轨'
          : tracks + (tracks === 1 ? ' track' : ' tracks');
    if (seconds === undefined) return count;
    const length = duration(seconds, zh);
    if (zh) return (count ? count + '，' : '') + '循环一遍约需 ' + length + '。';
    return (count ? count + '. ' : '') + 'One loop lasts about ' + length + '.';
  }
  if (action === 'listen' && seconds !== undefined && start !== undefined) {
    const range = position(start) + '–' + position(start + seconds);
    return zh
      ? '截取了 ' + range + ' 的片段，时长 ' + duration(seconds, zh) + '。'
      : 'Selected ' + range + ' for listening (' + duration(seconds, zh) + ').';
  }
  if (action === 'edit' && lines !== undefined)
    return zh ? '草稿共 ' + lines + ' 行代码。' : 'The draft contains ' + lines + ' lines of code.';
  return '';
}

// Previously saved conversations have formatted text only. Leave other tools and prose alone.
export function readableMusicDetail(tool: string | undefined, detail: string): string {
  if (!tool?.startsWith('nova-') || !detail) return detail;
  const zh = detail.endsWith('秒');
  if (tool === 'nova-inspect' || tool === 'nova-validate') {
    const match = detail.match(
      /^(?:(\d+) (?:条音轨|tracks) · )?(?:[\d.]+ (?:个周期|cycles) · )?([\d.]+) (?:秒|s)$/,
    );
    if (match)
      return musicStepDetail(
        {
          type: 'musicStep',
          action: tool === 'nova-inspect' ? 'inspect' : 'validate',
          tracks: match[1] ? +match[1] : undefined,
          seconds: +match[2],
        },
        zh,
      );
  }
  if (tool === 'nova-render' && /^\d+(?:\.\d+)? (?:秒|s)$/.test(detail))
    return zh ? '从曲首生成了 ' + duration(parseFloat(detail), zh) + '的音频。'
      : 'Rendered ' + duration(parseFloat(detail), zh) + ' of audio from the beginning.';
  if (tool === 'nova-listen') {
    const match = detail.match(/^(\d+(?:\.\d+)?)–(\d+(?:\.\d+)?) (?:秒|s)$/);
    if (match)
      return musicStepDetail(
        { type: 'musicStep', action: 'listen', start: +match[1], seconds: +match[2] - +match[1] },
        zh,
      );
  }
  return detail;
}

export type ScoreEvent =
  | { type: 'feedback'; auditionId: number; observation: string; decision: string }
  | { type: 'scoreRead' }
  | { type: 'scoreWritten' }
  | { type: 'form'; durationMs?: number; chords?: string[]; bpm?: number; summary?: string; rationale?: string; form: import('../agent/piece-form').FormSection[] }
  | { type: 'draft'; code: string; operations?: Record<string, unknown>[] };

function readParts(code: string) {
  const { layers, bpm } = parseScore(code);
  return { bpm, tracks: new Map(layers.map(l => [l.name, normalizeTrack(l.source)])) };
}

export function changedPartNotes(before: string, after: string, notes: Record<string, string>): string[] {
  const old = readParts(before).tracks;
  const descriptions = new Set<string>();
  for (const [name, body] of readParts(after).tracks) {
    if (old.get(name) !== body && Object.hasOwn(notes, name) && notes[name])
      descriptions.add(notes[name]);
  }
  return [...descriptions];
}

// Describe only observed draft differences. Decisions and listening notes
// come from the composer and must not be inferred from an edit.
export function draftChanges(before: string, after: string, zh: boolean): string[] {
  if (before === after) return [];
  const { bpm: from, tracks: old } = readParts(before);
  const { bpm: to, tracks: next } = readParts(after);
  const changes: string[] = [];
  const added = [...next.keys()].filter(name => !old.has(name));
  if (to && from && to !== from)
    changes.push((zh ? '调整速度' : 'Changed tempo') + ' · ' + from + ' → ' + to + ' BPM');
  for (const name of new Set([...old.keys(), ...next.keys()])) {
    const previous = old.get(name);
    const current = next.get(name);
    if (previous === current) continue;
    const action = !old.has(name) ? (zh ? '加入' : 'Added')
      : !next.has(name) ? (zh ? '移除' : 'Removed') : (zh ? '调整' : 'Updated');
    if (!old.has(name) && added.length > 1) {
      if (name === added[0]) changes.push(zh ? `加入 ${added.length} 个声部` : `Added ${added.length} parts`);
      continue;
    }
    const facts = [action + ' ' + name.slice(0, 100)];
    if (current) {
      const settings: [string, RegExp, boolean][] = [
        [zh ? '音色' : 'Sound', /\.s(?:ound)?\(\s*['"]([\w:-]{1,64})['"]\s*\)/, true],
        [zh ? '释放时间（秒）' : 'Release (s)', /\.release\(\s*([\d.]+)\s*\)/, false],
        [zh ? '增益' : 'Gain', /\.gain\(\s*([\d.]+)\s*\)/, false],
      ];
      for (const [label, pattern, showOnAdd] of settings) {
        const a = previous?.match(pattern)?.[1];
        const b = current.match(pattern)?.[1];
        if (b && a !== b && (previous || showOnAdd))
          facts.push(label + ' ' + (a ? a + ' → ' : '') + b);
      }
    }
    changes.push(facts.join(' · '));
  }
  return changes.length ? changes : [zh ? '更新作品草稿' : 'Updated the draft'];
}

// Progress can arrive from a previous runtime or a restored conversation.
// Filter only assistant updates, preserving the surrounding musical sentences.
const internalTool = /\b(?:nova|mcp|cli|shell|bash|zsh|codex)\b|\bmcp__|\bmusic\s+(?:validate|inspect|samples|piece|score|render)\b/i;
const internalFile = /(?:\.agents\/|\.nova-knowledge|node_modules\/|\b(?:SKILL|AGENTS)\.md\b|\bmusic\.strudel\b|\bscore\/(?:voices\.abc|drums\.grid|arrangement\.json)|\/(?:Users|private|tmp|home|vercel)\/)/i;
const troubleshooting = /工作台|工作目录|工作区|入口文件|命令行|(?:查找|找到|找不到|执行|运行|重试|正确的?)命令|(?:工具|命令|脚本)(?:入口|路径|不可用|不存在|未找到)|\b(?:workspace|working directory|entry file|command not found|command line|executable)\b/i;

export function musicCommentary(text: string): string {
  return text.split(/(?<=[。！？\n])|(?<=[.!?])(?=\s|$)/)
    .filter(sentence => {
      const context = sentence.replace(/\bbossa[\s-]+nova\b/gi, '');
      if (internalTool.test(context) || internalFile.test(context) || troubleshooting.test(context)) return false;
      const internalName = /\b(?:composition|score|sound-design|strudel|samples|styles)\b/i;
      return !internalName.test(sentence) || !/(?:技能|\bskills?\b)/i.test(sentence);
    }).join('').trim();
}
