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
  assert.deepEqual(ds.readRecord('not json'), { low: null, critical: null, stopping: null, criticalFreeBytes: null, open: false });
  assert.deepEqual(ds.readRecord('{"low":"yesterday","open":true}'), { low: null, critical: null, stopping: null, criticalFreeBytes: null, open: true });
  assert.equal(ds.readRecord('{"criticalFreeBytes":-4}').criticalFreeBytes, null, 'a negative byte count cannot be right');
  assert.equal(ds.planDiskPost({ level: 'low', record: ds.readRecord('garbage'), now: NOW }).post, 'low');
});

// ---- A disk still filling after the first ALARM (SP-475) ----

const MIN = 60 * 1000;
/** One reading through the module, as the heartbeat does it, keeping the record only when a post landed. */
function wake(freeGb, record, now, limits = LIMITS) {
  const r = reading(freeGb);
  const level = ds.diskLevel(r, limits);
  const plan = ds.planDiskPost({ level, record, now, freeBytes: r.freeBytes });
  return { level, plan, record: plan.post ? plan.next : record };
}

test('the 2026-12-01 replay: ALARM at 4.2, again at 1.4 (half of 4.2 or less), about-to-stop at 0.3; nothing at 3.3 or 2.5', () => {
  let record = ds.readRecord('');
  const said = [];
  [4.2, 3.3, 2.5, 1.4, 0.3].forEach((gb, i) => {
    const w = wake(gb, record, NOW + i * HOUR);
    record = w.record;
    said.push([gb, w.plan.post]);
  });
  assert.deepEqual(said, [[4.2, 'critical'], [3.3, null], [2.5, null], [1.4, 'critical'], [0.3, 'stopping']]);
  assert.equal(record.criticalFreeBytes, 0.3 * GB);
});

test('critical: steady or shrinking by less than half says nothing inside 6 hours, and the held line names the next trigger', () => {
  let { record } = wake(4.2, ds.readRecord(''), NOW);
  for (const [i, gb] of [4.2, 4.0, 3.0, 2.2].entries()) {
    const w = wake(gb, record, NOW + (i + 1) * 30 * MIN);
    assert.equal(w.plan.post, null, `${gb} GB`);
    record = w.record;
  }
  assert.match(wake(2.2, record, NOW + 3 * HOUR).plan.why, /not again until 6 hours after that, or below 2\.1 GB$/);
  assert.equal(wake(4.0, record, NOW + 6 * HOUR).plan.post, 'critical', 'the 6-hour rule still repeats it');
  const halved = wake(2.1, record, NOW + 3 * HOUR);
  assert.equal(halved.plan.post, 'critical', 'exactly half: said');
  assert.match(halved.plan.why, /halved since the last ALARM \(4\.2 GB then, 2\.1 GB now\)/);
});

test('stopping: said at once, even a minute after a critical ALARM, then at most every 6 hours', () => {
  const crit = wake(3, ds.readRecord(''), NOW);
  assert.equal(crit.plan.post, 'critical');
  const stop = wake(0.9, crit.record, NOW + MIN);
  assert.equal(stop.level, 'stopping');
  assert.equal(stop.plan.post, 'stopping');
  assert.equal(wake(0.5, stop.record, NOW + 2 * HOUR).plan.post, null, 'staying there: held');
  assert.equal(wake(0.5, stop.record, NOW + MIN + 6 * HOUR).plan.post, 'stopping', 'six hours on: said again');
  assert.equal(wake(1.2, stop.record, NOW + HOUR).plan.post, null, 'back above 1 GB but still critical, measured from the about-to-stop ALARM: held');
  assert.equal(ds.diskLine(reading(0.3), LIMITS), 'disk: 0.3 GB free of 228 GB, warning below 20 GB, alarm below 5 GB: ALARM, about to stop');
  const post = ds.renderLevelPost({ level: 'stopping', reading: reading(0.3), limits: LIMITS, host: 'example-host', where: '/tmp/logs' });
  assert.match(post, /^ALARM: the disk on example-host is about to fill: 0\.3 GB free of 228 GB, under 1 GB\./);
  assert.match(post, /the tracker and every lane stop within minutes/);
  const critPost = ds.renderLevelPost({ level: 'critical', reading: reading(3), limits: LIMITS, host: 'example-host', where: '/tmp/logs' });
  assert.match(critPost, /and again whenever free space has halved since the last ALARM/);
});

test('a record kept before SP-475 reads, follows the 6-hour rule, then keeps the free space from its next ALARM', () => {
  const old = ds.readRecord(JSON.stringify({ low: null, critical: new Date(NOW).toISOString(), open: true }));
  assert.equal(old.criticalFreeBytes, null);
  assert.equal(old.stopping, null);
  const held = wake(1.2, old, NOW + HOUR);
  assert.equal(held.plan.post, null, 'no free space on record: the 6-hour rule as before');
  assert.match(held.plan.why, /not again until 6 hours after that$/);
  const later = wake(3, old, NOW + 6 * HOUR);
  assert.equal(later.plan.post, 'critical');
  assert.equal(later.record.criticalFreeBytes, 3 * GB);
  assert.equal(wake(1.5, later.record, NOW + 7 * HOUR).plan.post, 'critical', 'from then on, halving says it again');
});

test('a post that does not land changes no record; an unknown reading posts nothing', () => {
  const crit = wake(4.2, ds.readRecord(''), NOW);
  const unknown = ds.planDiskPost({ level: 'unknown', record: crit.record, now: NOW + HOUR, freeBytes: NaN });
  assert.equal(unknown.post, null);
  assert.deepEqual(unknown.next, crit.record);
  const plan = ds.planDiskPost({ level: 'critical', record: crit.record, now: NOW + HOUR, freeBytes: 1 * GB });
  assert.equal(plan.post, 'critical');
  assert.equal(crit.record.criticalFreeBytes, 4.2 * GB, 'planning leaves the record it was given alone');
});

test('nothing project-specific is written in the module (CLAUDE.md rule 2)', () => {
  const src = require('node:fs').readFileSync(require.resolve('./diskSpace.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\*|\/\*\*|\/\/)/.test(l)).join('\n');
  assert.doesNotMatch(code, /spirality|starcaster|wavecenter|mac-mini|loop-logs/i);
});
