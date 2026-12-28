/**
 * Tests for the Diagnostics section's alerts (tracker/diagnostics.mjs) and
 * how the Reporting page draws them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import staleReady from '../lib/staleReady.js';
import { openStore } from './store.mjs';
import { startServer } from './server.mjs';
import { seedDemo, tickingClock } from './demoData.mjs';
import { alertsOf, healthOf, laneProjectsOf } from './diagnostics.mjs';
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

/** The page's own drawing of the section, run without a browser. */
function drawSection(d, now) {
  const app = pageScript();
  const start = app.indexOf('function diagnosticsSection');
  const src = app.slice(start, app.indexOf('* The Task Productivity chart', start)).replace(/\/\*\*\s*$/, '');
  const span = app.slice(app.indexOf('function spanOf('));
  const spanSrc = span.slice(0, span.indexOf('\n}\n') + 3);
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return new Function('escapeHtml', `${spanSrc}\n${src}\nreturn diagnosticsSection;`)(esc)(d, now);
}

test('Diagnostics: the ticket rows are exactly the tickets the bell counts', async () => {
  const f = await demo();
  try {
    const bell = waitingFor(f.store, f.viewerId);
    assert.ok(bell.waiting.length > 0, 'the demo has tickets waiting');
    const rows = f.read().rows;
    assert.deepEqual(rows.filter((r) => r.action !== 'Cannot tell').map(idOf).sort(), bell.waiting.map((t) => t.id).sort());
    assert.deepEqual(rows.filter((r) => r.action === 'Cannot tell').map(idOf).sort(), bell.unsure.map((t) => t.id).sort());
    // A pull request already merged takes its ticket off both.
    const prStates = new Map(prsToCheck(f.store).map((p) => [p.ticket, { number: p.number, state: 'MERGED' }]));
    assert.deepEqual(
      f.read({ prStates }).rows.filter((r) => r.action !== 'Cannot tell').map(idOf).sort(),
      waitingFor(f.store, f.viewerId, { prStates }).waiting.map((t) => t.id).sort(),
    );
  } finally { await f.cleanup(); }
});

test('Diagnostics: a row carries its project, the time it entered the status, and its card\'s move', async () => {
  const f = await demo();
  try {
    const rows = f.read().rows;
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

test('Diagnostics: an alarm posted on a Team chat is no row, whatever its age', async () => {
  const f = await demo();
  try {
    const before = f.read().rows;
    const slug = f.store.listProjects()[0].slug;
    const chat = f.store.fileTicket({ project: slug, actor: f.loop.id, name: 'Team chat', status: 'queued' });
    f.store.postComment({ ticket: chat.id, author: f.loop.id, body: '**From mini** · today\nALARM: the disk is full' });
    assert.deepEqual(f.read().rows, before);
  } finally { await f.cleanup(); }
});

test('Diagnostics: a noticeboard is a row only while it is assigned to the reader', async () => {
  const f = await demo();
  try {
    const project = f.store.listProjects()[0];
    const file = (name, extra = {}) => f.store.fileTicket({ project: project.slug, actor: f.loop.id, name, status: 'live', tags: ['noticeboard'], ...extra });
    const board = file('Files waiting', { description: '# 1 file waiting\n\nmore' });
    const plain = file('Links', { description: 'No heading\n# later', assignee: f.viewerId });
    file('Team chat', { assignee: f.viewerId });
    file('Not a board', { tags: [], assignee: f.viewerId });
    const mine = (extra) => f.read(extra).rows.filter((r) => ['Files waiting', 'Links', 'Team chat', 'Not a board'].some((n) => r.what.includes(n)));
    const assign = (assignee) => f.store.changeTicket(board.id, { actor: f.loop.id, assignee });
    assert.deepEqual(mine().map(idOf), [plain.id], 'nobody assigned');
    assert.equal(mine()[0].what, `${plain.id} Links`);
    assert.equal(mine()[0].since, f.store.getTicket(plain.id).updatedAt);
    assign(f.loop.id);
    assert.deepEqual(mine().map(idOf), [plain.id], 'assigned to someone else');
    assign(f.viewerId);
    const at = f.store.listEvents(board.id).filter((e) => e.field === 'assignee').at(-1).at;
    f.store.changeTicket(board.id, { actor: f.loop.id, loopNote: 'checked' });
    assert.deepEqual(mine()[0], {
      project: project.name, what: `${board.id} Files waiting: 1 file waiting`, since: at, action: 'Open the ticket', link: `/t/${board.id}`,
    });
    assert.deepEqual(mine({ only: new Set() }), [], 'a project the reader cannot see is left out');
    assign(null);
    assert.deepEqual(mine().map(idOf), [plain.id]);
  } finally { await f.cleanup(); }
});

test('Diagnostics: when the noticeboards cannot be read, the ticket rows are still returned', async () => {
  const f = await demo();
  try {
    const store = Object.create(f.store);
    store.listTickets = (slug, opts) => {
      if (!opts && new Error().stack.includes('noticeboardAlerts')) throw new Error('disk gone');
      return f.store.listTickets(slug, opts);
    };
    const d = alertsOf(store, { viewerId: f.viewerId });
    assert.deepEqual(d.unread, ['noticeboards assigned to you']);
    assert.ok(d.rows.length > 0);
  } finally { await f.cleanup(); }
});

test('Diagnostics: a source that cannot be read is named, and the page never says all clear', async () => {
  const f = await demo();
  try {
    const broken = { listProjects: () => { throw new Error('disk gone'); } };
    const d = alertsOf(broken, { viewerId: f.viewerId });
    assert.deepEqual(d, { rows: [], unread: ['tickets waiting on you', 'noticeboards assigned to you'] });
    const html = drawSection(d);
    assert.match(html, /Cannot tell: noticeboards assigned to you could not be read/);
    assert.doesNotMatch(html, /checks green/);
    assert.doesNotMatch(drawSection(undefined), /checks green/);
    assert.doesNotMatch(drawSection({ rows: [], unread: [] }), /checks green/);
    assert.doesNotMatch(drawSection({ rows: [], unread: ['x'], health: { rows: [], unread: [] } }), /checks green|Alerts Needing You/);
    assert.doesNotMatch(drawSection({ rows: [], unread: [], health: { rows: [], unread: ['y'] } }), /checks green/);
  } finally { await f.cleanup(); }
});

test('Diagnostics: GET /reports carries the alerts, and the hidden section still draws them', async () => {
  const f = await demo();
  try {
    const { body } = await f.call('GET', '/reports');
    assert.ok(body.diagnostics.rows.length > 0);
    assert.deepEqual(body.diagnostics.unread, []);
    const html = drawSection({ rows: [{ project: 'P', what: '<b>x</b>', since: '2026-12-07T21:14:00.000Z', action: 'Reply', link: '/t/A-1' }], unread: [] }, Date.parse('2026-12-08T00:14:00.000Z'));
    assert.match(html, /Alerts Needing You: <strong>1</);
    assert.match(html, />3 hours ago</);
    assert.match(html, /<a href="\/t\/A-1">/);
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
    assert.doesNotMatch(html, /<table|Reply/);
  } finally { await f.cleanup(); }
});

test('Diagnostics: no project is named in its code', () => {
  const source = readFileSync(new URL('./diagnostics.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /spirality|starcaster|wavecenter|\b(SP|SC|WC)-/i);
});

// ── Overall Health ──────────────────────────────────────────────────────────

const NOW = Date.parse('2026-12-07T12:00:00-07:00');
const MIN = 60_000;
const GB = 1024 ** 3;
const stamp = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
/** A memory recorder block, written `ago` before NOW, in Mountain standard time. */
const block = (pct, ago = MIN) => {
  const head = new Date(NOW - ago - 7 * 60 * MIN).toISOString().slice(0, 19).replace('T', ' ');
  return `=== ${head} MST | up 1 day\n--- sysctl vm.swapusage\ntotal = 2048.00M  used = 100.00M  free = 1948.00M\n--- sysctl kern.memorystatus_level\n${pct}\n--- the 10 biggest processes\n`;
};

/** A store with one project, its log folder, and healthOf over them. */
function machine() {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  const store = openStore(join(dir, 'tracker.db'));
  const { operator } = seedDemo(store, { clock: tickingClock() });
  const write = (name, text) => writeFileSync(join(dir, `alpha-${name}`), text);
  const sources = { projects: [{ slug: 'alpha', logDir: dir, lane: 'alpha' }], unread: [] };
  const read = ({ freeGb = 100, ...extra } = {}) => healthOf(store, {
    sources, now: NOW, env: {}, readDisk: () => ({ ok: true, freeBytes: freeGb * GB, totalBytes: 228 * GB }), ...extra,
  });
  const row = (what, opts) => read(opts).rows.find((r) => r.what === what);
  const set = (setting, value) => store.setPipelineSetting({ project: 'alpha', setting, value, actor: operator.id });
  const cleanup = () => { store.close(); rmSync(dir, { recursive: true, force: true }); };
  return { dir, store, operator, write, sources, read, row, set, cleanup };
}

test('Health: a lane is Green when fresh, Red when quiet, Amber when paused, never Green unread', () => {
  const m = machine();
  try {
    assert.equal(m.row('Build').state, 'cannot-tell', 'no log');
    assert.equal(m.row('Build').lastGood, null);
    const pass = (ago) => `===== ${stamp(NOW - ago)} END /loop-build (exit 0) =====\n`;
    m.write('loop-build.log', pass(5 * MIN));
    assert.equal(m.row('Build').state, 'green');
    assert.equal(m.row('Build').lastGood, new Date(NOW - 5 * MIN).toISOString());
    m.write('loop-build.log', pass(24 * 60 * MIN));
    assert.equal(m.row('Build').state, 'red');
    m.write('loop-build.log', pass(-60 * MIN));
    assert.equal(m.row('Build').state, 'cannot-tell', 'a date in the future');
    mkdirSync(join(m.dir, 'alpha-loop-review.log'));
    assert.equal(m.row('Review').state, 'cannot-tell', 'unreadable');
    m.set('paused.loop-build', 'on');
    assert.equal(m.row('Build').state, 'amber');
    assert.match(m.row('Build').reading, /^Paused since /);
    assert.doesNotMatch(m.row('Build').reading, /not recorded/);
    m.sources.projects[0].installed = () => false;
    assert.equal(m.row('Build').state, 'cannot-tell', 'no launch agent');
  } finally { m.cleanup(); }
});

test('Health: a lane held for low disk space is Amber with the reason, and Green again once a later line lifts it (SP-811)', () => {
  const m = machine();
  try {
    const held = `[loop-runner] 12:00:00 held for disk space: 15.0 GB free, below the 20 GB limit for new builds; starts again above 25 GB — not starting /loop-build; a pass already running finishes\n===== ${stamp(NOW - 5 * MIN)} PAUSED /loop-build =====\n`;
    m.write('loop-build.log', held);
    assert.equal(m.row('Build').state, 'amber');
    assert.match(m.row('Build').reading, /^Held for disk space: 15\.0 GB free/);
    m.write('loop-build.log', `${held}===== ${stamp(NOW - 2 * MIN)} SKIP /loop-build (no work; Claude not started) =====\n`);
    assert.notEqual(m.row('Build').state, 'amber');
  } finally { m.cleanup(); }
});

test('Health: disk and memory follow the Settings page limits', () => {
  const m = machine();
  try {
    const disk = (freeGb) => m.row('Free Disk Space', { freeGb }).state;
    assert.deepEqual([disk(100), disk(10), disk(3), disk(0.5)], ['green', 'amber', 'red', 'red']);
    assert.equal(m.row('Free Disk Space', { readDisk: () => ({ ok: false, why: 'no' }) }).state, 'cannot-tell');
    const memory = (pct) => { m.write('memory-readings.txt', block(pct)); return m.row('Available Memory').state; };
    assert.deepEqual([memory(50), memory(15), memory(5)], ['green', 'amber', 'red']);
    m.set('disk.warn-gb', '200');
    m.set('memory.warn-pct', '60');
    assert.equal(disk(100), 'amber');
    assert.equal(memory(50), 'amber');
  } finally { m.cleanup(); }
});

test('Health: a memory reading that is old, missing or unreadable is Cannot Tell', () => {
  const m = machine();
  try {
    assert.equal(m.row('Available Memory').state, 'cannot-tell');
    m.write('memory-readings.txt', block(50, 6 * MIN));
    const old = m.row('Available Memory');
    assert.equal(old.state, 'cannot-tell');
    assert.match(old.reading, /has not written since /);
    assert.equal(old.lastGood, new Date(NOW - 6 * MIN).toISOString());
    for (const text of ['nonsense\n', block('lots')]) {
      m.write('memory-readings.txt', text);
      assert.equal(m.row('Available Memory').state, 'cannot-tell');
    }
  } finally { m.cleanup(); }
});

test('Health: the off-Mini copy row follows the backup log', () => {
  const m = machine();
  try {
    const line = (hoursAgo, what) => `${new Date(NOW - hoursAgo * 60 * MIN)} ${what}\n`;
    const state = (text) => { m.write('tracker-backup.log', text); return m.row('Off-Mini Copy').state; };
    assert.equal(m.row('Off-Mini Copy').state, 'cannot-tell');
    assert.equal(state(line(9, 'off-Mini copy OK')), 'green');
    assert.equal(state(line(30, 'off-Mini copy OK') + line(6, 'off-Mini copy FAILED')), 'amber');
    assert.equal(state(line(40, 'off-Mini copy OK')), 'red');
    assert.equal(state(line(9, 'off-Mini copy FAILED')), 'red');
    assert.equal(state(line(9, 'off-Mini copy skipped (not set up)')), 'amber');
    assert.equal(m.row('Off-Mini Copy').reading, 'Switched off');
  } finally { m.cleanup(); }
});

test('Health: the machine comes first, and a reader sees only their projects', () => {
  const m = machine();
  try {
    assert.equal(m.read().rows[0].project, 'The Mini');
    assert.equal(m.read().rows.length, 7);
    assert.deepEqual(m.read({ only: new Set() }), { rows: [], unread: [] });
    assert.deepEqual(healthOf(m.store, { sources: null }).rows, []);
    assert.equal(healthOf(m.store, { sources: null }).unread.length, 1);
  } finally { m.cleanup(); }
});

test('Health: the lane projects come from the launch agents, and a bad one is named', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agents-'));
  try {
    const agent = (name, folder) => writeFileSync(join(dir, name), `<key>SPIRALITY_PROJECT</key>\n<string>${folder}</string>`);
    agent('x.beta.relay.plist', '/beta');
    agent('x.beta.loop-build.plist', '/beta');
    agent('x.broken.relay.plist', '/broken');
    writeFileSync(join(dir, 'x.gamma.relay.plist'), '<key>WorkingDirectory</key>\n<string>/gamma</string>');
    const load = (folder) => {
      if (folder === '/broken') throw new Error('no manifest');
      const slug = folder.slice(1);
      return { projectSlug: slug, logDir: dir, launchdPrefix: `x.${slug}` };
    };
    const found = laneProjectsOf({ slug: 'alpha', logDir: dir, lane: 'alpha' }, { agentsDir: dir, load });
    assert.deepEqual(found.projects.map((p) => p.slug), ['alpha', 'beta', 'gamma']);
    assert.equal(found.projects[1].installed('relay'), true);
    assert.equal(found.projects[1].installed('loop-review'), false);
    assert.deepEqual(found.unread, ['the lanes behind the launch agent x.broken.relay']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Health: the page lists only the checks that are not Green, and all of them behind Show All Checks', () => {
  const rows = ['green', 'amber', 'red', 'cannot-tell'].map((state) => ({ project: 'The Mini', what: `check-${state}`, state, reading: '<x>', lastGood: null }));
  const html = drawSection({ rows: [], unread: [], health: { rows, unread: [] } });
  const [shown, all] = html.split('<button');
  for (const word of ['>Amber<', '>Red<', '>Cannot Tell<']) assert.ok(shown.includes(word), word);
  assert.doesNotMatch(shown, /check-green|>Green<|checks green/);
  assert.match(all, />Show All Checks<\/button><div class="health-all" hidden>/);
  for (const word of ['check-green', '>Green<', '&lt;x&gt;']) assert.ok(all.includes(word), word);
  assert.doesNotMatch(html, /style=|<table/);
});

test('Health: all green is one line with the count, and the button', () => {
  const rows = ['a', 'b'].map((what) => ({ project: 'P', what, state: 'green', reading: 'ok', lastGood: null }));
  const shown = drawSection({ rows: [], unread: [], health: { rows, unread: [] } }).split('<button')[0];
  assert.match(shown, /All 2 checks green\./);
  assert.doesNotMatch(shown, /Alerts Needing You|<li|Cannot tell/);
  assert.match(pageScript(), /list\.hidden = !list\.hidden;/);
});

// ── The two GitHub rows ─────────────────────────────────────────────────────

const run = (conclusion, hoursAgo, status = 'completed') => ({
  status, conclusion, createdAt: new Date(NOW - hoursAgo * HOUR).toISOString(), url: `https://github.com/example/repo/actions/runs/${hoursAgo}`,
});

/** machine() whose project names a repository, holding one Ready to launch ticket of its own. */
function github() {
  const m = machine();
  m.store.updateProject('alpha', { repo: 'example/repo' });
  const others = m.store.listTickets('alpha', { status: 'ready to launch' }).map((t) => t.id);
  const ticket = m.store.fileTicket({ project: 'alpha', actor: m.operator.id, name: 'Approved work', status: 'ready to launch' });
  const loop = m.store.createActor({ kind: 'machine', name: 'health-loop' });
  const say = (author, body) => m.store.postComment({ ticket: ticket.id, author, body });
  const build = (runs) => m.row("Main's Build", { mainRuns: new Map([['alpha', runs]]) });
  // The demo's own Ready to launch tickets are answered OPEN, so only ours moves the row.
  const stuck = ({ state = 'OPEN', now = NOW } = {}) => m.row('Stuck Pull Requests', {
    now, prStates: new Map([...others.map((id) => [id, { state: 'OPEN' }]), [ticket.id, { state }]]),
  });
  const names = (row) => (row.links ?? []).some((l) => l.href === `/t/${ticket.id}`);
  return { ...m, ticket, loop, say, build, stuck, names };
}

test("Health: Main's Build follows the newest finished run, never Green unread", () => {
  const g = github();
  try {
    assert.equal(g.row("Main's Build").state, 'cannot-tell', 'no reader');
    for (const runs of [null, [], [run('', 1, 'in_progress')]]) assert.equal(g.build(runs).state, 'cannot-tell');
    const passed = g.build([run('success', 2), run('failure', 3)]);
    assert.deepEqual([passed.state, passed.reading, passed.links[0].href], ['green', 'Passed', run('success', 2).url]);
    assert.equal(g.build([run('', 1, 'in_progress'), run('success', 2)]).reading, 'Running');
    const red = g.build([run('', 1, 'queued'), run('failure', 2), run('cancelled', 3), run('failure', 4), run('success', 5), run('failure', 6)]);
    assert.equal(red.state, 'red');
    assert.match(red.reading, /^Failed; red since .*8:00/, 'the oldest of the unbroken failures, 4 hours before noon');
    assert.doesNotMatch(red.reading, /at least/);
    assert.equal(red.links[0].href, run('failure', 2).url);
    assert.equal(red.lastGood, run('success', 5).createdAt);
    assert.match(g.build([run('failure', 2)]).reading, /red since at least /);
  } finally { g.cleanup(); }
});

test('Health: Stuck Pull Requests turns Amber past the stale-ready limit, not before', () => {
  const g = github();
  try {
    const at = Date.parse(g.store.getTicket(g.ticket.id).updatedAt);
    const limit = staleReady.STALE_AFTER_HOURS * HOUR;
    assert.equal(g.names(g.stuck({ now: at + limit - MIN })), false);
    const late = g.stuck({ now: at + limit + MIN });
    assert.deepEqual([late.state, g.names(late)], ['amber', true]);
  } finally { g.cleanup(); }
});

test('Health: a closed pull request is Red, an unread one is Cannot Tell', () => {
  const g = github();
  try {
    g.say(g.loop.id, 'PR opened: https://github.com/example/repo/pull/41');
    const now = Date.parse(g.store.getTicket(g.ticket.id).updatedAt) + MIN;
    const closed = g.stuck({ now, state: 'CLOSED' });
    assert.deepEqual([closed.state, g.names(closed)], ['red', true]);
    assert.equal(g.stuck({ now, state: null }).state, 'cannot-tell');
    assert.equal(g.row('Stuck Pull Requests', { now }).state, 'cannot-tell', 'no reader');
  } finally { g.cleanup(); }
});

test('Health: two loads of GET /reports within a minute ask GitHub once per project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-'));
  const store = openStore(join(dir, 'tracker.db'));
  const { token } = seedDemo(store, { clock: tickingClock() });
  store.updateProject('alpha', { repo: 'example/repo' });
  const asked = [];
  const server = await startServer({
    store, port: 0, now: () => NOW,
    healthSources: () => ({ projects: [{ slug: 'alpha', logDir: dir, lane: 'alpha' }], unread: [] }),
    readMainRuns: async ({ repo }) => { asked.push(repo); return [run('success', 1)]; },
  });
  try {
    const load = async () => (await fetch(`http://127.0.0.1:${server.address().port}/reports`, { headers: { authorization: `Bearer ${token}` } })).json();
    await load();
    const { diagnostics } = await load();
    assert.deepEqual(asked, ['example/repo']);
    assert.equal(diagnostics.health.rows.find((r) => r.what === "Main's Build").state, 'green');
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Health: the page links a row to its run and tickets', () => {
  const rows = [{ project: 'P', what: 'x', state: 'red', reading: 'Failed', lastGood: null, links: [{ label: 'Run', href: 'https://github.com/example/repo/actions/runs/1' }] }];
  assert.match(drawSection({ rows: [], unread: [], health: { rows, unread: [] } }), /Failed <a href="https:\/\/github\.com\/example\/repo\/actions\/runs\/1">Run<\/a>/);
});

test('Overall Health: a reported check shows its own word, and Cannot Tell once it stops arriving', async () => {
  let clock = Date.parse('2026-01-05T16:00:00Z');
  const store = openStore(':memory:', { now: () => new Date(clock).toISOString() });
  const loop = store.createActor({ kind: 'machine', name: 'report-loop' });
  const person = store.createActor({ kind: 'human', name: 'Pat' });
  store.createProject({ name: 'Alpha', slug: 'alpha', prefix: 'AL', operator: person.id });
  const report = (state, extra = {}) => store.recordHealthReport({ project: 'alpha', check: 'Drive Sign-In', state, note: 'refused', every: 60, actor: loop.id, ...extra });
  const row = () => healthOf(store, { sources: null, now: clock }).rows[0];

  assert.throws(() => report('ok', { actor: person.id }), /loop sign-in/);
  assert.throws(() => report('broken'), /state must be one of/);
  assert.throws(() => report('ok', { every: undefined }), /how often/);
  assert.deepEqual(store.healthReports('alpha'), []);

  report('ok', { note: '' });
  const goodAt = new Date(clock).toISOString();
  assert.deepEqual(row(), { project: 'Alpha', what: 'Drive Sign-In', state: 'green', reading: 'No note', lastGood: goodAt });
  for (const [state, colour] of [['warn', 'amber'], ['alarm', 'red']]) {
    clock += HOUR;
    report(state);
    assert.deepEqual([row().state, row().reading, row().lastGood], [colour, 'refused', goodAt]);
  }
  assert.equal(store.healthReports('alpha').length, 1);

  report('ok');
  clock += 2 * HOUR;
  assert.equal(row().state, 'green');
  clock += 1000;
  assert.equal(row().state, 'cannot-tell');
  assert.match(row().reading, /^No report since /);
  store.close();
});

test('Recent Tasks: the newest finished tasks of the projects the reader sees, narrowed and refused as asked', async () => {
  const f = await demo();
  try {
    const get = (query) => f.call('GET', `/reports/recent?${query}`);
    const all = (await get('range=all&limit=50')).body.tasks;
    assert.ok(all.length > 0);
    assert.deepEqual(all.map((x) => x.at), all.map((x) => x.at).sort().reverse(), 'newest first');
    const finished = (await f.call('GET', '/reports?range=all')).body.custom.lists.tasks.map((x) => x.id);
    assert.deepEqual(all.map((x) => x.id).sort(), finished.sort(), 'finished means what the rest of the page means');
    const alpha = (await get('project=alpha&range=all&limit=10')).body.tasks;
    assert.ok(alpha.length <= 10 && alpha.every((x) => x.projectName === 'Alpha'));
    for (const query of ['range=all', 'limit=10', 'range=year&limit=10', 'range=all&limit=11']) assert.equal((await get(query)).status, 400, query);
    assert.equal((await get('project=nope&range=all&limit=10')).status, 404);
  } finally { await f.cleanup(); }
});
