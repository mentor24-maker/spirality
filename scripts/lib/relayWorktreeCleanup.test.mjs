// The relay's daily worktree clean-up (scripts/lib/relay_worktree_cleanup.sh,
// SP-444), run for real against a scratch checkout with a stand-in `npm` on
// the PATH that records what it was asked, prints what it is told and exits
// as told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const { isOtherProjectAlarm } = createRequire(import.meta.url)('../../lib/trackerBus.js');

// A shell that exports it must not change what a test sees.
const cleanEnv = () => { const e = { ...process.env }; delete e.SPIRALITY_PROJECT; return e; };
const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'relay_worktree_cleanup.sh');
const REPO = join(HERE, '..', '..');
const DAY = 86400;
const HOUR = 3600;

// Every scratch folder is removed when its test ends.
function scratch(t) {
  const repo = mkdtempSync(join(tmpdir(), 'relay-worktree-cleanup-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'bin'));
  mkdirSync(join(repo, 'logs'));
  copyFileSync(join(HERE, '..', 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  writeFileSync(join(repo, 'bin', 'npm'), [
    '#!/bin/sh',
    // The bus post (SP-508): record the message, answer as told, touch nothing else.
    'case "$*" in *bus-post*)',
    `  echo "project=$SPIRALITY_PROJECT $(pwd)" >> "${join(repo, 'bus-calls')}"`,
    `  for a in "$@"; do f="$a"; done; cat "$f" >> "${join(repo, 'bus-bodies')}"`,
    '  exit "${NPM_BUS_EXIT:-0}" ;; esac',
    `echo "$(pwd) $*" >> "${join(repo, 'calls')}"`,
    '[ -n "${NPM_SLEEP:-}" ] && sleep "$NPM_SLEEP"',
    'echo "removed wt-one (branch wt-one deleted)"',
    'echo "kept wt-two: ACTIVE"',
    '[ -z "${NPM_SLIM:-}" ] || echo "$NPM_SLIM"',
    '[ "${NPM_COUNT-x}" = "" ] || echo "${NPM_COUNT:-1 removed, 1 kept, 0 failed}"',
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
    busCalls: () => (existsSync(join(repo, 'bus-calls')) ? readFileSync(join(repo, 'bus-calls'), 'utf8').split('\n').filter(Boolean) : []),
    busBodies: () => (existsSync(join(repo, 'bus-bodies')) ? readFileSync(join(repo, 'bus-bodies'), 'utf8') : ''),
    failures: () => (existsSync(`${stamp}.failures`) ? readFileSync(`${stamp}.failures`, 'utf8').trim() : null),
    calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean),
    stampValue: () => (existsSync(stamp) ? Number(readFileSync(stamp, 'utf8').trim()) : null),
  };
}

function step(s, args = [], env = {}, limit = '30') {
  return spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_worktree_cleanup "$@"; echo "returned $?"', 'x', LIB, s.repo, limit, s.stamp, s.log, ...args], {
    encoding: 'utf8',
    // A one-second poll, so a run that finished at once is not held 15 seconds.
    env: { ...cleanEnv(), PATH: `${join(s.repo, 'bin')}:${process.env.PATH}`, RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2', ...env },
  });
}

const now = () => Math.floor(Date.now() / 1000);

test('with no stamp it runs stale-worktrees --remove from the checkout, prints one count line and writes the stamp', (t) => {
  const s = scratch(t);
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

test('within an hour of the last finished run it runs nothing and prints nothing', (t) => {
  const s = scratch(t);
  writeFileSync(s.stamp, `${now() - HOUR + 120}\n`);
  const r = step(s);
  assert.equal(s.calls().length, 0);
  assert.equal(r.stdout, 'returned 0\n');
  assert.equal(r.stderr, '');
  assert.equal(existsSync(s.log), false);
});

test('more than an hour after the last finished run it runs again and moves the stamp on', (t) => {
  const s = scratch(t);
  const old = now() - HOUR - 60;
  writeFileSync(s.stamp, `${old}\n`);
  const r = step(s);
  assert.equal(s.calls().length, 1);
  assert.match(r.stdout, /\[relay\] worktrees: 1 removed/);
  assert.ok(s.stampValue() > old);
});

test('a .force file beside the stamp runs it now, is removed when the run starts, and leaves the stamp\'s own time the last finished run\'s (SP-811)', (t) => {
  const s = scratch(t);
  const recent = now() - 120;
  writeFileSync(s.stamp, `${recent}\n`);
  writeFileSync(`${s.stamp}.force`, 'now\n');
  step(s);
  assert.equal(s.calls().length, 1, 'ran although the stamp is two minutes old');
  assert.equal(existsSync(`${s.stamp}.force`), false, 'asked for once, not at every wake');
  assert.ok(s.stampValue() >= recent, 'a finished run still moves the stamp on');
  step(s);
  assert.equal(s.calls().length, 1, 'and the next wake is back to once an hour');
});

test('an unreadable or future stamp counts as due', (t) => {
  for (const value of ['not a time\n', `${now() + 3600}\n`]) {
    const s = scratch(t);
    writeFileSync(s.stamp, value);
    step(s);
    assert.equal(s.calls().length, 1, `stamp ${JSON.stringify(value)}`);
  }
});

test('a run that finished with some removals refused says so, is stamped, and never fails the relay', (t) => {
  // `stale-worktrees --remove` exits 1 when git refused any removal (a
  // refusal that repeats, say). Every worktree was looked at, and retrying the whole scan
  // every wake would not change git's answer, so in an hour is soon enough.
  const s = scratch(t);
  const before = now();
  const r = step(s, [], { NPM_EXIT: '1', NPM_COUNT: '3 removed, 2 kept, 1 failed' });
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 2, r.stdout);
  assert.match(lines[0], /^\[relay\] worktrees: 3 removed, 2 kept, 1 failed \(exit 1: git refused some removals, each one a FAILED line; each worktree's line is in .*\)\. They are tried again in an hour\.$/);
  assert.equal(lines[1], 'returned 0');
  assert.ok(s.stampValue() >= before);
  step(s);
  assert.equal(s.calls().length, 1, 'the next wake runs nothing');
});

test('a run that printed no count line is one line naming the step and its exit code, writes no stamp and never fails the relay', (t) => {
  for (const exit of ['1', '0']) {
    const s = scratch(t);
    const r = step(s, [], { NPM_EXIT: exit, NPM_COUNT: '' });
    const lines = r.stdout.split('\n').filter(Boolean);
    assert.equal(lines.length, 2, r.stdout);
    assert.match(lines[0], new RegExp(`^\\[relay\\] worktrees: the clean-up FAILED \\(exit ${exit}: it printed no count line; each worktree's line is in `));
    assert.equal(lines[1], 'returned 0');
    assert.equal(s.stampValue(), null, `exit ${exit}`);
    // So the next wake tries again.
    step(s);
    assert.equal(s.calls().length, 2, `exit ${exit}`);
  }
});

test('a stamp that could not be written says so after the count line, and the next wake runs again', (t) => {
  const s = scratch(t);
  // A folder where the stamp file should be: nothing can be written there.
  mkdirSync(s.stamp);
  const r = step(s);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length, 3, r.stdout);
  assert.match(lines[0], /^\[relay\] worktrees: 1 removed, 1 kept, 0 failed /);
  assert.equal(lines[1], `[relay] worktrees: the time of this run could NOT be written to ${s.stamp}, so the next wake runs the clean-up again.`);
  assert.equal(lines[2], 'returned 0');
  assert.equal(r.stderr, '');
  step(s);
  assert.equal(s.calls().length, 2);
});

test('a run past its time limit is stopped, says so with exit 124, and writes no stamp', (t) => {
  const s = scratch(t);
  const r = step(s, [], { NPM_SLEEP: '10' }, '1');
  assert.match(r.stdout, /\[relay\] worktrees: the clean-up FAILED \(exit 124: it ran past its 1s limit and was stopped/);
  assert.match(r.stdout, /returned 0/);
  assert.equal(s.stampValue(), null);
});

test('a dry run passes --dry-run, runs whatever the stamp says, and writes neither the stamp nor the log', (t) => {
  const s = scratch(t);
  const fresh = now() - 60;
  writeFileSync(s.stamp, `${fresh}\n`);
  const r = step(s, ['--dry-run'], { NPM_COUNT: '5 would be removed, 1 kept, 0 failed' });
  assert.equal(s.calls().length, 1);
  assert.match(s.calls()[0], /stale-worktrees --remove --dry-run$/);
  assert.match(r.stdout, /^\[relay\] worktrees: 5 would be removed, 1 kept, 0 failed \(a dry run: nothing removed, nothing written\)$/m);
  assert.equal(s.stampValue(), fresh);
  assert.equal(existsSync(s.log), false);
});

test('a failed dry run shows the command\'s own words, since it keeps no log', (t) => {
  const s = scratch(t);
  const r = step(s, ['--dry-run'], { NPM_EXIT: '1', NPM_COUNT: '' });
  assert.match(r.stdout, /the clean-up FAILED \(exit 1: it printed no count line;/);
  assert.match(r.stdout, /\[relay\] worktrees said: kept wt-two: ACTIVE/);
  assert.match(r.stdout, /returned 0/);
});

test('run_relay.sh sources the step and runs it after the watchdogs, before the release is finished and the END line', (t) => {
  const sh = readFileSync(join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  assert.match(sh, /source "\$REPO\/scripts\/lib\/relay_worktree_cleanup\.sh"/);
  const at = sh.indexOf('run_relay_worktree_cleanup "$REPO"');
  assert.ok(at > 0, 'it is called');
  assert.ok(at > sh.indexOf('run_relay_queue_watchdogs "$RUN_DIR"'), 'after the watchdogs');
  assert.ok(at < sh.indexOf('releaseCheckout.mjs" finish'), 'before the release checkout is finished');
  assert.ok(at < sh.lastIndexOf('END relay —'), 'before the END line');
  assert.match(sh, /RELAY_WORKTREE_CLEANUP_LIMIT_SECONDS:-900/);
  assert.match(sh, /"\$LOG_DIR\/\$LANE-relay\.worktree-cleanup" "\$LOG_DIR\/\$LANE-worktree-cleanup\.log" \$\{DRY_RUN:\+--dry-run\}/);
});

// The sweep (SP-500): the same clean-up for projects whose relay runs their own copy.
function sweepScratch(t, projects) {
  const s = scratch(t);
  mkdirSync(join(s.repo, 'scripts', 'lib'), { recursive: true });
  copyFileSync(join(HERE, 'wizardRelays.mjs'), join(s.repo, 'scripts', 'lib', 'wizardRelays.mjs'));
  const agents = join(s.repo, 'agents');
  mkdirSync(agents);
  const plist = (program, dir) => `<key>ProgramArguments</key>\n<array>\n<string>${program}</string>\n</array>\n<key>WorkingDirectory</key>\n<string>${dir}</string>\n`;
  writeFileSync(join(agents, 'com.own.relay.plist'), plist(join(s.repo, 'scripts', 'run_relay.sh'), s.repo));
  writeFileSync(join(s.repo, 'scripts', 'run_relay.sh'), '');
  for (const [slug, manifest] of Object.entries(projects)) {
    const dir = join(s.repo, 'projects', slug);
    mkdirSync(dir, { recursive: true });
    if (manifest) writeFileSync(join(dir, 'spirality.project.json'), JSON.stringify(manifest === true ? { projectSlug: slug } : { projectSlug: slug, ...manifest }));
    writeFileSync(join(agents, `com.${slug}.relay.plist`), plist(`${dir}/scripts/run_relay.sh`, dir));
  }
  // Stand-in config reader: busProject from the project's own manifest.
  writeFileSync(join(s.repo, 'scripts', 'project_config.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "const m = JSON.parse(readFileSync(`${process.env.SPIRALITY_PROJECT}/spirality.project.json`, 'utf8'));",
    "console.log(m.busProject ?? '');",
    '',
  ].join('\n'));
  writeFileSync(join(s.repo, 'bin', 'npm'), [
    '#!/bin/sh',
    `case "$*" in *bus-post*) echo "bus-post project=$SPIRALITY_PROJECT" >> "${join(s.repo, 'bus-calls')}"; for a in "$@"; do f="$a"; done; cat "$f" >> "${join(s.repo, 'bus-bodies')}"; [ -n "\${NPM_BUS_SAY:-}" ] && echo "$NPM_BUS_SAY"; exit "\${NPM_BUS_EXIT:-0}" ;; esac`,
    // pause-check (SP-807): exit 3 for the project whose folder name is in NPM_PAUSED_FOR.
    'case "$*" in *pause-check*) case "$SPIRALITY_PROJECT" in */${NPM_PAUSED_FOR:-no-such}) echo "paused by Dane at now — not starting the relay pass"; exit 3 ;; */${NPM_UNREADABLE_FOR:-no-such}) echo "could not read the pipeline settings, so the relay pass is treated as PAUSED"; exit 3 ;; esac; exit 0 ;; esac',
    `echo "$(pwd) project=$SPIRALITY_PROJECT $*" >> "${join(s.repo, 'calls')}"`,
    'echo "removed wt-one (branch wt-one deleted)"',
    '[ "$SPIRALITY_PROJECT" = "${NPM_FAIL_FOR:-none}" ] && exit 1',
    'echo "${NPM_COUNT:-1 removed, 1 kept, 0 failed}"',
    'exit 0',
    '',
  ].join('\n'));
  s.agents = agents;
  s.note = join(s.repo, 'logs', 'proj-relay.worktree-sweep-note');
  return s;
}

// Under `set -u`, as scripts/run_relay.sh runs it: on the Mini's bash 3.2 an
// empty list expanded bare ends the whole relay script there (SP-597).
function sweep(s, args = [], env = {}) {
  return spawnSync('bash', ['-c', 'set -u; source "$1"; shift; run_relay_worktree_sweep "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', join(s.repo, 'logs'), s.agents, s.note, ...args], {
    encoding: 'utf8',
    env: { ...cleanEnv(), PATH: `${join(s.repo, 'bin')}:${process.env.PATH}`, RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2', ...env },
  });
}

test('the sweep clears each wizard project from Spirality\'s folder with its own stamp and log, and leaves the relay on Spirality\'s script alone', (t) => {
  const s = sweepScratch(t, { alpha: true, beta: true });
  const r = sweep(s);
  const calls = s.calls();
  assert.equal(calls.length, 2, calls.join('\n'));
  assert.match(calls[0], new RegExp(`^${s.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} project=.*projects/alpha run --silent clickup -- stale-worktrees --remove --no-slim$`));
  assert.match(calls[1], /project=.*projects\/beta /);
  assert.match(r.stdout, /^\[relay\] worktrees \(alpha\): 1 removed, 1 kept, 0 failed \(each worktree's line is in .*logs\/alpha-worktree-cleanup\.log\)$/m);
  assert.match(r.stdout, /^\[relay\] worktrees \(beta\): 1 removed/m);
  assert.match(r.stdout, /returned 0/);
  assert.ok(existsSync(join(s.repo, 'logs', 'alpha-relay.worktree-cleanup')));
  assert.match(readFileSync(join(s.repo, 'logs', 'beta-worktree-cleanup.log'), 'utf8'), /removed wt-one/);
  // A second wake inside the hour runs nothing.
  sweep(s);
  assert.equal(s.calls().length, 2);
});

test('a project with a laneName keeps its stamp and log under the lane name, not the tracker slug', (t) => {
  const s = sweepScratch(t, { cassidy: { laneName: 'phoebe' } });
  const r = sweep(s);
  assert.match(r.stdout, /worktrees \(cassidy\): 1 removed/);
  assert.match(r.stdout, /logs\/phoebe-worktree-cleanup\.log/);
  assert.ok(existsSync(join(s.repo, 'logs', 'phoebe-relay.worktree-cleanup')));
  assert.ok(existsSync(join(s.repo, 'logs', 'phoebe-worktree-cleanup.log')));
  assert.equal(existsSync(join(s.repo, 'logs', 'cassidy-relay.worktree-cleanup')), false);
  assert.equal(existsSync(join(s.repo, 'logs', 'cassidy-worktree-cleanup.log')), false);
});

test('one project failing does not stop the next or the relay, and is tried again', (t) => {
  const s = sweepScratch(t, { alpha: true, beta: true });
  const r = sweep(s, [], { NPM_FAIL_FOR: join(s.repo, 'projects', 'alpha') });
  assert.equal(s.calls().length, 2);
  assert.match(r.stdout, /worktrees \(alpha\): the clean-up FAILED \(exit 1: it printed no count line/);
  assert.match(r.stdout, /worktrees \(beta\): 1 removed/);
  assert.match(r.stdout, /returned 0/);
  assert.equal(existsSync(join(s.repo, 'logs', 'alpha-relay.worktree-cleanup')), false);
  assert.ok(existsSync(join(s.repo, 'logs', 'beta-relay.worktree-cleanup')));
});

test('a project with no manifest is said once a day as skipped and the others still run', (t) => {
  const s = sweepScratch(t, { alpha: true, bare: false });
  const first = sweep(s);
  assert.match(first.stdout, /^\[relay\] worktrees \(sweep\): skipped .*com\.bare\.relay\.plist: .*holds no spirality\.project\.json$/m);
  assert.equal(s.calls().length, 1);
  const second = sweep(s);
  assert.doesNotMatch(second.stdout, /skipped/);
});

test('a dry run sweeps every project with --dry-run and writes no stamp or log', (t) => {
  const s = sweepScratch(t, { alpha: true, bare: false });
  const r = sweep(s, ['--dry-run'], { NPM_COUNT: '4 would be removed, 1 kept, 0 failed' });
  assert.match(s.calls()[0], /stale-worktrees --remove --dry-run --no-slim$/);
  assert.match(r.stdout, /^\[relay\] worktrees \(alpha\): 4 would be removed, 1 kept, 0 failed \(a dry run/m);
  assert.match(r.stdout, /skipped .*com\.bare\.relay\.plist/);
  assert.equal(existsSync(join(s.repo, 'logs', 'alpha-relay.worktree-cleanup')), false);
  assert.equal(existsSync(join(s.repo, 'logs', 'alpha-worktree-cleanup.log')), false);
  assert.equal(existsSync(s.note), false);
});

test('run_relay.sh runs the sweep only for Spirality\'s own relay, right after its own clean-up', () => {
  const sh = readFileSync(join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  const own = sh.indexOf('run_relay_worktree_cleanup "$RUN_DIR"');
  const sweepAt = sh.indexOf('run_relay_worktree_sweep "$REPO"');
  assert.ok(sweepAt > own, 'after the relay\'s own clean-up');
  assert.ok(sweepAt < sh.indexOf('releaseCheckout.mjs" finish'));
  assert.match(sh.slice(sweepAt - 140, sweepAt), /\[ -n "\$OWN" \]/);
  assert.match(sh, /\$\{DRY_RUN:\+--dry-run\}\n  fi\nfi/);
});

test('the clean-up runs Spirality\'s own door from Spirality\'s folder, acting for the project, with the old-manifest opt-in (SP-507)', (t) => {
  const s = scratch(t);
  const project = join(s.repo, 'projects', 'starcaster');
  mkdirSync(project, { recursive: true });
  // The project's own checkout holds an older door that has never heard of the command.
  mkdirSync(join(project, 'bin'));
  writeFileSync(join(project, 'bin', 'npm'), '#!/bin/sh\necho \'Unknown command "stale-worktrees".\'\nexit 2\n');
  chmodSync(join(project, 'bin', 'npm'), 0o755);
  writeFileSync(join(s.repo, 'bin', 'npm'), [
    '#!/bin/sh',
    `echo "$(pwd) project=$SPIRALITY_PROJECT accept=$SPIRALITY_ACCEPT_UNVERSIONED_MANIFEST $*" >> "${join(s.repo, 'calls')}"`,
    'echo "1 removed, 0 kept, 0 failed"',
    '',
  ].join('\n'));
  const r = step(s, [], { RELAY_WORKTREE_CLEANUP_PROJECT: project, PATH: `${join(s.repo, 'bin')}:${process.env.PATH}` });
  assert.match(r.stdout, /\[relay\] worktrees: 1 removed, 0 kept, 0 failed/);
  const [call] = s.calls();
  assert.equal(s.calls().length, 1);
  assert.ok(call.startsWith(`${s.repo} `) || call.includes(s.repo), call);
  assert.ok(!call.startsWith(project), 'never run from the project\'s checkout');
  assert.match(call, new RegExp(`project=${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} accept=1 run --silent clickup -- stale-worktrees --remove$`));
});

test('run_relay.sh hands the clean-up Spirality\'s folder and the project\'s, never the release checkout', () => {
  const sh = readFileSync(join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  assert.match(sh, /RELAY_WORKTREE_CLEANUP_PROJECT="\$PROJECT" run_relay_worktree_cleanup "\$REPO"/);
  assert.doesNotMatch(sh, /run_relay_worktree_cleanup "\$RUN_DIR"/);
});

// A cleanup that keeps failing says so on the bus (SP-508).
const FAIL = { NPM_EXIT: '2', NPM_COUNT: '' };
const run = (s, args = [], env = FAIL) => { rmSync(s.stamp, { force: true }); return step(s, args, env); };

test('one failed run posts nothing; the second in a row posts once, naming the project, the failure and the log', (t) => {
  const s = scratch(t);
  const r1 = run(s);
  assert.match(r1.stdout, /clean-up FAILED/);
  assert.equal(s.busCalls().length, 0);
  assert.equal(s.failures().split(' ')[0], '1');
  const r2 = run(s);
  assert.equal(s.busCalls().length, 1);
  assert.match(s.busCalls()[0], /^project= .*relay-worktree-cleanup-/, 'posted from the folder the door is in');
  const body = s.busBodies();
  assert.match(body, /worktree clean-up for proj has failed 2 runs in a row/);
  assert.match(body, /the clean-up FAILED \(exit 2: it printed no count line\)/);
  assert.match(body, /proj-worktree-cleanup\.log/);
  assert.match(r2.stdout, /posted it on the bus/);
  assert.match(r2.stdout, /returned 0/);
});

test('a third failure inside six hours posts nothing, and one after six hours posts again', (t) => {
  const s = scratch(t);
  run(s); run(s);
  assert.equal(s.busCalls().length, 1);
  run(s); run(s);
  assert.equal(s.busCalls().length, 1, 'still inside six hours');
  const [n] = s.failures().split(' ');
  writeFileSync(`${s.stamp}.failures`, `${n} ${now() - 6 * 3600 - 5}\n`);
  run(s);
  assert.equal(s.busCalls().length, 2);
});

test('a finished run with 0 failed resets the count, so the next single failure posts nothing', (t) => {
  const s = scratch(t);
  run(s);
  run(s, [], {});
  assert.equal(s.failures().split(' ')[0], '0');
  run(s);
  assert.equal(s.busCalls().length, 0);
});

test('a finished run with some removals refused counts as failed', (t) => {
  const s = scratch(t);
  const env = { NPM_EXIT: '1', NPM_COUNT: '3 removed, 2 kept, 1 failed' };
  run(s, [], env);
  const r = run(s, [], env);
  assert.equal(s.busCalls().length, 1);
  assert.match(s.busBodies(), /3 removed, 2 kept, 1 failed \(exit 1: git refused some removals\)/);
  assert.match(r.stdout, /returned 0/);
});

test('a project with no bus, and a dry run, post nothing and say so', (t) => {
  const s = scratch(t);
  run(s, ['--no-bus']);
  const r = run(s, ['--no-bus']);
  assert.equal(s.busCalls().length, 0);
  assert.match(r.stdout, /this project has no bus, so nothing was posted/);
  const d = scratch(t);
  for (let i = 0; i < 3; i++) step(d, ['--dry-run'], FAIL);
  const r2 = step(d, ['--dry-run'], FAIL);
  assert.equal(d.busCalls().length, 0);
  assert.equal(d.failures(), null, 'a dry run writes no count');
  assert.doesNotMatch(r2.stdout, /posted it on the bus/);
});

test('a bus post that fails says so, is tried again, and the clean-up still returns 0', (t) => {
  const s = scratch(t);
  run(s);
  const r = run(s, [], { ...FAIL, NPM_BUS_EXIT: '1' });
  assert.match(r.stdout, /bus message did NOT land \(bus-post exit 1\)/);
  assert.match(r.stdout, /returned 0/);
  run(s);
  assert.equal(s.busCalls().length, 2, 'the next failed run tries again');
});

test('the sweep asks each project whether it has a bus, whatever Spirality\'s own state says', (t) => {
  const s = sweepScratch(t, { withbus: { busProject: 'X' }, nobus: true });
  const env = { NPM_COUNT: '1 removed, 1 kept, 1 failed' };
  const again = () => { rmSync(join(s.repo, 'logs', 'withbus-relay.worktree-cleanup'), { force: true }); rmSync(join(s.repo, 'logs', 'nobus-relay.worktree-cleanup'), { force: true }); };
  sweep(s, [], env); again();
  // Spirality's own --no-bus is not handed on to a project that has one.
  const r = sweep(s, ['--no-bus'], env);
  const posts = readFileSync(join(s.repo, 'bus-calls'), 'utf8').split('\n').filter(Boolean);
  assert.equal(posts.length, 1, posts.join('\n'));
  assert.match(posts[0], /withbus$/);
  assert.match(r.stdout, /worktrees \(withbus\): failed 2 runs in a row: posted it on the bus/);
  assert.match(r.stdout, /worktrees \(nobus\): failed 2 runs in a row; this project has no bus, so nothing was posted/);
  assert.doesNotMatch(r.stdout, /did NOT land/);
});

// SP-597: on 2026-12-15 Normie's manifest gained a busProject, and every pass
// of Spirality's relay died here with "pflags[@]: unbound variable" before its
// END line: a project with a bus gets no flag of its own, and the relay passes
// none on an ordinary wake, so the list handed on was empty.
test('the sweep hands an empty flag list on safely: a project with a bus, on an ordinary wake, is cleaned and the next one too', (t) => {
  const s = sweepScratch(t, { withbus: { busProject: 'X' }, later: { busProject: 'Y' }, nobus: true });
  const r = sweep(s);
  assert.doesNotMatch(r.stderr, /unbound variable/);
  assert.match(r.stdout, /returned 0/);
  const calls = s.calls();
  assert.equal(calls.length, 3, calls.join('\n'));
  for (const slug of ['withbus', 'later', 'nobus']) {
    assert.match(r.stdout, new RegExp(`^\\[relay\\] worktrees \\(${slug}\\): 1 removed, 1 kept, 0 failed`, 'm'));
    assert.ok(existsSync(join(s.repo, 'logs', `${slug}-relay.worktree-cleanup`)), `${slug} is stamped`);
  }
});

test('a post the door answers with exit 2 (nowhere to post) is not retried on every wake', (t) => {
  const s = scratch(t);
  run(s);
  const r = run(s, [], { ...FAIL, NPM_BUS_EXIT: '2' });
  assert.match(r.stdout, /nowhere to post \(bus-post exit 2\)/);
  run(s);
  assert.equal(s.busCalls().length, 1, 'not asked again inside six hours');
});

test('a count line that gives the space recovered is recognised, and 10 failed is not 0 failed (SP-662)', (t) => {
  for (const count of ['1 removed, 1 kept, 0 failed, 640 MB recovered', '1 removed, 1 kept, 0 failed, 12.3 GB recovered (2 not measured)']) {
    const s = scratch(t);
    const r = step(s, [], { NPM_COUNT: count });
    assert.ok(r.stdout.includes(`[relay] worktrees: ${count} (`), r.stdout);
    assert.ok(s.stampValue());
    assert.equal(s.failures(), null);
  }
  const dry = step(scratch(t), ['--dry-run'], { NPM_COUNT: '1 would be removed, 1 kept, 0 failed, 79 MB would be recovered' });
  assert.match(dry.stdout, /79 MB would be recovered \(a dry run/);
  const bad = scratch(t);
  step(bad, [], { NPM_EXIT: '1', NPM_COUNT: '1 removed, 1 kept, 10 failed, 0 KB recovered' });
  assert.equal(bad.failures().split(' ')[0], '1');
});

test('a project skipped by the sweep is still said once a day, not once an hour', (t) => {
  const s = sweepScratch(t, { bare: false });
  writeFileSync(s.note, `${now() - 2 * HOUR}\n`);
  assert.doesNotMatch(sweep(s).stdout, /skipped/);
  writeFileSync(s.note, `${now() - DAY - 60}\n`);
  assert.match(sweep(s).stdout, /skipped/);
});

test('the sweep clears a project whose manifest says it runs its own lanes, with its own stamp and log (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true, apart: { ownLanes: 'X-1', laneName: 'apartlane' } });
  const r = sweep(s);
  assert.equal(s.calls().length, 2, s.calls().join('\n'));
  assert.match(s.calls()[1], /projects\/apart /);
  assert.match(r.stdout, /^\[relay\] worktrees \(apart\): 1 removed, 1 kept, 0 failed/m);
  assert.doesNotMatch(r.stdout, /own lanes/);
  assert.ok(existsSync(join(s.repo, 'logs', 'apartlane-relay.worktree-cleanup')));
  assert.match(readFileSync(join(s.repo, 'logs', 'apartlane-worktree-cleanup.log'), 'utf8'), /removed wt-one/);
});

// SP-807: the alarm for a project whose clean-up has not finished in a day.
function uncleared(s, args = [], env = {}) {
  return spawnSync('bash', ['-c', 'set -u; source "$1"; shift; run_relay_uncleared_check "$@"; echo "returned $?"', 'x', LIB, s.repo, join(s.repo, 'logs'), s.agents, ...args], {
    encoding: 'utf8',
    env: { ...cleanEnv(), PATH: `${join(s.repo, 'bin')}:${process.env.PATH}`, RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2', ...env },
  });
}
const logf = (s, name) => join(s.repo, 'logs', name);
const bodies = (s) => (existsSync(join(s.repo, 'bus-bodies')) ? readFileSync(join(s.repo, 'bus-bodies'), 'utf8') : '');
const ago = (secs) => `${now() - secs}\n`;
const posts = (s) => (existsSync(join(s.repo, 'bus-calls')) ? readFileSync(join(s.repo, 'bus-calls'), 'utf8').split('\n').filter(Boolean) : []);

test('a stamp over 24 hours old posts one ALARM naming the project, and a second wake the same day posts none (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true });
  writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), `${now() - DAY - 600}\n`);
  uncleared(s);
  assert.equal(posts(s).length, 0, 'the first wake that finds it behind only notes the time');
  assert.ok(existsSync(logf(s, 'alpha-relay.worktree-behind')));
  writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(3 * HOUR));
  const r = uncleared(s);
  assert.equal(posts(s).length, 1, r.stdout + r.stderr);
  assert.match(bodies(s), /^ALARM: alpha: alpha's finished worktrees/);
  assert.equal(isOtherProjectAlarm(bodies(s).trim(), ['alpha', 'spirality'], 'spirality'), true, 'it must not hold back Spirality\'s own releases');
  assert.match(bodies(s), /Last cleared: \d{4}-\d\d-\d\d \d\d:\d\d M[SD]T/);
  assert.match(r.stdout, /worktrees \(alpha\): uncleared .*posted an ALARM/);
  assert.match(r.stdout, /returned 0/);
  assert.doesNotMatch(r.stderr, /unbound variable/);
  uncleared(s);
  assert.equal(posts(s).length, 1, 'once a day');
});

test('a missing stamp counts only after the first day, then posts one ALARM (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true });
  uncleared(s);
  assert.equal(posts(s).length, 0, 'first sight: a day of grace');
  assert.ok(existsSync(logf(s, 'alpha-relay.worktree-firstseen')));
  uncleared(s);
  assert.equal(posts(s).length, 0);
  writeFileSync(logf(s, 'alpha-relay.worktree-firstseen'), `${now() - DAY - 60}\n`);
  uncleared(s);
  assert.equal(posts(s).length, 0, 'a later wake must still find it behind');
  writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(3 * HOUR));
  uncleared(s);
  assert.equal(posts(s).length, 1);
  assert.match(bodies(s), /never recorded/);
});

test('a project the sweep had to skip posts one ALARM naming it with the reason, after its first day (SP-807)', (t) => {
  const s = sweepScratch(t, { bare: false });
  uncleared(s);
  assert.equal(posts(s).length, 0);
  writeFileSync(logf(s, 'com.bare-relay.worktree-skip-firstseen'), `${now() - DAY - 60}\n`);
  uncleared(s);
  assert.equal(posts(s).length, 0);
  writeFileSync(logf(s, 'com.bare-relay.worktree-skip-behind'), ago(3 * HOUR));
  uncleared(s);
  assert.equal(posts(s).length, 1);
  assert.match(bodies(s), /^ALARM: bare: com\.bare's/);
  assert.match(bodies(s), /holds no spirality\.project\.json/);
  uncleared(s);
  assert.equal(posts(s).length, 1);
});

test('a fresh stamp and a project paused on purpose post nothing (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true, beta: true });
  writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), `${now() - HOUR}\n`);
  writeFileSync(logf(s, 'beta-relay.worktree-cleanup'), `${now() - 3 * DAY}\n`);
  writeFileSync(logf(s, 'beta-relay.worktree-behind'), ago(3 * HOUR));
  uncleared(s, [], { NPM_PAUSED_FOR: 'beta' });
  assert.equal(posts(s).length, 0);
  assert.equal(bodies(s), '');
});

test('a project unpaused after a long pause waits its 2 hours again before an ALARM (SP-807)', (t) => {
  const s = sweepScratch(t, { beta: true });
  writeFileSync(logf(s, 'beta-relay.worktree-cleanup'), ago(3 * DAY));
  writeFileSync(logf(s, 'beta-relay.worktree-behind'), ago(3 * HOUR));
  uncleared(s, [], { NPM_PAUSED_FOR: 'beta' });
  assert.equal(posts(s).length, 0);
  assert.ok(!existsSync(logf(s, 'beta-relay.worktree-behind')), 'a certain pause forgets the behind time');
  uncleared(s);
  assert.equal(posts(s).length, 0, 'the first wake after the unpause only notes the time');
  assert.ok(existsSync(logf(s, 'beta-relay.worktree-behind')));
  writeFileSync(logf(s, 'beta-relay.worktree-behind'), ago(3 * HOUR));
  uncleared(s);
  assert.equal(posts(s).length, 1, 'still behind 2 hours later: one ALARM');
});

test('a pause setting that cannot be read does not silence the alarm, and is said every time (SP-807)', (t) => {
  const s = sweepScratch(t, { beta: true });
  writeFileSync(logf(s, 'beta-relay.worktree-cleanup'), ago(2 * DAY));
  writeFileSync(logf(s, 'beta-relay.worktree-behind'), ago(3 * HOUR));
  const r = uncleared(s, [], { NPM_UNREADABLE_FOR: 'beta' });
  assert.match(r.stdout, /worktrees \(beta\): its pause setting could not be read/);
  assert.equal(posts(s).length, 1);
});

test('an alarm time that cannot be saved posts nothing and says so, rather than texting every wake (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true });
  writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), ago(2 * DAY));
  writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(3 * HOUR));
  mkdirSync(logf(s, 'alpha-relay.worktree-alarm')); // a directory: the write fails
  const r = uncleared(s);
  assert.match(r.stdout, /could not be written, so NO ALARM was posted/);
  uncleared(s);
  assert.equal(posts(s).length, 0);
  // The first-seen time that cannot be saved is said too.
  const f = sweepScratch(t, { gamma: true });
  mkdirSync(logf(f, 'gamma-relay.worktree-firstseen'));
  assert.match(uncleared(f).stdout, /could not save the time it was first seen/);
});

test('a project that is healthy again forgets its first-seen and behind times, the plist-named ones too (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true, bare: false });
  writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), ago(HOUR));
  writeFileSync(logf(s, 'alpha-relay.worktree-firstseen'), ago(5 * DAY));
  writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(5 * DAY));
  writeFileSync(logf(s, 'old-relay.worktree-skip-firstseen'), ago(5 * DAY)); // a plist no longer skipped
  writeFileSync(logf(s, 'old-relay.worktree-skip-behind'), ago(5 * DAY));
  uncleared(s);
  for (const n of ['alpha-relay.worktree-firstseen', 'alpha-relay.worktree-behind', 'old-relay.worktree-skip-firstseen', 'old-relay.worktree-skip-behind']) assert.ok(!existsSync(logf(s, n)), n);
  assert.ok(existsSync(logf(s, 'com.bare-relay.worktree-skip-firstseen')), 'a project still skipped keeps its time');
  assert.equal(posts(s).length, 0);
});

test('a pause is asked about on every wake, so a behind time under 2 hours old is forgotten too (SP-807)', (t) => {
  const s = sweepScratch(t, { beta: true });
  writeFileSync(logf(s, 'beta-relay.worktree-cleanup'), ago(3 * DAY));
  writeFileSync(logf(s, 'beta-relay.worktree-behind'), ago(HOUR + 50 * 60));
  uncleared(s, [], { NPM_PAUSED_FOR: 'beta' });
  assert.ok(!existsSync(logf(s, 'beta-relay.worktree-behind')), 'the paused wake clears it, though it was under 2 hours old');
  uncleared(s);
  assert.equal(posts(s).length, 0, 'the first wake after the unpause posts none');
});

test('an ALARM that may have been saved (exit 124, or a read-back that failed) is not sent again every wake (SP-807)', (t) => {
  for (const [env, said] of [[{ NPM_BUS_EXIT: '124' }, /may have landed but could not be confirmed \(bus-post exit 124\)/], [{ NPM_BUS_EXIT: '1', NPM_BUS_SAY: 'Comment did NOT land intact: id 5 not found on the task.' }, /could not be confirmed \(bus-post exit 1\)/]]) {
    const s = sweepScratch(t, { alpha: true });
    writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), ago(2 * DAY));
    writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(3 * HOUR));
    const r = uncleared(s, [], env);
    assert.match(r.stdout, said);
    assert.match(r.stdout, /returned 0/);
    assert.ok(existsSync(logf(s, 'alpha-relay.worktree-alarm')), 'the alarm time is kept');
    uncleared(s, [], env);
    uncleared(s, [], env);
    assert.equal(posts(s).length, 1, 'three wakes, one post');
  }
});

test('a failed ALARM post is said and tried again on the next wake (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true });
  writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), `${now() - 2 * DAY}\n`);
  writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(3 * HOUR));
  const r = uncleared(s, [], { NPM_BUS_EXIT: '1' });
  assert.match(r.stdout, /ALARM did NOT land \(bus-post exit 1\)/);
  assert.match(r.stdout, /returned 0/);
  assert.ok(!existsSync(logf(s, 'alpha-relay.worktree-alarm')));
  uncleared(s);
  assert.equal(posts(s).length, 2);
  assert.ok(existsSync(logf(s, 'alpha-relay.worktree-alarm')));
});

test('a dry run, and --no-bus, post nothing and write no stamp (SP-807)', (t) => {
  const s = sweepScratch(t, { alpha: true });
  writeFileSync(logf(s, 'alpha-relay.worktree-cleanup'), `${now() - 2 * DAY}\n`);
  writeFileSync(logf(s, 'alpha-relay.worktree-behind'), ago(3 * HOUR));
  const d = uncleared(s, ['--dry-run']);
  assert.match(d.stdout, /a dry run posts nothing/);
  const n = uncleared(s, ['--no-bus']);
  assert.match(n.stdout, /no bus, so nothing was posted/);
  assert.equal(posts(s).length, 0);
  assert.ok(!existsSync(logf(s, 'alpha-relay.worktree-alarm')));
  const f = sweepScratch(t, { gamma: true });
  uncleared(f, ['--dry-run']);
  assert.ok(!existsSync(logf(f, 'gamma-relay.worktree-firstseen')), 'a dry run writes no first-seen time');
});

test('a failed slimming is named as such, counts as a failed run, and a clean one resets the count (SP-812)', (t) => {
  const s = scratch(t);
  const r1 = run(s, [], { NPM_EXIT: '1', NPM_COUNT: '1 removed, 2 kept, 0 failed', NPM_SLIM: 'packages cleared: 1 worktree, 1.0 GB recovered, 2 failed' });
  assert.match(r1.stdout, /\[relay\] worktrees: packages cleared: 1 worktree, 1\.0 GB recovered, 2 failed/);
  assert.match(r1.stdout, /exit 1: 2 worktree\(s\) could not have their packages cleared/);
  assert.doesNotMatch(r1.stdout, /git refused some removals/);
  assert.equal(s.failures().split(' ')[0], '1', 'counted as a failed run');
  run(s, [], { NPM_EXIT: '1', NPM_COUNT: '1 removed, 2 kept, 0 failed', NPM_SLIM: 'packages cleared: 1 worktree, 1.0 GB recovered, 2 failed' });
  assert.equal(s.busCalls().length, 1, 'the second one in a row posts');
  const ok = scratch(t);
  const r = run(ok, [], { NPM_COUNT: '1 removed, 2 kept, 0 failed', NPM_SLIM: 'packages cleared: 3 worktrees, 2.1 GB recovered, 0 failed' });
  assert.match(r.stdout, /packages cleared: 3 worktrees, 2\.1 GB recovered, 0 failed/);
  assert.equal(ok.failures(), null);
});
