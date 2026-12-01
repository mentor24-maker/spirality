// The relay's daily worktree clean-up (scripts/lib/relay_worktree_cleanup.sh,
// SP-444), run for real against a scratch checkout with a stand-in `npm` on
// the PATH that records what it was asked, prints what it is told and exits
// as told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'relay_worktree_cleanup.sh');
const REPO = join(HERE, '..', '..');
const DAY = 86400;

function scratch() {
  const repo = mkdtempSync(join(tmpdir(), 'relay-worktree-cleanup-'));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'bin'));
  mkdirSync(join(repo, 'logs'));
  copyFileSync(join(HERE, '..', 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  writeFileSync(join(repo, 'bin', 'npm'), [
    '#!/bin/sh',
    `echo "$(pwd) $*" >> "${join(repo, 'calls')}"`,
    '[ -n "${NPM_SLEEP:-}" ] && sleep "$NPM_SLEEP"',
    'echo "removed wt-one (branch wt-one deleted)"',
    'echo "kept wt-two: ACTIVE"',
    'echo "${NPM_COUNT:-1 removed, 1 kept, 0 failed}"',
    'echo "  tracker: 2 request(s) this run" >&2',
    'exit "${NPM_EXIT:-0}"',
    '',
  ].join('\n'));
  chmodSync(join(repo, 'bin', 'npm'), 0o755);
  writeFileSync(join(repo, 'calls'), '');
  const stamp = join(repo, 'logs', 'proj-relay.worktree-cleanup');
  const log = join(repo, 'logs', 'proj-worktree-cleanup.log');
  return {
    repo, stamp, log,
    calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean),
    stampValue: () => (existsSync(stamp) ? Number(readFileSync(stamp, 'utf8').trim()) : null),
  };
}

function step(s, args = [], env = {}, limit = '30') {
  return spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_worktree_cleanup "$@"; echo "returned $?"', 'x', LIB, s.repo, limit, s.stamp, s.log, ...args], {
    encoding: 'utf8',
    // A one-second poll, so a run that finished at once is not held 15 seconds.
    env: { ...process.env, PATH: `${join(s.repo, 'bin')}:${process.env.PATH}`, RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2', ...env },
  });
}

const now = () => Math.floor(Date.now() / 1000);

test('with no stamp it runs stale-worktrees --remove from the checkout, prints one count line and writes the stamp', () => {
  const s = scratch();
  const before = now();
  const r = step(s);
  assert.equal(s.calls().length, 1);
  assert.match(s.calls()[0], /relay-worktree-cleanup-.* run --silent clickup -- stale-worktrees --remove$/);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.deepEqual(lines.length, 2, r.stdout);
  assert.match(lines[0], /^\[relay\] worktrees: 1 removed, 1 kept, 0 failed \(each worktree's line is in .*proj-worktree-cleanup\.log\)$/);
  assert.equal(lines[1], 'returned 0');
  assert.ok(s.stampValue() >= before, 'the stamp is the time it finished');
  // Each worktree's line, and the command's stderr, are in the log file, not the relay log.
  const log = readFileSync(s.log, 'utf8');
  assert.match(log, /removed wt-one/);
  assert.match(log, /kept wt-two/);
  assert.match(log, /tracker: 2 request/);
  assert.doesNotMatch(r.stdout, /wt-one|tracker:/);
});

test('within 24 hours of the last finished run it runs nothing and prints nothing', () => {
  const s = scratch();
  writeFileSync(s.stamp, `${now() - DAY + 120}\n`);
  const r = step(s);
  assert.equal(s.calls().length, 0);
  assert.equal(r.stdout, 'returned 0\n');
  assert.equal(r.stderr, '');
  assert.equal(existsSync(s.log), false);
});

test('more than 24 hours after the last finished run it runs again and moves the stamp on', () => {
  const s = scratch();
  const old = now() - DAY - 60;
  writeFileSync(s.stamp, `${old}\n`);
  const r = step(s);
  assert.equal(s.calls().length, 1);
  assert.match(r.stdout, /\[relay\] worktrees: 1 removed/);
  assert.ok(s.stampValue() > old);
});

test('an unreadable or future stamp counts as due', () => {
  for (const value of ['not a time\n', `${now() + 3600}\n`]) {
    const s = scratch();
    writeFileSync(s.stamp, value);
    step(s);
    assert.equal(s.calls().length, 1, `stamp ${JSON.stringify(value)}`);
  }
});

test('a failure is one line naming the step and its exit code, writes no stamp and never fails the relay', () => {
  const s = scratch();
  const r = step(s, [], { NPM_EXIT: '1', NPM_COUNT: '3 removed, 2 kept, 1 failed' });
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 2, r.stdout);
  assert.match(lines[0], /^\[relay\] worktrees: the clean-up FAILED \(exit 1; 3 removed, 2 kept, 1 failed; each worktree's line is in /);
  assert.equal(lines[1], 'returned 0');
  assert.equal(s.stampValue(), null);
  // So the next wake tries again.
  step(s);
  assert.equal(s.calls().length, 2);
});

test('a run past its time limit is stopped, says so with exit 124, and writes no stamp', () => {
  const s = scratch();
  const r = step(s, [], { NPM_SLEEP: '10' }, '1');
  assert.match(r.stdout, /\[relay\] worktrees: the clean-up FAILED \(exit 124: it ran past its 1s limit and was stopped/);
  assert.match(r.stdout, /returned 0/);
  assert.equal(s.stampValue(), null);
});

test('a dry run passes --dry-run, runs whatever the stamp says, and writes neither the stamp nor the log', () => {
  const s = scratch();
  const fresh = now() - 60;
  writeFileSync(s.stamp, `${fresh}\n`);
  const r = step(s, ['--dry-run'], { NPM_COUNT: '5 would be removed, 1 kept, 0 failed' });
  assert.equal(s.calls().length, 1);
  assert.match(s.calls()[0], /stale-worktrees --remove --dry-run$/);
  assert.match(r.stdout, /^\[relay\] worktrees: 5 would be removed, 1 kept, 0 failed \(a dry run: nothing removed, nothing written\)$/m);
  assert.equal(s.stampValue(), fresh);
  assert.equal(existsSync(s.log), false);
});

test('a failed dry run shows the command\'s own words, since it keeps no log', () => {
  const s = scratch();
  const r = step(s, ['--dry-run'], { NPM_EXIT: '1' });
  assert.match(r.stdout, /the clean-up FAILED \(exit 1;/);
  assert.match(r.stdout, /\[relay\] worktrees said: kept wt-two: ACTIVE/);
  assert.match(r.stdout, /returned 0/);
});

test('run_relay.sh sources the step and runs it after the watchdogs, before the release is finished and the END line', () => {
  const sh = readFileSync(join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  assert.match(sh, /source "\$REPO\/scripts\/lib\/relay_worktree_cleanup\.sh"/);
  const at = sh.indexOf('run_relay_worktree_cleanup "$RUN_DIR"');
  assert.ok(at > 0, 'it is called');
  assert.ok(at > sh.indexOf('run_relay_queue_watchdogs "$RUN_DIR"'), 'after the watchdogs');
  assert.ok(at < sh.indexOf('releaseCheckout.mjs" finish'), 'before the release checkout is finished');
  assert.ok(at < sh.lastIndexOf('END relay —'), 'before the END line');
  assert.match(sh, /RELAY_WORKTREE_CLEANUP_LIMIT_SECONDS:-900/);
  assert.match(sh, /"\$LOG_DIR\/\$SLUG-relay\.worktree-cleanup" "\$LOG_DIR\/\$SLUG-worktree-cleanup\.log" \$\{DRY_RUN:\+--dry-run\}/);
});
