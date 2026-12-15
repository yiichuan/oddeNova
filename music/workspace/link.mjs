import { realpath, symlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
const source = resolve(import.meta.dirname, '../nova');
const target = resolve(dirname(process.execPath), 'nova');
try {
  await symlink(source, target);
} catch (error) {
  if (error.code !== 'EEXIST' || (await realpath(target)) !== source) throw error;
}
console.log('nova → ' + source);
