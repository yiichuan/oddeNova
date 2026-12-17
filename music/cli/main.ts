import { defaultSeconds, maxSeconds, maxEnd, listenRange } from './listen-range';
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { analyze } from './analyze';
import { samples } from './samples';
import { relay, request } from './relay';

type Standalone = typeof import('./standalone');

const help = `nova · 当前工程默认入口 music.strudel
  knowledge                            输出共享只读音乐资料的根目录路径
  page <URL>                           网页会话中读取用户本条消息提供的公开网页，返回标题、正文、图片线索。即使未启用搜索也可用
  piece overview                       当前作品的速度、时长、声部和可用曲式
  piece notes|contour '{"from":1,"to":4,"layers":["BASS"]}'  实际演奏的音符或轮廓，按小节从 1 起，字段可选，音符每次最多 16 小节
  piece time '{"bars":[1,5],"times":[2.5,"0:08"]}'  小节与秒数或分:秒互查
  samples choose <序号>                网页用户明确选定最近试听列表中的音色时使用，序号从 1 起。返回 playback 和 scoreVoiceSound，校验会核对修改声部实际演奏的变体
  samples list                         列出音色库
  samples search [关键词] [--instrument 名称] [--character 听感] [--style 风格]
  samples info <变体 ID 或音色名>       以上三项可用 --offset 0 --limit 10（最多 100）
  网页会话专用，以下四项作用于本轮 music.strudel
  score show                            读取同步后的 abc、drums、曲式、谱子生成的声部和手写声部
  score plan 计划.json                  记录曲式，下一次 write 采用。form 是 {name,bars,about?} 数组，bars 为小节数，about 写听感与取舍。可加 summary（听感目标）、rationale（给听众的创作理由）、harmony（字符串，如 "| Fm | Db |"）、lead（voice、可选 anchors 数组，每项 bar 和 note）、motif（voice 和起始小节数组 bars）。小节从 1 起
  score write [文件.abc] [--drums 鼓谱]  至少一项，按 V: 替换或新增声部，保留其他层、附加效果和未改小节的单音设置。返回读数与警告，失败时修正后重交
    --notes 说明.json                   可附 {"arrangements":[{"layers":["BASS","KICK"],"title":"鼓与低音","summary":"反拍推进","detail":"低音在鼓点之间弹起。"}]}。layers 只列本批声部。可同时附 feedback
  score finish 说明.json                记录当前草稿的 layerNotes（{layer,note} 数组，每声部一句听感）和 suggestions（最多三条下一步短句）。可附 feedback，再修改后需重新记录
  validate [文件]                       语法、运行时与网页结构校验
  inspect [文件]                        结构、音层和音符，最多检查 64 cycles
  render [文件] [--seconds 秒] [--output preview.wav]  默认一轮，最多 300 秒
  listen [文件] [--start 秒] [--seconds 秒]  从第 0 秒起取 ${defaultSeconds} 秒，长度 0.1–${maxSeconds} 秒，终点 ≤ ${maxEnd} 秒。输出 MP3 data URL，仅供 audio() 输入
    --purpose "听感目标"               网页试听时说明要判断的音乐问题
  listen feedback 说明.json            单独提交最近一次试听的 {"observation":"实际听到的现象","decision":"取舍"}。也可把同一对象作为 feedback 附在 write --notes 或 finish 中
  analyze [preview.wav]                 PCM16 峰值、RMS、满幅、静音及频带能量
输出 --json 获取 JSON。写文件默认拒绝覆盖，可显式加 --force。`;

async function main(standalone?: Standalone) {
  const queue = process.env.NOVA_AUDIO_QUEUE;
  const { positionals: p, values: v } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      force: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      output: { type: 'string', short: 'o' },
      start: { type: 'string' },
      seconds: { type: 'string' },
      drums: { type: 'string' },
      notes: { type: 'string' },
      purpose: { type: 'string' },
      limit: { type: 'string' },
      offset: { type: 'string' },
      instrument: { type: 'string' },
      style: { type: 'string' },
      character: { type: 'string' },
    },
  });
  const [action, arg, ...rest] = p;
  if (!action || action === 'help' || v.help) return console.log(help + (standalone?.help ?? ''));
  if (!standalone && !queue) throw Error('需要网页音乐会话');
  const allowed: Record<string, string[]> = {
    ...(standalone && { init: [], refresh: [], play: ['no-open'] }),
    knowledge: [],
    page: [],
    piece: [],
    samples: ['instrument', 'style', 'character', 'limit', 'offset'],
    score: standalone ? ['notes', 'drums', 'output', 'force'] : ['notes', 'drums'],
    validate: [],
    inspect: [],
    analyze: [],
    listen: ['start', 'seconds', 'purpose'],
    render: ['seconds', 'output', 'force'],
  };
  if (!Object.hasOwn(allowed, action)) throw Error('未知命令，请运行 nova --help');
  for (const name of Object.keys(v))
    if (name !== 'json' && !allowed[action].includes(name)) throw Error('命令不支持 --' + name);
  if (v.notes && arg !== 'write') throw Error('--notes 仅用于 score write');
  if (rest.length && !(action === 'listen' && arg === 'feedback' && rest.length === 1) && action !== 'samples' && !(action === 'piece' && rest.length === 1) && !(action === 'score' && rest.length === 1))
    throw Error('参数过多');
  const print = (result: unknown) => console.log(JSON.stringify(result, null, v.json ? 0 : 2));
  const save = async (file: string, bytes: string | Buffer, ext: string) => {
    if (!file.endsWith(ext)) throw Error('输出文件须以 ' + ext + ' 结尾');
    await writeFile(file, bytes, {
      flag:
        constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        (v.force ? constants.O_TRUNC : constants.O_EXCL),
    });
  };
  if (standalone && action === 'refresh') {
    if (arg || process.env.NOVA_AUDIO_QUEUE) throw Error('请在独立工程目录运行 nova refresh');
    return print(await standalone.refresh());
  }
  if (action === 'knowledge') {
    if (arg) throw Error('knowledge 不接受参数');
    const knowledgeRoot = standalone?.knowledgeRoot ?? resolve(import.meta.dirname, '../.nova-knowledge');
    return v.json ? print({ directory: knowledgeRoot }) : console.log(knowledgeRoot);
  }
  if (standalone && action === 'init') {
    if (!arg) throw Error('需要新工程目录');
    return print(await standalone.init(resolve(arg)));
  }
  if (action === 'page') {
    if (!arg || !queue) throw Error('需要当前用户消息中的网页地址');
    return print((await request(queue, { action, url: arg })).result);
  }
  if (action === 'piece') {
    const args = JSON.parse(rest[0] ?? '{}');
    if (queue) {
      return print((await request(queue, { action, mode: arg, args })).result);
    }
    return print(await standalone!.queryPiece(await readFile('music.strudel', 'utf8'), arg, args));
  }
  if (action === 'samples' && arg === 'choose') {
    if (!queue || rest.length !== 1) throw Error('网页会话需要一个候选序号');
    return print((await request(queue, { action: 'choose', index: Number(rest[0]) })).result);
  }
  if (action === 'samples') {
    const limit = Number(v.limit ?? 10),
      offset = Number(v.offset ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
      throw Error('分页参数无效');
    return print(await samples(arg, rest.join(' '), { ...v, limit, offset }));
  }
  if (action === 'listen' && arg === 'feedback') {
    if (!queue || !rest[0]) throw Error('网页试听反馈需要 JSON 文件');
    const input = { mode: 'feedback', feedback: JSON.parse(await readFile(rest[0], 'utf8')) };
    return print((await request(queue, { action: 'score', input })).result);
  }
  if (action === 'score') {
    if (arg && ['show', 'plan', 'write', 'finish'].includes(arg)) {
      if (!queue) throw Error('该命令仅在网页音乐会话中可用');
      if (v.output || v.force || (arg !== 'write' && v.drums)) throw Error('不支持该参数');
      if (arg === 'show' && rest.length) throw Error('show 不接受文件');
      if ((arg === 'plan' || arg === 'finish') && !rest[0]) throw Error('请提供 JSON 文件');
      const file = rest[0] ? await readFile(rest[0], 'utf8') : undefined;
      const input = {
        mode: arg,
        notes: v.notes ? JSON.parse(await readFile(v.notes, 'utf8')) : undefined,
        plan: arg === 'plan' ? JSON.parse(file!) : undefined,
        details: arg === 'finish' ? JSON.parse(file!) : undefined,
        abc: arg === 'write' ? file : undefined,
        drums: v.drums ? await readFile(v.drums, 'utf8') : undefined,
      };
      return print((await request(queue, { action: 'score', input })).result);
    }
    if (!standalone || arg !== 'compile') throw Error('未知写谱命令，请运行 nova --help');
    const { code, ...meta } = standalone.compile(
      rest[0] ? await readFile(rest[0], 'utf8') : undefined,
      v.drums ? await readFile(v.drums, 'utf8') : undefined,
    );
    if (v.output) {
      await save(v.output, code, '.strudel');
      return print({ ...meta, output: v.output });
    }
    if (v.json) return print({ ...meta, code });
    for (const warning of meta.warnings) console.error(warning);
    return process.stdout.write(code);
  }
  if (action === 'analyze') return print(analyze(await readFile(arg ?? 'preview.wav')));
  const file = resolve(arg ?? 'music.strudel');
  const code = await readFile(file, 'utf8');
  if (!code.trim()) throw Error('音乐文件为空');
  if (standalone && action === 'play') return standalone.play(file, !!v['no-open'], print);
  const seconds = v.seconds === undefined ? undefined : Number(v.seconds);
  if (seconds !== undefined && !(seconds >= 0.01 && seconds <= 300))
    throw Error('--seconds 范围为 0.01 至 300');
  if (action === 'listen') {
    const start = Number(v.start ?? 0);
    const length = seconds ?? defaultSeconds;
    const end = listenRange(start, length);
    const response = queue
      ? await request(queue, { code, action, duration: length, start, purpose: v.purpose, entry: file === resolve('music.strudel') })
      : await standalone!.execute(code, 'render', end);
    const audio = (response.result as { audio?: string })?.audio;
    if (audio) return process.stdout.write(audio);
    const { wav } = response;
    if (!wav || !standalone) throw Error('未获得试听音频');
    return process.stdout.write('data:audio/mpeg;base64,' + standalone.excerpt(wav, start, length).toString('base64'));
  }
  const { result, wav } = queue
    ? await relay(queue, code, action, seconds, undefined, file === resolve('music.strudel'))
    : await standalone!.execute(code, action, seconds);
  if (!wav) return print(result);
  const output = v.output ?? 'preview.wav';
  await save(output, wav, '.wav');
  print({ ...result, output, audio: analyze(wav) });
}

export function run(standalone?: Standalone) {
  return main(standalone).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(process.argv.includes('--json') ? JSON.stringify({ error: message }) : message);
    process.exitCode = 1;
  });
}
