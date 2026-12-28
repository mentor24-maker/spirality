/**
 * Tests for the Database Setup tab's list and reads (SP-824).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { seedDemo, tickingClock } from './demoData.mjs';
import { startServer } from './server.mjs';
import { ghFileText, handoffsFromCard, listedFile, sqlHandoffsOf, supabaseOpenUrl } from './sqlHandoffs.mjs';
import { renderSqlHandoffs, productionSqlLine } from './web/render.mjs';

const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);
const block = (commit, path, repo = 'o/r') => ['**#################### RUN SQL IN SUPABASE ####################**', '', `**https://github.com/${repo}/blob/${commit}/${path}**`, '', `**${'#'.repeat(58)}**`, '', ''].join('\n');
const card = (...parts) => ['**DANE\'S WORDS**', '', '```', 'run docs/SQL/quoted.sql please', '```', '', '**#############################**', '**NEEDED FROM DANE: Run these, then reply.**', '', '', ...parts, '**Your move: Reply "ran it".**', '**#############################**'].join('\n');

function world() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-web-'));
  const clock = tickingClock();
  const store = openStore(join(dir, 'tracker.db'), { now: clock });
  const seed = seedDemo(store, { operatorName: 'Dane', clock });
  return { dir, store, seed, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('a stored card (lines wrapped in **) with two run blocks gives two linked files; fenced, quoted and unbannered words add none', () => {
  const got = handoffsFromCard(card(block(C1, 'docs/SQL/a.sql'), block(C1, 'docs/SQL/b%20c.sql')));
  assert.deepEqual(got.blocks.map((b) => [b.file, b.ref, b.repo]), [['docs/SQL/a.sql', C1, 'o/r'], ['docs/SQL/b c.sql', C1, 'o/r']]);
  assert.deepEqual(got.named, [], 'the fenced words before the banner name nothing');
  assert.deepEqual(handoffsFromCard(`Plain note about docs/SQL/x.sql\n\n${block(C1, 'docs/SQL/x.sql')}`), { blocks: [], named: [] }, 'no banner, no card');
  const quoted = handoffsFromCard(card('> run docs/SQL/old.sql\n\nAlso `docs/SQL/code.sql` and a fence:\n```\ndocs/SQL/fenced.sql\n```\n'));
  assert.deepEqual(quoted.named, ['docs/SQL/code.sql'], 'a quoted line and a fence are not requests');
});

test('a file only named in the words is listed with no link, and a bare name matching a block is not a second row', () => {
  const got = handoffsFromCard(card(block(C1, 'docs/SQL/a.sql'), 'Then run docs/SQL/words_only.sql and a.sql too.\n'));
  assert.deepEqual(got.named, ['docs/SQL/words_only.sql'], 'a.sql is the block\'s own file');
});

test('the list: rows newest first, one row per file with the newest link and ticket, a human\'s and a plain loop comment add none, scoped to the reader', () => {
  const w = world();
  try {
    const { store, seed } = w;
    const alpha = store.listTickets('alpha')[0].id;
    const other = store.fileTicket({ project: 'alpha', actor: seed.loop.id, name: 'Second ticket', status: 'queued' }).id;
    store.postComment({ ticket: alpha, author: seed.loop.id, body: card(block(C1, 'docs/SQL/a.sql'), block(C1, 'docs/SQL/b.sql')) });
    store.postComment({ ticket: other, author: seed.loop.id, body: card(block(C2, 'docs/SQL/a.sql'), 'Named only: docs/SQL/words.sql\n') });
    store.postComment({ ticket: alpha, author: seed.operator.id, body: card(block(C1, 'docs/SQL/human.sql')) });
    store.postComment({ ticket: alpha, author: seed.loop.id, body: `I looked at docs/SQL/plain.sql\n${block(C1, 'docs/SQL/plain.sql')}` });
    const list = sqlHandoffsOf(store, { only: null });
    const betaBox = list.projects.find((p) => p.slug === 'beta');
    assert.equal(betaBox, undefined, 'a project with no file has no box');
    const box = list.projects.find((p) => p.slug === 'alpha');
    const files = box.files.map((f) => [f.path, f.linked, f.ref, f.ticket]);
    assert.ok(files.some(([p, l, r, t]) => p === 'docs/SQL/a.sql' && l && r === C2 && t === other), 'the newer card wins the shared file');
    assert.ok(files.some(([p, l]) => p === 'docs/SQL/b.sql' && l));
    assert.ok(files.some(([p, l]) => p === 'docs/SQL/words.sql' && !l));
    assert.equal(files.filter(([p]) => p === 'docs/SQL/a.sql').length, 1, 'one row per file');
    assert.ok(!files.some(([p]) => /human|plain|quoted/.test(p)));
    assert.equal(box.files.find((f) => !f.linked).link, null);
    // The reader sees only their own projects.
    assert.deepEqual(sqlHandoffsOf(store, { only: new Set(['beta']) }).projects, []);
    // Nothing on it says a file has run.
    assert.doesNotMatch(renderSqlHandoffs(list), /\b(Applied|Done|Not Run|Already Run)\b/);
    assert.match(renderSqlHandoffs(list), /The tracker does not record which you ran\./);
  } finally { w.cleanup(); }
});

test('the production line says what the report says, that the check stopped, or that there is none', () => {
  assert.match(productionSqlLine(null), /No production check is set up for this project, so the tracker cannot tell which of these have run\./);
  assert.match(productionSqlLine({ state: 'alarm', note: 'two waiting', at: '2026-12-01T00:00:00Z', stale: true }), /The check has stopped reporting/);
  assert.match(productionSqlLine({ state: 'ok', note: 'all run', at: '2026-12-01T00:00:00Z', stale: false }), /Production check: ok\. all run/);
});

test('the tab draws escaped words, copy icons only for linked rows, and says plainly when empty', () => {
  const html = renderSqlHandoffs({ projects: [{ slug: 'x', name: '<b>X</b>', openUrl: null, production: null, files: [
    { path: 'd/a.sql', name: 'a.sql', linked: true, link: `https://github.com/o/r/blob/${C1}/d/a.sql`, ref: C1, repo: 'o/r', ticket: 'X-1', ticketName: '<i>t</i>', at: '2026-12-01T00:00:00Z' },
    { path: 'd/w.sql', name: 'w.sql', linked: false, link: null, ref: null, repo: null, ticket: 'X-2', ticketName: 'n', at: '2026-12-01T00:00:00Z' },
  ] }] });
  assert.doesNotMatch(html, /<b>X<\/b>|<i>t<\/i>/);
  assert.equal((html.match(/data-copy-sql/g) ?? []).length, 1);
  assert.match(html, /Named on the card, no link/);
  assert.match(html, /No Supabase address yet\. <a href="\/projects\/x\/edit">/);
  assert.match(renderSqlHandoffs({ projects: [] }), /No SQL files yet/);
});

test('Open Supabase: a project-only address opens its SQL editor, a deeper one is used as it is', () => {
  assert.equal(supabaseOpenUrl('https://supabase.com/dashboard/project/abc'), 'https://supabase.com/dashboard/project/abc/sql/new');
  assert.equal(supabaseOpenUrl('https://supabase.com/dashboard/project/abc/editor'), 'https://supabase.com/dashboard/project/abc/editor');
  assert.equal(supabaseOpenUrl(null), null);
});

test('a project\'s Supabase address is stored read back, and an address that is not a Supabase project is refused', () => {
  const w = world();
  try {
    const { store } = w;
    assert.equal(store.updateProject('beta', { supabaseUrl: 'https://supabase.com/dashboard/project/abc123' }).supabaseUrl, 'https://supabase.com/dashboard/project/abc123');
    for (const bad of ['http://supabase.com/dashboard/project/abc', 'https://evil.example/dashboard/project/abc', 'https://supabase.com/dashboard', 'https://supabase.com.evil.example/dashboard/project/a', 'https://supabase.com/dashboard/project/a#x', 'https://u:p@supabase.com/dashboard/project/a', 'not a url']) {
      assert.throws(() => store.updateProject('beta', { supabaseUrl: bad }), { code: 'bad-supabase-address' }, bad);
    }
    assert.equal(store.updateProject('beta', { supabaseUrl: '' }).supabaseUrl, null);
  } finally { w.cleanup(); }
});

test('the server lists files, serves only a listed file at its card\'s commit, refuses the rest, and says so when GitHub cannot be read', async () => {
  const w = world();
  const reads = [];
  const server = await startServer({ store: w.store, port: 0, readSqlFile: async (q) => { reads.push(q); return q.path === 'docs/SQL/gone.sql' ? null : `-- sql of ${q.path}\n`; } });
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, token = w.seed.token) => { const r = await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, body: await r.json() }; };
  try {
    const alpha = w.store.listTickets('alpha')[0].id;
    w.store.postComment({ ticket: alpha, author: w.seed.loop.id, body: card(block(C1, 'docs/SQL/a.sql'), block(C1, 'docs/SQL/gone.sql')) });
    const list = await call('/sql-handoffs');
    assert.equal(list.status, 200);
    assert.ok(list.body.projects.find((p) => p.slug === 'alpha').files.some((f) => f.path === 'docs/SQL/a.sql'));
    const ok = await call(`/sql-handoffs/file?project=alpha&path=${encodeURIComponent('docs/SQL/a.sql')}&ref=${C1}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.text, '-- sql of docs/SQL/a.sql\n');
    assert.deepEqual(reads.at(-1), { repo: 'o/r', path: 'docs/SQL/a.sql', ref: C1 });
    const before = reads.length;
    for (const q of [`project=alpha&path=${encodeURIComponent('docs/SQL/a.sql')}&ref=${C2}`, `project=alpha&path=${encodeURIComponent('../secret.sql')}&ref=${C1}`, `project=alpha&path=${encodeURIComponent('docs/SQL/nope.sql')}&ref=main`]) {
      assert.equal((await call(`/sql-handoffs/file?${q}`)).status, 404, q);
    }
    assert.equal((await call(`/sql-handoffs/file?project=nope&path=docs/SQL/a.sql&ref=${C1}`)).status, 404);
    assert.equal(reads.length, before, 'nothing off the list was read');
    const failed = await call(`/sql-handoffs/file?project=alpha&path=${encodeURIComponent('docs/SQL/gone.sql')}&ref=${C1}`);
    assert.equal(failed.status, 502);
    assert.match(failed.body.message, /nothing was copied/);
    assert.equal((await fetch(`${url}/sql-handoffs`)).status, 401);
  } finally { await new Promise((r) => server.close(r)); w.cleanup(); }
});

test('listedFile finds a linked file by exact path and commit only', () => {
  const list = { projects: [{ slug: 'a', files: [{ linked: true, path: 'd/x.sql', ref: C1 }, { linked: false, path: 'd/w.sql', ref: null }] }] };
  assert.ok(listedFile(list, 'a', 'd/x.sql', C1));
  assert.equal(listedFile(list, 'a', 'd/x.sql', C2), null);
  assert.equal(listedFile(list, 'a', 'd/w.sql', ''), null, 'a named-only file has nothing to read');
  assert.equal(listedFile(list, 'b', 'd/x.sql', C1), null);
});

test('ghFileText asks gh for the raw file at the commit, and answers null for a bad name, a failure or an empty file', async () => {
  const calls = [];
  const run = (cmd, args, opts, cb) => { calls.push([cmd, args]); cb(null, 'select 1;\n'); };
  const read = ghFileText({ run });
  assert.equal(await read({ repo: 'o/r', path: 'docs/SQL/a b.sql', ref: C1 }), 'select 1;\n');
  assert.deepEqual(calls[0][1].slice(-1), [`repos/o/r/contents/docs/SQL/a%20b.sql?ref=${C1}`]);
  assert.ok(calls[0][1].includes('Accept: application/vnd.github.raw'));
  for (const q of [{ repo: 'o', path: 'a.sql', ref: C1 }, { repo: 'o/r', path: '../a.sql', ref: C1 }, { repo: 'o/r', path: 'a.sql', ref: 'a-branch' }]) assert.equal(await read(q), null);
  assert.equal(calls.length, 1, 'a refused name never reaches gh');
  assert.equal(await ghFileText({ run: (c, a, o, cb) => cb(new Error('no')) })({ repo: 'o/r', path: 'a.sql', ref: C1 }), null);
  assert.equal(await ghFileText({ run: (c, a, o, cb) => cb(null, '') })({ repo: 'o/r', path: 'a.sql', ref: C1 }), null);
});

test('a path named twice in one card, or a full path and its bare name, is one row, in the card\'s order', () => {
  const got = handoffsFromCard(card('Run docs/SQL/2.sql then docs/SQL/1.sql, then 1.sql again and docs/SQL/1.sql.\n'));
  assert.deepEqual(got.named, ['docs/SQL/2.sql', 'docs/SQL/1.sql']);
  const bare = handoffsFromCard(card('Run docs/SQL/x.sql and later x.sql.\n'));
  assert.equal(bare.named.length, 1, 'a bare name matching a named path is not a second row');
});

test('a link typed with capitals in the host still reads, and never throws', () => {
  const body = card(block(C1, 'docs/SQL/a.sql').replace('https://github.com/', 'https://GitHub.com/'));
  assert.deepEqual(handoffsFromCard(body).blocks.map((b) => [b.file, b.repo]), [['docs/SQL/a.sql', 'o/r']]);
});

test('across cards a bare name merges with the full path, and a later card in words takes the ticket and time but keeps the link', () => {
  const w = world();
  try {
    const { store, seed } = w;
    const first = store.listTickets('alpha')[0].id;
    const later = store.fileTicket({ project: 'alpha', actor: seed.loop.id, name: 'Later ticket', status: 'queued' }).id;
    store.postComment({ ticket: first, author: seed.loop.id, body: card(block(C1, 'docs/SQL/a.sql'), block(C1, 'docs/SQL/z.sql')) });
    store.postComment({ ticket: later, author: seed.loop.id, body: card('Run docs/SQL/a.sql again, and z.sql.\n') });
    store.postComment({ ticket: later, author: seed.loop.id, body: card('Also 2.sql, then 1.sql.\n') });
    const files = sqlHandoffsOf(store, { only: null }).projects.find((p) => p.slug === 'alpha').files;
    assert.equal(files.filter((f) => f.name === 'a.sql').length, 1);
    const a = files.find((f) => f.name === 'a.sql');
    assert.equal(a.ticket, later, 'the newest card that asked');
    assert.ok(a.linked && a.ref === C1, 'the link stays from the run block');
    assert.deepEqual(files.map((f) => f.name).slice(0, 2), ['2.sql', '1.sql'], 'a card\'s files keep its order');
  } finally { w.cleanup(); }
});
