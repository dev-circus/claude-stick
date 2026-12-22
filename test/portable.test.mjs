import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { adoptHistory, fromStored, historyName, toStored } from '../src/portable.mjs';

function tmp(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'portable-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const mk = (...parts) => {
  const dir = path.join(...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

test('a folder on the stick follows the stick', (t) => {
  const base = tmp(t);
  const stored = toStored(path.join(base, 'a'), path.join(base, 'a', 'projekte', 'app'));
  assert.equal(stored, 'stick:projekte/app');
  assert.equal(fromStored(path.join(base, 'b'), stored), path.join(base, 'b', 'projekte', 'app'));
});

test('a folder outside the stick stays as it is', (t) => {
  const base = tmp(t);
  const outside = mk(base, 'elsewhere');
  assert.equal(toStored(path.join(base, 'stick'), outside), outside);
  assert.equal(fromStored(path.join(base, 'stick'), outside), outside);
});

test('an old full path from another computer is found on the stick again', (t) => {
  const root = tmp(t);
  const here = mk(root, 'projekte', 'app');
  assert.equal(fromStored(root, 'E:\\projekte\\app'), here);
  assert.equal(fromStored(root, '/Volumes/X/projekte/app'), here);
  assert.equal(fromStored(root, '/Volumes/X/projekte/gone'), '/Volumes/X/projekte/gone');
});

test('history moves along when the stick has a new path', async (t) => {
  const base = tmp(t);
  const data = mk(base, 'data');
  const first = mk(base, 'mount-a', 'projekte', 'my app');
  await adoptHistory(data, path.join(base, 'mount-a'), first);
  const old = mk(data, 'projects', historyName(first), 'memory');
  fs.writeFileSync(path.join(old, '..', 'session.jsonl'), 'old');
  fs.writeFileSync(path.join(old, 'note.md'), 'note');

  const second = mk(base, 'mount-b', 'projekte', 'my app');
  const target = mk(data, 'projects', historyName(second));
  fs.writeFileSync(path.join(target, 'other.jsonl'), 'new');
  await adoptHistory(data, path.join(base, 'mount-b'), second);

  assert.equal(fs.readFileSync(path.join(target, 'session.jsonl'), 'utf8'), 'old');
  assert.equal(fs.readFileSync(path.join(target, 'memory', 'note.md'), 'utf8'), 'note');
  assert.equal(fs.readFileSync(path.join(target, 'other.jsonl'), 'utf8'), 'new');
  assert.equal(fs.existsSync(path.join(data, 'projects', historyName(first))), false);
});

test('history of folders outside the stick is left alone', async (t) => {
  const base = tmp(t);
  const data = mk(base, 'data');
  await adoptHistory(data, mk(base, 'stick'), mk(base, 'elsewhere'));
  assert.equal(fs.existsSync(path.join(data, '.stick', 'history.json')), false);
});
