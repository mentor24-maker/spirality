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

// SP-708: a process a test left running under the run's folder is stopped.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitGone(pid) { for (let i = 0; i < 100 && alive(pid); i += 1) await sleep(50); }
// The child starts a detached sleeper from a script inside its TMPDIR and
// prints the pid; `outside` is a look-alike started by the test, elsewhere.
const LEAK = `const fs=require('fs'),os=require('os'),p=require('path'),cp=require('child_process');
const f=p.join(os.tmpdir(),'sleeper.js');fs.writeFileSync(f,'setInterval(()=>{},1000)');
const c=cp.spawn(process.execPath,[f],{detached:true,stdio:'ignore'});c.unref();
console.log('pid '+c.pid);`;
function lookAlike(parent) {
  const dir = path.join(parent, 'outside');
  fs.mkdirSync(dir);
  const f = path.join(dir, 'sleeper.js');
  fs.writeFileSync(f, 'setInterval(()=>{},1000)');
  return spawn(process.execPath, [f], { stdio: 'ignore' });
}

test('a normal end stops a process left running under the folder, and only that one', async () => {
  const parent = makeParent();
  const other = lookAlike(parent);
  const r = runner(parent, [process.execPath, '-e', LEAK + 'process.exit(3)']);
  let pid = 0;
  try {
    pid = Number(/pid (\d+)/.exec(r.stdout)[1]);
    assert.equal(r.status, 3);
    await waitGone(pid);
    assert.equal(alive(pid), false);
    assert.equal(alive(other.pid), true);
    assert.match(r.stderr, /stopped 1 process\(es\) still running from /);
  } finally { other.kill('SIGKILL'); try { process.kill(pid, 'SIGKILL'); } catch {} }
  fs.rmSync(parent, { recursive: true });
});

test('a run with nothing left prints no stopped line', () => {
  const parent = makeParent();
  const r = runner(parent, [process.execPath, '-e', FILL]);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stderr, /stopped/);
  fs.rmSync(parent, { recursive: true });
});

test('a run sent SIGTERM mid-run stops the process left under the folder', async () => {
  const parent = makeParent();
  const other = lookAlike(parent);
  const child = spawn(process.execPath, [RUNNER, '--', process.execPath, '-e',
    LEAK + "setInterval(()=>{},1000)"], {
    env: { ...process.env, TMPDIR: parent }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  for (let i = 0; i < 250 && !/pid \d+/.test(out); i += 1) await sleep(20);
  assert.match(out, /pid \d+/, 'child did not start');
  const pid = Number(/pid (\d+)/.exec(out)[1]);
  const done = new Promise((resolve) => child.on('close', resolve));
  child.kill('SIGTERM');
  const code = await done;
  try {
    assert.equal(code, 128 + os.constants.signals.SIGTERM);
    await waitGone(pid);
    assert.equal(alive(pid), false);
    assert.equal(alive(other.pid), true);
    assert.match(err, /stopped 1 process\(es\)/);
  } finally { other.kill('SIGKILL'); try { process.kill(pid, 'SIGKILL'); } catch {} }
  fs.rmSync(parent, { recursive: true });
});

// SP-708 review: a test process that outlives the stop and starts a detached
// sleeper under the folder AFTER the signal must not leave it behind.
test('a late sleeper started after SIGTERM is stopped and the folder removed', async () => {
  const parent = makeParent();
  const other = lookAlike(parent);
  const LATE = `const fs=require('fs'),os=require('os'),p=require('path'),cp=require('child_process');
const f=p.join(os.tmpdir(),'late.js');fs.writeFileSync(f,'setInterval(()=>{},1000)');
process.on('SIGTERM',()=>{setTimeout(()=>{const c=cp.spawn(process.execPath,[f],{detached:true,stdio:'ignore'});c.unref();process.exit(0);},150);});
console.log('ready');setInterval(()=>{},1000)`;
  const child = spawn(process.execPath, [RUNNER, '--', process.execPath, '-e', LATE], {
    env: { ...process.env, TMPDIR: parent }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  for (let i = 0; i < 250 && !/ready/.test(out); i += 1) await sleep(20);
  assert.match(out, /ready/, 'child did not start');
  const done = new Promise((resolve) => child.on('close', resolve));
  child.kill('SIGTERM');
  await done;
  try {
    await sleep(600);
    const ps = spawnSync('ps', ['-axo', 'command'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.doesNotMatch(ps.stdout, /spirality-tests-[^ ]*\/late\.js/);
    assert.equal(alive(other.pid), true);
    assert.deepEqual(fs.readdirSync(parent).filter((n) => n.startsWith('spirality-tests-')), []);
  } finally { other.kill('SIGKILL'); }
  fs.rmSync(parent, { recursive: true });
});
