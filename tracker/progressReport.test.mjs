/**
 * Tests for the weekly Dev Progress Reports (tracker/progressReport.mjs,
 * SP-487): the Mountain-time week, the report's text, the store keeping
 * each week once, and the API the Docs page reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, StoreError } from './store.mjs';
import { mountainDate, dueWeek, reportTitle, buildReport, writeDueReports } from './progressReport.mjs';
import { fixture } from './webTestKit.mjs';

test('a report week is Monday to Sunday by Mountain time, dated the Monday after', () => {
  // Tuesday Dec 1, 2026, mid-morning Mountain time: the report due is Monday Nov 30's, on Nov 23 to Nov 29.
  assert.deepEqual(dueWeek(new Date('2026-12-01T17:00:00Z')), { week: '2026-11-30', from: '2026-11-23', to: '2026-11-29' });
  // 11:30 PM Sunday in Denver is already Monday in UTC: still the week before.
  assert.equal(mountainDate('2026-11-30T06:30:00Z'), '2026-11-29');
  assert.equal(dueWeek(new Date('2026-11-30T06:30:00Z')).week, '2026-11-23');
  // 12:30 AM Monday in Denver: the new report is due.
  assert.equal(dueWeek(new Date('2026-11-30T07:30:00Z')).week, '2026-11-30');
  // Across daylight saving's end (Nov 1, 2026) and a new year.
  assert.equal(dueWeek(new Date('2026-11-02T18:00:00Z')).week, '2026-11-02');
  assert.equal(reportTitle({ from: '2026-11-23', to: '2026-11-29' }), 'Nov 23 to Nov 29, 2026');
  assert.equal(reportTitle({ from: '2025-12-29', to: '2026-01-04' }), 'Dec 29, 2025 to Jan 4, 2026');
});

test('a report says what went Live in its week, what is waiting on Dane, and the tickets in each status', () => {
  const tickets = [
    { id: 'P-1', number: 1, name: 'Ship the thing | now [fast]', status: 'live', outcome: 'done', createdAt: '2026-11-20T18:00:00Z' },
    { id: 'P-2', number: 2, name: 'Pick a colour', status: 'needs your input', createdAt: '2026-11-21T18:00:00Z' },
    { id: 'P-3', number: 3, name: 'Not needed', status: 'live', outcome: 'wont-do' },
    { id: 'P-4', number: 4, name: 'Shipped long ago', status: 'live', outcome: 'done' },
    { id: 'P-5', number: 5, name: 'Merge me', status: 'ready to launch' },
    { id: 'P-6', number: 6, name: 'Went live then reopened', status: 'rework' },
  ];
  const liveMoves = [
    { ticket: 'P-1', at: '2026-11-25T12:00:00Z' },
    { ticket: 'P-3', at: '2026-11-26T12:00:00Z' },
    { ticket: 'P-4', at: '2026-11-10T12:00:00Z' },
    { ticket: 'P-6', at: '2026-11-27T12:00:00Z' },
    // Sunday 11:30 PM Mountain: inside the week.
    { ticket: 'P-1', at: '2026-11-30T06:30:00Z' },
  ];
  const { week, title, body } = buildReport({ project: { name: 'Proj' }, ...dueWeek(new Date('2026-12-01T17:00:00Z')), tickets, liveMoves, at: '2026-12-01T17:00:00Z' });
  assert.equal(week, '2026-11-30');
  assert.equal(title, 'Nov 23 to Nov 29, 2026');
  assert.match(body, /^# Dev Progress Report, Nov 23 to Nov 29, 2026\n/);
  assert.match(body, /Written Dec 1, 2026, 10:00 AM MST/, 'when it was written, in Mountain time');
  const head = '| Ticket ID | Title | Start Date | End Date |\n| --- | --- | --- | --- |\n';
  assert.ok(body.includes(`## Went Live (1)\n\n${head}| [P-1](/tickets/P-1) | [Ship the thing \\| now (fast)](/tickets/P-1) | Nov 20, 2026 | Nov 29, 2026 |\n`), 'a table: once, though it moved twice (the later move is its end); ID and title link; | escaped, brackets softened');
  assert.ok(body.includes(`## Closed Without Shipping (1)\n\n${head}| [P-3](/tickets/P-3) | [Not needed](/tickets/P-3) | — | Nov 26, 2026 |\n`));
  assert.ok(body.includes(`## Waiting on You (2)\n\n### Ready to launch (1)\n\n${head}| [P-5](/tickets/P-5) | [Merge me](/tickets/P-5) | — | — |\n\n### Needs your input (1)\n\n${head}| [P-2](/tickets/P-2) | [Pick a colour](/tickets/P-2) | Nov 21, 2026 | — |\n`), 'one table per status, no end date');
  assert.match(body, /## Tickets by Status\n\n- Requested: 0\n- Rework: 1\n- Queued: 0\n- Building: 0\n- In review: 0\n- Needs your input: 1\n- Ready to launch: 1\n- Live: 3\n$/);
  const quiet = buildReport({ project: { name: 'Proj' }, ...dueWeek(new Date('2026-12-01T17:00:00Z')), tickets: [], liveMoves: [], at: '2026-12-01T17:00:00Z' }).body;
  assert.match(quiet, /## Went Live \(0\)\n\nNothing went Live this week\./);
  assert.doesNotMatch(quiet, /Closed Without Shipping/);
  assert.match(quiet, /## Waiting on You \(0\)\n\nNothing was waiting on you\./);
});

test('the store keeps one report a week per project, read back and never written over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'progress-report-'));
  const store = openStore(join(dir, 'tracker.db'));
  try {
    const me = store.createActor({ kind: 'human', name: 'Dane' });
    store.createProject({ slug: 'p', name: 'Proj', prefix: 'P', operator: me.id, actor: me.id });
    const t = store.fileTicket({ project: 'p', actor: me.id, name: 'Ship it', status: 'queued' });
    store.changeTicket(t.id, { actor: me.id, status: 'live' });
    assert.deepEqual(store.statusMoves('p', 'Live').map((m) => m.ticket), [t.id]);
    const now = new Date();
    const first = writeDueReports(store, { now });
    assert.deepEqual(first, { written: [{ project: 'p', week: dueWeek(now).week }], failed: [] });
    assert.deepEqual(writeDueReports(store, { now }), { written: [], failed: [] }, 'a second run the same week writes nothing');
    const [listed] = store.progressReports('p');
    assert.equal(listed.week, dueWeek(now).week);
    assert.equal(listed.body, undefined, 'the list carries no text');
    const kept = store.progressReport('p', listed.id);
    assert.ok(kept.body.includes('## Tickets by Status'));
    assert.throws(() => store.saveProgressReport({ project: 'p', week: listed.week, title: 'x', body: 'y' }), (err) => err instanceof StoreError && err.code === 'report-exists');
    assert.throws(() => store.saveProgressReport({ project: 'p', week: 'Monday', title: 'x', body: 'y' }), (err) => err.code === 'bad-field');
    store.saveProgressReport({ project: 'p', week: '2020-01-06', title: 'Old', body: 'old' });
    assert.deepEqual(store.progressReports('p').map((r) => r.week), [listed.week, '2020-01-06'], 'newest week first');
    // One project failing is said, and the others are still written.
    const failing = { ...store, listProjects: () => [{ slug: 'gone' }], progressReportFor: () => null, getProject: () => null };
    assert.deepEqual(writeDueReports(failing, { now }).failed, [{ project: 'gone', message: 'no project "gone".' }]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /projects/<slug>/progress-reports writes the due report, lists it newest first, and opens one (SP-487)', async () => {
  const f = await fixture();
  try {
    const [project] = f.store.listProjects();
    const list = await f.call('GET', `/projects/${project.slug}/progress-reports`);
    assert.equal(list.status, 200);
    assert.equal(list.body.problem, null);
    assert.equal(list.body.reports.length, 1, "this week's report was written on the first read");
    const again = await f.call('GET', `/projects/${project.slug}/progress-reports`);
    assert.deepEqual(again.body.reports, list.body.reports, 'and only once');
    const one = await f.call('GET', `/projects/${project.slug}/progress-reports/${list.body.reports[0].id}`);
    assert.equal(one.status, 200);
    assert.match(one.body.body, /^# Dev Progress Report, /);
    assert.equal(one.body.projectName, project.name);
    assert.equal((await f.call('GET', `/projects/${project.slug}/progress-reports/9999`)).status, 404);
    assert.equal((await f.call('GET', `/projects/${project.slug}/progress-reports`, { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('GET /reports/weekly writes the due reports and lists each project\'s newest one (SP-614)', async () => {
  const f = await fixture();
  try {
    const [project] = f.store.listProjects();
    const read = await f.call('GET', '/reports/weekly');
    assert.equal(read.status, 200);
    assert.equal(read.body.problem, null);
    const mine = read.body.reports.find((r) => r.slug === project.slug);
    assert.ok(mine, 'the project\'s report was written on this read and is listed');
    assert.equal(mine.projectName, project.name);
    assert.deepEqual(Object.keys(mine).sort(), ['id', 'projectName', 'slug', 'title', 'week']);
    assert.equal(read.body.reports.filter((r) => r.slug === project.slug).length, 1, 'one row per project');
    f.store.saveProgressReport({ project: project.slug, week: '2020-01-06', title: 'Old', body: 'old' });
    const again = await f.call('GET', '/reports/weekly');
    assert.equal(again.body.reports.find((r) => r.slug === project.slug).id, mine.id, 'the newest week, not the newest row');
    assert.equal((await f.call('GET', '/reports/weekly', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});
