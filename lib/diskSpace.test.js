'use strict';

/**
 * The disk-space decisions (lib/diskSpace.js, SP-447), driven with no disk,
 * no network and no clock of its own. Each test is written against a way the
 * watch could fail quietly: an unreadable disk reported as fine, a warning
 * repeated on every relay wake, or a warning that is never closed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const ds = require('./diskSpace.js');

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-11-30T21:00:00.000Z');
const GB = ds.GB;
const reading = (freeGb, totalGb = 228) => ({ ok: true, freeBytes: freeGb * GB, totalBytes: totalGb * GB });
const LIMITS = { warnGb: 20, alarmGb: 5, from: 'the Settings page', problem: null };
const SETTINGS = (warn = '20', alarm = '5') => ({ ok: true, text: `wake.relay=600\npaused=off\ndisk.warn-gb=${warn}\ndisk.alarm-gb=${alarm}\n` });

test('ok, low and critical follow the two limits; an unreadable disk is unknown, never ok', () => {
  assert.equal(ds.diskLevel(reading(25), LIMITS), 'ok');
  assert.equal(ds.diskLevel(reading(20), LIMITS), 'ok', 'exactly at the warning limit is not below it');
  assert.equal(ds.diskLevel(reading(6.4), LIMITS), 'low');
  assert.equal(ds.diskLevel(reading(4.9), LIMITS), 'critical');
  assert.equal(ds.diskLevel({ ok: false, why: 'EACCES' }, LIMITS), 'unknown');
  assert.equal(ds.diskLevel(null, LIMITS), 'unknown');
  assert.equal(ds.diskLevel({ ok: true, freeBytes: NaN, totalBytes: 1 }, LIMITS), 'unknown');
  assert.equal(ds.diskLevel({ ok: true, freeBytes: 2, totalBytes: 1 }, LIMITS), 'unknown', 'more free than total cannot be right');
  assert.equal(ds.diskLevel({ ok: true, freeBytes: 0, totalBytes: 0 }, LIMITS), 'unknown');
});

test('the disk: line gives free, total and the limits in GB, and says LOW or ALARM', () => {
  assert.equal(ds.diskLine(reading(6.4), LIMITS), 'disk: 6.4 GB free of 228 GB, warning below 20 GB, alarm below 5 GB: LOW');
  assert.equal(ds.diskLine(reading(3), LIMITS), 'disk: 3.0 GB free of 228 GB, warning below 20 GB, alarm below 5 GB: ALARM');
  assert.equal(ds.diskLine(reading(150), LIMITS), 'disk: 150 GB free of 228 GB, warning below 20 GB, alarm below 5 GB: ok');
});

test('a failed read says "cannot tell" with the reason, never fine', () => {
  const line = ds.diskLine({ ok: false, why: 'ENOENT: no such folder' }, LIMITS);
  assert.equal(line, 'disk: cannot tell (ENOENT: no such folder)');
  assert.doesNotMatch(line, /\bok\b|fine/);
});

test('limits come from the Settings page; anything unusable falls back to the defaults and says why', () => {
  assert.deepEqual(ds.limitsFrom(SETTINGS('30', '8')), { warnGb: 30, alarmGb: 8, from: 'the Settings page', problem: null });
  const failed = ds.limitsFrom({ ok: false, why: 'the settings read exited 1' });
  assert.equal(failed.warnGb, 20);
  assert.equal(failed.alarmGb, 5);
  assert.equal(failed.from, 'the defaults');
  assert.match(failed.problem, /could not be read \(the settings read exited 1\)/);
  assert.match(ds.limitsFrom({ ok: true, text: 'wake.relay=600' }).problem, /no disk\.warn-gb line/);
  assert.match(ds.limitsFrom(SETTINGS('lots', '5')).problem, /disk\.warn-gb=lots, not a whole number/);
  assert.match(ds.limitsFrom(SETTINGS('20', '0')).problem, /disk\.alarm-gb=0/);
  assert.match(ds.limitsFrom(SETTINGS('5', '5')).problem, /alarm limit \(5 GB\) is not below its warning limit/);
  const line = ds.diskLine(reading(6.4), failed);
  assert.match(line, /: LOW \(limits are the defaults: the Settings page could not be read/);
});

test('low: one warning, then nothing within 6 hours, then again after', () => {
  const first = ds.planDiskPost({ level: 'low', record: ds.readRecord(''), now: NOW });
  assert.equal(first.post, 'low');
  assert.equal(first.next.low, new Date(NOW).toISOString());
  assert.equal(first.next.open, true);
  const soon = ds.planDiskPost({ level: 'low', record: first.next, now: NOW + 5.9 * HOUR });
  assert.equal(soon.post, null);
  assert.match(soon.why, /already said/);
  assert.equal(ds.planDiskPost({ level: 'low', record: first.next, now: NOW + 6 * HOUR }).post, 'low');
});

test('critical: an ALARM even when a low warning was just said, held for 6 hours at that level', () => {
  const low = ds.planDiskPost({ level: 'low', record: null, now: NOW });
  const crit = ds.planDiskPost({ level: 'critical', record: low.next, now: NOW + HOUR });
  assert.equal(crit.post, 'critical');
  assert.equal(ds.planDiskPost({ level: 'critical', record: crit.next, now: NOW + 2 * HOUR }).post, null);
  // Back up to low within 6 hours of the low warning: already said.
  assert.equal(ds.planDiskPost({ level: 'low', record: crit.next, now: NOW + 3 * HOUR }).post, null);
  const post = ds.renderLevelPost({ level: 'critical', reading: reading(3), limits: LIMITS, host: 'example-host', where: '/tmp/logs' });
  assert.match(post, /^ALARM: the disk on example-host is nearly full: 3\.0 GB free of 228 GB, below the alarm limit of 5 GB\./);
  const warn = ds.renderLevelPost({ level: 'low', reading: reading(6.4), limits: LIMITS, host: 'example-host', where: '/tmp/logs' });
  assert.doesNotMatch(warn, /^ALARM/, 'a warning is not texted');
  assert.match(warn, /6\.4 GB free of 228 GB\*\*, below the warning limit of 20 GB/);
  assert.match(warn, /at most once every 6 hours/);
});

test('recovery: one closing line once space is back above the warning limit, then nothing', () => {
  const low = ds.planDiskPost({ level: 'low', record: null, now: NOW });
  const back = ds.planDiskPost({ level: 'ok', record: low.next, now: NOW + HOUR });
  assert.equal(back.post, 'recovered');
  assert.equal(back.next.open, false);
  assert.equal(back.next.low, low.next.low, 'the time is kept, so a disk hovering at the limit is not said every wake');
  assert.equal(ds.planDiskPost({ level: 'ok', record: back.next, now: NOW + 2 * HOUR }).post, null);
  assert.equal(ds.planDiskPost({ level: 'low', record: back.next, now: NOW + 2 * HOUR }).post, null, 'low again within 6 hours: held');
  assert.equal(ds.planDiskPost({ level: 'ok', record: null, now: NOW }).post, null, 'never warned: no closing line');
  assert.match(ds.renderRecoveredPost({ reading: reading(25), limits: LIMITS, host: 'example-host' }), /back above the warning limit:\*\* 25\.0 GB free of 228 GB \(warning below 20 GB\)/);
});

test('unreadable: nothing posted and the record is left as it was', () => {
  const low = ds.planDiskPost({ level: 'low', record: null, now: NOW });
  const unknown = ds.planDiskPost({ level: 'unknown', record: low.next, now: NOW + HOUR });
  assert.equal(unknown.post, null);
  assert.deepEqual(unknown.next, low.next);
});

test('a record that cannot be read starts empty, so a warning is said rather than silenced', () => {
  assert.deepEqual(ds.readRecord('not json'), { low: null, critical: null, open: false });
  assert.deepEqual(ds.readRecord('{"low":"yesterday","open":true}'), { low: null, critical: null, open: true });
  assert.equal(ds.planDiskPost({ level: 'low', record: ds.readRecord('garbage'), now: NOW }).post, 'low');
});

test('nothing project-specific is written in the module (CLAUDE.md rule 2)', () => {
  const src = require('node:fs').readFileSync(require.resolve('./diskSpace.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\*|\/\*\*|\/\/)/.test(l)).join('\n');
  assert.doesNotMatch(code, /spirality|starcaster|wavecenter|mac-mini|loop-logs/i);
});
