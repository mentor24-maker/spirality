'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./hangup.js');
const { countWaiters } = require('./quietTicket.js');

const NOW = Date.parse('2026-12-27T20:00:00.000Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const machine = (at, body = 'note', name = 'loop-build') => ({ at, authorKind: 'machine', author: { name, kind: 'machine' }, body });
const human = (at, body = 'go') => ({ at, authorKind: 'human', author: { name: 'Dane', kind: 'human' }, body });
const base = (o = {}) => ({ id: 'SP-1', status: 'building', tags: [], description: '', statusSince: ago(600), queuedSince: ago(900),
  comments: [machine(ago(1))], move: { waiting: false, answerIn: false, mergeStands: false }, pr: null, lane: {}, quietHours: 2, ...o });
const ctxOf = (o = {}) => ({ now: NOW, lookup: () => ({ state: 'open' }), waiters: new Map(), ...o });
const run = (t, c) => h.decide(t, ctxOf(c));

test('rule 1: finished pull request, 19 minutes unmoved is fine, 21 is flagged', () => {
  const pr = (seen) => ({ state: 'MERGED', openedAt: ago(300), finishedSeenAt: ago(seen) });
  assert.equal(run(base({ pr: pr(19), status: 'in review', comments: [machine(ago(100))] })).hangup, null);
  const r = run(base({ pr: pr(21), status: 'in review', comments: [machine(ago(100))] })).hangup;
  assert.equal(r.rule, 'pr-finished');
  assert.match(r.reason, /merged/);
  assert.equal(r.move, 'The review loop');
});
test('rule 1: a pull request from before the last Queued does not count', () => {
  const t = base({ queuedSince: ago(100), pr: { state: 'MERGED', openedAt: ago(300), finishedSeenAt: ago(60) }, comments: [machine(ago(100))] });
  assert.equal(run(t).hangup, null);
});
test('rule 2: PR open 19 minutes in Building is fine, 21 is flagged', () => {
  const mk = (min) => base({ statusSince: ago(100), pr: { state: 'OPEN', openedAt: ago(min) }, comments: [machine(ago(min))] });
  assert.equal(run(mk(19)).hangup, null);
  const r = run(mk(21)).hangup;
  assert.equal(r.rule, 'pr-open-building');
  assert.equal(r.move, 'The build loop');
});
test('rule 2: a PR older than the move to Building is not flagged', () => {
  const t = base({ statusSince: ago(10), pr: { state: 'OPEN', openedAt: ago(60) }, comments: [machine(ago(5))] });
  assert.equal(run(t).hangup, null);
});
test('rule 3: his word 29 minutes old is fine, 31 flagged with the relay reason', () => {
  const mv = { waiting: false, answerIn: true, mergeStands: false };
  const mk = (min, extra = []) => base({ status: 'needs your input', move: mv, comments: [human(ago(min)), ...extra] });
  assert.equal(run(mk(29)).hangup, null);
  const r = run(mk(31, [machine(ago(5), 'could not reach GitHub\nmore', 'relay')])).hangup;
  assert.equal(r.rule, 'word-not-acted');
  assert.match(r.reason, /could not reach GitHub/);
  assert.doesNotMatch(r.reason, /more/);
  assert.equal(r.move, 'The relay');
});
test('rule 4: Waits on a missing ticket or a non-id is flagged; an open ticket is not', () => {
  const q = (desc) => base({ status: 'queued', description: desc, comments: [machine(ago(1))], statusSince: ago(30) });
  assert.equal(run(q('Waits on: SP-9')).hangup, null);
  const missing = run(q('Waits on: SP-9'), { lookup: () => ({ state: 'missing' }) }).hangup;
  assert.equal(missing.rule, 'bad-waits-on');
  assert.equal(missing.move, 'Yours');
  assert.equal(run(q('Waits on: the weather')).hangup.rule, 'bad-waits-on');
});
test('rule 5: free for hand-run only, 119 minutes fine, 121 flagged, counted from the blocker closing', () => {
  const q = (min) => base({ status: 'queued', description: 'Only a hand-run session may build this ticket: x', statusSince: ago(min), queuedSince: ago(min), comments: [] });
  assert.equal(run(q(119)).hangup, null);
  const r = run(q(121)).hangup;
  assert.equal(r.rule, 'hand-run-free');
  assert.equal(r.move, 'A hand-run session');
  const waits = base({ status: 'queued', description: 'Only a hand-run session may build this ticket: x\nWaits on: SP-9', statusSince: ago(600), queuedSince: ago(600), comments: [] });
  assert.equal(run(waits, { lookup: () => ({ state: 'closed', closedAt: ago(60) }) }).hangup, null);
  assert.equal(run(waits, { lookup: () => ({ state: 'closed', closedAt: ago(130) }) }).hangup.rule, 'hand-run-free');
  assert.equal(run(waits, { lookup: () => ({ state: 'open' }) }).hangup, null);
});
test('rule 6: quiet under quiet.hours + 1 is fine, over is flagged', () => {
  const mk = (h2) => base({ statusSince: ago(h2 * 60), comments: [machine(ago(h2 * 60))] });
  assert.equal(run(mk(2.9)).hangup, null);
  const r = run(mk(3.1)).hangup;
  assert.equal(r.rule, 'quiet');
  assert.equal(run(base({ quietHours: 5, statusSince: ago(240), comments: [machine(ago(240))] })).hangup, null);
});
test('never: waiting on Dane, deferred, other statuses', () => {
  const old = { statusSince: ago(900), comments: [machine(ago(900))] };
  assert.equal(run(base({ ...old, move: { waiting: true } })).hangup, null);
  assert.equal(run(base({ ...old, tags: ['Deferred'] })).hangup, null);
  assert.equal(run(base({ ...old, status: 'live' })).hangup, null);
  assert.equal(run(base({ ...old, status: 'requested' })).hangup, null);
});
test('never: a queued ticket waiting its turn on an open ticket', () => {
  const t = base({ status: 'queued', description: 'Waits on: SP-9', statusSince: ago(900), queuedSince: ago(900), comments: [] });
  assert.equal(run(t).hangup, null);
});
test('never: quiet while the lane is paused, unless a hand-run session holds it', () => {
  const old = { statusSince: ago(900), comments: [machine(ago(900))], lane: { paused: true } };
  assert.equal(run(base(old)).hangup, null);
  const hand = base({ statusSince: ago(900), comments: [machine(ago(900), 'x', 'hand-run')], lane: { paused: true } });
  assert.equal(run(hand).hangup.move, 'A hand-run session');
});
test('quiet counts from the lane being switched back on', () => {
  const t = (resumed) => base({ statusSince: ago(900), comments: [machine(ago(900))], lane: { paused: false, resumedAt: ago(resumed) } });
  assert.equal(run(t(60)).hangup, null);
  assert.equal(run(t(200)).hangup.rule, 'quiet');
});
test('a chain: only the stuck ticket is flagged, holding up two', () => {
  const waiters = countWaiters([{ id: 'SP-1', waitsOn: [] }, { id: 'SP-2', waitsOn: ['SP-1'] }, { id: 'SP-3', waitsOn: ['SP-2'] }]);
  const a = run(base({ statusSince: ago(900), comments: [machine(ago(900))] }), { waiters }).hangup;
  assert.equal(a.holdsUp, 2);
  const b = base({ id: 'SP-2', status: 'queued', description: 'Waits on: SP-1', statusSince: ago(900), queuedSince: ago(900), comments: [] });
  assert.equal(run(b, { waiters }).hangup, null);
});
test('an unreadable pull request flags nothing and is counted', () => {
  const r = run(base({ pr: { state: null, openedAt: ago(300) }, comments: [machine(ago(1))], statusSince: ago(100) }));
  assert.equal(r.hangup, null);
  assert.equal(r.cannotTell, true);
});
test('rule 1: a comment is not a move; only the status change restarts the 20 minutes', () => {
  const t = base({ status: 'in review', statusSince: ago(300), pr: { state: 'MERGED', openedAt: ago(400), finishedSeenAt: ago(180) }, comments: [machine(ago(2))] });
  assert.equal(run(t).hangup.rule, 'pr-finished');
  const moved = base({ status: 'in review', statusSince: ago(10), pr: { state: 'MERGED', openedAt: ago(400), finishedSeenAt: ago(180) }, comments: [machine(ago(2))] });
  assert.equal(run(moved).hangup, null);
});
test('an unreadable pull request is still counted when another rule flags the ticket', () => {
  const r = run(base({ pr: { state: null, openedAt: ago(300) }, statusSince: ago(900), comments: [machine(ago(900))] }));
  assert.equal(r.hangup.rule, 'quiet');
  assert.equal(r.cannotTell, true);
});
test('rule 3: only a comment the relay wrote is quoted', () => {
  const mv = { waiting: false, answerIn: true, mergeStands: false };
  const t = base({ status: 'needs your input', move: mv, comments: [human(ago(60)), machine(ago(5), 'Work log line added by the build loop.', 'loop-build')] });
  const r = run(t).hangup;
  assert.equal(r.rule, 'word-not-acted');
  assert.doesNotMatch(r.reason, /relay said|Work log/i);
});
test('never: a queued ticket held for shared files or waiting its turn', () => {
  const t = base({ status: 'queued', description: 'Likely files: a.js', statusSince: ago(30), queuedSince: ago(30), comments: [] });
  assert.equal(run(t).hangup, null);
  const waiting = base({ status: 'queued', description: 'Waits on: SP-9', statusSince: ago(900), queuedSince: ago(900), comments: [] });
  assert.equal(run(waiting, { lookup: () => ({ state: 'open' }) }).hangup, null);
});

// Review round 3 (SP-815).
const mvAnswer = { waiting: false, answerIn: true, mergeStands: false };
test('rule 3: a project relay seat such as "starcaster relay" is quoted too', () => {
  const t = base({ status: 'needs your input', move: mvAnswer, comments: [human(ago(60)), machine(ago(5), 'could not merge: conflict', 'starcaster relay')] });
  assert.match(run(t).hangup.reason, /could not merge: conflict/);
});
test('rule 1 gives his answer its 30 minutes: not flagged at 5 or 25 minutes, rule 3 flags at 35', () => {
  const mk = (min) => base({ status: 'needs your input', move: mvAnswer, statusSince: ago(180), wordAt: ago(min),
    pr: { state: 'CLOSED', openedAt: ago(400), finishedSeenAt: ago(180) }, comments: [machine(ago(100)), human(ago(min))] });
  assert.equal(run(mk(5)).hangup, null);
  assert.equal(run(mk(25)).hangup, null);
  assert.equal(run(mk(35)).hangup.rule, 'word-not-acted');
});
test('rule 3: a ticket held by hand is not blamed on the relay', () => {
  const t = base({ status: 'needs your input', move: mvAnswer, heldByHand: true, wordAt: ago(35), comments: [human(ago(35))] });
  assert.equal(run(t).hangup, null);
});
test('rule 3: counts from his own word, so a teammate\'s later comment does not restart it', () => {
  const mv = { waiting: false, answerIn: false, mergeStands: true };
  const t = base({ status: 'ready to launch', move: mv, wordAt: ago(65), comments: [human(ago(65), 'merge'), human(ago(2), 'any news?')] });
  assert.equal(run(t).hangup.rule, 'word-not-acted');
});
test('a hand-run holder is the move for rules 1, 2 and 6, not the build loop', () => {
  const hand = (at) => machine(at, 'working', 'hand-run');
  const r2 = run(base({ statusSince: ago(100), pr: { state: 'OPEN', openedAt: ago(25) }, comments: [hand(ago(25))] })).hangup;
  assert.equal(r2.rule, 'pr-open-building');
  assert.equal(r2.move, 'A hand-run session');
  const r1 = run(base({ status: 'rework', pr: { state: 'MERGED', openedAt: ago(300), finishedSeenAt: ago(60) }, comments: [hand(ago(100))] })).hangup;
  assert.equal(r1.move, 'A hand-run session');
  const r6 = run(base({ statusSince: ago(900), comments: [hand(ago(900))] })).hangup;
  assert.equal(r6.move, 'A hand-run session');
});

test('holder: a relay note after a hand-run comment does not make the relay the holder', () => {
  const t = base({ statusSince: ago(100), pr: { state: 'OPEN', openedAt: ago(25) },
    comments: [machine(ago(40), 'working', 'hand-run'), machine(ago(25), 'MAIN MOVED: x', 'relay')] });
  assert.equal(run(t).hangup.move, 'A hand-run session');
  const proj = base({ statusSince: ago(100), pr: { state: 'OPEN', openedAt: ago(25) },
    comments: [machine(ago(40), 'working', 'hand-run'), machine(ago(25), 'MAIN MOVED: x', 'starcaster relay')] });
  assert.equal(run(proj).hangup.move, 'A hand-run session');
});
test('holder: in In Review a hand-run session counts only if it spoke after the ticket entered it', () => {
  const t = (handAt) => base({ status: 'in review', statusSince: ago(300), comments: [machine(ago(handAt), 'built', 'hand-run')] });
  const r = run(t(400)).hangup;
  assert.equal(r.rule, 'quiet');
  assert.equal(r.move, 'The review loop');
  assert.equal(run(t(200)).hangup.move, 'A hand-run session');
  // the paused review lane excuses the first, not the second
  assert.equal(run({ ...t(400), lane: { paused: true } }).hangup, null);
  assert.equal(run({ ...t(200), lane: { paused: true } }).hangup.move, 'A hand-run session');
});
test('rule 1: a merge word on a merged pull request is answered by rule 1, not "nothing has acted"', () => {
  const t = base({ status: 'ready to launch', move: { waiting: false, answerIn: false, mergeStands: true }, wordAt: ago(37),
    comments: [human(ago(37), 'merge')], pr: { state: 'MERGED', openedAt: ago(300), finishedSeenAt: ago(25) } });
  const r = run(t).hangup;
  assert.equal(r.rule, 'pr-finished');
  assert.match(r.reason, /merged/);
  // an answer to a card keeps its 30 minutes even with a closed pull request
  const a = base({ status: 'needs your input', move: { waiting: false, answerIn: true, mergeStands: false }, wordAt: ago(25),
    comments: [human(ago(25))], pr: { state: 'CLOSED', openedAt: ago(300), finishedSeenAt: ago(200) } });
  assert.equal(run(a).hangup, null);
});
test('rule 1: skipped while a HELD BY HAND note stands in his statuses', () => {
  const t = base({ status: 'needs your input', heldByHand: true, move: { waiting: false, answerIn: true, mergeStands: false }, wordAt: ago(40),
    comments: [human(ago(40))], pr: { state: 'CLOSED', openedAt: ago(300), finishedSeenAt: ago(40) } });
  assert.equal(run(t).hangup, null);
});
test('rule 5: a hand-run-only ticket held for shared files is not free', () => {
  const t = (fileHeld) => base({ status: 'queued', fileHeld, description: 'Only a hand-run session may build this ticket: x', statusSince: ago(300), queuedSince: ago(300), comments: [] });
  assert.equal(run(t(false)).hangup.rule, 'hand-run-free');
  assert.equal(run(t(true)).hangup, null);
});

// SP-851: a monthly audit card left in Queued after a refused start is the relay's to retry.
test('rule 5: a monthly audit card is never flagged as free for a hand-run session (SP-851)', () => {
  const t = (tags) => base({ status: 'queued', tags, description: 'Only a hand-run session may build this ticket: x', statusSince: ago(300), queuedSince: ago(300), comments: [] });
  assert.equal(run(t([])).hangup.rule, 'hand-run-free');
  assert.equal(run(t(['audit-card'])).hangup, null);
});

// SP-862: a running audit's report ticket is hand-run only too, but its run is allowed its level's time limit.
test('rule 5: a report whose audit is running is not hung up before its level limit (SP-862)', () => {
  const A = require('./auditReport.js');
  const running = (level) => A.runningDescription({ level, when: new Date(NOW - 3600000) });
  const q = (level, min) => base({ status: 'queued', tags: ['audit-report'], description: running(level), statusSince: ago(min), queuedSince: ago(min), comments: [] });
  // An ordinary hand-run ticket is flagged at 2 hours; a standard audit is not (limit 4 hours + 20 minutes to end).
  assert.equal(run(q('standard', 121)).hangup, null);
  assert.equal(run(q('standard', 4 * 60 + 19)).hangup, null);
  assert.equal(run(q('standard', 4 * 60 + 21)).hangup.rule, 'hand-run-free');
  // Light is 1 hour, so it keeps the usual 2-hour grace; deep gets 6 hours.
  assert.equal(run(q('light', 119)).hangup, null);
  assert.equal(run(q('light', 121)).hangup.rule, 'hand-run-free');
  assert.equal(run(q('deep', 5 * 60 + 59)).hangup, null);
  assert.equal(run(q('deep', 6 * 60 + 21)).hangup.rule, 'hand-run-free');
  // A finished report is no longer running, so the usual grace applies again.
  const done = base({ status: 'queued', description: `Scope: level standard; x\n\n${A.HAND_RUN_LINE}\n`, statusSince: ago(121), queuedSince: ago(121), comments: [] });
  assert.equal(run(done).hangup.rule, 'hand-run-free');
});
