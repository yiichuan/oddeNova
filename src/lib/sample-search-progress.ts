const instrumentNames = new Map([
  ['dizi', '笛子'], ['bamboo flute', '竹笛'], ['flute', '长笛'], ['shakuhachi', '尺八'], ['pan flute', '排笛'],
  ['piano', '钢琴'], ['grand piano', '三角钢琴'], ['electric piano', '电钢琴'],
  ['guitar', '吉他'], ['bass', '贝斯'], ['violin', '小提琴'], ['cello', '大提琴'], ['strings', '弦乐'],
]);

function instrumentName(key: string, zh: boolean) {
  const name = key.toLowerCase().replace(/^gm_/, '').replaceAll('_', ' ');
  return instrumentNames.has(name) ? (zh ? instrumentNames.get(name) : name) : undefined;
}

export function readableSampleText(text: string, zh: boolean): string {
  const readable = text.replace(/`?\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?::\d+)?\b`?/gi, key =>
    instrumentName(key.replace(/`|:\d+/g, ''), zh) ?? (zh ? '候选音色' : 'a candidate sound'));
  return zh && readable !== text ? readable.replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '') : readable;
}
