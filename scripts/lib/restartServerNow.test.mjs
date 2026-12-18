// restart_server_now (scripts/lib/tracker_restart.sh, SP-628): a project's own
// server restarted on request, against stand-in launchctl, lsof, ps and curl.
// A new process on the port that answers is the only success.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const LIB = join(dirname(fileURLToPath(import.meta.url)), 'tracker_restart.sh');

// launchctl records each call. FAKE_KICK_FAILS fails it; FAKE_NEWPID is the
// process the restart leaves on the port (unset: the old one stays).
const LAUNCHCTL = `#!/bin/bash
echo "$*" >> "$FAKE_STATE/launchctl"
[ -n "\${FAKE_KICK_FAILS:-}" ] && exit 113
[ -n "\${FAKE_NEWPID:-}" ] && echo "$FAKE_NEWPID" > "$FAKE_STATE/pid"
exit 0
`;
const LSOF = `#!/bin/bash
[ -s "$FAKE_STATE/pid" ] && cat "$FAKE_STATE/pid"
exit 0
`;
const PS = `#!/bin/bash
echo "Wed Dec 17 17:30:00 2026 TZ=\${TZ:-none}"
`;
const CURL = `#!/bin/bash
echo "\${@: -1}" >> "$FAKE_STATE/curl"
if [ -n "\${FAKE_DOWN:-}" ]; then printf 000; exit 7; fi
printf 200
`;

function scratch(oldPid = '111') {
  const dir = mkdtempSync(join(tmpdir(), 'restart-now-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  for (const [n, body] of [['launchctl', LAUNCHCTL], ['lsof', LSOF], ['ps', PS], ['curl', CURL]]) {
    writeFileSync(join(bin, n), body);
    chmodSync(join(bin, n), 0o755);
  }
  for (const f of ['launchctl', 'curl']) writeFileSync(join(dir, f), '');
  writeFileSync(join(dir, 'pid'), oldPid ? `${oldPid}\n` : '');
  return { dir, bin };
}

function run(s, { prefix = 'com.example', job = 'server', port = '4190', mode = '', env = {} } = {}) {
  const r = spawnSync('bash', ['-c', 'set -u; source "$1"; restart_server_now "$2" "$3" "$4" "$5"', 'x', LIB, prefix, job, port, mode], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${s.bin}:${process.env.PATH}`, FAKE_STATE: s.dir, SERVER_RESTART_WAIT: '1', ...env },
  });
  const lines = (f) => readFileSync(join(s.dir, f), 'utf8').split('\n').filter(Boolean);
  return { status: r.status, out: r.stdout.trim(), launchctl: lines('launchctl'), curl: lines('curl') };
}

test('restarted: a new process answers on the port, and the line gives its start time in Mountain time', () => {
  const s = scratch('111');
  const r = run(s, { env: { FAKE_NEWPID: '222' } });
  assert.equal(r.status, 0);
  assert.match(r.out, /^server restarted: com\.example\.server is a new process \(pid 222\) on port 4190, started .* MT$/);
  assert.match(r.out, /TZ=America\/Denver/);
  assert.equal(r.launchctl.length, 1);
  assert.match(r.launchctl[0], /^kickstart -k gui\/\d+\/com\.example\.server$/);
  assert.deepEqual(r.curl, ['http://127.0.0.1:4190/']);
});

test('launchctl failing is exit 1 and says so, never a success line', () => {
  const s = scratch();
  const r = run(s, { env: { FAKE_KICK_FAILS: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER RESTART FAILED: launchctl kickstart -k gui\/\d+\/com\.example\.server did not succeed/);
});

test('nothing answering after the restart is exit 1', () => {
  const s = scratch();
  const r = run(s, { env: { FAKE_NEWPID: '222', FAKE_DOWN: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER RESTART DID NOT COME BACK: nothing answered on port 4190/);
});

test('the same old process still on the port is exit 1, never taken for the new one', () => {
  const s = scratch('111');
  const r = run(s);
  assert.equal(r.status, 1);
  assert.match(r.out, /^SERVER RESTART DID NOT TAKE: pid 111 is still the process on port 4190/);
});

test('a project that names no server is exit 2 and nothing is done', () => {
  for (const o of [{ job: '' }, { port: '' }]) {
    const s = scratch();
    const r = run(s, o);
    assert.equal(r.status, 2);
    assert.match(r.out, /names no server/);
    assert.deepEqual(r.launchctl, []);
  }
});

test('--dry-run names the job, port and start time and restarts nothing', () => {
  const s = scratch('111');
  const r = run(s, { mode: '--dry-run', env: { FAKE_NEWPID: '222' } });
  assert.equal(r.status, 0);
  assert.match(r.out, /^dry run: would restart com\.example\.server \(port 4190, pid 111, running since .* MT\); nothing was restarted$/);
  assert.deepEqual(r.launchctl, [], 'launchctl was never called');
  assert.deepEqual(r.curl, []);
  assert.equal(readFileSync(join(s.dir, 'pid'), 'utf8').trim(), '111');
});
