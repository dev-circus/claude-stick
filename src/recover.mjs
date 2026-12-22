// © 2026 >devcircus_ · www.dev-circus.com · by Patrick B. Stang
// Unsaved data of an earlier run (stick pulled, window closed, crash) stays in its temp
// folder. This finds those folders again, so nothing is thrown away unasked.
//
// A temp folder counts as unsaved data only while it holds "base": the fingerprint of the
// vault it was last in step with. The marker is written after a complete unlock or save and
// removed before the folder is deleted, so half unpacked or half deleted data never counts.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { wipeDir } from './vault.mjs';

export const TMP_PREFIX = 'claude-stick-';

const read = (file) => fsp.readFile(file, 'utf8').then((s) => s.trim(), () => null);
const idFile = (dataDir) => path.join(dataDir, '.stick', 'id');

export const fingerprint = async (file) => crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');

export const markBase = async (workDir, vaultFile) => fsp.writeFile(path.join(workDir, 'base'), await fingerprint(vaultFile));

export const clearBase = (workDir) => fsp.rm(path.join(workDir, 'base'), { force: true });

/** The vault's permanent id. `created` tells the caller that the vault needs saving. */
export async function vaultId(dataDir) {
  const known = await read(idFile(dataDir));
  if (known) return { id: known, created: false };
  const id = crypto.randomUUID();
  await fsp.mkdir(path.dirname(idFile(dataDir)), { recursive: true, mode: 0o700 });
  await fsp.writeFile(idFile(dataDir), id, { mode: 0o600 });
  return { id, created: true };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

/**
 * Looks at the temp folders of ended runs. Folders without unsaved data are deleted.
 * Returns the unsaved ones: `own` belong to this vault, `foreign` counts all others,
 * which are left untouched.
 */
export async function findLeftovers(tmpDir, id, current) {
  const own = [];
  let foreign = 0;
  for (const name of await fsp.readdir(tmpDir).catch(() => [])) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    const dir = path.join(tmpDir, name);
    const pid = Number(await read(path.join(dir, 'pid')));
    if (!pid || alive(pid)) continue;
    const base = await read(path.join(dir, 'base'));
    const dataDir = path.join(dir, 'data');
    if (!base || !fs.existsSync(dataDir)) await wipeDir(dir);
    else if ((await read(idFile(dataDir))) !== id) foreign++;
    else own.push({ dir, dataDir, vaultUnchanged: base === current, when: (await fsp.stat(path.join(dir, 'base'))).mtime });
  }
  own.sort((a, b) => a.when - b.when);
  return { own, foreign };
}
