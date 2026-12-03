// restart_tracker_if_changed (scripts/lib/tracker_restart.sh) against a real
// scratch repository and stand-in launchctl, lsof, ps and curl on PATH
// (SP-150): a pull that changes a file the server loads (tracker/, a module it
// imports, the project config) restarts the tracker once; anything else
// restarts nothing; a failed restart or a "could not tell" says so.
//
// The tracker is restarted by a TERM signal to the process on its port, which
// launchd's KeepAlive starts again, never by `launchctl kickstart gui/...`
// (SP-489), so the same step works when the tracker is a system service. The
// "old tracker" here is a real process (a sleep) the stand-in lsof names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { git, scratchGitEnv } = require('../../lib/scratchGit.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, 'tracker_restart.sh');
const PREFIX = 'com.example';
// The tracker's hand command, the same for a job in either launchd domain.
const HAND = /restart it with kill \$\(lsof -nP -t -iTCP:4180 -sTCP:LISTEN\)$/;

// launchctl records each call; FAKE_KICKSTART_FAILS makes it fail.
const FAKE_LAUNCHCTL = `#!/bin/bash
echo "$*" >> "$FAKE_STATE/launchctl"
[ -n "\${FAKE_KICKSTART_FAILS:-}" ] && { echo "Could not kickstart service" >&2; exit 113; }
exit 0
`;
// lsof names the process in $FAKE_STATE/pid as the one listening, if any.
const FAKE_LSOF = `#!/bin/bash
echo "$*" >> "$FAKE_STATE/lsof"
[ -s "$FAKE_STATE/pid" ] && cat "$FAKE_STATE/pid"
exit 0
`;
// ps says the process is the tracker server, unless FAKE_PS_CMD says otherwise.
const FAKE_PS = `#!/bin/bash
echo "\${FAKE_PS_CMD:-/opt/homebrew/bin/node --disable-warning=ExperimentalWarning /Users/x/spirality/tracker/server.mjs}"
`;
// curl records the address it was asked; prints 401 (the tracker's answer to
// /me with no token) unless FAKE_DOWN, then 000 like a real curl to nothing.
const FAKE_CURL = `#!/bin/bash
echo "\${@: -1}" >> "$FAKE_STATE/curl"
if [ -n "\${FAKE_DOWN:-}" ]; then printf 000; exit 7; fi
printf 401
`;

// A repository with a first commit touching both folders; returns its path
// and a helper that commits one file and returns the new HEAD.
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-restart-'));
  const repo = join(dir, 'repo');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'launchctl'), FAKE_LAUNCHCTL);
  writeFileSync(join(bin, 'curl'), FAKE_CURL);
  writeFileSync(join(bin, 'lsof'), FAKE_LSOF);
  writeFileSync(join(bin, 'ps'), FAKE_PS);
  for (const f of ['launchctl', 'curl', 'lsof', 'ps']) chmodSync(join(bin, f), 0o755);
  for (const f of ['launchctl', 'curl', 'lsof']) writeFileSync(join(dir, f), '');
  git(dir, 'init', '-q', '-b', 'main', repo);
  mkdirSync(join(repo, 'tracker'));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'lib'));
  // The server imports lib/used.mjs; lib/unused.mjs is nobody's import.
  writeFileSync(join(repo, 'tracker', 'server.mjs'), "import { x } from '../lib/used.mjs';\n");
  writeFileSync(join(repo, 'lib', 'used.mjs'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'lib', 'unused.mjs'), 'export const y = 1;\n');
  writeFileSync(join(repo, 'spirality.project.json'), '{}\n');
  writeFileSync(join(repo, 'scripts', 'a.sh'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  const commit = (path, text) => {
    writeFileSync(join(repo, path), text);
    git(repo, 'add', path);
    git(repo, 'commit', '-q', '-m', path);
    return git(repo, 'rev-parse', 'HEAD');
  };
  return { dir, repo, bin, commit, head: () => git(repo, 'rev-parse', 'HEAD') };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// A real process standing in for the running tracker, started detached (its
// parent shell exits, so it is reaped when it dies, never left a zombie that
// still looks alive), and named by the stand-in lsof. ignoreTerm: one that
// will not stop. Killed when the test ends.
function oldTracker(t, s, { ignoreTerm = false } = {}) {
  const cmd = ignoreTerm ? '(trap "" TERM; exec sleep 30) >/dev/null 2>&1 & echo $!' : 'sleep 30 >/dev/null 2>&1 & echo $!';
  const pid = Number(spawnSync('bash', ['-c', cmd], { encoding: 'utf8' }).stdout.trim());
  assert.ok(pid > 0 && alive(pid), 'the stand-in tracker is running');
  writeFileSync(join(s.dir, 'pid'), `${pid}\n`);
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } });
  return pid;
}

function run(s, oldHead, newHead, { port = '4180', prefix = PREFIX, env = {} } = {}) {
  const r = spawnSync('bash', ['-c', 'source "$1"; restart_tracker_if_changed "$2" "$3" "$4" "$5"', 'x', LIB, oldHead, newHead, prefix, port], {
    cwd: s.repo,
    encoding: 'utf8',
    env: { ...scratchGitEnv(), PATH: `${s.bin}:${process.env.PATH}`, FAKE_STATE: s.dir, TRACKER_RESTART_WAIT: '1', ...env },
  });
  const lines = (f) => readFileSync(join(s.dir, f), 'utf8').split('\n').filter(Boolean);
  return { status: r.status, out: r.stdout.trim(), err: r.stderr, launchctl: lines('launchctl'), curl: lines('curl'), lsof: lines('lsof') };
}

test('a pull that changes a file under tracker/ stops the running tracker once, waits for it to answer again, and says so', (t) => {
  const s = scratch();
  const pid = oldTracker(t, s);
  const old = s.head();
  s.commit('scripts/a.sh', 'two\n');
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  const r = run(s, old, neu);
  assert.equal(r.status, 0, r.err);
  const range = `${git(s.repo, 'rev-parse', '--short', old)}..${git(s.repo, 'rev-parse', '--short', neu)}`;
  assert.equal(r.out, `tracker restarted for ${range}`);
  assert.deepEqual(r.lsof, ['-nP -t -iTCP:4180 -sTCP:LISTEN'], 'it asked once who listens on the port');
  assert.equal(alive(pid), false, 'the old tracker was stopped');
  assert.deepEqual(r.launchctl, [], 'no launchctl at all, so no gui/ domain');
  assert.equal(r.curl.at(-1), 'http://127.0.0.1:4180/me');
});

test('a tracker that is a system service restarts the same way: no gui/ domain and no sudo is needed', (t) => {
  const s = scratch();
  const pid = oldTracker(t, s);
  const old = s.head();
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  // A job in the system domain: the desktop session's kickstart would be
  // refused, and sudo is not on PATH to be asked.
  const r = run(s, old, neu, { env: { FAKE_KICKSTART_FAILS: '1' } });
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^tracker restarted for \w+\.\.\w+$/);
  assert.equal(alive(pid), false);
  assert.deepEqual(r.launchctl, []);
  // The code, not its comments (which tell the history) nor the advice
  // lines a person reads when it fails (they name the commands for starting
  // a stopped job by hand, which this step never runs: r.launchctl above).
  const code = readFileSync(LIB, 'utf8').split('\n').filter((l) => !/^\s*(#|_RESTART_ADVICE=")/.test(l)).join('\n');
  assert.match(readFileSync(LIB, 'utf8'), /^\s*_RESTART_ADVICE="/m, 'the advice lines the scan skips are still there');
  assert.doesNotMatch(code, /\bsudo\b/);
  assert.doesNotMatch(code.slice(code.indexOf('restart_tracker_if_changed() {')).split('\n}\n')[0], /gui\//, 'the tracker step names no gui/ domain');
  assert.doesNotMatch(code.slice(code.indexOf('_kick_tracker_by_signal() {')).split('\n}\n')[0], /gui\/|launchctl/, 'nor does its restart');
});

test('a pull that changes only a module the server imports from outside tracker/ restarts it', (t) => {
  const s = scratch();
  oldTracker(t, s);
  const old = s.head();
  const neu = s.commit('lib/used.mjs', 'export const x = 2;\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^tracker restarted for \w+\.\.\w+$/);
  assert.equal(r.lsof.length, 1);
});

test('a pull that changes only the project config restarts it (the server reads it at startup)', (t) => {
  const s = scratch();
  oldTracker(t, s);
  const old = s.head();
  const neu = s.commit('spirality.project.json', '{"a":1}\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^tracker restarted for /);
  assert.equal(r.lsof.length, 1);
});

test('a pull that changes nothing the server loads restarts nothing, silently', () => {
  const s = scratch();
  const old = s.head();
  s.commit('scripts/a.sh', 'two\n');
  const neu = s.commit('lib/unused.mjs', 'export const y = 2;\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.lsof, []);
});

test('an empty BEFORE (git could not say where HEAD was) is "could not tell", never a silent skip', () => {
  const s = scratch();
  const r = run(s, '', s.head());
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER NOT RESTARTED: could not tell where main was before and after the pull/);
  assert.match(r.out, HAND);
  assert.deepEqual(r.lsof, []);
});

test('a checkout with no tracker server in it (a project\'s) restarts nothing', () => {
  const s = scratch();
  const old = s.head();
  git(s.repo, 'rm', '-q', 'tracker/server.mjs');
  git(s.repo, 'commit', '-q', '-m', 'no server');
  const r = run(s, old, s.head());
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.lsof, []);
});

test('a pull that moved nothing restarts nothing, silently', () => {
  const s = scratch();
  const r = run(s, s.head(), s.head());
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.lsof, []);
});

test('a project with no trackerPort restarts nothing, even when the server changed', () => {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  const r = run(s, old, neu, { port: '' });
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.lsof, []);
});

function changedTracker() {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  return { s, old, neu };
}

test('nothing listening on the port: RESTART FAILED saying the tracker is down and how to start it, never a kill with nothing to stop', () => {
  const { s, old, neu } = changedTracker();
  const r = run(s, old, neu);
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER RESTART FAILED for \w+\.\.\w+: nothing was listening on port 4180 to restart/);
  assert.match(r.out, /the tracker is down; launchd should already be starting it again, so check the tracker log first/);
  // A way to start it for either kind of job: the desktop session's domain
  // and the system domain, each naming <prefix>.tracker.
  assert.match(r.out, /launchctl kickstart gui\/\d+\/com\.example\.tracker if it is a desktop-session job/);
  assert.match(r.out, /sudo launchctl kickstart system\/com\.example\.tracker if it is a system service$/);
  assert.doesNotMatch(r.out, /kill /, 'no kill command: there is no process to stop');
  assert.doesNotMatch(r.out, /tracker restarted/);
  assert.deepEqual(r.curl, []);
});

test('a process on the port that is not the tracker server is left alone and says so', (t) => {
  const { s, old, neu } = changedTracker();
  const pid = oldTracker(t, s);
  const r = run(s, old, neu, { env: { FAKE_PS_CMD: 'python3 -m http.server 4180' } });
  assert.equal(r.status, 1);
  assert.match(r.out, new RegExp(`^TRACKER RESTART FAILED for \\w+\\.\\.\\w+: the process on port 4180 \\(pid ${pid}: python3 -m http.server 4180\\) is not the tracker server, so it was left alone`));
  assert.equal(alive(pid), true, 'the stranger was not signalled');
  assert.match(r.out, /find out what that program is before stopping anything \(lsof -nP -iTCP:4180 -sTCP:LISTEN\); the tracker cannot start again while it holds the port$/);
  assert.doesNotMatch(r.out, /kill /, 'never advise stopping a program that is not the tracker');
  assert.doesNotMatch(r.out, /tracker restarted/);
});

test('a refused signal says so, never a success line', { skip: process.getuid?.() === 0 && 'root may signal any process' }, (t) => {
  const { s, old, neu } = changedTracker();
  // pid 1 belongs to the system: an ordinary user's signal to it is refused.
  writeFileSync(join(s.dir, 'pid'), '1\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER RESTART FAILED for \w+\.\.\w+: the signal to the tracker \(pid 1\) was refused/);
  assert.match(r.out, HAND);
  assert.doesNotMatch(r.out, /tracker restarted/);
});

test('an old tracker that will not stop is DID NOT COME BACK, and its answer is never taken for the new one\'s', (t) => {
  const { s, old, neu } = changedTracker();
  const pid = oldTracker(t, s, { ignoreTerm: true });
  const r = run(s, old, neu);
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER RESTART DID NOT COME BACK for \w+\.\.\w+: nothing answered on port 4180 within 1s of kill \$\(lsof/);
  assert.equal(alive(pid), true);
  assert.deepEqual(r.curl, [], 'the port was never asked while the old process lived');
});

test('a server that does not answer after the restart says so, never a success line', (t) => {
  const { s, old, neu } = changedTracker();
  oldTracker(t, s);
  // Two seconds: the stopped process may take a moment to be gone, and only
  // then is the port asked.
  const r = run(s, old, neu, { env: { FAKE_DOWN: '1', TRACKER_RESTART_WAIT: '2' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER RESTART DID NOT COME BACK for \w+\.\.\w+: nothing answered on port 4180 within 2s/);
  assert.ok(r.curl.length >= 2, 'it kept asking until the wait ran out');
});

test('a range git cannot compare is "could not tell", never a silent skip', () => {
  const s = scratch();
  const r = run(s, s.head(), 'f'.repeat(40));
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER NOT RESTARTED: could not tell whether .* touches a file the tracker server loads/);
  assert.deepEqual(r.lsof, []);
});

test('the helper names no project: no literal label prefix or port', () => {
  const text = readFileSync(LIB, 'utf8');
  assert.doesNotMatch(text, /com\.spirality/);
  assert.doesNotMatch(text, /4180/);
});

test('both runners note HEAD before the back-to-main step, pull, then run the step once', () => {
  for (const name of ['loop_runner.sh', 'run_relay.sh']) {
    const text = readFileSync(join(HERE, '..', name), 'utf8');
    assert.match(text, /PREFIX="\$\(node "\$REPO\/scripts\/project_config\.mjs" launchdPrefix\)"/, `${name} reads launchdPrefix`);
    assert.match(text, /TRACKER_PORT="\$\(node "\$REPO\/scripts\/project_config\.mjs" trackerPort\)"/, `${name} reads trackerPort`);
    const source = text.indexOf('source "$REPO/scripts/lib/tracker_restart.sh"');
    const before = text.indexOf('BEFORE="$(git rev-parse HEAD');
    const backToMain = text.indexOf('MOVED="$(back_to_main_if_merged)"');
    const pull = text.indexOf('git pull -q --ff-only origin main');
    // The lane runner reinstalls through its function (SP-463), the relay inline.
    const npmCi = text.indexOf(name === 'loop_runner.sh' ? 'reinstall_packages_if_changed "$BEFORE"' : 'npm ci --silent');
    const call = text.indexOf('restart_tracker_if_changed "$BEFORE"');
    assert.ok(source > 0, `${name} sources tracker_restart.sh`);
    assert.ok(source < before && before < backToMain && backToMain < pull && pull < call,
      `${name} notes HEAD before back_to_main_if_merged, pulls, then runs the step`);
    assert.ok(npmCi > pull && npmCi < call, `${name} installs dependencies before it restarts onto them`);
    assert.equal(text.split('restart_tracker_if_changed').length - 1, 1, `${name} runs the step once per pull`);
    assert.equal(text.split('BEFORE="$(git rev-parse HEAD').length - 1, 1, `${name} notes HEAD once`);
  }
});

// ── A project's own server (SP-442) ─────────────────────────────────────────
// restart_server_if_changed: the same step, with the manifest's job, port and
// watched paths, run under `set -u` as both runners run it.

function runServer(s, oldHead, newHead, { job = 'server', port = '4190', watch = ['server/', 'package.json'], prefix = PREFIX, env = {} } = {}) {
  const r = spawnSync('bash', ['-c', 'set -u; source "$1"; o="$2"; n="$3"; p="$4"; j="$5"; t="$6"; shift 6; w=("$@"); restart_server_if_changed "$o" "$n" "$p" "$j" "$t" ${w[@]+"${w[@]}"}', 'x', LIB, oldHead, newHead, prefix, job, port, ...watch], {
    cwd: s.repo,
    encoding: 'utf8',
    env: { ...scratchGitEnv(), PATH: `${s.bin}:${process.env.PATH}`, FAKE_STATE: s.dir, SERVER_RESTART_WAIT: '1', ...env },
  });
  const lines = (f) => readFileSync(join(s.dir, f), 'utf8').split('\n').filter(Boolean);
  return { status: r.status, out: r.stdout.trim(), err: r.stderr, launchctl: lines('launchctl'), curl: lines('curl') };
}

function serverScratch() {
  const s = scratch();
  mkdirSync(join(s.repo, 'server'));
  s.commit('server/server.mjs', 'export const v = 1;\n');
  return s;
}

test('server: a pull that changes a watched path restarts <prefix>.<job> once and says so when the port answers', () => {
  const s = serverScratch();
  const old = s.head();
  s.commit('scripts/a.sh', 'two\n');
  const neu = s.commit('server/server.mjs', 'export const v = 2;\n');
  const r = runServer(s, old, neu);
  assert.equal(r.status, 0, r.err);
  const range = `${git(s.repo, 'rev-parse', '--short', old)}..${git(s.repo, 'rev-parse', '--short', neu)}`;
  assert.equal(r.out, `server restarted for ${range}`);
  assert.equal(r.launchctl.length, 1);
  assert.match(r.launchctl[0], new RegExp(`^kickstart -k gui/\\d+/${PREFIX}\\.server$`));
  assert.equal(r.curl.at(-1), 'http://127.0.0.1:4190/');
});

test('server: a watched file (not a folder) counts too', () => {
  const s = serverScratch();
  const old = s.head();
  const neu = s.commit('package.json', '{"a":1}\n');
  const r = runServer(s, old, neu, { job: 'web-app' });
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^server restarted for \w+\.\.\w+$/);
  assert.match(r.launchctl[0], /\/com\.example\.web-app$/);
});

test('server: a pull that changes only paths outside watch restarts nothing, silently', () => {
  const s = serverScratch();
  const old = s.head();
  s.commit('scripts/a.sh', 'two\n');
  const neu = s.commit('tracker/server.mjs', '// the tracker is not this server\n');
  const r = runServer(s, old, neu);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
});

test('server: a manifest with no server field (empty job and port, no paths) does nothing at all', () => {
  const s = serverScratch();
  const old = s.head();
  const neu = s.commit('server/server.mjs', 'export const v = 2;\n');
  const r = runServer(s, old, neu, { job: '', port: '', watch: [] });
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
  assert.deepEqual(r.curl, []);
  // Even when git could not tell: no server named is nothing to say.
  const blind = runServer(s, '', neu, { job: '', port: '', watch: [] });
  assert.equal(blind.status, 0, blind.err);
  assert.equal(blind.out, '');
});

test('server: a pull that moved nothing restarts nothing, silently', () => {
  const s = serverScratch();
  const r = runServer(s, s.head(), s.head());
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
});

test('server: a failed kickstart says so loudly, with the range and the hand command, never a success line', () => {
  const s = serverScratch();
  const old = s.head();
  const neu = s.commit('server/server.mjs', 'export const v = 2;\n');
  const r = runServer(s, old, neu, { env: { FAKE_KICKSTART_FAILS: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER RESTART FAILED for \w+\.\.\w+: launchctl kickstart -k gui\/\d+\/com\.example\.server did not succeed/);
  assert.doesNotMatch(r.out, /server restarted/);
});

test('server: a port that never answers says DID NOT COME BACK, with the range and the hand command', () => {
  const s = serverScratch();
  const old = s.head();
  const neu = s.commit('server/server.mjs', 'export const v = 2;\n');
  const r = runServer(s, old, neu, { env: { FAKE_DOWN: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER RESTART DID NOT COME BACK for \w+\.\.\w+: nothing answered on port 4190 within 1s of launchctl kickstart -k gui\/\d+\/com\.example\.server/);
  assert.equal(r.launchctl.length, 1);
  assert.ok(r.curl.length >= 2, 'it kept asking until the wait ran out');
});

test('server: an empty BEFORE is "could not tell", naming the hand command, never a silent skip', () => {
  const s = serverScratch();
  const r = runServer(s, '', s.head());
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER NOT RESTARTED: could not tell where main was before and after the pull .* restart it with launchctl kickstart -k gui\/\d+\/com\.example\.server$/);
  assert.deepEqual(r.launchctl, []);
});

test('server: a range git cannot compare is "could not tell", naming the range and the hand command', () => {
  const s = serverScratch();
  const r = runServer(s, s.head(), 'f'.repeat(40));
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER NOT RESTARTED: could not tell whether \w*\.\.\w* touches a file the project's server watches \(git diff exit \d+\) .* launchctl kickstart -k gui\/\d+\/com\.example\.server$/);
  assert.deepEqual(r.launchctl, []);
});

test('server: a job named with no watched paths is "could not tell", never a silent skip', () => {
  const s = serverScratch();
  const old = s.head();
  const neu = s.commit('server/server.mjs', 'export const v = 2;\n');
  const r = runServer(s, old, neu, { watch: [] });
  assert.equal(r.status, 1, r.err);
  assert.match(r.out, /^SERVER NOT RESTARTED: could not tell which files the project's server watches/);
  assert.deepEqual(r.launchctl, []);
});

test('both runners read the server from the manifest and run its step once, after the tracker\'s', () => {
  for (const name of ['loop_runner.sh', 'run_relay.sh']) {
    const text = readFileSync(join(HERE, '..', name), 'utf8');
    for (const field of ['job', 'port', 'watch']) {
      assert.match(text, new RegExp(`node "\\$REPO/scripts/project_config\\.mjs" server\\.${field}\\)"`), `${name} reads server.${field}`);
    }
    const tracker = text.indexOf('restart_tracker_if_changed "$BEFORE"');
    const server = text.indexOf('restart_server_if_changed "$BEFORE"');
    assert.ok(tracker > 0 && server > tracker, `${name} restarts the project's server after the tracker`);
    assert.equal(text.split('restart_server_if_changed').length - 1, 1, `${name} runs the server step once per pull`);
    // bash 3.2 under set -u refuses "${a[@]}" on an empty list.
    assert.ok(text.includes('${SERVER_WATCH[@]+"${SERVER_WATCH[@]}"}'), `${name} passes an empty watch list safely under set -u`);
  }
});
