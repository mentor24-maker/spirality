import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { startServer } from './server.mjs';
import { filmState, findFilm, noteEnded, readRange, startFilm } from './films.mjs';

const DEMO_FILM = fileURLToPath(new URL('./demoFilm.mjs', import.meta.url));
const NOW = Date.now();

/** A films folder with one kept film (`size` bytes of 0..255) and, optionally, a status file. */
function folder({ status = null, size = 1000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'films-'));
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 256;
  const info = { madeBy: 'pipeline-video', madeAt: '2026-12-29T10:00:00.000Z', file: 'pipeline-one.mp4', caption: 'Alpha, 12/1 to 12/7', project: 'alpha', type: null, from: '2026-12-01', to: '2026-12-07', all: false, closingCount: 4, seconds: 60, bytes: size };
  writeFileSync(join(dir, 'pipeline-one.mp4'), bytes);
  writeFileSync(join(dir, 'pipeline-one.json'), JSON.stringify(info));
  if (status) writeFileSync(join(dir, 'status.json'), JSON.stringify({ ...status, at: status.at ?? new Date(NOW).toISOString() }));
  return { dir, bytes };
}

test('a Range header: a part, an open end, a tail, the whole file when unreadable, and unsatisfiable outside the file', () => {
  assert.deepEqual(readRange('bytes=0-9', 100), { start: 0, end: 9 });
  assert.deepEqual(readRange('bytes=90-', 100), { start: 90, end: 99 });
  assert.deepEqual(readRange('bytes=90-500', 100), { start: 90, end: 99 });
  assert.deepEqual(readRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(readRange(undefined, 100), null);
  assert.equal(readRange('pages=1-2', 100), null);
  assert.equal(readRange('bytes=100-', 100), 'unsatisfiable');
  assert.equal(readRange('bytes=500-600', 100), 'unsatisfiable');
  assert.equal(readRange('bytes=9-2', 100), 'unsatisfiable');
});

test('the state: making with a live run, a dead run is failed with the log\'s last line, failed keeps its reason, done lists the film', () => {
  const live = folder({ status: { state: 'making', percent: 42, filters: { project: 'alpha' }, at: new Date(NOW - 3_600_000).toISOString() } });
  writeFileSync(join(live.dir, '.lock'), '4242 Wed Dec 30 10:00:00 2026');
  assert.equal(filmState(live.dir, { now: () => NOW, isAlive: () => true, startedOf: () => 'Wed Dec 30 10:00:00 2026' }).making.percent, 42);
  // The same lock, a different program on that id after a restart: dead.
  // A progress line in the ordinary log is never the reason; the error stream's first line is.
  writeFileSync(join(live.dir, 'last-run.log'), 'Drawing Alpha, Dec 1 to Dec 7: 120 tasks, 60 seconds of history, 3 browsers.\n');
  const killed = filmState(live.dir, { now: () => NOW, isAlive: () => true, startedOf: () => 'Thu Dec 31 10:00:00 2026' });
  assert.equal(killed.making, null);
  assert.equal(killed.failed.reason, 'The film run stopped before it finished.');
  writeFileSync(join(live.dir, 'last-error.log'), 'FAILED: only 1.0 GB of disk is free, and a film needs 3.\n');
  const dead = filmState(live.dir, { now: () => NOW, isAlive: () => true, startedOf: () => 'Thu Dec 31 10:00:00 2026' });
  assert.equal(dead.making, null);
  assert.match(dead.failed.reason, /^only 1\.0 GB of disk/);
  const failed = folder({ status: { state: 'failed', percent: 0, reason: 'The film\'s numbers do not match.' } });
  assert.equal(filmState(failed.dir).failed.reason, 'The film\'s numbers do not match.');
  const done = folder({ status: { state: 'done', percent: 100 } });
  const s = filmState(done.dir);
  assert.equal(s.making, null);
  assert.equal(s.failed, null);
  assert.equal(s.films[0].id, 'pipeline-one');
  assert.equal(s.films[0].project, 'alpha');
});

test('a film is found by its id from the kept list, never by a path', () => {
  const { dir } = folder();
  assert.equal(findFilm(dir, 'pipeline-one').size, 1000);
  for (const bad of ['..', '../pipeline-one', 'pipeline-one/../x', 'a/b', 'pipeline-two', '', null, '.lock', 'status']) assert.equal(findFilm(dir, bad), null, String(bad));
});

test('starting runs the command with an argument list, All Time as --all, and refuses a second start and bad filters', () => {
  const dir = mkdtempSync(join(tmpdir(), 'films-'));
  const calls = [];
  const spawnIt = (command, args, options) => { calls.push({ command, args, options }); return { pid: 31337, on() {}, unref() {} }; };
  const projects = [{ slug: 'alpha' }];
  const run = (filters) => startFilm(dir, { filters, db: '/x/tracker.db', projects, now: () => NOW, spawnIt, isAlive: () => true });
  run({ project: 'alpha', type: 'fix', from: '2026-12-01', to: '2026-12-07', all: false });
  assert.ok(Array.isArray(calls[0].args), 'an argument list, never a shell string');
  assert.deepEqual(calls[0].args.slice(2), ['--project', 'alpha', '--type', 'fix', '--from', '2026-12-01', '--to', '2026-12-07']);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.env.TRACKER_DB, '/x/tracker.db');
  assert.match(calls[0].options.env.PATH, /\/opt\/homebrew\/bin/);
  // One is being made now (the starting note is fresh).
  assert.throws(() => run({ all: true }), (err) => err.status === 409 && /already being made/.test(err.message));
  assert.equal(calls.length, 1);
  rmSync(join(dir, 'status.json'));
  run({ all: true });
  assert.deepEqual(calls[1].args.slice(2), ['--all']);
  rmSync(join(dir, 'status.json'));
  for (const bad of [{ project: 'nope', all: true }, { type: 'wrong', all: true }, { from: '2026-12-07', to: '2026-12-01' }, { from: '2026-12-01' }, { from: '2027-01-01', to: '2027-01-02' }]) {
    assert.throws(() => run(bad), (err) => err.status === 400, JSON.stringify(bad));
  }
  assert.equal(calls.length, 2);
});

test('a start is refused while the last run still holds its lock, even when its status already says done', () => {
  const dir = mkdtempSync(join(tmpdir(), 'films-'));
  writeFileSync(join(dir, 'status.json'), JSON.stringify({ state: 'done', percent: 100, at: new Date(NOW).toISOString() }));
  writeFileSync(join(dir, '.lock'), '4242 Wed Dec 30 10:00:00 2026');
  const calls = [];
  const spawnIt = (c, a) => { calls.push(a); return { pid: 1, on() {}, unref() {} }; };
  const run = () => startFilm(dir, { filters: { all: true }, db: '/x/t.db', projects: [], now: () => NOW, spawnIt, isAlive: () => true, startedOf: () => 'Wed Dec 30 10:00:00 2026' });
  assert.throws(run, (err) => err.status === 409 && /already being made/.test(err.message));
  assert.equal(calls.length, 0);
  rmSync(join(dir, '.lock'));
  run();
  assert.equal(calls.length, 1);
});

test('the end of a film is logged once by whichever server notices, even one that did not start the run', () => {
  const lines = [];
  const log = (l) => lines.push(l);
  const done = folder({ status: { state: 'done', percent: 100, file: 'pipeline-one.mp4', filters: { project: 'alpha', from: '2026-12-01', to: '2026-12-07' } } });
  assert.equal(noteEnded(done.dir, { log, now: () => NOW }), true);
  assert.equal(noteEnded(done.dir, { log, now: () => NOW }), false, 'a second look says nothing');
  assert.match(lines[0], /^film finished alpha, any type, 2026-12-01 to 2026-12-07 -> pipeline-one$/);
  const failed = folder({ status: { state: 'failed', reason: 'No disk.', filters: { all: true } } });
  noteEnded(failed.dir, { log, now: () => NOW });
  assert.match(lines[1], /^film failed all projects, any type, All Time: No disk\.$/);
  const going = folder({ status: { state: 'making', percent: 5, filters: { all: true } } });
  writeFileSync(join(going.dir, '.lock'), '4242 x');
  assert.equal(noteEnded(going.dir, { log, now: () => NOW, isAlive: () => true, startedOf: () => 'x' }), false, 'a run still going has no end yet');
  assert.equal(lines.length, 2);
});

/** A tracker with an admin, an editor, a loop and a folder holding one kept film. */
async function tracker() {
  const dir = mkdtempSync(join(tmpdir(), 'films-server-'));
  const store = openStore(join(dir, 'tracker.db'));
  const admin = store.createActor({ kind: 'human', name: 'Boss' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const editor = store.createActor({ kind: 'human', name: 'Eddie' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: admin.id });
  store.setRole({ actor: editor.id, role: 'editor', by: admin.id });
  store.addMember({ project: 'alpha', actor: editor.id, by: admin.id });
  const tokens = { admin: store.issueToken(admin.id), machine: store.issueToken(machine.id), editor: store.issueToken(editor.id) };
  const kept = folder();
  const lines = [];
  const servers = [];
  const serve = async (films) => {
    const server = await startServer({ store, port: 0, log: (l) => lines.push(l), now: () => NOW, films });
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  };
  const films = { dir: kept.dir, db: join(dir, 'tracker.db'), script: DEMO_FILM };
  const base = await serve(films);
  const call = async (method, path, { token = tokens.admin, body, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, bytes, json: () => JSON.parse(bytes.toString('utf8')) };
  };
  const done = async () => {
    await Promise.all(servers.map((s) => new Promise((r) => { s.close(r); s.closeAllConnections?.(); })));
    store.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(kept.dir, { recursive: true, force: true });
  };
  const stop = (n) => new Promise((r) => { servers[n].close(r); servers[n].closeAllConnections?.(); });
  return { call, tokens, kept, films, serve, lines, done, stop };
}

test('all four calls refuse a member, a machine sign-in and someone signed out, and read nothing', async () => {
  const t = await tracker();
  try {
    const calls = [['GET', '/films'], ['POST', '/films', { all: true }], ['GET', '/films/pipeline-one/play'], ['GET', '/films/pipeline-one/download']];
    for (const [method, path, body] of calls) {
      for (const who of ['editor', 'machine']) {
        const r = await t.call(method, path, { token: t.tokens[who], body });
        assert.equal(r.status, 403, `${who} ${method} ${path}`);
        assert.equal(r.json().error, 'admin-only');
      }
      const out = await t.call(method, path, { token: null, body });
      assert.equal(out.status, 401, `signed out ${method} ${path}`);
    }
    assert.deepEqual(filmState(t.kept.dir).making, null, 'nothing was started');
  } finally { await t.done(); }
});

test('an admin plays a part of a film (206 with only that part), the whole one, a part outside it (416) and a download', async () => {
  const t = await tracker();
  try {
    const listed = (await t.call('GET', '/films')).json();
    assert.equal(listed.films[0].id, 'pipeline-one');
    const part = await t.call('GET', '/films/pipeline-one/play', { headers: { range: 'bytes=10-19' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000');
    assert.equal(part.headers.get('content-type'), 'video/mp4');
    assert.deepEqual([...part.bytes], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const whole = await t.call('GET', '/films/pipeline-one/play');
    assert.equal(whole.status, 200);
    assert.equal(whole.bytes.length, 1000);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    const past = await t.call('GET', '/films/pipeline-one/play', { headers: { range: 'bytes=5000-6000' } });
    assert.equal(past.status, 416);
    assert.equal(past.headers.get('content-range'), 'bytes */1000');
    const saved = await t.call('GET', '/films/pipeline-one/download');
    assert.equal(saved.status, 200);
    assert.match(saved.headers.get('content-disposition'), /attachment; filename="pipeline-one\.mp4"/);
  } finally { await t.done(); }
});

test('an unknown film id, or one with .. or a slash in it, is a 404 and reads nothing', async () => {
  const t = await tracker();
  try {
    for (const id of ['nope', '..', 'a..b', '..%2Fstatus', 'x%2Fy', '%2e%2e']) {
      const r = await t.call('GET', `/films/${id}/play`);
      assert.equal(r.status, 404, id);
    }
  } finally { await t.done(); }
});

test('the page may play video from the tracker itself, and nothing else in its security rule loosens', async () => {
  const t = await tracker();
  try {
    const res = await fetch(`${(await t.serve(t.films))}/reporting`, { headers: { accept: 'text/html' } });
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /media-src 'self';/);
    assert.match(csp, /script-src 'self'; style-src 'self'; connect-src 'self'/);
  } finally { await t.done(); }
});

test('a film is made by a separate run: the server can restart part-way and the next one still shows it, one at a time, then plays it', async () => {
  const t = await tracker();
  try {
    const start = await t.call('POST', '/films', { body: { project: 'alpha', from: '2026-12-01', to: '2026-12-07' } });
    assert.equal(start.status, 202, start.bytes.toString());
    // Changing the answer's filters afterwards changes nothing: the run was started with these.
    const second = await t.call('POST', '/films', { body: { all: true } });
    assert.equal(second.status, 409);
    assert.match(second.json().message, /already being made/);
    // The server stops part-way and a new one starts on the same folder, as after a merge: the film goes on and the new server reports it.
    await t.stop(0);
    const again = await t.serve(t.films);
    const seen = await fetch(`${again}/films`, { headers: { authorization: `Bearer ${t.tokens.admin}` } }).then((r) => r.json());
    assert.ok(seen.making, 'still being made');
    assert.equal(seen.making.filters.project, 'alpha');
    const until = Date.now() + 30_000;
    let state = seen;
    while (state.making && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 400));
      state = await fetch(`${again}/films`, { headers: { authorization: `Bearer ${t.tokens.admin}` } }).then((r) => r.json());
    }
    assert.equal(state.making, null, 'it finished');
    assert.equal(state.failed, null);
    const made = state.films.find((x) => x.id.startsWith('pipeline-demo-'));
    assert.ok(made, 'the new film is listed');
    assert.equal(made.project, 'alpha');
    const played = await fetch(`${again}/films/${made.id}/play`, { headers: { authorization: `Bearer ${t.tokens.admin}`, range: 'bytes=0-7' } });
    assert.equal(played.status, 206);
    assert.equal((await played.arrayBuffer()).byteLength, 8);
    assert.ok(t.lines.some((l) => /film started alpha, any type, 2026-12-01 to 2026-12-07/.test(l)), 'the start is a line in the log');
    // The run ends a moment after its last status note, so the finish line may follow the state by a beat.
    for (let i = 0; i < 30 && !t.lines.some((l) => /film finished alpha/.test(l)); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(t.lines.some((l) => /film finished alpha/.test(l)), 'the finish is a line in the log');
  } finally { await t.done(); }
});

test('a start with filters that cannot be used is a 400 in plain words', async () => {
  const t = await tracker();
  try {
    const r = await t.call('POST', '/films', { body: { project: 'alpha', from: '2026-12-09', to: '2026-12-01' } });
    assert.equal(r.status, 400);
    assert.match(r.json().message, /after the end date/);
  } finally { await t.done(); }
});

