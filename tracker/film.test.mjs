/**
 * Tests for the pipeline video maker (tracker/film/, SP-877). None needs
 * Chrome or ffmpeg: the timeline, the check, the lock and the keep-five rule
 * are plain code, and film.html's imports are checked against the files they
 * name.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from './store.mjs';
import { mountainMidnight, reportsOf } from './pageData-reporting.mjs';
import { FilmError, buildTimeline, captionOf, edgesOf, historySeconds, readFilters } from './film/timeline.mjs';
import { compareNumbers, numbersFromRows } from './film/check.mjs';
import { findProgram, logoType, resetStopping, shutDown, start } from './film/render.mjs';
import { KEEP_FILMS, clearDeadWork, dropLock, listFilms, pruneFilms, removeFolder, takeLock } from './film/make.mjs';

const projects = [{ slug: 'starcaster', name: 'Starcaster' }, { slug: 'spirality', name: 'Spirality' }];
const NOW = Date.parse('2026-12-20T18:00:00Z');

test('the filters are checked, each wrong one with a plain sentence', () => {
  const ok = (f) => readFilters(f, { projects, now: NOW });
  const no = (f, pattern) => assert.throws(() => ok(f), (err) => err instanceof FilmError && pattern.test(err.message));
  assert.deepEqual(ok({ from: '2026-12-01', to: '2026-12-14' }), { project: null, type: null, all: false, from: '2026-12-01', to: '2026-12-14' });
  assert.deepEqual(ok({ project: 'spirality', type: 'none', all: true }), { project: 'spirality', type: 'none', all: true, from: null, to: null });
  no({ project: 'nope', all: true }, /no project "nope".*starcaster, spirality/);
  no({ type: 'bug', all: true }, /no type "bug".*feature, fix/);
  no({ from: '2026-12-14', to: '2026-12-01' }, /start date \(2026-12-14\) is after the end date/);
  no({ from: '2026-02-30', to: '2026-03-01' }, /--from must be a date/);
  no({ from: '2026-12-01' }, /--to is missing/);
  no({}, /--all for every task/);
  no({ all: true, from: '2026-12-01', to: '2026-12-02' }, /--all is every task/);
  no({ from: '2026-12-01', to: '2026-12-25' }, /has not happened yet/);
  no({ from: '2024-01-01', to: '2026-12-20' }, /longer than two years/);
  // Two years and the hour a clock change adds is allowed, the same as Reporting.
  assert.doesNotThrow(() => ok({ from: '2024-12-20', to: '2026-12-20' }));
});

test('the day edges are Reporting\'s: Mountain midnight to the end of the End Date, or now for today', () => {
  assert.equal(new Date(edgesOf({ from: '2026-12-01', to: '2026-12-14' }, NOW).from).toISOString(), '2026-12-01T07:00:00.000Z');
  assert.equal(new Date(edgesOf({ from: '2026-12-01', to: '2026-12-14' }, NOW).to).toISOString(), '2026-12-15T06:59:59.999Z');
  assert.equal(edgesOf({ from: '2026-12-01', to: '2026-12-20' }, NOW).to, NOW, 'today ends now');
  // A range across the clock change (Mar 8, 2026): MST at the start, MDT at the end.
  const across = edgesOf({ from: '2026-03-07', to: '2026-03-09' }, NOW);
  assert.equal(new Date(across.from).toISOString(), '2026-03-07T07:00:00.000Z');
  assert.equal(new Date(across.to).toISOString(), '2026-03-10T05:59:59.999Z');
  assert.equal(across.from, mountainMidnight('2026-03-07'));
});

test('the caption names project, type and dates in words, in Mountain time', () => {
  const caption = (f, t, rest = {}) => captionOf({ projectName: 'StarCaster', type: 'fix', all: false, approximate: false, fromMs: edgesOf({ from: f, to: t }, NOW).from, toMs: edgesOf({ from: f, to: t }, NOW).to, ...rest });
  // A range starting December 1 is Dec 1, never Nov 30 (midnight Mountain is 7 AM UTC).
  assert.equal(caption('2026-12-01', '2026-12-14'), 'StarCaster, Fixes, Dec 1 to Dec 14, 2026');
  // Across the clock change, and across a year.
  assert.equal(caption('2026-03-07', '2026-03-09'), 'StarCaster, Fixes, Mar 7 to Mar 9, 2026');
  assert.equal(caption('2025-12-30', '2026-01-02'), 'StarCaster, Fixes, Dec 30, 2025 to Jan 2, 2026');
  assert.equal(caption('2026-12-01', '2026-12-14', { projectName: null, type: null }), 'All Projects, All Types, Dec 1 to Dec 14, 2026');
  assert.equal(caption('2026-12-01', '2026-12-14', { approximate: true }), 'StarCaster, Fixes, Dec 1 to Dec 14, 2026, early moves are approximate');
  assert.equal(caption('2026-12-01', '2026-12-14', { all: true, type: 'none' }), 'StarCaster, No Type Yet, All Time (Dec 1 to Dec 14, 2026)');
});

test('the length grows evenly from 60 seconds at 7 days to 240 at 90 days', () => {
  assert.equal(historySeconds(1), 60);
  assert.equal(historySeconds(7), 60);
  assert.equal(historySeconds(90), 240);
  assert.equal(historySeconds(400), 240);
  assert.equal(historySeconds(48.5), 150);
  assert.ok(historySeconds(8) > 60 && historySeconds(89) < 240);
});

/** A store on a temporary file, with a clock the test moves. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'film-test-'));
  let at = '2026-11-20T18:00:00Z';
  const path = join(dir, 'tracker.db');
  const store = openStore(path, { now: () => at });
  const me = store.createActor({ kind: 'human', name: 'Dane' });
  const when = (iso) => { at = iso; };
  for (const slug of ['alpha', 'beta']) store.createProject({ slug, name: slug === 'alpha' ? 'Starcaster' : 'Beta', prefix: slug === 'alpha' ? 'A' : 'B', operator: me.id, actor: me.id, logo: 'https://example.invalid/logo.png' });
  const file = (project, name, iso, extra = {}) => { when(iso); return store.fileTicket({ project, actor: me.id, name, status: 'queued', ...extra }); };
  const move = (t, iso, fields) => { when(iso); store.changeTicket(t.id, { actor: me.id, ...fields }); };
  const addComment = (ticket, iso, body) => { when(iso); store.postComment({ ticket, author: me.id, body }); };
  return { dir, path, store, file, move, addComment, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

/** The tickets a range holds: fixed history so the numbers below can be counted by hand. */
function history(f) {
  const a = f.file('alpha', 'Fix one', '2026-12-01T18:00:00Z', { type: 'fix' });
  f.move(a, '2026-12-03T18:00:00Z', { status: 'building' });
  f.move(a, '2026-12-05T18:00:00Z', { status: 'live', outcome: 'done' });
  const b = f.file('alpha', 'Open since November', '2026-11-20T18:00:00Z', { type: 'fix' });
  f.move(b, '2026-12-02T18:00:00Z', { status: 'building' });
  const c = f.file('alpha', 'Finished before', '2026-11-25T18:00:00Z', { type: 'fix' });
  f.move(c, '2026-11-28T18:00:00Z', { status: 'live', outcome: 'done' });
  const d = f.file('alpha', 'Dropped', '2026-12-02T18:00:00Z', { type: 'fix' });
  f.move(d, '2026-12-04T18:00:00Z', { status: 'live', outcome: 'wont-do' });
  const e = f.file('alpha', 'A feature', '2026-12-06T18:00:00Z', { type: 'feature' });
  f.move(e, '2026-12-08T18:00:00Z', { status: 'live', outcome: 'done' });
  const g = f.file('beta', 'Other project', '2026-12-03T18:00:00Z');
  f.move(g, '2026-12-09T18:00:00Z', { status: 'live', outcome: 'done' });
  const board = f.file('beta', 'Team chat', '2026-11-01T18:00:00Z', { tags: ['noticeboard'] });
  f.move(board, '2026-11-02T18:00:00Z', { status: 'live' });
  return { a, b, c, d, e, g };
}

const edges = { from: '2026-12-01', to: '2026-12-14' };

test('the film ends on Reporting\'s Tasks Completed for the same filters, and the independent check agrees', () => {
  const f = fixture();
  try {
    history(f);
    const run = (project, type) => {
      const filters = readFilters({ project, type, ...edges }, { projects: f.store.listProjects(), now: NOW });
      const t = buildTimeline({ store: f.store, filters, now: NOW });
      const reported = reportsOf(f.store, { project, type, custom: { from: t.fromMs, to: t.toMs }, now: NOW }).custom;
      const raw = new DatabaseSync(f.path, { readOnly: true });
      const rows = numbersFromRows(raw, { project, type, fromMs: t.fromMs, toMs: t.toMs });
      raw.close();
      return { t, reported, rows };
    };
    const all = run(null, null);
    assert.equal(all.t.expected.finished, 3, 'A, E and G finished in the range; the dropped ticket and the one finished in November do not count');
    assert.equal(all.reported.finished, 3);
    assert.equal(all.rows.finished, 3);
    assert.equal(all.reported.started, all.t.expected.started);
    assert.equal(all.rows.started, all.reported.started);
    const mine = run('alpha', null);
    assert.equal(mine.t.expected.finished, 2);
    assert.equal(mine.reported.finished, 2);
    assert.deepEqual(mine.rows.byProject, { alpha: 2 });
    const fixes = run('alpha', 'fix');
    assert.equal(fixes.t.expected.finished, 1);
    assert.equal(fixes.reported.finished, 1);
    assert.equal(fixes.rows.finished, 1);
    const none = run(null, 'none');
    assert.equal(none.t.expected.finished, 1, 'only the other project\'s ticket has no type');
    assert.equal(none.reported.finished, 1);
  } finally { f.close(); }
});

test('the count starts at zero, open tickets start in the stage they were in, and dropped ones never count', () => {
  const f = fixture();
  try {
    const h = history(f);
    const filters = readFilters({ project: 'alpha', ...edges }, { projects: f.store.listProjects(), now: NOW });
    const t = buildTimeline({ store: f.store, filters, now: NOW });
    const byId = Object.fromEntries(t.tickets.map((x) => [x.id, x]));
    // Open on the first day: starts in Queued at the range's start, then moves on its own day.
    assert.deepEqual(byId[h.b.id].s[0], ['queued', t.fromMs]);
    assert.equal(byId[h.b.id].s[1][0], 'building');
    assert.equal(byId[h.b.id].c, null, 'filed before the range, so no Created bar');
    // Finished before the range: not in the film at all.
    assert.equal(byId[h.c.id], undefined);
    // Dropped: on the map, never finished.
    assert.ok(byId[h.d.id]);
    assert.equal(byId[h.d.id].d, null);
    assert.equal(byId[h.d.id].done, null);
    // Finished: the finishing move is the one the count follows, at Reporting's moment.
    const a = byId[h.a.id];
    assert.equal(a.s[a.d][0], 'live');
    assert.equal(a.done, Date.parse('2026-12-05T18:00:00Z'));
    assert.equal(a.c, Date.parse('2026-12-01T18:00:00Z'));
    assert.deepEqual(t.projects.map((p) => p.name), ['Starcaster'], 'the stored name is drawn as it is');
    assert.equal(t.caption, 'Starcaster, All Types, Dec 1 to Dec 14, 2026');
    assert.equal(t.seconds, 75, '14 days: 60 at 7 days, rising toward 240 at 90');
    assert.equal(t.approximate, false);
    // Every move stays inside the range.
    for (const x of t.tickets) for (const [, at] of x.s) assert.ok(at >= t.fromMs && at <= t.toMs);
  } finally { f.close(); }
});

test('a range that begins before a project\'s exact history says its early moves are approximate', () => {
  const f = fixture();
  try {
    history(f);
    const filters = readFilters({ project: 'alpha', from: '2026-11-01', to: '2026-12-14' }, { projects: f.store.listProjects(), now: NOW });
    const none = buildTimeline({ store: f.store, filters, now: NOW });
    assert.equal(none.approximate, false, 'nothing was imported, so nothing about the early moves is guessed');
    const ids = new Set(f.store.listTickets('alpha').map((x) => x.id));
    const t = buildTimeline({ store: f.store, importedIds: ids, filters, now: NOW });
    assert.equal(t.approximate, true);
    assert.match(t.caption, /, early moves are approximate$/);
  } finally { f.close(); }
});

test('an imported ticket whose filing event already says live is still rebuilt from its comments', () => {
  const f = fixture();
  try {
    const t0 = f.file('alpha', 'Imported one', '2026-12-01T18:00:00Z', { status: 'live', outcome: 'done' });
    const filters = readFilters({ project: 'alpha', from: '2026-12-01', to: '2026-12-14' }, { projects: f.store.listProjects(), now: NOW });
    // Its comments say it was built and reviewed before it shipped.
    for (const [iso, body] of [['2026-12-02T18:00:00Z', 'Loop note: 🔨 building'], ['2026-12-03T18:00:00Z', 'PR opened: https://example.invalid/pull/1'], ['2026-12-05T18:00:00Z', 'Merged: PR #1']]) {
      f.addComment(t0.id, iso, body);
    }
    const t = buildTimeline({ store: f.store, importedIds: new Set([t0.id]), filters, now: NOW });
    const row = t.tickets.find((x) => x.id === t0.id);
    const stages = row.s.map(([status]) => status);
    assert.ok(stages.includes('building') && stages.includes('in review'), `rebuilt from comments, got ${stages.join(', ')}`);
    assert.equal(stages.at(-1), 'live');
    assert.equal(t.expected.finished, 1, 'the closing count is still Reporting\'s');
  } finally { f.close(); }
});

test('a ticket that was live before the range and reopened inside it stays in the film', () => {
  const f = fixture();
  try {
    const x = f.file('alpha', 'Came back', '2026-11-21T18:00:00Z');
    f.move(x, '2026-11-22T18:00:00Z', { status: 'live', outcome: 'done' });
    f.move(x, '2026-12-03T18:00:00Z', { status: 'rework' });
    const filters = readFilters({ project: 'alpha', ...edges }, { projects: f.store.listProjects(), now: NOW });
    const t = buildTimeline({ store: f.store, filters, now: NOW });
    const row = t.tickets.find((r) => r.id === x.id);
    assert.ok(row, 'reopened inside the range, so it is drawn');
    assert.equal(row.s.at(-1)[0], 'rework');
    assert.equal(t.expected.finished, 0);
  } finally { f.close(); }
});

test('the check names every number that does not match, and says nothing when all do', () => {
  const stat = { shippedAll: 3, shipped: { alpha: 2, beta: 1 }, days: [['2026-12-05', 1, 1]], lag: 0 };
  const rows = { finished: 3, started: 4, byProject: { alpha: 2, beta: 1 }, startedByDay: { '2026-12-05': 1 }, finishedByDay: { '2026-12-05': 1 } };
  assert.deepEqual(compareNumbers({ stat, rows, reported: { finished: 3, started: 4 } }), []);
  const bad = compareNumbers({ stat: { ...stat, shippedAll: 4, shipped: { alpha: 3, beta: 1 }, days: [['2026-12-05', 1, 2]], lag: 2 }, rows, reported: { finished: 3, started: 4 } });
  assert.ok(bad.some((m) => /ends on 4 completed, the tracker's rows say 3/.test(m)));
  assert.ok(bad.some((m) => /ends on 4 completed, Reporting says 3/.test(m)));
  assert.ok(bad.some((m) => /alpha: the film ends on 3/.test(m)));
  assert.ok(bad.some((m) => /2026-12-05: the chart shows 2 finished/.test(m)));
  assert.ok(bad.some((m) => /2 tickets were still catching up/.test(m)));
});

test('a second run is refused while the first holds the lock, and a lock left by a dead run is replaced', () => {
  const dir = mkdtempSync(join(tmpdir(), 'film-lock-'));
  try {
    takeLock(dir, 111, () => true, '', () => '');
    assert.throws(() => takeLock(dir, 222, (pid) => pid === 111, '', () => ''), (err) => err instanceof FilmError && err.code === 3 && /^STOPPED: a film is already being made \(process 111\)/.test(err.message));
    assert.equal(readFileSync(join(dir, '.lock'), 'utf8'), '111', 'the first run\'s lock is untouched (no start time to record in this test)');
    dropLock(dir, 222);
    assert.ok(existsSync(join(dir, '.lock')), 'a run never drops a lock that is not its own');
    takeLock(dir, 333, () => false, '', () => '');
    assert.equal(readFileSync(join(dir, '.lock'), 'utf8'), '333', 'a dead run\'s lock does not block');
    dropLock(dir, 333);
    assert.ok(!existsSync(join(dir, '.lock')));
    // The lock names the run's start time: a different program that was given the same id after a restart does not block.
    takeLock(dir, 444, () => true, 'Tue Dec 29 23:15:00 2026', () => '');
    assert.equal(readFileSync(join(dir, '.lock'), 'utf8'), '444 Tue Dec 29 23:15:00 2026');
    takeLock(dir, 555, () => true, '', (pid) => (pid === 444 ? 'Wed Dec 30 08:00:00 2026' : ''));
    assert.equal(readFileSync(join(dir, '.lock'), 'utf8'), '555', 'process 444 is now another program');
    dropLock(dir, 555);
    takeLock(dir, 444, () => true, 'Tue Dec 29 23:15:00 2026', () => '');
    assert.throws(() => takeLock(dir, 666, () => true, '', () => 'Tue Dec 29 23:15:00 2026'), /already being made \(process 444\)/);
    dropLock(dir, 444);
    assert.ok(!existsSync(join(dir, '.lock')));
    // Working folders left by a dead run go; a live run's stay.
    mkdirSync(join(dir, '.work-1'));
    mkdirSync(join(dir, '.work-2'));
    clearDeadWork(dir, (pid) => pid === 2);
    assert.deepEqual(readdirSync(dir), ['.work-2']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a working folder that is removed gives the lock back, and a missing one is no trouble', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'film-lock-'));
  try {
    mkdirSync(join(dir, 'w', 'chrome1'), { recursive: true });
    assert.equal(await removeFolder(join(dir, 'w'), 2, 1), true);
    assert.equal(await removeFolder(join(dir, 'never'), 2, 1), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('after a sixth film exactly the newest five remain, and files this command did not make are left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'film-keep-'));
  try {
    for (let i = 1; i <= 6; i++) {
      const name = `pipeline-${i}`;
      writeFileSync(join(dir, `${name}.mp4`), 'video');
      writeFileSync(join(dir, `${name}.json`), JSON.stringify({ madeBy: 'pipeline-video', madeAt: `2026-12-0${i}T12:00:00Z` }));
    }
    writeFileSync(join(dir, 'holiday.mp4'), 'not ours');
    writeFileSync(join(dir, 'holiday.json'), JSON.stringify({ madeBy: 'someone-else', madeAt: '2020-01-01T00:00:00Z' }));
    writeFileSync(join(dir, 'status.json'), '{}');
    assert.equal(KEEP_FILMS, 5);
    assert.equal(listFilms(dir).length, 6);
    const removed = pruneFilms(dir);
    assert.deepEqual(removed.map((p) => p.split('/').pop()), ['pipeline-1.mp4']);
    assert.deepEqual(listFilms(dir).map((x) => x.info.madeAt.slice(0, 10)), ['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02']);
    assert.ok(existsSync(join(dir, 'holiday.mp4')) && existsSync(join(dir, 'status.json')));
    assert.ok(!existsSync(join(dir, 'pipeline-1.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('every name film.html imports from tracker/web still exists there', async () => {
  const html = readFileSync(new URL('./film/film.html', import.meta.url), 'utf8');
  const imports = [...html.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\/web\/([^']+)'/g)];
  assert.ok(imports.length >= 2, 'film.html imports from the Console\'s code');
  for (const [, names, file] of imports) {
    const mod = await import(new URL(`./web/${file}`, import.meta.url));
    for (const name of names.split(',').map((n) => n.trim()).filter(Boolean)) {
      assert.ok(name in mod, `${file} no longer exports ${name}, which film.html imports`);
    }
  }
});

test('nothing in the film code names a personal path', () => {
  for (const name of ['make.mjs', 'timeline.mjs', 'render.mjs', 'check.mjs', 'film.html']) {
    const text = readFileSync(new URL(`./film/${name}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /\/Users\/|mentor|spirality-tracker/, `${name} names a personal path`);
  }
  const make = readFileSync(new URL('./film/make.mjs', import.meta.url), 'utf8');
  assert.match(readFileSync(new URL('./film/render.mjs', import.meta.url), 'utf8'), /--use-mock-keychain/);
  assert.doesNotMatch(readFileSync(new URL('./film/render.mjs', import.meta.url), 'utf8'), /\benv\s*:/, 'Chrome is started with the usual environment, never a changed HOME');
  assert.match(make, /setPriority/);
});

test('a stop refuses new browsers and leaves none of the ones already started', async () => {
  resetStopping();
  const first = start(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  const second = start(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  // A worker that starts another browser while the stop is under way must not escape it.
  const late = new Promise((resolve) => setTimeout(() => { try { resolve(start(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })); } catch (err) { resolve(err); } }, 50));
  await shutDown();
  const outcome = await late;
  for (const child of [first, second, ...(outcome instanceof Error ? [] : [outcome])]) {
    assert.ok(child.exitCode !== null || child.signalCode !== null, 'every child this run started is stopped');
  }
  assert.throws(() => start(process.execPath, ['-e', '0'], { stdio: 'ignore' }), /the run is stopping/);
  resetStopping();
});

test('a logo keeps its own content type, an SVG included', () => {
  assert.equal(logoType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), 'image/svg+xml');
  assert.equal(logoType(Buffer.from('<?xml version="1.0"?><svg/>')), 'image/svg+xml');
  assert.equal(logoType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0])), 'image/png');
  assert.equal(logoType(Buffer.from([0xff, 0xd8, 0xff, 0])), 'image/jpeg');
  assert.equal(findProgram('FILM_NOT_SET_ANYWHERE', []), null);
});

test('the drawing sets a project name as text, never as page code', () => {
  const html = readFileSync(new URL('./film/film.html', import.meta.url), 'utf8');
  assert.ok(!/\$\{proj\.get\(slug\)\.name\}/.test(html), 'a project name is never put into a template string for innerHTML');
  assert.match(html, /querySelector\('span'\)\.textContent=proj\.get\(slug\)\.name/);
});
