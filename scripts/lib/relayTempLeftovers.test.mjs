// The relay's daily temporary-folder sweep (scripts/lib/relay_temp_leftovers.sh,
// SP-664), run for real against a scratch checkout whose temp_leftovers.mjs is a
// stand-in that records its arguments and prints and exits as told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'relay_temp_leftovers.sh');

function scratch(t) {
  const repo = mkdtempSync(join(tmpdir(), 'relay-temp-leftovers-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'logs'));
  copyFileSync(join(HERE, '..', 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  writeFileSync(join(repo, 'scripts', 'temp_leftovers.mjs'), [
    "import { appendFileSync } from 'node:fs';",
    `appendFileSync(${JSON.stringify(join(repo, 'calls'))}, process.argv.slice(2).join(' ') + '\\n');`,
    `import { existsSync } from 'node:fs';`,
    `if (process.env.SWEEP_STAMP_AT) appendFileSync(${JSON.stringify(join(repo, 'seen'))}, 'stamp present: ' + existsSync(process.env.SWEEP_STAMP_AT) + '\\n');`,
    "console.log('ophandoff-: 3 removed, 1 kept');",
    "if (process.env.SWEEP_COUNT !== '') console.log(process.env.SWEEP_COUNT ?? '3 removed, 1 kept, 0 failed, 12 MB recovered');",
    "process.exit(Number(process.env.SWEEP_EXIT ?? 0));",
    '',
  ].join('\n'));
  writeFileSync(join(repo, 'calls'), '');
  const stamp = join(repo, 'logs', 'proj-relay.temp-leftovers');
  const log = join(repo, 'logs', 'proj-temp-leftovers.log');
  return { repo, stamp, log, calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean) };
}

function step(s, args = [], env = {}, limit = '30') {
  return spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_temp_leftovers "$@"; echo "returned $?"', 'x', LIB, s.repo, limit, s.stamp, s.log, '/agents', ...args], {
    encoding: 'utf8',
    env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2', ...env },
  });
}

const now = () => Math.floor(Date.now() / 1000);

test('with no stamp it runs the sweep with its arguments, prints one count line and writes the stamp', (t) => {
  const s = scratch(t);
  const before = now();
  const r = step(s, ['/the/project']);
  assert.deepEqual(s.calls(), [`--limit-seconds 30 --agents /agents --repo ${s.repo} --project /the/project`]);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 2, r.stdout);
  assert.match(lines[0], /^\[relay\] temp leftovers: 3 removed, 1 kept, 0 failed, 12 MB recovered \(/);
  assert.equal(lines[1], 'returned 0');
  assert.match(readFileSync(s.log, 'utf8'), /ophandoff-: 3 removed, 1 kept/);
  assert.ok(Number(readFileSync(s.stamp, 'utf8')) >= before);
});

test('less than a day after the last run it does nothing and prints nothing', (t) => {
  const s = scratch(t);
  writeFileSync(s.stamp, `${now() - 3600}\n`);
  const r = step(s);
  assert.equal(r.stdout, 'returned 0\n');
  assert.deepEqual(s.calls(), []);
});

test('a .force file beside the stamp runs it now and is removed when the run starts (SP-811)', (t) => {
  const s = scratch(t);
  writeFileSync(s.stamp, `${now() - 3600}\n`);
  writeFileSync(`${s.stamp}.force`, 'now\n');
  step(s);
  assert.equal(s.calls().length, 1);
  assert.equal(existsSync(`${s.stamp}.force`), false);
  step(s);
  assert.equal(s.calls().length, 1, 'the next wake is back to once a day');
});

test('a day after the last run it runs again; a missing, garbled or future stamp is due', (t) => {
  for (const stamp of [`${now() - 86400 - 5}`, 'garbage', `${now() + 100000}`]) {
    const s = scratch(t);
    writeFileSync(s.stamp, `${stamp}\n`);
    step(s);
    assert.equal(s.calls().length, 1, stamp);
  }
});

test('a sweep that fails some removals says so and the relay still returns 0', (t) => {
  const s = scratch(t);
  const r = step(s, [], { SWEEP_EXIT: '1', SWEEP_COUNT: '2 removed, 0 kept, 1 failed, 5 MB recovered' });
  assert.match(r.stdout, /\[relay\] temp leftovers: 2 removed, 0 kept, 1 failed, 5 MB recovered \(exit 1: something failed/);
  assert.match(r.stdout, /returned 0/);
});

test('a sweep that prints no count line is a FAILED line, not a success', (t) => {
  const s = scratch(t);
  const r = step(s, [], { SWEEP_EXIT: '3', SWEEP_COUNT: '' });
  assert.match(r.stdout, /\[relay\] temp leftovers: the sweep FAILED \(exit 3: it printed no count line/);
  assert.match(r.stdout, /returned 0/);
});

test('the stamp is written before the sweep runs, so a sweep the relay kills is not retried at every wake', (t) => {
  const s = scratch(t);
  step(s, [], { SWEEP_STAMP_AT: s.stamp });
  assert.match(readFileSync(join(s.repo, 'seen'), 'utf8'), /^stamp present: true$/m);
});

test('a dry run runs whatever the stamp says, passes --dry-run, and writes no stamp and no log', (t) => {
  const s = scratch(t);
  writeFileSync(s.stamp, `${now()}\n`);
  const stamped = readFileSync(s.stamp, 'utf8');
  const r = step(s, ['--dry-run']);
  assert.match(s.calls()[0], /--dry-run$/);
  assert.match(r.stdout, /\[relay\] temp leftovers: 3 removed, 1 kept, 0 failed, 12 MB recovered \(a dry run: nothing removed, nothing written\)/);
  assert.equal(readFileSync(s.stamp, 'utf8'), stamped);
  assert.equal(existsSync(s.log), false);
});

test('the /private/tmp sweep passes --ticket-names and prints its own labelled count line', (t) => {
  const s = scratch(t);
  const r = spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_tmp_ticket_leftovers "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', s.stamp, s.log, '/agents', '/the/project'], {
    encoding: 'utf8', env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2' },
  });
  assert.deepEqual(s.calls(), [`--limit-seconds 30 --agents /agents --repo ${s.repo} --ticket-names --project /the/project`]);
  assert.match(r.stdout, /^\[relay\] temp leftovers \(\/private\/tmp\): 3 removed, 1 kept, 0 failed, 12 MB recovered \(/m);
  assert.match(r.stdout, /returned 0/);
});

test('a failed dry run prints what the sweep said under the real label, for both sweeps', (t) => {
  for (const fn of ['run_relay_temp_leftovers', 'run_relay_tmp_ticket_leftovers']) {
    const s = scratch(t);
    const r = spawnSync('bash', ['-c', `source "$1"; shift; ${fn} "$@"; echo "returned $?"`, 'x', LIB, s.repo, '30', s.stamp, s.log, '/agents', '/the/project', '--dry-run'], {
      encoding: 'utf8', env: { ...process.env, SWEEP_EXIT: '3', SWEEP_COUNT: '', RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2' },
    });
    assert.match(r.stdout, /\[relay\] temp leftovers[^\n]* said: ophandoff-: 3 removed, 1 kept/, fn);
    assert.doesNotMatch(r.stdout, /\$label/, fn);
  }
});
