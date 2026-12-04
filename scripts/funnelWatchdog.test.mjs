/**
 * scripts/funnel_watchdog.mjs (SP-490), run for real against fakes: two local
 * HTTP servers stand in for the tracker on the Mini and for the public
 * address, a stand-in `tailscale` records every call, a fake `npm` stands in
 * for the door (so nothing reaches the tracker or the bus), and
 * SPIRALITY_PROJECT names a temporary copy of the config with its own
 * `logDir` (so no real stamp is read or written).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_DIR = path.dirname(process.execPath);

const FAKE_NPM = `#!/bin/sh
case "$*" in
  *" bus-post "*)
    if [ -n "$FAKE_POST_FAILS" ]; then /bin/cat >/dev/null; echo "bus-post: the tracker is down (stub)" >&2; exit 1; fi
    echo "--- POST ---" >> "$STUB_POSTS"; /bin/cat >> "$STUB_POSTS"; echo >> "$STUB_POSTS" ;;
  *) echo "fake npm: not expected: $*" >&2; exit 9 ;;
esac
`;

// Every call is logged. down/up fail when FAKE_TS_FAIL names them; \`up\` brings the
// public address back (flips $FAKE_UP_FILE) unless FAKE_TS_NO_HELP is set.
const FAKE_TS = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_TS_LOG, args.join(' ') + '\\n');
const [flag, , cmd] = args;
if (flag !== '--socket') process.exit(1);
if ((process.env.FAKE_TS_FAIL || '').split(',').includes(cmd)) { console.error(cmd + ': stub failure'); process.exit(1); }
if (cmd === 'status') { console.log(JSON.stringify({ Self: { HostName: 'the-mini' } })); }
if (cmd === 'up' && !process.env.FAKE_TS_NO_HELP) fs.writeFileSync(process.env.FAKE_UP_FILE, '1');
`;

async function bench({ tracker = true, outside = 'dead' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp490-'));
  const bin = path.join(dir, 'bin');
  const project = path.join(dir, 'project');
  fs.mkdirSync(bin); fs.mkdirSync(project);
  const logs = path.join(dir, 'logs');
  const config = JSON.parse(fs.readFileSync(path.join(REPO, 'spirality.project.json'), 'utf8'));
  config.logDir = logs;
  config.tailscaleSocket = path.join(dir, 'ts.sock');
  fs.writeFileSync(path.join(project, 'spirality.project.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(bin, 'npm'), FAKE_NPM, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'tailscale'), FAKE_TS, { mode: 0o755 });
  const postsFile = path.join(dir, 'posts.txt');
  const tsLog = path.join(dir, 'ts.log');
  const upFile = path.join(dir, 'up');
  fs.writeFileSync(postsFile, ''); fs.writeFileSync(tsLog, '');
  const listen = (handler) => new Promise((resolve) => {
    const s = createServer(handler).listen(0, '127.0.0.1', () => resolve(s));
  });
  const trackerServer = tracker ? await listen((q, r) => { r.statusCode = 401; r.end(); }) : null;
  // 'dead' accepts a connection and never answers, as Funnel's relays did; it answers after up.
  const outsideServer = await listen((q, r) => {
    if (outside === 'live' || fs.existsSync(upFile)) { r.statusCode = 401; r.end(); }
    else r.destroy();
  });
  const url = (s) => `http://127.0.0.1:${s.address().port}/me`;
  const stamps = path.join(logs, `${config.projectSlug}-watchdogs`);
  return {
    stamps,
    posts: () => fs.readFileSync(postsFile, 'utf8'),
    postCount: () => fs.readFileSync(postsFile, 'utf8').split('--- POST ---').length - 1,
    tsCalls: () => fs.readFileSync(tsLog, 'utf8').split('\n').filter(Boolean),
    run(args = [], env = {}) {
      return new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(REPO, 'scripts', 'funnel_watchdog.mjs'), ...args], {
          cwd: REPO,
          env: {
            ...process.env,
            PATH: [bin, NODE_DIR, '/usr/bin', '/bin'].join(':'),
            SPIRALITY_PROJECT: project,
            STUB_POSTS: postsFile,
            TAILSCALE_BIN: path.join(bin, 'tailscale'),
            FAKE_TS_LOG: tsLog,
            FAKE_UP_FILE: upFile,
            FUNNEL_WATCHDOG_INSIDE_URL: trackerServer ? url(trackerServer) : 'http://127.0.0.1:1/me',
            FUNNEL_WATCHDOG_OUTSIDE_URL: url(outsideServer),
            FUNNEL_WATCHDOG_PAUSE_MS: '50',
            FUNNEL_WATCHDOG_WAIT_MS: '600',
            ...env,
          },
        });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { out += d; });
        child.on('close', (status) => resolve({ status, out }));
      });
    },
    async done() {
      for (const s of [trackerServer, outsideServer]) s?.closeAllConnections?.();
      for (const s of [trackerServer, outsideServer]) s?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('everything answering: nothing is done and nothing posted', async () => {
  const b = await bench({ outside: 'live' });
  try {
    const r = await b.run();
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /all answering/);
    assert.deepEqual(b.tsCalls(), []);
    assert.equal(b.postCount(), 0);
  } finally { await b.done(); }
});

test('the tracker not answering on the Mini: nothing is done', async () => {
  const b = await bench({ tracker: false });
  try {
    const r = await b.run();
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /tracker does not answer on the Mini/);
    assert.deepEqual(b.tsCalls(), []);
    assert.equal(b.postCount(), 0);
  } finally { await b.done(); }
});

test('outside dead and the reconnect brings it back: one down, one up keeping the saved name, a plain note, no alarm', async () => {
  const b = await bench();
  try {
    const r = await b.run();
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(b.tsCalls().map((c) => c.replace(/^--socket \S+ /, '')), ['status --json', 'down', 'up --hostname=the-mini']);
    assert.equal(b.postCount(), 1);
    assert.doesNotMatch(b.posts(), /ALARM/);
    assert.match(b.posts(), /Tailscale was reconnected/);
    assert.match(r.out, /answers HTTP 401 again/);
  } finally { await b.done(); }
});

test('outside dead and the reconnect does not help: one ALARM, and not another within six hours', async () => {
  const b = await bench();
  try {
    const env = { FAKE_TS_NO_HELP: '1' };
    const r = await b.run([], env);
    assert.equal(r.status, 0, r.out);
    assert.equal(b.postCount(), 1);
    assert.match(b.posts(), /^--- POST ---\nALARM:/);
    assert.match(b.posts(), /did not bring it back/);
    // A second dead check within the hour: no second reconnect, no second alarm.
    const again = await b.run([], env);
    assert.equal(again.status, 0, again.out);
    assert.equal(b.tsCalls().filter((c) => /down$/.test(c)).length, 1, 'one reconnect an hour');
    assert.match(again.out, /less than an hour ago/);
    assert.equal(b.postCount(), 1);
  } finally { await b.done(); }
});

for (const step of ['down', 'up']) {
  test(`${step} failing is an ALARM naming that step, never a success line`, async () => {
    const b = await bench();
    try {
      const r = await b.run([], { FAKE_TS_FAIL: step });
      assert.equal(r.status, 0, r.out);
      assert.equal(b.postCount(), 1);
      assert.match(b.posts(), new RegExp(`^--- POST ---\\nALARM:.*could not be done[\\s\\S]*Failed step: ${step}: ${step}: stub failure`));
      assert.doesNotMatch(r.out, /reconnected Tailscale/);
    } finally { await b.done(); }
  });
}

test('a dry run runs no down/up and posts nothing', async () => {
  const b = await bench();
  try {
    const r = await b.run(['--dry-run']);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /--dry-run: .*would run/);
    assert.deepEqual(b.tsCalls(), []);
    assert.equal(b.postCount(), 0);
    assert.equal(fs.existsSync(b.stamps), false, 'no stamp written');
  } finally { await b.done(); }
});

test('an alarm that cannot be posted exits 1 and is tried again next time', async () => {
  const b = await bench();
  try {
    const r = await b.run([], { FAKE_TS_NO_HELP: '1', FAKE_POST_FAILS: '1' });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /could NOT post the alarm/);
    assert.equal(fs.existsSync(path.join(b.stamps, 'funnel-alarm.stamp')), false);
  } finally { await b.done(); }
});
