// The relay's watchdog step (scripts/lib/relay_watchdogs.sh, SP-267), run
// for real against a scratch checkout whose stale_ready.mjs, stale_answer.mjs
// and reconcile.mjs (SP-354) are stand-ins that record what they were asked
// and exit as told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'relay_watchdogs.sh');

function scratch({ answer = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'relay-watchdogs-'));
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(join(HERE, '..', 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  const stand = (name) => `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(repo, 'calls'))}, ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n');
process.exit(Number(process.env.${name.toUpperCase()}_EXIT || 0));
`;
  writeFileSync(join(repo, 'scripts', 'stale_ready.mjs'), stand('stale_ready'));
  if (answer) writeFileSync(join(repo, 'scripts', 'stale_answer.mjs'), stand('stale_answer'));
  writeFileSync(join(repo, 'scripts', 'reconcile.mjs'), stand('reconcile'));
  writeFileSync(join(repo, 'scripts', 'quiet_ticket.mjs'), stand('quiet_ticket'));
  writeFileSync(join(repo, 'calls'), '');
  return { repo, calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean) };
}

function step(s, args = [], env = {}) {
  return spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_watchdogs "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', ...args], {
    encoding: 'utf8',
    // The time-limit wrapper looks every 15s by default; a stand-in exits at
    // once, so look every second or three watchdogs cost 45s a test.
    env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', ...env },
  });
}

test('all four watchdogs run with --check, one after the other', () => {
  const s = scratch();
  const r = step(s);
  assert.deepEqual(s.calls(), ['stale_ready --check', 'stale_answer --check', 'reconcile --check', 'quiet_ticket --check']);
  assert.match(r.stdout, /returned 0/);
  assert.doesNotMatch(r.stdout, /FAILED/);
});

test('a dry run passes --dry-run to each', () => {
  const s = scratch();
  step(s, ['--dry-run']);
  assert.deepEqual(s.calls(), ['stale_ready --check --dry-run', 'stale_answer --check --dry-run', 'reconcile --check --dry-run', 'quiet_ticket --check --dry-run']);
});

test('a failing watchdog is named, the next still runs, and the relay is never failed', () => {
  const s = scratch();
  const r = step(s, [], { STALE_READY_EXIT: '1' });
  assert.match(r.stdout, /\[relay\] the stale-ready check FAILED \(exit 1;/);
  assert.deepEqual(s.calls(), ['stale_ready --check', 'stale_answer --check', 'reconcile --check', 'quiet_ticket --check']);
  assert.match(r.stdout, /returned 0/);
});

test('a failing quiet-ticket check is one FAILED line and the relay\'s verdict is unchanged (SP-631)', () => {
  const s = scratch();
  const r = step(s, [], { QUIET_TICKET_EXIT: '2' });
  assert.match(r.stdout, /\[relay\] the quiet-ticket check FAILED \(exit 2;/);
  assert.match(r.stdout, /returned 0/);
  assert.deepEqual(s.calls(), ['stale_ready --check', 'stale_answer --check', 'reconcile --check', 'quiet_ticket --check']);
});

test('a failing reconcile check is one FAILED line and the relay\'s verdict is unchanged (SP-354)', () => {
  const s = scratch();
  const r = step(s, [], { RECONCILE_EXIT: '2' });
  assert.match(r.stdout, /\[relay\] the reconcile check FAILED \(exit 2;/);
  assert.equal(r.stdout.split('\n').filter((l) => /FAILED/.test(l)).length, 1);
  assert.match(r.stdout, /returned 0/);
});

test('a checkout without a watchdog says so in one line and carries on', () => {
  const s = scratch({ answer: false });
  const r = step(s);
  assert.match(r.stdout, /stale-answer: not in this checkout \(no scripts\/stale_answer\.mjs\)/);
  assert.deepEqual(s.calls(), ['stale_ready --check', 'reconcile --check', 'quiet_ticket --check']);
  assert.match(r.stdout, /returned 0/);
});

// A project with no bus (SP-386): every watchdog has nowhere to post. The real
// ones then exit 2 under --check ("names no busProject"), and a due alarm from
// throughput (exit 3) or checkout-currency (exit 1) cannot land, so each read
// as a FAILED line on every relay pass. The stand-ins below behave the same
// way, and the pass below runs the steps in run_relay.sh's order.
const HEARTBEAT_LIB = join(HERE, 'relay_heartbeat.sh');
const QUEUE_LIB = join(HERE, 'relay_queue_watchdogs.sh');

function busScratch() {
  const s = scratch();
  const nowhere = (name, code) => `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(s.repo, 'calls'))}, ${JSON.stringify(name)} + ' ' + args.join(' ') + '\\n');
if (process.env.${name.toUpperCase()}_EXIT) process.exit(Number(process.env.${name.toUpperCase()}_EXIT));
// With no bus a post is due and cannot land; a dry run, --no-post or a report posts nothing.
process.exit(!(process.env.BUS || process.env.HOME_BUS) && args.includes('--check') && !args.includes('--dry-run') && !args.includes('--no-post') ? ${code} : 0);
`;
  for (const [name, code] of [['heartbeat', 2], ['stale_ready', 2], ['stale_answer', 2], ['reconcile', 2], ['quiet_ticket', 2], ['loop_throughput', 3], ['checkout_currency', 1]]) {
    writeFileSync(join(s.repo, 'scripts', `${name}.mjs`), nowhere(name, code));
  }
  // The config reader: BUS is the busProject; HOME_BUS the home project's bus
  // that `alarmBus` falls back to (SP-514); CONFIG_EXIT a config it cannot read.
  writeFileSync(join(s.repo, 'scripts', 'project_config.mjs'), `if (!['busProject', 'alarmBus'].includes(process.argv[2]) || (process.argv[2] === 'alarmBus' && process.env.OLD_RELEASE)) process.exit(2); // OLD_RELEASE: a release older than SP-514
if (process.env.CONFIG_EXIT) { console.error('project_config: the project config is not usable'); process.exit(Number(process.env.CONFIG_EXIT)); }
console.log(process.argv[2] === 'alarmBus' ? (process.env.BUS || process.env.HOME_BUS || '') : (process.env.BUS || ''));
`);
  return s;
}

/** The watchdog steps of a relay pass, as scripts/run_relay.sh runs them. */
function pass(s, env = {}) {
  const script = `source "$1"; source "$2"; source "$3"; REPO="$4"; SLUG=example
BUS_STATE="$(relay_bus_state "$REPO")"
NO_BUS=""
if [ "$BUS_STATE" = "no" ]; then NO_BUS=yes; relay_no_bus_line "$SLUG"
elif [ "$BUS_STATE" = "predates" ]; then NO_BUS=yes; relay_predates_line "$SLUG" release-3
elif [ "$BUS_STATE" = "yes" ]; then HOME_BUS="$(relay_home_bus "$REPO")"; [ -n "$HOME_BUS" ] && relay_home_bus_line "$SLUG" "$HOME_BUS"; fi
run_relay_heartbeat "$REPO" 30 \${NO_BUS:+--no-bus}
run_relay_watchdogs "$REPO" 30 \${NO_BUS:+--no-bus}
run_relay_queue_watchdogs "$REPO" 30 abc123 "" \${NO_BUS:+--no-bus}
echo "===== END relay"`;
  return spawnSync('bash', ['-c', script, 'x', HEARTBEAT_LIB, LIB, QUEUE_LIB, s.repo], {
    encoding: 'utf8',
    env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', BUS: '', HOME_BUS: '', CONFIG_EXIT: '', ...env },
  });
}

test('relay_bus_state: yes with a busProject, no with none, unknown when the config cannot be read', () => {
  const s = busScratch();
  const state = (env) => spawnSync('bash', ['-c', 'source "$1"; relay_bus_state "$2"', 'x', LIB, s.repo], { encoding: 'utf8', env: { ...process.env, BUS: '', HOME_BUS: '', CONFIG_EXIT: '', ...env } }).stdout;
  assert.equal(state({ BUS: 'example-bus' }), 'yes\n');
  assert.equal(state({ HOME_BUS: 'home-bus' }), 'yes\n', 'a home bus to fall back on is somewhere to post');
  assert.equal(state({}), 'no\n');
  assert.equal(state({ CONFIG_EXIT: '1' }), 'unknown\n');
});

test('no bus and no home bus: one FAILED line, never "expected", and the watchdogs only report', () => {
  const s = busScratch();
  const r = pass(s);
  assert.equal(r.stdout.split('\n').filter((l) => /has no bus \(no busProject/.test(l)).length, 1, r.stdout);
  assert.match(r.stdout, /\[relay\] FAILED: example has no bus \(no busProject in its project config\) and the tracker home project's bus could not be found/);
  assert.doesNotMatch(r.stdout, /expected, not a failure/);
  assert.deepEqual(s.calls(), ['heartbeat ', 'loop_throughput --check --no-post', 'checkout_currency --before abc123'],
    'the heartbeat lists the lanes, throughput reads (on its hourly limit) and posts nothing, the currency check reports; the ticket watchdogs do not run');
  assert.match(r.stdout, /===== END relay/);
});

test('no bus of its own but a home bus: its alarms go there and every watchdog runs with --check (SP-514)', () => {
  const s = busScratch();
  const r = pass(s, { HOME_BUS: 'spirality' });
  assert.match(r.stdout, /\[relay\] example has no bus of its own, so its alarms go to spirality's bus/);
  assert.doesNotMatch(r.stdout, /skipped|expected, not a failure|FAILED/);
  assert.deepEqual(s.calls(), ['heartbeat --check', 'stale_ready --check', 'stale_answer --check', 'reconcile --check', 'quiet_ticket --check', 'loop_throughput --check', 'checkout_currency --check --before abc123'],
    'no --no-bus: the heartbeat and the ticket watchdogs run as for a project with a bus');
});

test('a release older than the home-bus fallback keeps --no-bus and says so, never FAILED lines every pass (SP-514)', () => {
  const s = busScratch();
  const r = pass(s, { OLD_RELEASE: '1' });
  assert.match(r.stdout, /\[relay\] example has no bus of its own, and the release it runs \(release-3\) predates the home-bus fallback/);
  assert.doesNotMatch(r.stdout, /FAILED/);
  assert.deepEqual(s.calls(), ['heartbeat ', 'loop_throughput --check --no-post', 'checkout_currency --before abc123']);
  const own = pass(busScratch(), { OLD_RELEASE: '1', BUS: 'example-bus' });
  assert.doesNotMatch(own.stdout, /predates/, 'an old release with a bus of its own runs as before');
});

test('a bus: no skip line, every watchdog runs with --check exactly as before', () => {
  const s = busScratch();
  const r = pass(s, { BUS: 'example-bus' });
  assert.doesNotMatch(r.stdout, /skipped/);
  assert.doesNotMatch(r.stdout, /FAILED/);
  assert.deepEqual(s.calls(), ['heartbeat --check', 'stale_ready --check', 'stale_answer --check', 'reconcile --check', 'quiet_ticket --check', 'loop_throughput --check', 'checkout_currency --check --before abc123']);
});

test('a bus whose posts fail still reads FAILED: the skip is only for a project with no bus', () => {
  const s = busScratch();
  const r = pass(s, { BUS: 'example-bus', STALE_READY_EXIT: '2', CHECKOUT_CURRENCY_EXIT: '1' });
  assert.match(r.stdout, /\[relay\] the stale-ready check FAILED \(exit 2;/);
  assert.match(r.stdout, /\[relay\] the checkout-currency check FAILED \(exit 1;/);
});

test('a config that cannot be read is never taken for "no bus": every watchdog runs and its failure is said', () => {
  const s = busScratch();
  const r = pass(s, { CONFIG_EXIT: '1' });
  assert.doesNotMatch(r.stdout, /skipped/);
  assert.match(r.stdout, /\[relay\] the heartbeat check FAILED \(exit 2;/);
  assert.match(r.stdout, /\[relay\] the stale-ready check FAILED \(exit 2;/);
});

test('no bus: a watchdog failing for another reason still reads FAILED', () => {
  const s = busScratch();
  const r = pass(s, { HEARTBEAT_EXIT: '1', LOOP_THROUGHPUT_EXIT: '4', CHECKOUT_CURRENCY_EXIT: '1' });
  assert.match(r.stdout, /has no bus \(no busProject/);
  assert.match(r.stdout, /\[relay\] the heartbeat check FAILED \(exit 1;/);
  assert.match(r.stdout, /\[relay\] the throughput check FAILED \(exit 4;/);
  assert.match(r.stdout, /\[relay\] the checkout-currency check FAILED \(exit 1;/);
  const quiet = pass(s, { HEARTBEAT_EXIT: '3' });
  assert.doesNotMatch(quiet.stdout, /heartbeat check FAILED/, 'exit 3 without --check is a quiet lane, already listed');
});

test('run_relay.sh asks about the bus once and hands --no-bus to every watchdog step', () => {
  const sh = readFileSync(join(HERE, '..', 'run_relay.sh'), 'utf8');
  // The checkout whose watchdogs run (a project's release), never Spirality's main (SP-514).
  assert.equal(sh.split('relay_bus_state "$RUN_DIR"').length - 1, 1);
  assert.doesNotMatch(sh, /relay_bus_state "\$REPO"/);
  assert.match(sh, /elif \[ "\$BUS_STATE" = "predates" \]; then\n  NO_BUS=yes\n  relay_predates_line "\$SLUG" "\$\(basename "\$RUN_DIR"\)"\nelif \[ "\$BUS_STATE" = "yes" \]; then\n  HOME_BUS="\$\(relay_home_bus "\$RUN_DIR"\)"\n  \[ -n "\$HOME_BUS" \] && relay_home_bus_line "\$SLUG" "\$HOME_BUS"\nfi/);
  for (const step of ['run_relay_heartbeat "$RUN_DIR"', 'run_relay_watchdogs "$RUN_DIR"', 'run_relay_queue_watchdogs "$RUN_DIR"']) {
    const line = sh.split('\n').find((l) => l.includes(step));
    assert.ok(line && line.includes('${NO_BUS:+--no-bus}'), `${step} gets --no-bus`);
  }
  assert.ok(sh.indexOf('relay_bus_state "$RUN_DIR"') < sh.indexOf('run_relay_heartbeat "$RUN_DIR"'));
});

// The funnel watchdog (SP-490): run for a project that sets trackerPublicUrl,
// skipped silently for one that does not, and never able to fail the relay.
function funnelScratch({ url }) {
  const s = scratch();
  writeFileSync(join(s.repo, 'scripts', 'funnel_watchdog.mjs'), `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(s.repo, 'calls'))}, 'funnel ' + process.argv.slice(2).join(' ') + '\\n');
process.exit(Number(process.env.FUNNEL_EXIT || 0));
`);
  writeFileSync(join(s.repo, 'scripts', 'project_config.mjs'), `if (process.argv[2] !== 'trackerPublicUrl') process.exit(2);
console.log(${JSON.stringify(url)});
`);
  return s;
}

test('the funnel watchdog runs first for a project with a trackerPublicUrl, and a dry run passes --dry-run', () => {
  const s = funnelScratch({ url: 'https://example.ts.net:8443' });
  step(s);
  step(s, ['--dry-run']);
  assert.deepEqual(s.calls().filter((c) => c.startsWith('funnel')), ['funnel ', 'funnel --dry-run']);
});

test('a project with no trackerPublicUrl runs no funnel watchdog and says nothing about it', () => {
  const s = funnelScratch({ url: '' });
  const r = step(s);
  assert.deepEqual(s.calls().filter((c) => c.startsWith('funnel')), []);
  assert.doesNotMatch(r.stdout, /funnel/);
});

test('a failing funnel watchdog is one FAILED line, the ticket watchdogs still run, and the relay is not failed', () => {
  const s = funnelScratch({ url: 'https://example.ts.net:8443' });
  const r = step(s, [], { FUNNEL_EXIT: '1' });
  assert.equal(r.stdout.split('\n').filter((l) => /\[relay\] the funnel check FAILED \(exit 1;/.test(l)).length, 1, r.stdout);
  assert.deepEqual(s.calls().filter((c) => !c.startsWith('funnel')), ['stale_ready --check', 'stale_answer --check', 'reconcile --check', 'quiet_ticket --check']);
  assert.match(r.stdout, /returned 0/);
});

test('a checkout without the funnel watchdog says so in one line', () => {
  const s = scratch();
  const r = step(s);
  assert.match(r.stdout, /funnel: not in this checkout \(no scripts\/funnel_watchdog\.mjs\)/);
  assert.match(r.stdout, /returned 0/);
});

// The daily plist-drift check (SP-499): run_relay_plist_drift, with a stand-in
// scripts/plist_drift.mjs that records what it was asked and exits as told.
function driftScratch({ standIn = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'relay-plist-drift-'));
  mkdirSync(join(repo, 'scripts'));
  copyFileSync(join(HERE, '..', 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  writeFileSync(join(repo, 'scripts', 'install_loop_runner.sh'), '#!/bin/bash\n');
  if (standIn) {
    writeFileSync(join(repo, 'scripts', 'plist_drift.mjs'), `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(repo, 'calls'))}, process.argv.slice(2).join(' ') + '\\n');
process.exit(Number(process.env.DRIFT_EXIT || 0));
`);
  }
  writeFileSync(join(repo, 'calls'), '');
  return { repo, stamp: join(repo, 'stamp'), calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean) };
}

function driftStep(s, args = [], env = {}) {
  return spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_plist_drift "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', s.stamp, ...args], {
    encoding: 'utf8',
    env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', ...env },
  });
}

test('the plist-drift check runs once a day: it runs, stamps, and the next wake does nothing and prints nothing (SP-499)', () => {
  const s = driftScratch();
  const first = driftStep(s);
  assert.deepEqual(s.calls(), [`check --installer ${join(s.repo, 'scripts', 'install_loop_runner.sh')}`]);
  assert.match(first.stdout, /returned 0/);
  assert.match(readFileSync(s.stamp, 'utf8'), /^\d+\n$/);
  const second = driftStep(s);
  assert.equal(s.calls().length, 1, 'less than a day later it does not run');
  assert.equal(second.stdout.trim(), 'returned 0');
  // A day later it is due again.
  writeFileSync(s.stamp, `${Math.floor(Date.now() / 1000) - 86400 - 5}\n`);
  driftStep(s);
  assert.equal(s.calls().length, 2);
});

test('a failing plist-drift check is one FAILED line, writes no stamp (so the next wake tries again), and the relay is never failed (SP-499)', () => {
  const s = driftScratch();
  const r = driftStep(s, [], { DRIFT_EXIT: '1' });
  assert.match(r.stdout, /\[relay\] the plist drift check FAILED \(exit 1;/);
  assert.match(r.stdout, /returned 0/);
  assert.equal(existsSync(s.stamp), false);
  driftStep(s);
  assert.equal(s.calls().length, 2);
});

test('a dry run passes --dry-run, runs whatever the stamp says and writes no stamp; a checkout without the check prints nothing (SP-499)', () => {
  const s = driftScratch();
  const fresh = `${Math.floor(Date.now() / 1000)}\n`;
  writeFileSync(s.stamp, fresh);
  driftStep(s, ['--dry-run']);
  assert.match(s.calls()[0], / --dry-run$/);
  assert.equal(readFileSync(s.stamp, 'utf8'), fresh, 'the stamp is left as it was');
  const none = driftScratch({ standIn: false });
  const r = driftStep(none);
  assert.equal(r.stdout.trim(), 'returned 0');
  assert.equal(existsSync(none.stamp), false);
});

// The sweep over projects installed from Spirality (SP-499): each gets its own
// check, --project and stamp; Spirality's own relay and wizard copies are not named.
test('the plist-drift sweep checks each project whose relay runs Spirality\'s script, with its own project, label and stamp (SP-499)', () => {
  const s = driftScratch();
  mkdirSync(join(s.repo, 'scripts', 'lib'));
  writeFileSync(join(s.repo, 'scripts', 'lib', 'wizardRelays.mjs'), `console.log('project\\talpha\\t/p/alpha\\talpha'); console.log('project\\tbeta\\t/p/beta\\tbeta-lane'); console.log('skipped\\tx\\twhy');\n`);
  const run = () => spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_plist_drift_sweep "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', join(s.repo, 'logs'), join(s.repo, 'agents')], {
    encoding: 'utf8', env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1' },
  });
  mkdirSync(join(s.repo, 'logs'));
  const first = run();
  const installer = join(s.repo, 'scripts', 'install_loop_runner.sh');
  assert.deepEqual(s.calls(), [`check --installer ${installer} --project /p/alpha --label alpha`, `check --installer ${installer} --project /p/beta --label beta`]);
  assert.match(first.stdout, /returned 0/);
  assert.ok(existsSync(join(s.repo, 'logs', 'alpha-relay.plist-drift')) && existsSync(join(s.repo, 'logs', 'beta-lane-relay.plist-drift')), 'the stamp is named for the lane name, the label stays the slug');
  assert.equal(existsSync(join(s.repo, 'logs', 'beta-relay.plist-drift')), false);
  run();
  assert.equal(s.calls().length, 2, 'a day has not passed: nothing runs again');
  // One project failing leaves no stamp, does not stop the next, and never fails the relay.
  rmSync(join(s.repo, 'logs', 'alpha-relay.plist-drift'));
  const failing = spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_plist_drift_sweep "$@"; echo "returned $?"', 'x', LIB, s.repo, '30', join(s.repo, 'logs'), join(s.repo, 'agents')], {
    encoding: 'utf8', env: { ...process.env, RUN_WITH_TIME_LIMIT_POLL: '1', DRIFT_EXIT: '1' },
  });
  assert.match(failing.stdout, /plist drift check FAILED/);
  assert.match(failing.stdout, /returned 0/);
  assert.equal(existsSync(join(s.repo, 'logs', 'alpha-relay.plist-drift')), false);
});
