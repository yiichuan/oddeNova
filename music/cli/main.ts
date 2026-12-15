import { defaultSeconds, maxSeconds, maxEnd, listenRange, excerpt } from './listen';
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { analyze } from './analyze';
import { compile } from './score';
import { samples } from './samples';
import { init } from '../workspace/init';
import { serve } from '../runtime/host';

const help = `nova · 当前工程默认入口 music.strudel
  init <新目录>                         初始化 Git 工程、人格和六个 Skills
  samples list                         列出音色库
  samples search [关键词] [--instrument 名称] [--character 听感] [--style 风格]
  samples info <变体 ID 或音色名>       以上三项可用 --offset 0 --limit 10（最多 100）
  score compile [文件.abc] [--drums 鼓谱] [--output 文件.strudel]
  validate [文件]                       语法、运行时与网页结构校验
  inspect [文件]                        结构、音层和音符，最多检查 64 cycles
  render [文件] [--seconds 秒] [--output preview.wav]  默认一轮，最多 300 秒
  listen [文件] [--start 秒] [--seconds 秒]  从第 0 秒起取 ${defaultSeconds} 秒，长度 0.1–${maxSeconds} 秒，终点 ≤ ${maxEnd} 秒。输出 MP3 data URL，仅供 audio() 输入
  analyze [preview.wav]                 PCM16 峰值、RMS、满幅、静音及频带能量
  play [文件] [--no-open]               本地网页播放器，Ctrl+C 停止
输出 --json 获取 JSON。写文件默认拒绝覆盖，可显式加 --force。`;

async function main() {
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
      limit: { type: 'string' },
      offset: { type: 'string' },
      instrument: { type: 'string' },
      style: { type: 'string' },
      character: { type: 'string' },
    },
  });
  const [action, arg, ...rest] = p;
  if (!action || action === 'help' || v.help) return console.log(help);
  const allowed: Record<string, string[]> = {
    init: [],
    samples: ['instrument', 'style', 'character', 'limit', 'offset'],
    score: ['drums', 'output', 'force'],
    validate: [],
    inspect: [],
    analyze: [],
    listen: ['start', 'seconds'],
    play: ['no-open'],
    render: ['seconds', 'output', 'force'],
  };
  if (!Object.hasOwn(allowed, action)) throw Error('未知命令，请运行 nova --help');
  for (const name of Object.keys(v))
    if (name !== 'json' && !allowed[action].includes(name)) throw Error('命令不支持 --' + name);
  if (rest.length && action !== 'samples' && !(action === 'score' && rest.length === 1))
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
  if (action === 'init') {
    if (!arg) throw Error('需要新工程目录');
    return print(await init(resolve(arg)));
  }
  if (action === 'samples') {
    const limit = Number(v.limit ?? 10),
      offset = Number(v.offset ?? 0);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0)
      throw Error('分页参数无效');
    return print(await samples(arg, rest.join(' '), { ...v, limit, offset }));
  }
  if (action === 'score') {
    if (arg !== 'compile') throw Error('请使用 score compile');
    const { code, ...meta } = compile(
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
  if (action === 'play') {
    const server = await serve(file);
    print({ url: server.url });
    if (!v['no-open']) {
      const open = process.platform === 'darwin' ? 'open' : 'xdg-open';
      await promisify(execFile)(open, [server.url]).catch(() => console.error('请手动打开上面的本地地址'));
    }
    return;
  }
  const seconds = v.seconds === undefined ? undefined : Number(v.seconds);
  if (seconds !== undefined && !(seconds >= 0.01 && seconds <= 300))
    throw Error('--seconds 范围为 0.01 至 300');
  const queue = process.env.NOVA_AUDIO_QUEUE;
  if (action === 'listen') {
    const start = Number(v.start ?? 0);
    const length = seconds ?? defaultSeconds;
    const end = listenRange(start, length);
    const { wav } = queue
      ? await (await import('./relay')).relay(queue, code, 'listen', length, start)
      : await (await import('../runtime/headless')).execute(code, 'render', end);
    if (!wav) throw Error('未获得试听音频');
    return process.stdout.write('data:audio/mpeg;base64,' + excerpt(wav, start, length).toString('base64'));
  }
  const { result, wav } = queue
    ? await (await import('./relay')).relay(queue, code, action, seconds)
    : await (await import('../runtime/headless')).execute(code, action, seconds);
  if (!wav) return print(result);
  const output = v.output ?? 'preview.wav';
  await save(output, wav, '.wav');
  print({ ...result, output, audio: analyze(wav) });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(process.argv.includes('--json') ? JSON.stringify({ error: message }) : message);
  process.exitCode = 1;
});
