import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanPath, folderLabel } from '../src/portable.mjs';
import { isNewer, latestClaudeVersion, stickAgeDays } from '../src/update.mjs';

test('versions are compared as numbers', () => {
  assert.equal(isNewer('2.1.10', '2.1.9'), true);
  assert.equal(isNewer('2.1.9', '2.1.9'), false);
  assert.equal(isNewer('2.0.9', '2.1.0'), false);
});

test('the update check gives null instead of failing or hanging', async (t) => {
  const answers = { '/good/latest': '2.1.3\n', '/odd/latest': '<html>' };
  const server = http.createServer((req, res) => {
    if (answers[req.url]) res.end(answers[req.url]); // any other address never answers
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await latestClaudeVersion({ base: `${base}/good` }), '2.1.3');
  assert.equal(await latestClaudeVersion({ base: `${base}/odd` }), null);
  assert.equal(await latestClaudeVersion({ base: `${base}/silent`, timeout: 100 }), null);
});

test('the age of the stick is counted in days, unknown gives null', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'age-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(await stickAgeDays(root), null);
  fs.mkdirSync(path.join(root, 'launcher'));
  fs.writeFileSync(path.join(root, 'launcher', 'BUILT_AT'), '2026-01-01T00:00:00.000Z\n');
  assert.equal(await stickAgeDays(root, Date.parse('2026-03-03T01:00:00Z')), 61);
});

test('dragged, quoted and home paths are understood', () => {
  const home = path.join(path.sep, 'home', 'me');
  assert.equal(cleanPath('/Users/me/my\\ app ', { platform: 'darwin' }), '/Users/me/my app');
  assert.equal(cleanPath('"C:\\Users\\me\\my app"', { platform: 'win32' }), 'C:\\Users\\me\\my app');
  assert.equal(cleanPath('C:\\Users\\me', { platform: 'win32' }), 'C:\\Users\\me');
  assert.equal(cleanPath('~/app', { home }), path.join(home, 'app'));
  assert.equal(cleanPath(''), '');
});

test('folders get short names', () => {
  const root = path.join(path.sep, 'stick');
  const home = path.join(path.sep, 'home', 'me');
  assert.equal(folderLabel(root, path.join(root, 'projekte'), home), 'Allgemein (auf dem Stick)');
  assert.equal(folderLabel(root, path.join(root, 'projekte', 'app'), home), 'app (auf dem Stick)');
  assert.equal(folderLabel(root, path.join(home, 'code'), home), path.join('~', 'code'));
});
