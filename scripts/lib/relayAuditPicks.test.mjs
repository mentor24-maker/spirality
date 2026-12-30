// The relay's audit picks step (scripts/lib/relay_audit_picks.sh, SP-855),
// run for real against a scratch checkout with stand-in scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'relay_audit_picks.sh');
const REPO = join(HERE, '..', '..');

function scratch() {
  const repo = mkdtempSync(join(tmpdir(), 'relay-audit-picks-'));
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(join(HERE, '..', 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  writeFileSync(join(repo, 'calls'), '');
  writeFileSync(join(repo, 'scripts', 'audit_picks.mjs'), `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(join(repo, 'calls'))}, 'check ' + process.argv.slice(2).join(' ') + '\\n');\nconsole.log('stand-in said hello');\nprocess.exit(Number(process.env.CHECK_EXIT || 0));\n`);
  writeFileSync(join(repo, 'scripts', 'report_job_failure.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';\nconst a = process.argv.slice(2);\nappendFileSync(${JSON.stringify(join(repo, 'calls'))}, 'report ' + a.join(' ').replace(/--log \\S+/, '--log LOG') + '\\n');\nif (a.includes('--log')) { const log = a[a.indexOf('--log') + 1];\nappendFileSync(${JSON.stringify(join(repo, 'calls'))}, 'logholds ' + readFileSync(log, 'utf8').includes('stand-in said hello') + '\\n'); }\n`);
  chmodSync(join(repo, 'scripts', 'run_with_time_limit.sh'), 0o755);
  return { repo, calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean) };
}

function step(s, args = [], env = {}) {
  return spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_audit_picks "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', ...args], { encoding: 'utf8', env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', ...env } });
}

test('the step runs the check from the checkout and returns 0', () => {
  const s = scratch();
  const r = step(s);
  assert.deepEqual(s.calls().slice(0, 2), ['check ', 'report --job audit-picks --clear']);
  assert.match(r.stdout, /stand-in said hello/);
  assert.match(r.stdout, /returned 0/);
  assert.doesNotMatch(r.stdout, /FAILED/);
});

test('a good pass clears the failed-job reminder; a failed pass and a dry run do not', () => {
  assert.ok(step(scratch()).stdout.includes('returned 0'));
  const failed = scratch();
  step(failed, [], { CHECK_EXIT: '1' });
  assert.ok(!failed.calls().some((c) => c.includes('--clear')));
  const dry = scratch();
  step(dry, ['--dry-run']);
  assert.ok(!dry.calls().some((c) => c.includes('--clear')));
});

test('a dry run passes --dry-run', () => {
  const s = scratch();
  step(s, ['--dry-run']);
  assert.deepEqual(s.calls(), ['check --dry-run']);
});

test('a failed check is named, raises the failed-job alarm with its output as the log, and never fails the relay', () => {
  const s = scratch();
  const r = step(s, [], { CHECK_EXIT: '1' });
  assert.match(r.stdout, /\[relay\] audit-picks FAILED \(exit 1;/);
  assert.match(r.stdout, /returned 0/);
  assert.deepEqual(s.calls().slice(1), ['report --job audit-picks --status 1 --log LOG', 'logholds true']);
});

test('a failed dry run raises no alarm', () => {
  const s = scratch();
  const r = step(s, ['--dry-run'], { CHECK_EXIT: '1' });
  assert.match(r.stdout, /FAILED/);
  assert.deepEqual(s.calls(), ['check --dry-run']);
});

test('a release with no audit picks script is skipped with one line, no alarm, no failure', () => {
  const s = scratch();
  rmSync(join(s.repo, 'scripts', 'audit_picks.mjs'));
  const r = step(s, [], { CHECK_EXIT: '1' });
  assert.match(r.stdout, /this release has no audit-picks step yet/);
  assert.match(r.stdout, /returned 0/);
  assert.doesNotMatch(r.stdout, /FAILED/);
  assert.deepEqual(s.calls(), []);
});

test('run_relay.sh sources the step and runs it before the queue watchdogs', () => {
  const sh = readFileSync(join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  assert.match(sh, /source "\$REPO\/scripts\/lib\/relay_audit_picks\.sh"/);
  const at = sh.indexOf('run_relay_audit_picks "$RUN_DIR"');
  assert.ok(at > sh.indexOf('run_relay_pr_files "$RUN_DIR"'));
  assert.ok(at < sh.indexOf('run_relay_queue_watchdogs "$RUN_DIR"'));
  assert.ok(at < sh.lastIndexOf('END relay —'), 'before the END line');
});
