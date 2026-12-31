// Who holds a lane's lock (SP-407). On 2026-11-26 the Mini froze and
// restarted, and four lanes refused every start for hours: their locks named
// pids that, after the boot, belonged to remindd, AirPlayUIAgent and another
// lane's runner, and the runner only asked whether the pid was alive. These
// tests run the runner's own lock functions, and the runner itself, against
// real processes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import scratchGit from '../lib/scratchGit.js';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const RUNNER = readFileSync(join(REPO, 'scripts/loop_runner.sh'), 'utf8');
// The sign-in functions moved out of the runner into a shared file (SP-850); the
// text these tests run is that file plus the runner's own hold_for_model.
const SIGNIN = readFileSync(join(REPO, 'scripts/lib/lane_signin.sh'), 'utf8');
const HOLD = RUNNER.slice(RUNNER.indexOf('hold_for_model() {'), RUNNER.indexOf('\n}\n', RUNNER.indexOf('hold_for_model() {')) + 3);
const LOCK_HOLDER = join(REPO, 'scripts/lib/lock_holder.sh');

/** The runner's lock functions, from the shared file the runner sources, so the test runs the shipped code (SP-456). */
function lockFunctions() {
  assert.match(RUNNER, /source "\$REPO\/scripts\/lib\/lock_holder\.sh"/, 'the runner sources the shared lock functions');
  return `source "${LOCK_HOLDER}"`;
}

/** Run `script` in bash with the lock functions loaded; returns { status, out }. */
function withLockFunctions(script, env = {}) {
  const r = spawnSync('bash', ['-c', `${lockFunctions()}\n${script}`], {
    encoding: 'utf8', env: { ...process.env, ...env },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

/** A live process whose command line is `bash <dir>/<name> <args...>`, sleeping until killed. */
function liveScript(dir, name, args = []) {
  const file = join(dir, name);
  writeFileSync(file, '#!/bin/bash\nsleep 300\n', { mode: 0o755 });
  const child = spawn('bash', [file, ...args], { stdio: 'ignore', detached: true });
  return child;
}

/** Wait until `ps` can name the process (a fresh spawn may not have exec'd yet). */
async function untilCommand(pid, want) {
  for (let i = 0; i < 100; i++) {
    const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (r.stdout.includes(want)) return;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.fail(`process ${pid} never showed ${want}`);
}

function writeLock(lock, files) {
  mkdirSync(lock, { recursive: true });
  for (const [name, value] of Object.entries(files)) writeFileSync(join(lock, name), `${value}\n`);
}

const check = (lock, ...patterns) => `if lock_holder_live "${lock}" ${patterns.map((p) => `"${p}"`).join(' ')}; then echo "LIVE $LOCK_HOLDER_PID"; else echo "STALE: $LOCK_STALE_WHY"; fi`;
const LANE = '*loop_runner.sh loop-build *';

test('a lock whose live pid is some other program is stale (the 2026-11-26 restart)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  const other = liveScript(dir, 'remindd');
  try {
    await untilCommand(other.pid, 'remindd');
    const lock = join(dir, 'x-loop-build.lock');
    writeLock(lock, { pid: other.pid }); // written before boot and start time were recorded
    const { out } = withLockFunctions(check(lock, LANE));
    assert.match(out, /^STALE: pid \d+ is .*remindd.*, not this lane's runner$/);
  } finally {
    other.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock held by another lane's runner of the same project is stale for this lane", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  const review = liveScript(dir, 'loop_runner.sh', ['loop-review', '1800']);
  try {
    await untilCommand(review.pid, 'loop-review');
    const lock = join(dir, 'x-loop-build.lock');
    writeLock(lock, { pid: review.pid });
    assert.match(withLockFunctions(check(lock, LANE)).out, /^STALE: .*loop_runner\.sh loop-review.*not this lane's runner$/);
  } finally {
    review.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock held by this lane's real runner still refuses, with or without the new records", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  const runner = liveScript(dir, 'loop_runner.sh', ['loop-build', '1800']);
  try {
    await untilCommand(runner.pid, 'loop-build');
    const lock = join(dir, 'x-loop-build.lock');
    writeLock(lock, { pid: runner.pid });
    assert.equal(withLockFunctions(check(lock, LANE)).out, `LIVE ${runner.pid}`, 'an older lock naming the lane runner');
    // The lane's runner launched with no interval still matches.
    const bare = liveScript(dir, 'loop_runner.sh', ['loop-build']);
    try {
      await untilCommand(bare.pid, 'loop-build');
      writeLock(lock, { pid: bare.pid });
      assert.equal(withLockFunctions(check(lock, LANE)).out, `LIVE ${bare.pid}`);
    } finally {
      bare.kill('SIGKILL');
    }
  } finally {
    runner.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('claim_lock records the pid, the boot and the start time, and a lock from an earlier boot is stale', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  try {
    const lock = join(dir, 'x-loop-build.lock');
    mkdirSync(lock);
    // The claiming shell checks its own lock while alive: the very process that wrote it.
    const same = withLockFunctions(`claim_lock "${lock}"; ${check(lock, LANE)}; cat "${lock}/boot"`, { LOOP_RUNNER_BOOT_ID: 'boot-A' });
    assert.match(same.out, /^LIVE \d+\nboot-A$/, 'its own claim, though its command line is not a runner: the start time proves it');
    assert.match(readFileSync(join(lock, 'started'), 'utf8'), /\d{4}/, 'the start time is recorded');

    // A lock recorded in boot A, read after a restart (boot B): stale even though the pid is alive.
    const later = withLockFunctions(`claim_lock "${lock}"; LOOP_RUNNER_BOOT_ID=boot-B; ${check(lock, LANE)}`, { LOOP_RUNNER_BOOT_ID: 'boot-A' });
    assert.match(later.out, /^STALE: pid \d+, written before the machine last started \(boot boot-A, now boot-B\)$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the real boot is read from the machine, never empty on a Mac or Linux', () => {
  const { out } = withLockFunctions('current_boot', { LOOP_RUNNER_BOOT_ID: '' });
  assert.ok(out.length > 0, 'no boot could be read');
  if (process.platform === 'darwin') assert.match(out, /^\d+$/, 'the boot time in seconds, not the microseconds beside it');
});

test('a live pid whose start time differs from the recorded one is a different process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  const runner = liveScript(dir, 'loop_runner.sh', ['loop-build', '1800']);
  try {
    await untilCommand(runner.pid, 'loop-build');
    const lock = join(dir, 'x-loop-build.lock');
    writeLock(lock, { pid: runner.pid, started: 'Mon Jan  1 00:00:00 2024' });
    assert.match(withLockFunctions(check(lock, LANE)).out, /^STALE: pid \d+ is now a different process, started .*, not the holder started Mon Jan {2}1 00:00:00 2024$/,
      'pid reuse is caught even by a process that looks like the runner');
  } finally {
    runner.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a dead pid, and no pid at all, are stale as before', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  try {
    const lock = join(dir, 'x-loop-build.lock');
    writeLock(lock, { pid: 999999 });
    assert.equal(withLockFunctions(check(lock, LANE)).out, 'STALE: pid 999999, no such process');
    rmSync(join(lock, 'pid'));
    assert.equal(withLockFunctions(check(lock, LANE)).out, 'STALE: no pid recorded');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the shared sync lock counts any lane runner, the relay or a release fetch, and nothing else', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp407-'));
  const relay = liveScript(dir, 'run_relay.sh');
  const review = liveScript(dir, 'loop_runner.sh', ['loop-review', '1800']);
  const other = liveScript(dir, 'AirPlayUIAgent');
  // A release fetch holds the lock under its own node pid, with no start time (SP-456 review).
  writeFileSync(join(dir, 'releaseCheckout.mjs'), 'setTimeout(() => {}, 300_000);\n');
  const fetch = spawn(process.execPath, [join(dir, 'releaseCheckout.mjs'), 'prepare', '--root', dir], { stdio: 'ignore', detached: true });
  try {
    await untilCommand(relay.pid, 'run_relay.sh');
    await untilCommand(review.pid, 'loop-review');
    await untilCommand(other.pid, 'AirPlayUIAgent');
    await untilCommand(fetch.pid, 'releaseCheckout.mjs');
    const sync = join(dir, 'x-sync.lock');
    const holders = [[relay.pid, /^LIVE/], [review.pid, /^LIVE/], [fetch.pid, /^LIVE/], [other.pid, /^STALE: .*AirPlayUIAgent/]];
    for (const [pid, want] of holders) {
      writeLock(sync, { pid });
      assert.match(withLockFunctions(`lock_holder_live "${sync}" "\${SYNC_LOCK_HOLDERS[@]}" && echo LIVE || echo "STALE: $LOCK_STALE_WHY"`).out, want);
    }
    // The runner takes it through the same check and the same list of holders.
    assert.match(RUNNER, /lock_holder_live "\$SYNC_LOCK" "\$\{SYNC_LOCK_HOLDERS\[@\]\}"/);
    assert.match(RUNNER, /claim_lock "\$SYNC_LOCK"/);
  } finally {
    for (const c of [relay, review, other, fetch]) c.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A scratch copy of the runner under its own project settings, as loopLanes.test.mjs builds. */
function scratchRunner() {
  const scratch = mkdtempSync(join(tmpdir(), 'sp407-runner-'));
  const logDir = mkdtempSync(join(tmpdir(), 'sp407-runner-logs-'));
  mkdirSync(join(scratch, 'scripts'));
  copyFileSync(join(REPO, 'scripts/loop_runner.sh'), join(scratch, 'scripts/loop_runner.sh'));
  mkdirSync(join(scratch, 'scripts/lib'));
  copyFileSync(LOCK_HOLDER, join(scratch, 'scripts/lib/lock_holder.sh'));
  copyFileSync(join(REPO, 'scripts/lib/lane_signin.sh'), join(scratch, 'scripts/lib/lane_signin.sh'));
  writeFileSync(join(scratch, 'scripts/pause_check.sh'), '#!/bin/bash\necho "running"\n', { mode: 0o755 });
  for (const f of ['project_config.mjs', 'run_with_time_limit.sh']) symlinkSync(join(REPO, 'scripts', f), join(scratch, 'scripts', f));
  const spirality = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));
  writeFileSync(join(scratch, 'spirality.project.json'), JSON.stringify({
    ...spirality, projectSlug: 'normie', launchdPrefix: 'com.normie', logDir,
    // Never this machine's real lanes' Doppler token file (SP-465).
    dopplerLaneTokenFile: null,
  }));
  const fakeClaude = join(scratch, 'fake-claude');
  writeFileSync(fakeClaude, '#!/bin/bash\necho "Please run /login"\n', { mode: 0o755 });
  const git = (...args) => scratchGit.git(scratch, ...args);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'scratch');
  const env = { ...scratchGit.scratchGitEnv(), CLAUDE_BIN: fakeClaude, DOPPLER_BIN: join(scratch, 'no-doppler'), RUN_WITH_TIME_LIMIT_POLL: '1' };
  return { scratch, logDir, env, done: () => { rmSync(scratch, { recursive: true, force: true }); rmSync(logDir, { recursive: true, force: true }); } };
}

test('the runner takes over a lock an unrelated program holds, and refuses one its lane runner holds', { timeout: 30_000 }, async () => {
  const s = scratchRunner();
  const other = liveScript(s.scratch, 'remindd');
  const lane = liveScript(s.scratch, 'loop_runner.sh', ['loop-build', '1800']);
  try {
    await untilCommand(other.pid, 'remindd');
    await untilCommand(lane.pid, 'loop-build');
    const lock = join(s.logDir, 'normie-loop-build.lock');

    // The lane's own runner holds it: the second one refuses, and the lock is untouched.
    writeLock(lock, { pid: lane.pid });
    const refused = spawnSync('bash', [join(s.scratch, 'scripts/loop_runner.sh'), 'loop-build', '3600'], { cwd: s.scratch, env: s.env, encoding: 'utf8', timeout: 20_000 });
    assert.equal(refused.status, 1);
    assert.match(refused.stdout, new RegExp(`loop-build is already running \\(pid ${lane.pid}, `));
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), String(lane.pid));

    // remindd holds it (the restart): the runner announces the stale lock and takes it.
    writeLock(lock, { pid: other.pid });
    const runner = spawn('bash', [join(s.scratch, 'scripts/loop_runner.sh'), 'loop-build', '3600'], { cwd: s.scratch, env: s.env, detached: true, stdio: 'ignore' });
    const log = join(s.logDir, 'normie-loop-build.log');
    try {
      for (let i = 0; ; i++) {
        // Every record the test asserts on, not just the first two written: the runner claims the lock
        // again after the takeover claimed it, and the boot record is read below.
        const record = (name) => (existsSync(join(lock, name)) ? readFileSync(join(lock, name), 'utf8').trim() : '');
        const held = record('pid') === String(runner.pid) && record('started') !== '' && record('boot') !== '';
        if (held && existsSync(log) && /STALE lock/.test(readFileSync(log, 'utf8'))) break;
        assert.ok(i < 200, 'the runner never took over the lock remindd held');
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      process.kill(-runner.pid, 'SIGKILL');
    }
    assert.match(readFileSync(log, 'utf8'), new RegExp(`found a STALE lock \\(pid ${other.pid} is .*remindd.*, not this lane's runner\\) — cleared it and took over\\.`));
    assert.ok(readFileSync(join(lock, 'boot'), 'utf8').trim().length > 0, 'the new lock records its boot');
  } finally {
    other.kill('SIGKILL');
    lane.kill('SIGKILL');
    s.done();
  }
});

// Packages are reinstalled only when the pull changed them (SP-463). Every
// lane pass used to run `npm ci` inside the shared sync lock: minutes for a
// large project, the relay giving up waiting on the lock, and the project's
// running server losing its packages meanwhile. These run the runner's own
// function against a scratch checkout with a stand-in npm that records its calls.

/** The runner's reinstall function and the packages check it calls, cut from the shipped script. */
function reinstallFunction() {
  const m = RUNNER.match(/^reinstall_packages_if_changed\(\) \{\n[\s\S]*?\n\}\n/m);
  assert.ok(m, 'the runner defines reinstall_packages_if_changed');
  const p = RUNNER.match(/^packages_to_install\(\) \{\n[\s\S]*?\n\}\n/m);
  assert.ok(p, 'the runner defines packages_to_install');
  assert.match(RUNNER, /reinstall_packages_if_changed "\$BEFORE" >> "\$LOG"/, 'the pull step calls it with where main was before the pull');
  assert.doesNotMatch(RUNNER.replace(m[0], ''), /^\s*npm ci\b/m, 'no other npm ci in the runner');
  return `${p[0]}\n${m[0]}`;
}

/** A lockfile naming one package past its root entry, so `npm ci` would make node_modules. */
const LOCK_WITH_A_PACKAGE = '{"lockfileVersion":3,"packages":{"":{"name":"scratch"},"node_modules/left-pad":{"version":"1.3.0"}}}\n';

/**
 * A scratch checkout with package files, a code file and node_modules, plus a
 * stand-in npm. `lock` is the lockfile's text (by default one package), and
 * `pkg` package.json's.
 */
function scratchCheckout({ npmExit = 0, lock = LOCK_WITH_A_PACKAGE, pkg = '{"name":"scratch"}\n' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sp463-checkout-'));
  const bin = join(dir, '.bin');
  mkdirSync(bin);
  const calls = join(dir, '.npm-calls');
  writeFileSync(join(bin, 'npm'), `#!/bin/bash\necho "$*" >> "${calls}"\nexit ${npmExit}\n`, { mode: 0o755 });
  writeFileSync(join(dir, '.gitignore'), '.bin/\n.npm-calls\nnode_modules/\n');
  writeFileSync(join(dir, 'package.json'), pkg);
  if (lock !== null) writeFileSync(join(dir, 'package-lock.json'), lock);
  writeFileSync(join(dir, 'code.js'), 'module.exports = 1;\n');
  mkdirSync(join(dir, 'node_modules'));
  const git = (...args) => scratchGit.git(dir, ...args);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'scratch');
  const commit = (file, text) => { writeFileSync(join(dir, file), text); git('commit', '-q', '-am', `change ${file}`); };
  const run = (before) => {
    const r = spawnSync('bash', ['-c', `${reinstallFunction()}\nreinstall_packages_if_changed "$1"`, 'x', before], {
      cwd: dir, encoding: 'utf8', env: { ...scratchGit.scratchGitEnv(), PATH: `${bin}:${process.env.PATH}` },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`.trim(), npm: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [] };
  };
  return { dir, git, commit, run, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a pull that changes only code does not reinstall the packages', () => {
  const c = scratchCheckout();
  try {
    const before = c.git('rev-parse', 'HEAD');
    c.commit('code.js', 'module.exports = 2;\n');
    const r = c.run(before);
    assert.equal(r.status, 0);
    assert.deepEqual(r.npm, [], 'npm was not called');
    assert.equal(r.out, '', 'nothing logged');
    // Nothing pulled at all (a refused pull leaves BEFORE at HEAD): no reinstall either.
    assert.deepEqual(c.run(c.git('rev-parse', 'HEAD')).npm, []);
  } finally {
    c.done();
  }
});

test('a pull that changes package-lock.json or package.json reinstalls once, and says so', () => {
  const c = scratchCheckout();
  try {
    let before = c.git('rev-parse', 'HEAD');
    c.commit('package-lock.json', '{"lockfileVersion":3,"packages":{}}\n');
    let r = c.run(before);
    assert.equal(r.status, 0);
    assert.deepEqual(r.npm, ['ci --silent']);
    assert.match(r.out, /^\[loop-runner\] \d\d:\d\d:\d\d reinstalling packages: the pull changed package\.json or package-lock\.json$/);

    before = c.git('rev-parse', 'HEAD');
    c.commit('package.json', '{"name":"scratch","version":"2.0.0"}\n');
    r = c.run(before);
    assert.deepEqual(r.npm, ['ci --silent', 'ci --silent'], 'once more for package.json');
  } finally {
    c.done();
  }
});

test('a checkout with no node_modules, or no known starting point, gets its packages', () => {
  const c = scratchCheckout();
  try {
    rmSync(join(c.dir, 'node_modules'), { recursive: true });
    let r = c.run(c.git('rev-parse', 'HEAD'));
    assert.deepEqual(r.npm, ['ci --silent']);
    assert.match(r.out, /reinstalling packages: there is no node_modules in the checkout$/);
    mkdirSync(join(c.dir, 'node_modules'));
    r = c.run('');
    assert.deepEqual(r.npm, ['ci --silent', 'ci --silent']);
    assert.match(r.out, /reinstalling packages: where main was before the pull could not be read$/);
  } finally {
    c.done();
  }
});

// Review of PR #391: a project whose package files name no package (Spirality
// itself) never gets a node_modules from `npm ci`, so counting the missing
// folder as a reason reinstalled on every pass, with a reason that was wrong.
test('a project with no packages and no node_modules is not reinstalled', () => {
  const cases = [
    { name: 'a lockfile with only its root entry (as Spirality\'s is)', lock: '{"lockfileVersion":3,"requires":true,"packages":{"":{"name":"scratch","engines":{"node":">=22"}}}}\n' },
    { name: 'no lockfile, and package.json with no dependencies', lock: null },
  ];
  for (const k of cases) {
    const c = scratchCheckout({ lock: k.lock });
    try {
      rmSync(join(c.dir, 'node_modules'), { recursive: true });
      const r = c.run(c.git('rev-parse', 'HEAD'));
      assert.equal(r.status, 0, k.name);
      assert.deepEqual(r.npm, [], `${k.name}: npm was not called`);
      assert.equal(r.out, '', `${k.name}: nothing logged`);
    } finally {
      c.done();
    }
  }
});

test('a missing node_modules still reinstalls when the package files name a package, or cannot be read', () => {
  const cases = [
    { name: 'no lockfile, package.json with devDependencies', lock: null, pkg: '{"name":"scratch","devDependencies":{"left-pad":"^1.3.0"}}\n' },
    { name: 'an old lockfile with a dependencies map', lock: '{"lockfileVersion":1,"dependencies":{"left-pad":{"version":"1.3.0"}}}\n' },
    { name: 'a lockfile that does not parse', lock: '{not json\n' },
  ];
  for (const k of cases) {
    const c = scratchCheckout({ lock: k.lock, ...(k.pkg ? { pkg: k.pkg } : {}) });
    try {
      rmSync(join(c.dir, 'node_modules'), { recursive: true });
      const r = c.run(c.git('rev-parse', 'HEAD'));
      assert.deepEqual(r.npm, ['ci --silent'], k.name);
      assert.match(r.out, /reinstalling packages: there is no node_modules in the checkout$/, k.name);
    } finally {
      c.done();
    }
  }
});

test('a failed reinstall logs its failure line and the pass carries on', () => {
  const c = scratchCheckout({ npmExit: 1 });
  try {
    const before = c.git('rev-parse', 'HEAD');
    c.commit('package-lock.json', '{"lockfileVersion":3,"packages":{}}\n');
    const r = c.run(before);
    assert.equal(r.status, 0, 'the function returns 0 so the pass goes on');
    assert.deepEqual(r.npm, ['ci --silent']);
    assert.match(r.out, /npm ci failed — running with the node_modules already present$/);
  } finally {
    c.done();
  }
});

// ---------------------------------------------------------------------------
// Moving a project's lanes to new names (SP-510): install_loop_runner.sh
// --rename-from, run for real against a scratch Spirality folder, a scratch
// project, a scratch log folder and a scratch launchd (launchctl, gh and the
// tools the installer checks stood in). Nothing here touches this machine's
// launchd or its real jobs.

const FAKE_LAUNCHCTL = `#!/bin/bash
S="$FAKE_STATE"
echo "$*" >> "$S/calls"
key() { echo "$S/jobs/$(echo "$1" | tr '/' '-')__$2"; }
case "$1" in
  print)
    d="\${2%/*}"; l="\${2##*/}"
    [ -f "$(key "$d" "$l")" ] || exit 113
    printf '%s = {\\n\\tpid = 4242\\n\\tlast exit code = 0\\n}\\n' "$2"; exit 0 ;;
  bootout)
    d="\${2%/*}"; l="\${2##*/}"
    [ -n "\${FAKE_STUCK:-}" ] && exit 0
    rm -f "$(key "$d" "$l")"; exit 0 ;;
  bootstrap)
    l="$(awk '/<key>Label<\\/key>/ { getline; gsub(/.*<string>|<\\/string>.*/, ""); print; exit }' "$3")"
    [ -f "$(key "$2" "$l")" ] && { echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; }
    touch "$(key "$2" "$l")"; exit 0 ;;
  list)
    printf 'PID\\tStatus\\tLabel\\n'
    for f in "$S/jobs/gui-"*; do [ -e "$f" ] && printf '123\\t0\\t%s\\n' "\${f##*__}"; done
    exit 0 ;;
esac
exit 0
`;

function renameScratch() {
  const root = mkdtempSync(join(tmpdir(), 'sp510-'));
  const sp = join(root, 'spirality');
  const proj = join(root, 'project');
  const home = join(root, 'home');
  const state = join(root, 'state');
  const bin = join(root, 'bin');
  const logs = join(root, 'logs');
  for (const d of [join(sp, 'scripts/lib'), proj, join(home, '.local/bin'), join(home, 'Library/LaunchAgents'), join(state, 'jobs'), bin, logs]) mkdirSync(d, { recursive: true });
  // launchd's PATH is the installer's own list of tool folders; the scratch copy
  // looks only in the scratch home (stand-ins) and the system's, so a real gh on
  // this machine is never asked.
  const installer = readFileSync(join(REPO, 'scripts/install_loop_runner.sh'), 'utf8')
    .replace(/^LAUNCHD_PATH=.*$/m, 'LAUNCHD_PATH="$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"');
  assert.match(installer, /LAUNCHD_PATH="\$HOME\/\.local\/bin:\/usr\/bin/, 'the scratch copy took the narrow PATH');
  writeFileSync(join(sp, 'scripts/install_loop_runner.sh'), installer);
  for (const f of ['project_config.mjs', 'plist_drift.mjs']) symlinkSync(join(REPO, 'scripts', f), join(sp, 'scripts', f));
  for (const f of ['launchd_reload.sh', 'gh_auth.sh', 'lock_holder.sh', 'lane_signin.sh', 'loopSchedule.mjs', 'releaseCheckout.mjs', 'claudeTrust.mjs', 'plistDrift.mjs']) symlinkSync(join(REPO, 'scripts/lib', f), join(sp, 'scripts/lib', f));
  for (const d of ['lib']) symlinkSync(join(REPO, d), join(sp, d));
  for (const f of ['loop_runner.sh', 'run_relay.sh', 'run_with_time_limit.sh']) writeFileSync(join(sp, 'scripts', f), '#!/bin/bash\n', { mode: 0o755 });
  symlinkSync(process.execPath, join(home, '.local/bin/node'));
  for (const t of ['npm', 'doppler', 'claude']) writeFileSync(join(home, '.local/bin', t), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(home, '.local/bin/gh'), '#!/bin/bash\necho "Logged in to github.com account scratch (keyring)"\n', { mode: 0o755 });
  const own = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));
  writeFileSync(join(sp, 'spirality.project.json'), JSON.stringify({
    ...own, launchdPrefix: 'com.own', projectSlug: 'own', laneName: 'own', logDir: logs,
    trackerDataDir: join(root, 'data'), trackerPort: 1, trackerHost: '127.0.0.1',
  }));
  const { trackerPort, trackerHost, trackerDataDir, ...rest } = own;
  writeFileSync(join(proj, 'spirality.project.json'), JSON.stringify({
    ...rest, launchdPrefix: 'com.newer', projectSlug: 'older', laneName: 'newer', logDir: logs,
  }));
  writeFileSync(join(home, '.claude.json'), '{}\n');
  spawnSync('git', ['init', '-q', '-b', 'main', proj]);
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', proj, 'commit', '-q', '--allow-empty', '-m', 'start']);
  spawnSync('git', ['init', '-q', '-b', 'main', sp]);
  writeFileSync(join(bin, 'launchctl'), FAKE_LAUNCHCTL, { mode: 0o755 });
  writeFileSync(join(state, 'calls'), '');
  const JOBS = ['loop-build', 'loop-review', 'loop-intake', 'relay'];
  const loaded = (label) => existsSync(join(state, 'jobs', `gui-${spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim()}__${label}`));
  const uid = spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim();
  // The old jobs: plist written and loaded, as the old installer left them.
  for (const job of JOBS) {
    writeFileSync(join(home, 'Library/LaunchAgents', `com.older.${job}.plist`), `<plist><dict><key>Label</key>\n<string>com.older.${job}</string>\n<key>ProgramArguments</key>\n<array>\n<string>${join(sp, 'scripts', job === 'relay' ? 'run_relay.sh' : 'loop_runner.sh')}</string>\n</array></dict></plist>\n`);
    writeFileSync(join(state, 'jobs', `gui-${uid}__com.older.${job}`), '');
  }
  const env = (extra = {}) => ({
    ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_STATE: state, SPIRALITY_PROJECT: '',
    LAUNCHD_WAIT_SECONDS: '2', RENAME_POLL_SECONDS: '1', ...extra,
  });
  const run = (args, extra = {}) => spawnSync('bash', [join(sp, 'scripts/install_loop_runner.sh'), '--project', proj, ...args], { encoding: 'utf8', cwd: sp, env: env(extra) });
  const runAsync = (args, extra = {}) => new Promise((resolve) => {
    const c = spawn('bash', [join(sp, 'scripts/install_loop_runner.sh'), '--project', proj, ...args], { cwd: sp, env: env(extra) });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => resolve({ status, out }));
  });
  return { root, sp, proj, home, logs, state, bin, JOBS, loaded: (label) => loaded(label), oldPlist: (job) => join(home, 'Library/LaunchAgents', `com.older.${job}.plist`), run, runAsync, done: () => rmSync(root, { recursive: true, force: true }) };
}

const RENAME = ['--rename-from', 'com.older', '--rename-from-name', 'older'];

function oldLogs(s) {
  writeFileSync(join(s.logs, 'older-loop-build.log'), 'build line one\n');
  writeFileSync(join(s.logs, 'older-relay.log'), 'relay line one\n');
  writeFileSync(join(s.logs, 'older-loop-build.interval'), '900\n');
  mkdirSync(join(s.logs, 'older-watchdogs'));
  writeFileSync(join(s.logs, 'older-watchdogs', 'failed-x.stamp'), 'stamp\n');
  writeFileSync(join(s.logs, 'unrelated-thing.log'), 'not ours\n');
}

test('--rename-from --dry-run lists the old jobs and every old file with its new name, and changes nothing', () => {
  const s = renameScratch();
  try {
    oldLogs(s);
    const r = s.run([...RENAME, '--dry-run']);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    for (const job of s.JOBS) assert.match(r.stdout, new RegExp(`com\\.older\\.${job}\\b`));
    assert.match(r.stdout, /older-loop-build\.log {2}->/);
    assert.match(r.stdout, /newer-loop-build\.log/);
    assert.match(r.stdout, /older-watchdogs {2}->/);
    assert.doesNotMatch(r.stdout, /unrelated-thing/);
    assert.match(r.stdout, /Nothing was changed\.$/m);
    for (const job of s.JOBS) assert.ok(s.loaded(`com.older.${job}`) && existsSync(s.oldPlist(job)), `${job} untouched`);
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')) && !existsSync(join(s.logs, 'newer-loop-build.log')));
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'), 'no job was stopped');
  } finally { s.done(); }
});

test('a real rename leaves no old job, loads the new ones, and every old file reaches its new name, appending where one existed', () => {
  const s = renameScratch();
  try {
    oldLogs(s);
    writeFileSync(join(s.logs, 'newer-relay.log'), 'already new\n');
    const r = s.run(RENAME);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    for (const job of s.JOBS) {
      assert.ok(!s.loaded(`com.older.${job}`), `${job}: old job gone`);
      assert.ok(!existsSync(s.oldPlist(job)), `${job}: old plist gone`);
      assert.ok(s.loaded(`com.newer.${job}`), `${job}: new job loaded`);
    }
    assert.equal(readFileSync(join(s.logs, 'newer-loop-build.log'), 'utf8'), 'build line one\n');
    assert.equal(readFileSync(join(s.logs, 'newer-loop-build.interval'), 'utf8'), '900\n');
    assert.equal(readFileSync(join(s.logs, 'newer-watchdogs/failed-x.stamp'), 'utf8'), 'stamp\n');
    assert.equal(readFileSync(join(s.logs, 'newer-relay.log'), 'utf8'), 'already new\nrelay line one\n', 'nothing overwritten');
    assert.ok(!existsSync(join(s.logs, 'older-loop-build.log')) && !existsSync(join(s.logs, 'older-watchdogs')) && !existsSync(join(s.logs, 'older-relay.log')));
    assert.equal(readFileSync(join(s.logs, 'unrelated-thing.log'), 'utf8'), 'not ours\n');
    assert.match(r.stdout, /^Renamed: 4 old job\(s\) removed, 4 file\(s\) moved/m);
  } finally { s.done(); }
});

test('with an old lane mid-pass the rename waits, gives up at the limit, changes nothing and names the lane', async () => {
  const s = renameScratch();
  const runnerDir = join(s.root, 'old-runner');
  mkdirSync(runnerDir);
  // A runner shaped like the real one: `bash loop_runner.sh loop-build 900`, working in a child that is not a sleep.
  const file = join(runnerDir, 'loop_runner.sh');
  writeFileSync(file, '#!/bin/bash\ntail -f /dev/null\n:\n', { mode: 0o755 });
  const runner = spawn('bash', [file, 'loop-build', '900'], { stdio: 'ignore', detached: true });
  try {
    await untilCommand(runner.pid, 'loop_runner.sh');
    oldLogs(s);
    mkdirSync(join(s.logs, 'older-loop-build.lock'));
    writeFileSync(join(s.logs, 'older-loop-build.lock', 'pid'), `${runner.pid}\n`);
    await new Promise((res) => setTimeout(res, 300)); // the child exists
    const r = await s.runAsync([...RENAME, '--rename-wait', '2']);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /NOT RENAMED: still in the middle of a pass after 2s/);
    assert.match(r.out, /com\.older\.loop-build: a pass is running/);
    for (const job of s.JOBS) assert.ok(s.loaded(`com.older.${job}`) && existsSync(s.oldPlist(job)), `${job} untouched`);
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')) && !existsSync(join(s.logs, 'newer-loop-build.log')));
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'));
  } finally {
    try { process.kill(-runner.pid, 'SIGKILL'); } catch { runner.kill('SIGKILL'); }
    s.done();
  }
});

test('a runner that is only asleep between passes does not hold the rename up', async () => {
  const s = renameScratch();
  const runnerDir = join(s.root, 'old-runner');
  mkdirSync(runnerDir);
  const file = join(runnerDir, 'loop_runner.sh');
  writeFileSync(file, '#!/bin/bash\nsleep 300\n:\n', { mode: 0o755 });
  const runner = spawn('bash', [file, 'loop-build', '900'], { stdio: 'ignore', detached: true });
  try {
    await untilCommand(runner.pid, 'loop_runner.sh');
    oldLogs(s);
    mkdirSync(join(s.logs, 'older-loop-build.lock'));
    writeFileSync(join(s.logs, 'older-loop-build.lock', 'pid'), `${runner.pid}\n`);
    await new Promise((res) => setTimeout(res, 300));
    const r = await s.runAsync([...RENAME, '--rename-wait', '2']);
    assert.equal(r.status, 0, r.out);
    assert.ok(s.loaded('com.newer.loop-build') && !s.loaded('com.older.loop-build'));
  } finally {
    try { process.kill(-runner.pid, 'SIGKILL'); } catch { runner.kill('SIGKILL'); }
    s.done();
  }
});

test('an old job that will not stop fails the rename at that step and moves no file', () => {
  const s = renameScratch();
  try {
    oldLogs(s);
    const r = s.run(RENAME, { FAKE_STUCK: '1' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /FAILED at step 'stop the old jobs'/);
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')) && !existsSync(join(s.logs, 'newer-loop-build.log')));
  } finally { s.done(); }
});

// The jobs already run under the manifest's prefix (the Mini's case: only the
// files still carry the old lane name). They write the old-named files, so they
// are stopped before anything moves.
function loadUnderNewPrefix(s) {
  const uid = spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim();
  for (const job of s.JOBS) writeFileSync(join(s.state, 'jobs', `gui-${uid}__com.newer.${job}`), '');
}
const RENAME_NAME_ONLY = ['--rename-from', 'com.newer', '--rename-from-name', 'older'];

test('when only the lane name changes, the jobs under the current prefix are listed, stopped before any file moves, and started again', () => {
  const s = renameScratch();
  try {
    for (const job of s.JOBS) rmSync(s.oldPlist(job));
    for (const job of s.JOBS) rmSync(join(s.state, 'jobs', `gui-${spawnSync('id', ['-u'], { encoding: 'utf8' }).stdout.trim()}__com.older.${job}`));
    loadUnderNewPrefix(s);
    oldLogs(s);
    const dry = s.run([...RENAME_NAME_ONLY, '--dry-run']);
    assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
    assert.match(dry.stdout, /Jobs to stop and remove \(4\)/);
    for (const job of s.JOBS) assert.match(dry.stdout, new RegExp(`com\\.newer\\.${job}\\b`));
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'));
    const r = s.run(RENAME_NAME_ONLY);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const calls = readFileSync(join(s.state, 'calls'), 'utf8');
    assert.ok(calls.indexOf('bootout') !== -1, 'the running jobs were stopped');
    assert.match(r.stdout, /^Stopped com\.newer\.loop-build\./m);
    for (const job of s.JOBS) assert.ok(s.loaded(`com.newer.${job}`), `${job}: running again`);
    assert.equal(readFileSync(join(s.logs, 'newer-loop-build.log'), 'utf8'), 'build line one\n');
    assert.ok(!existsSync(join(s.logs, 'older-loop-build.log')));
  } finally { s.done(); }
});

test('with the prefix unchanged, a lane mid-pass makes the rename give up and move nothing', async () => {
  const s = renameScratch();
  const runnerDir = join(s.root, 'old-runner');
  mkdirSync(runnerDir);
  const file = join(runnerDir, 'loop_runner.sh');
  writeFileSync(file, '#!/bin/bash\ntail -f /dev/null\n:\n', { mode: 0o755 });
  const runner = spawn('bash', [file, 'loop-build', '900'], { stdio: 'ignore', detached: true });
  try {
    await untilCommand(runner.pid, 'loop_runner.sh');
    for (const job of s.JOBS) rmSync(s.oldPlist(job));
    loadUnderNewPrefix(s);
    oldLogs(s);
    mkdirSync(join(s.logs, 'older-loop-build.lock'));
    writeFileSync(join(s.logs, 'older-loop-build.lock', 'pid'), `${runner.pid}\n`);
    await new Promise((res) => setTimeout(res, 300));
    const r = await s.runAsync([...RENAME_NAME_ONLY, '--rename-wait', '2']);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /NOT RENAMED: still in the middle of a pass after 2s/);
    assert.match(r.out, /com\.newer\.loop-build: a pass is running/);
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')) && !existsSync(join(s.logs, 'newer-loop-build.log')));
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'));
  } finally {
    try { process.kill(-runner.pid, 'SIGKILL'); } catch { runner.kill('SIGKILL'); }
    s.done();
  }
});

test('a project lane running its own copy of the loop is refused before any job is stopped or file moved', () => {
  const s = renameScratch();
  try {
    oldLogs(s);
    writeFileSync(join(s.home, 'Library/LaunchAgents/com.newer.loop-build.plist'),
      '<plist><dict>\n<key>Label</key>\n<string>com.newer.loop-build</string>\n<key>ProgramArguments</key>\n<array>\n<string>/somewhere/own/loop_runner.sh</string>\n</array></dict></plist>\n');
    const r = s.run(RENAME);
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /Refusing to install/);
    for (const job of s.JOBS) assert.ok(s.loaded(`com.older.${job}`) && existsSync(s.oldPlist(job)), `${job} untouched`);
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')) && !existsSync(join(s.logs, 'newer-loop-build.log')));
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'));
  } finally { s.done(); }
});

test('a pass holding the NEW-named lock is seen as running, so the rename waits and changes nothing', async () => {
  const s = renameScratch();
  const runnerDir = join(s.root, 'old-runner');
  mkdirSync(runnerDir);
  const file = join(runnerDir, 'run_relay.sh');
  writeFileSync(file, '#!/bin/bash\ntail -f /dev/null\n:\n', { mode: 0o755 });
  const runner = spawn('bash', [file], { stdio: 'ignore', detached: true });
  try {
    await untilCommand(runner.pid, 'run_relay.sh');
    oldLogs(s);
    mkdirSync(join(s.logs, 'newer-relay.lock'));
    writeFileSync(join(s.logs, 'newer-relay.lock', 'pid'), `${runner.pid}\n`);
    const r = await s.runAsync([...RENAME, '--rename-wait', '2']);
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /NOT RENAMED: still in the middle of a pass/);
    assert.match(r.out, /com\.older\.relay: a relay pass is running/);
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'));
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')));
  } finally {
    try { process.kill(-runner.pid, 'SIGKILL'); } catch { runner.kill('SIGKILL'); }
    s.done();
  }
});

test('an old job running the project\'s own copy of the loop is refused without --take-over, before anything is stopped', () => {
  const s = renameScratch();
  try {
    oldLogs(s);
    writeFileSync(s.oldPlist('loop-build'),
      '<plist><dict>\n<key>Label</key>\n<string>com.older.loop-build</string>\n<key>ProgramArguments</key>\n<array>\n<string>/somewhere/own/loop_runner.sh</string>\n</array></dict></plist>\n');
    const r = s.run(RENAME);
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /Refusing to rename/);
    for (const job of s.JOBS) assert.ok(s.loaded(`com.older.${job}`), `${job} untouched`);
    assert.ok(!readFileSync(join(s.state, 'calls'), 'utf8').includes('bootout'));
    assert.ok(existsSync(join(s.logs, 'older-loop-build.log')));
  } finally { s.done(); }
});

test('a project whose manifest says ownLanes is refused by install, uninstall and rename, even with --take-over, and no job is touched (SP-636)', () => {
  const s = renameScratch();
  try {
    const cfg = join(s.proj, 'spirality.project.json');
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')), ownLanes: 'WC-278' }));
    for (const args of [['--install', '--take-over'], ['--install'], ['--uninstall', '--take-over'], [...RENAME, '--take-over']]) {
      const r = s.run(args);
      assert.equal(r.status, 2, `${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
      assert.match(r.stderr, /Refusing: older runs its own lanes \(WC-278\): Spirality's installer will not take them over\./);
    }
    for (const job of s.JOBS) assert.ok(s.loaded(`com.older.${job}`), `${job} untouched`);
    assert.ok(!/bootout|bootstrap|load/.test(readFileSync(join(s.state, 'calls'), 'utf8')), 'launchd was not asked to change anything');
    // Reading is still allowed.
    assert.equal(s.run(['--print-plists']).status, 0);
  } finally { s.done(); }
});

test('a new lane name that starts with the old one plus a dash is refused', () => {
  const s = renameScratch();
  try {
    const cfg = join(s.proj, 'spirality.project.json');
    writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(cfg, 'utf8')), laneName: 'older-b' }));
    const r = s.run([...RENAME, '--dry-run']);
    assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /starts with the old one/);
  } finally { s.done(); }
});

test('the rename needs --project, refuses names it was not given, and carries no project name of its own', () => {
  const s = renameScratch();
  try {
    const noProject = spawnSync('bash', [join(s.sp, 'scripts/install_loop_runner.sh'), ...RENAME, '--dry-run'], { encoding: 'utf8', cwd: s.sp, env: { ...process.env, HOME: s.home, SPIRALITY_PROJECT: '' } });
    assert.equal(noProject.status, 2);
    assert.match(noProject.stderr, /needs --project/);
    const same = s.run(['--rename-from', 'com.newer', '--rename-from-name', 'newer', '--dry-run']);
    assert.equal(same.status, 2);
    assert.match(same.stderr, /Nothing to rename/);
    const lone = s.run(['--dry-run']);
    assert.equal(lone.status, 2);
    assert.match(lone.stderr, /only goes with --rename-from/);
    assert.doesNotMatch(readFileSync(join(REPO, 'scripts/install_loop_runner.sh'), 'utf8'), /cassidy|phoebe/i, 'engineering rule 2');
  } finally { s.done(); }
});

// The Claude sign-in a pass falls back to is said on the bus, with why.

/** The runner's own token reader, cut from the shipped script, run against a stand-in doppler. */
function tokenLine(dopplerBody, after = '') {
  const dir = mkdtempSync(join(tmpdir(), 'token-line-'));
  try {
    const doppler = join(dir, 'doppler');
    mkdirSync(join(dir, 'home'));
    mkdirSync(join(dir, 'project'));
    writeFileSync(doppler, `#!/bin/bash\n${dopplerBody}\n`, { mode: 0o755 });
    const cut = SIGNIN.slice(SIGNIN.indexOf('doppler_reason() {')) + HOLD;
    const lib = join(REPO, 'scripts/lib/claude_account.sh');
    const script = `source "${lib}"; CLAUDE_TOKEN_KEY=CLAUDE_CODE_OAUTH_TOKEN; TOKEN_PROJECT=proj; TOKEN_CONFIG=cfg; LANE=scratch; REPO="${dir}/home"; DOPPLER_BIN="${doppler}"\n${cut}\nread_claude_token\nprintf '%s\\n' "$TOKEN_LINE"\n${after}`;
    return spawnSync('bash', ['-c', script], { cwd: join(dir, 'project'), encoding: 'utf8', env: { ...process.env, TMPDIR: dir } }).stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a failed Doppler read keeps Doppler's own reason on the line, cut to one line, with nothing token-shaped", () => {
  assert.equal(
    tokenLine('printf "Unable to fetch secrets\\nDoppler Error: Invalid Auth token dp.st.dev.abc123\\nmore\\n" >&2; exit 1'),
    "the account switch could not be read (Doppler proj/cfg could not be read for CLAUDE_ACCOUNT (doppler exited 1: Doppler Error: Invalid Auth token [hidden])), so the plain key is used; Doppler proj/cfg could not be read for CLAUDE_CODE_OAUTH_TOKEN (doppler exited 1: Doppler Error: Invalid Auth token [hidden]); this pass uses this machine's own Claude sign-in\n",
  );
  assert.match(tokenLine('echo "dial tcp: no such host" >&2; exit 2'), /\(doppler exited 2: dial tcp: no such host\)\), so .*\(doppler exited 2: dial tcp: no such host\); /);
  assert.match(tokenLine('exit 1'), /\(doppler exited 1\); this pass uses/);
  const long = tokenLine(`echo "Doppler Error: ${'x'.repeat(500)}" >&2; exit 1`);
  assert.ok(long.length < 700, long);
});

test("the sign-in is read from Spirality's folder, and the runner stays in the project's", () => {
  const out = tokenLine(
    'case "$3" in CLAUDE_ACCOUNT) echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1 ;; esac; case "$(pwd -P)" in */home) echo stand-in-value ;; *) echo "Doppler Error: This token does not have access" >&2; exit 1 ;; esac',
    'basename "$PWD"',
  );
  assert.equal(out, 'no account switch (CLAUDE_ACCOUNT) in Doppler proj/cfg, so the plain key is used; this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN from Doppler proj/cfg\nproject\n');
});

// SP-581: one token per account, and a switch naming the account.
const STAND_IN = (secrets) => `case "$3" in ${Object.entries(secrets).map(([k, v]) => `${k}) printf '%s' '${v}' ;;`).join(' ')} *) echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1 ;; esac`;
const plainOnly = { CLAUDE_CODE_OAUTH_TOKEN: 'plain-value' };

test('a switch naming an account with a stored token signs in with that account\'s key, and the line names both', () => {
  assert.equal(
    tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value', ...plainOnly }), 'echo "$CLAUDE_TOKEN"'),
    'this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN_ALPHA (account alpha) from Doppler proj/cfg\nalpha-value\n',
  );
});

test('SP-602: the account is kept for the usage rows only when the pass signed in with an account\'s token', () => {
  const acct = (secrets) => tokenLine(STAND_IN(secrets), 'echo "[$CLAUDE_TOKEN_ACCOUNT]"');
  assert.match(acct({ CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value', ...plainOnly }), /\n\[alpha\]\n$/);
  assert.match(acct(plainOnly), /\n\[\]\n$/, 'the plain key names no account');
  assert.match(acct({ CLAUDE_ACCOUNT: 'ghost', ...plainOnly }), /\n\[\]\n$/, 'a switch without its token names no account');
  assert.match(acct({}), /\n\[\]\n$/, 'the machine sign-in names no account');
  assert.match(RUNNER, /usage-record --session "\$PASS_SESSION" --action "\/\$SKILL" \$\{CLAUDE_TOKEN_ACCOUNT:\+--account "\$CLAUDE_TOKEN_ACCOUNT"\}/);
});

test('changing the switch changes the next read, with no restart', () => {
  const out = (account) => tokenLine(STAND_IN({ CLAUDE_ACCOUNT: account, CLAUDE_CODE_OAUTH_TOKEN_A: 'a-value', CLAUDE_CODE_OAUTH_TOKEN_B: 'b-value' }), 'echo "$CLAUDE_TOKEN"');
  assert.match(out('a'), /TOKEN_A \(account a\).*\na-value\n$/);
  assert.match(out('b'), /TOKEN_B \(account b\).*\nb-value\n$/);
});

test('no switch: one line says so, then the plain key is used as before', () => {
  const out = tokenLine(STAND_IN(plainOnly), 'echo "$CLAUDE_TOKEN"');
  assert.equal(out, 'no account switch (CLAUDE_ACCOUNT) in Doppler proj/cfg, so the plain key is used; this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN from Doppler proj/cfg\nplain-value\n');
});

test('a switch with no token, an empty one, or one with spaces says why, then uses the plain key; with no plain key, the machine\'s own sign-in', () => {
  const missing = tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 'ghost', ...plainOnly }), 'echo "$CLAUDE_TOKEN"');
  assert.match(missing, /^account ghost: no CLAUDE_CODE_OAUTH_TOKEN_GHOST in Doppler proj\/cfg, so the plain key is used; this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN from/);
  assert.match(missing, /\nplain-value\n$/);
  const empty = tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 'e', CLAUDE_CODE_OAUTH_TOKEN_E: '', ...plainOnly }), 'echo "$CLAUDE_TOKEN"');
  assert.match(empty, /^account e: CLAUDE_CODE_OAUTH_TOKEN_E in Doppler proj\/cfg is empty, so the plain key is used; /);
  const spaced = tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 's', CLAUDE_CODE_OAUTH_TOKEN_S: 'two words', ...plainOnly }), 'echo "$CLAUDE_TOKEN"');
  assert.match(spaced, /^account s: CLAUDE_CODE_OAUTH_TOKEN_S .*not a single word.*plain key is used; /);
  assert.ok(!spaced.includes('two words'));
  const bad = tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 'a b', ...plainOnly }), 'echo "$CLAUDE_TOKEN"');
  assert.match(bad, /^the account switch in Doppler proj\/cfg is not a plain account name/);
  const none = tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 'ghost' }), 'echo "[$CLAUDE_TOKEN]"');
  assert.match(none, /no CLAUDE_CODE_OAUTH_TOKEN_GHOST.*no CLAUDE_CODE_OAUTH_TOKEN in Doppler proj\/cfg; this pass uses this machine's own Claude sign-in\n\[\]\n$/);
});

test('the token value never reaches the line', () => {
  assert.ok(!tokenLine(STAND_IN({ CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'sekret-xyz' })).includes('sekret-xyz'));
});

test('the account names are written once, in the shared library', () => {
  const lib = join(REPO, 'scripts/lib/claude_account.sh');
  const run = (cmd) => spawnSync('bash', ['-c', `source "${lib}"; ${cmd}`], { encoding: 'utf8' });
  assert.equal(run('claude_account_key mentor_1').stdout, 'CLAUDE_CODE_OAUTH_TOKEN_MENTOR_1\n');
  for (const bad of ['', 'a b', 'a@b.c', '_x', 'a-b']) assert.notEqual(run(`claude_account_key '${bad}'`).status, 0, bad);
});

/** The alarm hook, run against a scratch repo whose `npm` records each bus post. */
function fallbackBench() {
  const dir = mkdtempSync(join(tmpdir(), 'token-fallback-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'bin'));
  symlinkSync(join(REPO, 'scripts/run_with_time_limit.sh'), join(dir, 'scripts/run_with_time_limit.sh'));
  const posts = join(dir, 'posts');
  writeFileSync(join(dir, 'bin/npm'), `#!/bin/bash\nfor a; do last="$a"; done\ncat "$last" >> "${posts}"\nexit "\${POST_EXIT:-0}"\n`, { mode: 0o755 });
  const stamp = join(dir, 'watchdogs/claude-token-fallback.stamp');
  const run = ({ used = '', today = '2026-12-07', postExit = 0 } = {}) => spawnSync('bash', ['-c',
    `source "${join(REPO, 'scripts/lib/token_fallback.sh')}"; report_token_fallback "${dir}" "${stamp}" loop-build "${used}" "Doppler p/c could not be read (doppler exited 1: nope)"; echo "returned $?"`],
  { encoding: 'utf8', env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, TOKEN_FALLBACK_TODAY: today, POST_EXIT: String(postExit), RUN_WITH_TIME_LIMIT_POLL: '1' } });
  const sent = () => (existsSync(posts) ? readFileSync(posts, 'utf8').split('\n').filter(Boolean) : []);
  return { run, sent, stamp, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a pass that fell back posts one ALARM a day naming the lane, the reason and the fix', () => {
  const b = fallbackBench();
  try {
    assert.match(b.run().stdout, /returned 0/);
    assert.equal(b.sent().length, 1);
    assert.match(b.sent()[0], /^ALARM: the \/loop-build lane on .*Why: Doppler p\/c could not be read \(doppler exited 1: nope\)\. Fix: .*claude setup-token, then bash scripts\/claude_token_to_doppler\.sh/);
    b.run();
    assert.equal(b.sent().length, 1, 'a second fallback pass the same day posts nothing');
    b.run({ today: '2026-12-08' });
    assert.equal(b.sent().length, 2);
  } finally { b.done(); }
});

test('a pass that used the token posts nothing and clears the stamp', () => {
  const b = fallbackBench();
  try {
    b.run();
    assert.ok(existsSync(b.stamp));
    assert.match(b.run({ used: 'yes' }).stdout, /returned 0/);
    assert.equal(b.sent().length, 1);
    assert.ok(!existsSync(b.stamp));
  } finally { b.done(); }
});

test('a bus post that fails leaves no stamp, says so, and never fails the runner', () => {
  const b = fallbackBench();
  try {
    const r = b.run({ postExit: 1 });
    assert.match(r.stdout, /did NOT reach the bus \(exit 1;[^]*returned 0/);
    assert.ok(!existsSync(b.stamp));
    b.run();
    assert.equal(b.sent().length, 2, 'the next pass tries again');
  } finally { b.done(); }
});

test('the runner sources the fallback alarm only when present and never lets it change an exit', () => {
  assert.match(RUNNER, /\[ -f "\$REPO\/scripts\/lib\/token_fallback\.sh" \] && source "\$REPO\/scripts\/lib\/token_fallback\.sh"/);
  assert.match(RUNNER, /report_token_fallback "\$RUN_DIR" "\$TOKEN_FALLBACK_STAMP" "\$SKILL" "\$USED_TOKEN" "\$TOKEN_LINE" >> "\$LOG" 2>&1 \|\| true/);
});

/** The lanes-not-scoped alarm, run against a scratch repo whose `npm` records each bus post. */
function scopeBench() {
  const dir = mkdtempSync(join(tmpdir(), 'lane-scope-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'bin'));
  symlinkSync(join(REPO, 'scripts/run_with_time_limit.sh'), join(dir, 'scripts/run_with_time_limit.sh'));
  const posts = join(dir, 'posts');
  writeFileSync(join(dir, 'bin/npm'), `#!/bin/bash\nfor a; do last="$a"; done\ncat "$last" >> "${posts}"\necho "-----" >> "${posts}"\nexit "\${POST_EXIT:-0}"\n`, { mode: 0o755 });
  const stamp = join(dir, 'watchdogs/lane-doppler-unscoped.stamp');
  const NOT = "LANE DOPPLER NOT SCOPED: no file at /x/token (dopplerLaneTokenFile); this pass runs on this machine's own Doppler login";
  const OK = "this pass reaches Doppler with the lanes' own service token from /x/token, which reads the lanes' config only";
  const run = (line, { postExit = 0, lane = 'loop-build', project = '' } = {}) => spawnSync('bash', ['-c',
    `source "${join(REPO, 'scripts/lib/lane_doppler_scope.sh')}"; report_lane_doppler_scope "${dir}" "${stamp}" ${lane} "$LINE" ${project ? `"${project}"` : ''}; echo "returned $?"`],
  { encoding: 'utf8', env: { ...process.env, LINE: line, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, POST_EXIT: String(postExit), RUN_WITH_TIME_LIMIT_POLL: '1' } });
  const sent = () => (existsSync(posts) ? readFileSync(posts, 'utf8').split('-----\n').filter(Boolean) : []);
  return { run, sent, stamp, NOT, OK, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('an unscoped pass posts one ALARM, a second one (any lane) posts nothing', () => {
  const b = scopeBench();
  try {
    assert.match(b.run(b.NOT).stdout, /returned 0/);
    assert.equal(b.sent().length, 1);
    assert.match(b.sent()[0], /^ALARM: the lanes of .* reach Doppler unscoped .*Why: no file at \/x\/token .*Fix: docs\/ONBOARDING_A_PROJECT\.md/);
    b.run(b.NOT);
    b.run(b.NOT, { lane: 'loop-review' });
    assert.equal(b.sent().length, 1);
  } finally { b.done(); }
});

test('the alarm and the fixed line name the project the runner passes, not the run folder', () => {
  const b = scopeBench();
  try {
    b.run(b.NOT, { project: 'starcaster' });
    b.run(b.OK, { project: 'starcaster' });
    assert.match(b.sent()[0], /^ALARM: the lanes of starcaster reach Doppler/);
    assert.match(b.sent()[1], /^Fixed: the lanes of starcaster now/);
  } finally { b.done(); }
});

test('a scoped pass after an alarm posts one fixed line and clears the stamp', () => {
  const b = scopeBench();
  try {
    b.run(b.NOT);
    assert.match(b.run(b.OK).stdout, /returned 0/);
    assert.equal(b.sent().length, 2);
    assert.match(b.sent()[1], /^Fixed: the lanes of /);
    assert.ok(!existsSync(b.stamp));
    b.run(b.OK);
    assert.equal(b.sent().length, 2);
  } finally { b.done(); }
});

test('a scoped pass with no stamp, or a pass with no line, posts nothing', () => {
  const b = scopeBench();
  try {
    b.run(b.OK);
    b.run('');
    assert.equal(b.sent().length, 0);
  } finally { b.done(); }
});

test('a scope alarm that cannot reach the bus leaves no stamp, says so, and returns 0', () => {
  const b = scopeBench();
  try {
    const r = b.run(b.NOT, { postExit: 1 });
    assert.match(r.stdout, /did NOT reach the bus \(exit 1\)[^]*returned 0/);
    assert.ok(!existsSync(b.stamp));
    b.run(b.NOT);
    assert.equal(b.sent().length, 2, 'the next pass tries again');
    assert.ok(existsSync(b.stamp));
  } finally { b.done(); }
});

test('the runner sources the scope alarm only when present and never lets it change an exit', () => {
  assert.match(RUNNER, /\[ -f "\$REPO\/scripts\/lib\/lane_doppler_scope\.sh" \] && source "\$REPO\/scripts\/lib\/lane_doppler_scope\.sh"/);
  assert.match(RUNNER, /report_lane_doppler_scope "\$RUN_DIR" "\$LANE_DOPPLER_SCOPE_STAMP" "\$SKILL" "\$LANE_DOPPLER_LINE" "\$SLUG" >> "\$LOG" 2>&1 \|\| true/);
});

// SP-640: a usage-limit pause set on one account is lifted when the switch names another.
function policyBeat(switchValue, pause) {
  const dir = mkdtempSync(join(tmpdir(), 'policy-beat-'));
  try {
    const logs = join(dir, 'logs');
    mkdirSync(logs);
    const log = join(logs, 'scratch-loop-build.log');
    if (pause) writeFileSync(join(logs, 'scratch-standdown'), JSON.stringify({ until: new Date(Date.now() + 3600_000).toISOString(), setBy: 'scratch/loop-build', account: pause }));
    const doppler = join(dir, 'doppler');
    writeFileSync(doppler, `#!/bin/bash\n${STAND_IN_BEAT(switchValue)}\n`, { mode: 0o755 });
    const cut = SIGNIN.slice(SIGNIN.indexOf('doppler_reason() {'), SIGNIN.indexOf('read_claude_token() {')) + HOLD;
    const beatStart = RUNNER.indexOf('  read_usage_limit_sleep\n');
    const beat = RUNNER.slice(beatStart, RUNNER.indexOf('  # This pass reads the queue afresh'));
    const lib = join(REPO, 'scripts/lib/claude_account.sh');
    const script = `source "${lib}"; TOKEN_PROJECT=proj; TOKEN_CONFIG=cfg; LANE=scratch; SKILL=loop-build; REPO="${REPO}"; LOG_DIR="${logs}"; LOG="${log}"; DOPPLER_BIN="${doppler}"; WAKE="${dir}/wake"
${cut}
read_usage_limit_sleep() { USAGE_LIMIT_SLEEP=1; }
lane_heartbeat() { :; }
sleep_until_woken() { :; }
for beat in 1; do
${beat}
echo STARTED
done`;
    const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, TMPDIR: dir } });
    return { out: r.stdout, log: existsSync(log) ? readFileSync(log, 'utf8') : '', left: existsSync(join(logs, 'scratch-standdown')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const STAND_IN_BEAT = (v) => `case "$3" in CLAUDE_ACCOUNT) printf '%s' '${v}' ;; *) exit 1 ;; esac`;

test('a runner beat starts the pass when the switch names a different account than the pause, and holds otherwise (SP-640)', () => {
  const lifted = policyBeat('beta', 'alpha');
  assert.match(lifted.out, /STARTED/);
  assert.doesNotMatch(lifted.log, /SKIP/);
  assert.equal(lifted.left, false, 'the pause is removed');
  const same = policyBeat('alpha', 'alpha');
  assert.doesNotMatch(same.out, /STARTED/);
  assert.match(same.log, /SKIP \/loop-build \(standing down/);
  assert.equal(same.left, true);
  const none = policyBeat('beta', '');
  assert.match(none.out, /STARTED/);
});

test('loop_policy.mjs check --account lifts a pause set on another account once, and logs it (SP-640)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'policy-cli-'));
  try {
    const file = join(dir, 'scratch-standdown');
    writeFileSync(file, JSON.stringify({ until: new Date(Date.now() + 3600_000).toISOString(), setBy: 'scratch/loop-build', account: 'alpha' }));
    const check = (account) => spawnSync('node', [join(REPO, 'scripts/loop_policy.mjs'), 'check', '--lane', 'scratch/loop-build', '--dir', dir, '--slug', 'scratch', '--account', account], { encoding: 'utf8' });
    const first = check('beta');
    assert.equal(first.stdout.trim(), 'run 0');
    assert.match(first.stderr, /lifted the usage-limit stand-down set on account alpha .*: the switch now names account beta/);
    assert.equal(existsSync(file), false);
    const second = check('beta');
    assert.equal(second.stdout.trim(), 'run 0');
    assert.doesNotMatch(second.stderr, /lifted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// SP-641: a usage limit on one Claude account moves the lanes to the next one.
/**
 * The runner's own token reader and usage-limit branch, cut from the shipped
 * script, run against a stand-in doppler holding `secrets` and a pass that
 * ends on a usage limit. Returns the log, the stand-down and record files.
 */
function rolloverBeat({ secrets, record, standdown, names = true, namesOnce = false, usage = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'rollover-'));
  try {
    const logs = join(dir, 'logs');
    mkdirSync(logs);
    mkdirSync(join(dir, 'project'));
    const log = join(logs, 'scratch-loop-build.log');
    if (record !== undefined) writeFileSync(join(logs, 'scratch-claude-accounts'), record);
    if (standdown) writeFileSync(join(logs, 'scratch-standdown'), standdown);
    const doppler = join(dir, 'doppler');
    const gets = Object.entries(secrets).map(([k, v]) => `${k}) printf '%s' '${v}' ;;`).join(' ');
    const list = JSON.stringify(Object.fromEntries(Object.keys(secrets).map((k) => [k, { computed: null }])));
    writeFileSync(doppler, `#!/bin/bash
if [ "$2" = "--project" ]; then
  if [ "$(pwd -P)" != "${realpathSync(REPO)}" ]; then echo "Doppler Error: wrong folder $(pwd -P)" >&2; exit 1; fi
  ${namesOnce ? `if [ -e "${dir}/listed" ]; then echo "Doppler Error: nope" >&2; exit 1; fi; touch "${dir}/listed"; ` : ''}${names ? `echo '${list}'` : 'echo "Doppler Error: nope" >&2; exit 1'}; exit 0
fi
case "$3" in ${gets} *) echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1 ;; esac
`, { mode: 0o755 });
    const readCut = SIGNIN.slice(SIGNIN.indexOf('doppler_reason() {')) + HOLD;
    const limitStart = RUNNER.indexOf('  if [ -n "$USAGE_LIMIT_SLEEP" ] && [ "$CODE" -ne 0 ] && [ -z "$PAID_MODE" ]; then');
    const limitCut = RUNNER.slice(limitStart, RUNNER.indexOf('  # A pass that exited non-zero: one ALARM'));
    const lib = join(REPO, 'scripts/lib/claude_account.sh');
    // SP-647: with `usage`, the pre-pass usage check runs instead of a pass
    // that ends on a limit, against a stand-in claude that reports it.
    const probeCut = RUNNER.slice(RUNNER.indexOf('  PROBE_LINE=""'), RUNNER.indexOf("  # The pass's own Claude session id"));
    const fakeClaude = join(dir, 'claude');
    if (usage != null) {
      const event = usage === 'none' ? '{"type":"result"}' : JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { utilization: usage, resetsAt: Math.floor(Date.now() / 1000) + 1800 } } } });
      writeFileSync(fakeClaude, `#!/bin/bash\necho "TOKEN_SEEN=$CLAUDE_CODE_OAUTH_TOKEN" > "${dir}/probe-env"\necho '${event}'\n`, { mode: 0o755 });
    }
    const tail = usage != null
      ? `USAGE_LIMIT_SLEEP=1; CLAUDE_BIN="${fakeClaude}"; export USAGE_PROBE_SETTINGS="usage.stop-at=95"
lane_heartbeat() { echo "BEAT: $*"; }; read_wake_time() { INTERVAL=1; }; sleep_until_woken() { :; }
read_claude_token
echo "USING: $CLAUDE_TOKEN_ACCOUNT"
for _ in 1; do
${probeCut}
echo "PASS WOULD START: $PROBE_LINE"
done
echo "TOKEN_AFTER: $CLAUDE_TOKEN"`
      : null;
    const script = `source "${lib}"; TOKEN_PROJECT=proj; TOKEN_CONFIG=cfg; LANE=scratch; SKILL=loop-build; REPO="${REPO}"; LOG_DIR="${logs}"; LOG="${log}"; DOPPLER_BIN="${doppler}"
${readCut}
${tail ?? ''}
node() { if [[ "$1" == *loop_runner_delay.mjs ]]; then echo "stood-down 3600 a usage limit"; else command node "$@"; fi; }
${tail != null ? '' : `USAGE_LIMIT_SLEEP=1; CODE=1; PASS_OUT="${dir}/out"
read_claude_token
echo "TOKEN_LINE: $TOKEN_LINE"
echo "USING: $CLAUDE_TOKEN_ACCOUNT"
${limitCut}
echo "KIND: $PASS_KIND SECONDS: $GUARD_SECONDS LIMIT_CLOSED: $LIMIT_CLOSED"`}`;
    const r = spawnSync('bash', ['-c', script], { cwd: join(dir, 'project'), encoding: 'utf8', env: { ...process.env, TMPDIR: dir } });
    const read = (f) => (existsSync(join(logs, f)) ? readFileSync(join(logs, f), 'utf8') : null);
    const probeEnv = existsSync(join(dir, 'probe-env')) ? readFileSync(join(dir, 'probe-env'), 'utf8') : null;
    return { out: r.stdout, err: r.stderr, log: read('scratch-loop-build.log') || '', standdown: read('scratch-standdown'), record: read('scratch-claude-accounts'), probeEnv };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const TWO = { CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN: 'plain-sekret', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-sekret', CLAUDE_CODE_OAUTH_TOKEN_BETA: 'beta-sekret' };

test('a limit on the switch\'s account records it out, writes no stand-down, and the next pass signs in on the other account (SP-641)', () => {
  const first = rolloverBeat({ secrets: TWO });
  assert.match(first.out, /USING: alpha/);
  assert.match(first.out, /KIND: ran SECONDS: 0 LIMIT_CLOSED: 1/, 'the lane goes again at its usual wake time, and the pass still counts as closed by a limit (SP-718: no failed-pass alarm)');
  assert.equal(first.standdown, null, 'no project stand-down while beta has quota');
  assert.match(first.log, /account alpha is out until .* MT; the next pass uses another account/);
  assert.ok(Object.keys(JSON.parse(first.record).out).includes('alpha'));
  const next = rolloverBeat({ secrets: TWO, record: first.record });
  assert.match(next.out, /TOKEN_LINE: this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN_BETA \(account beta\) from Doppler proj\/cfg: account alpha is out until .* MT/);
  assert.match(next.out, /USING: beta/);
});

test('with the other account already out, the limit writes the stand-down to the earlier reset and logs the every-account line (SP-641)', () => {
  const betaOut = JSON.stringify({ out: { beta: new Date(Date.now() + 1800_000).toISOString() }, inUse: 'alpha', switchSeen: 'alpha' });
  const r = rolloverBeat({ secrets: TWO, record: betaOut });
  assert.match(r.log, /every Claude account is out; the lanes pause until .* MT, when account beta resets/);
  const stand = JSON.parse(r.standdown);
  assert.equal(stand.account, 'alpha', 'recorded against the switch, so only a hand switch lifts it');
  const left = (Date.parse(stand.until) - Date.now()) / 1000;
  assert.ok(left > 1500 && left <= 1800, `until the earlier reset, not the pass's hour (${left}s)`);
  assert.match(r.out, /KIND: stood-down SECONDS: 1[78]\d\d LIMIT_CLOSED: 1/);
});

test('a record that is not JSON, or names Doppler will not give, leave the pass on the switch\'s account as before (SP-641)', () => {
  const bad = rolloverBeat({ secrets: TWO, record: 'not json' });
  assert.match(bad.out, /USING: alpha/);
  assert.equal(bad.record, 'not json', 'left alone for a person to look at');
  assert.ok(bad.standdown, 'the stand-down is written as before');
  const noNames = rolloverBeat({ secrets: TWO, names: false });
  assert.match(noNames.out, /TOKEN_LINE: this pass signs in to Claude with CLAUDE_CODE_OAUTH_TOKEN_ALPHA \(account alpha\) from Doppler proj\/cfg\n/);
  assert.ok(noNames.standdown);
});

test('no token value reaches the log or the record (SP-641)', () => {
  const r = rolloverBeat({ secrets: TWO });
  for (const sekret of ['plain-sekret', 'alpha-sekret', 'beta-sekret']) {
    assert.ok(!r.log.includes(sekret) && !r.out.includes(sekret) && !(r.record || '').includes(sekret), sekret);
  }
});

test('the name listings run from the repository folder, not the project\'s, so a project-only Doppler sign-in still rolls over (SP-641)', () => {
  // The stand-in doppler refuses a listing from any other folder; the beat runs from project/.
  const first = rolloverBeat({ secrets: TWO });
  assert.match(first.log, /account alpha is out until/);
  assert.doesNotMatch(first.log, /could not be listed/);
  assert.ok(first.record);
});

test('a limit on the rolled-to account whose listing then fails stands down against the switch, so it is not lifted at once (SP-641)', () => {
  const alphaOut = JSON.stringify({ out: { alpha: new Date(Date.now() + 1800_000).toISOString() }, inUse: 'beta', switchSeen: 'alpha' });
  const r = rolloverBeat({ secrets: TWO, record: alphaOut, namesOnce: true });
  assert.match(r.out, /USING: beta/);
  assert.match(r.log, /the Claude account names could not be listed \(Doppler Error: nope\); standing down as before/);
  assert.equal(JSON.parse(r.standdown).account, 'alpha');
});

test('a failed name listing is said in the log, and an out-only record is not read as a hand switch (SP-641)', () => {
  const noNames = rolloverBeat({ secrets: TWO, names: false });
  assert.match(noNames.log, /the Claude account names could not be listed \(Doppler Error: nope\); this pass uses the switch's account/);
  const outOnly = JSON.stringify({ out: { alpha: new Date(Date.now() + 1800_000).toISOString() }, inUse: '', switchSeen: '' });
  const r = rolloverBeat({ secrets: TWO, record: outOnly });
  assert.match(r.out, /USING: beta/, 'alpha stays out');
});

test('account-pick leaves the record file alone when nothing changed (SP-641)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pick-same-'));
  try {
    const keys = JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN_ALPHA: {}, CLAUDE_CODE_OAUTH_TOKEN_BETA: {} });
    const run = () => spawnSync('node', [join(REPO, 'scripts/loop_policy.mjs'), 'account-pick', '--switch', 'alpha', '--dir', dir, '--slug', 'scratch'], { input: keys, encoding: 'utf8' });
    run();
    const file = join(dir, 'scratch-claude-accounts');
    const old = new Date(Date.now() - 3600_000);
    utimesSync(file, old, old);
    run();
    assert.ok(Math.abs(statSync(file).mtimeMs - old.getTime()) < 1, 'not rewritten');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// SP-647: the usage cutoff, checked before each pass.
test('under the cutoff the pass starts, the usage check signed in with the pass\'s own token (SP-647)', () => {
  const r = rolloverBeat({ secrets: TWO, usage: 0.91 });
  assert.match(r.out, /PASS WOULD START: usage five-hour 10%, weekly 91%, under the 95% cutoff/);
  assert.equal(r.probeEnv.trim(), 'TOKEN_SEEN=alpha-sekret');
  assert.equal(r.standdown, null);
  assert.deepEqual(JSON.parse(r.record).out, {}, 'nothing marked out');
});

test('at the cutoff the pass is skipped and the account is out; another account with quota means no stand-down (SP-647)', () => {
  const r = rolloverBeat({ secrets: TWO, usage: 0.95 });
  assert.doesNotMatch(r.out, /PASS WOULD START/);
  assert.match(r.log, /SKIP \/loop-build \(the account's weekly usage is 95%, at or past the 95% cutoff set on the Settings page; Claude not started\)/);
  assert.match(r.log, /account alpha is out until .* MT; the next pass uses another account/);
  assert.equal(r.standdown, null);
  assert.match(r.out, /BEAT: --stood-down the account's weekly usage is 95%/);
  assert.match(r.out, /TOKEN_AFTER: \n/, 'the token is dropped when the pass is skipped');
  const left = (Date.parse(JSON.parse(r.record).out.alpha) - Date.now()) / 1000;
  assert.ok(left > 1700 && left <= 1800, `out until the weekly reset (${left}s)`);
});

test('at the cutoff with every account out, the lanes stand down until the earliest reset (SP-647)', () => {
  const betaOut = JSON.stringify({ out: { beta: new Date(Date.now() + 3600_000).toISOString() }, inUse: 'alpha', switchSeen: 'alpha' });
  const r = rolloverBeat({ secrets: TWO, usage: 0.97, record: betaOut });
  assert.doesNotMatch(r.out, /PASS WOULD START/);
  assert.match(r.log, /every Claude account is out; the lanes pause until .* MT, when account alpha resets/);
  const stand = JSON.parse(r.standdown);
  assert.equal(stand.account, 'alpha');
  assert.match(stand.reason, /usage cutoff/);
});

test('a usage check that reports nothing runs the pass as before (SP-647)', () => {
  const r = rolloverBeat({ secrets: TWO, usage: 'none' });
  assert.match(r.out, /PASS WOULD START: Claude reported no usage for this account, so the pass runs as before/);
  assert.equal(r.standdown, null);
});

// SP-654: the runner reads dopplerLaneTokenFile again every pass, so a merged
// manifest line takes effect with no restart. These run the runner's own
// function in a scratch project, calling it once per "pass".

/** The lanes' read_lane_doppler_token, cut from the shipped scripts/lib/lane_signin.sh, run against a scratch manifest. */
function laneDopplerBench() {
  const m = SIGNIN.match(/^read_lane_doppler_token\(\) \{\n[\s\S]*?\n\}\n/m);
  assert.ok(m, 'the shared sign-in file defines read_lane_doppler_token');
  const dir = mkdtempSync(join(tmpdir(), 'sp654-'));
  mkdirSync(join(dir, 'scripts'));
  symlinkSync(join(REPO, 'scripts/project_config.mjs'), join(dir, 'scripts/project_config.mjs'));
  const manifest = join(dir, 'spirality.project.json');
  const base = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));
  const write = (file) => writeFileSync(manifest, JSON.stringify({ ...base, projectSlug: 'normie', launchdPrefix: 'com.normie', dopplerLaneTokenFile: file }));
  const tokenFile = join(dir, 'lanes.doppler-token');
  const SECRET = 'dp.st.sp654-secret-value';
  writeFileSync(tokenFile, `${SECRET}\n`, { mode: 0o600 });
  const log = join(dir, 'runner.log');
  writeFileSync(log, '');
  write(null);
  // One pass: the function's line, and its token's length (never the token).
  const pass = (initial) => {
    const script = `${m[0]}
REPO="${dir}"; LOG="${log}"; TOKEN_PROJECT=p; HOME_OPERATOR_CONFIG=op
LANE_DOPPLER_FILE="$1"
read_lane_doppler_token
echo "LINE=$LANE_DOPPLER_LINE"; echo "TOKENLEN=\${#LANE_DOPPLER_TOKEN}"; echo "FILE=$LANE_DOPPLER_FILE"`;
    const r = spawnSync('bash', ['-c', script, 'x', initial], { cwd: dir, encoding: 'utf8', env: { ...process.env, SPIRALITY_PROJECT: dir } });
    const get = (k) => (r.stdout.match(new RegExp(`^${k}=(.*)$`, 'm')) ?? [])[1];
    return { line: get('LINE'), tokenLen: Number(get('TOKENLEN')), file: get('FILE'), out: `${r.stdout}${r.stderr}` };
  };
  return { dir, write, tokenFile, manifest, log, pass, SECRET, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a manifest line added while the lane runs is used on the next pass, with no restart', () => {
  const b = laneDopplerBench();
  try {
    const first = b.pass('');
    assert.match(first.line, /^LANE DOPPLER NOT SCOPED/);
    assert.equal(first.tokenLen, 0);
    b.write(b.tokenFile);
    // The lane still holds the old (empty) answer in its shell, as a running lane does.
    const next = b.pass(first.file);
    assert.match(next.line, new RegExp(`^this pass reaches Doppler with the lanes' own service token from ${b.tokenFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.equal(next.tokenLen, b.SECRET.length);
    assert.ok(!next.out.includes(b.SECRET), 'the key value is never printed');
    assert.ok(!readFileSync(b.log, 'utf8').includes(b.SECRET), 'the key value is never logged');
  } finally { b.done(); }
});

test('a pass that cannot read the manifest keeps the last path and logs it', () => {
  const b = laneDopplerBench();
  try {
    writeFileSync(b.manifest, '{ not json');
    const r = b.pass(b.tokenFile);
    assert.equal(r.file, b.tokenFile, 'the last good path is kept');
    assert.match(r.line, /^this pass reaches Doppler with the lanes' own service token from /);
    assert.equal(r.tokenLen, b.SECRET.length);
    const log = readFileSync(b.log, 'utf8');
    assert.match(log, /could not read dopplerLaneTokenFile from the project config this pass; keeping the last path read: /);
    assert.ok(log.includes(b.tokenFile));
    assert.ok(!log.includes(b.SECRET) && !r.out.includes(b.SECRET));
  } finally { b.done(); }
});

test('the pass reads the setting after the pull of main, not before', () => {
  assert.ok(RUNNER.indexOf('git pull -q --ff-only origin main') < RUNNER.lastIndexOf('  read_lane_doppler_token\n'));
});
