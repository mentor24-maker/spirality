// clear_stale_index_lock (scripts/lib/stale_git_lock.sh) against real scratch
// repositories: a bare "origin" and a clone of it, standing in for a project's
// main checkout on the Mini (SP-515).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, symlinkSync, mkdirSync, utimesSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { git, scratchGitEnv } = require('../../lib/scratchGit.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'stale_git_lock.sh');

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
  // origin moves on, so the checkout has something to pull.
  writeFileSync(join(seed, 'b.txt'), 'two\n');
  git(seed, 'add', 'b.txt');
  git(seed, 'commit', '-q', '-m', 'two');
  git(seed, 'push', '-q', 'origin', 'main');
  return { dir, checkout };
}

function lockAt(checkout, { ageMinutes = 60, content = '' } = {}) {
  const lock = join(checkout, '.git', 'index.lock');
  writeFileSync(lock, content);
  const t = new Date(Date.now() - ageMinutes * 60000);
  utimesSync(lock, t, t);
  return lock;
}

// The machine running the tests may hold git processes of other users (a CI
// runner does) that lsof cannot read, and the helper rightly refuses on those.
// A stand-in ps lists only this user's processes, so a test sees only its own.
const REAL_PS = spawnSync('bash', ['-c', 'command -v ps'], { encoding: 'utf8' }).stdout.trim();
const REAL_LSOF = spawnSync('bash', ['-c', 'command -v lsof'], { encoding: 'utf8' }).stdout.trim();
const OWN_PS_DIR = mkdtempSync(join(tmpdir(), 'stale-git-lock-ps-'));
writeFileSync(join(OWN_PS_DIR, 'ps'), `#!/bin/bash\nif [ "$1" = "-axo" ]; then exec "${REAL_PS}" -u "$(id -u)" -o "$2"; fi\nexec "${REAL_PS}" "$@"\n`);
chmodSync(join(OWN_PS_DIR, 'ps'), 0o755);

function run(checkout, env = {}) {
  const r = spawnSync('bash', ['-c', 'source "$1"; clear_stale_index_lock "$2"', 'x', LIB, checkout], {
    encoding: 'utf8',
    env: { ...scratchGitEnv(), PATH: `${OWN_PS_DIR}:${process.env.PATH}`, ...env },
  });
  return { status: r.status, out: r.stdout.trim() };
}

function pull(checkout) {
  return spawnSync('git', ['pull', '-q', '--ff-only', 'origin', 'main'], { cwd: checkout, encoding: 'utf8', env: scratchGitEnv() });
}

test('an old empty lock is cleared, and the pull then succeeds', () => {
  const { checkout } = scratch();
  const lock = lockAt(checkout);
  assert.notEqual(pull(checkout).status, 0, 'the lock blocks the pull');
  const r = run(checkout);
  assert.equal(r.status, 0);
  assert.match(r.out, /^cleared a stale \.git\/index\.lock \(empty, from \d{1,2}:\d{2} [AP]M, no git running here\) — pulling$/);
  assert.equal(existsSync(lock), false);
  assert.equal(pull(checkout).status, 0);
  assert.equal(readFileSync(join(checkout, 'b.txt'), 'utf8'), 'two\n');
});

test('no lock prints nothing and succeeds', () => {
  const { checkout } = scratch();
  assert.deepEqual(run(checkout), { status: 0, out: '' });
});

test('a lock newer than the threshold is left in place', () => {
  const { checkout } = scratch();
  const lock = lockAt(checkout, { ageMinutes: 1 });
  const r = run(checkout);
  assert.equal(r.status, 1);
  assert.match(r.out, /^left \.git\/index\.lock in place: it is newer than 10 minutes$/);
  assert.equal(existsSync(lock), true);
});

test('STALE_GIT_LOCK_MINUTES moves the threshold', () => {
  const { checkout } = scratch();
  const lock = lockAt(checkout, { ageMinutes: 3 });
  assert.equal(run(checkout).status, 1);
  assert.equal(run(checkout, { STALE_GIT_LOCK_MINUTES: '2' }).status, 0);
  assert.equal(existsSync(lock), false);
});

test('a lock with something in it is left in place', () => {
  const { checkout } = scratch();
  const lock = lockAt(checkout, { content: 'x' });
  const r = run(checkout);
  assert.equal(r.status, 1);
  assert.match(r.out, /^left \.git\/index\.lock in place: it is not empty$/);
  assert.equal(existsSync(lock), true);
});

test('a lock while a git process runs in that folder is left in place', async () => {
  const { dir, checkout } = scratch();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const fake = join(bin, 'git');
  // A stand-in process whose program is named git: a link to node, since a
  // copied system binary is killed by macOS.
  symlinkSync(process.execPath, fake);
  const lock = lockAt(checkout);
  const child = spawn(fake, ['-e', 'setTimeout(() => {}, 30000)'], { cwd: checkout, stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const r = run(checkout);
    assert.equal(r.status, 1);
    assert.match(r.out, new RegExp(`^left \\.git/index\\.lock in place: a git process \\(pid ${child.pid}\\) is running here$`));
    assert.equal(existsSync(lock), true);
  } finally {
    const gone = new Promise((r) => child.once('exit', r));
    child.kill();
    await gone;
  }
  assert.equal(run(checkout).status, 0, 'cleared once that process is gone');
});

test('a lock is left in place when git cannot be looked for (no lsof)', () => {
  const { dir, checkout } = scratch();
  const lock = lockAt(checkout);
  // A PATH holding the tools the helper needs, and no lsof.
  const bin = join(dir, 'nolsof');
  mkdirSync(bin);
  for (const tool of ['ps', 'awk', 'sed', 'head', 'find', 'stat', 'date', 'git', 'kill', 'rm', 'dirname', 'tr', 'bash']) {
    const found = spawnSync('bash', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    if (found.startsWith('/')) symlinkSync(found, join(bin, tool));
  }
  const r = run(checkout, { PATH: bin });
  assert.equal(r.status, 1);
  assert.match(r.out, /^left \.git\/index\.lock in place: could not check for a running git \(lsof not found\)$/);
  assert.equal(existsSync(lock), true);
});

test('a git whose program sits under a folder with a space is still seen', async () => {
  const { dir, checkout } = scratch();
  const spaced = join(dir, 'GitHub Desktop', 'bin');
  mkdirSync(spaced, { recursive: true });
  symlinkSync(process.execPath, join(spaced, 'git'));
  const lock = lockAt(checkout);
  const child = spawn(join(spaced, 'git'), ['-e', 'setTimeout(() => {}, 30000)'], { cwd: checkout, stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 300));
    const r = run(checkout);
    assert.equal(r.status, 1);
    assert.match(r.out, new RegExp(`a git process \\(pid ${child.pid}\\) is running here$`));
    assert.equal(existsSync(lock), true);
  } finally {
    await stop(child);
  }
});

// A folder of stand-in tools, put ahead of the real PATH.
function standIns(dir, tools) {
  const bin = join(dir, 'standins');
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(tools)) {
    const f = join(bin, name);
    writeFileSync(f, `#!/bin/bash\n${body}\n`);
    chmodSync(f, 0o755);
  }
  return `${bin}:${OWN_PS_DIR}:${process.env.PATH}`;
}

// Stand-in lsof that behaves as given for one pid and is the real lsof for every
// other, so a git of this user running elsewhere cannot change a test's result.
function lsofFor(pid, body) {
  return `case " $* " in *" ${pid} "*) ${body};; esac\nexec "${REAL_LSOF}" "$@"`;
}

async function stop(child) {
  const gone = new Promise((r) => child.once('exit', r));
  child.kill();
  await gone;
}

function liveFakeGit(dir) {
  const bin = join(dir, 'fakegit');
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, 'git'));
  return spawn(join(bin, 'git'), ['-e', 'setTimeout(() => {}, 30000)'], { cwd: dir, stdio: 'ignore' });
}

test('a git lsof cannot read (another user\'s) is not treated as gone', async () => {
  const { dir, checkout } = scratch();
  const lock = lockAt(checkout);
  const child = liveFakeGit(dir);
  try {
    await new Promise((r) => setTimeout(r, 300));
    // lsof prints nothing for a process it may not look at; the process is alive.
    const r = run(checkout, { PATH: standIns(dir, { lsof: lsofFor(child.pid, 'exit 1') }) });
    assert.equal(r.status, 1);
    assert.match(r.out, new RegExp(`could not check for a running git \\(lsof could not read git pid ${child.pid}\\)$`));
    assert.equal(existsSync(lock), true);
  } finally {
    await stop(child);
  }
});

test('a zombie git (dead, not yet reaped) is not a running git', async () => {
  const { dir, checkout } = scratch();
  const lock = lockAt(checkout);
  const child = liveFakeGit(dir);
  try {
    await new Promise((r) => setTimeout(r, 300));
    // Stand-ins: lsof cannot read the pid, and ps says it is a zombie.
    const path = standIns(dir, {
      lsof: lsofFor(child.pid, 'exit 1'),
      ps: `case " $* " in *" -o stat= -p ${child.pid} "*) echo Z; exit 0;; esac\nexec "${REAL_PS}" "$@"`,
    });
    const r = run(checkout, { PATH: path });
    assert.equal(r.status, 0);
    assert.match(r.out, /^cleared a stale \.git\/index\.lock/);
    assert.equal(existsSync(lock), false);
  } finally {
    await stop(child);
  }
});

test('a git folder spelled with other capitals is still the same checkout', async () => {
  const { dir, checkout } = scratch();
  const lock = lockAt(checkout);
  const child = liveFakeGit(dir);
  try {
    await new Promise((r) => setTimeout(r, 300));
    const shouted = realpathSync(checkout).toUpperCase();
    const r = run(checkout, { PATH: standIns(dir, { lsof: lsofFor(child.pid, `echo "n${shouted}"; exit 0`) }) });
    assert.equal(r.status, 1);
    assert.match(r.out, /is running here$/);
    assert.equal(existsSync(lock), true);
  } finally {
    await stop(child);
  }
});

test('a lock is left in place when the working tree cannot be checked', () => {
  const { dir, checkout } = scratch();
  const lock = lockAt(checkout);
  const r = run(checkout, { PATH: standIns(dir, { git: 'exit 1' }) });
  assert.equal(r.status, 1);
  assert.match(r.out, /^left \.git\/index\.lock in place: could not check the working tree$/);
  assert.equal(existsSync(lock), true);
});

test('a lock in a checkout with a changed file is left in place', () => {
  const { checkout } = scratch();
  writeFileSync(join(checkout, 'a.txt'), 'changed\n');
  const lock = lockAt(checkout);
  const r = run(checkout);
  assert.equal(r.status, 1);
  assert.match(r.out, /working tree is not clean/);
  assert.equal(existsSync(lock), true);
});

test('only index.lock is touched', () => {
  const { checkout } = scratch();
  lockAt(checkout);
  const other = join(checkout, '.git', 'HEAD.lock');
  writeFileSync(other, '');
  run(checkout);
  assert.equal(existsSync(other), true);
});

test('both runners source the helper and call it before their pull', () => {
  for (const f of ['run_relay.sh', 'loop_runner.sh']) {
    const src = readFileSync(join(HERE, '..', f), 'utf8');
    assert.match(src, /source "\$REPO\/scripts\/lib\/stale_git_lock\.sh"/, f);
    const call = src.indexOf('clear_stale_index_lock "$PWD"');
    const pullAt = src.indexOf('git pull -q --ff-only origin main');
    assert.ok(call > 0 && pullAt > call, `${f} clears before it pulls`);
  }
});
