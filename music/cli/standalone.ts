import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { serve } from '../runtime/host';

export { init, knowledgeRoot } from '../workspace/init';
export { compile } from './score';
export { excerpt } from './listen';

export async function refresh() {
  const { refresh } = await import('../workspace/refresh');
  return refresh(process.cwd(), dirname(process.cwd()));
}

export async function queryPiece(code: string, mode: string, args: Record<string, unknown>) {
  const { queryPiece } = await import('./piece');
  return queryPiece(code, mode, args);
}

export async function execute(code: string, action: string, seconds?: number) {
  const { execute } = await import('../runtime/headless');
  return execute(code, action, seconds);
}

export async function play(file: string, noOpen: boolean, print: (value: unknown) => void) {
  const server = await serve(file);
  print({ url: server.url });
  if (!noOpen) {
    const open = process.platform === 'darwin' ? 'open' : 'xdg-open';
    await promisify(execFile)(open, [server.url]).catch(() => console.error('请手动打开上面的本地地址'));
  }
}

export const help = `
  init <新目录>                         初始化 Git 工程、人格和创作指导
  refresh                              升级当前独立工程的内置指导，保留自定义文件
  独立转译，不更新网页的乐谱记录
  score compile [文件.abc] [--drums 鼓谱] [--output 文件.strudel]
  play [文件] [--no-open]               本地网页播放器，Ctrl+C 停止`;
