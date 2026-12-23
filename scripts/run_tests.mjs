#!/usr/bin/env node
// Runs Spirality's whole test suite inside ONE temporary folder of its own,
// and removes that folder at the end, whether the tests passed, failed or
// were interrupted (Ctrl-C, or a stop from the time limit).
//
// Why: tests that call os.tmpdir() make folders and often never remove them;
// about 27,700 `ophandoff-*` folders had piled up on the Mini (SP-663). Here
// the child's TMPDIR points at the runner's folder, so everything a test
// makes lands inside it and goes with it. No test file needs an edit, and a
// test added later is covered too.
//
//   node scripts/run_tests.mjs                 the default test list
//   node scripts/run_tests.mjs -- <cmd> [args]  run another command instead
//                                              (the runner's own test uses it)
//
// The runner removes only the folder it made itself: the path mkdtemp gave
// back, checked to sit directly inside the temporary folder and to carry the
// runner's own name start. A removal that fails prints one line naming the
// folder and never changes the exit code.
//
// Before the folder goes, every process still running from inside it is
// stopped (SP-708): a test that starts a detached lane runner and is itself
// stopped never reaches its own clean-up, and the runner lived on for days. A
// process counts only when its command line names a path under this run's own
// folder; never a name pattern. One line says how many, and the exit code is
// never changed.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FOLDER_PREFIX = 'spirality-tests-';

// The same file list, time limit and output as the old `npm test` line.
export const DEFAULT_TEST_ARGS = [
  '--test',
  '--test-timeout=600000',
  'scripts/*.test.mjs',
  'scripts/lib/*.test.mjs',
  'scripts/hooks/*.test.cjs',
  'scripts/tracker/*.test.mjs',
  'scripts/onboard/*.test.mjs',
  'lib/*.test.mjs',
  'lib/*.test.js',
  'tracker/*.test.mjs',
];

function isOwnFolder(folder, parent) {
  const resolved = path.resolve(folder);
  return path.dirname(resolved) === path.resolve(parent)
    && path.basename(resolved).startsWith(FOLDER_PREFIX);
}

// Stop every process whose command line names a path under `folder` (both
// spellings of it: /var/folders and /private/var/folders are one place).
// Returns how many were stopped. Never touches this process or its parent.
export function stopProcessesUnder(folder, parent, log = (line) => console.error(line)) {
  if (!isOwnFolder(folder, parent)) return 0;
  const real = path.resolve(folder);
  const roots = new Set([real + path.sep]);
  if (real.startsWith('/private/')) roots.add(real.slice('/private'.length) + path.sep);
  else roots.add('/private' + real + path.sep);
  const ps = spawnSync('ps', ['-axo', 'pid=,pgid=,command='], { encoding: 'utf8' });
  if (ps.status !== 0 || !ps.stdout) return 0;
  let stopped = 0;
  for (const line of ps.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const pgid = Number(m[2]);
    if (pid === process.pid || pid === process.ppid) continue;
    if (![...roots].some((r) => m[3].includes(r))) continue;
    try {
      // A runner started detached leads its own group: stop the group, so
      // its sleep and subshells go with it.
      if (pgid === pid && pgid !== process.pid) process.kill(-pgid, 'SIGKILL');
      else process.kill(pid, 'SIGKILL');
      stopped += 1;
    } catch { /* already gone */ }
  }
  if (stopped > 0) log(`run_tests: stopped ${stopped} process(es) still running from ${real}`);
  return stopped;
}

// Remove the folder this runner made. Returns true when it is gone.
export function removeOwnFolder(folder, parent, log = (line) => console.error(line)) {
  const resolved = path.resolve(folder);
  const inside = isOwnFolder(folder, parent);
  if (!inside) {
    log(`run_tests: not removing ${folder}: it is not a folder this runner made`);
    return false;
  }
  try {
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (err) {
    log(`run_tests: could not remove ${resolved}: ${err.message}`);
    return false;
  }
  if (fs.existsSync(resolved)) {
    log(`run_tests: could not remove ${resolved}: it is still there`);
    return false;
  }
  return true;
}

// Run `command args` with TMPDIR (and TMP, TEMP) pointed at a fresh folder
// under `parent`; resolves to the exit code to use.
export function runInTempFolder(command, args, { parent = os.tmpdir(), cwd = process.cwd(), log } = {}) {
  const folder = fs.mkdtempSync(path.join(fs.realpathSync(parent), FOLDER_PREFIX));
  const env = { ...process.env, TMPDIR: folder, TMP: folder, TEMP: folder };
  return new Promise((resolve) => {
    let signalled = null;
    const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
    const forward = (sig) => () => {
      signalled = signalled || sig;
      if (child.exitCode === null && child.signalCode === null) child.kill(sig);
    };
    const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => [sig, forward(sig)]);
    for (const [sig, fn] of handlers) process.on(sig, fn);
    const finish = (code) => {
      for (const [sig, fn] of handlers) process.off(sig, fn);
      const realParent = fs.realpathSync(parent);
      try { stopProcessesUnder(folder, realParent, log); } catch (err) {
        (log || console.error)(`run_tests: could not stop leftover processes: ${err.message}`);
      }
      removeOwnFolder(folder, realParent, log);
      resolve(code);
    };
    child.on('error', (err) => {
      (log || console.error)(`run_tests: could not start ${command}: ${err.message}`);
      finish(1);
    });
    child.on('close', (code, sig) => {
      const s = sig || signalled;
      finish(code !== null ? code : 128 + (os.constants.signals[s] || 1));
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const rest = process.argv.slice(2);
  const dash = rest.indexOf('--');
  const [command, args] = dash >= 0 && rest[dash + 1]
    ? [rest[dash + 1], rest.slice(dash + 2)]
    : [process.execPath, DEFAULT_TEST_ARGS];
  runInTempFolder(command, args).then((code) => process.exit(code));
}
