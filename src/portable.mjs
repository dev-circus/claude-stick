// © 2026 >devcircus_ · www.dev-circus.com · by Patrick B. Stang
// Keeps folders and history usable when the stick shows up under another path: another
// drive letter, mount point or operating system.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const STICK = 'stick:';
const MAX_NAME = 200; // Claude Code shortens longer folder names with a hash, those are left alone

const isDir = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Path of dir relative to the stick with "/" separators, or null if it is not on the stick. */
export function stickRelative(root, dir) {
  const rel = path.relative(root, dir);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** How a folder is written into the settings: relative if it is on the stick. */
export function toStored(root, dir) {
  if (!dir) return dir;
  const rel = stickRelative(root, dir);
  return rel === null ? dir : `${STICK}${rel}`;
}

/** Turns a stored folder back into a path on this computer. */
export function fromStored(root, value) {
  if (!value) return value;
  if (value.startsWith(STICK)) return path.join(root, ...value.slice(STICK.length).split('/'));
  if (isDir(value)) return value;
  // Older vaults hold the full path, which may point to where the stick was last time.
  const old = /[\\/]projekte[\\/](.+)$/.exec(value);
  const here = old && path.join(root, 'projekte', ...old[1].split(/[\\/]/));
  return here && isDir(here) ? here : value;
}

/** The folder name Claude Code uses below <config>/projects for a working directory. */
export const historyName = (dir) => dir.replace(/[^a-zA-Z0-9]/g, '-');

/** Moves src into dest. Files already in dest are kept. */
async function merge(src, dest) {
  await fsp.mkdir(dest, { recursive: true });
  for (const e of await fsp.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, e.name);
    const to = path.join(dest, e.name);
    if (e.isDirectory()) await merge(from, to);
    else if (!fs.existsSync(to)) await fsp.rename(from, to);
  }
}

/**
 * Claude Code files its history under the full path of the working directory. For folders on
 * the stick, this moves the history from the path used last time to the current one.
 */
export async function adoptHistory(dataDir, root, cwd) {
  const rel = stickRelative(await fsp.realpath(root), await fsp.realpath(cwd));
  if (rel === null) return;
  const current = historyName(await fsp.realpath(cwd));
  if (current.length > MAX_NAME) return;

  const file = path.join(dataDir, '.stick', 'history.json');
  let map = {};
  try {
    map = JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    /* first time */
  }
  const previous = map[rel];
  if (previous === current) return;

  const projects = path.join(dataDir, 'projects');
  if (previous && previous === historyName(previous) && isDir(path.join(projects, previous))) {
    await merge(path.join(projects, previous), path.join(projects, current));
    await fsp.rm(path.join(projects, previous), { recursive: true, force: true });
  }
  map[rel] = current;
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fsp.writeFile(file, JSON.stringify(map, null, 2), { mode: 0o600 });
}

/** Cleans a typed, pasted or dragged-in path: quotes, "~" and the "\\ " a Mac or Linux terminal adds. */
export function cleanPath(text, { platform = process.platform, home = os.homedir() } = {}) {
  let p = text.trim();
  const quoted = /^(["'])(.*)\1$/.exec(p);
  if (quoted) p = quoted[2];
  else if (platform !== 'win32') p = p.replace(/\\(.)/g, '$1');
  if (p === '~' || /^~[\\/]/.test(p)) p = path.join(home, p.slice(1));
  return p;
}

/** Short, readable name of a folder for the menu. */
export function folderLabel(root, dir, home = os.homedir()) {
  const rel = stickRelative(root, dir);
  if (rel === 'projekte') return 'Allgemein (auf dem Stick)';
  if (rel !== null) return `${rel.replace(/^projekte\//, '')} (auf dem Stick)`;
  return dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir;
}
