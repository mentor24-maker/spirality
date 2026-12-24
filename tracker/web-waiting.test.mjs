/**
 * Tests for Waiting on You, the home page. One file per page (SP-352),
 * so two tickets changing two pages no longer edit one test file; what they
 * share is tracker/webTestKit.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './webTestKit.mjs';
import { validWaitingChoices } from './web/render.mjs';
import { pageScript } from './pageScripts.mjs';

const idsWhere = (expect, outcome) => Object.keys(expect).filter((id) => expect[id] === outcome).sort();

// ── What waits on him ────────────────────────────────────────────────────────

test('"Waiting on you" lists exactly what the `waiting` command says is waiting on Dane, across both projects', async () => {
  const f = await fixture();
  try {
    const page = await f.call('GET', '/waiting');
    assert.equal(page.status, 200);

    // The real command, run against the same tickets, one project at a time.
    const said = { assigned: [], unassigned: [] };
    for (const slug of ['alpha', 'beta']) {
      const r = await f.waitingCommand(slug);
      // 1 when any ticket is undecided (it outranks 3), else 3: both projects have waits.
      assert.ok([1, 3].includes(r.code), r.err);
      for (const line of r.out.trim().split('\n')) {
        // The command and the page share one verdict (SP-217): WAITING is his,
        // CANNOT TELL is his status with nobody assigned.
        const [id, , , , , verdict] = line.split('\t');
        if (verdict.startsWith('WAITING ON DANE')) said.assigned.push(id);
        else if (verdict.startsWith('CANNOT TELL')) said.unassigned.push(id);
      }
    }

    assert.deepEqual(page.body.waiting.map((t) => t.id).sort(), said.assigned.sort());
    // The command calls his status with nobody assigned CANNOT TELL; the page shows those apart, never drops them.
    assert.deepEqual(page.body.unsure.map((t) => t.id).sort(), said.unassigned.sort());
    // And both agree with what the test data was built to be.
    assert.deepEqual(said.assigned.sort(), idsWhere(f.expect, 'waiting'));
    assert.deepEqual(said.unassigned.sort(), idsWhere(f.expect, 'unassigned'));
  } finally { await f.cleanup(); }
});

test('"Waiting on you" is newest first and names each ticket\'s project, status and name', async () => {
  const f = await fixture();
  try {
    const { waiting } = (await f.call('GET', '/waiting')).body;
    const times = waiting.map((t) => t.updatedAt);
    assert.deepEqual(times, [...times].sort().reverse());
    assert.ok(new Set(waiting.map((t) => t.project)).size === 2, 'tickets from both projects');
    const first = waiting.find((t) => t.id === 'AL-1');
    assert.equal(first.projectName, 'Alpha');
    assert.equal(first.status, 'needs your input');
    assert.equal(first.name, 'The tracker has nowhere to run: choose where it lives');
  } finally { await f.cleanup(); }
});

test('"Waiting on you" is the caller\'s own: a loop asking sees nothing of Dane\'s', async () => {
  const f = await fixture();
  try {
    const loopToken = f.store.issueToken(f.loop.id);
    const r = await f.call('GET', '/waiting', { token: loopToken });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.waiting, []);
    assert.equal((await f.call('GET', '/waiting', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('once Dane answers on the page, the ticket leaves "Waiting on you"', async () => {
  const f = await fixture();
  try {
    assert.ok((await f.call('GET', '/waiting')).body.waiting.some((t) => t.id === 'BE-1'));
    assert.equal((await f.call('POST', '/tickets/BE-1/comments', { body: { body: 'merge' } })).status, 201);
    assert.ok(!(await f.call('GET', '/waiting')).body.waiting.some((t) => t.id === 'BE-1'));
  } finally { await f.cleanup(); }
});

// ── The favicon badge (SP-497) ───────────────────────────────────────────────

test('the tab icon badge says the count (9+ from ten) in the bell\'s colour, and nothing when none wait or the count is missing', async () => {
  const { faviconBadge, bellColour, BADGE_COLOURS } = await import('./web/render-shell.mjs');
  assert.equal(faviconBadge(0), null);
  assert.equal(faviconBadge(null), null);
  assert.equal(faviconBadge(undefined), null);
  assert.deepEqual(faviconBadge(1), { text: '1', colour: BADGE_COLOURS.red });
  assert.deepEqual(faviconBadge(2), { text: '2', colour: BADGE_COLOURS.red });
  assert.deepEqual(faviconBadge(3), { text: '3', colour: BADGE_COLOURS.red });
  assert.equal(BADGE_COLOURS.yellow, undefined);
  assert.deepEqual(faviconBadge(5), { text: '5', colour: BADGE_COLOURS.red });
  assert.equal(faviconBadge(9).text, '9');
  assert.equal(faviconBadge(10).text, '9+');
  assert.equal(faviconBadge(12).text, '9+');
  assert.equal(bellColour(2), 'red');
  assert.equal(bellColour(5), 'red');
});

// ── The filter bar (SP-658) ──────────────────────────────────────────────────

import { filterWaiting, renderWaitingFilters, renderWaitingNoMatch, waitingFiltered, mountainDay, WAITING_NO_MATCH } from './web/render.mjs';
import { readFileSync } from 'node:fs';
import { WEB } from './webTestKit.mjs';

const ROWS = [
  { id: 'SC-1', name: 'Fix the Map', project: 'sc', projectName: 'StarCaster', status: 'needs your input', updatedAt: '2026-12-10T05:00:00Z' }, // Dec 9, 10 PM Mountain
  { id: 'WC-2', name: 'Add a Door', project: 'wc', projectName: 'WaveCenter', status: 'ready to launch', updatedAt: '2026-12-12T18:00:00Z' },
  { id: 'SP-3', name: 'Tidy <b>docs</b>', project: 'sp', projectName: 'Spirality', status: 'needs your input', updatedAt: '2026-12-15T15:00:00Z' },
];
const ids = (chosen) => filterWaiting(ROWS, chosen).map((t) => t.id);

test('Waiting on You filters by project, status, ticket text (name or id, any case) and Last Change days', () => {
  assert.deepEqual(ids({}), ['SC-1', 'WC-2', 'SP-3']);
  assert.deepEqual(ids({ project: 'wc' }), ['WC-2']);
  assert.deepEqual(ids({ status: 'needs your input' }), ['SC-1', 'SP-3']);
  assert.deepEqual(ids({ ticket: 'map' }), ['SC-1']);
  assert.deepEqual(ids({ ticket: 'wc-' }), ['WC-2']);
  assert.deepEqual(ids({ ticket: 'DOOR' }), ['WC-2']);
  // Days are Mountain time: SC-1 changed at 10 PM on Dec 9 there, though it is Dec 10 in UTC.
  assert.equal(mountainDay(ROWS[0].updatedAt), '2026-12-09');
  assert.deepEqual(ids({ from: '2026-12-10' }), ['WC-2', 'SP-3']);
  assert.deepEqual(ids({ to: '2026-12-09' }), ['SC-1']);
  assert.deepEqual(ids({ from: '2026-12-12', to: '2026-12-12' }), ['WC-2'], 'both ends included');
  assert.deepEqual(ids({ from: '2026-12-09', to: '2026-12-12' }), ['SC-1', 'WC-2']);
  // Filters combine.
  assert.deepEqual(ids({ status: 'needs your input', ticket: 'sp-' }), ['SP-3']);
  assert.deepEqual(ids({ project: 'wc', status: 'needs your input' }), []);
});

test('the filter bar lists the projects and statuses on the page, escapes names and keeps what is chosen', () => {
  const html = renderWaitingFilters(ROWS, { project: 'wc', ticket: '"x"', from: '2026-12-01' }, (s) => s.toUpperCase());
  assert.match(html, /<option value="">All Projects/);
  assert.match(html, /<option value="wc" selected>WaveCenter/);
  assert.match(html, /<option value="needs your input">NEEDS YOUR INPUT/);
  assert.match(html, /Ticket: <input type="text" name="ticket" value="&quot;x&quot;"/);
  assert.match(html, /Start Date: <input type="date" name="from" value="2026-12-01"/);
  assert.match(html, /End Date: <input type="date" name="to" value=""/);
  assert.ok(html.indexOf('Project:') < html.indexOf('Status:') && html.indexOf('Status:') < html.indexOf('Ticket:') && html.indexOf('Ticket:') < html.indexOf('Start Date:'));
});

test('when the filters hide every row the page says so, with a way to clear them', () => {
  assert.equal(WAITING_NO_MATCH, 'No tickets match these filters.');
  assert.match(renderWaitingNoMatch(), /No tickets match these filters\. <a href="\/" class="clear-filters">Clear Filters<\/a>/);
  assert.equal(waitingFiltered({}), false);
  assert.equal(waitingFiltered({ ticket: 'x' }), true);
});

test('the page draws the bar over both tables and the counts stay the full count', () => {
  const app = readFileSync(WEB('app.mjs'), 'utf8');
  const draw = /async function drawWaiting\(\{[\s\S]*?\n\}/.exec(app)[0];
  assert.match(draw, /waitingCount = waitingTotal\(answer\);/, 'the bell counts every waiting ticket');
  assert.match(draw, /filterWaiting\(waiting, chosen\)[\s\S]*filterWaiting\(unsure, chosen\)/, 'both tables are filtered');
  assert.match(draw, /renderWaitingFilters\(\[\.\.\.waiting, \.\.\.unsure\]/);
});

test('Waiting on You draws the shared Add Task box above the filter bar, for All Projects, and filing redraws this page (SP-693)', () => {
  const app = readFileSync(WEB('app.mjs'), 'utf8');
  const draw = /export async function drawWaiting\(\{[\s\S]*?\n\}/.exec(app)[0];
  assert.match(draw, /tasksHeader\(\{\s*step: 'Waiting on You',\s*title: 'Waiting on You',\s*tabs: savedViewSwitch\(projects\),\s*projects,\s*project: null,\s*projectName: 'All Projects',\s*filters: waiting\.length \+ unsure\.length \? renderWaitingFilters\([^\n]*\) : '',[\s\S]*?\}\)\}\s*<div class="waiting-lists">/, 'the standard header, the filter bar right above the lists (SP-722, SP-733)');
  assert.match(draw, /wireAddTask\(null, 'waiting', false\);\s*wireSuggestSide\(null, 'waiting'\);/, 'the Suggest checkbox works here too (SP-723)');
  assert.doesNotMatch(draw, /<section class="add-task"/, 'drawn by the shared function, not a copy');
  const wire = readFileSync(WEB('page-add-task.mjs'), 'utf8');
  assert.match(wire, /if \(view === 'waiting'\) return drawWaiting\(opts\);/, 'the redraw step knows this page');
  assert.match(draw, /if \(filed\) lastWaitingWarning = /, 'filing warnings outlast the beat');
});

// ── Kept between visits (SP-738) ─────────────────────────────────────────────

test('Waiting on You starts from the filters kept in the browser, drops one no row offers, and keeps every change and Clear Filters', () => {
  const rows = [
    { project: 'alpha', status: 'needs-your-input', name: 'One', id: 'A-1', updatedAt: '2026-12-01T18:00:00Z' },
    { project: 'beta', status: 'ready-to-launch', name: 'Two', id: 'B-2', updatedAt: '2026-12-02T18:00:00Z' },
  ];
  const kept = { project: 'beta', status: 'gone', ticket: 'two', from: '2026-12-01', to: 'junk' };
  const chosen = validWaitingChoices(kept, rows);
  assert.deepEqual(chosen, { project: 'beta', status: '', ticket: 'two', from: '2026-12-01', to: '' }, 'a status no row has is Any, a bad day is empty');
  assert.deepEqual(filterWaiting(rows, chosen).map((t) => t.id), ['B-2'], 'the kept choices narrow the lists');
  assert.deepEqual(validWaitingChoices(null, rows), { project: '', status: '', ticket: '', from: '', to: '' });
  assert.equal(validWaitingChoices({ project: 'alpha' }, []).project, 'alpha', 'with no rows there is nothing to check against');
  const app = pageScript();
  const draw = /async function drawWaiting\(\{[\s\S]*?\n\}/.exec(app)[0];
  assert.match(draw, /const held = waitingChosen \?\? keptFilters\(WAITING_FILTERS_KEY\);\s*const chosen = validWaitingChoices\(held, \[\.\.\.waiting, \.\.\.unsure\]\);/, 'a fresh draw starts from the kept choices');
  assert.equal((draw.match(/keepFilters\(WAITING_FILTERS_KEY, chosen\)/g) ?? []).length, 3, 'saved when a choice is dropped, on every change and on Clear Filters');
});

test('Clear Filters works on a first draw whose kept filters hide every row, not only after a repaint', () => {
  const draw = /async function drawWaiting\(\{[\s\S]*?\n\}/.exec(pageScript())[0];
  const paint = /const paint = \(\) => \{[\s\S]*?\n  \};/.exec(draw)[0];
  assert.doesNotMatch(paint, /clear-filters/, 'the link is not wired inside paint(), which a first draw never runs');
  assert.match(draw, /area\.addEventListener\('click', \(e\) => \{\s*if \(!e\.target\.closest\?\.\('\.clear-filters'\)\) return;[\s\S]*?keepFilters\(WAITING_FILTERS_KEY, chosen\);\s*paint\(\);/, 'one listener on the lists area empties the bar and the kept choices');
});
