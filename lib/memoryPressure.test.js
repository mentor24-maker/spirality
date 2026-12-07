'use strict';

/**
 * The memory decisions (lib/memoryPressure.js, SP-525), driven with no
 * machine, network or clock of their own. Each test is written against a way
 * the watch could fail quietly: an unreadable memory reported as fine, a
 * warning repeated on every relay wake, or a warning that is never closed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const mp = require('./memoryPressure.js');

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-06T21:00:00.000Z');
const reading = (availablePct, swap = '1.2 GB') => ({ ok: true, availablePct, swap });
const LIMITS = { warnPct: 20, alarmPct: 10, from: 'the Settings page', problem: null };
const SETTINGS = (warn = '20', alarm = '10') => ({ ok: true, text: `wake.relay=600\npaused=off\nmemory.warn-pct=${warn}\nmemory.alarm-pct=${alarm}\n` });

test('ok, low and critical follow the two limits; an unreadable memory is unknown, never ok', () => {
  assert.equal(mp.memoryLevel(reading(34), LIMITS), 'ok');
  assert.equal(mp.memoryLevel(reading(20), LIMITS), 'ok', 'exactly at the warning limit is not below it');
  assert.equal(mp.memoryLevel(reading(15), LIMITS), 'low');
  assert.equal(mp.memoryLevel(reading(10), LIMITS), 'low', 'exactly at the alarm limit is not below it');
  assert.equal(mp.memoryLevel(reading(9), LIMITS), 'critical');
  assert.equal(mp.memoryLevel({ ok: false, why: 'ENOENT' }, LIMITS), 'unknown');
  assert.equal(mp.memoryLevel(null, LIMITS), 'unknown');
  assert.equal(mp.memoryLevel(reading(NaN), LIMITS), 'unknown');
  assert.equal(mp.memoryLevel(reading(101), LIMITS), 'unknown');
  assert.equal(mp.memoryLevel(reading(-1), LIMITS), 'unknown');
});

test('parseReading reads the percent and the swap in use; anything else is a failed read', () => {
  assert.deepEqual(mp.parseReading({ levelText: '34\n', swapText: 'total = 3072.00M  used = 1748.38M  free = 1323.62M  (encrypted)' }), { ok: true, availablePct: 34, swap: '1748.38 MB' });
  assert.deepEqual(mp.parseReading({ levelText: '34' }), { ok: true, availablePct: 34, swap: null }, 'swap is context only');
  for (const bad of ['', 'abc', '-3', '3.5', '250', undefined]) assert.equal(mp.parseReading({ levelText: bad }).ok, false, String(bad));
});

test('the memory: line gives the percent, the limits and swap, and says LOW or ALARM', () => {
  assert.equal(mp.memoryLine(reading(34), LIMITS), 'memory: 34% available (warning below 20%, alarm below 10%), swap 1.2 GB used: ok');
  assert.equal(mp.memoryLine(reading(15), LIMITS), 'memory: 15% available (warning below 20%, alarm below 10%), swap 1.2 GB used: LOW');
  assert.equal(mp.memoryLine(reading(4, null), LIMITS), 'memory: 4% available (warning below 20%, alarm below 10%): ALARM');
});

test('a failed read says "cannot tell" with the reason, never fine', () => {
  const line = mp.memoryLine({ ok: false, why: 'sysctl exited 1' }, LIMITS);
  assert.equal(line, 'memory: cannot tell (sysctl exited 1)');
  assert.doesNotMatch(line, /\bok\b|fine/);
});

test('limits come from the Settings page; anything unusable falls back to the defaults and says why', () => {
  assert.deepEqual(mp.limitsFrom(SETTINGS('30', '8')), { warnPct: 30, alarmPct: 8, from: 'the Settings page', problem: null });
  const failed = mp.limitsFrom({ ok: false, why: 'the settings read exited 1' });
  assert.equal(failed.warnPct, 20);
  assert.equal(failed.alarmPct, 10);
  assert.equal(failed.from, 'the defaults');
  assert.match(failed.problem, /could not be read \(the settings read exited 1\)/);
  assert.match(mp.limitsFrom({ ok: true, text: 'wake.relay=600' }).problem, /no memory\.warn-pct line/);
  assert.match(mp.limitsFrom(SETTINGS('lots', '10')).problem, /memory\.warn-pct=lots, not a whole number/);
  assert.match(mp.limitsFrom(SETTINGS('20', '0')).problem, /memory\.alarm-pct=0/);
  assert.match(mp.limitsFrom(SETTINGS('100', '10')).problem, /memory\.warn-pct=100/);
  assert.match(mp.limitsFrom(SETTINGS('10', '10')).problem, /alarm limit \(10%\) is not below its warning limit/);
  assert.match(mp.memoryLine(reading(15), failed), /: LOW \(limits are the defaults: the Settings page could not be read/);
});

test('a warning is said once, not again inside 6 hours, and again after', () => {
  const first = mp.planMemoryPost({ level: 'low', record: mp.readRecord(''), now: NOW });
  assert.equal(first.post, 'low');
  assert.equal(first.next.open, true);
  const soon = mp.planMemoryPost({ level: 'low', record: first.next, now: NOW + 2 * HOUR });
  assert.equal(soon.post, null);
  assert.match(soon.why, /already said at/);
  assert.equal(mp.planMemoryPost({ level: 'low', record: first.next, now: NOW + 6 * HOUR }).post, 'low');
});

test('critical is its own level, said even when a warning was said a minute ago', () => {
  const low = mp.planMemoryPost({ level: 'low', record: mp.readRecord(''), now: NOW });
  const crit = mp.planMemoryPost({ level: 'critical', record: low.next, now: NOW + 60000 });
  assert.equal(crit.post, 'critical');
  assert.equal(mp.planMemoryPost({ level: 'critical', record: crit.next, now: NOW + HOUR }).post, null);
});

test('recovery posts one closing line, once; ok with nothing standing posts nothing', () => {
  const low = mp.planMemoryPost({ level: 'low', record: mp.readRecord(''), now: NOW });
  const back = mp.planMemoryPost({ level: 'ok', record: low.next, now: NOW + HOUR });
  assert.equal(back.post, 'recovered');
  assert.equal(back.next.open, false);
  assert.ok(back.next.low, 'the time is kept, so hovering at the limit is not said every wake');
  assert.equal(mp.planMemoryPost({ level: 'ok', record: back.next, now: NOW + 2 * HOUR }).post, null);
  assert.equal(mp.planMemoryPost({ level: 'low', record: back.next, now: NOW + 2 * HOUR }).post, null, 'hovering: still inside 6 hours');
});

test('unknown posts nothing and changes no record', () => {
  const record = { low: NOW ? new Date(NOW).toISOString() : null, critical: null, open: true };
  const plan = mp.planMemoryPost({ level: 'unknown', record, now: NOW + 7 * HOUR });
  assert.equal(plan.post, null);
  assert.deepEqual(plan.next, record);
});

test('the posts: a warning, an ALARM: first line, and a closing line; none names a project or folder', () => {
  const warn = mp.renderLevelPost({ level: 'low', reading: reading(15), limits: LIMITS, host: 'example-host' });
  assert.match(warn, /^\*\*Memory is low on example-host: 15% available\*\*, below the warning limit of 20%\./);
  const alarm = mp.renderLevelPost({ level: 'critical', reading: reading(4), limits: LIMITS, host: 'example-host' });
  assert.match(alarm, /^ALARM: the memory on example-host is nearly used up: 4% available, below the alarm limit of 10%\./);
  assert.match(alarm, /Swap in use: 1\.2 GB/);
  assert.match(mp.renderRecoveredPost({ reading: reading(40), limits: LIMITS, host: 'example-host' }), /back above the warning limit:\*\* 40% available/);
});

test('a record that cannot be read starts empty', () => {
  assert.deepEqual(mp.readRecord('not json'), { low: null, critical: null, open: false });
  assert.deepEqual(mp.readRecord('{"low":"nope","open":1}'), { low: null, critical: null, open: true });
});
