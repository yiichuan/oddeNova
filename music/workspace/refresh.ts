import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureKnowledge, projectInstructions } from './init';

// Only retire entry points distributed with the original workspace. A user
// may also have a skill with the same name, or their own project instructions.
const legacy: Record<string, string[]> = {
  composition: ['c6e79d0201b7974a9c0bbcd6f8ccf89b1d7becb62a270837af6c7bde8a87ab37'],
  samples: ['8d51162557c49b27a7d09eb3e22a7f160fb8ec832e6d03888bc4246681401953'],
  score: [
    'efbbb0c1b00f93229bdeda7a60dd9d9d86a78362dd520913c7114f109b386305',
    '832a202c1626817c33fb9917442c88e8c4f6be41220c82e0733db0d6bde501c0',
  ],
  'sound-design': ['de1e0e2252d9ff2f8853bf33ff616502bdb13d06c37aa51c51f7489d8ff5093c'],
  strudel: ['a0752962c08d6e788cd44fb46636f92cb327e72f05a865ccdb35806002c9ddc3'],
  styles: ['35bb9b1409a4e54c4023383f5a5b487f24b0bed8f8cffbb28b687fdab2c026ed'],
};
const previousTemplates = [
  '886a16caf26f9438554db6bd62a86aab672a8c2277fe37242e38df3d39ebd3b4',
  '5dcfddfdbd43f0e9e86925d41d687191b8417b76595332c93cb2fc38ae29bd54',
];
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function stat(path: string) {
  return lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

export async function refresh(dir: string, archiveRoot: string, locale?: 'zh' | 'en') {
  await ensureKnowledge();
  const file = join(dir, 'AGENTS.md');
  if (!(await stat(file))?.isFile()) throw Error('工程指令文件异常');
  const current = await readFile(file, 'utf8');
  const [zh, en] = await Promise.all([projectInstructions('zh'), projectInstructions('en')]);
  const previous = previousTemplates.includes(digest(current));
  const target = locale === 'en' || (!locale && current === en) ? en : zh;
  if (!previous && current !== zh && current !== en) return { custom: true };

  let backup: string | undefined;
  const agents = join(dir, '.agents');
  const skills = join(agents, 'skills');
  if ((await stat(agents))?.isDirectory() && (await stat(skills))?.isDirectory()) {
    for (const [name, hashes] of Object.entries(legacy)) {
      const folder = join(skills, name);
      const entry = join(folder, 'SKILL.md');
      if (!(await stat(folder))?.isDirectory() || !(await stat(entry))?.isFile()) continue;
      if (!hashes.includes(digest(await readFile(entry, 'utf8')))) continue;
      backup ??= await mkdtemp(join(archiveRoot, 'nova-legacy-'));
      await rename(folder, join(backup, name));
    }
  }
  if (current !== target) {
    if (backup) await writeFile(join(backup, 'AGENTS.md'), current, { flag: 'wx' });
    const tmp = join(dir, randomUUID() + '.tmp');
    await writeFile(tmp, target, { flag: 'wx' });
    await rename(tmp, file);
  }
  return { custom: false, backup };
}
