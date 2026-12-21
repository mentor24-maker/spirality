#!/usr/bin/env node
// Runs `node --test` with a temporary folder of its own, and removes that
// folder when the run ends: passed, failed or interrupted.
//
// Tests make temporary folders and many never removed them, and the loops run
// the suite all day, so the machine's temporary folder filled up. Pointing the
// run's TMPDIR at one folder covers every test, including ones written later,
// with no clean-up code in any of them. Only the folder made here is removed, and
// any process still running out of it is stopped first.
//
// What this cannot reach: a program a test starts with a cleared environment
// (it lands outside), and a run killed with SIGKILL (nothing runs afterwards).
//
// Usage: node scripts/run_tests.mjs <anything `node --test` takes>

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

const folder = mkdtempSync(join(tmpdir(), 'spirality-tests-'));

// A test may start a program in a session of its own (a stand-in lane runner).
// An interrupted or failed run leaves it going, writing into the folder. Only a
// process whose command names this run's folder is stopped, and its group when
// it leads one, so nothing this run did not start is touched.
function stopLeftovers() {
  const ps = spawnSync('ps', ['-A', '-ww', '-o', 'pid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  for (const line of (ps.stdout ?? '').split('\n')) {
    const found = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!found || !found[3].includes(folder)) continue;
    const [pid, group] = [Number(found[1]), Number(found[2])];
    try {
      process.kill(pid === group ? -pid : pid, 'SIGKILL');
    } catch (err) {
      if (err.code !== 'ESRCH') console.error(`run_tests: could not stop process ${pid}: ${err.message}`);
    }
  }
}

function removeFolder() {
  stopLeftovers();
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (err) {
    // Reported, never fatal: a passing run stays passing.
    console.error(`run_tests: could not remove the temporary folder ${folder}: ${err.message}`);
  }
}

// A signal must not end this process before the folder is gone, so each one is
// handed to the test run and the clean-up waits for that run to exit.
let interrupted = null;
let child = null;
for (const signal of SIGNALS) {
  process.on(signal, () => {
    interrupted = signal;
    child?.kill(signal);
  });
}

child = spawn(process.execPath, ['--test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, TMPDIR: folder, TMP: folder, TEMP: folder },
});

child.on('error', (err) => {
  console.error(`run_tests: could not start the tests: ${err.message}`);
  removeFolder();
  process.exit(1);
});

child.on('exit', (code, signal) => {
  removeFolder();
  const ended = signal ?? interrupted;
  if (!ended) process.exit(code);
  // End the way an interrupted `node --test` would have, so callers see it.
  for (const s of SIGNALS) process.removeAllListeners(s);
  process.exitCode = 128 + constants.signals[ended];
  process.kill(process.pid, ended);
});
