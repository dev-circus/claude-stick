import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { browserCurrent, mcpCurrent } from '../src/download.mjs';
import { TMP_PREFIX, findLeftovers, vaultId } from '../src/recover.mjs';
import { claudeEnv } from '../src/runner.mjs';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

function leftover(root, name, { id, base, pid = deadPid() }) {
  const dir = path.join(root, `${TMP_PREFIX}${name}`);
  write(path.join(dir, 'pid'), String(pid));
  if (base) write(path.join(dir, 'base'), base);
  write(path.join(dir, 'data', '.stick', 'id'), id);
  return dir;
}

test('unsaved data is kept and matched to its vault', async (t) => {
  const root = tmp(t);
  const same = leftover(root, 'a', { id: 'me', base: 'v1' });
  const changed = leftover(root, 'b', { id: 'me', base: 'v0' });
  const other = leftover(root, 'c', { id: 'else', base: 'v1' });
  const half = leftover(root, 'd', { id: 'me' });
  const live = leftover(root, 'e', { id: 'me', pid: process.pid });
  const { own, foreign } = await findLeftovers(root, 'me', 'v1');
  assert.deepEqual(own.map((o) => [o.dir, o.vaultUnchanged]).sort(), [[same, true], [changed, false]]);
  assert.equal(foreign, 1);
  assert.equal(fs.existsSync(other), true);
  assert.equal(fs.existsSync(half), false);
  assert.equal(fs.existsSync(live), true);
});

test('a vault keeps its id', async (t) => {
  const data = tmp(t);
  const first = await vaultId(data);
  assert.equal(first.created, true);
  assert.deepEqual(await vaultId(data), { id: first.id, created: false });
});

test("the host's Claude variables are not passed on", () => {
  const base = { PATH: 'p', ANTHROPIC_BASE_URL: 'x', anthropic_api_key: 'x', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDECODE: '1' };
  const env = claudeEnv({ base, dataDir: 'd', tokenVars: { ANTHROPIC_API_KEY: 'mine' } });
  assert.deepEqual(env, { PATH: 'p', CLAUDE_CONFIG_DIR: 'd', DISABLE_AUTOUPDATER: '1', ANTHROPIC_API_KEY: 'mine' });
});

test('an outdated browser tool or browser is noticed', (t) => {
  const root = tmp(t);
  write(path.join(root, 'mcp', 'package-lock.json'), '{}');
  write(path.join(root, 'mcp', 'node_modules', 'playwright-core', 'package.json'), '{"version":"2.0.0"}');
  write(path.join(root, 'browser', 'linux-x64.tar.gz'), '');
  write(path.join(root, 'browser', 'linux-x64.tar.gz.version'), '1.0.0\n');
  assert.equal(mcpCurrent(root, path.join(root, 'mcp')), false);
  assert.equal(browserCurrent(root, 'linux-x64'), false);
  write(path.join(root, 'browser', 'linux-x64.tar.gz.version'), '2.0.0\n');
  assert.equal(browserCurrent(root, 'linux-x64'), true);
});
