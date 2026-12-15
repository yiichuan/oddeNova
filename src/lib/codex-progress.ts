export type MusicStep = {
  type: 'musicStep';
  action:
    | 'composition'
    | 'strudel'
    | 'reference'
    | 'samples'
    | 'score'
    | 'analyze'
    | 'validate'
    | 'inspect'
    | 'listen'
    | 'render'
    | 'edit'
    | 'help'
    | 'failed';
  start?: number;
  seconds?: number;
  cycles?: number;
  tracks?: number;
  lines?: number;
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
