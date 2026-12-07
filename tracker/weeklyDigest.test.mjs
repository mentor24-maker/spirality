/**
 * Tests for the weekly digest of outliers (tracker/weeklyDigest.mjs, SP-524):
 * what it names, the quiet-week line, and that the server-side poster posts
 * once a week per project with a bus, never records a post that did not land
 * and retries it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, StoreError } from './store.mjs';
import { dueWeek } from './progressReport.mjs';
import { buildDigest, postDueDigests, lengthOf } from './weeklyDigest.mjs';

const WEEK = { week: '2026-11-30', from: '2026-11-23', to: '2026-11-29' };
const AT = '2026-11-30T16:00:00Z';
const URL = 'http://tracker.test/reporting';
const HOUR = 3600 * 1000;
// Monday Nov 23, 2026, 9:00 AM Mountain.
const T0 = Date.parse('2026-11-23T16:00:00Z');
const iso = (hours) => new Date(T0 + hours * HOUR).toISOString();
const ticket = (n, name = `Task ${n}`) => ({ id: `P-${n}`, number: n, name, status: 'live' });
/** A ticket's events from [hoursAfterMondayNine, status] pairs. */
const history = (steps) => steps.map(([h, to], i) => ({ field: i === 0 ? 'created' : 'status', to, at: iso(h) }));
/** A ticket that sat `h` hours in review, starting at `from`, then went to Ready to Launch. */
const reviewed = (n, from, h, name) => [ticket(n, name), history([[from, 'queued'], [from + 1, 'in review'], [from + 1 + h, 'ready to launch']])];

function digestOf(rows) {
  const tickets = rows.map(([t]) => t);
  const histories = new Map(rows.map(([t, h]) => [t.id, h]));
  return buildDigest({ project: { name: 'Proj' }, ...WEEK, tickets, histories, at: AT, reportingUrl: URL });
}

test('a ticket at 4 times the median in review is named with its stage and time; one at 2 times is not', () => {
  const rows = [
    reviewed(1, 0, 10), reviewed(2, 1, 10), reviewed(3, 2, 10), reviewed(4, 3, 10),
    reviewed(5, 4, 40, 'The slow one'), reviewed(6, 5, 20, 'The middling one'),
  ];
  const d = digestOf(rows);
  assert.equal(d.quiet, false);
  assert.match(d.body, /^# Weekly Digest, Nov 23 to Nov 29, 2026\n/);
  assert.match(d.body, /- P-5 The slow one: In review for 40 hours \(median 10 hours\)/);
  assert.doesNotMatch(d.body, /P-6/);
  assert.match(d.body, new RegExp(`Detail: ${URL}`));
});

test('a ticket still sitting in a stage past the line counts, and says so', () => {
  const rows = [reviewed(1, 0, 10), reviewed(2, 1, 10), reviewed(3, 2, 10),
    [ticket(7, 'Stuck in review'), history([[3, 'queued'], [4, 'in review']])]];
  const d = digestOf(rows);
  // Measured to the end of the week (Nov 30, midnight Mountain), not to AT: ~155 hours, 6.5 days.
  assert.match(d.body, /- P-7 Stuck in review: In review for 6\.5 days, still there at the week's end \(median 10 hours\)/);
});

test('a ticket sent back twice is named with its count, and the send-back rate is shown', () => {
  const rows = [
    reviewed(1, 0, 5), reviewed(2, 1, 5), reviewed(3, 2, 5),
    [ticket(8, 'Sent back twice'), history([[0, 'queued'], [1, 'in review'], [3, 'rework'], [4, 'in review'], [6, 'rework'], [7, 'in review'], [9, 'ready to launch']])],
  ];
  const d = digestOf(rows);
  assert.match(d.body, /## Send-Backs \(2 of 6 reviews sent back\)/);
  assert.match(d.body, /- P-8 Sent back twice: sent back 2 times/);
});

test('a week with nothing unusual is one line and the Reporting link', () => {
  const rows = [reviewed(1, 0, 10), reviewed(2, 1, 10), reviewed(3, 2, 10), reviewed(4, 3, 12)];
  const d = digestOf(rows);
  assert.equal(d.quiet, true);
  const lines = d.body.trim().split('\n').filter((l) => l.trim());
  assert.equal(lines.length, 2, 'the one line and the link');
  assert.match(lines[0], /nothing unusual/);
  assert.equal(lines[1], `Detail: ${URL}`);
  assert.equal(digestOf([]).quiet, true, 'an empty project is quiet too');
});

test('a stage with too few finished stretches has no median, and a short stretch is never named', () => {
  // Two reviews only: no median to compare against.
  assert.equal(digestOf([reviewed(1, 0, 1), reviewed(2, 1, 30)]).quiet, true);
  // Median 1 minute is no yardstick: 20 minutes is under the one-hour floor.
  const tiny = (n, h) => [ticket(n), history([[0, 'queued'], [1, 'in review'], [1 + h, 'live']])];
  assert.equal(digestOf([tiny(1, 1 / 60), tiny(2, 1 / 60), tiny(3, 1 / 60), tiny(4, 20 / 60)]).quiet, true);
});

test('a noticeboard is never counted as work', () => {
  const rows = [reviewed(1, 0, 10), reviewed(2, 1, 10), reviewed(3, 2, 10),
    [{ id: 'P-9', number: 9, name: 'Team chat', status: 'live' }, history([[0, 'in review'], [100, 'live']])]];
  assert.equal(digestOf(rows).quiet, true);
});

test('lengths read in hours, then days', () => {
  assert.equal(lengthOf(20 * 60 * 1000), '20 minutes');
  assert.equal(lengthOf(70 * 60 * 1000), '70 minutes');
  assert.equal(lengthOf(3 * HOUR), '3 hours');
  assert.equal(lengthOf(5 * HOUR), '5 hours');
  assert.equal(lengthOf(84 * HOUR), '3.5 days');
});

test('a sub-hour median reads in minutes, so a 70-minute stretch is not "1 hour (median 1 hour)"', () => {
  const m = (n, mins) => [ticket(n), history([[0, 'queued'], [1, 'in review'], [1 + mins / 60, 'live']])];
  const d = digestOf([m(1, 20), m(2, 20), m(3, 20), m(4, 70, ), m(5, 5 * 60)]);
  assert.match(d.body, /- P-4 Task 4: In review for 70 minutes \(median 20 minutes\)/);
});

test('a digest posted on Wednesday measures only to the end of its week', () => {
  const rows = [reviewed(1, 0, 10), reviewed(2, 1, 10), reviewed(3, 2, 10),
    [ticket(7, 'Stuck since last week'), history([[3, 'queued'], [4, 'in review']])],
    // Starts Tuesday Dec 1 (after the week): never counted, though Wednesday's post is later.
    [ticket(8, 'Started after the week'), history([[24 * 8, 'queued'], [24 * 9, 'in review']])],
    // Sent back once in the week and once the Tuesday after: only the week's count.
    [ticket(9, 'Back again later'), history([[0, 'queued'], [1, 'in review'], [3, 'rework'], [4, 'in review'], [24 * 8, 'rework']])]];
  const tickets = rows.map(([t]) => t);
  const histories = new Map(rows.map(([t, h]) => [t.id, h]));
  const d = buildDigest({ project: { name: 'Proj' }, ...WEEK, tickets, histories, at: '2026-12-02T17:00:00Z', reportingUrl: URL });
  assert.match(d.body, /P-7 Stuck since last week: In review for 6\.5 days/);
  assert.doesNotMatch(d.body, /P-8/);
  assert.doesNotMatch(d.body, /P-9 Back again later: sent back/, 'one send-back inside the week, the second one is next week');
});

test('a stretch that closed after the week ended still counts, measured to the end of the week', () => {
  // In review from hour 4 to hour 159.5 (12:30 AM Monday Nov 30 Mountain): the week ended at hour 159.
  const rows = [reviewed(1, 0, 10), reviewed(2, 1, 10), reviewed(3, 2, 10),
    [ticket(7, 'Moved just after the week'), history([[3, 'queued'], [4, 'in review'], [159.5, 'ready to launch']])]];
  const tickets = rows.map(([t]) => t);
  const histories = new Map(rows.map(([t, h]) => [t.id, h]));
  // An on-time post an hour after midnight, and a late one on Wednesday.
  for (const at of ['2026-11-30T08:00:00Z', '2026-12-02T17:00:00Z']) {
    const d = buildDigest({ project: { name: 'Proj' }, ...WEEK, tickets, histories, at, reportingUrl: URL });
    assert.equal(d.quiet, false, at);
    assert.match(d.body, /- P-7 Moved just after the week: In review for 6\.5 days, still there at the week's end \(median 10 hours\)/, at);
  }
});

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'weekly-digest-'));
  const store = openStore(join(dir, 'tracker.db'));
  try { return fn(store); } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('the poster posts one digest per project with a bus per week, never twice, and none without a bus', () => withStore((store) => {
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  store.createActor({ kind: 'machine', name: 'b relay' });
  store.createActor({ kind: 'machine', name: 'a relay' });
  for (const slug of ['a', 'b']) store.createProject({ slug, name: slug.toUpperCase(), prefix: slug.toUpperCase(), operator: me.id, actor: me.id });
  const chat = store.fileTicket({ project: 'a', actor: me.id, name: 'Team chat', status: 'live' });
  const now = new Date();
  const opts = { now, reportingUrlOf: (slug) => `http://t/${slug}/reporting` };
  assert.deepEqual(postDueDigests(store, opts), { posted: [{ project: 'a', week: dueWeek(now).week }], failed: [] }, 'b has no bus: no digest');
  assert.deepEqual(postDueDigests(store, opts), { posted: [], failed: [] }, 'a restart the same week posts nothing');
  const comments = store.listComments(chat.id);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Weekly Digest/);
  assert.equal(comments[0].authorName ?? store.listActors().find((x) => x.id === comments[0].author)?.name, 'a relay', "posted as the project's own relay, not the first machine sign-in (b relay, made first)");
  assert.doesNotMatch(comments[0].body, /^ALARM:/);
  assert.throws(() => store.recordDigestSent({ project: 'a', week: dueWeek(now).week }), (e) => e instanceof StoreError && e.code === 'digest-exists');
}));

test('a post that did not land is not recorded, and the next try posts it', () => withStore((store) => {
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  store.createActor({ kind: 'machine', name: 'a relay' });
  store.createProject({ slug: 'a', name: 'A', prefix: 'A', operator: me.id, actor: me.id });
  const chat = store.fileTicket({ project: 'a', actor: me.id, name: 'Team chat', status: 'live' });
  const now = new Date();
  const opts = { now, reportingUrlOf: () => 'http://t/reporting' };
  const broken = { ...store, postComment: () => { throw new Error('bus down'); } };
  assert.deepEqual(postDueDigests(broken, opts).failed, [{ project: 'a', message: 'bus down' }]);
  assert.equal(store.digestSentFor('a', dueWeek(now).week), null, 'not recorded');
  assert.equal(postDueDigests(store, opts).posted.length, 1, 'the next hourly try posts it');
  assert.equal(store.listComments(chat.id).length, 1);
}));

test('a digest written after its Monday says it is late', () => withStore((store) => {
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  store.createActor({ kind: 'machine', name: 'a relay' });
  store.createProject({ slug: 'a', name: 'A', prefix: 'A', operator: me.id, actor: me.id });
  const chat = store.fileTicket({ project: 'a', actor: me.id, name: 'Team chat', status: 'live' });
  postDueDigests(store, { now: new Date('2026-12-02T17:00:00Z'), reportingUrlOf: () => 'http://t/reporting' });
  assert.match(store.listComments(chat.id)[0].body, /Posted late: due Monday Nov 30, 2026\./);
}));
