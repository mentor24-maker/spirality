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
  // Monday 9:00 + 4h to Monday Nov 30 9:00 is ~164 hours open in review.
  assert.match(d.body, /- P-7 Stuck in review: In review for 6\.8 days, still there \(median 10 hours\)/);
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
  assert.equal(lengthOf(HOUR), '1 hour');
  assert.equal(lengthOf(5 * HOUR), '5 hours');
  assert.equal(lengthOf(84 * HOUR), '3.5 days');
});

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'weekly-digest-'));
  const store = openStore(join(dir, 'tracker.db'));
  try { return fn(store); } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('the poster posts one digest per project with a bus per week, never twice, and none without a bus', () => withStore((store) => {
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  store.createActor({ kind: 'machine', name: 'loop' });
  for (const slug of ['a', 'b']) store.createProject({ slug, name: slug.toUpperCase(), prefix: slug.toUpperCase(), operator: me.id, actor: me.id });
  const chat = store.fileTicket({ project: 'a', actor: me.id, name: 'Team chat', status: 'live' });
  const now = new Date();
  const opts = { now, reportingUrlOf: (slug) => `http://t/${slug}/reporting` };
  assert.deepEqual(postDueDigests(store, opts), { posted: [{ project: 'a', week: dueWeek(now).week }], failed: [] }, 'b has no bus: no digest');
  assert.deepEqual(postDueDigests(store, opts), { posted: [], failed: [] }, 'a restart the same week posts nothing');
  const comments = store.listComments(chat.id);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /Weekly Digest/);
  assert.doesNotMatch(comments[0].body, /^ALARM:/);
  assert.throws(() => store.recordDigestSent({ project: 'a', week: dueWeek(now).week }), (e) => e instanceof StoreError && e.code === 'digest-exists');
}));

test('a post that did not land is not recorded, and the next try posts it', () => withStore((store) => {
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  store.createActor({ kind: 'machine', name: 'loop' });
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
  store.createActor({ kind: 'machine', name: 'loop' });
  store.createProject({ slug: 'a', name: 'A', prefix: 'A', operator: me.id, actor: me.id });
  const chat = store.fileTicket({ project: 'a', actor: me.id, name: 'Team chat', status: 'live' });
  postDueDigests(store, { now: new Date('2026-12-02T17:00:00Z'), reportingUrlOf: () => 'http://t/reporting' });
  assert.match(store.listComments(chat.id)[0].body, /Posted late: due Monday Nov 30, 2026\./);
}));
