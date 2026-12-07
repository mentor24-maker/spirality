/**
 * Tests for the Diagnostics section's alerts (tracker/diagnostics.mjs) and
 * how the Reporting page draws them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alertsOf } from './diagnostics.mjs';
import { waitingFor, prsToCheck } from './pageData.mjs';
import { pageScript } from './pageScripts.mjs';
import { fixture } from './webTestKit.mjs';

const HOUR = 60 * 60_000;

/** The demo data, the reader (its operator) and the alerts for them at `now`. */
async function demo() {
  const f = await fixture();
  const viewerId = f.operator.id;
  const read = (extra = {}) => alertsOf(f.store, { viewerId, now: Date.now(), ...extra });
  return { ...f, viewerId, read };
}

const idOf = (row) => decodeURIComponent(row.link.slice('/t/'.length));
const ticketRows = (rows) => rows.filter((r) => r.action !== 'Read it on Team chat');

/** The page's own drawing of the section, run without a browser. */
function drawSection(d) {
  const app = pageScript();
  const start = app.indexOf('function diagnosticsSection');
  const src = app.slice(start, app.indexOf('* The Task Productivity chart', start)).replace(/\/\*\*\s*$/, '');
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return new Function('escapeHtml', `${src}\nreturn diagnosticsSection;`)(esc)(d);
}

test('Diagnostics: the ticket rows are exactly the tickets the bell counts', async () => {
  const f = await demo();
  try {
    const bell = waitingFor(f.store, f.viewerId);
    assert.ok(bell.waiting.length > 0, 'the demo has tickets waiting');
    const rows = ticketRows(f.read().rows);
    assert.deepEqual(rows.filter((r) => r.action !== 'Cannot tell').map(idOf).sort(), bell.waiting.map((t) => t.id).sort());
    assert.deepEqual(rows.filter((r) => r.action === 'Cannot tell').map(idOf).sort(), bell.unsure.map((t) => t.id).sort());
    // A pull request already merged takes its ticket off both.
    const prStates = new Map(prsToCheck(f.store).map((p) => [p.ticket, { number: p.number, state: 'MERGED' }]));
    assert.deepEqual(
      ticketRows(f.read({ prStates }).rows).filter((r) => r.action !== 'Cannot tell').map(idOf).sort(),
      waitingFor(f.store, f.viewerId, { prStates }).waiting.map((t) => t.id).sort(),
    );
  } finally { await f.cleanup(); }
});

test('Diagnostics: a row carries its project, the time it entered the status, and its card\'s move', async () => {
  const f = await demo();
  try {
    const rows = ticketRows(f.read().rows);
    for (const row of rows) {
      const ticket = f.store.getTicket(idOf(row));
      assert.equal(row.project, f.store.getProject(ticket.project).name);
      assert.equal(row.what, `${ticket.id} ${ticket.name}`);
      const entered = f.store.listEvents(ticket.id).filter((e) => e.field === 'status' && e.to === ticket.status).at(-1);
      assert.equal(row.since, entered?.at ?? ticket.createdAt);
    }
    assert.ok(rows.some((r) => /^(Reply|Merge|Close)\b/.test(r.action)), 'a card\'s move is read');
  } finally { await f.cleanup(); }
});

test('Diagnostics: an alarm from the last 24 hours is listed, one 25 hours old is not', async () => {
  const f = await demo();
  try {
    const slug = f.store.listProjects()[0].slug;
    const chat = f.store.fileTicket({ project: slug, actor: f.loop.id, name: 'Team chat', status: 'queued' });
    const post = f.store.postComment({ ticket: chat.id, author: f.loop.id, body: '**From mini** · today\nALARM: the disk is full\nmore detail' });
    f.store.postComment({ ticket: chat.id, author: f.loop.id, body: 'All is well.' });
    const at = Date.parse(f.store.listComments(chat.id)[0].createdAt);
    const alarms = (now) => f.read({ now }).rows.filter((r) => r.action === 'Read it on Team chat');
    assert.ok(post);
    assert.deepEqual(alarms(at + HOUR).map((r) => [r.what, r.link]), [['ALARM: the disk is full', `/t/${chat.id}`]]);
    assert.deepEqual(alarms(at + 25 * HOUR), []);
    assert.deepEqual(f.read({ only: new Set(), now: at }).rows, [], 'a project the reader cannot see is left out');
  } finally { await f.cleanup(); }
});

test('Diagnostics: a source that cannot be read is named, and the page never says all clear', async () => {
  const f = await demo();
  try {
    const broken = { listProjects: () => { throw new Error('disk gone'); } };
    const d = alertsOf(broken, { viewerId: f.viewerId });
    assert.deepEqual(d, { rows: [], unread: ['tickets waiting on you', 'Team chat alarms'] });
    const html = drawSection(d);
    assert.match(html, /Cannot tell: Team chat alarms could not be read/);
    assert.doesNotMatch(html, /Nothing needs you/);
    assert.doesNotMatch(drawSection(undefined), /Nothing needs you/);
    assert.match(drawSection({ rows: [], unread: [] }), /Nothing needs you right now\./);
  } finally { await f.cleanup(); }
});

test('Diagnostics: GET /reports carries the alerts, and the page draws them first, in Mountain time', async () => {
  const f = await demo();
  try {
    const { body } = await f.call('GET', '/reports');
    assert.ok(body.diagnostics.rows.length > 0);
    assert.deepEqual(body.diagnostics.unread, []);
    const html = drawSection({ rows: [{ project: 'P', what: '<b>x</b>', since: '2026-12-07T21:14:00.000Z', action: 'Reply', link: '/t/A-1' }], unread: [] });
    assert.match(html, /Dec 7, 2:14\sPM/);
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.match(html, /<th>Project<\/th><th>Alert<\/th><th>Since<\/th><th>Your Move<\/th>/);
    const page = pageScript();
    const fn = page.slice(page.indexOf('async function drawReporting('));
    assert.ok(fn.indexOf('${diagnosticsSection(r.diagnostics)}') < fn.indexOf('<form class="report-scope">'));
  } finally { await f.cleanup(); }
});

test('Diagnostics: no project is named in its code', () => {
  const source = readFileSync(new URL('./diagnostics.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /spirality|starcaster|wavecenter|\b(SP|SC|WC)-/i);
});
