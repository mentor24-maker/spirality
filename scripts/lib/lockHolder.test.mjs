// The shared lock helpers (scripts/lib/lock_holder.sh, SP-456): the relay
// judges its own lock and the sync lock by the lanes' rule (SP-407), and a
// stale lock taken over by two at once is won by exactly one. The relay's
// tests run the relay's own lock code, cut from scripts/run_relay.sh, against
// real processes; loopRunner.test.mjs covers the runner's side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const LOCK_HOLDER = join(HERE, 'lock_holder.sh');
const RELAY = readFileSync(join(HERE, '..', 'run_relay.sh'), 'utf8');
const RUNNER = readFileSync(join(HERE, '..', 'loop_runner.sh'), 'utf8');

/** The relay's own lock block: from its comment to the claim. */
function relayLockBlock() {
  const start = RELAY.indexOf('# One relay at a time.');
  const end = RELAY.indexOf('claim_lock "$LOCK"', start);
  assert.ok(start > 0 && end > start, 'the relay lock block is not where the test expects it in run_relay.sh');
  return RELAY.slice(start, end + 'claim_lock "$LOCK"'.length);
}

/** The relay's take_sync_lock function, as shipped. */
function relaySyncFunction() {
  const start = RELAY.indexOf('take_sync_lock() {');
  const end = RELAY.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start, 'take_sync_lock is not where the test expects it in run_relay.sh');
  return RELAY.slice(start, end + 3);
}

function bash(script, env = {}) {
  const r = spawnSync('bash', ['-c', `source "${LOCK_HOLDER}"\n${script}`], {
    encoding: 'utf8', env: { ...process.env, ...env }, timeout: 20_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}

/** A live process whose command line is `bash <dir>/<name> <args...>`, sleeping until killed. */
function liveScript(dir, name, args = []) {
  const file = join(dir, name);
  writeFileSync(file, '#!/bin/bash\nsleep 300\n', { mode: 0o755 });
  return spawn('bash', [file, ...args], { stdio: 'ignore', detached: true });
}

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

const relayPass = (lock) => `LOCK="${lock}"\n${relayLockBlock()}\necho "RAN $$"`;

test('the helpers live in one file, sourced by both the runner and the relay', () => {
  for (const [name, text] of [['loop_runner.sh', RUNNER], ['run_relay.sh', RELAY]]) {
    assert.match(text, /source "\$REPO\/scripts\/lib\/lock_holder\.sh"/, `${name} sources the shared helpers`);
    assert.doesNotMatch(text, /lock_holder_live\(\) \{|claim_lock\(\) \{|current_boot\(\) \{/, `${name} keeps no copy of its own`);
    assert.doesNotMatch(text, /rm -rf "\$(SYNC_)?LOCK"\s*\n\s*mkdir/, `${name} never deletes a stale lock and then makes it again`);
  }
  assert.doesNotMatch(RELAY, /kill -0/, 'the relay decides no lock on kill -0 alone');
});

test("relay: a lock whose live pid is now some other program is STALE, cleared, and the pass runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  const other = liveScript(dir, 'remindd');
  try {
    await untilCommand(other.pid, 'remindd');
    const lock = join(dir, 'x-relay.lock');
    // A different start time recorded: pid reuse.
    writeLock(lock, { pid: other.pid, boot: 'boot-A', started: 'Mon Jan  1 00:00:00 2024' });
    const reused = bash(relayPass(lock), { LOOP_RUNNER_BOOT_ID: 'boot-A' });
    assert.equal(reused.status, 0, reused.out);
    assert.match(reused.out, new RegExp(`found a STALE lock \\(pid ${other.pid} is now a different process, started .*, not the holder started Mon Jan {2}1 00:00:00 2024\\) — clearing it and taking over\\.\\nRAN \\d+$`));

    // A lock written in an earlier boot (the 2026-11-26 restart), its pid alive again.
    rmSync(lock, { recursive: true, force: true });
    writeLock(lock, { pid: other.pid, boot: 'boot-A' });
    const rebooted = bash(relayPass(lock), { LOOP_RUNNER_BOOT_ID: 'boot-B' });
    assert.match(rebooted.out, new RegExp(`found a STALE lock \\(pid ${other.pid}, written before the machine last started \\(boot boot-A, now boot-B\\)\\)[^\\n]*\\nRAN \\d+$`));
    const ran = rebooted.out.match(/RAN (\d+)$/)[1];
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), ran, 'the new pass holds the lock');
    assert.equal(readFileSync(join(lock, 'boot'), 'utf8').trim(), 'boot-B', 'and records this boot');

    // An older lock (pid only) naming some other program.
    rmSync(lock, { recursive: true, force: true });
    writeLock(lock, { pid: other.pid });
    assert.match(bash(relayPass(lock)).out, /found a STALE lock \(pid \d+ is .*remindd.*\)[^\n]*\nRAN \d+$/);
    assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.stale.')), [], 'the renamed-aside folder is removed');
  } finally {
    other.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('relay: a lock held by a live relay pass still refuses a second pass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  const relay = liveScript(dir, 'run_relay.sh', ['--tick']);
  try {
    await untilCommand(relay.pid, 'run_relay.sh');
    const lock = join(dir, 'x-relay.lock');
    writeLock(lock, { pid: relay.pid }); // an older lock, before start times were recorded
    const older = bash(relayPass(lock));
    assert.equal(older.status, 0);
    assert.equal(older.out, `[relay] a relay pass is already running (pid ${relay.pid}, lock: ${lock}). Not starting a second.`);
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), String(relay.pid), 'the lock is untouched');

    // A lock the relay claimed itself: the very process that wrote it.
    rmSync(lock, { recursive: true, force: true });
    const held = bash(`LOCK="${lock}"; mkdir "$LOCK"; claim_lock "$LOCK"; ( ${relayLockBlock()}
echo "RAN" )`);
    assert.match(held.out, /a relay pass is already running \(pid \d+, /);
    assert.doesNotMatch(held.out, /RAN/);
  } finally {
    relay.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test("relay: the sync lock is judged the same way: a stale holder is cleared, a live runner or relay is waited on", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  const other = liveScript(dir, 'AirPlayUIAgent');
  const runner = liveScript(dir, 'loop_runner.sh', ['loop-build', '1800']);
  const relay = liveScript(dir, 'run_relay.sh');
  try {
    await untilCommand(other.pid, 'AirPlayUIAgent');
    await untilCommand(runner.pid, 'loop_runner.sh');
    await untilCommand(relay.pid, 'run_relay.sh');
    const sync = join(dir, 'x-sync.lock');
    // The function waits in 5-second steps up to 120s; a quick `sleep` keeps the test short.
    const take = `SYNC_LOCK="${sync}"\nsleep() { command sleep 0.05; }\n${relaySyncFunction()}\nif take_sync_lock; then echo "TOOK $(cat "$SYNC_LOCK/pid")"; else echo "WAITED"; fi`;

    writeLock(sync, { pid: other.pid });
    const stale = bash(take);
    assert.match(stale.out, /^\[relay\] cleared a STALE sync lock \(pid \d+ is .*AirPlayUIAgent.*\)\nTOOK \d+$/);
    assert.ok(existsSync(join(sync, 'started')), 'the relay claims the sync lock with its start time');

    for (const holder of [runner, relay]) {
      rmSync(sync, { recursive: true, force: true });
      writeLock(sync, { pid: holder.pid });
      assert.equal(bash(take).out, 'WAITED', `pid ${holder.pid} is a real holder`);
      assert.equal(readFileSync(join(sync, 'pid'), 'utf8').trim(), String(holder.pid));
    }
  } finally {
    for (const c of [other, runner, relay]) c.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Two relay passes that both judge the same stale lock before either takes it
 * over: a barrier wraps take_over_stale_lock so both have judged it first.
 */
test('two takers racing for one stale lock: exactly one runs, the other does not start', async () => {
  for (let round = 0; round < 5; round++) {
    const dir = mkdtempSync(join(tmpdir(), 'sp456-race-'));
    try {
      const lock = join(dir, 'x-relay.lock');
      writeLock(lock, { pid: 999999 });
      const barrier = join(dir, 'go');
      // A function replacer: a string one would read the "$$" below as one "$".
      const script = `${relayPass(lock).replace(`LOCK="${lock}"`, () => `LOCK="${lock}"
eval "real_take_over() $(declare -f take_over_stale_lock | tail -n +2)"
take_over_stale_lock() { touch "${dir}/judged.$$"; until [ -e "${barrier}" ]; do sleep 0.02; done; real_take_over "$@"; }`)}
sleep 1`;
      const run = () => new Promise((res) => {
        const c = spawn('bash', ['-c', `source "${LOCK_HOLDER}"\n${script}`], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        c.stdout.on('data', (d) => { out += d; });
        c.stderr.on('data', (d) => { out += d; });
        c.on('close', (code) => res({ code, out }));
      });
      const both = Promise.all([run(), run()]);
      try {
        for (let i = 0; readdirSync(dir).filter((f) => f.startsWith('judged.')).length < 2; i++) {
          assert.ok(i < 200, 'both takers should judge the lock stale');
          await new Promise((r) => setTimeout(r, 25));
        }
      } finally {
        writeFileSync(barrier, ''); // never leave a taker waiting
      }
      const results = await both;
      const ran = results.filter((r) => /RAN \d+/.test(r.out));
      assert.equal(ran.length, 1, `round ${round}: exactly one ran:\n${results.map((r) => r.out).join('\n---\n')}`);
      const lost = results.find((r) => !/RAN/.test(r.out));
      assert.equal(lost.code, 0);
      assert.match(lost.out, /another relay pass took over the stale lock first/);
      assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), ran[0].out.match(/RAN (\d+)/)[1], 'the winner holds the lock');
      assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.stale.')), [], 'nothing is left renamed aside');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('a takeover that finds the lock replaced since it was judged puts it back and loses', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  try {
    const lock = join(dir, 'x.lock');
    writeLock(lock, { pid: 999999 });
    // Judged stale; then another taker replaces it with its own claim; then this one tries.
    const r = bash(`lock_holder_live "${lock}" "*x*" || echo "STALE: $LOCK_STALE_WHY"
rm -rf "${lock}"; mkdir "${lock}"; echo 4242 > "${lock}/pid"
if take_over_stale_lock "${lock}"; then echo WON; else echo LOST; fi`);
    assert.equal(r.out, 'STALE: pid 999999, no such process\nLOST');
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), '4242', "the other taker's lock is back, untouched");
    assert.deepEqual(readdirSync(dir), ['x.lock']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a fresh lock with no pid yet is not taken over; an old one is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  try {
    const lock = join(dir, 'x.lock');
    mkdirSync(lock);
    const fresh = bash(`lock_holder_live "${lock}" || echo "STALE: $LOCK_STALE_WHY"
if take_over_stale_lock "${lock}"; then echo WON; else echo LOST; fi`);
    assert.equal(fresh.out, 'STALE: no pid recorded\nLOST', 'its maker has not written its pid yet');
    // Two minutes old: whoever made it died before writing its pid.
    spawnSync('touch', ['-t', '202001010000', lock]);
    const old = bash(`lock_holder_live "${lock}" || true
if take_over_stale_lock "${lock}"; then echo WON; else echo LOST; fi`);
    assert.equal(old.out, 'WON');
    assert.ok(existsSync(lock));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
