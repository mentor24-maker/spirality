/**
 * scripts/lib/auditRun.mjs (SP-862): the lock, ending a run and finding a run
 * a restart cut off. The door is an in-memory stand-in, so nothing here
 * reaches a tracker; every card it is handed is also checked by the real
 * `ask` validator.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as R from './auditRun.mjs';
import { parseCard, validateCard } from './operatorCard.mjs';

const require = createRequire(import.meta.url);
const A = require('../../lib/auditReport.js');
const START = Date.parse('2026-12-29T11:50:00Z');
const NOW = START + 125 * 60_000;

function tmp(t) {
  const d = mkdtempSync(join(tmpdir(), 'audit-run-test-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

const info = (over = {}) => ({ pid: 4242, adopted: true, startedAt: START, folder: '/nowhere/demo', slug: 'demo', level: 'standard', ticket: 'DM-7', link: 'http://t.test/t/DM-7', log: '/dev/null', ...over });

const finished = (level = 'standard', n = 2) => A.reportDescription({
  scope: A.scopeLine({ level, project: 'demo', from: 'abc1234', to: 'def4567', date: '2026-12-29', took: 'unknown' }),
  body: ['Bottom line.', ...Array.from({ length: n }, (_, i) => `### ${i + 1}. Fix thing ${i + 1}\nLens: Correctness\n`)].join('\n'),
  findings: n,
});

/** A stand-in door holding one ticket. `body` is what the pass left in its description. */
function fakeDoor(body, { failAsk = false, failDescribe = false, unreadable = false, stuckStatus = false } = {}) {
  const st = { body, status: 'queued', cards: [], calls: [], failAsk };
  const door = (args) => {
    st.calls.push(args[0]);
    const flag = (n) => args[args.indexOf(`--${n}`) + 1];
    if (args[0] === 'get') {
      if (unreadable) return { status: 1, stdout: '', stderr: 'down' };
      return { status: 0, stdout: `id: DM-7\nstatus:   ${st.status}\n---\n${st.body}\n  tracker: 3 request(s) this run\n`, stderr: '' };
    }
    if (args[0] === 'describe') {
      if (failDescribe) return { status: 1, stdout: '', stderr: 'describe failed' };
      st.body = readFileSync(flag('body-file'), 'utf8');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'ask') {
      if (st.failAsk) return { status: 2, stdout: '', stderr: 'refused' };
      const card = readFileSync(flag('body-file'), 'utf8');
      st.cards.push(card);
      if (!stuckStatus) st.status = 'needs your input';
      return { status: 0, stdout: '', stderr: '' };
    }
    return { status: 1, stdout: '', stderr: 'unexpected' };
  };
  return { door, st };
}

const alarms = () => { const said = []; return { alarm: (w) => said.push(w), said }; };

function cardProblems(card) {
  return validateCard(parseCard(card), 'Needs your input');
}

test('a finished report goes to Dane with the findings card and the real length of the run', () => {
  const { door, st } = fakeDoor(finished('standard', 2));
  const { alarm, said } = alarms();
  const r = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 0, usageLimit: false }, alarm, now: NOW });
  assert.equal(r.ok, true, r.say.join('|'));
  assert.equal(r.failed, false);
  assert.equal(st.status, 'needs your input');
  assert.match(st.body.split('\n')[0], /; took 2 hours 5 minutes\.$/);
  assert.equal(A.checkReport(st.body, 'standard').ok, true);
  assert.match(st.cards[0], /File the recommended findings/);
  assert.deepEqual(cardProblems(st.cards[0]), []);
  assert.deepEqual(said, [], 'no alarm for a good run');
});

test('a report with no findings gets a Close card', () => {
  const { door, st } = fakeDoor(finished('light', 0));
  const r = R.endRun({ door, info: info({ level: 'light' }), outcome: { kind: 'exited', code: 0 }, alarm: () => {}, now: NOW });
  assert.equal(r.ok, true, r.say.join('|'));
  assert.match(st.cards[0], /Your move: Close/);
  assert.deepEqual(cardProblems(st.cards[0]), []);
});

const FAIL_CASES = [
  ['a pass that exits non-zero', { kind: 'exited', code: 3, usageLimit: false }, /the Claude pass exited with code 3/],
  ['a run stopped at its time limit', { kind: 'exited', code: 124, usageLimit: false }, /stopped at its 4-hour time limit/],
  ['a run that met a usage limit', { kind: 'exited', code: 1, usageLimit: true }, /met a Claude usage limit/],
  ['a run cut off by a restart', { kind: 'cut-off' }, /cut off before it finished/],
  ['a run that could not be started', { kind: 'not-started', why: 'launchctl submit failed' }, /could not be started: launchctl submit failed/],
];
for (const [name, outcome, reason] of FAIL_CASES) {
  test(`${name}: the first line says so, the ticket goes to Dane with a Close card, the alarm is raised`, () => {
    const { door, st } = fakeDoor(A.runningDescription({ level: 'standard', when: new Date(START) }));
    const { alarm, said } = alarms();
    const r = R.endRun({ door, info: info(), outcome, alarm, now: NOW });
    assert.equal(r.ok, true, r.say.join('|'));
    assert.equal(r.failed, true);
    const first = st.body.split('\n')[0];
    assert.match(first, /^AUDIT FAILED: the standard audit started 2026-12-29 at 4:50 AM MST did not finish: /);
    assert.match(first, reason);
    assert.match(first, /It ran for 2 hours 5 minutes\.$/);
    assert.equal(A.isUnfinished(st.body), true, 'the next audit never takes it for a finished one');
    assert.equal(st.status, 'needs your input');
    assert.match(st.cards[0], /Your move: Close/);
    assert.deepEqual(cardProblems(st.cards[0]), []);
    assert.equal(said.length, 1);
    assert.match(said[0], /audit standard of demo \(DM-7\)/);
  });
}

test('a pass that exits 0 but filed an incomplete report counts as failed, naming the problems', () => {
  const { door, st } = fakeDoor('The pass wrote some notes and no report.');
  const { alarm, said } = alarms();
  const r = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 0 }, alarm, now: NOW });
  assert.equal(r.failed, true);
  assert.match(st.body.split('\n')[0], /filed an incomplete report: the first line is not a "Scope:" line/);
  assert.match(st.body.split('\n')[0], /"Findings: <N>" line is missing/);
  assert.equal(said.length, 1);
});

test('a pass that left the running notice untouched fails, it is never a finished report', () => {
  const { door, st } = fakeDoor(A.runningDescription({ level: 'standard', when: new Date(START) }));
  const r = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 0 }, alarm: () => {}, now: NOW });
  assert.equal(r.failed, true);
  assert.match(st.body.split('\n')[0], /the first line still says the audit is running/);
});

test('a failed write is said, not reported as success, and the lock is kept for a retry', () => {
  const askFails = fakeDoor(finished(), { failAsk: true });
  const r1 = R.endRun({ door: askFails.door, info: info(), outcome: { kind: 'exited', code: 0 }, alarm: () => {}, now: NOW });
  assert.equal(r1.ok, false);
  assert.match(r1.say.join(' '), /refused or failed/);
  const stuck = fakeDoor(finished(), { stuckStatus: true });
  const r2 = R.endRun({ door: stuck.door, info: info(), outcome: { kind: 'exited', code: 0 }, alarm: () => {}, now: NOW });
  assert.equal(r2.ok, false);
  assert.match(r2.say.join(' '), /not Needs your input/);
  const noRead = fakeDoor(finished(), { unreadable: true });
  const r3 = R.endRun({ door: noRead.door, info: info(), outcome: { kind: 'exited', code: 0 }, alarm: () => {}, now: NOW });
  assert.equal(r3.ok, false);
  assert.match(r3.say.join(' '), /could not be read/);
});

test('a failed alarm is said but never hides the ticket being marked', () => {
  const { door, st } = fakeDoor(A.runningDescription({ level: 'standard', when: new Date(START) }));
  const r = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 124 }, alarm: () => { throw new Error('bus down'); }, now: NOW });
  assert.equal(r.ok, true);
  assert.match(r.say.join(' '), /alarm could not be raised \(bus down\)/);
  assert.match(st.body.split('\n')[0], /^AUDIT FAILED/);
});

// ---- the lock ----

test('one lock for every project: a second take is refused, naming the run that holds it', (t) => {
  const dir = tmp(t);
  assert.deepEqual(R.acquire(dir, info()), { ok: true });
  const second = R.acquire(dir, info({ slug: 'other', ticket: 'OT-1' }));
  assert.equal(second.ok, false);
  assert.match(R.heldSentence(second.held), /an audit is already running: standard audit of demo \(DM-7, started/);
  R.release(dir);
  assert.deepEqual(R.acquire(dir, info({ slug: 'other' })), { ok: true });
});

test('a holder is live while its process is, a launch has five minutes to be adopted', () => {
  assert.equal(R.holderLive(info(), { alive: () => true }), true);
  assert.equal(R.holderLive(info(), { alive: () => false }), false);
  assert.equal(R.holderLive(info({ adopted: false, pid: 1 }), { now: START + 60_000, alive: () => false }), true, 'launching');
  assert.equal(R.holderLive(info({ adopted: false, pid: 1 }), { now: START + R.LAUNCH_GRACE_MS + 1, alive: () => false }), false);
  assert.equal(R.holderLive(null), false);
});

test('realAlive is false for a process that does not exist and for one that is not an audit', () => {
  assert.equal(R.realAlive(2 ** 22 - 3), false);
  const other = spawn('sleep', ['5']);
  try { assert.equal(R.realAlive(other.pid), false, 'a live process that is some other program'); } finally { other.kill(); }
});

// ---- the sweep ----

test('sweep ends a run whose process is gone: ticket marked, alarm raised, folder removed, lock freed', (t) => {
  const dir = tmp(t);
  const scratch = join(dir, 'pass-folder');
  mkdirSync(scratch);
  writeFileSync(join(scratch, 'half-a-report'), 'x');
  R.acquire(dir, info({ tmp: scratch, folder: dir }));
  const { door, st } = fakeDoor(A.runningDescription({ level: 'standard', when: new Date(START) }));
  const { alarm, said } = alarms();
  const r = R.sweep({ logDir: dir, door: () => door, alarm, alive: () => false, now: NOW, run: () => ({ status: 0 }) });
  assert.equal(r.found, true);
  assert.equal(r.ok, true, r.say.join('|'));
  assert.match(st.body.split('\n')[0], /^AUDIT FAILED: .*cut off before it finished/);
  assert.equal(said.length, 1);
  assert.equal(existsSync(scratch), false, 'the leftover folder is gone');
  assert.equal(R.readLock(dir), null, 'the lock is freed');
});

test('sweep leaves a live run alone, and does nothing when there is no lock', (t) => {
  const dir = tmp(t);
  assert.deepEqual(R.sweep({ logDir: dir, door: () => assert.fail('no door'), alarm: () => {}, alive: () => false }), { found: false });
  R.acquire(dir, info());
  const r = R.sweep({ logDir: dir, door: () => assert.fail('no door'), alarm: () => {}, alive: () => true, now: NOW });
  assert.deepEqual(r, { found: false });
  assert.notEqual(R.readLock(dir), null);
});

test('sweep keeps the lock when the ticket could not be marked, so the next pass tries again', (t) => {
  const dir = tmp(t);
  R.acquire(dir, info());
  const { door } = fakeDoor('x', { unreadable: true });
  const r = R.sweep({ logDir: dir, door: () => door, alarm: () => {}, alive: () => false, now: NOW, run: () => ({ status: 0 }) });
  assert.equal(r.ok, false);
  assert.notEqual(R.readLock(dir), null);
});

test('the command line: adopt records the process, sweep with no lock prints nothing', (t) => {
  const dir = tmp(t);
  const cmd = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('./auditRun.mjs', import.meta.url)), ...a], { encoding: 'utf8', env: { ...process.env, AUDIT_LOG_DIR: dir } });
  assert.equal(cmd('adopt', '--pid', '123').status, 1, 'no lock held');
  R.acquire(dir, info({ adopted: false, pid: 1 }));
  assert.equal(cmd('adopt', '--pid', '123').status, 0);
  assert.deepEqual([R.readLock(dir).pid, R.readLock(dir).adopted], [123, true]);
  assert.equal(cmd('adopt').status, 2);
  R.release(dir);
  const s = cmd('sweep');
  assert.equal(s.status, 0);
  assert.equal(s.stdout, '');
});

test('a good report left on the ticket by a run swept as cut off is handed over, not wiped', (t) => {
  const { door, st } = fakeDoor(finished('standard', 2));
  const dir = tmp(t);
  R.acquire(dir, info({ pid: 999999 }));
  const al = alarms();
  const r = R.sweep({ logDir: dir, door: () => door, alarm: al.alarm, alive: () => false, now: NOW, run: () => ({}) });
  assert.equal(r.ok, true);
  assert.match(st.body.split('\n')[0], /^Scope:/);
  assert.equal(st.status, 'needs your input');
  assert.equal(al.said.length, 0);
  assert.equal(R.readLock(dir), null);
  assert.deepEqual(cardProblems(st.cards[0]), []);
});

test('a report that fails only the shape check keeps its text below the failure line', () => {
  const bad = finished('standard', 2).replace(/^Findings: 2$/m, 'Findings: 5');
  const { door, st } = fakeDoor(bad);
  const r = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 0, usageLimit: false }, alarm: () => {}, now: NOW });
  assert.equal(r.failed, true);
  const lines = st.body.split('\n');
  assert.match(lines[0], /^AUDIT FAILED: .*incomplete report/);
  assert.ok(st.body.includes('### 2. Fix thing 2'), 'the report text is kept');
  assert.ok(st.body.includes('Fix thing 1'));
});

test('a lock whose ticket was never filed is cleared by the next sweep', (t) => {
  const { door } = fakeDoor('x', { unreadable: true });
  const dir = tmp(t);
  R.acquire(dir, info({ pid: 999999, adopted: false, startedAt: START, ticket: 'not yet filed', link: '' }));
  const r = R.sweep({ logDir: dir, door: () => door, alarm: () => {}, alive: () => false, now: NOW, run: () => ({}) });
  assert.equal(r.found, true);
  assert.equal(r.ok, true);
  assert.match(r.say[0], /filed no ticket/);
  assert.equal(R.readLock(dir), null);
});

test('the longest reason the report check can give still makes a card the ask validator accepts', () => {
  const none = 'Bottom line only.';
  const reason = `it filed an incomplete report: ${A.checkReport(none, 'standard').problems.join('; ')}; ${'a code fence is never closed, so findings after it cannot be read; '.repeat(2)}and more`;
  assert.ok(reason.split(/\s+/).length > 60, 'the reason under test is long');
  const card = A.failureCard({ level: 'standard', project: 'a-project', reason, link: 'http://mac-mini.local:4180/t/SP-123' });
  assert.deepEqual(cardProblems(card), []);
  const worst = A.checkReport('AUDIT RUNNING: x\nnothing', 'standard');
  assert.ok(worst.problems.length >= 4);
  assert.deepEqual(cardProblems(A.failureCard({ level: 'deep', project: 'a-project-with-a-long-name', reason: worst.problems.join('; '), link: 'http://mac-mini.local:4180/t/SP-1234' })), []);
});

test('a report with a --- rule inside it is kept whole when the run ends', () => {
  const body = finished('standard', 2).replace('### 1. Fix thing 1', '---\n\n### 1. Fix thing 1').replace('### 2. Fix thing 2', '---\n### 2. Fix thing 2\nafter the rule');
  assert.equal(R.bodyOf(`id: DM-7\nstatus: queued\n---\n${body}\n  tracker: 3 request(s) this run\n`).trim(), body.trim());
  const { door, st } = fakeDoor(body);
  const r = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 0, usageLimit: false }, alarm: () => {}, now: NOW });
  assert.equal(r.failed, false, r.say.join('\n'));
  assert.ok(st.body.includes('after the rule'), 'the text after the rule is still there');
  assert.ok(st.body.includes('### 2. Fix thing 2'));
  assert.equal(st.status, 'needs your input');
});

test('a retry after a failed card leaves the kept report and the first line alone', (t) => {
  const bad = finished('standard', 2).replace(/^Findings: 2$/m, 'Findings: 5');
  const { door, st } = fakeDoor(bad, { failAsk: true });
  const dir = tmp(t);
  R.acquire(dir, info({ pid: 999999 }));
  const first = R.endRun({ door, info: info(), outcome: { kind: 'exited', code: 0, usageLimit: false }, alarm: () => {}, now: NOW });
  assert.equal(first.ok, false);
  const kept = st.body;
  assert.match(kept.split('\n')[0], /^AUDIT FAILED: .*incomplete report/);
  st.failAsk = false;
  const r = R.sweep({ logDir: dir, door: () => door, alarm: () => {}, alive: () => false, now: NOW, run: () => ({}) });
  assert.equal(r.ok, true, r.say.join('\n'));
  assert.equal(st.body, kept, 'the description was not rewritten');
  assert.ok(st.body.includes('### 2. Fix thing 2'));
  assert.equal(st.status, 'needs your input');
  assert.match(st.cards[0], /incomplete report/, 'the card gives the real reason, not "cut off"');
  assert.equal(R.readLock(dir), null);
});

test('a ticket already handed over frees the lock, and a clean-up that throws never keeps it', (t) => {
  const { door, st } = fakeDoor(finished('standard', 2), { stuckStatus: true });
  // The card was posted but its read-back failed: the ticket is in Needs your input, a second card is refused.
  st.status = 'needs your input';
  const dir = tmp(t);
  const folder = tmp(t);
  R.acquire(dir, info({ pid: 999999, folder }));
  const r = R.sweep({ logDir: dir, door: () => door, alarm: () => {}, alive: () => false, now: NOW, run: () => { throw new Error('EACCES: cannot delete'); } });
  assert.equal(r.ok, true, r.say.join('\n'));
  assert.equal(st.cards.length, 0, 'no second card');
  assert.equal(R.readLock(dir), null, 'the lock is free');
  assert.ok(r.say.some((l) => /could not be cleaned up .*EACCES/.test(l)));
  // Closed counts as handed over too.
  st.status = 'closed';
  R.acquire(dir, info({ pid: 999999 }));
  assert.equal(R.sweep({ logDir: dir, door: () => door, alarm: () => {}, alive: () => false, now: NOW, run: () => ({}) }).ok, true);
  assert.equal(R.readLock(dir), null);
});

test('a lock with no record yet is left alone for a minute, then cleared; records are written whole', (t) => {
  const dir = tmp(t);
  mkdirSync(R.lockPath(dir));
  const now = Date.now();
  assert.deepEqual(R.sweep({ logDir: dir, door: () => assert.fail('no door'), alarm: () => {}, alive: () => false, now }), { found: false });
  const later = R.sweep({ logDir: dir, door: () => assert.fail('no door'), alarm: () => {}, alive: () => false, now: now + R.EMPTY_LOCK_GRACE_MS + 5000 });
  assert.equal(later.found, true);
  assert.equal(existsSync(R.lockPath(dir)), false);
  R.acquire(dir, info());
  R.update(dir, { adopted: false });
  assert.equal(R.readLock(dir).adopted, false);
  assert.deepEqual(require('node:fs').readdirSync(R.lockPath(dir)), ['info.json'], 'no temporary file is left behind');
});

// ---- the third send-back (SP-862) ----

test('a good report is handed over even when the pass ended badly after writing it', () => {
  for (const outcome of [{ kind: 'exited', code: 124 }, { kind: 'exited', code: 1, usageLimit: false }, { kind: 'exited', code: 1, usageLimit: true }]) {
    const { door, st } = fakeDoor(finished());
    const a = alarms();
    const r = R.endRun({ door, info: info(), outcome, alarm: a.alarm, now: NOW });
    assert.equal(r.ok, true);
    assert.equal(r.failed, false, JSON.stringify(outcome));
    assert.deepEqual(a.said, []);
    assert.equal(st.status, 'needs your input');
    assert.doesNotMatch(st.body.split('\n')[0], /^AUDIT FAILED/);
  }
});

test('a run that never started is failed even if the ticket text looks like a report', () => {
  const { door, st } = fakeDoor(finished());
  const r = R.endRun({ door, info: info(), outcome: { kind: 'not-started', why: 'no release' }, alarm: () => {}, now: NOW });
  assert.equal(r.failed, true);
  assert.match(st.body.split('\n')[0], /^AUDIT FAILED/);
});

test('freeing the lock removes only the lock that was read, never a newer audit\'s', (t) => {
  const dir = tmp(t);
  const old = info();
  R.acquire(dir, old);
  assert.equal(R.releaseIf(dir, old), true);
  assert.equal(existsSync(R.lockPath(dir)), false);
  R.acquire(dir, old);
  R.release(dir);
  const newer = info({ ticket: 'DM-9', startedAt: START + 60_000 });
  R.acquire(dir, newer);
  assert.equal(R.releaseIf(dir, old), false);
  assert.equal(R.readLock(dir).ticket, 'DM-9');
});

test('a sweep that spends time on the tracker leaves a newer audit\'s lock in place', (t) => {
  const dir = tmp(t);
  R.acquire(dir, info({ adopted: true }));
  const newer = info({ ticket: 'DM-9', startedAt: NOW });
  const { door: inner } = fakeDoor(finished());
  // While the sweep is on the tracker, a new audit takes the lock.
  const door = () => (args) => {
    if (args[0] === 'ask') { R.release(dir); R.acquire(dir, newer); }
    return inner(args);
  };
  const r = R.sweep({ logDir: dir, door, alarm: () => {}, alive: () => false, now: NOW, run: () => ({}) });
  assert.equal(r.found, true);
  assert.equal(R.readLock(dir).ticket, 'DM-9');
  assert.match(r.say.join(' '), /newer audit holds the lock/);
});

test('a ticket that can never be read keeps the lock for a while, then the lock is given up with an alarm', (t) => {
  const dir = tmp(t);
  R.acquire(dir, info({ adopted: true }));
  const { door: dead } = fakeDoor(finished(), { unreadable: true });
  const a = alarms();
  const sweepAt = (now) => R.sweep({ logDir: dir, door: () => dead, alarm: a.alarm, alive: () => false, now, run: () => ({}) });
  const early = sweepAt(START + 3 * 3600_000);
  assert.equal(early.ok, false);
  assert.equal(existsSync(R.lockPath(dir)), true);
  assert.deepEqual(a.said, []);
  const late = sweepAt(START + R.GIVE_UP_AFTER_MS + 60_000);
  assert.equal(late.found, true);
  assert.equal(existsSync(R.lockPath(dir)), false);
  assert.equal(a.said.length, 1);
  assert.match(a.said[0], /DM-7.*given up/);
  assert.match(late.say.join(' '), /GAVE UP/);
});

test('the log folder as the manifest writes it, with a ~, becomes a real path', async () => {
  const keep = process.env.AUDIT_LOG_DIR;
  process.env.AUDIT_LOG_DIR = '~/some-loop-logs';
  try {
    const dir = await R.logDirOf();
    assert.equal(dir.startsWith('~'), false);
    assert.match(dir, /\/some-loop-logs$/);
  } finally { if (keep === undefined) delete process.env.AUDIT_LOG_DIR; else process.env.AUDIT_LOG_DIR = keep; }
});

test('the alarm carries the project, ticket and reason, and a good run clears the reminder', (t) => {
  const dir = tmp(t);
  const file = join(dir, 'alarms.txt');
  const keep = process.env.AUDIT_TEST_ALARM_FILE;
  process.env.AUDIT_TEST_ALARM_FILE = file;
  try {
    const { door } = fakeDoor(A.runningDescription({ level: 'deep', when: new Date(START) }));
    R.endRun({ door, info: info({ level: 'deep' }), outcome: { kind: 'exited', code: 124 }, alarm: R.realAlarm('/dev/null', '/nowhere/demo'), now: NOW });
  } finally { if (keep === undefined) delete process.env.AUDIT_TEST_ALARM_FILE; else process.env.AUDIT_TEST_ALARM_FILE = keep; }
  assert.match(readFileSync(file, 'utf8'), /audit deep of demo \(DM-7\): it was stopped at its 6-hour time limit/);
  // The reminder file the failed-job report keeps is the one a good run removes.
  const stamp = join(dir, 'demo-watchdogs', 'failed-audit.stamp');
  mkdirSync(join(dir, 'demo-watchdogs'));
  writeFileSync(stamp, '2026-12-29T00:00:00Z\n');
  assert.equal(R.clearFailureReminder({ logDir: dir, slug: 'demo' }), '');
  assert.equal(existsSync(stamp), false);
});
