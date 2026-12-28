import { createHash } from 'node:crypto';
import { lstat, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';

export function workspaceDir(root: string, sessionId: string) {
  return join(root, createHash('sha256').update(sessionId).digest('hex'));
}

// Only the private, account-scoped directory. Never load, initialize or
// recover a project just to delete it, even if its ledger is unreadable.
export async function removeWorkspaceDir(root: string, sessionId: string) {
  let dir: string;
  try {
    dir = workspaceDir(await realpath(root), sessionId);
    if (!(await lstat(dir)).isDirectory() || await realpath(dir) !== dir)
      throw Error('工程根目录异常');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
