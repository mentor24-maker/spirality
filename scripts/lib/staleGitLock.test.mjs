// clear_stale_index_lock (scripts/lib/stale_git_lock.sh) against real scratch
// repositories: a bare "origin" and a clone of it standing in for a project's
// main checkout, with a crashed git's index.lock left behind (SP-515).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, utimesSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { git, scratchGitEnv } = require('../../lib/scratchGit.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'stale_git_lock.sh');

// origin with a main; a clone one commit behind it.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'stale-git-lock-'));
  const origin = join(dir, 'origin.git');
  const seed = join(dir, 'seed');
  const checkout = join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'init', '-q', '-b', 'main', seed);
  writeFileSync(join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', 'a.txt');
  git(seed, 'commit', '-q', '-m', 'one');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  git(dir, 'clone', '-q', origin, checkout);
  writeFileSync(join(seed, 'b.txt'), 'two\n');
  git(seed, 'add', 'b.txt');
  git(seed, 'commit', '-q', '-m', 'two');
  git(seed, 'push', '-q', 'origin', 'main');
  return { dir, checkout };
}

function leaveLock(checkout, { ageMinutes, content = '' }) {
  const lock = join(checkout, '.git', 'index.lock');
  writeFileSync(lock, content);
  const when = new Date(Date.now() - ageMinutes * 60_000);
  utimesSync(lock, when, when);
  return lock;
}

function run(checkout, env = {}) {
  const r = spawnSync('bash', ['-c', `source "${LIB}" && clear_stale_index_lock "$1"`, 'x', checkout], {
    env: { ...scratchGitEnv(process.env), ...env },
    encoding: 'utf8',
  });
  return { code: r.status, said: r.stdout.trim() };
}

function pull(checkout) {
  return spawnSync('git', ['pull', '-q', '--ff-only', 'origin', 'main'], {
    cwd: checkout, env: scratchGitEnv(process.env), encoding: 'utf8',
  });
}

test('an old empty lock is cleared and the pull then succeeds', () => {
  const { checkout } = scratch();
  const lock = leaveLock(checkout, { ageMinutes: 90 });
  assert.notEqual(pull(checkout).status, 0, 'the lock blocks the pull first');
  const { code, said } = run(checkout);
  assert.equal(code, 0);
  assert.match(said, /^cleared a stale \.git\/index\.lock \(empty, from \d{1,2}:\d{2} (AM|PM), no git running here\) — pulling$/);
  assert.equal(existsSync(lock), false);
  assert.equal(pull(checkout).status, 0);
  assert.ok(existsSync(join(checkout, 'b.txt')));
});

test('a lock younger than the threshold is left in place', () => {
  const { checkout } = scratch();
  const lock = leaveLock(checkout, { ageMinutes: 1 });
  const { code, said } = run(checkout);
  assert.equal(code, 1);
  assert.match(said, /^left \.git\/index\.lock in place: it is only \d+ minute\(s\) old/);
  assert.ok(existsSync(lock));
  assert.notEqual(pull(checkout).status, 0);
});

test('STALE_GIT_LOCK_MINUTES moves the threshold', () => {
  const { checkout } = scratch();
  const lock = leaveLock(checkout, { ageMinutes: 5 });
  assert.equal(run(checkout).code, 1);
  assert.equal(run(checkout, { STALE_GIT_LOCK_MINUTES: '2' }).code, 0);
  assert.equal(existsSync(lock), false);
});

test('a lock with something in it is left in place', () => {
  const { checkout } = scratch();
  const lock = leaveLock(checkout, { ageMinutes: 90, content: 'x' });
  const { code, said } = run(checkout);
  assert.equal(code, 1);
  assert.match(said, /^left \.git\/index\.lock in place: it is not empty/);
  assert.ok(existsSync(lock));
});

test('a lock while a git process runs in that folder is left in place', async () => {
  const { checkout } = scratch();
  // A real git process waiting on its input (fast-import), with the checkout as its folder.
  const child = spawn('git', ['fast-import', '--quiet'], { cwd: checkout, stdio: ['pipe', 'ignore', 'ignore'], env: scratchGitEnv(process.env) });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const lock = leaveLock(checkout, { ageMinutes: 90 });
    const { code, said } = run(checkout);
    assert.equal(code, 1);
    assert.match(said, new RegExp(`^left \\.git/index\\.lock in place: a git process \\(pid ${child.pid}\\) is running here$`));
    assert.ok(existsSync(lock));
  } finally {
    child.kill();
  }
});

test('no lock means no output and nothing done', () => {
  const { checkout } = scratch();
  assert.deepEqual(run(checkout), { code: 2, said: '' });
});

test('only index.lock is touched: another lock stays', () => {
  const { checkout } = scratch();
  const other = join(checkout, '.git', 'HEAD.lock');
  writeFileSync(other, '');
  const old = new Date(Date.now() - 90 * 60_000);
  utimesSync(other, old, old);
  leaveLock(checkout, { ageMinutes: 90 });
  assert.equal(run(checkout).code, 0);
  assert.ok(existsSync(other));
});

test('both runners source the helper and call it before their pull', () => {
  for (const file of ['run_relay.sh', 'loop_runner.sh']) {
    const src = readFileSync(join(HERE, '..', file), 'utf8');
    const source = src.indexOf('lib/stale_git_lock.sh"');
    const call = src.indexOf('clear_stale_index_lock "$PROJECT"');
    const pullAt = src.indexOf('git pull -q --ff-only origin main', call);
    assert.ok(source > 0, `${file} sources the helper`);
    assert.ok(call > source, `${file} calls it after sourcing`);
    assert.ok(pullAt > call, `${file} pulls after calling it`);
  }
});
