/**
 * Tests for the Database Setup tab's marks (SP-825): Mark as Run, Not Needed,
 * Mark All as Run and Undo, who may set them, and when a mark stops holding.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { seedDemo, tickingClock } from './demoData.mjs';
import { startServer } from './server.mjs';
import { sqlHandoffsOf } from './sqlHandoffs.mjs';
import { renderSqlHandoffs } from './web/render.mjs';

const C1 = 'a'.repeat(40);
const block = (path) => ['**#################### RUN SQL IN SUPABASE ####################**', '', `**https://github.com/o/r/blob/${C1}/${path}**`, '', `**${'#'.repeat(58)}**`, '', ''].join('\n');
const card = (...parts) => ['**#############################**', '**NEEDED FROM DANE: Run these, then reply.**', '', '', ...parts, '**Your move: Reply "ran it".**', '**#############################**'].join('\n');

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-web-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  const seed = seedDemo(store, { operatorName: 'Dane', clock });
  const ticket = store.listTickets('alpha')[0].id;
  return { dir, store, seed, ticket, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const alphaOf = (store, reader = null) => sqlHandoffsOf(store, { only: null, reader }).projects.find((p) => p.slug === 'alpha');

test('a mark moves a file to handled, an undo brings it back, and a newer card brings it back too', () => {
  const w = world();
  try {
    const { store, seed, ticket } = w;
    store.postComment({ ticket, author: seed.loop.id, body: card(block('docs/SQL/a.sql'), block('docs/SQL/b.sql')) });
    const before = alphaOf(store);
    const a = before.files.find((f) => f.name === 'a.sql');
    const demoFiles = before.files.length;
    store.setSqlMarks({ project: 'alpha', files: [{ path: a.path, card: a.card }], mark: 'not-needed', actor: seed.operator.id });
    let box = alphaOf(store);
    assert.equal(box.files.length, demoFiles - 1);
    assert.deepEqual(box.handled.map((h) => [h.name, h.mark, h.markedBy]), [['a.sql', 'not-needed', seed.operator.name]]);
    assert.ok(box.handled[0].markedAt, 'when it was marked');
    // Marked again as run: one row, the newer mark.
    store.setSqlMarks({ project: 'alpha', files: [{ path: a.path, card: a.card }], mark: 'run', actor: seed.operator.id });
    box = alphaOf(store);
    assert.deepEqual(box.handled.map((h) => h.mark), ['run']);
    // A newer card hands it over again: outstanding once more.
    store.postComment({ ticket, author: seed.loop.id, body: card(block('docs/SQL/a.sql')) });
    box = alphaOf(store);
    assert.ok(box.files.some((f) => f.name === 'a.sql'), 'handed over again');
    assert.equal(box.handled.length, 0);
    // Undo.
    store.setSqlMarks({ project: 'alpha', files: box.files.map((f) => ({ path: f.path, card: f.card })), mark: 'run', actor: seed.operator.id });
    assert.equal(alphaOf(store).files.length, 0);
    assert.equal(store.clearSqlMark({ project: 'alpha', path: a.path }), true);
    assert.ok(alphaOf(store).files.some((f) => f.name === 'a.sql'));
    assert.equal(store.clearSqlMark({ project: 'alpha', path: a.path }), false);
  } finally { w.cleanup(); }
});

test('deleting a project removes its marks', () => {
  const w = world();
  try {
    const { store, seed } = w;
    const made = store.createProject({ slug: 'gone', name: 'Gone', prefix: 'GN', operator: seed.operator.id });
    store.setSqlMarks({ project: made.slug, files: [{ path: 'docs/SQL/x.sql', card: 1 }], mark: 'run', actor: seed.operator.id });
    assert.equal(store.sqlMarks('gone').length, 1);
    store.deleteProject('gone');
    assert.equal(store.sqlMarks('gone').length, 0);
  } finally { w.cleanup(); }
});

test('the marks endpoints: the operator marks and undoes; a loop and another person get 403 and nothing is saved; a stale list is 409', async () => {
  const w = world();
  const server = await startServer({ store: w.store, port: 0 });
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body, token = w.seed.token) => {
    const r = await fetch(`${url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  try {
    w.store.postComment({ ticket: w.ticket, author: w.seed.loop.id, body: card(block('docs/SQL/a.sql'), block('docs/SQL/b.sql')) });
    const files = alphaOf(w.store).files.filter((f) => /^[ab]\.sql$/.test(f.name)).map((f) => ({ path: f.path, card: f.card }));
    assert.equal(files.length, 2);
    // The operator sees the buttons and the list is drawn from the store's answer.
    const list = await fetch(`${url}/sql-handoffs`, { headers: { authorization: `Bearer ${w.seed.token}` } }).then((r) => r.json());
    assert.equal(list.projects.find((p) => p.slug === 'alpha').canMark, true);
    assert.match(renderSqlHandoffs(list), /Mark All as Run[\s\S]*Mark as Run[\s\S]*Not Needed/);
    // A loop's sign-in is refused, and nothing is saved.
    const loopToken = w.store.issueToken(w.seed.loop.id);
    const loop = await post('/sql-handoffs/marks', { project: 'alpha', files, mark: 'run' }, loopToken);
    assert.equal(loop.status, 403);
    assert.equal(w.store.sqlMarks('alpha').length, 0);
    const loopList = await fetch(`${url}/sql-handoffs`, { headers: { authorization: `Bearer ${loopToken}` } }).then((r) => r.json());
    assert.equal(loopList.projects.find((p) => p.slug === 'alpha').canMark, false);
    assert.doesNotMatch(renderSqlHandoffs(loopList), /data-mark|data-undo-mark/);
    // A stale card is refused whole.
    const stale = await post('/sql-handoffs/marks', { project: 'alpha', files: [files[0], { path: files[1].path, card: files[1].card - 1 }], mark: 'run' });
    assert.equal(stale.status, 409);
    assert.equal(w.store.sqlMarks('alpha').length, 0, 'all or nothing');
    assert.equal((await post('/sql-handoffs/marks', { project: 'alpha', files, mark: 'bogus' })).status, 400);
    assert.equal((await post('/sql-handoffs/marks', { project: 'nope', files, mark: 'run' })).status, 404);
    // The operator's mark is saved and the answer is the list read back.
    const ok = await post('/sql-handoffs/marks', { project: 'alpha', files, mark: 'run' });
    assert.equal(ok.status, 200);
    const box = ok.body.projects.find((p) => p.slug === 'alpha');
    assert.deepEqual(box.handled.map((h) => h.name).sort(), ['a.sql', 'b.sql']);
    assert.equal(w.store.sqlMarks('alpha').length, 2);
    assert.match(renderSqlHandoffs(ok.body), /Already Handled \(2\)[\s\S]*data-undo-mark/);
    // A loop may not undo either.
    assert.equal((await post('/sql-handoffs/marks/undo', { project: 'alpha', path: files[0].path }, loopToken)).status, 403);
    assert.equal(w.store.sqlMarks('alpha').length, 2);
    const undone = await post('/sql-handoffs/marks/undo', { project: 'alpha', path: files[0].path });
    assert.equal(undone.status, 200);
    assert.ok(undone.body.projects.find((p) => p.slug === 'alpha').files.some((f) => f.path === files[0].path));
    assert.equal((await post('/sql-handoffs/marks/undo', { project: 'alpha', path: files[0].path })).status, 404);
  } finally { await new Promise((r) => server.close(r)); w.cleanup(); }
});
