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
import watchdogPosts from '../lib/watchdogPosts.js';
import passTimeout from '../lib/passTimeout.js';
import trackerBus from '../lib/trackerBus.js';
import { dueWeek } from './progressReport.mjs';
import { buildDigest, postDueDigests, lengthOf } from './weeklyDigest.mjs';

const { renderFailurePost } = watchdogPosts;
const { timeoutNote } = passTimeout;
const { labelPost } = trackerBus;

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

/** The digest of a quiet board plus the given pass records and usage rows. */
function withRecords(extra, rows = [reviewed(1, 0, 10, 'First'), reviewed(2, 1, 10, 'Second'), reviewed(3, 2, 10, 'Third'), reviewed(4, 3, 10, 'Fourth')]) {
  const tickets = rows.map(([t]) => t);
  const histories = new Map(rows.map(([t, h]) => [t.id, h]));
  return buildDigest({ project: { name: 'Proj' }, ...WEEK, tickets, histories, at: AT, reportingUrl: URL, ...extra });
}
const note = (body, h = 5) => ({ body, at: iso(h) });
const spent = (id, total, model = 'claude-a', h = 5) => ({ ticket: id, total, model, at: iso(h) });
const failedAlarm = (job, status) => `**From mini** · now\n\n${renderFailurePost({ job, node: 'mini', status })}`;

test('failed passes are counted per lane from the week\'s ticket notes', () => {
  const d = withRecords({ notes: [
    note('loop-build FAILED: no'), note('**loop-build FAILED:** again'), note('loop-review GAVE UP: stuck'),
    note('loop-intake FAILED: the week before', -200), note('it said loop-intake FAILED: mid-sentence'),
  ] });
  assert.equal(d.quiet, false);
  assert.match(d.body, /^- loop-build: 2 failure notes on tickets$/m);
  assert.match(d.body, /^- loop-review: 1 failure note on tickets$/m);
  assert.doesNotMatch(d.body, /loop-intake/);
  assert.match(d.body, /These are minimums, not totals/);
  assert.doesNotMatch(d.body, /\b0 (failure|failed|time)/);
  assert.match(d.body, /No Claude usage was recorded for this week, so quota could not be counted\./);
});

test('time-limit stops and failed-pass alarms are read from the notes and the bus; another project\'s alarm is not', () => {
  const stop = timeoutNote({ skill: 'loop-build', limitSeconds: 7200, at: 'now', rows: [], stuck: null, decision: { stop: 1, escalate: false } });
  const d = withRecords({
    notes: [note(stop)],
    alarms: [note(failedAlarm('loop-review', 1)), note(failedAlarm('loop-review', 124)),
      note(labelPost('other:', renderFailurePost({ job: 'loop-intake', node: 'mini', status: 1 })))],
  });
  assert.match(d.body, /^- loop-build: 1 time-limit stop noted on tickets$/m);
  assert.match(d.body, /^- loop-review: 1 failed-pass alarm on the bus, 1 time-limit alarm on the bus$/m);
  assert.doesNotMatch(d.body, /loop-intake/);
});

test('the quota section names the most expensive tickets in order, with tokens and models, and sums the rows with no ticket', () => {
  const d = withRecords({
    usage: [
      spent('P-1', 100), spent('P-2', 5000, 'claude-b'), spent('P-2', 1000, 'claude-a'), spent('P-3', 200),
      spent('P-4', 150), spent('Q-9', 300), spent('P-77', 50), spent(null, 40), spent(null, 2), spent('P-1', 999999, 'claude-a', -200),
    ],
    names: new Map([['Q-9', 'Moved away']]),
  });
  assert.equal(d.quiet, false);
  const section = d.body.split('## Claude Quota by Ticket\n\n')[1].split('\n\n')[0];
  assert.equal(section, [
    '- P-2 Second: 6,000 tokens (claude-b, claude-a)',
    '- Q-9 Moved away: 300 tokens (claude-a)',
    '- P-3 Third: 200 tokens (claude-a)',
    '- P-4 Fourth: 150 tokens (claude-a)',
    '- P-1 First: 100 tokens (claude-a)',
    '- No ticket named: 42 tokens',
  ].join('\n'));
  assert.doesNotMatch(d.body, /\$/);
});

test('even usage with no failed pass is still one all-clear line', () => {
  const d = withRecords({ usage: [spent('P-1', 100), spent('P-2', 110), spent('P-3', 120)] });
  assert.equal(d.quiet, true);
  assert.equal(d.body.trim().split('\n').filter((l) => l.trim()).length, 2);
  assert.match(d.body, /no failed or stopped pass was recorded\. No ticket used over 3 times/);
  assert.match(withRecords({}).body, /quota could not be checked/);
  assert.match(withRecords({ usage: [spent('P-1', 100)] }).body, /none could be compared/);
});

test('the poster reads the loops\' notes and the usage record, and ignores a person\'s note', () => withStore((store) => {
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  const relay = store.createActor({ kind: 'machine', name: 'a relay' });
  store.createProject({ slug: 'a', name: 'A', prefix: 'A', operator: me.id, actor: me.id });
  const chat = store.fileTicket({ project: 'a', actor: me.id, name: 'Team chat', status: 'live' });
  const work = store.fileTicket({ project: 'a', actor: me.id, name: 'Some work', status: 'queued' });
  store.postComment({ ticket: work.id, author: relay.id, body: 'loop-build FAILED: broke' });
  store.postComment({ ticket: work.id, author: me.id, body: 'loop-review FAILED: said by a person' });
  store.postComment({ ticket: chat.id, author: relay.id, body: failedAlarm('loop-intake', 1) });
  store.addUsage({ project: 'a', actor: relay.id, at: new Date().toISOString(), action: '/loop-build', model: 'claude-a', ticket: work.id, input: 7, output: 0, cacheWrite: 0, cacheRead: 0 });
  // Spent on a ticket that is then moved away, one row saved in lower case.
  store.createProject({ slug: 'q', name: 'Q', prefix: 'Q', operator: me.id, actor: me.id });
  const gone = store.fileTicket({ project: 'a', actor: me.id, name: 'Moved work', status: 'queued' });
  for (const ticket of [gone.id, gone.id.toLowerCase()]) {
    store.addUsage({ project: 'a', actor: relay.id, at: new Date().toISOString(), action: '/loop-build', model: 'claude-a', ticket, input: 25, output: 0, cacheWrite: 0, cacheRead: 0 });
  }
  store.moveTicket(gone.id, { project: 'q', actor: me.id });
  // Posted a week from now, so what was just written is in the week just ended.
  const { failed } = postDueDigests(store, { now: new Date(Date.now() + 7 * 24 * HOUR), reportingUrlOf: () => 'http://t/reporting' });
  assert.deepEqual(failed, []);
  const body = store.listComments(chat.id).at(-1).body;
  assert.match(body, /^- loop-build: 1 failure note on tickets$/m);
  assert.match(body, /^- loop-intake: 1 failed-pass alarm on the bus$/m);
  assert.doesNotMatch(body, /loop-review/);
  assert.match(body, new RegExp(`- ${work.id} Some work: 7 tokens \\(claude-a\\)`));
  assert.match(body, new RegExp(`- ${gone.id} Moved work: 50 tokens \\(claude-a\\)`));
  assert.doesNotMatch(body, /title not found/);
}));
