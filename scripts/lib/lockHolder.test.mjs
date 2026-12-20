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
    assert.match(reused.out, new RegExp(`found a STALE lock \\(pid ${other.pid} is now a different process, started .*, not the holder started Mon Jan {2}1 00:00:00 2024\\) — cleared it and took over\\.\\nRAN \\d+$`));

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

test("relay: the sync lock is judged the same way: a stale holder is cleared, a live runner, relay or release fetch is waited on", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  const other = liveScript(dir, 'AirPlayUIAgent');
  const runner = liveScript(dir, 'loop_runner.sh', ['loop-build', '1800']);
  const relay = liveScript(dir, 'run_relay.sh');
  // A release fetch (scripts/lib/releaseCheckout.mjs) holds it under its own node pid, no start time.
  writeFileSync(join(dir, 'releaseCheckout.mjs'), 'setTimeout(() => {}, 300_000);\n');
  const fetch = spawn(process.execPath, [join(dir, 'releaseCheckout.mjs'), 'prepare', '--root', dir], { stdio: 'ignore', detached: true });
  try {
    await untilCommand(fetch.pid, 'releaseCheckout.mjs');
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

    for (const holder of [runner, relay, fetch]) {
      rmSync(sync, { recursive: true, force: true });
      writeLock(sync, { pid: holder.pid });
      assert.equal(bash(take).out, 'WAITED', `pid ${holder.pid} is a real holder`);
      assert.equal(readFileSync(join(sync, 'pid'), 'utf8').trim(), String(holder.pid));
    }
  } finally {
    for (const c of [other, runner, relay, fetch]) c.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The lane runner's take_sync_lock function, as shipped. */
function runnerSyncFunction() {
  const start = RUNNER.indexOf('take_sync_lock() {');
  const end = RUNNER.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start, 'take_sync_lock is not where the test expects it in loop_runner.sh');
  return RUNNER.slice(start, end + 3);
}

test("an ownerless sync lock (no pid file): older than a minute it is taken over and logged, younger it is waited on", () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp591-'));
  try {
    const sync = join(dir, 'x-sync.lock');
    const log = join(dir, 'lane.log');
    const relay = `SYNC_LOCK="${sync}"\nsleep() { command sleep 0.05; }\n${relaySyncFunction()}\nif take_sync_lock; then echo "TOOK $(cat "$SYNC_LOCK/pid")"; else echo "WAITED"; fi`;
    const lane = `SYNC_LOCK="${sync}"\nLOG="${log}"\nsleep() { command sleep 0.05; }\n${runnerSyncFunction().replace('-ge 600', '-ge 10')}\nif take_sync_lock; then echo "TOOK $(cat "$SYNC_LOCK/pid")"; else echo "WAITED"; fi`;
    // The lane waits up to 600s in 5-second steps; the test shortens that to two steps.
    const aged = () => { mkdirSync(sync); spawnSync('touch', ['-t', '202001010000', sync]); };

    aged();
    const r = bash(relay);
    assert.match(r.out, /^\[relay\] cleared a STALE sync lock \(no pid recorded\)\nTOOK \d+$/);

    rmSync(sync, { recursive: true, force: true });
    aged();
    assert.match(bash(lane).out, /^TOOK \d+$/);
    assert.match(readFileSync(log, 'utf8'), /\[loop-runner\] \d\d:\d\d:\d\d cleared a STALE sync lock \(no pid recorded\)/);

    // Just made, no pid written yet: its maker may be about to write one.
    rmSync(sync, { recursive: true, force: true });
    mkdirSync(sync);
    assert.equal(bash(relay).out, 'WAITED');
    assert.equal(bash(lane).out, 'WAITED');
    assert.ok(existsSync(sync) && !existsSync(join(sync, 'pid')), 'the fresh folder was left alone');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Two relay passes that both judge the same stale lock before either takes it
 * over: a barrier wraps take_over_stale_lock so both have judged it first.
 */
for (const takers of [2, 3]) test(`${takers} takers racing for one stale lock: exactly one runs, the others do not start`, async () => {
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
      const both = Promise.all(Array.from({ length: takers }, run));
      try {
        for (let i = 0; readdirSync(dir).filter((f) => f.startsWith('judged.')).length < takers; i++) {
          assert.ok(i < 200, 'both takers should judge the lock stale');
          await new Promise((r) => setTimeout(r, 25));
        }
      } finally {
        writeFileSync(barrier, ''); // never leave a taker waiting
      }
      const results = await both;
      const ran = results.filter((r) => /RAN \d+/.test(r.out));
      assert.equal(ran.length, 1, `round ${round}: exactly one ran:\n${results.map((r) => r.out).join('\n---\n')}`);
      for (const lost of results.filter((r) => !/RAN/.test(r.out))) {
      assert.equal(lost.code, 0);
      assert.match(lost.out, /another relay pass is starting or taking over the lock \(.*; it looked stale: pid 999999, no such process\)\. Not starting a second\./);
      assert.doesNotMatch(lost.out, /STALE lock/, 'the loser never says it cleared anything');
      }
      assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), ran[0].out.match(/RAN (\d+)/)[1], 'the winner holds the lock');
      assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.stale.') || f.endsWith('.takeover')), [], 'nothing is left renamed aside, and the guard is gone');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('claiming a lock that already holds a claim never shows a reader an empty record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp504-'));
  try {
    const lock = join(dir, 'x.lock');
    // The runner claims a lock its takeover has claimed already (SP-504). A slow boot lookup
    // stands in for a busy machine: the old claim emptied `boot` for the whole lookup.
    const claimer = spawn('bash', ['-c', `source "${LOCK_HOLDER}"
mkdir "${lock}"; claim_lock "${lock}"
current_boot() { sleep 0.4; echo slow-boot; }
claim_lock "${lock}"`], { stdio: 'ignore' });
    const done = new Promise((res) => claimer.on('close', res));
    let finished = false;
    done.then(() => { finished = true; });
    let seen = 0;
    while (!finished) {
      for (const name of ['pid', 'boot', 'started']) {
        if (!existsSync(join(lock, name))) continue;
        seen++;
        assert.notEqual(readFileSync(join(lock, name), 'utf8').trim(), '', `${name} was empty while a second claim was written`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(seen > 0);
    assert.equal(readFileSync(join(lock, 'boot'), 'utf8').trim(), 'slow-boot');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a takeover that finds the lock replaced since it was judged leaves it alone and loses', () => {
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

test('a start that makes the lock while a takeover is under way: exactly one of them holds it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  try {
    const lock = join(dir, 'x.lock');
    writeLock(lock, { pid: 999999 });
    // The taker judges it stale; a plain start then finds no lock between the
    // rename and the mkdir (simulated by making it first) and wins with mkdir.
    const r = bash(`lock_holder_live "${lock}" || true
mv() { command mv "$@" && [ "$2" = "${lock}.stale.$$" ] && mkdir "${lock}" && echo 4242 > "${lock}/pid"; }
if take_over_stale_lock "${lock}"; then echo WON; else echo LOST; fi`);
    assert.equal(r.out, 'LOST');
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), '4242', 'the plain start holds it');
    assert.deepEqual(readdirSync(dir), ['x.lock']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a leftover renamed-aside folder of the same pid does not swallow the lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  try {
    const lock = join(dir, 'x.lock');
    writeLock(lock, { pid: 999999 });
    // Left by a process of the same pid before a reboot.
    const r = bash(`mkdir "${lock}.stale.$$"; touch "${lock}.stale.$$/junk"
lock_holder_live "${lock}" || true
if take_over_stale_lock "${lock}"; then echo "WON $$ $(cat "${lock}/pid")"; else echo LOST; fi`);
    const [, me, holder] = r.out.match(/^WON (\d+) (\d+)$/) || [];
    assert.ok(me, r.out);
    assert.equal(holder, me, 'the lock is claimed by the winner');
    assert.deepEqual(readdirSync(dir), ['x.lock'], 'neither the leftover nor the stale lock is left beside it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a takeover guard in use makes a taker lose; one left behind a minute ago is cleared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  try {
    const lock = join(dir, 'x.lock');
    writeLock(lock, { pid: 999999 });
    mkdirSync(`${lock}.takeover`);
    const take = `lock_holder_live "${lock}" || true
if take_over_stale_lock "${lock}"; then echo WON; else echo LOST; fi`;
    assert.equal(bash(take).out, 'LOST', 'another taker is inside the guard');
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), '999999', 'and the lock is untouched');
    // A taker killed inside the guard left it two minutes ago.
    spawnSync('touch', ['-t', '202001010000', `${lock}.takeover`]);
    assert.equal(bash(take).out, 'WON');
    assert.deepEqual(readdirSync(dir), ['x.lock']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a late taker never moves a winner's lock aside, even when a plain start makes the lock meanwhile", () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp456-'));
  try {
    const lock = join(dir, 'x.lock');
    writeLock(lock, { pid: 999999 });
    // Taker B judged the stale lock; taker A then won it and holds it (pid 4242);
    // B's takeover runs late, and a third start's mkdir would land in any gap B opens.
    const r = bash(`lock_holder_live "${lock}" || true
rm -rf "${lock}"; mkdir "${lock}"; echo 4242 > "${lock}/pid"
mv() { command mv "$@"; local s=$?; [ -e "${lock}" ] || { mkdir "${lock}"; echo 5353 > "${lock}/pid"; }; return $s; }
if take_over_stale_lock "${lock}"; then echo WON; else echo LOST; fi`);
    assert.equal(r.out, 'LOST');
    assert.equal(readFileSync(join(lock, 'pid'), 'utf8').trim(), '4242', "the winner's lock is where it was");
    assert.deepEqual(readdirSync(dir), ['x.lock'], 'nothing renamed aside');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
