// SP-663: the test runner gives the suite one temporary folder and removes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLDER_PREFIX, removeOwnFolder } from './run_tests.mjs';

const RUNNER = fileURLToPath(new URL('./run_tests.mjs', import.meta.url));

// A parent folder of our own, so counting its entries is exact.
function makeParent() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'runtests-parent-'));
}
function runner(parent, childArgs, opts = {}) {
  return spawnSync(process.execPath, [RUNNER, '--', ...childArgs], {
    env: { ...process.env, TMPDIR: parent }, encoding: 'utf8', ...opts,
  });
}
const FILL = `const fs=require('fs'),os=require('os'),p=require('path');
const d=fs.mkdtempSync(p.join(os.tmpdir(),'leftover-'));fs.writeFileSync(p.join(d,'f'),'x');`;

test('a passing run leaves nothing behind and exits 0', () => {
  const parent = makeParent();
  const r = runner(parent, [process.execPath, '-e', FILL]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(parent), []);
  fs.rmSync(parent, { recursive: true });
});

test('a failing run leaves nothing behind and exits non-zero', () => {
  const parent = makeParent();
  const r = runner(parent, [process.execPath, '-e', FILL + 'process.exit(3)']);
  assert.equal(r.status, 3);
  assert.deepEqual(fs.readdirSync(parent), []);
  fs.rmSync(parent, { recursive: true });
});

test('a run stopped with Ctrl-C leaves nothing behind', async () => {
  const parent = makeParent();
  const child = spawn(process.execPath, [RUNNER, '--', process.execPath, '-e',
    FILL + "console.log('ready');setInterval(()=>{},1000)"], {
    env: { ...process.env, TMPDIR: parent }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const done = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  child.kill('SIGINT');
  const code = await done;
  assert.notEqual(code, 0);
  assert.deepEqual(fs.readdirSync(parent), []);
  fs.rmSync(parent, { recursive: true });
});

test('the folder it makes is the child\'s TMPDIR and carries the runner\'s name', () => {
  const parent = makeParent();
  const r = runner(parent, [process.execPath, '-e', 'console.log(process.env.TMPDIR)']);
  const seen = r.stdout.trim();
  assert.equal(path.dirname(seen), fs.realpathSync(parent));
  assert.ok(path.basename(seen).startsWith(FOLDER_PREFIX));
  fs.rmSync(parent, { recursive: true });
});

test('it removes only its own folder, never a neighbour or the parent', () => {
  const parent = makeParent();
  const neighbour = path.join(parent, 'other-folder');
  fs.mkdirSync(neighbour);
  const r = runner(parent, [process.execPath, '-e', FILL]);
  assert.equal(r.status, 0);
  assert.deepEqual(fs.readdirSync(parent), ['other-folder']);
  const lines = [];
  assert.equal(removeOwnFolder(neighbour, parent, (l) => lines.push(l)), false);
  assert.equal(removeOwnFolder(parent, os.tmpdir(), (l) => lines.push(l)), false);
  assert.ok(fs.existsSync(neighbour) && fs.existsSync(parent));
  assert.equal(lines.length, 2);
  fs.rmSync(parent, { recursive: true });
});

test('a removal that fails prints one line naming the folder and is not an error', () => {
  const parent = makeParent();
  const folder = path.join(parent, FOLDER_PREFIX + 'x');
  fs.mkdirSync(folder);
  const lines = [];
  const real = fs.rmSync;
  fs.rmSync = () => { throw new Error('boom'); };
  try {
    assert.equal(removeOwnFolder(folder, parent, (l) => lines.push(l)), false);
  } finally { fs.rmSync = real; }
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(folder));
  fs.rmSync(parent, { recursive: true });
});
