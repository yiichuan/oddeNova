import { parseScore } from '../agent/parser';
import { normalizeTrack } from '../agent/score-integrity';

export type MusicStep = {
  type: 'musicStep';
  action:
    | 'web'
    | 'webpage'
    | 'piece'
    | 'style'
    | 'samples'
    | 'score'
    | 'analyze'
    | 'validate'
    | 'inspect'
    | 'listen'
    | 'render'
    | 'edit'
    | 'failed';
  purpose?: string;
  auditionId?: number;
  replayOf?: number;
  start?: number;
  seconds?: number;
  cycles?: number;
  tracks?: number;
  lines?: number;
  repair?: boolean;
  started?: boolean;
  peak?: number;
  clipping?: boolean;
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
  const time = +seconds.toFixed(2);
  return Math.floor(time / 60) + ':' + (time % 60 < 10 ? '0' : '') + +(time % 60).toFixed(2);
}

export function musicStepDetail(step: MusicStep, zh: boolean): string {
  const { action, tracks, seconds, start, lines, clipping } = step;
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
  if (action === 'render' && seconds !== undefined) {
    const length = duration(seconds, zh);
    return zh
      ? '从曲首生成了 ' + length + '的音频。'
      : 'Rendered ' + length + ' of audio from the beginning.';
  }
  if (action === 'listen' && seconds !== undefined && start !== undefined) {
    const range = position(start) + '–' + position(start + seconds);
    return zh
      ? '截取了 ' + range + ' 的片段，时长 ' + duration(seconds, zh) + '。'
      : 'Selected ' + range + ' for listening (' + duration(seconds, zh) + ').';
  }
  if (action === 'edit' && lines !== undefined)
    return zh ? '草稿共 ' + lines + ' 行代码。' : 'The draft contains ' + lines + ' lines of code.';
  if (action === 'analyze' && clipping !== undefined) {
    if (clipping)
      return zh ? '音量触及上限，声音可能失真。' : 'The audio reached maximum level and may sound distorted.';
    return zh ? '音量未触及上限。' : 'The audio stayed below maximum level.';
  }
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
    return musicStepDetail({ type: 'musicStep', action: 'render', seconds: parseFloat(detail) }, zh);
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

export type Arrangement = { layers: string[]; title: string; summary: string; detail: string };
export type ScoreEvent =
  | { type: 'feedback'; auditionId: number; observation: string; decision: string }
  | { type: 'scoreRead' }
  | { type: 'scoreWritten'; arrangements?: Arrangement[] }
  | { type: 'form'; summary?: string; rationale?: string; form: import('../agent/piece-form').FormSection[] }
  | { type: 'draft'; code: string };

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

// Older Threads can still mention the retired guides. Keep the surrounding
// musical commentary. Never rewrite the user's request or the final answer.
export function musicCommentary(text: string): string {
  return text.split(/(?<=[。！？\n])|(?<=[.!?])(?=\s|$)/)
    .filter(sentence => {
      if (/(?:\.agents\/skills\/|\.nova-knowledge\/|\bSKILL\.md\b|\bnova\s+(?:knowledge|--help)\b)/i.test(sentence)) return false;
      const internalName = /\b(?:composition|score|sound-design|strudel|samples|styles)\b/i;
      return !internalName.test(sentence) || !/(?:技能|\bskills?\b)/i.test(sentence);
    }).join('').trim();
}
