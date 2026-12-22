// © 2026 >devcircus_ · www.dev-circus.com · by Patrick B. Stang
// Tells whether Claude Code or the stick itself is out of date. Never blocks the start.

import fsp from 'node:fs/promises';
import path from 'node:path';
import { CLAUDE_BASE } from './config.mjs';

export const MAX_AGE_DAYS = 60;
const DAY = 24 * 60 * 60 * 1000;

/** Newest Claude Code version, or null if offline, slow or unexpected. */
export async function latestClaudeVersion({ base = CLAUDE_BASE, timeout = 4000 } = {}) {
  try {
    const res = await fetch(`${base}/latest`, { signal: AbortSignal.timeout(timeout) });
    const version = res.ok ? (await res.text()).trim() : '';
    return /^\d+\.\d+\.\d+$/.test(version) ? version : null;
  } catch {
    return null;
  }
}

/** True if version a is newer than version b. */
export function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Days since the stick's own files were built, or null if unknown. */
export async function stickAgeDays(root, now = Date.now()) {
  const text = await fsp.readFile(path.join(root, 'launcher', 'BUILT_AT'), 'utf8').catch(() => '');
  const built = Date.parse(text.trim());
  return Number.isNaN(built) ? null : Math.floor((now - built) / DAY);
}
