'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const q = require('./quietTicket.js');

const NOW = Date.parse('2026-12-18T01:00:00.000Z'); // 6:00 PM MST on 12/17
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const seat = (name) => (at) => ({ id: 'c1', at, author: { id: 9, name, kind: 'machine' }, text: 'progress' });
const hand = (at) => ({ id: 'c1', at, author: { id: 9, name: 'reel-spinner hand-run', kind: 'machine' }, text: 'progress' });

function rs14() {
  return { id: 'RS-14', name: 'Switch Reel Spinner over to its own app', status: 'building', statusSince: ago(25), comments: [hand(ago(4.4))] };
}
// The real shape: SC-1000 names RS-14, each later ticket names the one before it.
const eighteen = Array.from({ length: 18 }, (_, i) => ({ id: `SC-${1000 + i}`, waitsOn: [i === 0 ? 'RS-14' : `SC-${999 + i}`] }));

test('RS-14 replay: all three hallmarks, an ALARM naming it, 4.4 hours, hand-run and 18 waiting', () => {
  const waiters = q.countWaiters([...eighteen, { id: 'SP-1', waitsOn: [] }]);
  const { findings } = q.findQuiet({ tickets: [rs14()], waiters, now: NOW });
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].hallmarks, ['quiet', 'hand-run', 'holds-chain']);
  assert.equal(findings[0].waiting, 18);
  const text = q.renderQuietPost(findings[0]);
  assert.match(text, /^ALARM: RS-14 "Switch Reel Spinner over to its own app"/);
  assert.match(text, /4\.4 hours/);
  assert.match(text, /hand-run/);
  assert.match(text, /18 tickets wait on it/);
  assert.match(text, /why-stuck/);
});

test('a comment 30 minutes ago is no finding', () => {
  const t = { ...rs14(), comments: [hand(ago(0.5))] };
  assert.equal(q.findQuiet({ tickets: [t], now: NOW }).findings.length, 0);
});

test('a status change newer than the last comment counts as a word on it', () => {
  const t = { ...rs14(), statusSince: ago(0.2) };
  assert.equal(q.findQuiet({ tickets: [t], now: NOW }).findings.length, 0);
});

test('quiet 3 hours, nobody waiting, a lane holds it: a plain post, not ALARM', () => {
  const t = { id: 'SP-9', name: 'Do a thing', status: 'in review', statusSince: ago(3), comments: [{ at: ago(3), author: { name: 'loop-review', kind: 'machine' } }] };
  const { findings } = q.findQuiet({ tickets: [t], now: NOW });
  assert.deepEqual(findings[0].hallmarks, ['quiet']);
  assert.equal(findings[0].holder, 'loop-review');
  const text = q.renderQuietPost(findings[0]);
  assert.ok(!text.startsWith('ALARM:'));
  assert.match(text, /nothing waits on it/i);
});

test('other statuses are never measured; a ticket with no times cannot be told', () => {
  const queued = { id: 'SP-2', name: 'x', status: 'queued', statusSince: ago(99), comments: [] };
  const bare = { id: 'SP-3', name: 'y', status: 'building', statusSince: null, comments: [] };
  const r = q.findQuiet({ tickets: [queued, bare], now: NOW });
  assert.equal(r.findings.length, 0);
  assert.deepEqual(r.cannotTell.map((c) => c.id), ['SP-3']);
});

test('a human comment does not make the human the holder', () => {
  assert.equal(q.holderOf([{ at: ago(1), author: { name: 'Dane', kind: 'human' } }]), 'cannot tell');
});

test('countWaiters ignores a ticket naming itself', () => {
  assert.equal(q.countWaiters([{ id: 'A-1', waitsOn: ['a-1', 'b-2'] }]).get('a-1'), undefined);
});

test('countWaiters counts one direct waiter and a chain once each, and survives a cycle', () => {
  const direct = q.countWaiters([{ id: 'B-1', waitsOn: ['A-1'] }]);
  assert.equal(direct.get('a-1'), 1);
  const diamond = q.countWaiters([
    { id: 'B-1', waitsOn: ['A-1'] }, { id: 'C-1', waitsOn: ['A-1', 'B-1'] }, { id: 'D-1', waitsOn: ['B-1', 'C-1'] },
  ]);
  assert.equal(diamond.get('a-1'), 3);
  const loop = q.countWaiters([{ id: 'A-1', waitsOn: ['B-1'] }, { id: 'B-1', waitsOn: ['A-1'] }, { id: 'C-1', waitsOn: ['A-1'] }]);
  assert.equal(loop.get('a-1'), 2);
  assert.equal(loop.get('b-1'), 2);
});

test('posted once, again only after 6 hours, one closing line when it moves, one record line', () => {
  const waiters = q.countWaiters(eighteen);
  const f = q.findQuiet({ tickets: [rs14()], waiters, now: NOW }).findings;
  let plan = q.planPosts({ findings: f, record: [], now: NOW });
  assert.equal(plan.posts.length, 1);
  assert.equal(plan.record.length, 1);
  // The caller confirms the post landed.
  plan.posts[0].entry.lastPostedAt = new Date(NOW).toISOString();
  let record = plan.record;

  // 5 hours on: same stall, held back.
  const t5 = NOW + 5 * 3600000;
  const f5 = q.findQuiet({ tickets: [rs14()], waiters, now: t5 }).findings;
  plan = q.planPosts({ findings: f5, record, now: t5 });
  assert.equal(plan.posts.length, 0);
  assert.equal(plan.record.length, 1);

  // 6 hours on: said again.
  const t6 = NOW + 6 * 3600000;
  plan = q.planPosts({ findings: q.findQuiet({ tickets: [rs14()], waiters, now: t6 }).findings, record, now: t6 });
  assert.equal(plan.posts.length, 1);
  assert.equal(plan.record.length, 1);
  plan.posts[0].entry.lastPostedAt = new Date(t6).toISOString();
  record = plan.record;

  // It moves: one closing line, and the record's one line gets its moved-at.
  const t7 = NOW + 7 * 3600000;
  plan = q.planPosts({ findings: [], record, now: t7 });
  assert.equal(plan.posts.length, 0);
  assert.equal(plan.closings.length, 1);
  assert.match(plan.closings[0].text, /RS-14 .* is moving again/);
  plan.closings[0].entry.movedAt = new Date(t7).toISOString();
  record = plan.record;
  assert.equal(record.length, 1);
  assert.equal(record[0].movedAt, new Date(t7).toISOString());
  assert.equal(record[0].cause, '');

  // Closed stalls are not closed again, and a later stall is a new line.
  plan = q.planPosts({ findings: [], record, now: t7 + 1000 });
  assert.equal(plan.closings.length, 0);
  plan = q.planPosts({ findings: q.findQuiet({ tickets: [rs14()], waiters, now: t7 + 3600000 * 9 }).findings, record, now: t7 + 3600000 * 9 });
  assert.equal(plan.record.length, 2);
});

test('a stall never announced closes silently', () => {
  const rec = [{ ticket: 'SP-1', name: 'n', status: 'building', quietSince: ago(3), lastPostedAt: null, movedAt: null }];
  const plan = q.planPosts({ findings: [], record: rec, now: NOW });
  assert.equal(plan.closings.length, 1);
  assert.equal(plan.closings[0].text, null);
});

test('record round trip skips a torn line', () => {
  const rec = [{ ticket: 'SP-1', cause: '' }];
  const text = q.serializeRecord(rec) + '{"ticket": \n';
  assert.deepEqual(q.parseRecord(text), rec);
});

test('the threshold is the pulse\'s Building number', () => {
  assert.equal(q.QUIET_AFTER_HOURS, require('./pulse.js').STAGE_THRESHOLDS.building.hours);
});

test('Spirality\'s bare hand-run seat is hand-run; a project lane seat is not', () => {
  const t = (name) => ({ id: 'SP-9', name: 'x', status: 'building', statusSince: ago(25), comments: [seat(name)(ago(4))] });
  const run = (name) => q.findQuiet({ tickets: [t(name)], waiters: new Map(), now: NOW }).findings[0].hallmarks;
  assert.deepEqual(run('hand-run'), ['quiet', 'hand-run']);
  assert.deepEqual(run('starcaster loop-build'), ['quiet']);
});

test('hoursFromSettings: the page value, or the default with a note, never silence (SP-632)', () => {
  assert.deepEqual(q.hoursFromSettings({ ok: true, text: 'wip-cap=5\nquiet.hours=6\n' }), { hours: 6, note: '' });
  assert.equal(q.hoursFromSettings({ ok: true, text: 'quiet.hours=2\n' }).hours, 2);
  const failed = q.hoursFromSettings({ ok: false, why: 'HTTP 502' });
  assert.equal(failed.hours, q.QUIET_AFTER_HOURS);
  assert.match(failed.note, /could not read the Settings page \(HTTP 502\), using the default of 2 hours/);
  for (const text of ['wip-cap=5\n', 'quiet.hours=0\n', 'quiet.hours=49\n', 'quiet.hours=abc\n']) {
    const r = q.hoursFromSettings({ ok: true, text });
    assert.equal(r.hours, 2, text);
    assert.match(r.note, /no usable quiet\.hours/);
  }
});

test('with quiet.hours at 6, 3 hours quiet is not found and 7 is (SP-632)', () => {
  const t = (h) => ({ id: 'X-1', name: 'n', status: 'building', statusSince: new Date(NOW - h * 3600000).toISOString(), comments: [] });
  assert.equal(q.findQuiet({ tickets: [t(3)], now: NOW, thresholdHours: 6 }).findings.length, 0);
  assert.equal(q.findQuiet({ tickets: [t(7)], now: NOW, thresholdHours: 6 }).findings.length, 1);
});
