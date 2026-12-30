/**
 * The three SP-268 watchdog scripts and their two shell hooks, run for real
 * against fakes: a fake `npm` on a `PATH` holding nothing else stands in for
 * the door (so nothing reaches the tracker, Doppler or the bus), a scratch git
 * repository with its own bare origin stands in for the checkout, and
 * SPIRALITY_PROJECT names a temporary copy of this project's config whose
 * `logDir` is a temporary folder (so no real stamp is read or written).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_DIR = path.dirname(process.execPath);
const GIT = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();

const FAKE_NPM = `#!/bin/sh
case "$*" in
  *" tickets "*)
    if [ -z "$STUB_TASKS" ]; then echo "tickets FAILED: stubbed outage" >&2; exit 1; fi
    /bin/cat "$STUB_TASKS" ;;
  *" pause-check "*)
    if [ -n "$STUB_DISK_HELD" ]; then echo "held for disk space: 8.0 GB free, below the 10 GB limit (stub)"; exit 3; fi
    exit 0 ;;
  *" status-moves "*)
    if [ -n "$FAKE_MOVES_FAIL" ]; then echo "status-moves FAILED: stubbed outage" >&2; exit 1; fi
    if [ -n "$STUB_MOVES" ]; then /bin/cat "$STUB_MOVES"; else echo '[]'; fi ;;
  *" bus-post "*)
    # Read the message first, as the real bus-post does: exiting with it unread
    # races the writer into EPIPE on a slow runner (CI, 2026-11-18, PR #326).
    if [ -n "$FAKE_POST_FAILS" ]; then /bin/cat >/dev/null; echo "bus-post: the tracker is down (stub)" >&2; exit 1; fi
    # The message comes on stdin (--body-file -) or in the file it names.
    body=-; prev=; for a in "$@"; do [ "$prev" = "--body-file" ] && body="$a"; prev="$a"; done
    echo "--- POST ---" >> "$STUB_POSTS"
    if [ "$body" = "-" ]; then /bin/cat >> "$STUB_POSTS"; else /bin/cat "$body" >> "$STUB_POSTS"; fi
    echo >> "$STUB_POSTS" ;;
  *) echo "fake npm: not expected: $*" >&2; exit 9 ;;
esac
`;

function bench() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp268-'));
  const project = path.join(dir, 'project');
  const logs = path.join(dir, 'logs');
  const bin = path.join(dir, 'bin');
  const postsFile = path.join(dir, 'posts.txt');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const config = JSON.parse(fs.readFileSync(path.join(REPO, 'spirality.project.json'), 'utf8'));
  config.logDir = logs;
  fs.writeFileSync(path.join(project, 'spirality.project.json'), JSON.stringify(config, null, 2));
  fs.writeFileSync(path.join(bin, 'npm'), FAKE_NPM, { mode: 0o755 });
  fs.writeFileSync(postsFile, '');
  const stamps = path.join(logs, `${config.projectSlug}-watchdogs`);
  return {
    dir, logs, stamps, slug: config.projectSlug,
    posts: () => fs.readFileSync(postsFile, 'utf8'),
    postCount: () => fs.readFileSync(postsFile, 'utf8').split('--- POST ---').length - 1,
    env: (extra = {}) => ({
      ...process.env,
      // The fake npm, node and git, nothing else: no gh, no doppler, no network.
      PATH: [bin, NODE_DIR, path.dirname(GIT), '/usr/bin', '/bin'].join(':'),
      SPIRALITY_PROJECT: project,
      STUB_POSTS: postsFile,
      STUB_TASKS: '',
      ...extra,
    }),
    run(script, args, { cwd = REPO, env = {} } = {}) {
      const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', script), ...args], {
        cwd, encoding: 'utf8', timeout: 60000, env: this.env(env),
      });
      assert.equal(r.error, undefined, String(r.error));
      return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, stdout: r.stdout || '' };
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const ticket = (id, status, createdAgoMs, sinceAgoMs) => {
  const now = Date.now();
  return {
    id, name: `ticket ${id}`, status,
    created: new Date(now - createdAgoMs).toISOString(),
    updated: new Date(now - sinceAgoMs).toISOString(),
    statusSince: new Date(now - sinceAgoMs).toISOString(),
  };
};
const HOUR = 3600000;
const DAY = 24 * HOUR;

// --- throughput ------------------------------------------------------------------

test('npm run throughput prints the queue counts and what moved, and posts nothing', () => {
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    fs.writeFileSync(tasks, JSON.stringify([
      ticket('SP-1', 'live', 3 * DAY, 2 * HOUR),
      ticket('SP-2', 'queued', 3 * DAY, 3 * DAY),
      ticket('SP-3', 'rework', 3 * DAY, 3 * DAY),
      ticket('SP-4', 'in review', 2 * DAY, HOUR),
    ]));
    const r = b.run('loop_throughput.mjs', [], { env: { STUB_TASKS: tasks } });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /MOVING/);
    assert.match(r.out, /1 ticket\(s\) reached Live in the last 24h/);
    assert.match(r.out, /2 queued, 1 in flight, 3 a loop can move\./);
    assert.match(r.out, /0 waiting on Dane, 0 requested \(no loop moves these\)\./);
    assert.match(r.out, /Rework pull requests could NOT be read/, 'no gh here: said, not shown as none');
    assert.equal(b.postCount(), 0, 'without --check nothing is posted');
    assert.equal(fs.existsSync(b.stamps), false, 'and nothing is written');
  } finally { b.cleanup(); }
});

test('an empty queue is IDLE, not an unreadable one; a config it cannot read exits 4, not a verdict', () => {
  // SP-268, review round 1: a new project's empty queue used to read as
  // UNKNOWN "no tickets came back" and post every 6 hours.
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    fs.writeFileSync(tasks, '[]');
    const empty = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks } });
    assert.equal(empty.status, 0, empty.out);
    assert.match(empty.out, /IDLE/);
    assert.doesNotMatch(empty.out, /UNKNOWN/);
    assert.equal(b.postCount(), 0, 'nothing posted for a healthy, empty queue');

    // 2 is UNKNOWN, which the relay treats as a reading said on the bus. A
    // watchdog that could not start must exit outside 0-2 so it is named.
    const broken = b.run('loop_throughput.mjs', [], { env: { STUB_TASKS: tasks, SPIRALITY_PROJECT: path.join(b.dir, 'no-such-project') } });
    assert.equal(broken.status, 4, broken.out);
    assert.match(broken.out, /the project config could not be read/);
  } finally { b.cleanup(); }
});

test('a stalled queue is not announced while a lane is held for low disk space, and is once the hold lifts (SP-811)', () => {
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    fs.writeFileSync(tasks, JSON.stringify([
      ticket('SP-1', 'live', 9 * DAY, 3 * DAY),
      ticket('SP-2', 'queued', 9 * DAY, 3 * DAY),
    ]));
    const held = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks, STUB_DISK_HELD: '1' } });
    assert.equal(b.postCount(), 0, 'held on purpose: no STALLED post');
    assert.match(held.out, /Not posting the stall: .*held for low disk space/);
    const lifted = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks } });
    assert.equal(lifted.status, 1);
    assert.equal(b.postCount(), 1, 'the hold lifted and the stall is real: it posts');
  } finally { b.cleanup(); }
});

test('a stalled queue under --check is one ALARM, then quiet inside the window; a failed post exits 3', () => {
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    fs.writeFileSync(tasks, JSON.stringify([
      ticket('SP-1', 'live', 9 * DAY, 3 * DAY),
      ticket('SP-2', 'queued', 9 * DAY, 3 * DAY),
    ]));
    const failed = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks, FAKE_POST_FAILS: '1' } });
    assert.equal(failed.status, 3, 'the post did not land: said, and a distinct exit');
    assert.match(failed.out, /Could NOT post to the bus \(bus-post exited 1: bus-post: the tracker is down \(stub\)\)/);
    assert.equal(b.postCount(), 0);

    const first = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks } });
    assert.equal(first.status, 1, 'STALLED');
    assert.equal(b.postCount(), 1);
    assert.match(b.posts(), /ALARM: 🐌 \*\*The queue is not getting shorter\.\*\*/);
    const second = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks } });
    assert.equal(second.status, 1);
    assert.equal(b.postCount(), 1, 'not again within 6 hours');
    assert.match(second.out, /Already reported within the last 6h/);
  } finally { b.cleanup(); }
});

// --- claim churn (SP-705) --------------------------------------------------------

const claimMoves = (id, count, { spreadHours = 1 } = {}) => {
  const now = Date.now();
  const moves = [{ at: String(now - 40 * HOUR), to: 'queued' }];
  for (let n = 0; n < count; n += 1) moves.push({ at: String(now - (n + 1) * spreadHours * HOUR), to: 'building' });
  return { id, name: `Name of ${id}`, status: 'queued', moves };
};

test('a ticket claimed six times in a day is one ALARM naming it, not again inside 6 hours, and said again after a recovery', () => {
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    const moves = path.join(b.dir, 'moves.json');
    fs.writeFileSync(tasks, JSON.stringify([ticket('SP-1', 'live', 3 * DAY, 2 * HOUR), ticket('UB-36', 'queued', 3 * DAY, HOUR)]));
    fs.writeFileSync(moves, JSON.stringify([claimMoves('UB-36', 6)]));
    const env = { STUB_TASKS: tasks, STUB_MOVES: moves };

    const dry = b.run('loop_throughput.mjs', ['--check', '--force', '--dry-run'], { env });
    assert.equal(dry.status, 0, dry.out);
    assert.match(dry.out, /--dry-run — this is what would go to the bus, and nothing was sent:/);
    assert.match(dry.out, /ALARM: 🚨 \*\*UB-36 "Name of UB-36" was claimed 6 times in 24 hours\*\*/);
    assert.equal(b.postCount(), 0);
    assert.equal(fs.existsSync(b.stamps), false, 'a dry run writes nothing');

    const first = b.run('loop_throughput.mjs', ['--check', '--force'], { env });
    assert.equal(first.status, 0, first.out);
    assert.equal(b.postCount(), 1);
    assert.match(b.posts(), /UB-36 "Name of UB-36" was claimed 6 times in 24 hours/);
    const again = b.run('loop_throughput.mjs', ['--check', '--force'], { env });
    assert.equal(b.postCount(), 1, 'not twice inside 6 hours');
    assert.match(again.out, /UB-36 already reported within the last 6h/);

    // Five claims: below the threshold, so the stamp clears.
    fs.writeFileSync(moves, JSON.stringify([claimMoves('UB-36', 5)]));
    b.run('loop_throughput.mjs', ['--check', '--force'], { env });
    assert.equal(b.postCount(), 1);
    fs.writeFileSync(moves, JSON.stringify([claimMoves('UB-36', 7)]));
    b.run('loop_throughput.mjs', ['--check', '--force'], { env });
    assert.equal(b.postCount(), 2, 'a new breach after a reading below the threshold is posted at once');
  } finally { b.cleanup(); }
});

test('six claims spread over 30 hours raise nothing; a failed read of the moves is UNKNOWN, exit 2, and clears no stamp', () => {
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    const moves = path.join(b.dir, 'moves.json');
    fs.writeFileSync(tasks, JSON.stringify([ticket('SP-1', 'live', 3 * DAY, 2 * HOUR), ticket('UB-36', 'queued', 3 * DAY, HOUR)]));
    fs.writeFileSync(moves, JSON.stringify([claimMoves('UB-36', 6, { spreadHours: 5 })]));
    const spread = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks, STUB_MOVES: moves } });
    assert.equal(spread.status, 0, spread.out);
    assert.equal(b.postCount(), 0);

    fs.mkdirSync(b.stamps, { recursive: true });
    const stamp = path.join(b.stamps, 'claim-churn-UB-36.stamp');
    fs.writeFileSync(stamp, `${new Date().toISOString()}\n`);
    const unread = b.run('loop_throughput.mjs', ['--check', '--force'], { env: { STUB_TASKS: tasks, FAKE_MOVES_FAIL: '1' } });
    assert.equal(unread.status, 2, unread.out);
    assert.match(unread.out, /UNKNOWN claim churn: the door's status-moves read failed: status-moves FAILED: stubbed outage/);
    assert.equal(fs.existsSync(stamp), true, 'an unreadable reading is no recovery');
  } finally { b.cleanup(); }
});

test('--no-post (a project with no bus, SP-386) posts nothing and still reads only once an hour', () => {
  // Review round 1 on SP-386: the relay ran a bus-less project's check as a
  // --dry-run, which skips the hourly read stamp, so every ten-minute wake
  // read the whole queue and GitHub again.
  const b = bench();
  try {
    const tasks = path.join(b.dir, 'tasks.json');
    fs.writeFileSync(tasks, JSON.stringify([
      ticket('SP-1', 'live', 9 * DAY, 3 * DAY),
      ticket('SP-2', 'queued', 9 * DAY, 3 * DAY),
    ]));
    // FAKE_POST_FAILS: a post attempted here would exit 3, so exit 1 proves none was.
    const first = b.run('loop_throughput.mjs', ['--check', '--no-post'], { env: { STUB_TASKS: tasks, FAKE_POST_FAILS: '1' } });
    assert.equal(first.status, 1, `STALLED is still the verdict: ${first.out}`);
    assert.match(first.out, /--no-post — this project has no bus, so this was not sent anywhere:/);
    assert.match(first.out, /The queue is not getting shorter/);
    assert.equal(b.postCount(), 0, 'nothing posted');
    assert.equal(fs.existsSync(path.join(b.stamps, 'throughput-read.stamp')), true, 'the hourly read stamp is written');
    assert.equal(fs.existsSync(path.join(b.stamps, 'stalled-loop-queue.stamp')), false, 'no post stamp is written');

    const second = b.run('loop_throughput.mjs', ['--check', '--no-post'], { env: { STUB_TASKS: tasks } });
    assert.equal(second.status, 0, second.out);
    assert.match(second.out, /Read within the last hour — not asking the tracker or GitHub again\./);
    assert.doesNotMatch(second.out, /STALLED/, 'the second pass did not read');
    assert.equal(b.postCount(), 0);
  } finally { b.cleanup(); }
});

// --- the failed-pass report ------------------------------------------------------

test('a failed pass is one bus line naming the lane and its exit; a failed post exits 1', () => {
  const b = bench();
  try {
    const log = path.join(b.dir, 'lane.log');
    fs.writeFileSync(log, 'line one\nFailed to authenticate. API Error: 403\n===== END /loop-build (exit 1) =====\n');

    const down = b.run('report_job_failure.mjs', ['--job', 'loop-build', '--status', '1', '--log', log], { env: { FAKE_POST_FAILS: '1' } });
    assert.equal(down.status, 1);
    assert.match(down.out, /could NOT post loop-build's failure to the bus/);
    assert.equal(fs.existsSync(path.join(b.stamps, 'failed-loop-build.stamp')), false, 'not stamped, so the next failure tries again');

    const r = b.run('report_job_failure.mjs', ['--job', 'loop-build', '--status', '1', '--log', log]);
    assert.equal(r.status, 0, r.out);
    assert.equal(b.postCount(), 1);
    assert.match(b.posts(), /^ALARM: 🚨 \*\*loop-build FAILED on .+\*\*, exit status 1 at .+ MT\./m);
    assert.match(b.posts(), /Failed to authenticate\. API Error: 403/);
    assert.ok(fs.existsSync(path.join(b.stamps, 'failed-loop-build.stamp')));

    const again = b.run('report_job_failure.mjs', ['--job', 'loop-build', '--status', '1', '--log', log]);
    assert.equal(again.status, 0);
    assert.equal(b.postCount(), 1, 'once per lane per 6 hours');
    const other = b.run('report_job_failure.mjs', ['--job', 'loop-review', '--status', '124', '--log', log]);
    assert.equal(other.status, 0);
    assert.equal(b.postCount(), 2, 'another lane has its own window');

    assert.equal(b.run('report_job_failure.mjs', ['--status', '1']).status, 2, 'no --job: refused, nothing posted');
    assert.equal(b.postCount(), 2);

    // --clear (a relay step's good pass) drops the reminder, so a new failure is said at once; it posts nothing.
    const cleared = b.run('report_job_failure.mjs', ['--job', 'loop-build', '--clear']);
    assert.equal(cleared.status, 0, cleared.out);
    assert.equal(fs.existsSync(path.join(b.stamps, 'failed-loop-build.stamp')), false);
    assert.equal(b.postCount(), 2, 'clearing posts nothing');
    assert.equal(b.run('report_job_failure.mjs', ['--job', 'loop-build', '--clear']).status, 0, 'nothing to clear is fine');
    b.run('report_job_failure.mjs', ['--job', 'loop-build', '--status', '1', '--log', log]);
    assert.equal(b.postCount(), 3, 'said again at once after a clear');
  } finally { b.cleanup(); }
});

// --- checkout currency, against a scratch checkout --------------------------------

function git(cwd, ...args) {
  const r = spawnSync(GIT, args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function scratchCheckout(dir) {
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  const other = path.join(dir, 'other');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, work);
  git(work, 'checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(work, 'README'), 'hello\n');
  git(work, 'add', 'README');
  git(work, 'commit', '-q', '-m', 'first');
  git(work, 'push', '-q', 'origin', 'main');
  git(dir, 'clone', '-q', origin, other);
  return { origin, work, other };
}

test('checkout:current reads current, behind with the blocking files, and behind, pulled; it never pulls', () => {
  const b = bench();
  try {
    const { work, other } = scratchCheckout(b.dir);
    const current = b.run('checkout_currency.mjs', [], { cwd: work });
    assert.equal(current.status, 0, current.out);
    assert.match(current.stdout, /^current\n/);

    // Main gains a file that sits here untracked: the 2026-09-01 incident.
    fs.mkdirSync(path.join(other, 'docs'));
    fs.writeFileSync(path.join(other, 'docs', 'report.json'), '{}\n');
    git(other, 'add', 'docs/report.json');
    git(other, 'commit', '-q', '-m', 'track the report');
    git(other, 'push', '-q', 'origin', 'main');
    fs.mkdirSync(path.join(work, 'docs'));
    fs.writeFileSync(path.join(work, 'docs', 'report.json'), '{"local":true}\n');

    const before = git(work, 'rev-parse', 'HEAD');
    // It never fetches (SP-268, review round 1): until the relay's pull
    // fetches, it reads origin/main as the last fetch left it.
    const unfetched = b.run('checkout_currency.mjs', ['--dry-run'], { cwd: work });
    assert.match(unfetched.stdout, /^current\n/, 'no fetch of its own: the new commit is not seen yet');
    git(work, 'fetch', '-q', 'origin', 'main'); // the relay's pull, fetching
    const blocked = b.run('checkout_currency.mjs', ['--check'], { cwd: work });
    assert.equal(blocked.status, 0, blocked.out);
    assert.match(blocked.stdout, /^behind, could not pull: 1 untracked file\(s\) would be overwritten by the update: docs\/report\.json\n/);
    assert.equal(git(work, 'rev-parse', 'HEAD'), before, 'it never pulls');
    assert.equal(b.postCount(), 1);
    assert.match(b.posts(), /^ALARM: STALE CHECKOUT on /m);
    assert.match(b.posts(), /docs\/report\.json/);

    // The relay's pull, once the file is moved, then the reading after it.
    fs.rmSync(path.join(work, 'docs', 'report.json'));
    git(work, 'pull', '-q', '--ff-only', 'origin', 'main');
    const pulled = b.run('checkout_currency.mjs', ['--check', '--before', before], { cwd: work });
    assert.equal(pulled.status, 0, pulled.out);
    assert.match(pulled.stdout, /^behind, pulled\n/);
    assert.equal(b.postCount(), 1, 'level again: nothing more posted');
    assert.equal(fs.existsSync(path.join(b.stamps, 'stale-checkout.stamp')), false, 'and the reminder is cleared');
  } finally { b.cleanup(); }
});

test('checkout:current names git\'s own reason from a refused pull, and a failed alarm post exits 1', () => {
  const b = bench();
  try {
    const { work, other } = scratchCheckout(b.dir);
    fs.writeFileSync(path.join(other, 'NEW'), 'x\n');
    git(other, 'add', 'NEW');
    git(other, 'commit', '-q', '-m', 'new');
    git(other, 'push', '-q', 'origin', 'main');
    git(work, 'fetch', '-q', 'origin', 'main'); // the relay's pull, fetching
    const said = path.join(b.dir, 'pull.txt');
    fs.writeFileSync(said, 'fatal: Not possible to fast-forward, aborting.\n');
    const r = b.run('checkout_currency.mjs', ['--check', '--pull-output', said], { cwd: work, env: { FAKE_POST_FAILS: '1' } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.stdout, /^behind, could not pull: the fast-forward failed: fatal: Not possible to fast-forward, aborting\.\n/);
    assert.match(r.out, /Could NOT post to the bus/);

    const waiting = b.run('checkout_currency.mjs', ['--check'], { cwd: work });
    assert.equal(waiting.status, 0);
    assert.match(waiting.stdout, /^behind, not pulled yet: /, 'nothing blocks it and no pull was refused: no alarm');
    assert.equal(b.postCount(), 0);
  } finally { b.cleanup(); }
});

// --- the two shell hooks -------------------------------------------------------------

function fakeRepo(dir, scripts) {
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'scripts', 'run_with_time_limit.sh'), path.join(repo, 'scripts', 'run_with_time_limit.sh'));
  fs.chmodSync(path.join(repo, 'scripts', 'run_with_time_limit.sh'), 0o755);
  for (const [name, code] of Object.entries(scripts)) {
    fs.writeFileSync(path.join(repo, 'scripts', name),
      `import fs from 'node:fs';\nfs.appendFileSync(process.env.CALLS, ${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' ') + '\\n');\nprocess.exit(Number(process.env[${JSON.stringify(`EXIT_${name.replace(/\W/g, '_')}`)}] || ${code}));\n`);
  }
  return repo;
}

function bash(script, env) {
  return spawnSync('/bin/bash', ['-c', script], { encoding: 'utf8', timeout: 60000, env: { ...process.env, ...env } });
}

test('the lane runner\'s hook reports a failed pass, clears the reminder on a good one, and never fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp268-lane-'));
  try {
    const repo = fakeRepo(dir, { 'report_job_failure.mjs': 0 });
    const calls = path.join(dir, 'calls.txt');
    const stamp = path.join(dir, 'failed-loop-build.stamp');
    const hook = path.join(REPO, 'scripts', 'lib', 'lane_failure.sh');
    const run = (code, extra = {}) => bash(`source "${hook}"; report_lane_pass "${repo}" "${stamp}" loop-build ${code} /logs/lane.log; echo "returned $?"`, { CALLS: calls, ...extra });

    fs.writeFileSync(stamp, 'then\n');
    const good = run(0);
    assert.match(good.stdout, /returned 0/);
    assert.equal(fs.existsSync(stamp), false, 'a good pass clears the reminder');
    assert.equal(fs.existsSync(calls), false, 'and reports nothing');

    const bad = run(1);
    assert.match(bad.stdout, /returned 0/);
    assert.equal(fs.readFileSync(calls, 'utf8'), 'report_job_failure.mjs --job loop-build --status 1 --log /logs/lane.log\n');

    const downed = run(124, { EXIT_report_job_failure_mjs: '1' });
    assert.match(downed.stdout, /the failed-pass report for \/loop-build did NOT reach the bus \(exit 1/);
    assert.match(downed.stdout, /returned 0/, 'a report that did not land never fails the runner');

    // A pass a usage limit closed is a pause: no report, one log line, the reminder untouched.
    fs.rmSync(calls, { force: true });
    fs.writeFileSync(stamp, 'then\n');
    const limited = bash(`source "${hook}"; report_lane_pass "${repo}" "${stamp}" loop-build 1 /logs/lane.log 1; echo "returned $?"`, { CALLS: calls });
    assert.match(limited.stdout, /\d{4}-\d\d-\d\d .* \/loop-build exited 1 because a usage limit closed the pass; no failure was reported/);
    assert.match(limited.stdout, /returned 0/);
    assert.equal(fs.existsSync(calls), false, 'a usage-limit pass posts no alarm');
    assert.equal(fs.readFileSync(stamp, 'utf8'), 'then\n', 'and leaves the reminder as found');
    fs.rmSync(stamp);
    bash(`source "${hook}"; report_lane_pass "${repo}" "${stamp}" loop-build 1 /logs/lane.log 1`, { CALLS: calls });
    assert.equal(fs.existsSync(stamp), false, 'and sets none');
    bash(`source "${hook}"; report_lane_pass "${repo}" "${stamp}" loop-build 1 /logs/lane.log 0`, { CALLS: calls });
    assert.ok(fs.existsSync(calls), 'any other non-zero exit still reports');

    fs.rmSync(path.join(repo, 'scripts', 'report_job_failure.mjs'));
    const missing = run(1);
    assert.match(missing.stdout, /no failed-pass report in this checkout/);
    assert.match(missing.stdout, /returned 0/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the nightly backup\'s wrapper reports a failed night, clears the reminder on a good one, and keeps the backup\'s own exit (SP-453)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp453-backup-'));
  try {
    const repo = fakeRepo(dir, { 'report_job_failure.mjs': 0 });
    fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'scripts', 'lib', 'lane_failure.sh'), path.join(repo, 'scripts', 'lib', 'lane_failure.sh'));
    fs.copyFileSync(path.join(REPO, 'scripts', 'run_backup.sh'), path.join(repo, 'scripts', 'run_backup.sh'));
    // The stand-in reporter also records which tracker seat it would sign in as.
    const seat = path.join(dir, 'seat.txt');
    const reporter = path.join(repo, 'scripts', 'report_job_failure.mjs');
    fs.writeFileSync(reporter, fs.readFileSync(reporter, 'utf8').replace('process.exit(',
      `fs.appendFileSync(${JSON.stringify(seat)}, String(process.env.TRACKER_TOKEN_NAME) + ' ' + (process.env.DOPPLER_TOKEN || '-') + '\\n');\nprocess.exit(`));
    // A stand-in backup: says which line the real one would, exits as told.
    fs.mkdirSync(path.join(repo, 'tracker'));
    fs.writeFileSync(path.join(repo, 'tracker', 'backup.mjs'),
      "const code = Number(process.env.BACKUP_EXIT || 0);\n"
      + "console.log(code ? 'x off-Mini copy FAILED: stubbed' : 'x off-Mini copy OK to stub');\n"
      + 'process.exit(code);\n');
    const calls = path.join(dir, 'calls.txt');
    const stamp = path.join(dir, 'watchdogs', 'failed-tracker-backup.stamp');
    fs.mkdirSync(path.dirname(stamp));
    const log = path.join(dir, 'backup.log');
    // launchd's own bare PATH: the wrapper must find node from the path it is given.
    const run = (code, extra = {}) => spawnSync('/bin/bash', [path.join(repo, 'scripts', 'run_backup.sh'), process.execPath, 'tracker-backup', log, stamp],
      { encoding: 'utf8', timeout: 60000, env: { PATH: '/usr/bin:/bin', HOME: dir, CALLS: calls, BACKUP_EXIT: String(code), ...extra } });

    fs.writeFileSync(stamp, 'then\n');
    const good = run(0);
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /off-Mini copy OK/);
    assert.equal(fs.existsSync(stamp), false, 'a good night clears the reminder');
    assert.equal(fs.existsSync(calls), false, 'and reports nothing');

    const bad = run(1);
    assert.equal(bad.status, 1, 'the job keeps the backup\'s own exit');
    assert.equal(fs.readFileSync(calls, 'utf8'), `report_job_failure.mjs --job tracker-backup --status 1 --log ${log}\n`);
    assert.equal(fs.readFileSync(seat, 'utf8'), 'TRACKER_TOKEN_RELAY -\n', 'the ALARM signs in as the relay, a machine seat, never the hand-run one');

    // With the lanes' token file named and holding one word, the report's
    // Doppler gets it, so a system service with nobody logged in can still
    // post the ALARM (SP-491). A file holding two words is not used.
    const tokenFile = path.join(dir, 'lanes.doppler-token');
    fs.writeFileSync(path.join(repo, 'scripts', 'project_config.mjs'),
      `if (process.argv[2] === 'dopplerLaneTokenFile') console.log(${JSON.stringify(tokenFile)});\n`);
    fs.writeFileSync(tokenFile, 'dp.st.fake\n');
    fs.writeFileSync(seat, '');
    assert.equal(run(1).status, 1);
    assert.equal(fs.readFileSync(seat, 'utf8'), 'TRACKER_TOKEN_RELAY dp.st.fake\n');
    fs.writeFileSync(tokenFile, 'two words\n');
    fs.writeFileSync(seat, '');
    run(1);
    assert.equal(fs.readFileSync(seat, 'utf8'), 'TRACKER_TOKEN_RELAY -\n');
    fs.rmSync(path.join(repo, 'scripts', 'project_config.mjs'));

    const downed = run(1, { EXIT_report_job_failure_mjs: '1' });
    assert.equal(downed.status, 1, 'a report that did not land never changes the exit');
    assert.match(downed.stdout, /the failed-pass report for \/tracker-backup did NOT reach the bus \(exit 1/);

    fs.rmSync(path.join(repo, 'scripts', 'lib', 'lane_failure.sh'));
    const missing = run(3);
    assert.equal(missing.status, 3);
    assert.match(missing.stdout, /the backup exited 3; no failure report in this checkout/);

    const asked = spawnSync('/bin/bash', [path.join(repo, 'scripts', 'run_backup.sh'), process.execPath], { encoding: 'utf8' });
    assert.equal(asked.status, 2);
    assert.match(asked.stderr, /usage: run_backup\.sh <node> <job> <log> <stamp-file>/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the lane runner\'s sign-in hook posts one ALARM a day from a week before the end, and never fails (SP-388)', () => {
  const b = bench();
  try {
    const repo = fakeRepo(b.dir, {});
    const hook = path.join(REPO, 'scripts', 'lib', 'signin_warning.sh');
    const stamp = path.join(b.stamps, 'claude-signin-warning.stamp');
    const out = path.join(b.dir, 'pass.txt');
    const warning = (from, to) => `Some pass output\nWarning: this sign-in ends between ${from} and ${to} (in N days at the earliest). Renewing it does not move those dates. Run claude auth login before then, or use claude setup-token for unattended jobs.\nREPORT: done\n`;
    const run = (today, extra = {}) => bash(`source "${hook}"; report_signin_warning "${repo}" "${stamp}" "${out}"; echo "returned $?"`, b.env({ SIGNIN_WARNING_TODAY: today, ...extra }));

    fs.writeFileSync(out, warning('2026-11-22', '2026-11-25'));
    const first = run('2026-11-17');
    assert.match(first.stdout, /returned 0/);
    assert.equal(b.postCount(), 1, 'five days out: one alarm');
    assert.match(b.posts(), /^ALARM: the Claude sign-in the lanes on .+ use ends as early as 2026-11-22 \(in 5 days\), and every loop there stops with it\. Make a long-lived one on that machine: claude setup-token, then bash scripts\/claude_token_to_doppler\.sh\.$/m);
    assert.equal(fs.readFileSync(stamp, 'utf8').trim(), '2026-11-17');

    const again = run('2026-11-17');
    assert.match(again.stdout, /returned 0/);
    assert.equal(b.postCount(), 1, 'a second pass the same day posts nothing');

    run('2026-11-18');
    assert.equal(b.postCount(), 2, 'the next day says it again');
    assert.match(b.posts(), /ends as early as 2026-11-22 \(in 4 days\)/);

    fs.writeFileSync(out, warning('2026-11-28', '2026-12-01'));
    run('2026-11-18');
    assert.equal(b.postCount(), 2, 'ten days out: nothing');

    fs.writeFileSync(out, 'A pass with no warning at all\n');
    run('2026-11-30');
    assert.equal(b.postCount(), 2, 'no warning line: nothing');

    fs.writeFileSync(out, warning('2026-11-22', '2026-11-25'));
    const downed = run('2026-11-19', { FAKE_POST_FAILS: '1' });
    assert.match(downed.stdout, /the alarm that Claude's sign-in ends as early as 2026-11-22 \(in 3 days\) did NOT reach the bus \(exit 1/);
    assert.match(downed.stdout, /returned 0/, 'a post that did not land never fails the runner');
    assert.equal(b.postCount(), 2);
    assert.equal(fs.readFileSync(stamp, 'utf8').trim(), '2026-11-18', 'a post that did not land leaves no stamp');
    run('2026-11-19');
    assert.equal(b.postCount(), 3, 'so the next pass tries again');
    assert.match(b.posts(), /\(in 3 days\)/);

    const gone = run('2026-11-21');
    assert.match(gone.stdout, /returned 0/);
    assert.match(b.posts(), /2026-11-22 \(tomorrow\)/);

    fs.rmSync(out);
    assert.match(run('2026-11-22').stdout, /returned 0/, 'no pass output: nothing, and no failure');
    assert.equal(b.postCount(), 4);
  } finally { fs.rmSync(b.dir, { recursive: true, force: true }); }
});

test('the relay\'s hook runs both watchdogs, passes the pull\'s readings, and never fails the relay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp268-relay-'));
  try {
    const repo = fakeRepo(dir, { 'loop_throughput.mjs': 1, 'checkout_currency.mjs': 0 });
    const calls = path.join(dir, 'calls.txt');
    const said = path.join(dir, 'pull.txt');
    const hook = path.join(REPO, 'scripts', 'lib', 'relay_queue_watchdogs.sh');
    const run = (extra = {}, dry = '') => bash(`source "${hook}"; run_relay_queue_watchdogs "${repo}" 30 abc123 "${said}" ${dry}; echo "returned $?"`, { CALLS: calls, ...extra });

    fs.writeFileSync(said, '');
    const stalled = run();
    assert.match(stalled.stdout, /returned 0/);
    assert.doesNotMatch(stalled.stdout, /FAILED/, 'a STALLED verdict (exit 1) is a reading, not a failure');
    assert.equal(fs.readFileSync(calls, 'utf8'),
      'loop_throughput.mjs --check\ncheckout_currency.mjs --check --before abc123\n',
      'an empty pull output is not passed on');

    fs.writeFileSync(calls, '');
    fs.writeFileSync(said, 'error: cannot fast-forward\n');
    const broken = run({ EXIT_loop_throughput_mjs: '7', EXIT_checkout_currency_mjs: '1' }, '--dry-run');
    assert.match(broken.stdout, /the throughput check FAILED \(exit 7/);
    assert.match(broken.stdout, /the checkout-currency check FAILED \(exit 1/);
    assert.match(broken.stdout, /returned 0/, 'whatever they do, the relay carries on');
    assert.equal(fs.readFileSync(calls, 'utf8'),
      `loop_throughput.mjs --check --dry-run\ncheckout_currency.mjs --check --before abc123 --pull-output ${said} --dry-run\n`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the runners source the hooks only when present and never let them change an exit', () => {
  const runner = fs.readFileSync(path.join(REPO, 'scripts', 'loop_runner.sh'), 'utf8');
  assert.match(runner, /\[ -f "\$REPO\/scripts\/lib\/lane_failure\.sh" \] && source "\$REPO\/scripts\/lib\/lane_failure\.sh"/);
  assert.match(runner, /report_lane_pass "\$RUN_DIR" "\$FAILURE_STAMP" "\$SKILL" "\$CODE" "\$LOG" "\$LIMIT_CLOSED" >> "\$LOG" 2>&1 \|\| true/);
  assert.match(runner, /\[ -f "\$REPO\/scripts\/lib\/signin_warning\.sh" \] && source "\$REPO\/scripts\/lib\/signin_warning\.sh"/);
  assert.match(runner, /report_signin_warning "\$RUN_DIR" "\$SIGNIN_WARNING_STAMP" "\$PASS_OUT" >> "\$LOG" 2>&1 \|\| true/);
  // After the pass's output is written and before the next pass overwrites it.
  assert.ok(runner.indexOf('tee "$PASS_OUT"') < runner.indexOf('report_signin_warning "$RUN_DIR"'));
  const relay = fs.readFileSync(path.join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  assert.match(relay, /\[ -f "\$REPO\/scripts\/lib\/relay_queue_watchdogs\.sh" \] && source/);
  assert.match(relay, /if declare -F run_relay_queue_watchdogs >\/dev\/null; then/);
  // The watchdogs run before the END line, and the exit is still the relay's own verdict.
  assert.ok(relay.indexOf('run_relay_queue_watchdogs "$RUN_DIR"') < relay.lastIndexOf('END relay'));
  assert.match(relay, /exit "\$\(relay_pass_exit "\$status" "\$checks_status"\)"/);
});

test('a project with no bus runs its watchdogs against the home project\'s bus, and its log no longer calls the silence "expected" (SP-514)', () => {
  const b = bench();
  try {
    // A project of its own: another slug, and no busProject.
    const file = path.join(b.dir, 'project', 'spirality.project.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    config.projectSlug = 'otherproject';
    delete config.busProject;
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
    const env = { ...process.env, SPIRALITY_PROJECT: path.join(b.dir, 'project') };
    const ask = (key) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'project_config.mjs'), key], { encoding: 'utf8', env }).stdout.trim();
    const home = JSON.parse(fs.readFileSync(path.join(REPO, 'spirality.project.json'), 'utf8')).busProject;
    assert.ok(home, 'the home project has a bus');
    assert.equal(ask('busProject'), '', 'the project has none of its own');
    assert.equal(ask('alarmBus'), home, 'its alarms go to the home project\'s bus');

    // The relay's pass, as scripts/run_relay.sh runs it: no --no-bus, and the line says where.
    const script = `source "$1/scripts/lib/relay_watchdogs.sh"
BUS_STATE="$(relay_bus_state "$1")"
NO_BUS=""
if [ "$BUS_STATE" = "no" ]; then NO_BUS=yes; relay_no_bus_line otherproject
elif [ "$BUS_STATE" = "yes" ]; then HOME_BUS="$(relay_home_bus "$1")"; [ -n "$HOME_BUS" ] && relay_home_bus_line otherproject "$HOME_BUS"; fi
echo "state=$BUS_STATE no_bus=[$NO_BUS]"`;
    const r = spawnSync('bash', ['-c', script, 'x', REPO], { encoding: 'utf8', env });
    assert.match(r.stdout, new RegExp(`otherproject has no bus of its own, so its alarms go to ${home}'s bus`));
    assert.match(r.stdout, /state=yes no_bus=\[\]/, 'no --no-bus: the heartbeat and ticket watchdogs run');
    assert.doesNotMatch(r.stdout, /expected, not a failure|skipped/);

    // The heartbeat check itself no longer refuses for want of a bus.
    const hb = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'heartbeat.mjs')], { encoding: 'utf8', env: b.env({ SPIRALITY_PROJECT: path.join(b.dir, 'project') }) });
    assert.doesNotMatch(hb.stdout + hb.stderr, /nowhere to post an alarm/);
    assert.notEqual(hb.status, 2, `the heartbeat did not refuse for want of a bus: ${hb.stderr}`);
    assert.match(hb.stdout, /^relay +/m, 'it printed its lane lines');
  } finally { b.cleanup(); }
});
