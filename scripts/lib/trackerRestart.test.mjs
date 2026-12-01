// restart_tracker_if_changed (scripts/lib/tracker_restart.sh) against a real
// scratch repository and stand-in launchctl and curl on PATH (SP-150): a pull
// that changes a file the server loads (tracker/, a module it imports, the
// project config) restarts the tracker job once; anything else restarts
// nothing; a failed restart or a "could not tell" says so.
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

// launchctl records each call; FAKE_KICKSTART_FAILS makes it fail.
const FAKE_LAUNCHCTL = `#!/bin/bash
echo "$*" >> "$FAKE_STATE/launchctl"
[ -n "\${FAKE_KICKSTART_FAILS:-}" ] && { echo "Could not kickstart service" >&2; exit 113; }
exit 0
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
  chmodSync(join(bin, 'launchctl'), 0o755);
  chmodSync(join(bin, 'curl'), 0o755);
  writeFileSync(join(dir, 'launchctl'), '');
  writeFileSync(join(dir, 'curl'), '');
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

function run(s, oldHead, newHead, { port = '4180', prefix = PREFIX, env = {} } = {}) {
  const r = spawnSync('bash', ['-c', 'source "$1"; restart_tracker_if_changed "$2" "$3" "$4" "$5"', 'x', LIB, oldHead, newHead, prefix, port], {
    cwd: s.repo,
    encoding: 'utf8',
    env: { ...scratchGitEnv(), PATH: `${s.bin}:${process.env.PATH}`, FAKE_STATE: s.dir, TRACKER_RESTART_WAIT: '1', ...env },
  });
  const lines = (f) => readFileSync(join(s.dir, f), 'utf8').split('\n').filter(Boolean);
  return { status: r.status, out: r.stdout.trim(), err: r.stderr, launchctl: lines('launchctl'), curl: lines('curl') };
}

test('a pull that changes a file under tracker/ restarts the tracker job once and says so', () => {
  const s = scratch();
  const old = s.head();
  s.commit('scripts/a.sh', 'two\n');
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  const r = run(s, old, neu);
  assert.equal(r.status, 0, r.err);
  const range = `${git(s.repo, 'rev-parse', '--short', old)}..${git(s.repo, 'rev-parse', '--short', neu)}`;
  assert.equal(r.out, `tracker restarted for ${range}`);
  assert.equal(r.launchctl.length, 1);
  assert.match(r.launchctl[0], new RegExp(`^kickstart -k gui/\\d+/${PREFIX}\\.tracker$`));
  assert.equal(r.curl.at(-1), 'http://127.0.0.1:4180/me');
});

test('a pull that changes only a module the server imports from outside tracker/ restarts it', () => {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('lib/used.mjs', 'export const x = 2;\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^tracker restarted for \w+\.\.\w+$/);
  assert.equal(r.launchctl.length, 1);
});

test('a pull that changes only the project config restarts it (the server reads it at startup)', () => {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('spirality.project.json', '{"a":1}\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /^tracker restarted for /);
  assert.equal(r.launchctl.length, 1);
});

test('a pull that changes nothing the server loads restarts nothing, silently', () => {
  const s = scratch();
  const old = s.head();
  s.commit('scripts/a.sh', 'two\n');
  const neu = s.commit('lib/unused.mjs', 'export const y = 2;\n');
  const r = run(s, old, neu);
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
});

test('an empty BEFORE (git could not say where HEAD was) is "could not tell", never a silent skip', () => {
  const s = scratch();
  const r = run(s, '', s.head());
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER NOT RESTARTED: could not tell where main was before and after the pull/);
  assert.deepEqual(r.launchctl, []);
});

test('a checkout with no tracker server in it (a project\'s) restarts nothing', () => {
  const s = scratch();
  const old = s.head();
  git(s.repo, 'rm', '-q', 'tracker/server.mjs');
  git(s.repo, 'commit', '-q', '-m', 'no server');
  const r = run(s, old, s.head());
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
});

test('a pull that moved nothing restarts nothing, silently', () => {
  const s = scratch();
  const r = run(s, s.head(), s.head());
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
});

test('a project with no trackerPort restarts nothing, even when the server changed', () => {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  const r = run(s, old, neu, { port: '' });
  assert.equal(r.status, 0);
  assert.equal(r.out, '');
  assert.deepEqual(r.launchctl, []);
});

test('a failed kickstart says so, never a success line', () => {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  const r = run(s, old, neu, { env: { FAKE_KICKSTART_FAILS: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER RESTART FAILED for \w+\.\.\w+: launchctl kickstart -k gui\/\d+\/com\.example\.tracker did not succeed/);
  assert.doesNotMatch(r.out, /tracker restarted/);
});

test('a server that does not answer after the restart says so, never a success line', () => {
  const s = scratch();
  const old = s.head();
  const neu = s.commit('tracker/server.mjs', "import { x } from '../lib/used.mjs';\n// two\n");
  const r = run(s, old, neu, { env: { FAKE_DOWN: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER RESTART DID NOT COME BACK for \w+\.\.\w+: nothing answered on port 4180 within 1s/);
  assert.equal(r.launchctl.length, 1);
  assert.ok(r.curl.length >= 2, 'it kept asking until the wait ran out');
});

test('a range git cannot compare is "could not tell", never a silent skip', () => {
  const s = scratch();
  const r = run(s, s.head(), 'f'.repeat(40));
  assert.equal(r.status, 1);
  assert.match(r.out, /^TRACKER NOT RESTARTED: could not tell whether .* touches a file the tracker server loads/);
  assert.deepEqual(r.launchctl, []);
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
