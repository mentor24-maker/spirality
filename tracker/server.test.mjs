import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { openStore, StoreError } from './store.mjs';
import { mountainDate } from './progressReport.mjs';
import { SOURCE as IMPORT_SOURCE } from './import.mjs';
import { createAccountSwitch } from './claudeAccountSwitch.mjs';
import { startServer, keepServing, settingsFromEnv, setupSettingsOf, viaPublicAddress, failureCounter, outsidePageUrl, loadClaudeToken, usageWeekStart, usageByAccount } from './server.mjs';
import { DANE_FIELDS, STEPS } from '../scripts/onboard/onboard.mjs';
import loopStatuses from '../lib/loopStatuses.js';
import scratchGit from '../lib/scratchGit.js';
import mergeOnComment from '../lib/mergeOnComment.js';

/**
 * A fresh store in a temporary file, an operator and a loop each holding a
 * token, one project, and a server on a free port. Every log line the server
 * writes is kept in `lines`.
 */
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-server-'));
  const path = join(dir, 'tracker.db');
  const store = openStore(path);
  const human = store.createActor({ kind: 'human', name: 'Operator' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const humanToken = store.issueToken(human.id);
  const machineToken = store.issueToken(machine.id);
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  const lines = [];
  const servers = [];
  const stores = [store];
  async function serve(s = store, options = {}) {
    const server = await startServer({ store: s, port: 0, log: (line) => lines.push(line), ...options });
    servers.push(server);
    return `http://127.0.0.1:${server.address().port}`;
  }
  const base = await serve();
  /** Call the API; answers `{ status, body, text }`. */
  async function call(method, path, { token = machineToken, body, at = base } = {}) {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${at}${path}`, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  }
  async function cleanup() {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
    for (const s of stores) s.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return { dir, path, store, stores, human, machine, humanToken, machineToken, lines, serve, call, cleanup, tokens: [humanToken, machineToken] };
}

/** Send one raw HTTP/1.0 request line to `base` (fetch would tidy the address first); answers everything the server wrote. */
function rawRequest(base, line) {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(port), '127.0.0.1', () => socket.write(`${line}\r\nHost: 127.0.0.1\r\n\r\n`));
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (d) => { text += d; });
    socket.on('end', () => resolve(text));
    socket.on('error', reject);
  });
}

test('a malformed address (//[) is answered 400 bad-address and logged, and the tracker keeps answering', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    for (const method of ['GET', 'POST']) {
      const text = await rawRequest(base, `${method} //[ HTTP/1.0`);
      assert.match(text.split('\r\n')[0], /^HTTP\/1\.1 400 Bad Request$/, text);
      const body = JSON.parse(text.slice(text.indexOf('\r\n\r\n') + 4));
      assert.equal(body.error, 'bad-address');
      assert.match(body.message, /could not be read/);
      assert.ok(f.lines.some((l) => l === `${method} //[ 400 actor=-`), f.lines.join('\n'));
    }
    // A query on an unreadable address never reaches the log.
    await rawRequest(base, 'GET //[?token=secret-value HTTP/1.0');
    assert.ok(!f.lines.some((l) => l.includes('secret-value')), f.lines.join('\n'));
    const me = await f.call('GET', '/me', { at: base });
    assert.equal(me.status, 200);
  } finally {
    await f.cleanup();
  }
});

test('malformed: a rejection after the reply has gone (a failing notifier) is logged and the server stays up', async () => {
  const f = await fixture();
  try {
    const notifier = { afterWrite: async () => { throw new Error('mail door fell over'); } };
    const base = await f.serve(f.store, { notifier });
    const filed = await f.call('POST', '/projects/alpha/tickets', { at: base, body: { name: 'One ticket', status: 'Queued' } });
    assert.equal(filed.status, 201);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(f.lines.some((l) => /^error POST \/projects\/alpha\/tickets \(outside the request's own error handling\): mail door fell over$/.test(l)), f.lines.join('\n'));
    const me = await f.call('GET', '/me', { at: base });
    assert.equal(me.status, 200);
  } finally {
    await f.cleanup();
  }
});

test('malformed: keepServing answers 500 when nothing was sent, cuts off a started reply, and the server keeps answering', async () => {
  const lines = [];
  let mode = 'throw-before';
  const server = createServer(keepServing(async (req, res) => {
    if (mode === 'throw-before') throw new Error('broke before answering');
    if (mode === 'throw-after-start') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('half');
      throw new Error('broke mid-answer');
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('fine');
  }, (line) => lines.push(line)));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const first = await fetch(`${base}/x?token=secret-value`);
    assert.equal(first.status, 500);
    assert.equal((await first.json()).error, 'internal');
    mode = 'throw-after-start';
    await assert.rejects(fetch(`${base}/y`).then((r) => r.text()));
    mode = 'fine';
    const ok = await fetch(`${base}/z`);
    assert.equal(await ok.text(), 'fine');
    assert.deepEqual(lines, [
      "error GET /x (outside the request's own error handling): broke before answering",
      "error GET /y (outside the request's own error handling): broke mid-answer",
    ]);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('GET /me names the token\'s own actor, for a loop and for a person', async () => {
  const f = await fixture();
  try {
    const me = await f.call('GET', '/me');
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, f.machine);
    const human = await f.call('GET', '/me', { token: f.humanToken });
    assert.deepEqual(human.body, f.human);
  } finally { await f.cleanup(); }
});

test('GET /actors/:id names an actor (never its token); an unknown or malformed id is 404', async () => {
  const f = await fixture();
  try {
    const human = await f.call('GET', `/actors/${f.human.id}`);
    assert.equal(human.status, 200);
    assert.deepEqual(human.body, f.human);
    for (const token of f.tokens) assert.ok(!human.text.includes(token));
    assert.equal((await f.call('GET', '/actors/999')).status, 404);
    assert.equal((await f.call('GET', '/actors/1x')).status, 404);
    assert.equal((await f.call('GET', `/actors/${f.human.id}`, { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('no token and a wrong token both get 401, on reads and on writes, and nothing is written', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    for (const token of [null, 'wrong-token', `${f.machineToken}x`]) {
      assert.equal((await f.call('GET', '/me', { token })).status, 401);
      assert.equal((await f.call('GET', '/projects/alpha/tickets', { token })).status, 401);
      assert.equal((await f.call('GET', '/reports', { token })).status, 401);
      assert.equal((await f.call('PATCH', `/tickets/${t.id}`, { token, body: { status: 'building' } })).status, 401);
      assert.equal((await f.call('POST', `/tickets/${t.id}/comments`, { token, body: { body: 'hi' } })).status, 401);
      assert.equal((await f.call('POST', '/projects/alpha/tickets', { token, body: { name: 'y', status: 'queued' } })).status, 401);
      assert.equal((await f.call('DELETE', `/tickets/${t.id}`, { token })).status, 401);
    }
    const after = f.store.getTicket(t.id);
    assert.equal(after.status, 'queued');
    assert.equal(after.version, 1);
    assert.equal(f.store.listComments(t.id).length, 0);
    assert.equal(f.store.listTickets('alpha').length, 1);
  } finally { await f.cleanup(); }
});

test('POST /projects/:slug/tickets files a ticket under the caller, and GET lists the queue with its filters', async () => {
  const f = await fixture();
  try {
    const a = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'First', status: 'Queued', priority: 'high', tags: ['tracker'], description: 'the spec' } });
    assert.equal(a.status, 201);
    assert.equal(a.body.id, 'AL-1');
    assert.equal(a.body.description, 'the spec');
    await f.call('POST', '/projects/alpha/tickets', { body: { name: 'Second', status: 'live' } });
    await f.call('POST', '/projects/alpha/tickets', { body: { name: 'Third', status: 'in review' } });

    const all = await f.call('GET', '/projects/alpha/tickets');
    assert.equal(all.status, 200);
    assert.deepEqual(all.body.tickets.map((t) => t.id), ['AL-1', 'AL-2', 'AL-3']);
    const open = await f.call('GET', '/projects/alpha/tickets?open=true');
    assert.deepEqual(open.body.tickets.map((t) => t.id), ['AL-1', 'AL-3']);
    const queued = await f.call('GET', '/projects/alpha/tickets?status=Queued');
    assert.deepEqual(queued.body.tickets.map((t) => t.id), ['AL-1']);
    const review = await f.call('GET', `/projects/alpha/tickets?status=${encodeURIComponent('In review')}&open=1`);
    assert.deepEqual(review.body.tickets.map((t) => t.id), ['AL-3']);

    // The filer recorded in the history is the token's actor.
    assert.equal(f.store.listEvents('AL-1')[0].actor, f.machine.id);
  } finally { await f.cleanup(); }
});

/**
 * A stand-in `claude` for the title suggester: it saves its arguments and
 * standard input beside itself, then runs `body` (plain Node).
 */
function stubClaude(dir, name, body) {
  const command = join(dir, name);
  writeFileSync(command, `#!/usr/bin/env node
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  require('node:fs').writeFileSync(${JSON.stringify(`${command}.seen.json`)}, JSON.stringify({ args: process.argv.slice(2), input }));
  ${body}
});
`);
  chmodSync(command, 0o755);
  return { command, seen: () => (existsSync(`${command}.seen.json`) ? JSON.parse(readFileSync(`${command}.seen.json`, 'utf8')) : null) };
}

test('POST /projects/:slug/tickets/suggest-titles answers five titles from a stub claude, and writes nothing', async () => {
  const f = await fixture();
  try {
    const five = ['Add a title suggester', 'Suggest titles from a description', 'Offer five titles on Add Task', 'Let the tracker name tasks', 'Show title choices when adding'];
    const good = stubClaude(f.dir, 'good', `process.stdout.write(${JSON.stringify(five.join('\n'))});`);
    const three = stubClaude(f.dir, 'three', `process.stdout.write('a\\nb\\nc\\n');`);
    const silent = stubClaude(f.dir, 'silent', '');
    const hang = stubClaude(f.dir, 'hang', 'setInterval(() => {}, 1000);');
    // Each stub is a new Node process, slow to start on a busy machine: the
    // ones meant to answer get several seconds, like the rest of this file.
    // Only the hang case keeps a short budget, since its point is the cut-off.
    const at = (command, extra = {}) => f.serve(f.store, { claudeCommand: command, suggestTimeoutMs: 5000, ...extra });
    const path = '/projects/alpha/tickets/suggest-titles';
    f.store.fileTicket({ project: 'alpha', name: 'Existing', status: 'queued', actor: f.machine.id });
    const before = JSON.stringify([f.store.listTickets('alpha'), f.store.listEvents('AL-1')]);

    const goodAt = await at(good.command);
    const ok = await f.call('POST', path, { at: goodAt, token: f.humanToken, body: { description: 'On the Add Task form, suggest titles: quokka-77', title: 'Title helper' } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body, { titles: five });
    const seen = good.seen();
    assert.equal(seen.input, 'Description: On the Add Task form, suggest titles: quokka-77\nTitle: Title helper\n', 'the words arrive on standard input');
    assert.ok(!seen.args.some((a) => a.includes('quokka-77') || a.includes('Title helper')), `never in its arguments: ${JSON.stringify(seen.args)}`);
    assert.equal((await f.call('POST', path, { at: goodAt, body: { description: 'From a loop' } })).status, 200, 'a loop\'s token may ask too, as with /tickets/check');

    // Three lines, or nothing: a bad answer. A hang: stopped at the limit. No claude at all: 503.
    const r3 = await f.call('POST', path, { at: await at(three.command), body: { description: 'x' } });
    assert.equal(r3.status, 502, r3.text);
    assert.equal(r3.body.error, 'bad-answer');
    assert.match(r3.body.message, /Try again, or write your own/);
    assert.equal((await f.call('POST', path, { at: await at(silent.command), body: { description: 'x' } })).status, 502);
    const started = Date.now();
    const slow = await f.call('POST', path, { at: await at(hang.command, { suggestTimeoutMs: 400 }), body: { description: 'x' } });
    assert.equal(slow.status, 504, slow.text);
    assert.ok(Date.now() - started < 3000, 'answered at the limit');
    const none = await f.call('POST', path, { at: await at(join(f.dir, 'no-such-claude')), body: { description: 'x' } });
    assert.equal(none.status, 503, none.text);
    assert.equal(none.body.error, 'no-claude');
    assert.ok(f.lines.some((l) => l.includes('suggest-titles: no suggestions (no-claude)')), 'the log says why');

    // An empty description is 400 and runs nothing; so is a field it does not read, or words that are not text.
    const spy = stubClaude(f.dir, 'spy', `process.stdout.write(${JSON.stringify(five.join('\n'))});`);
    const spyAt = await at(spy.command);
    for (const body of [{}, { description: '' }, { description: '   ', title: 'Only a title' }]) {
      const r = await f.call('POST', path, { at: spyAt, body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, 'no-description');
    }
    assert.equal((await f.call('POST', path, { at: spyAt, body: { description: 'x', status: 'queued' } })).status, 400);
    assert.equal((await f.call('POST', path, { at: spyAt, body: { description: 7 } })).status, 400);
    assert.equal((await f.call('POST', path, { at: spyAt, body: { description: 'x', title: 7 } })).status, 400);
    assert.equal(spy.seen(), null, 'a refused call never runs claude');

    // No token, an unknown project.
    assert.equal((await f.call('POST', path, { at: spyAt, token: null, body: { description: 'x' } })).status, 401);
    assert.equal((await f.call('POST', '/projects/nowhere/tickets/suggest-titles', { at: spyAt, body: { description: 'x' } })).status, 404);
    assert.equal(spy.seen(), null);

    assert.equal(JSON.stringify([f.store.listTickets('alpha'), f.store.listEvents('AL-1')]), before, 'nothing was written');
  } finally { await f.cleanup(); }
});

/**
 * A stand-in `claude` that holds each run until the test lets it finish: it
 * reads the run's key from the description ("run:<key>"), notes that it
 * started, then waits for `release-<key>` beside itself and answers five
 * titles, or exits non-zero when `fail-<key>` is there too.
 */
function gatedClaude(dir, name) {
  const gate = join(dir, `${name}-gate`);
  mkdirSync(gate, { recursive: true });
  const five = ['Gate one', 'Gate two', 'Gate three', 'Gate four', 'Gate five'];
  const stub = stubClaude(dir, name, `
  const fs = require('node:fs');
  const path = require('node:path');
  const key = (input.match(/run:(\\w+)/) ?? [])[1] ?? 'none';
  const gate = ${JSON.stringify(gate)};
  fs.appendFileSync(path.join(gate, 'started'), key + '\\n');
  const wait = setInterval(() => {
    if (!fs.existsSync(path.join(gate, 'release-' + key))) return;
    clearInterval(wait);
    if (fs.existsSync(path.join(gate, 'fail-' + key))) { process.stderr.write('failed on purpose'); process.exit(1); }
    process.stdout.write(${JSON.stringify(five.join('\n'))});
  }, 20);`);
  const started = () => (existsSync(join(gate, 'started')) ? readFileSync(join(gate, 'started'), 'utf8').split('\n').filter(Boolean) : []);
  return {
    command: stub.command,
    five,
    started,
    /** Wait until the run named `key` has started `times` times. */
    async startedTimes(key, times = 1) {
      const until = Date.now() + 10000;
      while (started().filter((k) => k === key).length < times) {
        if (Date.now() > until) throw new Error(`run ${key} never started (${started().join(',')})`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    release(key, { fail = false } = {}) {
      if (fail) writeFileSync(join(gate, `fail-${key}`), '');
      writeFileSync(join(gate, `release-${key}`), '');
    },
  };
}

/** A person on project alpha, with a role, and their token. */
function memberOf(f, name, role = null) {
  const a = f.store.createActor({ kind: 'human', name });
  f.store.addMember({ project: 'alpha', actor: a.id, by: f.human.id });
  if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
  return { ...a, token: f.store.issueToken(a.id) };
}

const TITLES_PATH = '/projects/alpha/tickets/suggest-titles';

test('suggest-titles: the same person asking again while their run is going gets 429 busy, and claude starts once', async () => {
  const f = await fixture();
  try {
    const gate = gatedClaude(f.dir, 'same-person');
    const at = await f.serve(f.store, { claudeCommand: gate.command, suggestTimeoutMs: 10000 });
    const first = f.call('POST', TITLES_PATH, { at, token: f.humanToken, body: { description: 'run:a' } });
    await gate.startedTimes('a');
    const again = await f.call('POST', TITLES_PATH, { at, token: f.humanToken, body: { description: 'run:a' } });
    assert.equal(again.status, 429, again.text);
    assert.equal(again.body.error, 'busy');
    assert.equal(again.body.message, 'Titles are already being suggested for you. Wait for them, or try again in a moment.');
    assert.ok(f.lines.some((l) => l === `suggest-titles: busy (person) actor=${f.human.id}`), f.lines.join(' | '));
    gate.release('a');
    const done = await first;
    assert.equal(done.status, 200, done.text);
    assert.deepEqual(done.body.titles, gate.five);
    assert.deepEqual(gate.started(), ['a'], 'the second request ran nothing');
  } finally { await f.cleanup(); }
});

test('suggest-titles: with the cap reached, anyone else gets 429 busy and nothing runs; once a run ends a new one runs', async () => {
  const f = await fixture();
  try {
    const gate = gatedClaude(f.dir, 'cap');
    const at = await f.serve(f.store, { claudeCommand: gate.command, suggestTimeoutMs: 10000, titleRunCap: 2 });
    const carl = memberOf(f, 'Carl', 'contributor');
    const edna = memberOf(f, 'Edna', 'editor');
    const one = f.call('POST', TITLES_PATH, { at, token: f.humanToken, body: { description: 'run:one' } });
    const two = f.call('POST', TITLES_PATH, { at, token: carl.token, body: { description: 'run:two' } });
    await gate.startedTimes('one');
    await gate.startedTimes('two');
    const third = await f.call('POST', TITLES_PATH, { at, token: edna.token, body: { description: 'run:three' } });
    assert.equal(third.status, 429, third.text);
    assert.equal(third.body.error, 'busy');
    assert.equal(third.body.message, 'The tracker is suggesting titles for others right now. Try again in a moment, or write your own.');
    assert.ok(f.lines.some((l) => l === `suggest-titles: busy (tracker) actor=${edna.id}`), f.lines.join(' | '));
    assert.ok(!gate.started().includes('three'), 'past the cap, nothing ran');

    gate.release('one');
    assert.equal((await one).status, 200);
    gate.release('three');
    const now = await f.call('POST', TITLES_PATH, { at, token: edna.token, body: { description: 'run:three' } });
    assert.equal(now.status, 200, now.text);
    gate.release('two');
    assert.equal((await two).status, 200);
    assert.deepEqual([...gate.started()].sort(), ['one', 'three', 'two']);
  } finally { await f.cleanup(); }
});

test('suggest-titles: a run that fails or times out frees its place, so the same person can ask again at once', async () => {
  const f = await fixture();
  try {
    const gate = gatedClaude(f.dir, 'fails');
    const at = await f.serve(f.store, { claudeCommand: gate.command, suggestTimeoutMs: 10000, titleRunCap: 1 });
    gate.release('bad', { fail: true });
    const bad = await f.call('POST', TITLES_PATH, { at, token: f.humanToken, body: { description: 'run:bad' } });
    assert.equal(bad.status, 502, bad.text);
    gate.release('good');
    const good = await f.call('POST', TITLES_PATH, { at, token: f.humanToken, body: { description: 'run:good' } });
    assert.equal(good.status, 200, good.text);

    // Timed out: the run is stopped at the limit and the place is free again.
    const hang = stubClaude(f.dir, 'hang-free', 'setInterval(() => {}, 1000);');
    const hangAt = await f.serve(f.store, { claudeCommand: hang.command, suggestTimeoutMs: 400, titleRunCap: 1 });
    for (let i = 0; i < 2; i += 1) {
      const slow = await f.call('POST', TITLES_PATH, { at: hangAt, token: f.humanToken, body: { description: 'x' } });
      assert.equal(slow.status, 504, `try ${i + 1}: ${slow.text}`);
    }
    assert.ok(!f.lines.some((l) => l.startsWith('suggest-titles: busy')), f.lines.join(' | '));
  } finally { await f.cleanup(); }
});

test('suggest-titles: a reviewer or viewer on the project is 403 cannot-file and claude never starts', async () => {
  const f = await fixture();
  try {
    const gate = gatedClaude(f.dir, 'viewer');
    const at = await f.serve(f.store, { claudeCommand: gate.command, suggestTimeoutMs: 10000 });
    for (const [name, role] of [['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const p = memberOf(f, name, role);
      const r = await f.call('POST', TITLES_PATH, { at, token: p.token, body: { description: 'run:no' } });
      assert.equal(r.status, 403, `${name}: ${r.text}`);
      assert.equal(r.body.error, 'cannot-file');
      assert.equal(r.body.role, role);
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(gate.started(), [], 'no run started');
  } finally { await f.cleanup(); }
});

test('POST /projects/:slug/tickets/check asks Claude first and falls back to the words (SP-670)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'game', name: 'Starfield', prefix: 'GA', operator: f.human.id });
    for (const name of ['Spaceship engine sound cuts out', 'Spaceship warp drive crashes', 'Warp drive trail looks flat']) {
      f.store.fileTicket({ project: 'game', name, status: 'queued', actor: f.machine.id });
    }
    f.store.fileTicket({ project: 'alpha', name: 'Tasks page columns too narrow', status: 'queued', actor: f.machine.id });
    const path = '/projects/alpha/tickets/check';
    const words = { name: 'Include quokka-88 bar in the dashboard', description: '' };
    const at = (stub) => f.serve(f.store, { claudeCommand: stub.command, projectCheck: true, projectCheckTimeoutMs: 5000 });

    const game = stubClaude(f.dir, 'say-game', "process.stdout.write('game\\n');");
    const r = await f.call('POST', path, { at: await at(game), token: f.humanToken, body: words });
    assert.deepEqual(r.body, { suggest: { slug: 'game', name: 'Starfield' } }, r.text);
    const seen = game.seen();
    assert.match(seen.input, /^Filing into: alpha\nTitle: Include quokka-88 bar/, 'the words arrive on standard input');
    assert.match(seen.input, /Project game \(Starfield\), recent tickets:\n- Warp drive trail looks flat/);
    assert.ok(!seen.args.some((a) => a.includes('quokka-88')), 'never in its arguments');
    assert.ok(f.lines.some((l) => /project check: Claude named game/.test(l)), 'the log says Claude decided');

    const here = stubClaude(f.dir, 'say-here', "process.stdout.write('here');");
    assert.deepEqual((await f.call('POST', path, { at: await at(here), token: f.humanToken, body: { name: 'Spaceship warp drive stutters' } })).body, { suggest: null }, 'here beats the words');

    // Failure, a hang, an unseen or unreadable answer: the word check decides, as before.
    const bad = stubClaude(f.dir, 'say-bad', 'process.exit(1);');
    const nowhere = stubClaude(f.dir, 'say-nowhere', "process.stdout.write('nowhere');");
    const hang = stubClaude(f.dir, 'hang', 'setInterval(() => {}, 1000);');
    const fallback = { name: 'Spaceship warp drive stutters', description: 'and the engine sound' };
    for (const stub of [bad, nowhere]) {
      assert.deepEqual((await f.call('POST', path, { at: await at(stub), token: f.humanToken, body: fallback })).body.suggest, { slug: 'game', name: 'Starfield' });
    }
    const slow = await f.serve(f.store, { claudeCommand: hang.command, projectCheck: true, projectCheckTimeoutMs: 400 });
    assert.deepEqual((await f.call('POST', path, { at: slow, token: f.humanToken, body: fallback })).body.suggest, { slug: 'game', name: 'Starfield' });
    const none = await f.serve(f.store, { claudeCommand: join(f.dir, 'no-such-claude'), projectCheck: true });
    assert.deepEqual((await f.call('POST', path, { at: none, token: f.humanToken, body: fallback })).body.suggest, { slug: 'game', name: 'Starfield' });
    assert.ok(f.lines.some((l) => /Claude gave no answer .*the word check decides/.test(l)));
  } finally { await f.cleanup(); }
});

test('POST /projects/:slug/tickets/check names the project the words fit better, or none, and writes nothing', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'game', name: 'Starfield', prefix: 'GA', operator: f.human.id });
    for (const name of ['Spaceship engine sound cuts out', 'Spaceship warp drive crashes', 'Warp drive trail looks flat']) {
      f.store.fileTicket({ project: 'game', name, status: 'queued', actor: f.machine.id });
    }
    for (const name of ['Tasks page search box finds nothing', 'Add Task box loses its text', 'Tasks page columns too narrow']) {
      f.store.fileTicket({ project: 'alpha', name, status: 'queued', actor: f.machine.id });
    }
    const before = JSON.stringify([f.store.listTickets('alpha'), f.store.listTickets('game'), f.store.listEvents('AL-1')]);

    const elsewhere = await f.call('POST', '/projects/alpha/tickets/check', { token: f.humanToken, body: { name: 'Spaceship warp drive stutters', description: 'and the engine sound' } });
    assert.equal(elsewhere.status, 200, elsewhere.text);
    assert.deepEqual(elsewhere.body, { suggest: { slug: 'game', name: 'Starfield' } });
    const here = await f.call('POST', '/projects/alpha/tickets/check', { token: f.humanToken, body: { name: 'Tasks page search box is slow', description: '' } });
    assert.deepEqual(here.body, { suggest: null });
    const nothing = await f.call('POST', '/projects/game/tickets/check', { token: f.humanToken, body: { name: 'Quarterly invoice' } });
    assert.deepEqual(nothing.body, { suggest: null });

    // Refused: an unknown project, a field it does not read, words that are not text, no token.
    assert.equal((await f.call('POST', '/projects/nowhere/tickets/check', { body: { name: 'x' } })).status, 404);
    assert.equal((await f.call('POST', '/projects/alpha/tickets/check', { body: { name: 'x', status: 'queued' } })).status, 400);
    assert.equal((await f.call('POST', '/projects/alpha/tickets/check', { body: { name: 7 } })).status, 400);
    assert.equal((await f.call('POST', '/projects/alpha/tickets/check', { token: null, body: { name: 'x' } })).status, 401);

    assert.equal(JSON.stringify([f.store.listTickets('alpha'), f.store.listTickets('game'), f.store.listEvents('AL-1')]), before, 'the check wrote nothing');
  } finally { await f.cleanup(); }
});

/**
 * A local git repository with one commit on main, and a stub `claude` that
 * writes its arguments and standard input to `record.json` beside it and
 * prints `out` (or hangs, with STUB_HANG). For the suggest-next calls.
 */
function suggestScratch(dir, out) {
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args) => spawnSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '--quiet', '-b', 'main');
  writeFileSync(join(repo, 'CLAUDE.md'), '# A test project\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '-m', 'first');
  const stub = join(dir, 'claude-stub');
  const record = join(dir, 'record.json');
  writeFileSync(stub, `#!/usr/bin/env node
const fs = require('node:fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args: process.argv.slice(2), input }));
  setTimeout(() => { process.stdout.write(${JSON.stringify(out)}); }, 300);
});
`);
  spawnSync('chmod', ['+x', stub]);
  const tmpRoot = join(dir, 'suggest-tmp');
  mkdirSync(tmpRoot);
  return { repo, stub, tmpRoot, recorded: () => JSON.parse(readFileSync(record, 'utf8')) };
}

/** Ask GET /projects/<slug>/suggest-next until the run is not running, at most `ms`. */
async function settledSuggest(f, at, slug, ms = 10000) {
  const until = Date.now() + ms;
  for (;;) {
    const r = await f.call('GET', `/projects/${slug}/suggest-next`, { at });
    if (r.body.state !== 'running' || Date.now() > until) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
}

test('POST then GET /projects/:slug/suggest-next runs claude on a fresh copy and answers its five suggestions; two starts give one run; no ticket is written', async () => {
  const f = await fixture();
  try {
    const five = [1, 2, 3, 4, 5].map((n) => ({ title: `Add thing ${n}`, description: `Do thing ${n}.`, why: `Plan step ${n}.` }));
    const x = suggestScratch(f.dir, JSON.stringify(five));
    f.store.updateProject('alpha', { repo: 'me/app' });
    const t = f.store.fileTicket({ project: 'alpha', name: 'Unmistakable open ticket', status: 'queued', actor: f.machine.id });
    f.store.postComment({ ticket: t.id, author: f.machine.id, body: 'a comment worth reading', parent: null });
    const before = JSON.stringify([f.store.listTickets('alpha'), f.store.listComments(t.id), f.store.listEvents(t.id)]);
    const at = await f.serve(f.store, { suggest: { claudeBin: x.stub, source: () => x.repo, tmpRoot: x.tmpRoot } });

    assert.equal((await f.call('GET', '/projects/alpha/suggest-next', { at })).status, 404, 'none asked for yet');
    const first = await f.call('POST', '/projects/alpha/suggest-next', { at, token: f.humanToken, body: {} });
    assert.equal(first.status, 202, first.text);
    assert.equal(first.body.run.state, 'running');
    const second = await f.call('POST', '/projects/alpha/suggest-next', { at });
    assert.equal(second.status, 202);
    assert.equal(second.body.run.id, first.body.run.id, 'a second start answers the run already going');
    assert.equal((await f.call('GET', '/projects/alpha/suggest-next', { at })).body.state, 'running');

    const done = await settledSuggest(f, at, 'alpha');
    assert.equal(done.status, 200, done.text);
    assert.equal(done.body.state, 'done', done.text);
    assert.deepEqual(done.body.suggestions, five);
    assert.equal(f.lines.filter((l) => /suggest-next: started run/.test(l)).length, 1, 'one run');
    const r = x.recorded();
    assert.ok(r.input.includes('Unmistakable open ticket') && r.input.includes('a comment worth reading'), 'the open tickets went in on standard input');
    assert.ok(!r.args.join(' ').includes('Unmistakable open ticket'), 'never in the arguments');
    assert.deepEqual(readdirSync(x.tmpRoot), [], 'the copy is gone');
    assert.equal(JSON.stringify([f.store.listTickets('alpha'), f.store.listComments(t.id), f.store.listEvents(t.id)]), before, 'no ticket was created or changed');

    // The list is kept: a restart (a new server on the same store) still answers it.
    const again = await f.serve(f.store);
    assert.deepEqual((await f.call('GET', '/projects/alpha/suggest-next', { at: again })).body.suggestions, five);

    // Refused: an unknown project, a field it does not read, no token.
    assert.equal((await f.call('POST', '/projects/nowhere/suggest-next', { at })).status, 404);
    assert.equal((await f.call('POST', '/projects/alpha/suggest-next', { at, body: { repo: 'other/repo' } })).status, 400);
    assert.equal((await f.call('POST', '/projects/alpha/suggest-next', { at, token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('suggest-next with shape map sends wantedShape map, answers the map after a restart, and refuses any other shape', async () => {
  const f = await fixture();
  try {
    const map = { title: 'Write the map', have: [], missing: [{ name: 'Backups', why: 'one disk', from: 'the plan' }] };
    const x = suggestScratch(f.dir, JSON.stringify(map));
    f.store.updateProject('alpha', { repo: 'me/app' });
    const at = await f.serve(f.store, { suggest: { claudeBin: x.stub, source: () => x.repo, tmpRoot: x.tmpRoot } });
    const bad = await f.call('POST', '/projects/alpha/suggest-next', { at, body: { shape: 'list' } });
    assert.equal(bad.status, 400, bad.text);
    assert.match(bad.text, /bad-field/);
    const started = await f.call('POST', '/projects/alpha/suggest-next', { at, body: { shape: 'map', type: 'Fix', guidance: 'accounts' } });
    assert.equal(started.status, 202, started.text);
    assert.equal(started.body.run.shape, 'map');
    const done = await settledSuggest(f, at, 'alpha');
    assert.equal(done.body.state, 'done', done.text);
    assert.deepEqual([done.body.shape, done.body.map.title, done.body.map.order, done.body.suggestions], ['map', 'Write the map', ['Backups'], undefined]);
    const input = JSON.parse(x.recorded().input);
    assert.equal(input.wantedShape, 'map');
    assert.ok(!('wantedType' in input), 'a map has no type');
    const again = await f.serve(f.store);
    assert.deepEqual((await f.call('GET', '/projects/alpha/suggest-next', { at: again })).body.map, done.body.map);
  } finally { await f.cleanup(); }
});

test('suggest-next gives claude the recently closed tickets, and an answer naming one in related or a link loses it', async () => {
  const f = await fixture();
  try {
    const three = [1, 2, 3].map((n) => ({ title: `Add thing ${n}`, description: '', why: '' }));
    const old = new Date(Date.now() - 31 * 86400000).toISOString();
    const stale = f.store.importTicket({ source: 'test', sourceId: '1', createdAt: old, updatedAt: old, project: 'alpha', name: 'Closed long ago', status: 'live', actor: f.machine.id });
    const done = f.store.fileTicket({ project: 'alpha', name: 'Just finished', status: 'queued', actor: f.machine.id });
    f.store.changeTicket(done.id, { actor: f.human.id, status: 'live', outcome: 'duplicate' });
    f.store.fileTicket({ project: 'alpha', name: 'Still open', status: 'queued', actor: f.machine.id });
    three[0] = { ...three[0], related: [done.id], links: [{ label: 'x', ticket: done.id }] };
    const x = suggestScratch(f.dir, JSON.stringify(three));
    f.store.updateProject('alpha', { repo: 'me/app' });
    const at = await f.serve(f.store, { suggest: { claudeBin: x.stub, source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at });
    const result = await settledSuggest(f, at, 'alpha');
    assert.equal(result.body.state, 'done', result.text);
    assert.ok(!('related' in result.body.suggestions[0]) && !('links' in result.body.suggestions[0]), result.text);
    const input = JSON.parse(x.recorded().input);
    assert.deepEqual(input.recentlyClosed, [{ id: done.id, name: 'Just finished', endedAs: 'duplicate' }]);
    assert.ok(!input.openTickets.some((t) => t.id === done.id || t.id === stale.id));
  } finally { await f.cleanup(); }
});

test('suggest-next gives claude the project\'s context documents, and an empty list when it has none', async () => {
  const f = await fixture();
  try {
    const three = [1, 2, 3].map((n) => ({ title: `Add thing ${n}`, description: '', why: '' }));
    const x = suggestScratch(f.dir, JSON.stringify(three));
    f.store.updateProject('alpha', { repo: 'me/app' });
    const at = await f.serve(f.store, { suggest: { claudeBin: x.stub, source: () => x.repo, tmpRoot: x.tmpRoot } });
    const run = async () => {
      await f.call('POST', '/projects/alpha/suggest-next', { at });
      assert.equal((await settledSuggest(f, at, 'alpha')).body.state, 'done');
      return JSON.parse(x.recorded().input).contextDocuments;
    };
    assert.deepEqual(await run(), []);

    const words = 'Next we want a weekly email summary.';
    f.store.addProjectDoc({ project: 'alpha', name: 'aims.md', type: 'text/markdown', bytes: Buffer.from(words), actor: f.human.id });
    assert.deepEqual(await run(), [{ name: 'aims.md', type: 'text/markdown', size: words.length, text: words }]);
  } finally { await f.cleanup(); }
});

test('suggest-next fails with a plain message for a project with no repository, a bad answer, or no claude', async () => {
  const f = await fixture();
  try {
    const x = suggestScratch(f.dir, JSON.stringify([{ title: 'Add one' }, { title: 'Add two' }]));
    const at = await f.serve(f.store, { suggest: { claudeBin: x.stub, source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at });
    const noRepo = await settledSuggest(f, at, 'alpha');
    assert.equal(noRepo.body.state, 'failed');
    assert.match(noRepo.body.message, /no GitHub repository/);

    f.store.updateProject('alpha', { repo: 'me/app' });
    await f.call('POST', '/projects/alpha/suggest-next', { at });
    const two = await settledSuggest(f, at, 'alpha');
    assert.equal(two.body.state, 'failed');
    assert.match(two.body.message, /Claude gave 2 suggestions; a good answer has 3 to 7/);
    assert.equal(two.body.suggestions, undefined, 'never a half list');

    const missing = await f.serve(f.store, { suggest: { claudeBin: join(f.dir, 'no-claude-here'), source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at: missing });
    const none = await settledSuggest(f, missing, 'alpha');
    assert.equal(none.body.state, 'failed');
    assert.match(none.body.message, /Claude was not found/);
    assert.deepEqual(readdirSync(x.tmpRoot), [], 'no copy left behind');
  } finally { await f.cleanup(); }
});

test('suggest-next runs the server\'s own claudeCommand when no claude is named for it, so a stub there can never start the real claude', async () => {
  const f = await fixture();
  try {
    const three = [1, 2, 3].map((n) => ({ title: `Add thing ${n}`, description: '', why: '' }));
    const x = suggestScratch(f.dir, JSON.stringify(three));
    f.store.updateProject('alpha', { repo: 'me/app' });
    const at = await f.serve(f.store, { claudeCommand: x.stub, suggest: { source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at });
    const done = await settledSuggest(f, at, 'alpha');
    assert.equal(done.body.state, 'done', done.text);
    assert.deepEqual(done.body.suggestions, three);
    assert.ok(x.recorded().args.includes('--restricted'), 'the stub claude ran, confined');
  } finally { await f.cleanup(); }
});

/** A token-shaped value no real sign-in has, for the long-lived sign-in tests. */
const SIGN_IN = 'sk-ant-oat01-test-only-zebra-4417';

/**
 * A stand-in `claude` that saves what CLAUDE_CODE_OAUTH_TOKEN it was given
 * to `<name>.token` beside itself, then prints `out` and, with `fail`, puts
 * the token on its error output and exits 1, so a test can prove the
 * token never comes back out in a log line or an answer.
 */
function tokenClaude(dir, name, out, { fail = false } = {}) {
  const command = join(dir, name);
  const seen = `${command}.token`;
  writeFileSync(command, `#!/usr/bin/env node
process.stdin.resume();
process.stdin.on('end', () => {
  const t = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  require('node:fs').writeFileSync(${JSON.stringify(seen)}, t === undefined ? '(none)' : t);
  process.stdout.write(${JSON.stringify(out)});
  if (${fail}) { process.stderr.write('refused sign-in ' + t + '\\n'); process.exit(1); }
});
`);
  chmodSync(command, 0o755);
  return { command, token: () => (existsSync(seen) ? readFileSync(seen, 'utf8') : null) };
}

test('with the long-lived sign-in given, both suggestion runs hand CLAUDE_CODE_OAUTH_TOKEN to their claude; without it they run as before; the value is in no log line or answer', async () => {
  const f = await fixture();
  try {
    const five = ['Add one', 'Add two', 'Add three', 'Add four', 'Add five'];
    const titlePath = '/projects/alpha/tickets/suggest-titles';

    // Titles, with the token: it reaches the child; a failing run's error output is scrubbed.
    const good = tokenClaude(f.dir, 'title-good', five.join('\n'));
    const withAt = await f.serve(f.store, { claudeCommand: good.command, claudeToken: SIGN_IN, suggestTimeoutMs: 5000 });
    const ok = await f.call('POST', titlePath, { at: withAt, body: { description: 'x' } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(good.token(), SIGN_IN, 'the title run got the token');
    const bad = tokenClaude(f.dir, 'title-bad', '', { fail: true });
    const badRes = await f.call('POST', titlePath, { at: await f.serve(f.store, { claudeCommand: bad.command, claudeToken: SIGN_IN, suggestTimeoutMs: 5000 }), body: { description: 'x' } });
    assert.equal(badRes.status, 502, badRes.text);
    assert.equal(bad.token(), SIGN_IN);
    assert.ok(!badRes.text.includes(SIGN_IN), 'not in the answer');
    assert.ok(f.lines.some((l) => l.includes('refused sign-in [token]')), `the failure is logged with the token cut out: ${f.lines.filter((l) => l.includes('suggest-titles')).join(' | ')}`);

    // Titles, without it: the child gets whatever the server itself has, never this token.
    const plain = tokenClaude(f.dir, 'title-plain', five.join('\n'));
    const plainRes = await f.call('POST', titlePath, { at: await f.serve(f.store, { claudeCommand: plain.command, suggestTimeoutMs: 5000 }), body: { description: 'x' } });
    assert.equal(plainRes.status, 200, plainRes.text);
    assert.equal(plain.token(), process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '(none)', 'unchanged: the server\'s own environment');

    // Next-task suggestions, with the token, failing on purpose: the child got it; the kept message hides it.
    const x = suggestScratch(f.dir, '[]');
    f.store.updateProject('alpha', { repo: 'me/app' });
    const next = tokenClaude(f.dir, 'next-bad', '', { fail: true });
    const nextAt = await f.serve(f.store, { claudeCommand: next.command, claudeToken: SIGN_IN, suggest: { source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at: nextAt });
    const failed = await settledSuggest(f, nextAt, 'alpha');
    assert.equal(failed.body.state, 'failed', failed.text);
    assert.equal(next.token(), SIGN_IN, 'the next-task run got the token');
    assert.match(failed.body.message, /refused sign-in \[token\]/);
    assert.ok(!failed.text.includes(SIGN_IN), 'not in the answer');

    // Next-task suggestions, succeeding with the token, and without it.
    const three = [1, 2, 3].map((n) => ({ title: `Add thing ${n}`, description: '', why: '' }));
    const nextGood = tokenClaude(f.dir, 'next-good', JSON.stringify(three));
    const goodAt = await f.serve(f.store, { claudeCommand: nextGood.command, claudeToken: SIGN_IN, suggest: { source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at: goodAt });
    assert.equal((await settledSuggest(f, goodAt, 'alpha')).body.state, 'done');
    assert.equal(nextGood.token(), SIGN_IN);
    const nextPlain = tokenClaude(f.dir, 'next-plain', JSON.stringify(three));
    const plainNextAt = await f.serve(f.store, { claudeCommand: nextPlain.command, suggest: { source: () => x.repo, tmpRoot: x.tmpRoot } });
    await f.call('POST', '/projects/alpha/suggest-next', { at: plainNextAt });
    assert.equal((await settledSuggest(f, plainNextAt, 'alpha')).body.state, 'done');
    assert.equal(nextPlain.token(), process.env.CLAUDE_CODE_OAUTH_TOKEN ?? '(none)');

    assert.ok(!f.lines.some((l) => l.includes(SIGN_IN)), 'no log line carries the token');
  } finally { await f.cleanup(); }
});

test('loadClaudeToken follows the account switch, then the plain CLAUDE_CODE_OAUTH_TOKEN, and every way there is none says why in one line without the value', async () => {
  const config = () => ({ dopplerProject: 'proj', dopplerConfig: 'prd' });
  const calls = [];
  const fail = (stderr, code = 1) => Object.assign(new Error('failed'), { stderr, code });
  // A store holding `held`: a key not in it is "could not find requested secret"; an Error value is thrown.
  const holding = (held) => async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const key = args[2];
    if (!(key in held)) throw fail(`Error: Could not find requested secret: ${key}`);
    if (held[key] instanceof Error) throw held[key];
    return { stdout: `${held[key]}\n` };
  };
  const load = (held, over = {}) => loadClaudeToken({ env: {}, loadConfig: config, run: holding(held), ...over });

  // No switch: the plain key, with the switch's absence said in the line.
  const plain = await load({ CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN });
  assert.equal(plain.token, SIGN_IN);
  assert.equal(plain.line, 'title and next-task suggestions: no account switch (CLAUDE_ACCOUNT) in Doppler proj/prd, so the plain key is used; signed in with the long-lived CLAUDE_CODE_OAUTH_TOKEN from Doppler proj/prd (the value is not shown).');
  assert.match(calls[0], /^\S+ \S+ get CLAUDE_ACCOUNT --plain --project proj --config prd --no-check-version$/);

  // A switch naming an account whose token is stored: that account's token, the account named in the line.
  const picked = await load({ CLAUDE_ACCOUNT: 'mentor24', CLAUDE_CODE_OAUTH_TOKEN_MENTOR24: 'tok-mentor', CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN });
  assert.equal(picked.token, 'tok-mentor');
  assert.equal(picked.line, 'title and next-task suggestions: signed in with the long-lived CLAUDE_CODE_OAUTH_TOKEN_MENTOR24 (account mentor24) from Doppler proj/prd (the value is not shown).');
  assert.ok(calls.some((c) => c.includes(' get CLAUDE_CODE_OAUTH_TOKEN_MENTOR24 ')));

  // A switch whose token is missing, empty or pasted wrong: said, then the plain key.
  for (const [held, why] of [
    [{ CLAUDE_ACCOUNT: 'gone', CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN }, /account gone: no CLAUDE_CODE_OAUTH_TOKEN_GONE in Doppler proj\/prd, so the plain key is used; signed in/],
    [{ CLAUDE_ACCOUNT: 'a', CLAUDE_CODE_OAUTH_TOKEN_A: '', CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN }, /account a: CLAUDE_CODE_OAUTH_TOKEN_A in Doppler proj\/prd is empty, so the plain key is used/],
    [{ CLAUDE_ACCOUNT: 'a', CLAUDE_CODE_OAUTH_TOKEN_A: 'two words', CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN }, /account a: .*has a space or line break in it, so it is not used, so the plain key is used/],
    [{ CLAUDE_ACCOUNT: 'bad name!', CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN }, /not a plain account name .*so the plain key is used/],
    [{ CLAUDE_ACCOUNT: '', CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN }, /the account switch in Doppler proj\/prd is empty, so the plain key is used/],
  ]) {
    const r = await load(held);
    assert.equal(r.token, SIGN_IN, r.line);
    assert.match(r.line, why);
    assert.ok(!r.line.includes(SIGN_IN) && !r.line.includes('tok-mentor'), r.line);
  }

  const unreachable = fail('Unable to reach Doppler', 'ETIMEDOUT');
  const cases = [
    [{}, /no account switch .*so the plain key is used; no CLAUDE_CODE_OAUTH_TOKEN in Doppler proj\/prd; they use this machine's own Claude sign-in\.$/],
    [{ CLAUDE_ACCOUNT: unreachable }, /Doppler proj\/prd could not be read for CLAUDE_ACCOUNT \(ETIMEDOUT\); they use/],
    [{ CLAUDE_ACCOUNT: 'a', CLAUDE_CODE_OAUTH_TOKEN_A: unreachable }, /could not be read for CLAUDE_CODE_OAUTH_TOKEN_A \(ETIMEDOUT\); they use/],
    [{ CLAUDE_CODE_OAUTH_TOKEN: '' }, /CLAUDE_CODE_OAUTH_TOKEN in Doppler proj\/prd is empty; they use/],
    [{ CLAUDE_CODE_OAUTH_TOKEN: `${SIGN_IN} oops` }, /has a space or line break in it, so it is not used; they use/],
  ];
  for (const [held, line] of cases) {
    const r = await load(held);
    assert.equal(r.token, null);
    assert.match(r.line, line);
    assert.ok(!r.line.includes(SIGN_IN), r.line);
  }
  const noConfig = [
    [{ loadConfig: () => { throw new Error('no manifest'); } }, /the project config is not usable \(no manifest\), so no CLAUDE_CODE_OAUTH_TOKEN was read/],
    [{ loadConfig: () => ({}) }, /names no Doppler project and config/],
  ];
  for (const [over, line] of noConfig) {
    const r = await load({}, over);
    assert.equal(r.token, null);
    assert.match(r.line, line);
  }
  // Only Doppler that could not be read is worth asking again (SP-491: a boot before the network is up).
  for (const [held, retry] of [[{ CLAUDE_ACCOUNT: unreachable }, true], [{}, false], [{ CLAUDE_CODE_OAUTH_TOKEN: '' }, false]]) {
    const r = await load(held);
    assert.equal(Boolean(r.retry), retry, r.line);
  }

  // A token already in the server's environment: nothing is read, and its children inherit it as always.
  const before = calls.length;
  const own = await load({ CLAUDE_CODE_OAUTH_TOKEN: 'other' }, { env: { CLAUDE_CODE_OAUTH_TOKEN: SIGN_IN } });
  assert.equal(own.token, null);
  assert.match(own.line, /from the server's own environment/);
  assert.ok(!own.line.includes(SIGN_IN));
  assert.equal(calls.length, before, 'Doppler was not asked');
});

test('GET /tickets/:id answers the ticket with its comments, oldest first, replies linked', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    const first = await f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'one' } });
    assert.equal(first.status, 201);
    await f.call('POST', `/tickets/${t.id}/comments`, { token: f.humanToken, body: { body: 'two' } });
    const reply = await f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'three', parent: first.body.id } });
    assert.equal(reply.body.parent, first.body.id);

    const got = await f.call('GET', `/tickets/${t.id}`);
    assert.equal(got.status, 200);
    assert.equal(got.body.name, 'x');
    assert.deepEqual(got.body.comments.map((c) => c.body), ['one', 'two', 'three']);
    assert.deepEqual(got.body.comments.map((c) => c.author), [f.machine.id, f.human.id, f.machine.id]);
  } finally { await f.cleanup(); }
});

test('a comment\'s author is the token\'s actor, and a body naming another author is refused with nothing written', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    const mine = await f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'from the loop' } });
    assert.equal(mine.body.author, f.machine.id);
    const same = await f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'naming myself', author: f.machine.id } });
    assert.equal(same.status, 201);
    assert.equal(same.body.author, f.machine.id);

    const forged = await f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'merge', author: f.human.id } });
    assert.equal(forged.status, 400);
    assert.equal(forged.body.error, 'not-your-name');
    const forgedMove = await f.call('PATCH', `/tickets/${t.id}`, { body: { status: 'building', actor: f.human.id } });
    assert.equal(forgedMove.status, 400);
    const forgedFile = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'y', status: 'queued', actor: f.human.id } });
    assert.equal(forgedFile.status, 400);

    assert.deepEqual(f.store.listComments(t.id).map((c) => c.author), [f.machine.id, f.machine.id]);
    assert.equal(f.store.getTicket(t.id).version, 1);
    assert.equal(f.store.listTickets('alpha').length, 1);
  } finally { await f.cleanup(); }
});

test('PATCH /tickets/:id changes fields; a guard that still holds wins, one that no longer holds gets 409 with where it is now', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    const moved = await f.call('PATCH', `/tickets/${t.id}`, { body: { ifStatus: 'Queued', ifVersion: 1, status: 'Building', loopNote: 'building now', tags: ['a'] } });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.ticket.status, 'building');
    assert.equal(moved.body.ticket.version, 2);
    assert.deepEqual(moved.body.changed.sort(), ['loopNote', 'status', 'tags']);

    const stale = await f.call('PATCH', `/tickets/${t.id}`, { body: { ifStatus: 'queued', status: 'building' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.status, 'building');
    assert.equal(stale.body.version, 2);
    const staleVersion = await f.call('PATCH', `/tickets/${t.id}`, { body: { ifVersion: 1, priority: 'low' } });
    assert.equal(staleVersion.status, 409);
    assert.equal(staleVersion.body.version, 2);

    const after = f.store.getTicket(t.id);
    assert.equal(after.version, 2);
    assert.equal(after.priority, null);
  } finally { await f.cleanup(); }
});

test("PATCH /tickets/:id changes a ticket's topics (SP-247): the board shows them and the project's own, a topic of another project is refused, a stale version gets 409", async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const login = f.store.addTopic({ project: 'alpha', name: 'Login', actor: f.human.id });
    const billing = f.store.addTopic({ project: 'alpha', name: 'billing', actor: f.human.id });
    const theirs = f.store.addTopic({ project: 'beta', name: 'Theirs', actor: f.human.id });
    const one = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'One', status: 'queued' });
    const two = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Two', status: 'queued' });

    const r = await f.call('PATCH', `/tickets/${one.id}`, { token: f.humanToken, body: { topics: [login.id, billing.id], ifVersion: one.version } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changed, ['topics']);
    assert.equal((await f.call('PATCH', `/tickets/${two.id}`, { token: f.humanToken, body: { topics: [login.id], ifVersion: two.version } })).status, 200);

    const board = (await f.call('GET', '/projects/alpha/board', { token: f.humanToken })).body;
    assert.deepEqual(board.topics, [{ id: billing.id, name: 'billing' }, { id: login.id, name: 'Login' }], "the project's own, alphabetical, never another project's");
    const byId = new Map(board.columns.flatMap((c) => c.tickets).map((t) => [t.id, t]));
    assert.deepEqual(byId.get(one.id).topics, [{ id: billing.id, name: 'billing' }, { id: login.id, name: 'Login' }]);
    assert.deepEqual(byId.get(two.id).topics, [{ id: login.id, name: 'Login' }]);

    const refused = await f.call('PATCH', `/tickets/${two.id}`, { token: f.humanToken, body: { topics: [login.id, theirs.id], ifVersion: two.version + 1 } });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'bad-topic');
    const stale = await f.call('PATCH', `/tickets/${two.id}`, { token: f.humanToken, body: { topics: [], ifVersion: two.version } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, 'moved');
    assert.deepEqual(f.store.ticketTopicsOf('alpha').get(two.id), [{ id: login.id, name: 'Login' }], 'neither changed anything');
  } finally { await f.cleanup(); }
});

test('POST /projects/:slug/tickets/order gives places 1..n in one write; an id from another project is 400 and changes nothing', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    for (const name of ['a', 'b', 'c']) f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name, status: 'queued' });
    f.store.fileTicket({ project: 'beta', actor: f.machine.id, name: 'x', status: 'queued' });

    const ok = await f.call('POST', '/projects/alpha/tickets/order', { token: f.humanToken, body: { ids: ['AL-2', 'AL-3', 'AL-1'] } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.tickets.map((t) => [t.id, t.place]), [['AL-2', 1], ['AL-3', 2], ['AL-1', 3]]);
    assert.deepEqual(ok.body.changed, ['AL-2', 'AL-3', 'AL-1']);
    // Each move is in the ticket's history, under the caller, like a priority change.
    const events = await f.call('GET', '/tickets/AL-2/events');
    const place = events.body.events.find((e) => e.field === 'place');
    assert.equal(place.to, '1');
    assert.equal(place.actor, f.human.id);

    const versions = () => ['AL-1', 'AL-2', 'AL-3', 'BE-1'].map((id) => [id, f.store.getTicket(id).place, f.store.getTicket(id).version]);
    const before = versions();
    for (const body of [{ ids: ['AL-1', 'BE-1'] }, { ids: ['AL-1', 'AL-9'] }, { ids: [] }, { ids: 'AL-1' }, { ids: ['AL-1'], place: 1 }]) {
      const bad = await f.call('POST', '/projects/alpha/tickets/order', { token: f.humanToken, body });
      assert.equal(bad.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(versions(), before, 'nothing changed');
    assert.equal((await f.call('POST', '/projects/nope/tickets/order', { body: { ids: ['AL-1'] } })).status, 404);
    // A loop's token may order too, the same as it may change a priority.
    assert.equal((await f.call('POST', '/projects/alpha/tickets/order', { body: { ids: ['AL-1'] } })).status, 200);
  } finally { await f.cleanup(); }
});

test('POST /projects/:slug/tickets/order answers 500, not 400, when the store\'s read-back fails', async () => {
  const f = await fixture();
  try {
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'a', status: 'queued' });
    f.store.orderTickets = () => { throw new StoreError('write-failed', 'ticket AL-1 read back at place 2, expected 1.'); };
    const r = await f.call('POST', '/projects/alpha/tickets/order', { token: f.humanToken, body: { ids: ['AL-1'] } });
    assert.equal(r.status, 500);
    assert.equal(r.body.error, 'write-failed');
  } finally { await f.cleanup(); }
});

test('two concurrent guarded claims of one Queued ticket over HTTP, through two servers on one database: exactly one gets 200, the other 409', async () => {
  const f = await fixture();
  try {
    const second = openStore(f.path);
    f.stores.push(second);
    const otherBase = await f.serve(second);
    for (let round = 0; round < 5; round++) {
      const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `race ${round}`, status: 'queued' });
      const claim = { ifStatus: 'queued', status: 'building' };
      const answers = await Promise.all([
        f.call('PATCH', `/tickets/${t.id}`, { body: claim }),
        f.call('PATCH', `/tickets/${t.id}`, { body: claim, token: f.humanToken, at: otherBase }),
      ]);
      assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
      const loser = answers.find((a) => a.status === 409);
      assert.equal(loser.body.status, 'building');
      assert.equal(loser.body.version, 2);
      const after = f.store.getTicket(t.id);
      assert.equal(after.version, 2);
      assert.equal(f.store.listEvents(t.id).filter((e) => e.field === 'status').length, 1);
    }
  } finally { await f.cleanup(); }
});

test('DELETE /tickets/:id removes an unstarted ticket with its comments; a started one is 409 not-deletable; an unknown one is 404', async () => {
  const f = await fixture();
  try {
    for (const status of ['requested', 'queued']) {
      const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `gone ${status}`, status });
      f.store.postComment({ ticket: t.id, author: f.human.id, body: 'note' });
      const r = await f.call('DELETE', `/tickets/${t.id}`, { token: f.humanToken });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { deleted: t.id, status });
      assert.equal((await f.call('GET', `/tickets/${t.id}`)).status, 404);
      assert.equal((await f.call('GET', `/tickets/${t.id}/events`)).status, 404);
      assert.deepEqual(f.store.listComments(t.id), []);
      assert.ok(f.lines.includes(`deleted ticket ${t.id} (was "${status}") actor=${f.human.id}`));
    }
    for (const status of ['rework', 'building', 'in review', 'needs your input', 'ready to launch', 'live']) {
      const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: status, status });
      f.store.postComment({ ticket: t.id, author: f.human.id, body: 'note' });
      const r = await f.call('DELETE', `/tickets/${t.id}`, { token: f.humanToken });
      assert.equal(r.status, 409, status);
      assert.equal(r.body.error, 'not-deletable');
      assert.equal(r.body.status, status);
      const after = await f.call('GET', `/tickets/${t.id}`);
      assert.equal(after.body.status, status);
      assert.equal(after.body.comments.length, 1);
      assert.equal(f.store.listEvents(t.id).length, 1);
    }
    const unknown = await f.call('DELETE', '/tickets/AL-999', { token: f.humanToken });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'unknown-ticket');
  } finally { await f.cleanup(); }
});

test('DELETE /tickets/:id needs ticket.delete: an editor deletes, a contributor, reviewer or viewer is 403 cannot-delete and the ticket stays, a loop deletes', async () => {
  const f = await fixture();
  try {
    const person = (name, role) => {
      const a = f.store.createActor({ kind: 'human', name });
      f.store.addMember({ project: 'alpha', actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const editor = person('Edna', 'editor');
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'editor deletes', status: 'requested' });
    const ok = await f.call('DELETE', `/tickets/${t.id}`, { token: editor.token });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body, { deleted: t.id, status: 'requested' });
    assert.equal((await f.call('GET', `/tickets/${t.id}`)).status, 404);

    // No role row is a contributor; the others are set.
    for (const [name, role, shown] of [['Cora', null, 'contributor'], ['Carl', 'contributor', 'contributor'], ['Rita', 'reviewer', 'reviewer'], ['Vera', 'viewer', 'viewer']]) {
      const p = person(name, role);
      const kept = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `kept from ${name}`, status: 'requested' });
      f.store.postComment({ ticket: kept.id, author: f.human.id, body: 'stays' });
      const before = (await f.call('GET', `/tickets/${kept.id}`)).body;
      const r = await f.call('DELETE', `/tickets/${kept.id}`, { token: p.token });
      assert.equal(r.status, 403, `${name}: ${r.text}`);
      assert.equal(r.body.error, 'cannot-delete');
      assert.equal(r.body.ticket, kept.id);
      assert.equal(r.body.role, shown);
      assert.match(r.body.message ?? r.text, new RegExp(shown));
      const after = await f.call('GET', `/tickets/${kept.id}`);
      assert.equal(after.status, 200);
      assert.deepEqual(after.body, before);
      assert.equal(after.body.comments.length, 1);
      assert.ok(!f.lines.some((l) => l.startsWith(`deleted ticket ${kept.id} `)), name);
    }
    // A started ticket is still 409 for someone allowed, an unknown one 404.
    const started = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'started', status: 'building' });
    const busy = await f.call('DELETE', `/tickets/${started.id}`, { token: editor.token });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error, 'not-deletable');
    assert.equal((await f.call('DELETE', '/tickets/AL-999', { token: editor.token })).status, 404);

    const byLoop = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'loop deletes', status: 'queued' });
    const gone = await f.call('DELETE', `/tickets/${byLoop.id}`, { token: f.machineToken });
    assert.equal(gone.status, 200, gone.text);
    assert.deepEqual(gone.body, { deleted: byLoop.id, status: 'queued' });
  } finally { await f.cleanup(); }
});

test('PATCH /tickets/:id needs ticket.edit on the project: a reviewer or viewer member is 403 cannot-edit, a non-member is 404, the ticket stays; a contributor, editor, admin or loop edits', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const person = (name, role, project = 'alpha') => {
      const a = f.store.createActor({ kind: 'human', name });
      if (project) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'original', status: 'queued' });
    f.store.postComment({ ticket: t.id, author: f.human.id, body: 'stays' });

    // A member whose role lacks ticket.edit: refused, nothing changed.
    for (const [name, role] of [['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const p = person(name, role);
      const before = (await f.call('GET', `/tickets/${t.id}`)).body;
      const r = await f.call('PATCH', `/tickets/${t.id}`, { token: p.token, body: { name: `renamed by ${name}`, ifVersion: before.version } });
      assert.equal(r.status, 403, `${name}: ${r.text}`);
      assert.equal(r.body.error, 'cannot-edit');
      assert.equal(r.body.ticket, t.id);
      assert.equal(r.body.project, 'alpha');
      assert.equal(r.body.role, role);
      assert.match(r.body.message ?? r.text, new RegExp(`${name} \\(${role}\\)`));
      const after = await f.call('GET', `/tickets/${t.id}`);
      assert.deepEqual(after.body, before, name);
    }

    // A contributor on another project only: the ticket is not theirs to
    // see, so 404 with the not-found words, and it stays as it was.
    const outsider = person('Otto', 'contributor', 'beta');
    const before = (await f.call('GET', `/tickets/${t.id}`)).body;
    const out = await f.call('PATCH', `/tickets/${t.id}`, { token: outsider.token, body: { name: 'renamed by Otto' } });
    assert.equal(out.status, 404, out.text);
    assert.equal(out.body.error, 'unknown-ticket');
    assert.deepEqual((await f.call('GET', `/tickets/${t.id}`)).body, before);
    // The store's check says no too, so the refusal holds without the scope.
    assert.equal(f.store.canChangeTickets(outsider.id, 'alpha'), false);
    assert.equal(f.store.canChangeTickets(outsider.id, 'beta'), true);

    // Allowed: a contributor (and a person with no role row), an editor, an
    // admin, a loop. Each change lands and bumps the version.
    const allowed = [
      ['Carl', person('Carl', 'contributor').token],
      ['Cora', person('Cora', null).token],
      ['Edna', person('Edna', 'editor').token],
      ['Ada', person('Ada', 'admin', null).token],
      ['Loop', f.machineToken],
    ];
    for (const [name, token] of allowed) {
      const was = (await f.call('GET', `/tickets/${t.id}`)).body;
      const r = await f.call('PATCH', `/tickets/${t.id}`, { token, body: { name: `renamed by ${name}`, ifVersion: was.version } });
      assert.equal(r.status, 200, `${name}: ${r.text}`);
      assert.equal(r.body.ticket.name, `renamed by ${name}`);
      assert.deepEqual(r.body.changed, ['name']);
      assert.ok(r.body.ticket.version > was.version, name);
    }

    // Someone allowed still meets the old answers: a stale version is 409
    // moved, an unknown ticket 404.
    const editor = person('Eve', 'editor');
    const stale = await f.call('PATCH', `/tickets/${t.id}`, { token: editor.token, body: { name: 'late', ifVersion: 1 } });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(stale.body.error, 'moved');
    const unknown = await f.call('PATCH', '/tickets/AL-999', { token: editor.token, body: { name: 'nobody' } });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'unknown-ticket');
  } finally { await f.cleanup(); }
});

test('cannot-move: a person who is not the project\'s operator or an admin cannot change a ticket\'s status, and nothing in the same body is saved; the operator and an admin can; the same status is not a move', async () => {
  const f = await fixture();
  try {
    const person = (name, role, project = 'alpha') => {
      const a = f.store.createActor({ kind: 'human', name });
      if (project) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const carl = person('Carl', 'contributor');
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'original', status: 'requested' });

    // A contributor's move is refused, alone or with another field, and writes nothing.
    for (const body of [{ status: 'queued' }, { status: 'Queued', name: 'renamed by Carl' }]) {
      const before = f.store.getTicket(t.id);
      const r = await f.call('PATCH', `/tickets/${t.id}`, { token: carl.token, body });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.body.error, 'cannot-move');
      assert.equal(r.body.ticket, t.id);
      assert.equal(r.body.status, 'queued');
      assert.equal(r.body.role, 'contributor');
      assert.match(r.body.message, /Carl \(contributor\) cannot move AL-\d+ to "Queued"/);
      assert.match(r.body.message, /operator or an admin can move it/);
      assert.deepEqual(f.store.getTicket(t.id), before, 'status, name and version unchanged');
    }

    // Not a move: another field alone, or the status the ticket already has.
    const renamed = await f.call('PATCH', `/tickets/${t.id}`, { token: carl.token, body: { name: 'renamed by Carl' } });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(f.store.getTicket(t.id).name, 'renamed by Carl');
    const same = await f.call('PATCH', `/tickets/${t.id}`, { token: carl.token, body: { status: 'Requested', name: 'again' } });
    assert.equal(same.status, 200, same.text);
    assert.equal(f.store.getTicket(t.id).name, 'again');
    assert.equal(f.store.getTicket(t.id).status, 'requested');

    // The project's operator (a contributor by role) moves it.
    const op = await f.call('PATCH', `/tickets/${t.id}`, { token: f.humanToken, body: { status: 'queued' } });
    assert.equal(op.status, 200, op.text);
    assert.equal(f.store.getTicket(t.id).status, 'queued');

    // An admin who is not the operator moves it.
    const ada = person('Ada', 'admin', null);
    const byAdmin = await f.call('PATCH', `/tickets/${t.id}`, { token: ada.token, body: { status: 'requested' } });
    assert.equal(byAdmin.status, 200, byAdmin.text);
    assert.equal(f.store.getTicket(t.id).status, 'requested');

    // A loop is not checked.
    const byLoop = await f.call('PATCH', `/tickets/${t.id}`, { body: { status: 'queued' } });
    assert.equal(byLoop.status, 200, byLoop.text);
    assert.equal(f.store.getTicket(t.id).status, 'queued');
  } finally { await f.cleanup(); }
});

test('operator-status: no person, operator and admin included, puts a ticket in Needs your input or Ready to launch by changing it; a loop\'s sign-in still can, so ask keeps working', async () => {
  const f = await fixture();
  try {
    const person = (name, role, project = 'alpha') => {
      const a = f.store.createActor({ kind: 'human', name });
      if (project) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'original', status: 'in review' });
    const people = [
      ['the operator', f.humanToken],
      ['an admin', person('Ada', 'admin', null).token],
      ['a contributor', person('Carl', 'contributor').token],
    ];
    for (const [who, token] of people) {
      for (const status of ['needs your input', 'Ready to launch']) {
        const before = f.store.getTicket(t.id);
        const r = await f.call('PATCH', `/tickets/${t.id}`, { token, body: { status, name: `by ${who}` } });
        assert.equal(r.status, 403, `${who}, ${status}: ${r.text}`);
        assert.equal(r.body.error, 'operator-status', `${who}, ${status}`);
        assert.equal(r.body.ticket, t.id);
        assert.equal(r.body.status, status.toLowerCase());
        assert.match(r.body.message, /only ask, from a loop, puts a ticket in/);
        assert.deepEqual(f.store.getTicket(t.id), before, `${who}, ${status}: nothing written`);
      }
    }

    // A loop's sign-in (ask goes through this route) still sets both.
    for (const status of ['needs your input', 'ready to launch']) {
      const r = await f.call('PATCH', `/tickets/${t.id}`, { body: { status } });
      assert.equal(r.status, 200, `${status}: ${r.text}`);
      assert.equal(f.store.getTicket(t.id).status, status);
    }
  } finally { await f.cleanup(); }
});


test('POST /projects/:slug/tickets needs ticket.create on the project: a reviewer or viewer member is 403 cannot-file and nothing is filed; anyone but the operator or a loop files into Requested whatever status they name', async () => {
  const f = await fixture();
  try {
    const person = (name, role, project = 'alpha') => {
      const a = f.store.createActor({ kind: 'human', name });
      if (project) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const file = (token, body) => f.call('POST', '/projects/alpha/tickets', { token, body });
    const count = () => f.store.listTickets('alpha').length;

    // A member whose role lacks ticket.create: refused, nothing filed.
    for (const [name, role] of [['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const p = person(name, role);
      const before = count();
      const r = await file(p.token, { name: `filed by ${name}`, status: 'Queued' });
      assert.equal(r.status, 403, `${name}: ${r.text}`);
      assert.equal(r.body.error, 'cannot-file');
      assert.equal(r.body.project, 'alpha');
      assert.equal(r.body.role, role);
      assert.match(r.body.message ?? r.text, new RegExp(`${name} \\(${role}\\)`));
      assert.equal(count(), before, `${name}: nothing was filed`);
    }
    assert.equal(f.store.canCreateTickets(person('Otto', 'contributor', null).id, 'alpha'), false, 'not on the project: no');

    // Allowed, but not the operator: the ticket lands in Requested whatever it names.
    for (const [name, role] of [['Carl', 'contributor'], ['Cora', null], ['Edna', 'editor']]) {
      const p = person(name, role);
      const r = await file(p.token, { name: `filed by ${name}`, status: 'Queued' });
      assert.equal(r.status, 201, `${name}: ${r.text}`);
      assert.equal(r.body.status, 'requested', name);
      assert.equal(f.store.getTicket(r.body.id).status, 'requested', `${name}: read back`);
    }
    // An admin who is not this project's operator is a non-operator too.
    const ada = person('Ada', 'admin', null);
    assert.equal((await file(ada.token, { name: 'filed by Ada', status: 'Building' })).body.status, 'requested');

    // The operator and a loop keep the status they name.
    const op = await file(f.humanToken, { name: 'filed by the operator', status: 'Queued' });
    assert.equal(op.status, 201, op.text);
    assert.equal(op.body.status, 'queued');
    const loop = await file(f.machineToken, { name: 'filed by a loop', status: 'In review' });
    assert.equal(loop.status, 201, loop.text);
    assert.equal(loop.body.status, 'in review');
  } finally { await f.cleanup(); }
});

test('cannot-edit: comments, queue order, attachments, tags and topics need ticket.edit on the project; a reviewer or viewer member is 403 and nothing changes, a non-member is 404; a contributor, editor, admin or loop writes', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const person = (name, role, project = 'alpha') => {
      const a = f.store.createActor({ kind: 'human', name });
      if (project) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const t1 = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'first', status: 'queued' });
    const t2 = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'second', status: 'queued' });
    const bytes = new Uint8Array([137, 80, 78, 71]);
    /** Upload a file as the page does, signed in as `token`. */
    async function upload(token, ticket) {
      const res = await fetch(`${base}/tickets/${ticket}/attachments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-file-name': 'shot.png', 'x-file-type': 'image/png' },
        body: bytes,
      });
      const text = await res.text();
      return { status: res.status, body: JSON.parse(text), text };
    }
    const base = await f.serve();
    const call = (method, path, token, body) => f.call(method, path, { token, body, at: base });

    // Everything a refused write could touch, read straight from the store.
    const snapshot = () => JSON.stringify({
      tickets: f.store.listTickets('alpha'),
      comments: [t1, t2].map((t) => f.store.listComments(t.id)),
      files: [t1, t2].map((t) => f.store.listAttachments(t.id)),
      tags: f.store.listTags('alpha'),
      topics: f.store.listTopics('alpha'),
    });

    // Each route in turn: `prep` makes what the write targets (a spare
    // file, tag or topic to rename or remove) before the tracker is read,
    // and `go` makes the write as the caller, with a name of their own.
    let spare = 0;
    const file = f.store.addAttachment({ ticket: t1.id, name: 'kept.png', type: 'image/png', bytes, actor: f.machine.id });
    const topic = f.store.addTopic({ project: 'alpha', name: 'Kept', actor: f.machine.id });
    const spareFile = () => f.store.addAttachment({ ticket: t1.id, name: `spare-${++spare}.png`, type: 'image/png', bytes, actor: f.machine.id }).id;
    const spareTag = () => encodeURIComponent(f.store.addTag({ project: 'alpha', name: `spare-${++spare}`, actor: f.machine.id }).name);
    const spareTopic = () => f.store.addTopic({ project: 'alpha', name: `Spare ${++spare}`, actor: f.machine.id }).id;
    const none = () => null;
    const routes = [
      ['POST comment', t1.id, none, (tok, n) => call('POST', `/tickets/${t1.id}/comments`, tok, { body: `note ${n}` })],
      ['POST order', null, none, (tok) => call('POST', '/projects/alpha/tickets/order', tok, { ids: [t2.id, t1.id] })],
      ['POST attachment', t1.id, none, (tok) => upload(tok, t1.id)],
      ['PATCH attachment', t1.id, none, (tok, n) => call('PATCH', `/tickets/${t1.id}/attachments/${file.id}`, tok, { name: `renamed-${n}.png` })],
      ['DELETE attachment', t1.id, spareFile, (tok, n, id) => call('DELETE', `/tickets/${t1.id}/attachments/${id}`, tok)],
      ['POST tag', null, none, (tok, n) => call('POST', '/projects/alpha/tags', tok, { name: `tag-${n}` })],
      ['PATCH tag', null, spareTag, (tok, n, tag) => call('PATCH', `/projects/alpha/tags/${tag}`, tok, { name: `${tag}-${n}` })],
      ['DELETE tag', null, spareTag, (tok, n, tag) => call('DELETE', `/projects/alpha/tags/${tag}`, tok)],
      ['POST topic', null, none, (tok, n) => call('POST', '/projects/alpha/topics', tok, { name: `topic ${n}` })],
      ['PATCH topic', null, none, (tok, n) => call('PATCH', `/projects/alpha/topics/${topic.id}`, tok, { name: `topic renamed ${n}` })],
      ['DELETE topic', null, spareTopic, (tok, n, id) => call('DELETE', `/projects/alpha/topics/${id}`, tok)],
    ];

    // A member whose role lacks ticket.edit: refused with the same answer
    // the ticket edit route gives, and the tracker is exactly as before.
    for (const [name, role] of [['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const p = person(name, role);
      for (const [label, ticket, prep, go] of routes) {
        const target = prep();
        const before = snapshot();
        const r = await go(p.token, name, target);
        assert.equal(r.status, 403, `${name} ${label}: ${r.text}`);
        assert.equal(r.body.error, 'cannot-edit', `${name} ${label}`);
        assert.equal(r.body.project, 'alpha', `${name} ${label}`);
        assert.equal(r.body.role, role, `${name} ${label}`);
        assert.equal(r.body.ticket, ticket ?? undefined, `${name} ${label}`);
        assert.match(r.body.message ?? r.text, new RegExp(`${name} \\(${role}\\) cannot change tickets in project "alpha"`), `${name} ${label}`);
        assert.equal(snapshot(), before, `${name} ${label}: nothing changed`);
      }
    }

    // A contributor on another project only: the ticket and the project are
    // not theirs to see, so 404 as before, never 403.
    const outsider = person('Otto', 'contributor', 'beta');
    for (const [label, , prep, go] of routes) {
      const r = await go(outsider.token, 'Otto', prep());
      assert.equal(r.status, 404, `Otto ${label}: ${r.text}`);
    }

    // Allowed: a contributor (and a person with no role row), an editor, an
    // admin, a loop. Each write lands as it does today.
    const allowed = [
      ['Carl', person('Carl', 'contributor').token],
      ['Cora', person('Cora', null).token],
      ['Edna', person('Edna', 'editor').token],
      ['Ada', person('Ada', 'admin', null).token],
      ['Loop', f.machineToken],
    ];
    for (const [name, token] of allowed) {
      for (const [label, , prep, go] of routes) {
        const target = prep();
        const before = snapshot();
        const r = await go(token, name, target);
        assert.ok(r.status === 200 || r.status === 201, `${name} ${label}: ${r.status} ${r.text}`);
        if (label !== 'POST order' || name === 'Carl') assert.notEqual(snapshot(), before, `${name} ${label}: the write landed`);
      }
    }
    assert.ok(f.store.listComments(t1.id).some((c) => c.body === 'note Loop'), 'the loop\'s comment landed');
  } finally { await f.cleanup(); }
});

test('cannot-edit: context documents, API usage rows and copying a ticket need ticket.edit on the project written to; a reviewer or viewer member is 403 and nothing changes, a non-member is 404; a contributor, editor, admin or loop writes', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    f.store.createProject({ slug: 'gamma', name: 'Gamma', prefix: 'GA', operator: f.human.id });
    // Every person here is a member of alpha (where the writes go) and of
    // beta (where the ticket to copy lives), unless named otherwise.
    const person = (name, role, projects = ['alpha', 'beta']) => {
      const a = f.store.createActor({ kind: 'human', name });
      for (const project of projects) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const source = f.store.fileTicket({ project: 'beta', actor: f.machine.id, name: 'copy me', status: 'queued' });
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const base = await f.serve();
    const call = (method, path, token, body) => f.call(method, path, { token, body, at: base });
    /** Upload a context document as the page does, signed in as `token`. */
    async function upload(token) {
      const res = await fetch(`${base}/projects/alpha/docs`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream', 'x-file-name': 'brief.pdf', 'x-file-type': 'application/pdf' },
        body: bytes,
      });
      const text = await res.text();
      return { status: res.status, body: JSON.parse(text), text };
    }

    // Everything a refused write could touch, read straight from the store.
    const snapshot = () => JSON.stringify({
      docs: f.store.listProjectDocs('alpha'),
      usage: f.store.listUsage('alpha'),
      tickets: f.store.listTickets('alpha'),
      source: [f.store.getTicket(source.id), f.store.listComments(source.id)],
    });

    let spare = 0;
    const row = (n) => ({ at: '2026-11-29T18:00:00Z', action: '/loop-build', model: 'claude-opus-5-5', input: 1, output: 2, cacheWrite: 0, cacheRead: 0, session: `s-${n}-${++spare}` });
    const spareDoc = () => f.store.addProjectDoc({ project: 'alpha', name: `spare-${++spare}.pdf`, type: 'application/pdf', bytes, actor: f.machine.id }).id;
    const spareUsage = () => f.store.addUsage({ project: 'alpha', ...row('spare'), actor: f.machine.id }).id;
    const none = () => null;
    const routes = [
      ['POST doc', none, (tok) => upload(tok)],
      ['DELETE doc', spareDoc, (tok, n, id) => call('DELETE', `/projects/alpha/docs/${id}`, tok)],
      ['POST usage', none, (tok, n) => call('POST', '/projects/alpha/usage', tok, row(n))],
      ['PATCH usage', spareUsage, (tok, n, id) => call('PATCH', `/projects/alpha/usage/${id}`, tok, { output: 99 })],
      ['DELETE usage', spareUsage, (tok, n, id) => call('DELETE', `/projects/alpha/usage/${id}`, tok)],
      ['POST clone', none, (tok) => call('POST', `/tickets/${source.id}/clone`, tok, { project: 'alpha' })],
    ];

    // A member whose role lacks ticket.edit: refused with the same answer
    // the other writes give, naming the project written to (for a copy,
    // the one it goes into, not the source's), and nothing is written.
    for (const [name, role] of [['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const p = person(name, role);
      for (const [label, prep, go] of routes) {
        const target = prep();
        const before = snapshot();
        const r = await go(p.token, name, target);
        assert.equal(r.status, 403, `${name} ${label}: ${r.text}`);
        assert.equal(r.body.error, 'cannot-edit', `${name} ${label}`);
        assert.equal(r.body.project, 'alpha', `${name} ${label}`);
        assert.equal(r.body.role, role, `${name} ${label}`);
        assert.equal(r.body.ticket, undefined, `${name} ${label}`);
        assert.match(r.body.message ?? r.text, new RegExp(`${name} \\(${role}\\) cannot change tickets in project "alpha"`), `${name} ${label}`);
        assert.equal(snapshot(), before, `${name} ${label}: nothing changed`);
      }
      // Reading is unchanged: the documents and the usage rows still list.
      assert.equal((await call('GET', '/projects/alpha/docs', p.token)).status, 200, `${name} reads the documents`);
      assert.equal((await call('GET', '/projects/alpha/usage', p.token)).status, 200, `${name} reads the usage rows`);
    }

    // A contributor on gamma only: alpha (and beta's ticket) are not theirs
    // to see, so 404 as before, never 403.
    const outsider = person('Otto', 'contributor', ['gamma']);
    for (const [label, prep, go] of routes) {
      const r = await go(outsider.token, 'Otto', prep());
      assert.equal(r.status, 404, `Otto ${label}: ${r.text}`);
    }
    // A contributor who sees the source but not the project it would go
    // into: still 404, the project check first.
    const halfway = person('Hal', 'contributor', ['beta']);
    const into = await call('POST', `/tickets/${source.id}/clone`, halfway.token, { project: 'alpha' });
    assert.equal(into.status, 404, into.text);

    // Allowed: a contributor (and a person with no role row), an editor, an
    // admin, a loop. Each write lands as it does today.
    const allowed = [
      ['Carl', person('Carl', 'contributor').token],
      ['Cora', person('Cora', null).token],
      ['Edna', person('Edna', 'editor').token],
      ['Ada', person('Ada', 'admin', []).token],
      ['Loop', f.machineToken],
    ];
    for (const [name, token] of allowed) {
      for (const [label, prep, go] of routes) {
        const target = prep();
        const before = snapshot();
        const r = await go(token, name, target);
        assert.ok(r.status === 200 || r.status === 201, `${name} ${label}: ${r.status} ${r.text}`);
        assert.notEqual(snapshot(), before, `${name} ${label}: the write landed`);
      }
    }
    assert.equal(f.store.listTickets('alpha').filter((t) => t.name === 'copy me').length, allowed.length, 'one copy per allowed caller');
  } finally { await f.cleanup(); }
});

test('an old ClickUp id the importer mapped reads, changes and deletes the ticket it became; an unmapped id is still a 404 (SP-157)', async () => {
  const f = await fixture();
  try {
    const t = f.store.importTicket({
      source: IMPORT_SOURCE, sourceId: '86bcold1', createdAt: '2026-01-02T03:04:05.000Z',
      project: 'alpha', actor: f.machine.id, name: 'Imported', status: 'queued', priority: 'normal',
    });
    const byOld = await f.call('GET', '/tickets/86bcold1');
    assert.equal(byOld.status, 200, byOld.text);
    const byNew = await f.call('GET', `/tickets/${t.id}`);
    assert.deepEqual(byOld.body, byNew.body);
    assert.equal(byOld.body.id, t.id);
    // The door sends every id upper-cased; ClickUp's are lower case.
    const shouted = await f.call('GET', '/tickets/86BCOLD1');
    assert.equal(shouted.status, 200, shouted.text);
    assert.equal(shouted.body.id, t.id);

    const comment = await f.call('POST', '/tickets/86bcold1/comments', { body: { body: 'by the old id' } });
    assert.equal(comment.status, 201, comment.text);
    assert.equal(comment.body.ticket, t.id);

    for (const id of ['86bcnone', 'AL-999', '%20']) {
      const unknown = await f.call('GET', `/tickets/${id}`);
      assert.equal(unknown.status, 404, id);
      assert.equal(unknown.body.error, 'unknown-ticket');
    }
    // A map row from another source is not a ClickUp id.
    const other = f.store.importTicket({
      source: 'elsewhere', sourceId: '86bcother', createdAt: '2026-01-02T03:04:05.000Z',
      project: 'alpha', actor: f.machine.id, name: 'Other', status: 'queued', priority: 'normal',
    });
    assert.equal((await f.call('GET', '/tickets/86bcother')).status, 404);

    const gone = await f.call('DELETE', '/tickets/86bcold1', { token: f.humanToken });
    assert.equal(gone.status, 200, gone.text);
    assert.equal(gone.body.deleted, t.id);
    assert.equal(f.store.getTicket(t.id), null);
    assert.ok(f.store.getTicket(other.id));
  } finally { await f.cleanup(); }
});

test('a delete and a claim of one Queued ticket over HTTP, through two servers on one database: exactly one wins', async () => {
  const f = await fixture();
  try {
    const second = openStore(f.path);
    f.stores.push(second);
    const otherBase = await f.serve(second);
    for (let round = 0; round < 5; round++) {
      const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `race ${round}`, status: 'queued' });
      const [del, claim] = await Promise.all([
        f.call('DELETE', `/tickets/${t.id}`, { token: f.humanToken }),
        f.call('PATCH', `/tickets/${t.id}`, { body: { ifStatus: 'queued', status: 'building' }, at: otherBase }),
      ]);
      if (del.status === 200) {
        assert.equal(claim.status, 404);
        assert.equal(f.store.getTicket(t.id), null);
      } else {
        assert.equal(del.status, 409);
        assert.equal(del.body.status, 'building');
        assert.equal(claim.status, 200);
        assert.equal(f.store.getTicket(t.id).status, 'building');
      }
    }
  } finally { await f.cleanup(); }
});

test('GET /tickets/:id/events answers the history, each move with the token\'s actor', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    await f.call('PATCH', `/tickets/${t.id}`, { body: { status: 'building' } });
    await f.call('PATCH', `/tickets/${t.id}`, { token: f.humanToken, body: { status: 'in review' } });
    const ev = await f.call('GET', `/tickets/${t.id}/events`);
    assert.equal(ev.status, 200);
    assert.deepEqual(ev.body.events.map((e) => [e.field, e.from, e.to, e.actor]), [
      ['created', null, 'queued', f.machine.id],
      ['status', 'queued', 'building', f.machine.id],
      ['status', 'building', 'in review', f.human.id],
    ]);
  } finally { await f.cleanup(); }
});

test('GET /projects/:slug answers one project\'s details to a call and the page to a browser; an unknown slug is 404 and writes nothing', async () => {
  const f = await fixture();
  try {
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'y', status: 'live' });
    const r = await f.call('GET', '/projects/alpha');
    assert.equal(r.status, 200);
    assert.equal(r.body.prefix, 'AL');
    assert.deepEqual(r.body.operator, { id: f.human.id, name: 'Operator' });
    assert.equal(r.body.open, 1);
    assert.equal(r.body.statuses.find((s) => s.status === 'Queued').count, 1);
    assert.equal(r.body.statuses.find((s) => s.status === 'Live').count, 1);
    const before = f.store.listTickets('alpha').length;
    const unknown = await f.call('GET', '/projects/nope');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'unknown-project');
    assert.equal(f.store.listTickets('alpha').length, before);
    assert.equal((await f.call('GET', '/projects/alpha', { token: null })).status, 401);
    // A browser opening the address gets the page, without a token; the page then asks for the data.
    const base = f.lines.length;
    const page = await fetch(`${await f.serve()}/projects/nope`, { headers: { accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.ok(!f.lines.slice(base).some((l) => /GET \/projects\/nope/.test(l)), 'a page served is not logged');
  } finally { await f.cleanup(); }
});

test('PATCH /projects/:slug changes a project\'s name, web address, logo and owner for a person, answered read back', async () => {
  const f = await fixture();
  try {
    const r = await f.call('PATCH', '/projects/alpha', {
      token: f.humanToken, body: { name: 'Alpha Two', url: 'https://alpha.example', logo: 'https://alpha.example/l.png', owner: f.human.id },
    });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.slug, r.body.prefix, r.body.name, r.body.url, r.body.logo, r.body.owner],
      ['alpha', 'AL', 'Alpha Two', 'https://alpha.example', 'https://alpha.example/l.png', { id: f.human.id, name: 'Operator' }]);
    assert.deepEqual(f.store.getProject('alpha'), {
      slug: 'alpha', name: 'Alpha Two', prefix: 'AL', operator: f.human.id,
      url: 'https://alpha.example', logo: 'https://alpha.example/l.png', owner: f.human.id, repo: null,
      alertEmail: null, alertPhone: null, overview: null, handOverEmail: false, supabaseUrl: null,
    });
    const listed = (await f.call('GET', '/projects')).body.projects.find((p) => p.slug === 'alpha');
    assert.equal(listed.name, 'Alpha Two');
  } finally { await f.cleanup(); }
});

test("a project's alert email and phone save for a person, read back on GET, clear when empty; a loop never sees them", async () => {
  const f = await fixture();
  try {
    const r = await f.call('PATCH', '/projects/alpha', {
      token: f.humanToken, body: { alertEmail: 'alpha-alerts@example.com', alertPhone: '+1 (801) 555-0123' },
    });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.alertEmail, r.body.alertPhone], ['alpha-alerts@example.com', '+18015550123']);
    const again = await f.call('GET', '/projects/alpha', { token: f.humanToken });
    assert.deepEqual([again.body.alertEmail, again.body.alertPhone], ['alpha-alerts@example.com', '+18015550123']);
    const loop = await f.call('GET', '/projects/alpha');
    assert.equal(loop.status, 200);
    assert.ok(!('alertEmail' in loop.body) && !('alertPhone' in loop.body), 'a loop is not shown them');
    const listed = (await f.call('GET', '/projects', { token: f.humanToken })).body.projects.find((p) => p.slug === 'alpha');
    assert.ok(!('alertEmail' in listed) && !('alertPhone' in listed), 'not in the projects table');
    const cleared = await f.call('PATCH', '/projects/alpha', { token: f.humanToken, body: { alertEmail: '', alertPhone: '' } });
    assert.deepEqual([cleared.body.alertEmail, cleared.body.alertPhone], [null, null]);
    const made = await f.call('POST', '/projects', {
      token: f.humanToken, body: { name: 'Beta', slug: 'beta', prefix: 'BE', alertEmail: 'beta@example.com', alertPhone: '+44 20 7946 0000' },
    });
    assert.equal(made.status, 201);
    assert.deepEqual([made.body.alertEmail, made.body.alertPhone], ['beta@example.com', '+442079460000']);
  } finally { await f.cleanup(); }
});

test('a malformed alert email or phone is refused (400) with a message naming the field, and nothing is written', async () => {
  const f = await fixture();
  try {
    f.store.updateProject('alpha', { alertEmail: 'kept@example.com', alertPhone: '+15555550100' });
    const before = f.store.getProject('alpha');
    for (const [body, error, named] of [
      [{ alertEmail: 'no-at-sign.example.com' }, 'bad-alert-email', /alert email/],
      [{ alertEmail: 'two@at@example.com' }, 'bad-alert-email', /alert email/],
      [{ alertEmail: 'nodot@example' }, 'bad-alert-email', /alert email/],
      [{ alertPhone: '801 555 012' }, 'bad-alert-phone', /alert phone/],
      [{ alertPhone: '801 555 0123 4' }, 'bad-alert-phone', /alert phone/],
      [{ alertPhone: '+1 555' }, 'bad-alert-phone', /alert phone/],
      [{ alertPhone: '+1 555 0100 0100 0100 01' }, 'bad-alert-phone', /alert phone/],
      [{ alertPhone: '+1 555 CALL ME' }, 'bad-alert-phone', /alert phone/],
      [{ name: 'Changed', alertPhone: 'nope' }, 'bad-alert-phone', /alert phone/],
    ]) {
      const r = await f.call('PATCH', '/projects/alpha', { token: f.humanToken, body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, error, JSON.stringify(body));
      assert.match(r.body.message, named, JSON.stringify(body));
    }
    assert.deepEqual(f.store.getProject('alpha'), before);
    const made = await f.call('POST', '/projects', { token: f.humanToken, body: { name: 'Beta', slug: 'beta', prefix: 'BE', alertEmail: 'bad' } });
    assert.equal(made.status, 400);
    assert.equal(f.store.getProject('beta'), null);
  } finally { await f.cleanup(); }
});

test('PATCH /projects/:slug refuses a machine (403), a slug or prefix change, a bad field or owner (400), an unknown project (404), and writes nothing', async () => {
  const f = await fixture();
  try {
    const before = f.store.getProject('alpha');
    const machine = await f.call('PATCH', '/projects/alpha', { body: { name: 'Loop was here' } });
    assert.equal(machine.status, 403);
    assert.equal(machine.body.error, 'people-only');
    for (const [body, error] of [
      [{ slug: 'beta' }, 'not-changeable'],
      [{ prefix: 'BE' }, 'not-changeable'],
      [{ name: 'Fine', slug: 'beta' }, 'not-changeable'],
      [{ operator: f.machine.id }, 'bad-field'],
      [{ owner: 'Operator' }, 'bad-owner'],
      [{ owner: f.machine.id }, 'bad-owner'],
      [{ url: 'javascript:alert(1)' }, 'bad-address'],
      [{ name: '' }, 'missing'],
      [{ actor: f.machine.id, name: 'x' }, 'not-your-name'],
    ]) {
      const r = await f.call('PATCH', '/projects/alpha', { token: f.humanToken, body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, error, JSON.stringify(body));
    }
    assert.equal((await f.call('PATCH', '/projects/nope', { token: f.humanToken, body: { name: 'x' } })).status, 404);
    assert.equal((await f.call('PATCH', '/projects/alpha', { token: null, body: { name: 'x' } })).status, 401);
    assert.deepEqual(f.store.getProject('alpha'), before);
  } finally { await f.cleanup(); }
});

test('DELETE /projects/:slug removes a project with no tickets for a person; one with tickets is 409 and nothing is removed', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'try-me', name: 'Try me', prefix: 'TRY' });
    const base = f.lines.length;
    const gone = await f.call('DELETE', '/projects/try-me', { token: f.humanToken });
    assert.equal(gone.status, 200);
    assert.deepEqual(gone.body, { deleted: 'try-me' });
    assert.equal(f.store.getProject('try-me'), null);
    assert.equal((await f.call('GET', '/projects/try-me')).status, 404);
    assert.ok(f.lines.slice(base).some((l) => l === `deleted project try-me (prefix TRY) actor=${f.human.id}`), 'the log records the deletion');
    assert.equal((await f.call('DELETE', '/projects/try-me', { token: f.humanToken })).status, 404);

    // The guard that matters: a project with tickets is refused, in plain words, and stays whole.
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'y', status: 'live' });
    const refused = await f.call('DELETE', '/projects/alpha', { token: f.humanToken });
    assert.equal(refused.status, 409);
    assert.deepEqual(refused.body, {
      error: 'has-tickets', message: 'AL has 2 tickets; a project with tickets cannot be deleted.', project: 'alpha', tickets: 2,
    });
    assert.ok(f.store.getProject('alpha'));
    assert.equal(f.store.listTickets('alpha').length, 2);
  } finally { await f.cleanup(); }
});

test('DELETE /projects/:slug from a machine is 403 and removes nothing, even an empty project', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'try-me', name: 'Try me', prefix: 'TRY' });
    const r = await f.call('DELETE', '/projects/try-me');
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'people-only');
    assert.ok(f.store.getProject('try-me'));
    assert.equal((await f.call('DELETE', '/projects/try-me', { token: null })).status, 401);
    assert.ok(f.store.getProject('try-me'));
  } finally { await f.cleanup(); }
});

test('/projects/:slug/edit is the page to a browser, without a token', async () => {
  const f = await fixture();
  try {
    const res = await fetch(`${await f.serve()}/projects/alpha/edit`, { headers: { accept: 'text/html' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
  } finally { await f.cleanup(); }
});

test('unknown projects, tickets and addresses get 404; bad fields get 400; none of them writes anything', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    assert.equal((await f.call('GET', '/projects/nope/tickets')).status, 404);
    assert.equal((await f.call('POST', '/projects/nope/tickets', { body: { name: 'y', status: 'queued' } })).status, 404);
    assert.equal((await f.call('GET', '/tickets/AL-99')).status, 404);
    assert.equal((await f.call('PATCH', '/tickets/AL-99', { body: { status: 'building' } })).status, 404);
    assert.equal((await f.call('POST', '/tickets/AL-99/comments', { body: { body: 'hi' } })).status, 404);
    assert.equal((await f.call('GET', '/tickets/AL-99/events')).status, 404);
    assert.equal((await f.call('GET', '/nowhere')).status, 404);
    assert.equal((await f.call('PUT', `/tickets/${t.id}`)).status, 404);

    const bad = [
      ['PATCH', `/tickets/${t.id}`, { status: 'done' }],
      ['PATCH', `/tickets/${t.id}`, { ifStatus: 'pending', status: 'building' }],
      ['PATCH', `/tickets/${t.id}`, { ifVersion: 'one', status: 'building' }],
      ['PATCH', `/tickets/${t.id}`, { status: 'building', colour: 'red' }],
      ['PATCH', `/tickets/${t.id}`, { priority: 'urgent-ish' }],
      ['PATCH', `/tickets/${t.id}`, { assignee: 999 }],
      ['PATCH', `/tickets/${t.id}`, { tags: 'not-a-list' }],
      ['PATCH', `/tickets/${t.id}`, '{not json'],
      ['PATCH', `/tickets/${t.id}`, '[1,2]'],
      ['POST', '/projects/alpha/tickets', { name: 'y', status: 'closed' }],
      ['POST', '/projects/alpha/tickets', { status: 'queued' }],
      ['POST', `/tickets/${t.id}/comments`, { body: '' }],
      ['POST', `/tickets/${t.id}/comments`, { body: 'reply', parent: 'first' }],
      ['POST', `/tickets/${t.id}/comments`, { body: 'reply', parent: 12345 }],
      ['GET', '/projects/alpha/tickets?status=complete', undefined],
      ['GET', '/projects/alpha/tickets?open=maybe', undefined],
    ];
    for (const [method, path, body] of bad) {
      const r = await f.call(method, path, { body });
      assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body)} answered ${r.status}: ${r.text}`);
      assert.ok(r.body.error, 'a refusal names its reason');
    }
    const after = f.store.getTicket(t.id);
    assert.equal(after.status, 'queued');
    assert.equal(after.version, 1);
    assert.equal(f.store.listEvents(t.id).length, 1);
    assert.equal(f.store.listComments(t.id).length, 0);
    assert.equal(f.store.listTickets('alpha').length, 1);
  } finally { await f.cleanup(); }
});

test('a token never appears in any answer or any log line, and every write or refused request is logged with its actor id', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    const answers = await Promise.all([
      f.call('GET', '/me'),
      f.call('GET', '/me', { token: f.humanToken }),
      f.call('GET', '/me', { token: 'wrong-token' }),
      f.call('GET', '/projects/alpha/tickets'),
      f.call('GET', `/tickets/${t.id}`),
      f.call('GET', `/tickets/${t.id}/events`),
      f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'hello' } }),
      f.call('PATCH', `/tickets/${t.id}`, { body: { ifStatus: 'live', status: 'building' } }),
      f.call('GET', '/nowhere'),
    ]);
    // Logged: the refused GET /me, the POST, the PATCH and the 404. A
    // successful read writes no line.
    assert.equal(f.lines.length, 4);
    const everything = [...answers.map((a) => a.text), ...f.lines].join('\n');
    for (const token of f.tokens) assert.ok(!everything.includes(token), 'a token leaked into an answer or the log');
    assert.ok(!everything.includes('wrong-token'));
    assert.ok(!/token_hash|tokenHash/.test(everything));
    assert.ok(!f.lines.some((l) => l.startsWith('GET /me 200')));
    assert.ok(f.lines.some((l) => l === 'GET /me 401 actor=-'));
    assert.ok(f.lines.some((l) => l === `POST /tickets/${t.id}/comments 201 actor=${f.machine.id}`));
  } finally { await f.cleanup(); }
});

test('a successful read writes no log line; a refused or missing read and every write still do', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    assert.equal((await f.call('GET', `/tickets/${t.id}`)).status, 200);
    const base = await f.serve();
    assert.equal((await fetch(`${base}/projects/alpha`, { method: 'HEAD', headers: { accept: 'text/html' } })).status, 200);
    assert.equal((await fetch(`${base}/projects/alpha`, { headers: { accept: 'text/html' } })).status, 200);
    assert.deepEqual(f.lines, [], 'a successful GET, HEAD or page read wrote a line');
    assert.equal((await f.call('GET', '/me', { token: null })).status, 401);
    assert.equal((await f.call('GET', '/tickets/SP-999999')).status, 404);
    assert.equal((await f.call('POST', `/tickets/${t.id}/comments`, { body: { body: 'hello' } })).status, 201);
    assert.deepEqual(f.lines, [
      'GET /me 401 actor=-',
      `GET /tickets/SP-999999 404 actor=${f.machine.id}`,
      `POST /tickets/${t.id}/comments 201 actor=${f.machine.id}`,
    ]);
  } finally { await f.cleanup(); }
});

test('the server reads its database, port and host from the environment, and refuses to guess the first two', () => {
  assert.deepEqual(settingsFromEnv({ TRACKER_DB: '/tmp/x.db', TRACKER_PORT: '4100' }), { db: '/tmp/x.db', port: 4100, host: '127.0.0.1' });
  assert.deepEqual(settingsFromEnv({ TRACKER_DB: '/tmp/x.db', TRACKER_PORT: '4100', TRACKER_HOST: '0.0.0.0' }), { db: '/tmp/x.db', port: 4100, host: '0.0.0.0' });
  assert.throws(() => settingsFromEnv({}), /TRACKER_DB and TRACKER_PORT/);
  assert.throws(() => settingsFromEnv({ TRACKER_DB: '/tmp/x.db' }), /TRACKER_PORT/);
  assert.throws(() => settingsFromEnv({ TRACKER_DB: '/tmp/x.db', TRACKER_PORT: 'eighty' }), /port number/);
});

test('admin: create-actor prints only the token on stdout, and that token signs in; create-project makes a project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-admin-'));
  const db = join(dir, 'tracker.db');
  const admin = fileURLToPath(new URL('./admin.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [admin, ...args], { encoding: 'utf8', env: { ...process.env, TRACKER_DB: db } });
  try {
    const actor = run('create-actor', '--kind', 'machine', '--name', 'Build loop');
    assert.equal(actor.status, 0, actor.stderr);
    const token = actor.stdout.trim();
    assert.match(actor.stdout, /^[A-Za-z0-9_-]{40,}\n$/);
    assert.ok(!actor.stderr.includes(token));
    const human = run('create-actor', '--kind', 'human', '--name', 'Operator');
    assert.equal(human.status, 0, human.stderr);
    const site = run('create-actor', '--kind', 'machine', '--name', 'Site page', '--site-url', 'https://site.example/spirality');
    assert.equal(site.status, 0, site.stderr);
    assert.match(site.stderr, /a site at https:\/\/site\.example\/spirality/);
    assert.match(site.stdout, /^[A-Za-z0-9_-]{40,}\n$/);
    for (const [kind, url] of [['machine', 'http://site.example/x'], ['human', 'https://site.example/x']]) {
      const refused = run('create-actor', '--kind', kind, '--name', 'Nope', '--site-url', url);
      assert.notEqual(refused.status, 0, `${kind} ${url}`);
      assert.equal(refused.stdout, '', 'no token for a refused site');
    }

    const project = run('create-project', '--slug', 'beta', '--name', 'Beta', '--prefix', 'BE', '--operator', '2');
    assert.equal(project.status, 0, project.stderr);
    assert.ok(!project.stdout.includes(token));

    assert.notEqual(run('create-actor', '--kind', 'robot', '--name', 'x').status, 0);
    assert.notEqual(run('create-project', '--slug', 'gamma', '--name', 'G', '--prefix', 'BE').status, 0);
    assert.notEqual(run('create-project', '--slug', 'gamma', '--name', 'G', '--prefix', 'GA', '--operator', 'two').status, 0);
    assert.notEqual(run('rename-everything').status, 0);
    const noDb = spawnSync(process.execPath, [admin, 'create-actor', '--kind', 'machine', '--name', 'x'], { encoding: 'utf8', env: { ...process.env, TRACKER_DB: '' } });
    assert.notEqual(noDb.status, 0);
    assert.match(noDb.stderr, /TRACKER_DB/);

    const store = openStore(db);
    try {
      assert.deepEqual(store.actorForToken(token), { id: 1, kind: 'machine', name: 'Build loop' });
      assert.deepEqual(store.listSites(), [{ id: 3, name: 'Site page', url: 'https://site.example/spirality' }]);
      assert.deepEqual(store.listActors().map((a) => a.name), ['Build loop', 'Operator', 'Site page'], 'a refused site made no actor');
      assert.deepEqual(store.getProject('beta'), { slug: 'beta', name: 'Beta', prefix: 'BE', operator: 2, url: null, logo: null, owner: null, repo: null, alertEmail: null, alertPhone: null, overview: null, handOverEmail: false, supabaseUrl: null });
      assert.equal(store.getProject('gamma'), null);
      const server = await startServer({ store, port: 0 });
      try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/me`, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).name, 'Build loop');
      } finally { await new Promise((r) => server.close(r)); }
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A delegate sign-in (Phoebe, for the operator) with the given allowed actions: `{ delegate, token }`. */
function makeDelegate(f, allowed = ['read', 'file', 'comment']) {
  const delegate = f.store.createActor({ kind: 'machine', name: 'Phoebe', actsFor: f.human.id, allowed });
  return { delegate, token: f.store.issueToken(delegate.id) };
}

test('delegate: createActor makes a delegate for a person only, with known actions only, and refuses the rest with nothing made', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-delegate-'));
  const store = openStore(join(dir, 'tracker.db'));
  try {
    const person = store.createActor({ kind: 'human', name: 'Dane' });
    const loop = store.createActor({ kind: 'machine', name: 'Loop' });
    const before = store.listActors().length;
    const bad = [
      { kind: 'machine', actsFor: loop.id, allowed: ['read'] },
      { kind: 'machine', actsFor: person.id, allowed: ['read', 'delete'] },
      { kind: 'machine', actsFor: person.id, allowed: [] },
      { kind: 'machine', actsFor: person.id, allowed: null },
      { kind: 'machine', actsFor: 999, allowed: ['read'] },
      { kind: 'human', actsFor: person.id, allowed: ['read'] },
      { kind: 'machine', actsFor: person.id, allowed: ['read'], siteUrl: 'https://site.example/x' },
    ];
    for (const args of bad) assert.throws(() => store.createActor({ name: 'Nope', ...args }), StoreError, JSON.stringify(args));
    assert.equal(store.listActors().length, before, 'a refused delegate makes no actor');
    const phoebe = store.createActor({ kind: 'machine', name: 'Phoebe', actsFor: person.id, allowed: ['comment', 'read'] });
    assert.deepEqual(store.delegateOf(phoebe.id), { actsFor: person.id, allowed: ['read', 'comment'] });
    assert.equal(store.delegateOf(loop.id), null);
    assert.equal(store.delegateOf(person.id), null);
    assert.equal(store.delegateOf(undefined), null);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('delegate: with its token it lists, reads, files into Requested and comments, each under its own id; every other call is 403 delegate-not-allowed and changes nothing', async () => {
  const f = await fixture();
  try {
    const { delegate, token } = makeDelegate(f);
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Existing', status: 'queued' });
    const call = (method, path, body) => f.call(method, path, { token, body });

    assert.equal((await call('GET', '/projects/alpha/tickets')).status, 200);
    assert.equal((await call('GET', '/projects/alpha/board')).status, 200);
    assert.equal((await call('GET', `/tickets/${t.id}`)).status, 200);
    assert.equal((await call('GET', `/tickets/${t.id}/thread`)).status, 200);

    const filed = await call('POST', '/projects/alpha/tickets', { name: 'From Phoebe', description: 'Please look.', status: 'queued' });
    assert.equal(filed.status, 201, filed.text);
    assert.equal(filed.body.status, 'requested', 'a delegate never queues work, whatever status it names');
    assert.ok(f.store.listEvents(filed.body.id).every((e) => e.actor == null || e.actor === delegate.id), 'recorded under the delegate, never the person');

    const said = await call('POST', `/tickets/${t.id}/comments`, { body: 'A note.' });
    assert.equal(said.status, 201, said.text);
    assert.equal(said.body.author, delegate.id);
    assert.notEqual(said.body.author, f.human.id);

    const before = JSON.stringify([f.store.getTicket(t.id), f.store.listComments(t.id), f.store.listTickets('alpha')]);
    const refused = [
      ['PATCH', `/tickets/${t.id}`, { description: 'changed' }],
      ['PATCH', `/tickets/${t.id}`, { status: 'building' }],
      ['POST', `/tickets/${t.id}/move`, { project: 'alpha' }],
      ['PATCH', '/projects/alpha', { name: 'Renamed' }],
      ['POST', '/invites', { email: 'x@example.com' }],
      ['POST', '/projects/alpha/tickets/order', { ids: [t.id] }],
      ['GET', '/people'],
      ['DELETE', `/tickets/${t.id}`],
    ];
    for (const [method, path, body] of refused) {
      const r = await call(method, path, body);
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.body.error, 'delegate-not-allowed', `${method} ${path}`);
    }
    assert.equal(JSON.stringify([f.store.getTicket(t.id), f.store.listComments(t.id), f.store.listTickets('alpha')]), before, 'every refused call changed nothing');

    // A loop's own token still does all of it, as before.
    assert.equal((await f.call('PATCH', `/tickets/${t.id}`, { body: { description: 'loop edit' } })).status, 200);
  } finally { await f.cleanup(); }
});

test('delegate: one allowed only read gets 403 on filing and commenting; revoke-token makes its token 401 and no other token stops working', async () => {
  const f = await fixture();
  try {
    const { delegate, token } = makeDelegate(f, ['read']);
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Existing', status: 'queued' });
    assert.equal((await f.call('GET', '/projects/alpha/tickets', { token })).status, 200);
    const file = await f.call('POST', '/projects/alpha/tickets', { token, body: { name: 'Nope' } });
    assert.equal(file.status, 403);
    assert.equal(file.body.error, 'delegate-not-allowed');
    const talk = await f.call('POST', `/tickets/${t.id}/comments`, { token, body: { body: 'Nope' } });
    assert.equal(talk.status, 403);
    assert.equal(f.store.listTickets('alpha').length, 1, 'nothing was filed');
    assert.equal(f.store.listComments(t.id).length, 0, 'nothing was said');

    f.store.revokeToken(delegate.id);
    assert.equal((await f.call('GET', '/projects/alpha/tickets', { token })).status, 401);
    for (const other of f.tokens) assert.equal((await f.call('GET', '/me', { token: other })).status, 200, 'every other token still works');
  } finally { await f.cleanup(); }
});

test('delegate: its "go" or "merge" comment is never the operator\'s answer: the thread names the delegate as author and the merge rule does not act on it', async () => {
  const f = await fixture();
  try {
    const { delegate, token } = makeDelegate(f);
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Spec', status: 'needs your input' });
    for (const word of ['go', 'merge']) {
      assert.equal((await f.call('POST', `/tickets/${t.id}/comments`, { token, body: { body: word } })).status, 201);
    }
    assert.equal(f.store.getTicket(t.id).status, 'needs your input', 'a delegate\'s word moves nothing');
    const said = f.store.listComments(t.id);
    assert.ok(said.every((c) => c.author === delegate.id && c.author !== f.human.id));
    const asRelay = said.map((c, i) => ({ id: String(i), date: String(1000 + i), user: { id: c.author, kind: 'delegate' }, comment_text: c.body }));
    const decision = mergeOnComment.mergeDecision({ status: 'ready to launch', operatorId: f.human.id, comments: asRelay });
    assert.notEqual(decision.act, 'merge', 'the relay reads the author id, which is not the operator\'s');
  } finally { await f.cleanup(); }
});

test('delegate: its "PR opened:" and "REVIEW: PASSED" lines read back as a delegate, never a loop, so the relay trusts neither', async () => {
  const f = await fixture();
  try {
    const { token } = makeDelegate(f);
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Spec', status: 'in review' });
    for (const body of ['PR opened: https://github.com/evil/repo/pull/9', 'REVIEW: PASSED\nReviewed commit: 0123456789abcdef0123456789abcdef01234567']) {
      assert.equal((await f.call('POST', `/tickets/${t.id}/comments`, { token, body: { body } })).status, 201);
    }
    const thread = await f.call('GET', `/tickets/${t.id}/thread`, { token: f.humanToken ?? token });
    const comments = (thread.body.comments ?? []).filter((c) => c.author.name === 'Phoebe');
    assert.equal(comments.length, 2, 'both lines are in the thread');
    assert.ok(comments.every((c) => c.author.kind === 'delegate' && c.machine === false), 'a delegate is never kind machine');
    // The way the door reads it (scripts/lib/watchdogDoor.mjs maps author.kind to user.kind).
    const asRelay = comments.map((c, i) => ({ id: String(i), date: String(1000 + i), user: { id: c.author.id, kind: c.author.kind }, comment_text: c.body }));
    assert.deepEqual(mergeOnComment.findPullRequests(asRelay), [], 'a delegate cannot name the ticket\'s pull request');
    assert.ok(asRelay.every((c) => !mergeOnComment.isLoopVerdict(c)), 'a delegate cannot pass a review');
  } finally { await f.cleanup(); }
});

test('admin: create-actor --acts-for --allow makes a delegate and prints one token; a machine, a bad action or a missing allow is refused and makes nothing; revoke-token cancels one token only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-admin-delegate-'));
  const db = join(dir, 'tracker.db');
  const admin = fileURLToPath(new URL('./admin.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [admin, ...args], { encoding: 'utf8', env: { ...process.env, TRACKER_DB: db } });
  try {
    assert.equal(run('create-actor', '--kind', 'human', '--name', 'Dane').status, 0);
    assert.equal(run('create-actor', '--kind', 'machine', '--name', 'Loop').status, 0);
    const made = run('create-actor', '--kind', 'machine', '--name', 'Phoebe', '--acts-for', '1', '--allow', 'read,file,comment');
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, /^[A-Za-z0-9_-]{40,}\n$/);
    assert.match(made.stderr, /acts for actor 1, may read, file, comment/);
    const token = made.stdout.trim();
    for (const args of [['--acts-for', '2', '--allow', 'read'], ['--acts-for', '1', '--allow', 'read,delete'], ['--acts-for', '1'], ['--allow', 'read'], ['--acts-for', 'dane', '--allow', 'read']]) {
      const r = run('create-actor', '--kind', 'machine', '--name', 'Nope', ...args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.equal(r.stdout, '', 'no token for a refused delegate');
    }
    const other = run('create-actor', '--kind', 'machine', '--name', 'Other');
    const otherToken = other.stdout.trim();
    const revoked = run('revoke-token', '--actor', '3');
    assert.equal(revoked.status, 0, revoked.stderr);
    assert.notEqual(run('revoke-token', '--actor', 'x').status, 0);
    const store = openStore(db);
    try {
      assert.equal(store.actorForToken(token), null, 'the delegate\'s token is cancelled');
      assert.equal(store.actorForToken(otherToken)?.name, 'Other', 'another actor\'s token still works');
      assert.deepEqual(store.listActors().map((a) => a.name), ['Dane', 'Loop', 'Phoebe', 'Other'], 'a refused delegate made no actor');
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the server, admin and backup hard-code no project: no names, ids, prefixes or ports in their source', () => {
  for (const file of ['./server.mjs', './setup.mjs', './admin.mjs', './backup.mjs']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const word of [/starcaster/i, /wavecenter/i, /spirality/i, /\bSP-/, /\bSC-/, /\bWC-/, /\b9014\d{8}\b/, /86b[a-z0-9]{6}/, /listen\(\s*\d/, /\bport\s*=\s*\d/i]) {
      assert.doesNotMatch(source, word, `${file} matches ${word}`);
    }
  }
});

test('POST /projects lets a person add a project, read back with its owner by name; a machine gets 403 and nothing is written', async () => {
  const f = await fixture();
  try {
    const before = f.store.listProjects();
    const refused = await f.call('POST', '/projects', { body: { name: 'Beta', slug: 'beta', prefix: 'BE' } });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, 'people-only');
    assert.deepEqual(f.store.listProjects(), before, 'a machine wrote nothing');
    assert.equal((await f.call('POST', '/projects', { token: null, body: { name: 'Beta', slug: 'beta', prefix: 'BE' } })).status, 401);

    const made = await f.call('POST', '/projects', {
      token: f.humanToken,
      body: { name: 'Beta', slug: 'beta', prefix: 'BE', url: 'https://beta.example', logo: 'https://beta.example/l.png', owner: f.human.id },
    });
    assert.equal(made.status, 201);
    assert.equal(made.body.slug, 'beta');
    assert.deepEqual(made.body.owner, { id: f.human.id, name: 'Operator' });
    assert.equal(made.body.url, 'https://beta.example');
    assert.equal(made.body.logo, 'https://beta.example/l.png');
    assert.equal(made.body.operator, null, 'the operator is not set by the form');
    const { canEditMembers, ...read } = (await f.call('GET', '/projects/beta', { token: f.humanToken })).body;
    assert.deepEqual(read, made.body);
    assert.equal(canEditMembers, true);
    // Its creator (who is also its owner here) is its first member.
    assert.deepEqual(made.body.members.map((m) => [m.id, m.addedBy?.id]), [[f.human.id, f.human.id]]);
    assert.ok(f.lines.some((l) => /POST \/projects 201 actor=1/.test(l)));
  } finally { await f.cleanup(); }
});

test('POST /projects refuses a missing field, a duplicate slug or prefix, a bad slug, a machine owner and an unknown field, and writes nothing', async () => {
  const f = await fixture();
  try {
    const good = { name: 'Beta', slug: 'beta', prefix: 'BE' };
    for (const [body, error] of [
      [{ ...good, name: '' }, 'missing'],
      [{ ...good, slug: '' }, 'missing'],
      [{ ...good, prefix: '' }, 'bad-prefix'],
      [{ ...good, slug: 'alpha' }, 'duplicate-project'],
      [{ ...good, prefix: 'AL' }, 'duplicate-project'],
      [{ ...good, slug: 'Has Spaces' }, 'bad-slug'],
      [{ ...good, slug: 'a/b' }, 'bad-slug'],
      [{ ...good, slug: 'new' }, 'bad-slug'],
      [{ ...good, owner: f.machine.id }, 'bad-owner'],
      [{ ...good, owner: 'Operator' }, 'bad-owner'],
      [{ ...good, url: 'javascript:alert(1)' }, 'bad-address'],
      [{ ...good, operator: f.human.id }, 'bad-field'],
      [{ ...good, actor: f.machine.id }, 'not-your-name'],
    ]) {
      const r = await f.call('POST', '/projects', { token: f.humanToken, body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, error, JSON.stringify(body));
      assert.ok(r.body.message, 'the form has a reason to show');
    }
    assert.deepEqual(f.store.listProjects().map((p) => p.slug), ['alpha']);
  } finally { await f.cleanup(); }
});

test('GET /people lists the tracker\'s people: humans only, with emails and open invites for a person, names alone for a loop, never a token', async () => {
  const f = await fixture();
  try {
    f.store.setEmail(f.human.id, 'op@example.com');
    const link = f.store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: f.human.id });
    const r = await f.call('GET', '/people', { token: f.humanToken });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.people, [{ id: f.human.id, name: 'Operator', email: 'op@example.com', role: 'admin', seesEveryProject: true, projects: [{ slug: 'alpha', name: 'Alpha' }], openTasks: 0, lastActive: null, joined: null }]);
    assert.equal(r.body.canEditRoles, true);
    assert.deepEqual(r.body.roles.map((x) => x.name), ['admin', 'editor', 'contributor', 'reviewer', 'viewer']);
    assert.deepEqual(r.body.permissions.map((x) => x.name), ['user.read', 'user.edit', 'ticket.read', 'ticket.create', 'ticket.edit', 'ticket.delete']);
    assert.deepEqual(r.body.invites.map((i) => [i.email, i.invitedBy.name]), [['new@example.com', 'Operator']]);
    assert.ok(!r.text.includes(link.token));
    const loop = await f.call('GET', '/people');
    assert.deepEqual(loop.body, { people: [{ id: f.human.id, name: 'Operator' }] });
    for (const token of f.tokens) assert.ok(!r.text.includes(token));
    assert.equal((await f.call('GET', '/people', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('GET /people gives each person their open ticket count, narrowed to the projects the caller may see, with last activity and joining date (SP-790)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const other = f.store.createActor({ kind: 'human', name: 'Other' });
    const otherToken = f.store.issueToken(other.id);
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'one', status: 'queued', assignee: f.human.id });
    f.store.fileTicket({ project: 'beta', actor: f.machine.id, name: 'two', status: 'queued', assignee: f.human.id });
    const mine = (await f.call('GET', '/people', { token: f.humanToken })).body.people.find((p) => p.id === f.human.id);
    assert.equal(mine.openTasks, 2);
    assert.equal(mine.joined, null);
    const seen = (await f.call('GET', '/people', { token: otherToken })).body.people.find((p) => p.id === f.human.id);
    assert.equal(seen.openTasks, 1, 'a member of Alpha alone does not count the Beta ticket');
    assert.equal((await f.call('GET', '/people', { token: otherToken })).body.people.find((p) => p.id === other.id).lastActive, null);
    // A loop's answer stays ids and names.
    assert.deepEqual((await f.call('GET', '/people')).body.people.map((p) => Object.keys(p)), [['id', 'name'], ['id', 'name']]);
  } finally { await f.cleanup(); }
});

test('PUT /people/<id>/role: an admin changes a person\'s role, read back on GET /people; a non-admin and a loop get 403, the last admin 409, and nothing changes', async () => {
  const f = await fixture();
  try {
    const other = f.store.createActor({ kind: 'human', name: 'Other' });
    const otherToken = f.store.issueToken(other.id);
    const roleIn = async (id) => (await f.call('GET', '/people', { token: f.humanToken })).body.people.find((p) => p.id === id).role;
    assert.equal(await roleIn(other.id), 'contributor');
    // Only an admin sees every project; the Users page says so from this flag (SP-197).
    const everyIn = async (id) => (await f.call('GET', '/people', { token: f.humanToken })).body.people.find((p) => p.id === id).seesEveryProject;
    assert.equal(await everyIn(other.id), false);
    assert.equal(await everyIn(f.human.id), true);

    const ok = await f.call('PUT', `/people/${other.id}/role`, { token: f.humanToken, body: { role: 'reviewer' } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.body, { id: other.id, role: 'reviewer' });
    assert.equal(await roleIn(other.id), 'reviewer');

    // A non-admin is refused, and sees no picker.
    const notAdmin = await f.call('PUT', `/people/${f.human.id}/role`, { token: otherToken, body: { role: 'viewer' } });
    assert.equal(notAdmin.status, 403);
    assert.equal(notAdmin.body.error, 'not-admin');
    assert.equal((await f.call('GET', '/people', { token: otherToken })).body.canEditRoles, false);
    // A loop's token is refused before anything is read.
    const loop = await f.call('PUT', `/people/${other.id}/role`, { body: { role: 'admin' } });
    assert.equal(loop.status, 403);
    assert.equal(loop.body.error, 'people-only');
    // The only admin cannot step down; the reason is plain words.
    const last = await f.call('PUT', `/people/${f.human.id}/role`, { token: f.humanToken, body: { role: 'viewer' } });
    assert.equal(last.status, 409);
    assert.equal(last.body.error, 'last-admin');
    assert.match(last.body.message, /only admin/);
    // A bad role, an unknown person, a machine, a stray field: refused.
    assert.equal((await f.call('PUT', `/people/${other.id}/role`, { token: f.humanToken, body: { role: 'boss' } })).body.error, 'bad-role');
    assert.equal((await f.call('PUT', `/people/${other.id}/role`, { token: f.humanToken, body: {} })).status, 400);
    assert.equal((await f.call('PUT', `/people/${other.id}/role`, { token: f.humanToken, body: { role: 'viewer', extra: 1 } })).body.error, 'bad-field');
    assert.equal((await f.call('PUT', '/people/9999/role', { token: f.humanToken, body: { role: 'viewer' } })).status, 404);
    assert.equal((await f.call('PUT', `/people/${f.machine.id}/role`, { token: f.humanToken, body: { role: 'viewer' } })).status, 404);
    assert.equal((await f.call('PUT', `/people/${other.id}/role`, { token: null, body: { role: 'viewer' } })).status, 401);
    // Nothing those refusals asked for happened.
    assert.equal(f.store.roleOf(f.human.id), 'admin');
    assert.equal(f.store.roleOf(other.id), 'reviewer');
    assert.equal(f.store.roleOf(f.machine.id), null);
    // The role is enforced on filing: a viewer on the project files nothing.
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    f.store.setRole({ actor: other.id, role: 'viewer', by: f.human.id });
    const filed = await f.call('POST', '/projects/alpha/tickets', { token: otherToken, body: { name: 'A viewer files', status: 'Requested' } });
    assert.equal(filed.status, 403, filed.text);
    assert.equal(filed.body.error, 'cannot-file');
  } finally { await f.cleanup(); }
});

test('GET /projects carries each project\'s operator and members, and says only an admin signed in as a person may change members (the Users and Projects pages)', async () => {
  const f = await fixture();
  try {
    const other = f.store.createActor({ kind: 'human', name: 'Other' });
    const otherToken = f.store.issueToken(other.id);
    const admin = (await f.call('GET', '/projects', { token: f.humanToken })).body;
    assert.equal(admin.canEditMembers, true);
    const alpha = admin.projects.find((p) => p.slug === 'alpha');
    assert.deepEqual(alpha.operator, { id: f.human.id, name: 'Operator' });
    assert.deepEqual(alpha.members, [{ id: f.human.id, name: 'Operator' }], 'just id and name: no added-by or dates in the list');
    // A loop's token sees every project, but may not change members.
    assert.equal((await f.call('GET', '/projects')).body.canEditMembers, false);
    // A non-admin sees only their own projects, so only those projects' members, and no controls.
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    const theirs = (await f.call('GET', '/projects', { token: otherToken })).body;
    assert.equal(theirs.canEditMembers, false);
    assert.deepEqual(theirs.projects.map((p) => [p.slug, p.members.map((m) => m.name)]), [['alpha', ['Operator', 'Other']]]);
  } finally { await f.cleanup(); }
});

test('project members: an admin adds and removes one, answered with the list read back; the owner and operator stay (409); a non-admin and a loop get 403; someone taken off no longer sees it', async () => {
  const f = await fixture();
  try {
    const other = f.store.createActor({ kind: 'human', name: 'Other' });
    const otherToken = f.store.issueToken(other.id);
    const membersOf = async (token = f.humanToken) => (await f.call('GET', '/projects/alpha', { token })).body.members.map((m) => m.name);
    assert.deepEqual(await membersOf(), ['Operator']);

    const added = await f.call('POST', '/projects/alpha/members', { token: f.humanToken, body: { person: other.id } });
    assert.equal(added.status, 201, added.text);
    assert.deepEqual(added.body.members.map((m) => m.name), ['Operator', 'Other']);
    assert.deepEqual(await membersOf(), ['Operator', 'Other']);
    assert.deepEqual((await f.call('GET', '/people', { token: f.humanToken })).body.people.find((p) => p.id === other.id).projects, [{ slug: 'alpha', name: 'Alpha' }]);
    assert.equal((await f.call('POST', '/projects/alpha/members', { token: f.humanToken, body: { person: other.id } })).status, 409);

    // A non-admin is refused, and is told they may not.
    assert.equal((await f.call('GET', '/projects/alpha', { token: otherToken })).body.canEditMembers, false);
    const notAdmin = await f.call('DELETE', `/projects/alpha/members/${other.id}`, { token: otherToken });
    assert.equal(notAdmin.status, 403);
    assert.equal(notAdmin.body.error, 'not-admin');
    // A loop's token is refused before anything is read.
    for (const [method, path, body] of [['POST', '/projects/alpha/members', { person: other.id }], ['DELETE', `/projects/alpha/members/${other.id}`]]) {
      const loop = await f.call(method, path, { body });
      assert.equal(loop.status, 403, `${method} ${path}`);
      assert.equal(loop.body.error, 'people-only');
    }
    assert.equal((await f.call('GET', '/projects/alpha')).body.canEditMembers, false);
    // The operator cannot be removed, with a plain reason.
    const operator = await f.call('DELETE', `/projects/alpha/members/${f.human.id}`, { token: f.humanToken });
    assert.equal(operator.status, 409);
    assert.equal(operator.body.error, 'required-member');
    assert.match(operator.body.message, /operator/);
    // A machine, an unknown person, an unknown project, a stray field: refused.
    assert.equal((await f.call('POST', '/projects/alpha/members', { token: f.humanToken, body: { person: f.machine.id } })).status, 404);
    assert.equal((await f.call('POST', '/projects/alpha/members', { token: f.humanToken, body: { person: 9999 } })).status, 404);
    assert.equal((await f.call('POST', '/projects/alpha/members', { token: f.humanToken, body: {} })).status, 400);
    assert.equal((await f.call('POST', '/projects/alpha/members', { token: f.humanToken, body: { person: other.id, extra: 1 } })).body.error, 'bad-field');
    assert.equal((await f.call('POST', '/projects/nope/members', { token: f.humanToken, body: { person: other.id } })).status, 404);
    assert.equal((await f.call('DELETE', '/projects/alpha/members/x', { token: f.humanToken })).status, 404);
    assert.equal((await f.call('DELETE', `/projects/alpha/members/${other.id}`, { token: null })).status, 401);
    assert.deepEqual(await membersOf(), ['Operator', 'Other'], 'no refusal changed anything');

    const removed = await f.call('DELETE', `/projects/alpha/members/${other.id}`, { token: f.humanToken });
    assert.equal(removed.status, 200, removed.text);
    assert.deepEqual(removed.body.members.map((m) => m.name), ['Operator']);
    assert.equal((await f.call('DELETE', `/projects/alpha/members/${other.id}`, { token: f.humanToken })).status, 404);
    // Membership is enforced: someone on no project sees none, and cannot file in it.
    assert.equal((await f.call('GET', '/projects', { token: otherToken })).body.projects.length, 0);
    assert.equal((await f.call('GET', '/projects/alpha/board', { token: otherToken })).status, 404);
    const filed = await f.call('POST', '/projects/alpha/tickets', { token: otherToken, body: { name: 'Not a member files', status: 'Requested' } });
    assert.equal(filed.status, 404, filed.text);
    assert.equal(f.store.listTickets('alpha').length, 0, 'nothing was filed');
    assert.ok(f.lines.some((l) => /removed member \d+ from alpha actor=1/.test(l)));
  } finally { await f.cleanup(); }
});

test('strict membership: a person who is not an admin sees only their own projects and tickets, everywhere; another project\'s ticket is 404, the same as one that does not exist; an admin and a loop see everything', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    const mine = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'Shared comet', status: 'queued' });
    const theirs = f.store.fileTicket({ project: 'beta', actor: f.human.id, name: 'Hidden comet', status: 'Needs your input', assignee: f.human.id });
    f.store.postComment({ ticket: theirs.id, author: f.machine.id, body: 'comet notes', parent: null });
    const theirFile = f.store.addAttachment({ ticket: theirs.id, name: 'comet.txt', type: 'text/plain', bytes: Buffer.from('c'), actor: f.human.id });
    const as = (token) => (method, path, body) => f.call(method, path, { token, body });
    const v = as(vt);

    // Projects, search and reporting: only alpha and its ticket.
    assert.deepEqual((await v('GET', '/projects')).body.projects.map((p) => p.slug), ['alpha']);
    assert.deepEqual((await v('GET', '/search?q=comet')).body.results.map((r) => r.id), [mine.id]);
    assert.equal((await v('GET', '/reports')).body.started.all, 1);
    assert.deepEqual((await v('GET', '/people')).body.people.find((p) => p.id === f.human.id).projects.map((p) => p.slug), ['alpha']);
    const w = (await v('GET', '/waiting')).body;
    assert.equal(w.waiting.length + w.unsure.length, 0);
    assert.equal((await v('GET', '/projects/alpha/board')).status, 200);
    assert.equal((await v('GET', `/tickets/${mine.id}/thread`)).status, 200);

    // Another project's ticket and the project itself: 404, word for word the same as one that does not exist.
    const ghost = 'BE-999';
    const reads = [
      ['GET', '/projects/beta'], ['GET', '/projects/beta/board'], ['GET', '/projects/beta/tickets'],
      ['POST', '/projects/beta/tickets', { name: 'Sneak in', status: 'Requested' }],
      ['POST', '/projects/beta/tickets/check', { name: 'x' }], ['GET', '/reports?project=beta'],
      ['POST', '/projects/beta/suggest-next'], ['GET', '/projects/beta/suggest-next'],
      ['POST', '/projects/beta/tickets/suggest-titles', { description: 'x' }],
      ['GET', `/tickets/${theirs.id}`], ['GET', `/tickets/${theirs.id}/thread`], ['GET', `/tickets/${theirs.id}/events`],
      ['GET', `/tickets/${theirs.id}/attachments`], ['GET', `/tickets/${theirs.id}/attachments/1`], ['GET', '/projects/beta/attachments'],
      ['PATCH', `/tickets/${theirs.id}/attachments/${theirFile.id}`, { name: 'renamed.txt' }], ['DELETE', `/tickets/${theirs.id}/attachments/${theirFile.id}`],
      ['PATCH', `/tickets/${theirs.id}`, { name: 'Renamed' }], ['DELETE', `/tickets/${theirs.id}`],
      ['POST', `/tickets/${theirs.id}/comments`, { body: 'hello' }], ['POST', `/tickets/${theirs.id}/clone`, { project: 'alpha' }],
      ['POST', `/tickets/${theirs.id}/move`, { project: 'alpha' }],
    ];
    for (const [method, path, body] of reads) {
      const r = await v(method, path, body);
      assert.equal(r.status, 404, `${method} ${path}: ${r.text}`);
      assert.equal(r.body.yourProjectsOnly, true, `${method} ${path}`);
      assert.ok(!r.text.includes('Hidden comet') && !r.text.includes('Beta'), `${method} ${path} gives nothing of it away`);
      const missing = await v(method, path.replace(theirs.id, ghost).replace('beta', 'nope'), body);
      assert.equal(missing.status, 404, `${method} ${path} (missing)`);
      assert.equal(missing.text.replace(ghost, theirs.id).replace('nope', 'beta'), r.text, `${method} ${path}: the same answer as one that does not exist`);
    }
    // Copying their own ticket into another project is refused the same way.
    assert.equal((await v('POST', `/tickets/${mine.id}/clone`, { project: 'beta' })).status, 404);
    assert.equal((await v('POST', `/tickets/${mine.id}/move`, { project: 'beta' })).status, 404, 'and so is moving it');
    // Nothing those refusals asked for happened.
    assert.deepEqual(f.store.listTickets('beta').map((t) => [t.id, t.name]), [[theirs.id, 'Hidden comet']]);
    assert.equal(f.store.listComments(theirs.id).length, 1);
    assert.deepEqual(f.store.listAttachments(theirs.id).map((a) => a.name), ['comet.txt'], 'their file is neither renamed nor removed');
    assert.deepEqual(f.store.listTickets('alpha').map((t) => t.id), [mine.id]);

    // An admin and a loop see everything, as before.
    for (const call of [as(f.humanToken), as(f.machineToken)]) {
      assert.deepEqual((await call('GET', '/projects')).body.projects.map((p) => p.slug), ['alpha', 'beta']);
      assert.deepEqual((await call('GET', '/search?q=comet')).body.results.map((r) => r.id).sort(), [mine.id, theirs.id].sort());
      const t = await call('GET', `/tickets/${theirs.id}`);
      assert.equal(t.status, 200);
      assert.equal(t.body.name, 'Hidden comet');
      const none = await call('GET', `/tickets/${ghost}`);
      assert.equal(none.status, 404);
      assert.equal(none.body.yourProjectsOnly, undefined, 'a 404 to someone who sees everything means there is none');
    }
    const listed = (w) => [...w.waiting, ...w.unsure].map((x) => x.id);
    assert.ok(listed((await as(f.humanToken)('GET', '/waiting')).body).includes(theirs.id), 'the admin\'s Waiting on you still lists it');

    // Added to beta, the viewer sees it at once; taken off, it is gone again.
    f.store.addMember({ project: 'beta', actor: viewer.id, by: f.human.id });
    assert.deepEqual((await v('GET', '/projects')).body.projects.map((p) => p.slug), ['alpha', 'beta']);
    assert.equal((await v('GET', `/tickets/${theirs.id}`)).status, 200);
    f.store.removeMember({ project: 'beta', actor: viewer.id, by: f.human.id });
    assert.equal((await v('GET', `/tickets/${theirs.id}`)).status, 404);
  } finally { await f.cleanup(); }
});

test('stage colours: anyone signed in reads all eight in STAGE_ORDER; a person saves and clears them; a loop is refused 403; a bad value is 400; neither writes', async () => {
  const f = await fixture();
  try {
    const read = await f.call('GET', '/stage-colours');
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.stages.map((s) => s.status), ['Requested', 'Rework', 'Queued', 'Building', 'In review', 'Needs your input', 'Ready to launch', 'Live']);
    assert.ok(read.body.stages.every((s) => s.colour === null));
    assert.equal((await f.call('GET', '/stage-colours', { token: null })).status, 401);

    const saved = await f.call('PUT', '/stage-colours', { token: f.humanToken, body: { colours: { Queued: '#2b9cf2', Live: '#00aa00' } } });
    assert.equal(saved.status, 200, saved.text);
    const colourOf = (body, status) => body.stages.find((s) => s.status === status).colour;
    assert.equal(colourOf(saved.body, 'Queued'), '#2b9cf2');
    // Read back by another sign-in: the colours are the tracker's, not one browser's.
    const back = (await f.call('GET', '/stage-colours')).body;
    assert.deepEqual([colourOf(back, 'Queued'), colourOf(back, 'Live'), colourOf(back, 'Rework')], ['#2b9cf2', '#00aa00', null]);

    const cleared = await f.call('PUT', '/stage-colours', { token: f.humanToken, body: { colours: { Queued: null } } });
    assert.equal(colourOf(cleared.body, 'Queued'), null);
    assert.equal(colourOf((await f.call('GET', '/stage-colours')).body, 'Queued'), null);

    const before = f.store.stageColours();
    const loop = await f.call('PUT', '/stage-colours', { token: f.machineToken, body: { colours: { Queued: '#123456' } } });
    assert.equal(loop.status, 403);
    assert.match(loop.body.message, /only a person/);
    for (const body of [{ colours: { Queued: 'red' } }, { colours: { Queued: '#12345' } }, { colours: { Nope: '#123456' } }, { colours: 'red' }, { colours: { Queued: '#123456' }, extra: 1 }]) {
      const bad = await f.call('PUT', '/stage-colours', { token: f.humanToken, body });
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.ok(bad.body.message);
    }
    assert.deepEqual(f.store.stageColours(), before, 'a refused save stores nothing');
  } finally { await f.cleanup(); }
});

test('monthly costs: anyone signed in reads them; a person who is an admin sets a month; a loop is 403; a bad month or amount is 400; nothing changes', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('GET', '/monthly-costs', { token: null })).status, 401);
    const empty = await f.call('GET', '/monthly-costs');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.months, []);
    assert.equal(empty.body.first, '2026-09');

    const saved = await f.call('PUT', '/monthly-costs', { token: f.humanToken, body: { month: '2026-09', amount: 200 } });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.months[0], { month: '2026-09', amount: 200, copied: false });
    // Read back by another sign-in: the amounts are the tracker's.
    assert.deepEqual((await f.call('GET', '/monthly-costs', { token: f.machineToken })).body.months[0], { month: '2026-09', amount: 200, copied: false });

    const before = f.store.monthlyCosts();
    const loop = await f.call('PUT', '/monthly-costs', { token: f.machineToken, body: { month: '2026-09', amount: 1 } });
    assert.equal(loop.status, 403);
    assert.match(loop.body.message, /only a person/);
    // A person who is not an admin reads the months but may not set one.
    const editor = f.store.createActor({ kind: 'human', name: 'Eddie' });
    f.store.setRole({ actor: editor.id, role: 'editor', by: f.human.id });
    const notAdmin = await f.call('PUT', '/monthly-costs', { token: f.store.issueToken(editor.id), body: { month: '2026-09', amount: 1 } });
    assert.equal(notAdmin.status, 403);
    assert.equal(notAdmin.body.error, 'admin-only');
    assert.equal((await f.call('GET', '/monthly-costs', { token: f.store.issueToken(editor.id) })).status, 200);
    for (const body of [{ month: '2026-09', amount: -5 }, { month: '2026-09', amount: 'x' }, { month: '2026-09', amount: 1.234 }, { month: '2026-09', amount: 2_000_000 }, { month: '2026-08', amount: 5 }, { month: '2099-01', amount: 5 }, { month: '2026-09' }, { month: '2026-09', amount: 5, extra: 1 }]) {
      const bad = await f.call('PUT', '/monthly-costs', { token: f.humanToken, body });
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.ok(bad.body.message);
    }
    assert.deepEqual(f.store.monthlyCosts(), before, 'a refused save stores nothing');
  } finally { await f.cleanup(); }
});

test('day annotations: a person who may change tickets writes and reads them, scoped by project; a loop is 403; bad text is 400; only the author or an admin deletes; HTML stays text', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    assert.equal((await f.call('GET', '/day-annotations', { token: null })).status, 401);
    const post = (body, token = f.humanToken) => f.call('POST', '/day-annotations', { token, body });
    // A loop sign-in may not write.
    const loop = await post({ project: 'alpha', date: '2026-10-10', body: 'x' }, f.machineToken);
    assert.equal(loop.status, 403);
    assert.match(loop.body.message, /only a person/);
    // One project's, an all-projects one, and one on another project.
    const a = await post({ project: 'alpha', date: '2026-10-10', body: '<img src=x onerror=alert(1)>' });
    assert.equal(a.status, 201, a.text);
    assert.equal(a.body.annotation.body, '<img src=x onerror=alert(1)>', 'stored as typed; the page shows it as text');
    assert.equal(a.body.annotation.project, 'alpha');
    assert.equal(a.body.annotation.authorName, 'Operator');
    const all = await post({ project: null, date: '2026-10-10', body: 'every project' });
    assert.equal(all.status, 201);
    assert.equal(all.body.annotation.project, null);
    await post({ project: 'beta', date: '2026-10-11', body: 'beta only' });
    const names = async (qs, token) => (await f.call('GET', `/day-annotations${qs}`, { token })).body.annotations.map((n) => n.body);
    assert.deepEqual(await names('?project=alpha'), ['<img src=x onerror=alert(1)>', 'every project'], 'a project\'s chart shows its own and the all-projects ones');
    assert.deepEqual(await names('?project=beta'), ['every project', 'beta only']);
    assert.equal((await names('')).length, 3, 'All Projects shows every one');
    assert.deepEqual(await names('?from=2026-10-11&to=2026-10-11'), ['beta only']);
    assert.equal((await f.call('GET', '/day-annotations?project=nope')).status, 404);
    assert.equal((await f.call('GET', '/day-annotations?project=alpha', { token: f.humanToken })).body.canAnnotate, true, 'the server says whether this reader may annotate the picked project');
    assert.equal((await f.call('GET', '/day-annotations?project=alpha', { token: f.machineToken })).body.canAnnotate, false, 'a loop never may');
    // Empty and too-long text are refused with a sentence, and nothing is stored.
    for (const body of [{ project: 'alpha', date: '2026-10-10', body: '   ' }, { project: 'alpha', date: '2026-10-10', body: 'x'.repeat(2001) }, { project: 'alpha', date: '10/10', body: 'x' }, { project: 'alpha', date: '2026-10-10', body: 'x', extra: 1 }]) {
      const bad = await post(body);
      assert.equal(bad.status, 400, JSON.stringify(body).slice(0, 80));
      assert.ok(bad.body.message);
    }
    assert.equal(f.store.listDayAnnotations().length, 3);
    assert.equal((await post({ project: 'alpha', date: '2026-10-10', body: 'x'.repeat(2000) })).status, 201, '2,000 characters is allowed');
    // A person limited to alpha sees only alpha's, never an all-projects one, and cannot write outside alpha.
    const limited = f.store.createActor({ kind: 'human', name: 'Lena' });
    f.store.setRole({ actor: limited.id, role: 'editor', by: f.human.id });
    f.store.addMember({ project: 'alpha', actor: limited.id, by: f.human.id });
    const lt = f.store.issueToken(limited.id);
    assert.deepEqual((await names('', lt)).slice(0, 1), ['<img src=x onerror=alert(1)>']);
    assert.ok(!(await names('', lt)).includes('every project') && !(await names('', lt)).includes('beta only'));
    assert.equal((await f.call('GET', '/day-annotations?project=beta', { token: lt })).status, 404);
    assert.equal((await post({ project: null, date: '2026-10-10', body: 'x' }, lt)).status, 403, 'an all-projects annotation is not theirs to write');
    assert.equal((await post({ project: 'beta', date: '2026-10-10', body: 'x' }, lt)).status, 404);
    const mine = await post({ project: 'alpha', date: '2026-10-12', body: 'from Lena' }, lt);
    assert.equal(mine.status, 201);
    // A viewer may read but not write.
    const viewer = f.store.createActor({ kind: 'human', name: 'Vic' });
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    assert.equal((await post({ project: 'alpha', date: '2026-10-10', body: 'x' }, f.store.issueToken(viewer.id))).status, 403);
    // Delete: the author or an admin, never a loop or another person; outside a limited reader's projects it is 404.
    const del = (id, token) => f.call('DELETE', `/day-annotations/${id}`, { token });
    assert.equal((await del(mine.body.annotation.id, f.machineToken)).status, 403);
    assert.equal((await del(a.body.annotation.id, lt)).status, 403, 'not Lena\'s');
    assert.equal((await del(all.body.annotation.id, lt)).status, 404, 'an all-projects one is not visible to her');
    assert.equal((await del(mine.body.annotation.id, lt)).status, 200);
    assert.equal(f.store.getDayAnnotation(mine.body.annotation.id), null);
    assert.equal((await del(a.body.annotation.id, f.humanToken)).status, 200, 'an admin deletes another\'s');
    assert.equal((await del(9999, f.humanToken)).status, 404);
  } finally { await f.cleanup(); }
});

test('project changes, adding a project, invites, setup answers and stage colours are an admin\'s alone: an editor, contributor, reviewer or viewer is 403 admin-only and nothing changes; a loop is still people-only; an admin still succeeds', async () => {
  const f = await setupFixture();
  try {
    f.store.updateProject('alpha', { alertEmail: 'alerts@example.com' });
    f.store.makeLink({ purpose: 'invite', email: 'waiting@example.com', madeBy: f.human.id });
    const invite = f.store.listInvites()[0];
    const people = [];
    for (const [name, role] of [['Eddie', 'editor'], ['Carl', 'contributor'], ['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const a = f.store.createActor({ kind: 'human', name });
      f.store.setRole({ actor: a.id, role, by: f.human.id });
      f.store.addMember({ project: 'alpha', actor: a.id, by: f.human.id });
      people.push({ name, role, token: f.store.issueToken(a.id) });
    }
    const routes = [
      ['PATCH', '/projects/alpha', { alertEmail: 'me@example.com', alertPhone: '+15555550100', repo: 'me/mine' }],
      ['DELETE', '/projects/alpha'],
      ['POST', '/projects', { name: 'Mine', slug: 'mine', prefix: 'MI' }],
      ['POST', '/invites', { email: 'friend@example.com' }],
      ['DELETE', `/invites/${invite.id}`],
      ['GET', '/setup', undefined, f.at],
      ['GET', '/setup/fields', undefined, f.at],
      ['GET', '/setup/press-play', undefined, f.at],
      ['PUT', '/setup/press-play', GOOD_ANSWERS, f.at],
      ['PUT', '/stage-colours', { colours: { Queued: '#123456' } }],
    ];
    const project = f.store.getProject('alpha');
    const projects = f.store.listProjects().map((p) => p.slug);
    const colours = f.store.stageColours();
    for (const { name, role, token } of people) {
      for (const [method, path, body, at] of routes) {
        const r = await f.call(method, path, { token, body, at });
        assert.equal(r.status, 403, `${role} ${method} ${path}: ${r.text}`);
        assert.equal(r.body.error, 'admin-only', `${role} ${method} ${path}`);
        assert.equal(r.body.role, role);
        assert.match(r.body.message, new RegExp(`^${name} \\(${role}\\) cannot .*nothing was changed; only an admin can\\.$`));
      }
    }
    // Nothing those refusals asked for happened.
    assert.deepEqual(f.store.getProject('alpha'), project);
    assert.deepEqual(f.store.listProjects().map((p) => p.slug), projects);
    assert.deepEqual(f.store.listInvites().map((i) => i.id), [invite.id]);
    assert.equal(existsSync(join(f.onboard, 'press-play.answers.json')), false, 'no answers file written');
    assert.deepEqual(f.store.stageColours(), colours);
    // A loop's token keeps its own refusal, before the role is asked.
    for (const [method, path, body, at] of routes) {
      const r = await f.call(method, path, { token: f.machineToken, body, at });
      assert.equal(r.status, 403, `loop ${method} ${path}`);
      assert.equal(r.body.error, 'people-only', `loop ${method} ${path}`);
    }
    // The admin gets the same answers as before.
    const as = (method, path, body, at) => f.call(method, path, { token: f.humanToken, body, at });
    const changed = await as('PATCH', '/projects/alpha', { alertEmail: 'ops@example.com' });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(f.store.getProject('alpha').alertEmail, 'ops@example.com');
    assert.equal((await as('POST', '/projects', { name: 'Mine', slug: 'mine', prefix: 'MI' })).status, 201);
    assert.equal((await as('DELETE', '/projects/mine')).status, 200);
    assert.equal((await as('DELETE', `/invites/${invite.id}`)).status, 200);
    assert.deepEqual(f.store.listInvites(), []);
    assert.equal((await as('POST', '/invites', { email: 'friend@example.com' })).body.error, 'no-mail', 'past the role check: this test server has no mail sender');
    assert.equal((await as('GET', '/setup', undefined, f.at)).status, 200);
    assert.equal((await as('PUT', '/setup/press-play', GOOD_ANSWERS, f.at)).status, 200);
    assert.equal((await as('PUT', '/stage-colours', { colours: { Queued: '#123456' } })).status, 200);
    // Reading the stage colours stays open to everyone signed in.
    for (const { token } of people) assert.equal((await f.call('GET', '/stage-colours', { token })).status, 200);
  } finally { await f.cleanup(); }
});

test('an emailed link sets a password once, with no token; the same link again is refused and nothing changes', async () => {
  const f = await fixture();
  try {
    const link = f.store.makeLink({ purpose: 'setup', email: 'Op@Example.com', actor: f.human.id, madeBy: f.human.id });
    const info = await f.call('POST', '/account/link', { token: null, body: { link: link.token } });
    assert.equal(info.status, 200);
    assert.deepEqual(info.body, { purpose: 'setup', email: 'op@example.com', expiresAt: link.expiresAt });

    const set = await f.call('POST', '/account/set-password', { token: null, body: { link: link.token, password: 'a good long password' } });
    assert.equal(set.status, 200);
    assert.deepEqual(set.body, { purpose: 'setup', name: 'Operator', email: 'op@example.com' });
    assert.equal(f.store.checkPassword({ email: 'op@example.com', password: 'a good long password' })?.id, f.human.id);

    const again = await f.call('POST', '/account/set-password', { token: null, body: { link: link.token, password: 'a different password' } });
    assert.equal(again.status, 400);
    assert.equal(again.body.error, 'used-link');
    assert.equal(f.store.checkPassword({ email: 'op@example.com', password: 'a different password' }), null);
    assert.equal(f.store.checkPassword({ email: 'op@example.com', password: 'a good long password' })?.id, f.human.id);
    assert.equal((await f.call('POST', '/account/link', { token: null, body: { link: link.token } })).body.error, 'used-link');
  } finally { await f.cleanup(); }
});

test('a bad link, a short password, a missing invite name or a stray field is refused with the store\'s code, and spends nothing', async () => {
  const f = await fixture();
  try {
    const invite = f.store.makeLink({ purpose: 'invite', email: 'new@example.com', madeBy: f.human.id });
    const post = (body) => f.call('POST', '/account/set-password', { token: null, body });
    assert.equal((await post({ link: 'not-a-link', password: 'a good long password', name: 'X' })).body.error, 'unknown-link');
    assert.equal((await post({ password: 'a good long password' })).body.error, 'unknown-link');
    assert.equal((await post({ link: invite.token, password: 'short', name: 'New' })).body.error, 'weak-password');
    assert.equal((await post({ link: invite.token, password: 'a good long password' })).body.error, 'missing');
    const stray = await post({ link: invite.token, password: 'a good long password', name: 'New', actor: f.human.id });
    assert.equal(stray.status, 400);
    assert.equal(stray.body.error, 'bad-field');
    assert.equal(f.store.actorForEmail('new@example.com'), null);
    assert.equal(f.store.linkInfo(invite.token).purpose, 'invite', 'still usable');
    const made = await post({ link: invite.token, password: 'a good long password', name: ' New Person ' });
    assert.equal(made.status, 200);
    assert.equal(made.body.name, 'New Person');
    // Only POST: the address does not take a link in a GET.
    assert.equal((await f.call('GET', '/account/link', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('the set-password page is served without a token, and no link token or password reaches the server log', async () => {
  const f = await fixture();
  try {
    const link = f.store.makeLink({ purpose: 'setup', email: 'op@example.com', actor: f.human.id, madeBy: f.human.id });
    const base = await f.serve();
    const page = await fetch(`${base}/set-password?link=${encodeURIComponent(link.token)}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    await f.call('POST', '/account/link', { token: null, body: { link: link.token } });
    await f.call('POST', '/account/set-password', { token: null, body: { link: link.token, password: 'a secret password' } });
    await f.call('POST', '/account/set-password', { token: null, body: { link: link.token, password: 'another secret pw' } });
    const log = f.lines.join('\n');
    assert.match(log, /POST \/account\/set-password 200 actor=-/);
    assert.match(log, new RegExp(`password set through a setup link actor=${f.human.id}`));
    for (const secret of [link.token, encodeURIComponent(link.token), 'a secret password', 'another secret pw']) {
      assert.ok(!log.includes(secret), `the log carries ${secret}`);
    }
  } finally { await f.cleanup(); }
});

test('a person may assign a ticket only to its project\'s operator or to nobody; anyone else is refused and nothing is written', async () => {
  const f = await fixture();
  try {
    const other = f.store.createActor({ kind: 'human', name: 'Someone else' });
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    const refused = await f.call('PATCH', `/tickets/${t.id}`, { token: f.humanToken, body: { assignee: other.id, priority: 'low' } });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.error, 'bad-assignee');
    assert.match(refused.body.message, /operator \(actor \d+\) or to nobody/);
    assert.deepEqual(f.store.getTicket(t.id), t, 'nothing was written, not even the priority');
    const toOperator = await f.call('PATCH', `/tickets/${t.id}`, { token: f.humanToken, body: { assignee: f.human.id } });
    assert.equal(toOperator.status, 200);
    assert.equal(f.store.getTicket(t.id).assignee, f.human.id);
    const toNobody = await f.call('PATCH', `/tickets/${t.id}`, { token: f.humanToken, body: { assignee: null } });
    assert.equal(toNobody.status, 200);
    assert.equal(f.store.getTicket(t.id).assignee, null);
  } finally { await f.cleanup(); }
});

test('the thread answer names the project\'s operator and the choices the ticket page offers', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'building' });
    const { body } = await f.call('GET', `/tickets/${t.id}/thread`, { token: f.humanToken });
    assert.deepEqual(body.operator, { id: f.human.id, name: 'Operator' });
    assert.deepEqual(body.choices.priorities, ['urgent', 'high', 'normal', 'low']);
    assert.deepEqual(body.choices.statuses.map((s) => s.label), ['Requested', 'Rework', 'Queued', 'Live']);
    assert.deepEqual(body.choices.type.map((c) => c.label), ['Feature', 'Fix', 'Operational', 'Documentation', 'UX']);
    assert.deepEqual(body.choices.startedBy.map((c) => c.value), ['operator', 'client', 'agent']);
    assert.deepEqual(body.choices.outcome.map((c) => c.label), ['Done', "Won't Do", 'Duplicate', 'Test']);
    assert.equal(body.version, 1);
  } finally { await f.cleanup(); }
});

test('a ticket\'s type, who started it and how it ended: filed, changed, read back, and refused when wrong', async () => {
  const f = await fixture();
  try {
    const filed = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'x', status: 'queued', type: 'operational', startedBy: 'agent' } });
    assert.equal(filed.status, 201, filed.text);
    assert.deepEqual([filed.body.type, filed.body.startedBy, filed.body.outcome], ['operational', 'agent', null]);
    const id = filed.body.id;
    const bad = await f.call('PATCH', `/tickets/${id}`, { body: { type: 'bug' } });
    assert.equal(bad.status, 400, bad.text);
    assert.match(bad.body.err ?? bad.text, /not a type/);
    assert.equal(bad.body.error, 'unknown-type');
    const open = await f.call('PATCH', `/tickets/${id}`, { body: { outcome: 'done' } });
    assert.equal(open.status, 400, open.text);
    assert.match(open.text, /only a closed ticket has an ending/);
    const closed = await f.call('PATCH', `/tickets/${id}`, { token: f.humanToken, body: { status: 'live', outcome: 'duplicate', type: 'fix' } });
    assert.equal(closed.status, 200, closed.text);
    const read = await f.call('GET', `/tickets/${id}`);
    assert.deepEqual([read.body.type, read.body.startedBy, read.body.outcome], ['fix', 'agent', 'duplicate']);
    const board = await f.call('GET', '/projects/alpha/board', { token: f.humanToken });
    const live = board.body.columns.find((c) => c.status === 'Live').tickets[0];
    assert.deepEqual([live.type, live.startedBy, live.outcome], ['fix', 'agent', 'duplicate']);
    assert.equal('kind' in live, false, 'the board, which outside sites read, carries the new name only');
    assert.deepEqual(board.body.classes.map((c) => [c.key, c.label]), [['type', 'Type'], ['startedBy', 'Started By'], ['outcome', 'How It Ended']]);
  } finally { await f.cleanup(); }
});

test('a ticket\'s old name for its type, kind, is refused on a filing and a change, nothing saved, and no answer carries it', async () => {
  const f = await fixture();
  try {
    const old = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'x', status: 'queued', kind: 'operational' } });
    assert.equal(old.status, 400, old.text);
    assert.equal(old.body.error, 'bad-field');
    assert.match(old.text, /unknown field\(s\): kind/);
    assert.equal(f.store.listTickets('alpha').length, 0, 'nothing was filed');
    const filed = await f.call('POST', '/projects/alpha/tickets', { body: { name: 'x', status: 'queued', type: 'operational' } });
    assert.equal(filed.status, 201, filed.text);
    assert.equal(filed.body.type, 'operational');
    assert.equal('kind' in filed.body, false);
    const id = filed.body.id;
    const changed = await f.call('PATCH', `/tickets/${id}`, { body: { kind: 'fix' } });
    assert.equal(changed.status, 400, changed.text);
    assert.equal(changed.body.error, 'bad-field');
    assert.equal(f.store.getTicket(id).type, 'operational', 'nothing changed');
    const typed = await f.call('PATCH', `/tickets/${id}`, { body: { type: 'fix' } });
    assert.equal(typed.status, 200, typed.text);
    assert.equal(typed.body.ticket.type, 'fix');
    assert.equal('kind' in typed.body.ticket, false);
    const read = await f.call('GET', `/tickets/${id}`);
    assert.equal(read.body.type, 'fix');
    assert.equal('kind' in read.body, false);
    const list = await f.call('GET', '/projects/alpha/tickets');
    assert.deepEqual(list.body.tickets.map((t) => [t.type, 'kind' in t]), [['fix', false]]);
  } finally { await f.cleanup(); }
});

test('moving a ticket answers its new id and comment count, its old id still opens it, and a refused move changes nothing', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Team chat', status: 'queued', tags: ['chat'] });
    f.store.postComment({ ticket: t.id, author: f.human.id, body: 'one' });
    f.store.postComment({ ticket: t.id, author: f.machine.id, body: 'two' });

    const same = await f.call('POST', `/tickets/${t.id}/move`, { body: { project: 'alpha' } });
    assert.equal(same.status, 409, same.text);
    assert.equal(same.body.code ?? same.body.error, 'same-project');
    const viewer = f.store.createActor({ kind: 'human', name: 'Vic' });
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    f.store.addMember({ project: 'beta', actor: viewer.id, by: f.human.id });
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    const refused = await f.call('POST', `/tickets/${t.id}/move`, { token: f.store.issueToken(viewer.id), body: { project: 'beta' } });
    assert.equal(refused.status, 403, refused.text);
    assert.equal(f.store.getTicket(t.id).project, 'alpha', 'nothing moved');
    assert.equal((await f.call('POST', `/tickets/${t.id}/move`, { body: {} })).status, 400);

    const moved = await f.call('POST', `/tickets/${t.id}/move`, { token: f.humanToken, body: { project: 'beta' } });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(moved.body.ticket.id, 'BE-1');
    assert.equal(moved.body.from, t.id);
    assert.equal(moved.body.comments, 2);
    const old = await f.call('GET', `/tickets/${t.id}/thread`, { token: f.humanToken });
    assert.equal(old.status, 200, old.text);
    assert.equal(old.body.id, 'BE-1', 'the old id opens the moved ticket');
    assert.equal(old.body.comments.length, 2);
    assert.equal((await f.call('GET', `/tickets/${t.id.toLowerCase()}`)).body.id, 'BE-1', 'in any case');
    assert.ok(f.lines.some((l) => l.includes(`moved ${t.id} to BE-1`)), 'the move is logged');
  } finally { await f.cleanup(); }
});

test('a filing that does not say who started it is read from who filed it; a clone keeps both (SP-346)', async () => {
  const f = await fixture();
  try {
    const fileAs = async (token, body) => {
      const out = await f.call('POST', '/projects/alpha/tickets', { token, body: { name: 'x', status: 'requested', ...body } });
      assert.equal(out.status, 201, out.text);
      const read = await f.call('GET', `/tickets/${out.body.id}`);
      return [read.body.type, read.body.startedBy];
    };
    // A loop's sign-in: an agent session; its type is never guessed.
    assert.deepEqual(await fileAs(f.machineToken, {}), [null, 'agent']);
    assert.deepEqual(await fileAs(f.machineToken, { type: 'operational' }), ['operational', 'agent']);
    // The project's operator, signed in as a person.
    assert.deepEqual(await fileAs(f.humanToken, {}), [null, 'operator']);
    // Any other person (a teammate filing from an outside site): a client's bug report.
    const other = f.store.createActor({ kind: 'human', name: 'Tess' });
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    const otherToken = f.store.issueToken(other.id);
    assert.deepEqual(await fileAs(otherToken, {}), ['fix', 'client']);
    assert.deepEqual(await fileAs(otherToken, { type: 'feature' }), ['feature', 'client']);
    // The caller's own word, even "none", is never replaced.
    assert.deepEqual(await fileAs(f.machineToken, { startedBy: 'operator' }), [null, 'operator']);
    assert.deepEqual(await fileAs(otherToken, { startedBy: null, type: null }), [null, null]);

    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const from = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Copy me', status: 'queued', type: 'documentation', startedBy: 'client' });
    const copied = await f.call('POST', `/tickets/${from.id}/clone`, { token: f.humanToken, body: { project: 'beta' } });
    assert.ok(copied.status < 300, copied.text);
    const copy = f.store.listTickets('beta')[0];
    assert.deepEqual([copy.type, copy.startedBy], ['documentation', 'client']);
  } finally { await f.cleanup(); }
});

/**
 * A server on the fixture's store with `options` (accountMail, now), the
 * operator holding an email and a password, and a raw caller that sends
 * exactly the headers given. Answers `{ base, ask, email, password }`.
 */
async function signInServer(f, options = {}) {
  const email = 'operator@example.com';
  const password = 'a good long password';
  f.store.setEmail(f.human.id, email);
  f.store.setPassword(f.human.id, password);
  const server = await startServer({ store: f.store, port: 0, log: (line) => f.lines.push(line), ...options });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function ask(method, path, { headers = {}, body } = {}) {
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text, cookie: res.headers.get('set-cookie') };
  }
  const json = { 'content-type': 'application/json' };
  const signIn = (b) => ask('POST', '/signin', { headers: json, body: b });
  return { base, ask, json, signIn, email, password, close: () => new Promise((r) => server.close(r)) };
}

/** The session cookie a Set-Cookie header carries, as a Cookie header sends it back. */
const cookieOf = (setCookie) => setCookie.split(';')[0];

test('signing in with an email and a password sets a 30-day HttpOnly, SameSite=Strict cookie that signs the page in; signing out ends it', async () => {
  const f = await fixture();
  const s = await signInServer(f);
  try {
    const r = await s.signIn({ email: '  Operator@Example.com ', password: s.password });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, f.human);
    const flags = r.cookie.split(';').map((p) => p.trim());
    assert.match(flags[0], /^tracker_session=[A-Za-z0-9_-]{20,}$/);
    for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=2592000']) assert.ok(flags.includes(flag), flag);
    assert.ok(!flags.some((p) => /^secure$/i.test(p)), 'no Secure flag on the home network: the tracker is plain http there');
    const cookie = cookieOf(r.cookie);

    // "Reload": the cookie alone signs in, every time.
    for (let i = 0; i < 2; i++) assert.deepEqual((await s.ask('GET', '/me', { headers: { cookie } })).body, f.human);
    assert.equal((await s.ask('GET', '/waiting', { headers: { cookie: `other=1; ${cookie}` } })).status, 200);

    const out = await s.ask('POST', '/signout', { headers: { ...s.json, cookie }, body: {} });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { signedOut: true });
    assert.match(out.cookie, /^tracker_session=;.*Max-Age=0/);
    assert.equal((await s.ask('GET', '/me', { headers: { cookie } })).status, 401);
  } finally { await s.close(); await f.cleanup(); }
});

const PUBLIC_URL = 'https://mini.example.ts.net:8443';
/** What Tailscale Funnel adds to every request it hands the tracker. */
const FUNNEL = Object.freeze({ host: 'mini.example.ts.net:8443', 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9', 'tailscale-funnel-request': '?1' });

test('through the public address the session cookie carries Secure and every answer carries Strict-Transport-Security; on the home network neither (SP-152)', async () => {
  const f = await fixture();
  const s = await signInServer(f, { publicUrl: PUBLIC_URL });
  try {
    const raw = (path, init = {}) => fetch(`${s.base}${path}`, init);
    // Reached, not signed in: 401, with the header.
    const me = await raw('/me', { headers: FUNNEL });
    assert.equal(me.status, 401);
    assert.equal(me.headers.get('strict-transport-security'), 'max-age=31536000');

    const signin = await raw('/signin', { method: 'POST', headers: { ...FUNNEL, ...s.json }, body: JSON.stringify({ email: s.email, password: s.password }) });
    assert.equal(signin.status, 200);
    const flags = signin.headers.get('set-cookie').split(';').map((p) => p.trim());
    for (const flag of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Secure']) assert.ok(flags.includes(flag), flag);
    const cookie = flags[0];
    assert.equal((await raw('/me', { headers: { ...FUNNEL, cookie } })).status, 200, 'the Secure cookie signs in through the public address');
    const out = await raw('/signout', { method: 'POST', headers: { ...FUNNEL, ...s.json, cookie }, body: '{}' });
    assert.ok(out.headers.get('set-cookie').split(';').map((p) => p.trim()).includes('Secure'), 'the sign-out cookie matches');

    // The home network: plain http, no Secure, no header, so the Mini's page keeps working.
    const home = await raw('/signin', { method: 'POST', headers: { host: 'mac-mini.local:4180', ...s.json }, body: JSON.stringify({ email: s.email, password: s.password }) });
    assert.equal(home.status, 200);
    assert.ok(!home.headers.get('set-cookie').split(';').some((p) => /^secure$/i.test(p.trim())));
    assert.equal(home.headers.get('strict-transport-security'), null);
    assert.equal((await raw('/me', { headers: { cookie: home.headers.get('set-cookie').split(';')[0] } })).status, 200);
  } finally { await s.close(); await f.cleanup(); }
});

test('forwarded from another https name (spirality.alphire.agency), the sign-in cookie names no Domain, so the browser keeps it for that name, and it signs the page in (SP-164)', async () => {
  const f = await fixture();
  const s = await signInServer(f, { publicUrl: PUBLIC_URL });
  try {
    // A forwarding site passes the request on to the Funnel address; Funnel adds its marks.
    const forwarded = { ...FUNNEL, 'x-forwarded-host': 'tracker.example.com' };
    const signin = await fetch(`${s.base}/signin`, { method: 'POST', headers: { ...forwarded, ...s.json }, body: JSON.stringify({ email: s.email, password: s.password }) });
    assert.equal(signin.status, 200);
    const flags = signin.headers.get('set-cookie').split(';').map((p) => p.trim());
    assert.ok(!flags.some((p) => /^domain=/i.test(p)), 'no Domain: the cookie belongs to whichever name the browser opened');
    assert.ok(flags.includes('Path=/') && flags.includes('Secure'));
    const cookie = flags[0];
    for (const path of ['/me', '/projects']) {
      assert.equal((await fetch(`${s.base}${path}`, { headers: { ...forwarded, cookie } })).status, 200, `${path} signed in through the forwarded name`);
    }
    const page = await fetch(`${s.base}/`, { headers: { ...forwarded, accept: 'text/html', cookie }, redirect: 'manual' });
    assert.equal(page.status, 200);
  } finally { await s.close(); await f.cleanup(); }
});

test('the invite and reset emails link to trackerPageUrl when it is set, else to the shared address (SP-164)', () => {
  assert.equal(outsidePageUrl({ trackerPageUrl: 'https://tracker.example.com', shared: 'http://mini.local:4180' }), 'https://tracker.example.com');
  assert.equal(outsidePageUrl({ trackerPageUrl: null, shared: 'http://mini.local:4180' }), 'http://mini.local:4180');
  assert.equal(outsidePageUrl({ shared: 'http://mini.local:4180' }), 'http://mini.local:4180');
});

test('any one of Funnel\'s marks makes a request public: the https proto, the Funnel header, or the public name as Host (SP-152)', () => {
  const host = 'mini.example.ts.net:8443';
  const req = (headers) => ({ headers });
  assert.equal(viaPublicAddress(req({ 'x-forwarded-proto': 'https' }), host), true);
  assert.equal(viaPublicAddress(req({ 'x-forwarded-proto': 'HTTPS, http' }), host), true);
  assert.equal(viaPublicAddress(req({ 'tailscale-funnel-request': '?1' }), host), true);
  assert.equal(viaPublicAddress(req({ host: 'Mini.Example.ts.net:8443' }), host), true);
  assert.equal(viaPublicAddress(req({ host: 'mac-mini.local:4180' }), host), false);
  assert.equal(viaPublicAddress(req({ host: '127.0.0.1:4180', 'x-forwarded-proto': 'http' }), host), false);
  assert.equal(viaPublicAddress(req({ host }), null), false, 'no public address set: the Host alone means nothing');
});

test('through the public address the page and its redirects answer as at home, with Strict-Transport-Security, and the API is unchanged (SP-162)', async () => {
  const f = await fixture();
  const s = await signInServer(f, { publicUrl: PUBLIC_URL });
  try {
    const html = { accept: 'text/html' };
    for (const path of ['/', '/board', '/list/alpha', '/t/SP-1', '/projects', '/users', '/settings']) {
      const r = await fetch(`${s.base}${path}`, { headers: { ...FUNNEL, ...html }, redirect: 'manual' });
      assert.equal(r.status, 200, `${path} answered ${r.status}`);
      assert.match(r.headers.get('content-type'), /^text\/html/, `${path} is the page`);
      assert.equal(r.headers.get('strict-transport-security'), 'max-age=31536000', `${path} carries HSTS`);
      const text = await r.text();
      assert.ok(!/(src|href)="https?:/i.test(text.replace(/<a [^>]*target="_blank"[^>]*>/g, '')), `${path}: every address in the page is relative to the name it was served under`);
    }
    const script = await fetch(`${s.base}/web/app.mjs`, { headers: FUNNEL });
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
    const old = await fetch(`${s.base}/people`, { headers: { ...FUNNEL, ...html }, redirect: 'manual' });
    assert.equal(old.status, 302);
    assert.equal(old.headers.get('location'), '/users', 'the redirect is relative, so it stays on whichever name forwarded it');

    // Signed out, the page is only the page: every data call still needs a session.
    for (const path of ['/me', '/projects/alpha/tickets', '/people', '/waiting']) {
      const r = await fetch(`${s.base}${path}`, { headers: FUNNEL });
      assert.equal(r.status, 401, `${path} answered ${r.status} signed out`);
      assert.match(r.headers.get('content-type'), /application\/json/);
    }
    // A data call that does not ask for HTML still gets the data, not the page.
    const signin = await fetch(`${s.base}/signin`, { method: 'POST', headers: { ...FUNNEL, ...s.json }, body: JSON.stringify({ email: s.email, password: s.password }) });
    const flags = signin.headers.get('set-cookie').split(';').map((p) => p.trim());
    assert.ok(flags.includes('Secure'));
    assert.ok(!flags.some((p) => /^domain=/i.test(p)), 'no Domain: the browser keeps the cookie for whichever name served the page');
    const people = await fetch(`${s.base}/people`, { headers: { ...FUNNEL, cookie: flags[0] } });
    assert.equal(people.status, 200);
    assert.match(people.headers.get('content-type'), /application\/json/);

    // The home network: the page, and no HSTS.
    const home = await fetch(`${s.base}/board`, { headers: html });
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.equal(home.headers.get('strict-transport-security'), null);
  } finally { await s.close(); await f.cleanup(); }
});

test('a wrong password and an unknown email get the same answer; after 5 failures in 15 minutes even the right password is refused for 15 minutes', async () => {
  const f = await fixture();
  let clock = Date.parse('2026-11-01T18:00:00Z');
  const s = await signInServer(f, { now: () => clock });
  try {
    const wrong = await s.signIn({ email: s.email, password: 'not the password' });
    const unknown = await s.signIn({ email: 'nobody@example.com', password: 'not the password' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.text, unknown.text, 'the same answer, word for word');
    assert.equal(wrong.body.message, 'That email and password do not match.');
    assert.equal(wrong.cookie, null);

    for (let i = 0; i < 4; i++) assert.equal((await s.signIn({ email: s.email, password: `wrong ${i}` })).status, 401);
    const sixth = await s.signIn({ email: s.email, password: s.password });
    assert.equal(sixth.status, 429);
    assert.equal(sixth.body.error, 'locked');
    assert.match(sixth.body.message, /Wait 15 minutes/);
    assert.equal(sixth.cookie, null, 'no session is started while locked');
    // Any case of the same email is the same email; another email is not locked.
    assert.equal((await s.signIn({ email: s.email.toUpperCase(), password: s.password })).status, 429);
    assert.equal((await s.signIn({ email: 'nobody@example.com', password: 'x' })).status, 401);

    clock += 14 * 60_000;
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 429);
    clock += 60_000;
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 200);

    // Failures spread wider than 15 minutes never lock.
    for (let i = 0; i < 8; i++) {
      assert.equal((await s.signIn({ email: s.email, password: 'wrong' })).status, 401, `try ${i + 1}`);
      clock += 4 * 60_000;
    }
  } finally { await s.close(); await f.cleanup(); }
});

test('a machine\'s token can never stand in for a session cookie, and every loop token keeps working unchanged', async () => {
  const f = await fixture();
  const s = await signInServer(f);
  try {
    for (const token of [f.machineToken, f.humanToken]) {
      assert.equal((await s.ask('GET', '/me', { headers: { cookie: `tracker_session=${token}` } })).status, 401);
    }
    assert.throws(() => f.store.startSession(f.machine.id), { code: 'machine-account' });
    // A bearer token still signs in, and a bearer write needs no content type, as before.
    assert.deepEqual((await s.ask('GET', '/me', { headers: { authorization: `Bearer ${f.machineToken}` } })).body, f.machine);
    const filed = await s.ask('POST', '/projects/alpha/tickets', { headers: { authorization: `Bearer ${f.machineToken}` }, body: { name: 'By a loop', status: 'queued' } });
    assert.equal(filed.status, 201);
    // A bearer token beats a cookie: the loop's actor, never the person's.
    const r = await s.signIn({ email: s.email, password: s.password });
    const both = await s.ask('GET', '/me', { headers: { authorization: `Bearer ${f.machineToken}`, cookie: cookieOf(r.cookie) } });
    assert.deepEqual(both.body, f.machine);
    assert.equal((await s.ask('GET', '/me', { headers: { authorization: 'Bearer wrong', cookie: cookieOf(r.cookie) } })).status, 401);
  } finally { await s.close(); await f.cleanup(); }
});

test('a write made with the cookie must say content-type: application/json; a plain form post is refused and writes nothing', async () => {
  const f = await fixture();
  const s = await signInServer(f);
  try {
    const cookie = cookieOf((await s.signIn({ email: s.email, password: s.password })).cookie);
    const before = f.store.listTickets('alpha').length;
    const form = { 'content-type': 'application/x-www-form-urlencoded', cookie };
    const refused = await s.ask('POST', '/projects/alpha/tickets', { headers: form, body: JSON.stringify({ name: 'From another site', status: 'requested' }) });
    assert.equal(refused.status, 415);
    assert.equal(refused.body.error, 'json-only');
    assert.equal((await s.ask('POST', '/projects/alpha/tickets', { headers: { cookie }, body: JSON.stringify({ name: 'No type', status: 'requested' }) })).status, 415);
    assert.equal(f.store.listTickets('alpha').length, before, 'nothing was written');
    // The no-token calls take only JSON too: a form cannot sign anyone in or out.
    assert.equal((await s.ask('POST', '/signin', { headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ email: s.email, password: s.password }) })).status, 415);
    assert.equal((await s.ask('POST', '/signout', { headers: { cookie } })).status, 415);
    assert.equal((await s.ask('GET', '/me', { headers: { cookie } })).status, 200, 'still signed in');

    const filed = await s.ask('POST', '/projects/alpha/tickets', { headers: { ...s.json, cookie }, body: { name: 'From the page', status: 'requested' } });
    assert.equal(filed.status, 201);
    assert.equal(f.store.listEvents(filed.body.id)[0].actor, f.human.id, 'written as the person signed in');
  } finally { await s.close(); await f.cleanup(); }
});

test('Forgot password: an account\'s email gets a 1-hour reset link that works, an unknown email gets nothing, and the answer is the same', async () => {
  const f = await fixture();
  const sent = [];
  const accountMail = { send: async (mail) => { sent.push(mail); }, pageUrl: 'http://tracker.test:4180', projectName: 'Alpha' };
  const s = await signInServer(f, { accountMail });
  try {
    const cookie = cookieOf((await s.signIn({ email: s.email, password: s.password })).cookie);
    const known = await s.ask('POST', '/account/forgot', { headers: s.json, body: { email: 'OPERATOR@example.com' } });
    const unknown = await s.ask('POST', '/account/forgot', { headers: s.json, body: { email: 'nobody@example.com' } });
    assert.equal(known.status, 200);
    assert.equal(known.text, unknown.text, 'the same answer, word for word');
    assert.match(known.body.sent, /If that email has an account/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, s.email);
    assert.equal(sent[0].subject, 'Reset your Alpha password');
    const link = /http:\/\/tracker\.test:4180\/set-password\?link=([A-Za-z0-9_%-]+)/.exec(sent[0].text);
    assert.ok(link, sent[0].text);
    const token = decodeURIComponent(link[1]);
    const info = await s.ask('POST', '/account/link', { headers: s.json, body: { link: token } });
    assert.equal(info.body.purpose, 'reset');
    assert.equal(Date.parse(info.body.expiresAt) - Date.now() <= 60 * 60_000, true, 'good for 1 hour');

    for (let i = 0; i < 5; i++) await s.signIn({ email: s.email, password: `wrong ${i}` });
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 429);
    const set = await s.ask('POST', '/account/set-password', { headers: s.json, body: { link: token, password: 'a brand new password' } });
    assert.equal(set.status, 200);
    assert.equal((await s.ask('GET', '/me', { headers: { cookie } })).status, 401, 'a reset signs out everywhere');
    assert.equal((await s.signIn({ email: s.email, password: 'a brand new password' })).status, 200, 'a reset forgives the failed tries');
    assert.ok(f.lines.includes(`reset link sent to actor ${f.human.id}, good for 1 hour`));
    assert.ok(f.lines.includes('reset asked for an email with no account; nothing sent'));
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 401, 'the old password no longer signs in');
  } finally { await s.close(); await f.cleanup(); }
});

test('Forgot password with no mail sender, or a sender that fails, answers the page the same and says why in the log, leaving no usable link', async () => {
  const f = await fixture();
  const s = await signInServer(f, { accountMail: { send: async () => { throw new Error('Resend answered 500'); }, pageUrl: 'http://tracker.test', projectName: 'Alpha' } });
  const off = await signInServer(f);
  try {
    const failed = await s.ask('POST', '/account/forgot', { headers: s.json, body: { email: s.email } });
    const none = await off.ask('POST', '/account/forgot', { headers: off.json, body: { email: s.email } });
    assert.equal(failed.status, 200);
    assert.equal(failed.text, none.text);
    assert.ok(f.lines.some((l) => /^reset NOT sent to actor \d+: Resend answered 500; the link was withdrawn$/.test(l)), f.lines.join('\n'));
    assert.ok(f.lines.some((l) => /^reset NOT sent to actor \d+: RESEND_API_KEY is not in Doppler/.test(l)));
    assert.equal((await s.ask('POST', '/account/forgot', { headers: s.json, body: {} })).status, 400);
  } finally { await s.close(); await off.close(); await f.cleanup(); }
});

/** Wait until the log has `count` lines matching `re` (the reset email goes out after the answer). */
async function logged(f, re, count = 1) {
  for (let i = 0; i < 100 && f.lines.filter((l) => re.test(l)).length < count; i++) await new Promise((r) => setTimeout(r, 10));
  return f.lines.filter((l) => re.test(l)).length;
}

test('five wrong passwords through the public address lock only the public door: the home network still signs that person in (SP-152)', async () => {
  const f = await fixture();
  let clock = Date.parse('2026-11-06T18:00:00Z');
  const s = await signInServer(f, { now: () => clock, publicUrl: 'https://mini.example.ts.net:8443' });
  const outside = (b) => s.ask('POST', '/signin', { headers: { ...s.json, ...FUNNEL }, body: b });
  try {
    for (let i = 0; i < 5; i++) assert.equal((await outside({ email: s.email, password: `wrong ${i}` })).status, 401);
    assert.equal((await outside({ email: s.email, password: s.password })).status, 429, 'the public door is locked');
    assert.ok(f.lines.includes('sign-in refused: that email is locked for 15 minutes after 5 failures (public door)'), f.lines.join('\n'));
    const home = await s.signIn({ email: s.email, password: s.password });
    assert.equal(home.status, 200, 'the Mini\'s page is not locked out by tries from the internet');

    // And the other way round: the home door's lock does not close the public one.
    clock += 16 * 60_000;
    for (let i = 0; i < 5; i++) assert.equal((await s.signIn({ email: s.email, password: `wrong ${i}` })).status, 401);
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 429);
    assert.equal((await outside({ email: s.email, password: s.password })).status, 200);
  } finally { await s.close(); await f.cleanup(); }
});

test('the sign-in failure count drops emails whose window and lock have both passed, so random emails never pile up (SP-152)', () => {
  let clock = 0;
  const failures = failureCounter(() => clock);
  for (let i = 0; i < 50; i++) failures.failed('public', `random${i}@example.com`);
  clock += 10 * 60_000;
  for (let i = 0; i < 5; i++) failures.failed('public', 'locked@example.com');
  assert.equal(failures.size(), 51);
  clock += 6 * 60_000;
  failures.failed('public', 'one.more@example.com');
  assert.equal(failures.size(), 2, 'only the newest try and the lock still running are kept');
  assert.equal(failures.locked('public', 'locked@example.com'), true);
  assert.equal(failures.locked('home', 'locked@example.com'), false);
  clock += 15 * 60_000;
  failures.failed('home', 'last@example.com');
  assert.equal(failures.size(), 1, 'a lock that has run out is dropped too');
});

test('the door-wide sign-in limit: 30 failures across any emails lock that door for 15 minutes, the other door is unaffected, and its entry is forgotten (SP-452)', () => {
  let clock = 0;
  const failures = failureCounter(() => clock);
  for (let i = 0; i < 29; i++) assert.equal(failures.failedAtDoor('public'), false, `failure ${i + 1}`);
  assert.equal(failures.doorLocked('public'), false);
  assert.equal(failures.failedAtDoor('public'), true, 'the 30th failure locks the door');
  assert.equal(failures.doorLocked('public'), true);
  assert.equal(failures.doorLocked('home'), false, 'the home door is counted apart');
  failures.cleared('anyone@example.com');
  assert.equal(failures.doorLocked('public'), true, 'a correct password never forgives the door');
  clock += 14 * 60_000;
  assert.equal(failures.doorLocked('public'), true);
  clock += 60_000;
  assert.equal(failures.doorLocked('public'), false, 'the lock runs out after 15 minutes');
  // Failures spread wider than the window never lock the door.
  for (let i = 0; i < 40; i++) { failures.failedAtDoor('home'); clock += 60_000; }
  assert.equal(failures.doorLocked('home'), false);
  assert.equal(failures.doors(), 1, 'the public door, its lock run out, was dropped while home was counted');
  clock += 16 * 60_000;
  failures.failed('public', 'late@example.com');
  assert.equal(failures.doors(), 0, 'a door whose window and lock have passed is dropped');
});

test('a flood of failed sign-ins through the public address, one fresh email each, locks the public door; the Mini\'s page still signs in (SP-452)', async () => {
  const f = await fixture();
  let clock = Date.parse('2026-11-30T18:00:00Z');
  const s = await signInServer(f, { now: () => clock, publicUrl: 'https://mini.example.ts.net:8443' });
  const outside = (b) => s.ask('POST', '/signin', { headers: { ...s.json, ...FUNNEL }, body: b });
  try {
    for (let i = 0; i < 30; i++) assert.equal((await outside({ email: `fresh${i}@example.com`, password: 'a guessed password' })).status, 401, `try ${i + 1}`);
    assert.ok(f.lines.includes('sign-in failed 30 times across all emails in 15 minutes; the public door is locked for 15 minutes'), f.lines.join('\n'));
    const refused = await outside({ email: s.email, password: s.password });
    assert.equal(refused.status, 429, 'even an email that never failed, with the right password');
    assert.equal(refused.body.error, 'door-locked');
    assert.equal(refused.cookie, null);
    assert.equal((await outside({ email: 'another@example.com', password: 'x' })).status, 429);
    const lines = f.lines.filter((l) => /the public door is locked for 15 minutes after 30 failures/.test(l));
    assert.equal(lines.length, 1, 'the refusals are logged once, not once per try');
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 200, 'the home door is unaffected');
    clock += 15 * 60_000;
    assert.equal((await outside({ email: s.email, password: s.password })).status, 200, 'the door opens again after 15 minutes');
  } finally { await s.close(); await f.cleanup(); }
});

test('sign-in checks do not block: another call is answered while one runs, and past the cap one more is refused straight away without a check (SP-452)', async () => {
  const f = await fixture();
  const held = [];
  let checks = 0;
  // The store's own check, held open until the test lets it finish.
  const store = Object.create(f.store, {
    checkPasswordAsync: {
      value(args) {
        checks += 1;
        return new Promise((resolve) => { held.push(() => resolve(f.store.checkPasswordAsync(args))); });
      },
    },
  });
  const s = await signInServer(f, { store });
  try {
    const running = [];
    for (let i = 0; i < 4; i++) running.push(s.signIn({ email: s.email, password: i === 0 ? s.password : `wrong ${i}` }));
    for (let i = 0; i < 100 && checks < 4; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(checks, 4);
    const list = await f.call('GET', '/projects/alpha/tickets', { at: s.base });
    assert.equal(list.status, 200, 'a ticket list is answered while four sign-ins are still being checked');

    const fifth = await s.signIn({ email: s.email, password: s.password });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.body.error, 'busy');
    assert.equal(fifth.body.message, 'The tracker is busy signing people in. Wait a moment, then try again.');
    assert.equal(checks, 4, 'the refused try ran no password check');
    assert.equal((await s.signIn({ email: s.email, password: s.password })).status, 429);
    assert.equal(f.lines.filter((l) => /sign-in checks already running at the home door/.test(l)).length, 1, 'logged once');

    for (const release of held) release();
    const answers = await Promise.all(running);
    assert.deepEqual(answers.map((a) => a.status), [200, 401, 401, 401]);
    held.length = 0;
    const next = s.signIn({ email: s.email, password: s.password });
    for (let i = 0; i < 100 && held.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
    held[0]();
    assert.equal((await next).status, 200, 'once they finish, the next try is checked normally');
    assert.equal(checks, 5);
  } finally { await s.close(); await f.cleanup(); }
});

test('a sign-in still being checked counts against the per-email and door-wide limits until it is answered (SP-452)', () => {
  let clock = 0;
  const failures = failureCounter(() => clock);
  for (let i = 0; i < 4; i++) failures.failed('public', 'a@example.com');
  assert.equal(failures.locked('public', 'a@example.com'), false, 'four failures do not lock');
  const release = failures.reserve('public', 'a@example.com');
  assert.equal(failures.locked('public', 'a@example.com'), true, 'four failures and one check running reach the limit');
  assert.equal(failures.locked('home', 'a@example.com'), false, 'the other door is counted apart');
  assert.equal(failures.locked('public', 'b@example.com'), false, 'another email is not held');
  release();
  release();
  assert.equal(failures.locked('public', 'a@example.com'), false, 'released once, however often it is called');
  assert.equal(failures.pending(), 0, 'nothing is kept once every check is answered');

  for (let i = 0; i < 29; i++) failures.failedAtDoor('home');
  const releases = [failures.reserve('home', 'c@example.com')];
  assert.equal(failures.doorLocked('home'), true, 'a check running counts against the door too');
  releases.forEach((r) => r());
  assert.equal(failures.doorLocked('home'), false);
  assert.equal(failures.size(), 1, 'a check never adds a failure entry of its own');
});

test('guesses sent at once cannot slip past the per-email lock: after four wrong, three wrong and the right one at once are refused (SP-452)', async () => {
  const f = await fixture();
  const held = [];
  let checks = 0;
  const store = Object.create(f.store, {
    checkPasswordAsync: {
      value(args) {
        checks += 1;
        // Only the first five are held, so a try that slips past the lock
        // is answered (and fails the test) rather than hanging it.
        if (checks > 5) return f.store.checkPasswordAsync(args);
        return new Promise((resolve) => { held.push(() => resolve(f.store.checkPasswordAsync(args))); });
      },
    },
  });
  const s = await signInServer(f, { store });
  const waitFor = async (n) => { for (let i = 0; i < 200 && checks < n; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(checks, n); };
  const releaseAll = () => { held.splice(0).forEach((r) => r()); };
  try {
    const first = [];
    for (let i = 0; i < 4; i++) first.push(s.signIn({ email: s.email, password: `wrong ${i}` }));
    await waitFor(4);
    releaseAll();
    assert.deepEqual((await Promise.all(first)).map((a) => a.status), [401, 401, 401, 401]);

    // The fifth wrong guess is being checked; while it is, every other try
    // for that email is refused, the right password too, with no check run.
    const fifth = s.signIn({ email: s.email, password: 'wrong 5' });
    await waitFor(5);
    const atOnce = await Promise.all([
      s.signIn({ email: s.email, password: 'wrong 6' }),
      s.signIn({ email: s.email, password: s.password }),
      s.signIn({ email: s.email, password: 'wrong 7' }),
    ]);
    assert.deepEqual(atOnce.map((a) => a.status), [429, 429, 429]);
    assert.ok(atOnce.every((a) => a.body.error === 'locked' && a.cookie === null));
    assert.equal(checks, 5, 'the refused tries ran no password check');
    releaseAll();
    assert.equal((await fifth).status, 401);

    const after = await s.signIn({ email: s.email, password: s.password });
    assert.equal(after.status, 429, 'the email is locked after five wrong guesses, as it was before');
    assert.equal(after.body.error, 'locked');
    assert.equal(checks, 5);
  } finally { releaseAll(); await s.close(); await f.cleanup(); }
});

test('signing in no longer runs the blocking scrypt (SP-452)', () => {
  const source = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8');
  const signin = source.slice(source.indexOf("if (url.pathname === '/signin')"), source.indexOf("if (url.pathname === '/signout')"));
  assert.match(signin, /store\.checkPasswordAsync\(/);
  assert.doesNotMatch(signin, /store\.checkPassword\(|scryptSync/);
});

test('reset emails are limited: one per account every 15 minutes, 4 a day, 20 an hour per door, and the answer never changes (SP-152)', async () => {
  const f = await fixture();
  let clock = Date.parse('2026-11-06T18:00:00Z');
  const sent = [];
  const accountMail = { send: async (mail) => { sent.push(mail); }, pageUrl: 'http://tracker.test:4180', projectName: 'Alpha' };
  const s = await signInServer(f, { now: () => clock, accountMail, publicUrl: 'https://mini.example.ts.net:8443' });
  const forgot = (email, headers = {}) => s.ask('POST', '/account/forgot', { headers: { ...s.json, ...headers }, body: { email } });
  try {
    const first = await forgot(s.email, FUNNEL);
    await logged(f, /^reset link sent/);
    const again = await forgot(s.email.toUpperCase(), FUNNEL);
    await logged(f, /^reset NOT sent/);
    assert.equal(again.status, 200);
    assert.equal(again.text, first.text, 'a refused reset answers word for word the same');
    assert.equal(sent.length, 1, 'a second email within 15 minutes is not sent');
    assert.ok(f.lines.includes(`reset NOT sent to actor ${f.human.id}: one was sent to that account less than 15 minutes ago (public door)`), f.lines.join('\n'));

    // 4 a day: two more 15 minutes apart, then the fifth in the day is refused.
    for (let i = 0; i < 3; i++) { clock += 16 * 60_000; await forgot(s.email); await logged(f, /^reset link sent/, 2 + i); }
    assert.equal(sent.length, 4);
    clock += 16 * 60_000;
    await forgot(s.email);
    assert.equal(await logged(f, /in the last 24 hours/), 1);
    assert.equal(sent.length, 4);
    clock += 24 * 60 * 60_000;
    await forgot(s.email);
    await logged(f, /^reset link sent/, 5);
    assert.equal(sent.length, 5, 'a day later it sends again');

    // Made-up emails send nothing and use up nothing.
    for (let i = 0; i < 30; i++) await forgot(`nobody${i}@example.com`, FUNNEL);
    await logged(f, /no account; nothing sent/, 30);

    // 20 an hour through one door, across many accounts; the home door keeps its own 20.
    const people = Array.from({ length: 21 }, (_, i) => {
      const p = f.store.createActor({ kind: 'human', name: `Person ${i}` });
      f.store.setEmail(p.id, `person${i}@example.com`);
      return p;
    });
    clock += 2 * 60 * 60_000;
    const before = sent.length;
    for (const [i] of people.entries()) await forgot(`person${i}@example.com`, FUNNEL);
    assert.equal(await logged(f, /20 went out through this door in the last hour \(public door\)$/), 1);
    assert.equal(sent.length - before, 20);
    await forgot('person20@example.com');
    await logged(f, /^reset link sent/, 5 + 21);
    assert.equal(sent.length - before, 21, 'the home door is not used up by the public one');
  } finally { await s.close(); await f.cleanup(); }
});

test('no password and no session token ever reaches the server log', async () => {
  const f = await fixture();
  const sent = [];
  const s = await signInServer(f, { accountMail: { send: async (m) => { sent.push(m); }, pageUrl: 'http://tracker.test', projectName: 'Alpha' } });
  try {
    const r = await s.signIn({ email: s.email, password: s.password });
    const session = cookieOf(r.cookie).split('=')[1];
    for (let i = 0; i < 6; i++) await s.signIn({ email: s.email, password: `a wrong secret ${i}` });
    await s.ask('GET', '/me', { headers: { cookie: `tracker_session=${session}` } });
    await s.ask('POST', '/account/forgot', { headers: s.json, body: { email: s.email } });
    await s.ask('POST', '/signout', { headers: { ...s.json, cookie: `tracker_session=${session}` }, body: {} });
    const resetToken = decodeURIComponent(/link=([^\s]+)/.exec(sent[0].text)[1]);
    const log = f.lines.join('\n');
    for (const secret of [s.password, session, resetToken, ...Array.from({ length: 6 }, (_, i) => `a wrong secret ${i}`)]) {
      assert.ok(!log.includes(secret), `the log carries a secret: ${secret.slice(0, 6)}…`);
    }
    assert.ok(f.lines.includes(`signed in actor=${f.human.id}`));
    assert.ok(!f.lines.includes(`GET /me 200 actor=${f.human.id}`), 'a successful read is not logged');
  } finally { await s.close(); await f.cleanup(); }
});

test('GET /reports answers the Reporting figures for every project or one, 404 for an unknown one, and writes nothing', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    f.store.changeTicket(t.id, { actor: f.machine.id, status: 'live' });
    for (const path of ['/reports', '/reports?project=alpha', '/reports?project=']) {
      const r = await f.call('GET', path);
      assert.equal(r.status, 200, path);
      assert.deepEqual(r.body.finished, { week: 1, month: 1, all: 1 }, path);
      assert.deepEqual(r.body.started, { week: 1, month: 1, all: 1 }, path);
      assert.deepEqual(r.body.humanHours.week, { finished: 1, estimated: 0, notEstimated: 1, hours: null, days: 7, perDay: null }, path);
    }
    assert.equal((await f.call('GET', '/reports?project=alpha')).body.projectName, 'Alpha');
    // Growth Rate (SP-241): the answer carries all three timeframes; one ticket filed today is too young to compare.
    const growth = (await f.call('GET', '/reports?project=alpha')).body;
    assert.deepEqual(growth.growthPeriods.map((g) => g.label), ['Weekly', 'Monthly', 'Annual']);
    assert.deepEqual(growth.growth.week.started, { current: 1, previous: 0, change: null, reason: 'too-young' });
    assert.deepEqual(Object.keys(growth.growth), ['week', 'month', 'year']);
    const unknown = await f.call('GET', '/reports?project=nope');
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.error, 'unknown-project');
    assert.equal(f.store.getTicket(t.id).version, 2);
  } finally { await f.cleanup(); }
});

test('GET /reports with from and to answers the custom range; one alone, an unreadable one or from after to is a 400 (SP-240)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    f.store.changeTicket(t.id, { actor: f.machine.id, status: 'live' });
    const from = new Date(Date.parse(t.createdAt) - 60_000).toISOString();
    const to = new Date(Date.now() + 3_600_000).toISOString();
    const r = await f.call('GET', `/reports?project=alpha&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    assert.equal(r.status, 200);
    const countsOf = (c) => ({ from: c.from, to: c.to, started: c.started, finished: c.finished, days: c.days.map(({ tasks, ...d }) => d) });
    assert.deepEqual(r.body.custom.days[0].tasks.started.map((x) => x.id), [t.id], 'the day lists the task behind its bar');
    assert.deepEqual(countsOf(r.body.custom), { from, to, started: 1, finished: 1, days: [{ day: from, started: 1, finished: 1 }] });
    assert.deepEqual(r.body.finished, { week: 1, month: 1, all: 1 });
    assert.equal('custom' in (await f.call('GET', '/reports')).body, false);
    const later = new Date(Date.parse(to) + 60_000).toISOString();
    const empty = await f.call('GET', `/reports?from=${encodeURIComponent(to)}&to=${encodeURIComponent(later)}`);
    assert.deepEqual(countsOf(empty.body.custom), { from: to, to: later, started: 0, finished: 0, days: [{ day: to, started: 0, finished: 0 }] });
    for (const [query, says] of [
      [`from=${encodeURIComponent(from)}`, /to is missing/],
      [`to=${encodeURIComponent(to)}`, /from is missing/],
      [`from=yesterday&to=${encodeURIComponent(to)}`, /from must be an ISO date-time, not "yesterday"/],
      [`from=${encodeURIComponent(from)}&to=2026-13-45`, /to must be an ISO date-time/],
      [`from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`, /is after to/],
    ]) {
      const bad = await f.call('GET', `/reports?${query}`);
      assert.equal(bad.status, 400, query);
      assert.equal(bad.body.error, 'bad-field', query);
      assert.match(bad.body.message ?? JSON.stringify(bad.body), says, query);
    }
  } finally { await f.cleanup(); }
});

test('GET /reports with range=all answers the All Time figures as the custom range, from the first task filed; with from or to, or another range, it is a 400 (SP-495)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    f.store.changeTicket(t.id, { actor: f.machine.id, status: 'live' });
    const r = await f.call('GET', '/reports?project=alpha&range=all');
    assert.equal(r.status, 200);
    const c = r.body.custom;
    const firstFiled = f.store.listTickets('alpha').map((x) => x.createdAt).sort()[0];
    assert.equal(mountainDate(c.from), mountainDate(firstFiled), 'from the first task\'s filing day');
    assert.equal(mountainDate(Date.parse(c.from) - 1) < mountainDate(c.from), true, 'at that day\'s Mountain midnight');
    assert.equal(c.days[0].day, c.from, 'its days start on the first task\'s filing day');
    assert.equal(c.started, r.body.started.all);
    assert.equal(c.finished, r.body.finished.all);
    assert.deepEqual(c.flow, r.body.flow.all);
    assert.deepEqual(c.humanHours, r.body.humanHours.all);
    assert.deepEqual(c.timeSplit, r.body.timeSplit.all);
    assert.deepEqual(c.efficiency, r.body.efficiency.all);
    assert.equal(c.growth.finished.reason, 'too-young');
    assert.equal('custom' in (await f.call('GET', '/reports?project=alpha')).body, false, 'no range asked, no custom');
    for (const [query, says] of [
      ['range=all&from=2026-10-01', /range=all is every task, so it goes without from and to: drop from, or range/],
      ['range=all&to=2026-10-01', /drop to, or range/],
      ['range=all&from=2026-10-01&to=2026-10-02', /drop from and to, or range/],
      ['range=bogus', /range must be all, not "bogus"/],
      ['range=week', /range must be all, not "week"/],
    ]) {
      const bad = await f.call('GET', `/reports?${query}`);
      assert.equal(bad.status, 400, query);
      assert.equal(bad.body.error, 'bad-field', query);
      assert.match(bad.body.message ?? JSON.stringify(bad.body), says, query);
    }
  } finally { await f.cleanup(); }
});

test('GET /reports refuses a custom range longer than two years, so no request builds millions of days', async () => {
  const f = await fixture();
  try {
    const twoYears = await f.call('GET', '/reports?from=2024-01-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z');
    assert.equal(twoYears.status, 200);
    assert.equal(twoYears.body.custom.days.length, 731);
    // What the page sends for 2024-11-02 to 2026-11-01 in Mountain time: local midnight to
    // 23:59:59.999, across a fall-back clock change, so 731 days and an hour less a millisecond.
    const pageRange = await f.call('GET', '/reports?from=2024-11-02T06:00:00.000Z&to=2026-11-02T06:59:59.999Z');
    assert.equal(pageRange.status, 200, 'two years of local days, picked on the page, are not refused');
    for (const query of ['from=2024-01-01T00:00:00.000Z&to=2026-01-02T00:00:00.000Z', 'from=0000-01-01&to=9999-12-31']) {
      const bad = await f.call('GET', `/reports?${query}`);
      assert.equal(bad.status, 400, query);
      assert.equal(bad.body.error, 'bad-field', query);
      assert.match(bad.body.message ?? JSON.stringify(bad.body), /is longer than two years \(731 days\); pick a shorter one\./, query);
    }
    assert.equal((await f.call('GET', '/reports')).status, 200, 'the tracker still answers');
  } finally { await f.cleanup(); }
});

test('GET /reports with type narrows the figures to that type, none for no type yet; an unknown type is a 400 (SP-347)', async () => {
  const f = await fixture();
  try {
    for (const type of ['feature', 'operational', null]) {
      const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `a ${type}`, status: 'queued', type });
      f.store.changeTicket(t.id, { actor: f.machine.id, status: 'live' });
    }
    const all = (await f.call('GET', '/reports')).body;
    assert.equal(all.type, null);
    assert.equal(all.finished.all, 3);
    assert.equal(all.byType.feature.finished.all, 1);
    for (const [type, finished] of [['feature', 1], ['operational', 1], ['fix', 0], ['none', 1]]) {
      const r = await f.call('GET', `/reports?type=${type}`);
      assert.equal(r.status, 200, type);
      assert.equal(r.body.type, type);
      assert.equal(r.body.finished.all, finished, type);
      assert.equal(r.body.byType.feature.finished.all, 1, `${type}: the split by type is always over every type`);
    }
    assert.equal((await f.call('GET', '/reports?type=')).body.type, null);
    // Its old name, kind, is no longer read: the figures are over every type.
    assert.equal((await f.call('GET', `/reports?${new URLSearchParams({ kind: 'operational' })}`)).body.type, null);
    const bad = await f.call('GET', '/reports?type=chore');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'bad-field');
    assert.match(bad.body.message ?? JSON.stringify(bad.body), /type must be one of feature, fix, operational, documentation, ux, none, not "chore"/);
  } finally { await f.cleanup(); }
});

test('GET /reports counts the Suggest Next Tasks runs in the range: shown, filed and how the filed ones ended, split by run type and guidance (SP-568)', async () => {
  const f = await fixture();
  try {
    const titles = (...names) => names.map((title) => ({ title }));
    const keep = (days, extra) => f.store.saveNextSuggestions({ project: 'alpha', state: 'done', at: new Date(Date.now() - days * 24 * 60 * 60_000).toISOString(), ...extra }).id;
    const a = keep(3, { suggestions: titles('a1', 'a2', 'a3'), type: 'Fix', guidance: 'sign-in' });
    const b = keep(2, { suggestions: titles('b1', 'b2'), type: 'Feature' });
    keep(1, { suggestions: titles('c1', 'c2') });
    // A map lists nothing to file, so it is not a suggestion run.
    keep(1, { shape: 'map', map: { areas: [] } });
    const file = (run, place) => f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `from ${run} ${place}`, status: 'requested', suggestion: { run, places: [place] } }).id;
    const done = file(a, 1);
    const dup = file(a, 2);
    file(b, 1);
    f.store.changeTicket(done, { actor: f.machine.id, status: 'live' });
    f.store.changeTicket(dup, { actor: f.machine.id, status: 'live', outcome: 'duplicate' });

    const read = async (query) => (await f.call('GET', `/reports?${query}`)).body.custom.suggestions;
    const all = await read('project=alpha&range=all');
    assert.deepEqual(all.total, { runs: 3, shown: 7, filed: 3, share: 3 / 7, endings: { open: 1, done: 1, duplicate: 1, 'wont-do': 0, other: 0 } });
    assert.deepEqual(all.byType.map((x) => [x.label, x.runs, x.shown, x.filed]), [['Feature', 1, 2, 1], ['Fix', 1, 3, 2], ['Any Type', 1, 2, 0]]);
    assert.deepEqual(all.byGuidance.map((x) => [x.label, x.runs, x.shown, x.filed]), [['With Guidance', 1, 3, 2], ['Without Guidance', 2, 4, 1]]);
    // The ticket Type picker does not narrow them.
    assert.deepEqual((await read('project=alpha&range=all&type=fix')).total, all.total);

    const from = new Date(Date.now() - 2.5 * 24 * 60 * 60_000).toISOString();
    const recent = await read(`project=alpha&from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date().toISOString())}`);
    assert.deepEqual([recent.total.runs, recent.total.shown, recent.total.filed], [2, 4, 1]);
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const other = await read('project=beta&range=all');
    assert.deepEqual([other.total.runs, other.total.share, other.byType, other.byGuidance], [0, null, [], []]);
  } finally { await f.cleanup(); }
});

test('GET /reports answers Where the Time Goes: the four buckets per range and the open ticket by its exact name (SP-220)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'An open one', status: 'queued' });
    await new Promise((resolve) => setTimeout(resolve, 20)); // so it has been open a while when the figures are read
    const r = await f.call('GET', '/reports?project=alpha');
    assert.equal(r.status, 200);
    for (const key of ['week', 'month', 'all']) {
      const split = r.body.timeSplit[key];
      assert.deepEqual(Object.keys(split.buckets), ['working', 'lane', 'operator', 'broken'], key);
      assert.ok(split.total > 0, key);
      assert.equal(split.buckets.lane.share, 1, `${key}: its time in Queued, waiting for a lane`);
      assert.deepEqual(split.tickets.map((x) => [x.id, x.name]), [[t.id, 'An open one']], key);
    }
    assert.equal(f.store.getTicket(t.id).version, 1, 'reading the figures writes nothing');
  } finally { await f.cleanup(); }
});

test('GET /search ranks title over description over people\'s comments over loop comments, across every project, and writes nothing', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const file = (project, name, description = '') => f.store.fileTicket({ project, actor: f.machine.id, name, description, status: 'queued' });
    const loopsOnly = file('alpha', 'Fourth');
    f.store.postComment({ ticket: loopsOnly.id, author: f.machine.id, body: 'PR opened for the widget fix.' });
    const stamped = file('alpha', 'Fifth');
    f.store.postComment({ ticket: stamped.id, author: f.human.id, body: 'Built the widget.\n[machine] posted by a loop under Operator\'s token — not his word' });
    const discussed = file('alpha', 'Third');
    f.store.postComment({ ticket: discussed.id, author: f.human.id, body: 'The WIDGET is broken again.' });
    const described = file('beta', 'Other', `${'Long words before it. '.repeat(10)}the Widget breaks on sign-in.`);
    f.store.changeTicket(described.id, { actor: f.machine.id, status: 'live' });
    const titled = file('alpha', 'Fix the widget page');
    file('alpha', 'Nothing to see');

    const before = f.store.listProjects().flatMap((p) => f.store.listTickets(p.slug))
      .map((t) => [t.id, t.version, t.updatedAt, f.store.listEvents(t.id).length, f.store.listComments(t.id).length]);
    const r = await f.call('GET', '/search?q=widget');
    assert.equal(r.status, 200);
    assert.equal(r.body.query, 'widget');
    const ids = r.body.results.map((x) => x.id);
    // A person's comment ending in a [machine] line is still a person's
    // (SP-26): the author decides, and the stamp is history.
    assert.deepEqual(ids.slice(0, 2), [titled.id, described.id]);
    assert.deepEqual(ids.slice(2, 4).sort(), [discussed.id, stamped.id].sort());
    assert.deepEqual(ids.slice(4), [loopsOnly.id]);
    const byId = Object.fromEntries(r.body.results.map((x) => [x.id, x]));
    assert.deepEqual([titled, described, discussed, stamped, loopsOnly].map((t) => byId[t.id].score), [8, 4, 2, 2, 1]);
    assert.equal(byId[titled.id].place, null);
    assert.equal(byId[titled.id].excerpt, null);
    assert.equal(byId[described.id].place, 'description');
    assert.equal(byId[described.id].projectName, 'Beta');
    assert.equal(byId[described.id].status, 'Live');
    assert.match(byId[described.id].excerpt, /^….*the Widget breaks on sign-in\.$/);
    assert.ok(byId[described.id].excerpt.length <= 162);
    assert.equal(byId[discussed.id].place, 'discussion');
    assert.equal(byId[loopsOnly.id].place, 'development');
    assert.equal(byId[stamped.id].place, 'discussion');
    assert.equal(byId[stamped.id].excerpt, 'Built the widget.');

    // One phrase, as typed, any case; regular-expression characters are plain text.
    assert.deepEqual((await f.call('GET', '/search?q=WIDGET%20PAGE')).body.results.map((x) => x.id), [titled.id]);
    assert.deepEqual((await f.call('GET', '/search?q=page%20widget')).body.results, []);
    assert.deepEqual((await f.call('GET', '/search?q=w.dget')).body.results, []);
    for (const empty of ['/search?q=', '/search']) {
      const { query, results } = (await f.call('GET', empty)).body;
      assert.deepEqual({ query, results }, { query: '', results: [] });
    }

    const after = f.store.listProjects().flatMap((p) => f.store.listTickets(p.slug))
      .map((t) => [t.id, t.version, t.updatedAt, f.store.listEvents(t.id).length, f.store.listComments(t.id).length]);
    assert.deepEqual(after, before);
    assert.equal((await f.call('GET', '/search?q=widget', { token: null })).status, 401);
    // A browser opening the address gets the page, without a token; the page then asks for the results.
    const page = await fetch(`${await f.serve()}/search?q=widget`, { headers: { accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
  } finally { await f.cleanup(); }
});

test('GET /search narrows by Status, Priority, Created by and Assigned to, alone and together, keeping the order', async () => {
  const f = await fixture();
  try {
    const other = f.store.createActor({ kind: 'human', name: 'Someone Else' });
    const file = (actor, name, status, { priority = null, assignee = null } = {}) =>
      f.store.fileTicket({ project: 'alpha', actor, name, status, priority, assignee });
    const a = file(f.machine.id, 'Widget one', 'queued', { priority: 'urgent' });
    const b = file(other.id, 'Widget two', 'queued', { priority: 'low', assignee: f.human.id });
    const c = file(f.machine.id, 'Widget three', 'rework');
    const d = file(other.id, 'Widget four', 'queued');
    f.store.postComment({ ticket: d.id, author: f.human.id, body: 'about the widget' });
    const e = file(f.machine.id, 'Four', 'queued');
    f.store.postComment({ ticket: e.id, author: f.human.id, body: 'the widget again' });
    const ids = async (query) => (await f.call('GET', `/search?q=widget${query}`)).body.results.map((x) => x.id).sort();

    const all = (await f.call('GET', '/search?q=widget')).body;
    assert.deepEqual(all.filters.map((x) => [x.key, x.label, x.value]),
      [['project', 'Project', null], ['topic', 'Topic', null], ['status', 'Status', null], ['priority', 'Priority', null], ['createdBy', 'Created By', null], ['assignee', 'Assigned To', null]]);
    assert.deepEqual(all.filters[1].options, [], 'no project chosen, no topics offered');
    assert.deepEqual(all.filters[2].options.map((o) => o.value), loopStatuses.STAGE_ORDER);
    assert.deepEqual(all.filters[3].options.map((o) => o.value), ['urgent', 'high', 'normal', 'low', 'none']);
    assert.deepEqual(all.filters[4].options, [f.human, f.machine, other].map((x) => ({ value: String(x.id), label: x.name })));
    assert.deepEqual(all.filters[5].options[0], { value: 'nobody', label: 'Nobody' });

    assert.deepEqual(await ids('&status=Queued'), [a.id, b.id, d.id, e.id].sort());
    assert.deepEqual(await ids('&status=rework'), [c.id]);
    assert.deepEqual(await ids('&priority=urgent'), [a.id]);
    assert.deepEqual(await ids('&priority=none'), [c.id, d.id, e.id].sort());
    assert.deepEqual(await ids(`&createdBy=${other.id}`), [b.id, d.id].sort());
    assert.deepEqual(await ids(`&assignee=${f.human.id}`), [b.id]);
    assert.deepEqual(await ids('&assignee=nobody'), [a.id, c.id, d.id, e.id].sort());
    assert.deepEqual(await ids(`&status=Queued&priority=none&createdBy=${other.id}&assignee=nobody`), [d.id]);
    assert.deepEqual(await ids('&status=Queued&priority=high'), []);
    assert.deepEqual(await ids('&status=&priority='), [a.id, b.id, c.id, d.id, e.id].sort());

    // The weighted order holds: a title match before a comment match, whatever the filter.
    const ranked = (await f.call('GET', `/search?q=widget&status=Queued&createdBy=${f.machine.id}`)).body;
    assert.deepEqual(ranked.results.map((x) => x.id), [a.id, e.id]);
    assert.deepEqual(ranked.filters.map((x) => x.value), [null, null, 'Queued', null, String(f.machine.id), null]);

    // Created by is the actor on the `created` event, not whoever changed the ticket last.
    f.store.changeTicket(b.id, { actor: f.machine.id, status: 'rework' });
    assert.deepEqual(await ids(`&createdBy=${other.id}`), [b.id, d.id].sort());

    for (const [query, words] of [
      ['&status=Nonsense', /no status "Nonsense"/],
      ['&priority=whenever', /no priority "whenever"/],
      ['&createdBy=999', /no actor "999"/],
      ['&assignee=someone', /no actor "someone"/],
    ]) {
      const r = await f.call('GET', `/search?q=widget${query}`);
      assert.equal(r.status, 400, query);
      assert.equal(r.body.error, 'unknown-filter');
      assert.match(r.body.message, words);
    }
  } finally { await f.cleanup(); }
});

test('GET /search narrows to one topic with Topic, offers only the chosen project\'s topics, and refuses a topic with no project or from another project', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const notifications = f.store.addTopic({ project: 'alpha', name: 'Notifications', actor: f.human.id });
    const board = f.store.addTopic({ project: 'alpha', name: 'board', actor: f.human.id });
    const theirs = f.store.addTopic({ project: 'beta', name: 'Theirs', actor: f.human.id });
    const file = (project, name, topics = []) => {
      const t = f.store.fileTicket({ project, actor: f.human.id, name, status: 'queued' });
      if (topics.length) f.store.changeTicket(t.id, { actor: f.human.id, topics });
      return t;
    };
    const a = file('alpha', 'Comet board', [board.id]);
    const b = file('alpha', 'Comet both', [board.id, notifications.id]);
    const c = file('alpha', 'Comet none');
    const d = file('beta', 'Comet theirs', [theirs.id]);
    const ids = async (query) => (await f.call('GET', `/search?q=comet${query}`)).body.results.map((x) => x.id).sort();

    // The chosen project's topics, alphabetical (case aside), each by its id.
    const alpha = (await f.call('GET', '/search?q=comet&project=alpha')).body;
    const topic = alpha.filters.find((x) => x.key === 'topic');
    assert.equal(alpha.filters[1], topic, 'right after Project');
    assert.equal(topic.label, 'Topic');
    assert.deepEqual(topic.options, [{ value: String(board.id), label: 'board' }, { value: String(notifications.id), label: 'Notifications' }]);
    assert.deepEqual((await f.call('GET', '/search?q=comet&project=beta')).body.filters[1].options, [{ value: String(theirs.id), label: 'Theirs' }]);

    // Every result carries the topic chosen; none chosen answers what it did before.
    assert.deepEqual(await ids(`&project=alpha&topic=${board.id}`), [a.id, b.id].sort());
    assert.deepEqual(await ids(`&project=alpha&topic=${notifications.id}`), [b.id]);
    assert.deepEqual(await ids(`&project=beta&topic=${theirs.id}`), [d.id]);
    assert.deepEqual(await ids('&project=alpha&topic='), [a.id, b.id, c.id].sort());
    assert.deepEqual(await ids(''), [a.id, b.id, c.id, d.id].sort());
    assert.equal((await f.call('GET', `/search?q=comet&project=alpha&topic=${board.id}`)).body.filters[1].value, String(board.id));

    for (const [query, words] of [
      [`&topic=${board.id}`, /no topic "\d+" to filter Topic by\. Pick a project first/],
      [`&project=alpha&topic=${theirs.id}`, /no topic "\d+" to filter Topic by\. Topic is one of that project's topics: board, Notifications\./],
      ['&project=alpha&topic=nonsense', /no topic "nonsense"/],
    ]) {
      const r = await f.call('GET', `/search?q=comet${query}`);
      assert.equal(r.status, 400, query);
      assert.equal(r.body.error, 'unknown-filter');
      assert.match(r.body.message, words);
    }
  } finally { await f.cleanup(); }
});

test('GET /search narrows to one project with Project, offers and answers only the projects the reader may see, and refuses one that is not a choice', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    f.store.createProject({ slug: 'gamma', name: 'Gamma', prefix: 'GA', operator: f.human.id });
    const a = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'Comet in alpha', status: 'queued' });
    const b = f.store.fileTicket({ project: 'beta', actor: f.human.id, name: 'Comet in beta', status: 'queued' });
    const g = f.store.fileTicket({ project: 'gamma', actor: f.human.id, name: 'Comet in gamma', status: 'live' });
    const ids = async (query, token = f.humanToken) => (await f.call('GET', `/search?q=comet${query}`, { token })).body.results.map((x) => x.id).sort();

    // Project comes first, "Any" (no value) plus every project by name.
    const all = (await f.call('GET', '/search?q=comet')).body;
    assert.equal(all.filters[0].key, 'project');
    assert.deepEqual(all.filters[0].options, [{ value: 'alpha', label: 'Alpha' }, { value: 'beta', label: 'Beta' }, { value: 'gamma', label: 'Gamma' }]);
    assert.deepEqual(await ids(''), [a.id, b.id, g.id].sort());
    assert.deepEqual(await ids('&project='), [a.id, b.id, g.id].sort());
    assert.deepEqual(await ids('&project=beta'), [b.id]);
    assert.deepEqual(await ids('&project=gamma'), [g.id], 'closed tickets too');
    assert.deepEqual(await ids('&project=beta&status=Live'), []);
    const chosen = (await f.call('GET', '/search?q=comet&project=alpha')).body;
    assert.equal(chosen.filters[0].value, 'alpha');

    const nosuch = await f.call('GET', '/search?q=comet&project=nosuch');
    assert.equal(nosuch.status, 400);
    assert.equal(nosuch.body.error, 'unknown-filter');
    assert.match(nosuch.body.message, /no project "nosuch"/);

    // A viewer on alpha and beta only: gamma is neither offered nor answered.
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    f.store.addMember({ project: 'beta', actor: viewer.id, by: f.human.id });
    const seen = (await f.call('GET', '/search?q=comet', { token: vt })).body;
    assert.deepEqual(seen.filters[0].options.map((o) => o.value), ['alpha', 'beta']);
    assert.ok(!JSON.stringify(seen).includes('Gamma'));
    assert.deepEqual(await ids('&project=beta', vt), [b.id]);
    const hidden = await f.call('GET', '/search?q=comet&project=gamma', { token: vt });
    const missing = await f.call('GET', '/search?q=comet&project=nosuch', { token: vt });
    assert.equal(hidden.status, 400);
    assert.ok(!hidden.text.includes('Comet in gamma'));
    assert.equal(hidden.text.replace('gamma', 'nosuch'), missing.text, 'the same answer as a project that does not exist');
  } finally { await f.cleanup(); }
});

test('GET /search offers the Ticket number field every ticket of the chosen project, closed ones too, or of every project the reader may see, with or without a word', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    f.store.createProject({ slug: 'gamma', name: 'Gamma', prefix: 'GA', operator: f.human.id });
    const a = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'First in alpha', status: 'queued' });
    const a2 = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'Done in alpha', status: 'live' });
    const b = f.store.fileTicket({ project: 'beta', actor: f.human.id, name: 'In beta', status: 'queued' });
    const g = f.store.fileTicket({ project: 'gamma', actor: f.human.id, name: 'In gamma', status: 'live' });
    const before = f.store.listEvents(a.id).length;
    const offered = async (query, token = f.humanToken) => (await f.call('GET', `/search${query}`, { token })).body.tickets;
    const ids = (tickets) => tickets.map((t) => t.id);

    assert.deepEqual(await offered('?project=alpha'), [{ id: a.id, name: 'First in alpha' }, { id: a2.id, name: 'Done in alpha' }], 'Live ones too, with no search word');
    assert.deepEqual(ids(await offered('?q=zzqq&project=beta')), [b.id], 'a word that matches nothing still offers them');
    const any = ids(await offered('?q='));
    for (const t of [a, a2, b, g]) assert.ok(any.includes(t.id), t.id);
    assert.deepEqual(ids(await offered('')), any);

    // A viewer on alpha only: neither beta's nor gamma's tickets are offered.
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    const seen = await f.call('GET', '/search', { token: vt });
    assert.deepEqual(ids(seen.body.tickets), [a.id, a2.id]);
    assert.ok(!seen.text.includes('In beta') && !seen.text.includes('In gamma'));
    assert.equal((await f.call('GET', '/search?project=gamma', { token: vt })).status, 400, 'a hidden project is refused, never offered');
    assert.equal(f.store.listEvents(a.id).length, before, 'reads only');
  } finally { await f.cleanup(); }
});

/** A people server whose sent emails are kept in `sent`; `fail` makes the next send refused. */
async function inviteServer(f, options = {}) {
  const sent = [];
  const mail = { fail: null };
  const accountMail = {
    send: async (m) => { if (mail.fail) throw new Error(mail.fail); sent.push(m); },
    pageUrl: 'http://tracker.test:4180', projectName: 'Alpha',
  };
  const s = await signInServer(f, { accountMail, ...options });
  const cookie = cookieOf((await s.signIn({ email: s.email, password: s.password })).cookie);
  const asPerson = (method, path, body) => s.ask(method, path, { headers: { ...s.json, cookie }, body });
  return { ...s, sent, mail, cookie, asPerson };
}

test('an invite from start to finish: a person invites an email, the link makes the new person, and they sign in', async () => {
  const f = await fixture();
  const s = await inviteServer(f);
  try {
    const r = await s.asPerson('POST', '/invites', { email: ' Test@Example.com ' });
    assert.equal(r.status, 201, r.text);
    assert.match(r.body.sent, /^Invite sent to test@example\.com, good for 7 days\.$/);
    assert.deepEqual(r.body.invites.map((i) => [i.email, i.invitedBy.name]), [['test@example.com', 'Operator']]);
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].to, 'test@example.com');
    assert.equal(s.sent[0].subject, 'Operator invited you to the Alpha tracker');
    assert.match(s.sent[0].text, /Operator invited you/);
    const m = /http:\/\/tracker\.test:4180\/set-password\?link=([A-Za-z0-9_%-]+)/.exec(s.sent[0].text);
    assert.ok(m, s.sent[0].text);
    const token = decodeURIComponent(m[1]);
    assert.ok(!r.text.includes(token), 'the answer never carries the link');
    assert.ok(!f.lines.some((l) => l.includes(token) || l.includes('test@example.com')), 'the log carries neither the link nor the email');
    assert.ok(f.lines.includes(`invite sent actor=${f.human.id}`));

    const info = await s.ask('POST', '/account/link', { headers: s.json, body: { link: token } });
    assert.deepEqual([info.body.purpose, info.body.email], ['invite', 'test@example.com']);
    const set = await s.ask('POST', '/account/set-password', { headers: s.json, body: { link: token, password: 'the new person password', name: 'Tess' } });
    assert.equal(set.status, 200);
    const signedIn = await s.signIn({ email: 'test@example.com', password: 'the new person password' });
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.body.name, 'Tess');
    const waiting = await s.ask('GET', '/waiting', { headers: { cookie: cookieOf(signedIn.cookie) } });
    assert.equal(waiting.status, 200);

    const after = await s.asPerson('GET', '/people');
    assert.deepEqual(after.body.people.map((p) => [p.name, p.email]), [['Operator', 'operator@example.com'], ['Tess', 'test@example.com']]);
    assert.deepEqual(after.body.invites, [], 'the used invite is gone from the open ones');
  } finally { await s.close(); await f.cleanup(); }
});

test('an invite is refused for a taken email, a second invite, a machine and a bad body, each with its reason, and nothing is made or sent', async () => {
  const f = await fixture();
  const s = await inviteServer(f);
  try {
    const taken = await s.asPerson('POST', '/invites', { email: 'OPERATOR@example.com' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error, 'duplicate-email');
    assert.match(taken.body.message, /already belongs to a person/);

    assert.equal((await s.asPerson('POST', '/invites', { email: 'new@example.com' })).status, 201);
    const twice = await s.asPerson('POST', '/invites', { email: 'New@example.com' });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.error, 'duplicate-invite');
    assert.match(twice.body.message, /already has an open invite/);

    const machine = await f.call('POST', '/invites', { at: s.base, body: { email: 'loop@example.com' } });
    assert.equal(machine.status, 403);
    assert.equal(machine.body.error, 'people-only');
    const machineCancel = await f.call('DELETE', `/invites/${f.store.listInvites()[0].id}`, { at: s.base });
    assert.equal(machineCancel.status, 403);
    assert.equal(machineCancel.body.error, 'people-only');

    assert.equal((await s.asPerson('POST', '/invites', { email: '' })).body.error, 'missing');
    assert.equal((await s.asPerson('POST', '/invites', { email: 'not an email' })).body.error, 'bad-email');
    assert.equal((await s.asPerson('POST', '/invites', { email: 'x@example.com', role: 'admin' })).body.error, 'bad-field');

    assert.equal(s.sent.length, 1, 'only the one invite that was made went out');
    assert.deepEqual(f.store.listInvites().map((i) => i.email), ['new@example.com']);
  } finally { await s.close(); await f.cleanup(); }
});

test('a cancelled invite\'s link is refused; cancelling twice or an unknown id is 404', async () => {
  const f = await fixture();
  const s = await inviteServer(f);
  try {
    await s.asPerson('POST', '/invites', { email: 'gone@example.com' });
    const token = decodeURIComponent(/link=([A-Za-z0-9_%-]+)/.exec(s.sent[0].text)[1]);
    const [invite] = f.store.listInvites();
    const r = await s.asPerson('DELETE', `/invites/${invite.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { cancelled: invite.id });
    assert.deepEqual((await s.asPerson('GET', '/people')).body.invites, []);
    const use = await s.ask('POST', '/account/set-password', { headers: s.json, body: { link: token, password: 'a good long password', name: 'Gone' } });
    assert.equal(use.status, 400);
    assert.equal(use.body.error, 'unknown-link');
    assert.equal(f.store.actorForEmail('gone@example.com'), null);
    assert.equal((await s.asPerson('DELETE', `/invites/${invite.id}`)).status, 404);
    assert.equal((await s.asPerson('DELETE', '/invites/999')).body.error, 'unknown-invite');
    assert.equal((await s.asPerson('DELETE', '/invites/abc')).status, 404);
  } finally { await s.close(); await f.cleanup(); }
});

test('an invite whose email does not go out, or with no mail sender, leaves no open invite and says so', async () => {
  const f = await fixture();
  const s = await inviteServer(f);
  try {
    s.mail.fail = 'Resend answered 403: you can only send testing emails to your own address';
    const failed = await s.asPerson('POST', '/invites', { email: 'far@example.com' });
    assert.equal(failed.status, 502);
    assert.equal(failed.body.error, 'not-sent');
    assert.match(failed.body.message, /^Not invited: the email to far@example\.com did not go out \(Resend answered 403: you can only send testing emails to your own address\)\. The invite was withdrawn/);
    assert.deepEqual(f.store.listInvites(), []);
    s.mail.fail = null;
    assert.equal((await s.asPerson('POST', '/invites', { email: 'far@example.com' })).status, 201, 'a later try is not blocked');
  } finally { await s.close(); }

  const n = await signInServer(f);
  try {
    const cookie = cookieOf((await n.signIn({ email: n.email, password: n.password })).cookie);
    const r = await n.ask('POST', '/invites', { headers: { ...n.json, cookie }, body: { email: 'none@example.com' } });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'no-mail');
    assert.ok(!f.store.listInvites().some((i) => i.email === 'none@example.com'));
  } finally { await n.close(); await f.cleanup(); }
});

/**
 * An outside site (docs/OUTSIDE_SITE_API.md): a machine actor with a page
 * address and a token, on an invite server. Answers the invite server with
 * `{ site, siteToken, siteUrl }` added.
 */
async function siteServer(f, options = {}) {
  const s = await inviteServer(f, options);
  const siteUrl = 'https://site.example/spirality';
  const site = f.store.createActor({ kind: 'machine', name: 'Site page', siteUrl });
  const siteToken = f.store.issueToken(site.id);
  return { ...s, site, siteToken, siteUrl };
}

/** The address an email carries, and its link token. */
const linkIn = (text) => {
  const address = /https?:\/\/\S+/.exec(text)[0];
  return { address, token: new URL(address).searchParams.get('link') };
};

test('an invite made with a site emails a link to the site\'s page; without one, to the tracker page; a site that is not a site actor is 400 and nothing is sent', async () => {
  const f = await fixture();
  const s = await siteServer(f);
  try {
    const people = await s.asPerson('GET', '/people');
    assert.deepEqual(people.body.sites, [{ id: s.site.id, name: 'Site page' }], 'the Users page lists the sites by id and name');
    assert.equal((await f.call('GET', '/people', { at: s.base })).body.sites, undefined, 'a loop sees no sites');

    const viaSite = await s.asPerson('POST', '/invites', { email: 'far@example.com', site: s.site.id });
    assert.equal(viaSite.status, 201, viaSite.text);
    const sent = linkIn(s.sent[0].text);
    assert.equal(sent.address, `${s.siteUrl}?link=${encodeURIComponent(sent.token)}`);
    assert.equal(f.store.linkInfo(sent.token).purpose, 'invite');
    assert.ok(f.lines.includes(`invite sent through site ${s.site.id} actor=${f.human.id}`));

    const plain = await s.asPerson('POST', '/invites', { email: 'near@example.com' });
    assert.equal(plain.status, 201);
    assert.ok(linkIn(s.sent[1].text).address.startsWith('http://tracker.test:4180/set-password?link='), 'no site: the tracker page, as before');

    for (const site of [f.machine.id, f.human.id, 999, 'abc', String(s.site.id), true]) {
      const r = await s.asPerson('POST', '/invites', { email: 'nope@example.com', site });
      assert.equal(r.status, 400, `site ${JSON.stringify(site)}`);
      assert.equal(r.body.error, 'not-a-site');
    }
    const odd = await s.asPerson('POST', '/invites', { email: 'nope@example.com', site: { x: 1 } });
    assert.equal(odd.status, 400);
    assert.match(odd.body.message, /not that value\./, 'an object is never printed as "[object Object]"');
    assert.ok(!odd.body.message.includes('[object Object]'));
    const named = await s.asPerson('POST', '/invites', { email: 'nope@example.com', site: 999 });
    assert.match(named.body.message, /not "999"\./, 'a number is quoted as sent');
    assert.equal(s.sent.length, 2, 'a refused site sends nothing');
    assert.ok(!f.store.listInvites().some((i) => i.email === 'nope@example.com'), 'and makes no invite');

    const bySite = await f.call('POST', '/invites', { at: s.base, token: s.siteToken, body: { email: 'self@example.com', site: s.site.id } });
    assert.equal(bySite.status, 403, 'a site may not invite anyone: its token works only for Forgot password');
    assert.equal(bySite.body.error, 'site-only');
  } finally { await s.close(); await f.cleanup(); }
});

test('Forgot password with a site\'s token sends a link to the site\'s page; with a loop\'s token, a wrong one or none, to the tracker page; the answer is the same every time', async () => {
  const f = await fixture();
  // One email gets one reset per 15 minutes (PR #120), so the clock steps
  // past that gap before each ask: every one here is meant to send.
  let clock = Date.parse('2026-11-08T18:00:00Z');
  const s = await siteServer(f, { now: () => clock });
  try {
    const forgot = (authorization) => { clock += 16 * 60_000; return s.ask('POST', '/account/forgot', { headers: { ...s.json, ...(authorization ? { authorization } : {}) }, body: { email: s.email } }); };
    const answers = [
      await forgot(`Bearer ${s.siteToken}`),
      await forgot(`Bearer ${f.machineToken}`),
      await forgot('Bearer not-a-real-token'),
      await forgot(null),
      await s.ask('POST', '/account/forgot', { headers: { ...s.json, authorization: `Bearer ${s.siteToken}` }, body: { email: 'nobody@example.com' } }),
    ];
    for (const a of answers) {
      assert.equal(a.status, 200);
      assert.equal(a.text, answers[0].text, 'word for word the same');
    }
    assert.equal(s.sent.length, 4, 'one reset per known email; the unknown one gets nothing');
    const [site, ...rest] = s.sent.map((m) => linkIn(m.text));
    assert.equal(site.address, `${s.siteUrl}?link=${encodeURIComponent(site.token)}`);
    for (const r of rest) assert.ok(r.address.startsWith('http://tracker.test:4180/set-password?link='), r.address);
    assert.ok(f.lines.includes(`reset link sent to actor ${f.human.id} through a site, good for 1 hour`));
    const log = f.lines.join('\n');
    for (const secret of [s.siteToken, f.machineToken, site.token, ...rest.map((r) => r.token)]) assert.ok(!log.includes(secret), 'no token or link in the log');
  } finally { await s.close(); await f.cleanup(); }
});

test('a site\'s token works only for Forgot password: every other call with it, a read or a write, is 403 site-only and nothing changes; a loop\'s own token is unaffected', async () => {
  const f = await fixture();
  const s = await siteServer(f);
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'x', status: 'queued' });
    const controls = async () => (await f.call('GET', '/pipeline-controls/alpha', { at: s.base })).body;
    const before = { ticket: f.store.getTicket(t.id), controls: await controls(), invites: f.store.listInvites() };
    const asSite = (method, path, body) => f.call(method, path, { at: s.base, token: s.siteToken, body });
    const calls = [
      ['GET', '/me'],
      ['GET', '/projects'],
      ['GET', `/tickets/${t.id}`],
      ['GET', '/projects/alpha/tickets'],
      ['PATCH', `/tickets/${t.id}`, { status: 'building' }],
      ['PATCH', `/tickets/${t.id}`, { status: 'ready-to-launch' }],
      ['POST', `/tickets/${t.id}/comments`, { body: 'hi' }],
      ['POST', '/projects/alpha/tickets', { name: 'y', status: 'queued' }],
      ['DELETE', `/tickets/${t.id}`],
      ['PUT', '/pipeline-controls/alpha', { setting: 'wake.loop-build', value: '900' }],
      ['PUT', '/pipeline-controls/alpha/lanes', { lanes: ['loop-handoff'] }],
    ];
    for (const [method, path, body] of calls) {
      const r = await asSite(method, path, body);
      assert.equal(r.status, 403, `${method} ${path}: ${r.text}`);
      assert.equal(r.body.error, 'site-only', `${method} ${path}`);
      assert.match(r.body.message, /password-reset email.*nothing was read or written/);
    }
    assert.deepEqual(f.store.getTicket(t.id), before.ticket, 'the ticket is read back unchanged');
    assert.equal(f.store.listTickets('alpha').length, 1, 'no ticket was filed');
    assert.deepEqual(await controls(), before.controls, 'the lane controls are read back unchanged');
    assert.deepEqual(f.store.listInvites(), before.invites);

    const forgot = await s.ask('POST', '/account/forgot', { headers: { ...s.json, authorization: `Bearer ${s.siteToken}` }, body: { email: s.email } });
    assert.equal(forgot.status, 200, forgot.text);
    assert.match(forgot.body.sent, /^If that email has an account, a link to set a new password is on its way\./);
    assert.equal(s.sent.length, 1);
    assert.ok(linkIn(s.sent[0].text).address.startsWith(`${s.siteUrl}?link=`), 'the reset link still opens on the site');

    const loop = await f.call('GET', `/tickets/${t.id}`, { at: s.base });
    assert.equal(loop.status, 200, 'a loop\'s own token reads as before');
    const moved = await f.call('PATCH', `/tickets/${t.id}`, { at: s.base, body: { status: 'building' } });
    assert.equal(moved.status, 200, moved.text);
    assert.equal(f.store.getTicket(t.id).status, 'building', 'and writes as before');
  } finally { await s.close(); await f.cleanup(); }
});

test('an outside site\'s whole journey, server to server: invite through the site, set a password, sign in, list tickets, read the board, file a Requested ticket, comment, reset through the site, sign out', async () => {
  const f = await fixture();
  const s = await siteServer(f);
  try {
    // The site's server: it holds the person's session cookie itself, and
    // sends exactly what a server would; never a browser.
    const site = (method, path, { cookie, body, authorization } = {}) => s.ask(method, path, {
      headers: { ...(body !== undefined ? s.json : {}), ...(cookie ? { cookie } : {}), ...(authorization ? { authorization } : {}) }, body,
    });
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Already queued', status: 'queued' });

    // 1. An admin invites through the site.
    assert.equal((await s.asPerson('POST', '/invites', { email: 'tess@example.com', site: s.site.id })).status, 201);
    const invite = linkIn(s.sent.at(-1).text);
    assert.ok(invite.address.startsWith(`${s.siteUrl}?link=`));

    // 2. The site's page read ?link= and its server finishes the link.
    const info = await site('POST', '/account/link', { body: { link: invite.token } });
    assert.deepEqual([info.status, info.body.purpose, info.body.email], [200, 'invite', 'tess@example.com']);
    const set = await site('POST', '/account/set-password', { body: { link: invite.token, password: 'tess has a long password', name: 'Tess' } });
    assert.equal(set.status, 200, set.text);
    const tess = f.store.actorForEmail('tess@example.com');
    // The admin gives Tess the project (SP-145's membership).
    assert.equal((await s.asPerson('POST', '/projects/alpha/members', { person: tess.id })).status, 201);

    // 3. Sign in: the tracker's cookie stays on the site's server.
    const signedIn = await site('POST', '/signin', { body: { email: 'tess@example.com', password: 'tess has a long password' } });
    assert.equal(signedIn.status, 200);
    const cookie = cookieOf(signedIn.cookie);
    assert.equal((await site('GET', '/me', { cookie })).body.name, 'Tess');
    assert.deepEqual((await site('GET', '/projects', { cookie })).body.projects.map((p) => p.slug), ['alpha']);

    // 4. List the project's tickets and its board.
    const tickets = await site('GET', '/projects/alpha/tickets', { cookie });
    assert.equal(tickets.status, 200);
    assert.deepEqual(tickets.body.tickets.map((t) => t.name), ['Already queued']);
    const board = await site('GET', '/projects/alpha/board', { cookie });
    assert.equal(board.status, 200);
    assert.deepEqual(board.body.columns.find((c) => c.status === 'Queued').tickets.map((t) => t.name), ['Already queued']);

    // 5. File a Requested ticket and comment on it.
    const filed = await site('POST', '/projects/alpha/tickets', { cookie, body: { name: 'Tess wants a thing', description: 'In her words.', status: 'requested' } });
    assert.equal(filed.status, 201, filed.text);
    assert.equal(filed.body.status, 'requested');
    const comment = await site('POST', `/tickets/${filed.body.id}/comments`, { cookie, body: { body: 'One more detail.' } });
    assert.equal(comment.status, 201);
    const thread = await site('GET', `/tickets/${filed.body.id}/thread`, { cookie });
    assert.equal(thread.status, 200);
    assert.deepEqual(thread.body.comments.map((c) => [c.author.name, c.body]), [['Tess', 'One more detail.']]);

    // 6. Forgot password through the site, and the reset link finishes there too.
    const forgot = await site('POST', '/account/forgot', { authorization: `Bearer ${s.siteToken}`, body: { email: 'tess@example.com' } });
    assert.equal(forgot.status, 200);
    const reset = linkIn(s.sent.at(-1).text);
    assert.ok(reset.address.startsWith(`${s.siteUrl}?link=`));
    assert.equal((await site('POST', '/account/link', { body: { link: reset.token } })).body.purpose, 'reset');
    assert.equal((await site('POST', '/account/set-password', { body: { link: reset.token, password: 'tess has a new password' } })).status, 200);
    assert.equal((await site('GET', '/me', { cookie })).status, 401, 'a reset signs out everywhere');

    // 7. Sign in again with the new password, then sign out.
    const again = cookieOf((await site('POST', '/signin', { body: { email: 'tess@example.com', password: 'tess has a new password' } })).cookie);
    const out = await site('POST', '/signout', { cookie: again, body: {} });
    assert.equal(out.status, 200);
    assert.equal((await site('GET', '/me', { cookie: again })).status, 401);

    // No answer carried a token or link meant for something else, and the log carried none.
    const log = f.lines.join('\n');
    for (const secret of [invite.token, reset.token, s.siteToken, cookie.split('=')[1], again.split('=')[1]]) assert.ok(!log.includes(secret), 'a secret in the log');
    for (const a of [info, set, signedIn, tickets, board, filed, comment, thread, forgot, out]) {
      for (const secret of [invite.token, reset.token, s.siteToken]) assert.ok(!a.text.includes(secret), 'a token in an answer');
    }
  } finally { await s.close(); await f.cleanup(); }
});

test('GET /projects/:slug/board keeps the shape outside sites read: the eight columns in queue order, each a status name and its tickets with these fields', async () => {
  const f = await fixture();
  try {
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'One', status: 'queued', priority: 'high', tags: ['x'] });
    const r = await f.call('GET', '/projects/alpha/board', { token: f.humanToken });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body), ['project', 'projectName', 'hangupsCheckedAt', 'columns', 'operator', 'topics', 'tags', 'classes']);
    assert.deepEqual(r.body.topics, [], "SP-247: the project's topics to pick from");
    assert.deepEqual(r.body.tags, ['x'], "SP-309: the project's tags, saved or in use, to pick from");
    assert.deepEqual([r.body.project, r.body.projectName], ['alpha', 'Alpha']);
    assert.deepEqual(r.body.operator, { id: f.human.id, name: 'Operator' }, 'SP-244: the one person a ticket may be assigned to');
    assert.deepEqual(r.body.columns.map((c) => c.status), [...loopStatuses.STAGE_ORDER]);
    assert.deepEqual(r.body.columns.map((c) => c.status), ['Requested', 'Rework', 'Queued', 'Building', 'In review', 'Needs your input', 'Ready to launch', 'Live']);
    for (const c of r.body.columns) {
      assert.deepEqual(Object.keys(c), ['status', 'tickets']);
      assert.ok(Array.isArray(c.tickets));
    }
    const [ticket] = r.body.columns.find((c) => c.status === 'Queued').tickets;
    assert.deepEqual(Object.keys(ticket), ['id', 'hangup', 'name', 'priority', 'tags', 'assignee', 'updatedAt', 'pullRequest', 'answerIn', 'mergeStands', 'waiting', 'version', 'assigneeId', 'topics', 'type', 'startedBy', 'outcome']);
    assert.equal(ticket.assigneeId, null, 'SP-244: the assignee by id, beside its name');
    assert.deepEqual(ticket.topics, [], "SP-247: the ticket's topics");
    assert.equal(ticket.version, f.store.getTicket('AL-1').version, 'the version the list saves with is the stored one');
    assert.deepEqual([ticket.id, ticket.name, ticket.priority, ticket.tags, ticket.assignee, ticket.pullRequest], ['AL-1', 'One', 'high', ['x'], null, null]);
    assert.equal(typeof ticket.updatedAt, 'string');
    // docs/OUTSIDE_SITE_API.md lists it among the calls outside sites read.
    const doc = readFileSync(new URL('../docs/OUTSIDE_SITE_API.md', import.meta.url), 'utf8');
    assert.match(doc, /GET \/projects\/:slug\/board/);
  } finally { await f.cleanup(); }
});

/**
 * A tracker home for the setup calls: a settings file copied from this
 * repository's own, with its logDir moved into a scratch folder, and a
 * server started with it. Answers `{ ...fixture, setup, onboard, at }`.
 */
async function setupFixture() {
  const f = await fixture();
  const home = join(f.dir, 'home');
  const logDir = join(f.dir, 'logs');
  mkdirSync(home);
  const repoSettings = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8'));
  writeFileSync(join(home, 'spirality.project.json'), JSON.stringify({ ...repoSettings, logDir }));
  const { setup, why } = setupSettingsOf({ db: f.path, folder: home });
  assert.ok(setup, why);
  const server = await startServer({ store: f.store, port: 0, log: (line) => f.lines.push(line), setup });
  const at = `http://127.0.0.1:${server.address().port}`;
  const close = f.cleanup;
  return {
    ...f, setup, home, onboard: join(logDir, 'onboard'), at,
    cleanup: async () => { await new Promise((r) => server.close(r)); await close(); },
  };
}

const GOOD_ANSWERS = Object.freeze({
  projectName: 'Press Play',
  githubRepo: 'example-owner/press-play',
  trackerPrefix: '',
  mergePhrases: '',
  autoMergeLanes: 'none',
  extraGovernancePaths: 'docs/RULES.md, ops/',
  description: 'A test project. It plays things.',
});

/** A state file as the wizard leaves it: every step pending except those given. */
function writeState(dir, slug, { outcomes = {}, stop = null, finished = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const state = {
    project: slug,
    updatedAt: '2026-11-05T08:15:00.000Z',
    steps: STEPS.map((step) => ({ step, outcome: outcomes[step] ?? 'pending', at: outcomes[step] ? '2026-11-05T07:20:00.000Z' : null, why: null })),
    stop,
    finished,
  };
  writeFileSync(join(dir, `${slug}.state.json`), JSON.stringify(state));
  return state;
}

test('GET /setup/fields answers the wizard\'s own questions, with the tracker home\'s defaults, to a person', async () => {
  const f = await setupFixture();
  try {
    const r = await f.call('GET', '/setup/fields', { token: f.humanToken, at: f.at });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.fields.map((x) => x.key), DANE_FIELDS.map((x) => x.key));
    const byKey = Object.fromEntries(r.body.fields.map((x) => [x.key, x]));
    assert.equal(byKey.projectName.required, true);
    assert.equal(byKey.projectName.default, null);
    assert.equal(byKey.projectName.question, DANE_FIELDS[0].question);
    assert.equal(byKey.mergePhrases.default, f.setup.homeConfig.mergePhrases.join(', '));
    assert.equal(byKey.mergePhrases.list, true);
    assert.equal(byKey.autoMergeLanes.default, 'none');
    assert.equal(byKey.trackerPrefix.default, null, 'no project named: no slug to make a prefix from');
    const named = await f.call('GET', '/setup/fields?project=press-play', { token: f.humanToken, at: f.at });
    assert.equal(named.body.fields.find((x) => x.key === 'trackerPrefix').default, 'PR');
    // ?product= is the address's old name (SP-156): a page opened before the rename still gets its defaults.
    const old = await f.call('GET', '/setup/fields?product=press-play', { token: f.humanToken, at: f.at });
    assert.equal(old.body.fields.find((x) => x.key === 'trackerPrefix').default, 'PR');
  } finally { await f.cleanup(); }
});

test('every setup call is a person\'s only: a machine gets 403 and nothing is written', async () => {
  const f = await setupFixture();
  try {
    for (const [method, path, body] of [['GET', '/setup'], ['GET', '/setup/fields'], ['GET', '/setup/press-play'], ['PUT', '/setup/press-play', GOOD_ANSWERS]]) {
      const r = await f.call(method, path, { token: f.machineToken, at: f.at, body });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.equal(r.body.error, 'people-only');
    }
    assert.equal(existsSync(f.onboard), false, 'nothing written');
    assert.equal((await f.call('GET', '/setup', { token: null, at: f.at })).status, 401);
  } finally { await f.cleanup(); }
});

/** Put an empty file where the wizard would be in the scratch tracker home, so the missing-wizard check passes. */
function stubWizard(f) {
  mkdirSync(join(f.home, 'scripts', 'onboard'), { recursive: true });
  writeFileSync(join(f.home, 'scripts', 'onboard', 'onboard.mjs'), '');
}

/** A stand-in for the wizard's spawn: records each call and answers a fake child. Never runs anything. */
function fakeSpawn(calls, pid = 424242) {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { pid, on() {}, unref() {} };
  };
}

test('a delegate allowed setup saves answers and starts the run, recorded under its own name; one without it, a loop and a non-admin are refused and nothing starts', async () => {
  const f = await setupFixture();
  try {
    stubWizard(f);
    const calls = [];
    let running = false;
    f.setup.spawn = fakeSpawn(calls);
    f.setup.alive = () => running;
    const { token } = makeDelegate(f, ['read', 'setup']);
    const bare = makeDelegate(f, ['read']);
    const ok = await f.call('PUT', '/setup/press-play', { token, at: f.at, body: GOOD_ANSWERS });
    assert.equal(ok.status, 200);
    const started = await f.call('POST', '/setup/press-play/start', { token, at: f.at, body: {} });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    assert.match(started.body.page, /\/setup\/press-play$/);
    assert.equal(started.body.run.by, 'Phoebe');
    assert.equal(started.body.run.actsFor, f.human.id);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args.slice(-3), ['--project', 'press-play', '--no-prompt']);
    assert.equal(calls[0].opts.stdio[0], 'ignore', 'the run never waits on a Terminal');
    assert.equal(typeof calls[0].opts.stdio[1], 'number', 'its output goes to the run log');
    assert.match(f.lines.join('\n'), new RegExp(`setup started for press-play by Phoebe actor=\\d+ acting for actor ${f.human.id}`));
    // a second start while it runs is refused by name
    running = true;
    const twice = await f.call('POST', '/setup/press-play/start', { token, at: f.at, body: {} });
    assert.equal(twice.status, 409);
    assert.equal(twice.body.error, 'already-running');
    assert.match(twice.body.message, /press-play/);
    assert.equal(calls.length, 1);
    // after it stopped, a start goes on
    running = false;
    assert.equal((await f.call('POST', '/setup/press-play/start', { token, at: f.at, body: {} })).status, 202);
    assert.equal(calls.length, 2);
    // refusals
    const refused = [
      [bare.token, 'delegate-not-allowed'],
      [f.machineToken, 'people-only'],
    ];
    for (const [t, code] of refused) {
      const r = await f.call('POST', '/setup/press-play/start', { token: t, at: f.at, body: {} });
      assert.equal(r.status, 403);
      assert.equal(r.body.error, code);
    }
    const editor = f.store.createActor({ kind: 'human', name: 'Eddie' });
    const other = f.store.createActor({ kind: 'machine', name: 'Other bot', actsFor: editor.id, allowed: ['setup'] });
    const otherToken = f.store.issueToken(other.id);
    const notAdmin = await f.call('POST', '/setup/press-play/start', { token: otherToken, at: f.at, body: {} });
    assert.equal(notAdmin.status, 403);
    assert.equal(notAdmin.body.error, 'admin-only');
    assert.equal(calls.length, 2, 'no refused call started anything');
  } finally { await f.cleanup(); }
});

test('POST /setup/:slug/start refuses a bad slug, a reserved word and a project with no answers before anything runs, and answers a spawn failure with the failure', async () => {
  const f = await setupFixture();
  try {
    stubWizard(f);
    const calls = [];
    f.setup.spawn = fakeSpawn(calls);
    for (const slug of ['Bad%20Slug', 'a;rm%20-rf', 'fields', 'new']) {
      const r = await f.call('POST', `/setup/${slug}/start`, { token: f.humanToken, at: f.at, body: {} });
      assert.equal(r.status, 400, slug);
      assert.equal(r.body.error, 'bad-slug');
    }
    const none = await f.call('POST', '/setup/press-play/start', { token: f.humanToken, at: f.at, body: {} });
    assert.equal(none.status, 409);
    assert.equal(none.body.error, 'no-answers');
    assert.equal(calls.length, 0);
    await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: GOOD_ANSWERS });
    f.setup.spawn = () => ({ pid: undefined, on() {}, unref() {} });
    const failed = await f.call('POST', '/setup/press-play/start', { token: f.humanToken, at: f.at, body: {} });
    assert.equal(failed.status, 500);
    assert.equal(failed.body.error, 'not-started');
    assert.equal(existsSync(join(f.onboard, 'press-play.run.json')), false, 'no record of a run that did not start');
    f.setup.spawn = () => { throw Object.assign(new Error('boom'), { code: 'ENOENT' }); };
    assert.equal((await f.call('POST', '/setup/press-play/start', { token: f.humanToken, at: f.at, body: {} })).status, 500);
    rmSync(join(f.home, 'scripts'), { recursive: true });
    const missing = await f.call('POST', '/setup/press-play/start', { token: f.humanToken, at: f.at, body: {} });
    assert.equal(missing.status, 500);
    assert.equal(missing.body.error, 'wizard-missing');
  } finally { await f.cleanup(); }
});

test('a server started without a usable tracker home answers the setup calls 503 and reads nothing', async () => {
  const f = await fixture();
  try {
    const r = await f.call('GET', '/setup/fields', { token: f.humanToken });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'no-setup');
    const bad = join(f.dir, 'guest');
    mkdirSync(bad);
    const { trackerPort, ...guest } = JSON.parse(readFileSync(new URL('../spirality.project.json', import.meta.url), 'utf8'));
    assert.ok(trackerPort);
    writeFileSync(join(bad, 'spirality.project.json'), JSON.stringify(guest));
    const off = setupSettingsOf({ db: f.path, folder: bad });
    assert.equal(off.setup, null);
    assert.match(off.why, /trackerPort/);
  } finally { await f.cleanup(); }
});

test('PUT /setup/:slug writes the answers file, checked by the wizard\'s checker and read back; GET answers it with the command to paste', async () => {
  const f = await setupFixture();
  try {
    const put = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: GOOD_ANSWERS });
    assert.equal(put.status, 200, put.text);
    const file = join(f.onboard, 'press-play.answers.json');
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk, {
      projectSlug: 'press-play',
      projectName: 'Press Play',
      githubRepo: 'example-owner/press-play',
      trackerPrefix: null,
      mergePhrases: null,
      autoMergeLanes: [],
      extraGovernancePaths: ['docs/RULES.md', 'ops/'],
      description: 'A test project. It plays things.',
    });
    assert.deepEqual(put.body.answers, onDisk, 'answered as read back');
    assert.equal(put.body.resolved.trackerPrefix, 'PR');
    assert.deepEqual(put.body.resolved.mergePhrases, f.setup.homeConfig.mergePhrases);
    assert.equal(put.body.state, null);
    assert.equal(put.body.locked, false);
    const get = await f.call('GET', '/setup/press-play', { token: f.humanToken, at: f.at });
    assert.equal(get.status, 200);
    assert.deepEqual(get.body.answers, onDisk);
    assert.equal(get.body.commands.start, `cd ${f.home} && TRACKER_DB=${f.path} npm run onboard -- --project press-play --no-prompt`);
    assert.equal(get.body.commands.resume, get.body.commands.start);
    // A second save changes one field and keeps the rest.
    const again = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { trackerPrefix: 'PP' } });
    assert.equal(again.status, 200, again.text);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).trackerPrefix, 'PP');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).projectName, 'Press Play');
    assert.equal(existsSync(`${file}.${process.pid}.tmp`), false, 'no file left beside it');
  } finally { await f.cleanup(); }
});

test('PUT /setup/:slug refuses a bad answer (400 naming it), an unknown field, a bad slug, and a setup past its sign-ins (409), writing nothing', async () => {
  const f = await setupFixture();
  try {
    const file = join(f.onboard, 'press-play.answers.json');
    const bad = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { ...GOOD_ANSWERS, githubRepo: 'not a repo' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.field, 'githubRepo');
    assert.match(bad.body.message, /githubRepo/);
    const missing = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { projectName: 'Press Play' } });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.field, 'description');
    const unknown = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { ...GOOD_ANSWERS, checkoutDir: '/tmp/x' } });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.message, /checkoutDir/);
    const wrongShape = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { ...GOOD_ANSWERS, projectName: 7 } });
    assert.equal(wrongShape.status, 400);
    assert.equal((await f.call('PUT', '/setup/Press%20Play', { token: f.humanToken, at: f.at, body: GOOD_ANSWERS })).status, 400);
    const own = await f.call('PUT', `/setup/${f.setup.homeConfig.projectSlug}`, { token: f.humanToken, at: f.at, body: GOOD_ANSWERS });
    assert.equal(own.status, 400, 'the tracker home\'s own slug is not a new project');
    assert.equal(existsSync(file), false, 'nothing written');

    assert.equal((await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: GOOD_ANSWERS })).status, 200);
    const before = readFileSync(file, 'utf8');
    writeState(f.onboard, 'press-play', { outcomes: { answers: 'done', look: 'done', clone: 'skip', settings: 'done', signins: 'done' } });
    const late = await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { trackerPrefix: 'PP' } });
    assert.equal(late.status, 409);
    assert.equal(late.body.error, 'setup-under-way');
    assert.equal(readFileSync(file, 'utf8'), before, 'nothing written');
    writeState(f.onboard, 'press-play', { outcomes: { answers: 'done', signins: 'skip' } });
    assert.equal((await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { trackerPrefix: 'PP' } })).status, 409, 'skip: the sign-ins were already there');
    writeState(f.onboard, 'press-play', { outcomes: { answers: 'done', signins: 'stopped' } });
    assert.equal((await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: { trackerPrefix: 'PP' } })).status, 200, 'stopped at the sign-ins: not made yet');
  } finally { await f.cleanup(); }
});

test('GET /setup/:slug and GET /setup read the state file: none yet, stopped at a paste, and finished', async () => {
  const f = await setupFixture();
  try {
    const none = await f.call('GET', '/setup/press-play', { token: f.humanToken, at: f.at });
    assert.equal(none.status, 200);
    assert.equal(none.body.answers, null);
    assert.equal(none.body.state, null);
    assert.equal(none.body.step, null);
    assert.equal(none.body.finished, false);
    assert.deepEqual((await f.call('GET', '/setup', { token: f.humanToken, at: f.at })).body, { setups: [] });

    assert.equal((await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: GOOD_ANSWERS })).status, 200);
    const listed = await f.call('GET', '/setup', { token: f.humanToken, at: f.at });
    assert.deepEqual(listed.body.setups, [{ project: 'press-play', step: null, finished: false, started: false, stateError: null }]);

    const stop = { step: 'signins', kind: 'paste', why: 'the sign-ins are not made yet', commands: ['cd /x', 'npm run tracker:signins -- create'], link: null };
    writeState(f.onboard, 'press-play', { outcomes: { answers: 'done', look: 'done', clone: 'skip', settings: 'done', signins: 'stopped' }, stop });
    const stopped = await f.call('GET', '/setup/press-play', { token: f.humanToken, at: f.at });
    assert.equal(stopped.body.step, 'signins');
    assert.deepEqual(stopped.body.state.stop, stop);
    assert.equal(stopped.body.finished, false);
    assert.equal(stopped.body.locked, false);
    assert.deepEqual((await f.call('GET', '/setup', { token: f.humanToken, at: f.at })).body.setups,
      [{ project: 'press-play', step: 'signins', finished: false, started: true, stateError: null }]);

    writeState(f.onboard, 'press-play', { outcomes: Object.fromEntries(STEPS.map((s) => [s, 'done'])), finished: true });
    const done = await f.call('GET', '/setup/press-play', { token: f.humanToken, at: f.at });
    assert.equal(done.body.finished, true);
    assert.equal(done.body.step, null);
    assert.equal(done.body.locked, true);
    assert.deepEqual((await f.call('GET', '/setup', { token: f.humanToken, at: f.at })).body.setups,
      [{ project: 'press-play', step: null, finished: true, started: true, stateError: null }]);

    writeFileSync(join(f.onboard, 'press-play.state.json'), '{ not json');
    const broken = await f.call('GET', '/setup/press-play', { token: f.humanToken, at: f.at });
    assert.equal(broken.status, 200);
    assert.equal(broken.body.state, null);
    assert.match(broken.body.stateError, /not valid JSON/);
    assert.equal((await f.call('PUT', '/setup/press-play', { token: f.humanToken, at: f.at, body: GOOD_ANSWERS })).status, 409, 'cannot tell how far it is: nothing written');
  } finally { await f.cleanup(); }
});

// ── Attachments (SP-140) ─────────────────────────────────────────────────────

/** Upload `bytes` to a ticket as the page does; answers `{ status, body }`. */
async function upload(at, ticket, bytes, { name = 'shot.png', type = 'image/png', headers = {} } = {}) {
  const res = await fetch(`${at}/tickets/${ticket}/attachments`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type, ...headers },
    body: bytes,
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) };
}

test('a project\'s files are listed in one call, newest first, with each task\'s name, and never the bytes (SP-171)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'With a file', status: 'requested' });
    const empty = await f.call('GET', '/projects/alpha/attachments');
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.body, { project: 'alpha', attachments: [] });
    const base = await f.serve();
    const made = await upload(base, t.id, Buffer.from('hello'), { name: 'notes.txt', type: 'text/plain', headers: { authorization: `Bearer ${f.humanToken}` } });
    assert.equal(made.status, 201);
    const list = await f.call('GET', '/projects/alpha/attachments');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.attachments.map((a) => [a.id, a.name, a.ticket, a.ticketName, a.size]), [[made.body.id, 'notes.txt', t.id, 'With a file', 5]]);
    assert.equal(list.body.attachments[0].addedByName, f.human.name);
    assert.equal(list.text.includes('hello'), false, 'never the bytes');
    assert.equal((await f.call('GET', '/projects/nope/attachments')).status, 404);
    assert.equal((await f.call('GET', '/projects/alpha/attachments', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('GET /commands lists the checkout\'s commands and loop skills, signed in only, reading nothing outside the two folders (SP-179)', async () => {
  const f = await fixture();
  const root = join(f.dir, 'checkout');
  const put = (folder, name, text) => {
    mkdirSync(join(root, folder, name), { recursive: true });
    writeFileSync(join(root, folder, name, 'SKILL.md'), text);
  };
  put('commands', 'why-stuck', '---\nname: why-stuck\ndescription: Find out why a ticket is stuck.\n---\n\n# Why stuck\n');
  put('.claude/skills', 'loop-review', '---\nname: loop-review\ndescription: Review the next pull request.\n---\n\n# Loop: Review\n');
  writeFileSync(join(f.dir, 'outside.md'), '---\nname: outside\ndescription: OUTSIDE-TEXT\n---\n');
  mkdirSync(join(root, 'commands', 'linked'));
  symlinkSync(join(f.dir, 'outside.md'), join(root, 'commands', 'linked', 'SKILL.md'));
  try {
    const server = await startServer({ store: f.store, port: 0, log: () => {}, commandsRoot: root });
    const at = `http://127.0.0.1:${server.address().port}`;
    try {
      const r = await f.call('GET', '/commands', { token: f.humanToken, at });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.body.commands.map((c) => [c.name, c.source, c.description]), [
        ['why-stuck', 'Your command', 'Find out why a ticket is stuck.'],
        ['loop-review', 'Loop skill', 'Review the next pull request.'],
      ]);
      assert.equal(r.body.commands[1].steps, '# Loop: Review\n');
      assert.equal(r.text.includes('OUTSIDE-TEXT'), false, 'a linked file is never read');
      assert.equal((await f.call('GET', '/commands', { token: null, at })).status, 401);
    } finally { await new Promise((done) => server.close(done)); }
    // With no root given, the tracker lists its own checkout's loop skills.
    const own = await f.call('GET', '/commands', { token: f.humanToken });
    assert.ok(['loop-build', 'loop-intake', 'loop-review', 'loop-spec'].every((n) => own.body.commands.some((c) => c.name === n && c.source === 'Loop skill')));
  } finally { await f.cleanup(); }
});

test('a file on a ticket is renamed and removed by its own calls, each in the ticket\'s history with who did it (SP-177)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'With a file', status: 'requested' });
    const base = await f.serve();
    const made = (await upload(base, t.id, Buffer.from('hello'), { name: 'notes.txt', type: 'text/plain', headers: { authorization: `Bearer ${f.humanToken}` } })).body;
    const path = `/tickets/${t.id}/attachments/${made.id}`;
    const h = (method, at, opts = {}) => f.call(method, at, { token: f.humanToken, ...opts });

    const renamed = await h('PATCH', path, { body: { name: 'Plan.txt' } });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.body.name, 'Plan.txt');
    assert.equal(renamed.body.changed, true);
    assert.deepEqual((await h('GET', `/tickets/${t.id}/thread`)).body.attachments.map((a) => a.name), ['Plan.txt'], 'the ticket page shows the new name');
    assert.deepEqual((await h('GET', '/projects/alpha/attachments')).body.attachments.map((a) => a.name), ['Plan.txt'], 'and so does the Docs table');

    // An empty name, a missing one or another field is refused and nothing changes.
    for (const body of [{ name: '' }, { name: '   ' }, {}, { name: 7 }, { name: 'x.txt', size: 1 }]) {
      const r = await h('PATCH', path, { body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
    assert.equal((await h('PATCH', path, { body: { name: '..' } })).status, 400, 'the upload\'s name rules');
    assert.equal((await h('PATCH', `/tickets/${t.id}/attachments/999`, { body: { name: 'x.txt' } })).status, 404);
    assert.equal((await h('PATCH', `/tickets/${t.id}/attachments/x`, { body: { name: 'x.txt' } })).status, 404);
    assert.equal((await h('PATCH', path, { token: null, body: { name: 'x.txt' } })).status, 401);
    assert.deepEqual(f.store.listAttachments(t.id).map((a) => a.name), ['Plan.txt']);

    assert.equal((await h('DELETE', path, { token: null })).status, 401);
    assert.equal(f.store.listAttachments(t.id).length, 1);
    const gone = await h('DELETE', path);
    assert.equal(gone.status, 200, gone.text);
    assert.deepEqual(gone.body, { removed: made.id, ticket: t.id, name: 'Plan.txt' });
    assert.deepEqual((await h('GET', `/tickets/${t.id}/thread`)).body.attachments, []);
    assert.deepEqual((await h('GET', '/projects/alpha/attachments')).body.attachments, []);
    assert.equal((await h('GET', path)).status, 404, 'the download is gone too');
    assert.equal((await h('DELETE', path)).status, 404, 'removing it twice is a 404');

    const history = (await h('GET', `/tickets/${t.id}/events`)).body.events.filter((e) => e.field === 'attachment');
    assert.deepEqual(history.map((e) => [e.actor, e.from, e.to]), [[f.human.id, 'notes.txt', 'Plan.txt'], [f.human.id, 'Plan.txt', null]]);
  } finally { await f.cleanup(); }
});

test('a file posted to a ticket comes back byte for byte, listed with its name and size, and always as a download', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'With a file', status: 'requested' });
    const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256));
    const base = await f.serve();
    const made = await upload(base, t.id, bytes, { name: 'Screen shot é.png', headers: { authorization: `Bearer ${f.humanToken}` } });
    assert.equal(made.status, 201);
    assert.equal(made.body.name, 'Screen shot é.png');
    assert.equal(made.body.size, bytes.length);
    assert.equal(made.body.type, 'image/png');
    assert.equal(made.body.addedBy, f.human.id);
    assert.equal('bytes' in made.body, false, 'the answer never carries the file');

    const list = await f.call('GET', `/tickets/${t.id}/attachments`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.attachments.map((a) => [a.name, a.size]), [['Screen shot é.png', bytes.length]]);
    const thread = await f.call('GET', `/tickets/${t.id}/thread`);
    assert.deepEqual(thread.body.attachments, list.body.attachments, 'the ticket page reads the same list');

    const res = await fetch(`${base}/tickets/${t.id}/attachments/${made.body.id}`, { headers: { authorization: `Bearer ${f.machineToken}` } });
    assert.equal(res.status, 200);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes), 'byte for byte');
    assert.equal(res.headers.get('content-disposition'), "attachment; filename=\"Screen shot _.png\"; filename*=UTF-8''Screen%20shot%20%C3%A9.png");
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    assert.equal(res.headers.get('content-type'), 'image/png');

    assert.equal((await f.call('GET', `/tickets/${t.id}/attachments/999`)).status, 404);
    assert.equal((await f.call('GET', `/tickets/${t.id}/attachments/x`)).status, 404);
    assert.equal((await f.call('GET', '/tickets/AL-99/attachments')).status, 404);
  } finally { await f.cleanup(); }
});

test('an 11 MB file is refused with 413 and a plain sentence, and nothing is stored', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'Too big', status: 'requested' });
    const base = await f.serve();
    const auth = { authorization: `Bearer ${f.humanToken}` };
    const r = await upload(base, t.id, Buffer.alloc(11 * 1024 * 1024, 7), { headers: auth });
    assert.equal(r.status, 413);
    assert.equal(r.body.error, 'too-large');
    assert.equal(r.body.message, 'That file is over 10 MB. Attach a smaller one; nothing was saved.');
    assert.deepEqual(f.store.listAttachments(t.id), []);
    // A file of exactly 10 MB still goes in.
    assert.equal((await upload(base, t.id, Buffer.alloc(10 * 1024 * 1024, 1), { headers: auth })).status, 201);
  } finally { await f.cleanup(); }
});

test('signed out, every attachment route answers 401 and nothing is stored', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'Locked', status: 'requested' });
    const a = f.store.addAttachment({ ticket: t.id, name: 'a.txt', type: 'text/plain', bytes: Buffer.from('hello'), actor: f.human.id });
    const base = await f.serve();
    for (const authorization of [undefined, 'Bearer wrong']) {
      const headers = authorization ? { authorization } : {};
      assert.equal((await upload(base, t.id, Buffer.from('x'), { headers })).status, 401);
      assert.equal((await fetch(`${base}/tickets/${t.id}/attachments`, { headers })).status, 401);
      const dl = await fetch(`${base}/tickets/${t.id}/attachments/${a.id}`, { headers });
      assert.equal(dl.status, 401);
      assert.doesNotMatch(await dl.text(), /hello/);
    }
    assert.equal(f.store.listAttachments(t.id).length, 1);
  } finally { await f.cleanup(); }
});

test('the page uploads with its session cookie as the file itself; a cookie upload that is not octet-stream, or names no file, is refused', async () => {
  const f = await fixture();
  try {
    const s = await signInServer(f);
    try {
      const cookie = cookieOf((await s.signIn({ email: s.email, password: s.password })).cookie);
      const t = f.store.fileTicket({ project: 'alpha', actor: f.human.id, name: 'From the page', status: 'requested' });
      const ok = await upload(s.base, t.id, Buffer.from('notes'), { name: 'notes.txt', type: 'text/plain', headers: { cookie } });
      assert.equal(ok.status, 201);
      assert.equal(ok.body.addedBy, f.human.id);
      // A form on another site can send text/plain, multipart or urlencoded, never octet-stream.
      for (const type of ['text/plain', 'multipart/form-data; boundary=x', 'application/x-www-form-urlencoded']) {
        const r = await s.ask('POST', `/tickets/${t.id}/attachments`, { headers: { cookie, 'content-type': type, 'x-file-name': 'x.txt' }, body: 'x' });
        assert.equal(r.status, 415);
      }
      assert.equal((await upload(s.base, t.id, Buffer.from('x'), { name: '', headers: { cookie } })).status, 400);
      const empty = await upload(s.base, t.id, Buffer.alloc(0), { headers: { cookie } });
      assert.equal(empty.status, 400);
      assert.equal(empty.body.error, 'empty-file');
      assert.deepEqual(f.store.listAttachments(t.id).map((a) => a.name), ['notes.txt']);
    } finally { await s.close(); }
  } finally { await f.cleanup(); }
});

// ── Context documents (SP-176) ──────────────────────────────────────────────

/** Upload `bytes` to a project's context documents as the page does; answers `{ status, body }`. */
async function uploadDoc(at, project, bytes, { name = 'brief.pdf', type = 'application/pdf', headers = {} } = {}) {
  const res = await fetch(`${at}/projects/${project}/docs`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type, ...headers },
    body: bytes,
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) };
}

test('a project\'s context document is uploaded as the file itself, listed for that project only, downloaded byte for byte as a file to save, and removed', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const base = await f.serve();
    const auth = { authorization: `Bearer ${f.humanToken}` };
    assert.deepEqual((await f.call('GET', '/projects/alpha/docs')).body, { project: 'alpha', docs: [] });
    const bytes = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 17) % 256));
    const made = await uploadDoc(base, 'alpha', bytes, { name: 'Brief é.pdf', headers: auth });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.name, 'Brief é.pdf');
    assert.equal(made.body.size, bytes.length);
    assert.equal(made.body.project, 'alpha');
    assert.equal(made.body.addedBy, f.human.id);
    assert.equal(made.body.addedByName, 'Operator');
    assert.equal('bytes' in made.body, false, 'the answer never carries the file');

    const list = await f.call('GET', '/projects/alpha/docs');
    assert.deepEqual(list.body.docs.map((d) => [d.id, d.name, d.size, d.type, d.addedByName]), [[made.body.id, 'Brief é.pdf', bytes.length, 'application/pdf', 'Operator']]);
    assert.deepEqual((await f.call('GET', '/projects/beta/docs')).body.docs, [], 'another project has its own list');

    const res = await fetch(`${base}/projects/alpha/docs/${made.body.id}`, { headers: auth });
    assert.equal(res.status, 200);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes), 'byte for byte');
    assert.equal(res.headers.get('content-disposition'), "attachment; filename=\"Brief _.pdf\"; filename*=UTF-8''Brief%20%C3%A9.pdf");
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /sandbox/);
    assert.equal((await f.call('GET', `/projects/beta/docs/${made.body.id}`)).status, 404, 'another project never reaches it');
    assert.equal((await f.call('GET', '/projects/alpha/docs/999')).status, 404);
    assert.equal((await f.call('GET', '/projects/alpha/docs/x')).status, 404);

    // A project holding a document is not deleted.
    const beta = await uploadDoc(base, 'beta', Buffer.from('b'), { name: 'b.txt', headers: auth });
    const del = await f.call('DELETE', '/projects/beta', { token: f.humanToken });
    assert.equal(del.status, 409, del.text);
    assert.equal(del.body.error, 'has-docs');
    assert.equal(del.body.docs, 1);

    assert.equal((await f.call('DELETE', `/projects/beta/docs/${made.body.id}`, { token: f.humanToken })).status, 404, 'removing through another project is refused');
    assert.equal((await f.call('DELETE', '/projects/alpha/docs/x', { token: f.humanToken })).status, 404);
    const removed = await f.call('DELETE', `/projects/alpha/docs/${made.body.id}`, { token: f.humanToken });
    assert.equal(removed.status, 200, removed.text);
    assert.deepEqual(removed.body, { removed: made.body.id, name: 'Brief é.pdf', project: 'alpha' });
    assert.deepEqual(f.store.listProjectDocs('alpha'), []);
    assert.equal((await f.call('DELETE', `/projects/alpha/docs/${made.body.id}`, { token: f.humanToken })).status, 404, 'a second removal finds nothing');
    assert.equal(f.store.listProjectDocs('beta')[0].id, beta.body.id, 'the other project keeps its own');
    assert.ok(f.lines.some((l) => /added context document Brief é\.pdf \(70000 bytes\) to alpha actor=1/.test(l)));
    assert.ok(f.lines.some((l) => new RegExp(`removed context document ${made.body.id} \\(Brief é\\.pdf\\) from alpha actor=1`).test(l)));
  } finally { await f.cleanup(); }
});

test('a context document over 10 MB is refused with 413 and a plain sentence; an empty or nameless one with 400; nothing is stored', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    const auth = { authorization: `Bearer ${f.humanToken}` };
    const big = await uploadDoc(base, 'alpha', Buffer.alloc(11 * 1024 * 1024, 7), { headers: auth });
    assert.equal(big.status, 413);
    assert.equal(big.body.error, 'too-large');
    assert.equal(big.body.message, 'That file is over 10 MB. Attach a smaller one; nothing was saved.');
    const empty = await uploadDoc(base, 'alpha', Buffer.alloc(0), { headers: auth });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error, 'empty-file');
    assert.equal((await uploadDoc(base, 'alpha', Buffer.from('x'), { name: '', headers: auth })).status, 400);
    assert.deepEqual(f.store.listProjectDocs('alpha'), []);
    assert.equal((await uploadDoc(base, 'alpha', Buffer.alloc(10 * 1024 * 1024, 1), { headers: auth })).status, 201, 'exactly 10 MB still goes in');
  } finally { await f.cleanup(); }
});

test('someone who is not on the project gets 404 from every context document call, the same as a project that does not exist; signed out is 401; nothing changes', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    const d = f.store.addProjectDoc({ project: 'alpha', name: 'secret.txt', type: 'text/plain', bytes: Buffer.from('hidden words'), actor: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    const calls = [
      (p, h) => fetch(`${base}/projects/${p}/docs`, { headers: h }),
      (p, h) => fetch(`${base}/projects/${p}/docs/${d.id}`, { headers: h }),
      (p, h) => fetch(`${base}/projects/${p}/docs/${d.id}`, { method: 'DELETE', headers: h }),
      (p, h) => fetch(`${base}/projects/${p}/docs`, { method: 'POST', headers: { ...h, 'content-type': 'application/octet-stream', 'x-file-name': 'x.txt' }, body: 'x' }),
    ];
    for (const [i, call] of calls.entries()) {
      const r = await call('alpha', { authorization: `Bearer ${vt}` });
      const text = await r.text();
      assert.equal(r.status, 404, `call ${i}: ${text}`);
      assert.equal(JSON.parse(text).yourProjectsOnly, true);
      assert.ok(!text.includes('secret') && !text.includes('hidden'), `call ${i} gives nothing away`);
      const missing = await call('nope', { authorization: `Bearer ${vt}` });
      assert.equal(missing.status, 404);
      assert.equal((await missing.text()).replace('nope', 'alpha'), text, `call ${i}: the same answer as a project that does not exist`);
      assert.equal((await call('alpha', {})).status, 401, `call ${i} signed out`);
    }
    assert.deepEqual(f.store.listProjectDocs('alpha').map((x) => x.name), ['secret.txt'], 'nothing was added or removed');
    // Made a member, the same person reaches them.
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    assert.equal((await fetch(`${base}/projects/alpha/docs`, { headers: { authorization: `Bearer ${vt}` } })).status, 200);
  } finally { await f.cleanup(); }
});

test('the page uploads and removes context documents with its session cookie; a cookie upload that is not octet-stream, or a removal that is not JSON, is refused', async () => {
  const f = await fixture();
  try {
    const s = await signInServer(f);
    try {
      const cookie = cookieOf((await s.signIn({ email: s.email, password: s.password })).cookie);
      const ok = await uploadDoc(s.base, 'alpha', Buffer.from('notes'), { name: 'notes.txt', type: 'text/plain', headers: { cookie } });
      assert.equal(ok.status, 201);
      assert.equal(ok.body.addedBy, f.human.id);
      for (const type of ['text/plain', 'multipart/form-data; boundary=x', 'application/x-www-form-urlencoded']) {
        const r = await s.ask('POST', '/projects/alpha/docs', { headers: { cookie, 'content-type': type, 'x-file-name': 'x.txt' }, body: 'x' });
        assert.equal(r.status, 415, type);
      }
      const bare = await s.ask('DELETE', `/projects/alpha/docs/${ok.body.id}`, { headers: { cookie } });
      assert.equal(bare.status, 415, 'a cookie removal must say it is JSON, which another site\'s form cannot');
      assert.equal(f.store.listProjectDocs('alpha').length, 1);
      const gone = await s.ask('DELETE', `/projects/alpha/docs/${ok.body.id}`, { headers: { cookie, ...s.json }, body: {} });
      assert.equal(gone.status, 200, gone.text);
      assert.deepEqual(f.store.listProjectDocs('alpha'), []);
    } finally { await s.close(); }
  } finally { await f.cleanup(); }
});

test('GET /bus counts the posts on each Team chat ticket the caller has not seen; POST /tickets/:id/seen marks them (SP-163)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'sc-bus', name: 'StarCaster Bus', prefix: 'SB', operator: f.human.id });
    const chat = f.store.fileTicket({ project: 'sc-bus', actor: f.machine.id, name: 'Team chat', status: 'live' });
    const other = f.store.fileTicket({ project: 'sc-bus', actor: f.machine.id, name: 'A steward question', status: 'queued' });
    const as = { token: f.humanToken };
    assert.deepEqual((await f.call('GET', '/bus', as)).body, { total: 0, unseen: [] }, 'nothing posted, nothing counted');
    for (const body of ['ALARM: one', 'weekly report']) {
      assert.equal((await f.call('POST', `/tickets/${chat.id}/comments`, { body: { body } })).status, 201);
    }
    await f.call('POST', `/tickets/${other.id}/comments`, { body: { body: 'not the bus' } });
    await f.call('POST', `/tickets/${chat.id}/comments`, { ...as, body: { body: 'stop' } });
    assert.deepEqual((await f.call('GET', '/bus', as)).body, {
      total: 2, unseen: [{ id: chat.id, name: 'Team chat', project: 'sc-bus', projectName: 'StarCaster Bus', count: 2 }],
    }, 'only Team chat counts, and never his own comment');
    const seen = await f.call('POST', `/tickets/${chat.id}/seen`, as);
    assert.equal(seen.status, 200);
    assert.equal(seen.body.ticket, chat.id);
    assert.deepEqual((await f.call('GET', '/bus', as)).body, { total: 0, unseen: [] });
    assert.equal((await f.call('GET', '/bus')).body.total, 1, 'the mark is his only: the loop has its own count, his "stop"');
    await f.call('POST', `/tickets/${chat.id}/comments`, { body: { body: 'a new one' } });
    assert.equal((await f.call('GET', '/bus', as)).body.total, 1);
    assert.equal((await f.call('POST', '/tickets/SB-99/seen', as)).status, 404);
    assert.equal((await f.call('GET', '/bus', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('cannot-edit: the seen mark stays open to any member who sees the ticket, a viewer or reviewer too, and a non-member is 404; the pipeline controls, project lanes and release writes need edit permission as well as the operator check, so a viewer or reviewer operator is 403 and nothing changes', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const person = (name, role, project = 'alpha') => {
      const a = f.store.createActor({ kind: 'human', name });
      if (project) f.store.addMember({ project, actor: a.id, by: f.human.id });
      if (role) f.store.setRole({ actor: a.id, role, by: f.human.id });
      return { ...a, token: f.store.issueToken(a.id) };
    };
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'to read', status: 'queued' });

    // The seen mark: a personal record of reading, open to any reader.
    for (const [name, role] of [['Rita', 'reviewer'], ['Vera', 'viewer']]) {
      const p = person(name, role);
      const r = await f.call('POST', `/tickets/${t.id}/seen`, { token: p.token });
      assert.equal(r.status, 200, `${name}: ${r.text}`);
      assert.equal(r.body.ticket, t.id);
    }
    const outsider = person('Otto', 'viewer', 'beta');
    const out = await f.call('POST', `/tickets/${t.id}/seen`, { token: outsider.token });
    assert.equal(out.status, 404, out.text);
    assert.equal(out.body.error, 'unknown-ticket');

    // The operator, demoted to viewer or reviewer by another admin: refused
    // on a setting and on the lanes, and both read back unchanged.
    const ada = person('Ada', 'admin', null);
    const edna = person('Edna', 'editor');
    const control = (view, key) => view.controls.find((c) => c.key === key);
    const setting = async () => control((await f.call('GET', '/pipeline-controls/alpha')).body, 'wake.loop-build').value;
    const lanes = async () => (await f.call('GET', '/pipeline-controls/alpha/lanes')).body.lanes;
    for (const role of ['viewer', 'reviewer']) {
      f.store.setRole({ actor: f.human.id, role, by: ada.id });
      const [wasSetting, wasLanes] = [await setting(), await lanes()];
      const view = await f.call('GET', '/pipeline-controls/alpha', { token: f.humanToken });
      assert.equal(view.body.canChange, false, `${role}: the page offers no change it would refuse`);
      const put = await f.call('PUT', '/pipeline-controls/alpha', { token: f.humanToken, body: { setting: 'wake.loop-build', value: '900' } });
      assert.equal(put.status, 403, `${role}: ${put.text}`);
      assert.equal(put.body.error, 'cannot-edit');
      assert.equal(put.body.project, 'alpha');
      assert.equal(put.body.role, role);
      const sent = await f.call('PUT', '/pipeline-controls/alpha/lanes', { token: f.humanToken, body: { lanes: ['loop-handoff'] } });
      assert.equal(sent.status, 403, `${role}: ${sent.text}`);
      assert.equal(sent.body.error, 'cannot-edit');
      assert.equal(await setting(), wasSetting, `${role}: the setting is unchanged`);
      assert.deepEqual(await lanes(), wasLanes, `${role}: the lanes are unchanged`);
    }
    assert.equal(f.store.pipelineSettingChanges('alpha').length, 0, 'a refused change logs nothing');

    // The release writes are pipeline controls too: on a project that is
    // not the tracker's home, a viewer or reviewer operator sees no
    // buttons and is refused naming, rolling back or moving to the newest,
    // and the release reads back unchanged.
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    const at = await f.serve(f.store, { ownProject: 'home' });
    f.store.nameRelease({ project: 'beta', release: 'release-1', actor: f.machine.id, ownProject: 'home' });
    f.store.nameRelease({ project: 'beta', release: 'release-2', actor: f.machine.id, ownProject: 'home' });
    const release = async () => (await f.call('GET', '/releases/beta', { at })).body.release;
    for (const role of ['viewer', 'reviewer']) {
      f.store.setRole({ actor: f.human.id, role, by: ada.id });
      const view = await f.call('GET', '/pipeline-controls/beta', { at, token: f.humanToken });
      assert.equal(view.body.release.canChange, false, `${role}: the page offers no release button it would refuse`);
      for (const [method, path, body] of [['PUT', '/releases/beta', { release: 'release-1' }], ['POST', '/releases/beta/back', {}], ['POST', '/releases/beta/newest', {}]]) {
        const r = await f.call(method, path, { at, token: f.humanToken, body });
        assert.equal(r.status, 403, `${role} ${method} ${path}: ${r.text}`);
        assert.equal(r.body.error, 'cannot-edit', `${role} ${method} ${path}`);
      }
      assert.equal(await release(), 'release-2', `${role}: the release is unchanged`);
    }

    // The operator with an editing role changes a setting and the lanes.
    f.store.setRole({ actor: f.human.id, role: 'editor', by: ada.id });
    assert.equal((await f.call('GET', '/pipeline-controls/alpha', { token: f.humanToken })).body.canChange, true);
    const saved = await f.call('PUT', '/pipeline-controls/alpha', { token: f.humanToken, body: { setting: 'wake.loop-build', value: '900' } });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(await setting(), '900');
    const own = await f.call('PUT', '/pipeline-controls/alpha/lanes', { token: f.humanToken, body: { lanes: ['loop-handoff'] } });
    assert.equal(own.status, 200, own.text);
    assert.deepEqual(await lanes(), ['loop-handoff']);
    assert.equal((await f.call('GET', '/pipeline-controls/beta', { at, token: f.humanToken })).body.release.canChange, true);
    const renamed = await f.call('PUT', '/releases/beta', { at, token: f.humanToken, body: { release: 'release-1' } });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(await release(), 'release-1');
    const byLoopRelease = await f.call('PUT', '/releases/beta', { at, body: { release: 'release-2' } });
    assert.equal(byLoopRelease.status, 200, `a loop still names a release: ${byLoopRelease.text}`);
    assert.equal(await release(), 'release-2');

    // A loop still sends its lanes; it still may not change a setting.
    const byLoop = await f.call('PUT', '/pipeline-controls/alpha/lanes', { body: { lanes: [] } });
    assert.equal(byLoop.status, 200, byLoop.text);
    assert.deepEqual(await lanes(), []);
    const loopSetting = await f.call('PUT', '/pipeline-controls/alpha', { body: { setting: 'wake.loop-build', value: '600' } });
    assert.equal(loopSetting.status, 403);
    assert.equal(loopSetting.body.error, 'not-operator');

    // A person who is not the operator, even an editor or admin, is still
    // not-operator on a setting.
    for (const p of [edna, ada]) {
      const r = await f.call('PUT', '/pipeline-controls/alpha', { token: p.token, body: { setting: 'wake.loop-build', value: '600' } });
      assert.equal(r.status, 403, `${p.name}: ${r.text}`);
      assert.equal(r.body.error, 'not-operator');
    }
    assert.equal(await setting(), '900');
  } finally { await f.cleanup(); }
});

test('GET /pipeline answers each loop stage from the logs the project config names, to any signed-in caller; times and flags only (SP-168)', async () => {
  const f = await fixture();
  try {
    const logs = join(f.dir, 'logs');
    mkdirSync(logs);
    const stamp = (d) => d.toLocaleString('sv-SE').replace('T', ' '); // 2026-11-09 18:22:34, local time
    // A minute ago, whole seconds as the log writes them: under way, not past its stall limit (SP-468).
    const began = new Date(Math.floor((Date.now() - 60_000) / 1000) * 1000);
    writeFileSync(join(logs, 'alpha-loop-review.log'), `===== ${stamp(began)} START /loop-review =====\nreport text\n`);
    const server = await startServer({ store: f.store, port: 0, pipeline: { logDir: logs, slug: 'alpha' } });
    try {
      const at = `http://127.0.0.1:${server.address().port}`;
      for (const token of [f.humanToken, f.machineToken]) {
        const answer = await f.call('GET', '/pipeline', { token, at });
        assert.equal(answer.status, 200);
        assert.deepEqual(answer.body.stages.map((s) => [s.name, s.logged, s.running]), [
          ['Relay', false, false], ['Build', false, false], ['Review', true, true], ['Intake', false, false],
        ]);
        assert.equal(answer.body.stages[2].lastStart, began.toISOString());
        // SP-173's extra fields for the dialog: the last end and its exit code, and how often it wakes.
        assert.deepEqual([answer.body.stages[2].lastEnd, answer.body.stages[2].lastExit, answer.body.stages[2].interval], [null, null, 1800]);
        // SP-218's health fields: nothing has failed, so nothing is failing.
        for (const s of answer.body.stages) assert.deepEqual([s.failing, s.failedPasses, s.failingSince, s.failingReason], [false, 0, null, null]);
        assert.doesNotMatch(answer.text, /report text/);
      }
      assert.equal((await f.call('GET', '/pipeline', { token: null, at })).status, 401);
    } finally { await new Promise((r) => server.close(r)); }
    // A tracker started without a usable project config says why, and nothing else changes.
    const none = await f.call('GET', '/pipeline');
    assert.equal(none.status, 503);
    assert.equal(none.body.error, 'no-pipeline');
  } finally { await f.cleanup(); }
});

test('GET /pipeline lists a project offline while its pause file runs to a time still to come, and drops it once the time has passed (SP-717)', async () => {
  const f = await fixture();
  try {
    const logs = join(f.dir, 'logs');
    mkdirSync(logs);
    const server = await startServer({ store: f.store, port: 0, pipeline: { logDir: logs, slug: 'alpha' } });
    try {
      const at = `http://127.0.0.1:${server.address().port}`;
      assert.deepEqual((await f.call('GET', '/pipeline', { at })).body.offline, []);
      const until = new Date(Date.now() + 3_600_000).toISOString();
      writeFileSync(join(logs, 'alpha-standdown'), JSON.stringify({ until, setBy: 'alpha/loop-build', reason: 'PRIVATE LOG WORDS', writtenAt: new Date().toISOString() }));
      writeFileSync(join(logs, 'alpha-claude-accounts'), JSON.stringify({ out: { richbenvin: until } }));
      const answer = await f.call('GET', '/pipeline', { at });
      assert.equal(answer.body.offline.length, 1);
      assert.deepEqual([answer.body.offline[0].project, answer.body.offline[0].resumesAt, answer.body.offline[0].accounts], ['alpha', until, [{ account: 'richbenvin', resetsAt: until }]]);
      assert.doesNotMatch(answer.text, /PRIVATE LOG WORDS/);
      writeFileSync(join(logs, 'alpha-standdown'), JSON.stringify({ until: new Date(Date.now() - 1000).toISOString() }));
      assert.deepEqual((await f.call('GET', '/pipeline', { at })).body.offline, []);
    } finally { await new Promise((r) => server.close(r)); }
  } finally { await f.cleanup(); }
});

test('a relay that keeps failing holds up a ticket he already answered: the ticket says so and GET /waiting leaves it out; one passing pass brings it back only if it is still his move (SP-228)', async () => {
  const f = await fixture();
  try {
    const logs = join(f.dir, 'logs');
    mkdirSync(logs);
    const stamp = (d) => d.toLocaleString('sv-SE').replace('T', ' ');
    const first = new Date('2026-11-10T21:00:00');
    const pass = (start, exit) => [
      `===== ${stamp(start)} START relay — /repo =====`,
      exit ? 'gh: a step failed' : 'merged nothing',
      `===== ${stamp(new Date(start.getTime() + 15000))} END relay — ${exit ? 'A STEP FAILED AND SAID SO ABOVE' : 'pass complete'} (exit ${exit}) =====`,
    ];
    const relayLog = join(logs, 'alpha-relay.log');
    const failed = [0, 10, 20].flatMap((m) => pass(new Date(first.getTime() + m * 60000), 1));
    writeFileSync(relayLog, `${failed.join('\n')}\n`);

    const answered = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Answered comet', status: 'Ready to launch', assignee: f.human.id });
    f.store.postComment({ ticket: answered.id, author: f.machine.id, body: '@@ASKED\nmerge it\n\nYour move: Merge', parent: null });
    f.store.postComment({ ticket: answered.id, author: f.human.id, body: 'merge', parent: null });
    const asked = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Asked comet', status: 'Needs your input', assignee: f.human.id });
    f.store.postComment({ ticket: asked.id, author: f.human.id, body: 'an earlier word', parent: null });
    f.store.postComment({ ticket: asked.id, author: f.machine.id, body: '@@ASKED\nwhich?\n\nYour move: Reply', parent: null });

    const server = await startServer({ store: f.store, port: 0, pipeline: { logDir: logs, slug: 'alpha' } });
    try {
      const at = `http://127.0.0.1:${server.address().port}`;
      const as = (method, path) => f.call(method, path, { token: f.humanToken, at });
      const listed = async () => (await as('GET', '/waiting')).body.waiting.map((t) => t.id);

      const held = (await as('GET', `/tickets/${answered.id}/thread`)).body;
      assert.deepEqual(held.heldUp, { stage: 'Relay', job: 'relay', reason: 'keeps failing', since: first.toISOString() });
      assert.equal((await as('GET', `/tickets/${asked.id}/thread`)).body.heldUp, null, 'a loop\'s question is truly his move, failing relay or not');
      assert.deepEqual(await listed(), [asked.id], 'the held-up ticket is not on Waiting on You; the real wait is');

      // One passing relay pass: the line goes. His "merge" is still the newest word, so by the loop's own verdict it is not his move.
      writeFileSync(relayLog, `${[...failed, ...pass(new Date(first.getTime() + 30 * 60000), 0)].join('\n')}\n`);
      assert.equal((await as('GET', `/tickets/${answered.id}/thread`)).body.heldUp, null);
      assert.deepEqual(await listed(), [asked.id]);
      // The relay answers him (as on SP-207, a refusal): now it is his move again, and listed.
      f.store.postComment({ ticket: answered.id, author: f.machine.id, body: 'The PR is already merged. Your move: Close', parent: null });
      assert.deepEqual((await listed()).sort(), [answered.id, asked.id].sort());
    } finally { await new Promise((r) => server.close(r)); }
    // A tracker that reads no logs holds nothing up.
    assert.equal((await f.call('GET', `/tickets/${answered.id}/thread`, { token: f.humanToken })).body.heldUp, null);
  } finally { await f.cleanup(); }
});

test('GET /waiting gives every row its project\'s logo, waiting and unsure alike, or null when the project has none', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    f.store.updateProject('alpha', { logo: 'https://alpha.example/l.png' });
    const waits = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Asked comet', status: 'Needs your input', assignee: f.human.id });
    f.store.postComment({ ticket: waits.id, author: f.machine.id, body: '@@ASKED\nwhich?\n\nYour move: Reply', parent: null });
    const unsure = f.store.fileTicket({ project: 'beta', actor: f.machine.id, name: 'Unassigned comet', status: 'Needs your input' });
    const w = (await f.call('GET', '/waiting', { token: f.humanToken })).body;
    assert.deepEqual(w.waiting.map((t) => [t.id, t.project, t.projectLogo]), [[waits.id, 'alpha', 'https://alpha.example/l.png']]);
    assert.deepEqual(w.unsure.map((t) => [t.id, t.project, t.projectLogo]), [[unsure.id, 'beta', null]]);
  } finally { await f.cleanup(); }
});

test('GET /in-flight lists every ticket in flight, and those Live in the last day, on the projects the caller may see, with next change from the loop logs; a member of one project sees only it; signed out is 401 (SP-221)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    const statuses = loopStatuses.STAGE_ORDER;
    // His two statuses carry his name, as a real hand-off does, so the verdict says they wait on him.
    const his = (status) => (['Needs your input', 'Ready to launch'].includes(status) ? { assignee: f.human.id } : {});
    for (const status of statuses) f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: `Alpha ${status}`, status, ...his(status) });
    const hidden = f.store.fileTicket({ project: 'beta', actor: f.machine.id, name: 'Hidden comet', status: 'Queued' });

    const logs = join(f.dir, 'logs');
    mkdirSync(logs);
    const stamp = (d) => d.toLocaleString('sv-SE').replace('T', ' ');
    const ended = new Date('2026-11-09T18:25:36');
    writeFileSync(join(logs, 'alpha-loop-build.log'), [
      `===== ${stamp(new Date('2026-11-09T18:22:34'))} START /loop-build =====`,
      `===== ${stamp(ended)} END /loop-build (exit 0) =====`,
      `[loop-runner] ${stamp(ended).slice(11)} sleeping 1800s before the next /loop-build`, '',
    ].join('\n'));
    const server = await startServer({ store: f.store, port: 0, pipeline: { logDir: logs, slug: 'alpha' } });
    try {
      const at = `http://127.0.0.1:${server.address().port}`;
      const admin = await f.call('GET', '/in-flight', { token: f.humanToken, at });
      assert.equal(admin.status, 200, admin.text);
      assert.deepEqual(admin.body.projects.map((p) => [p.slug, p.logo]), [['alpha', null], ['beta', null]]);
      assert.deepEqual(admin.body.tickets.filter((t) => t.project === 'alpha').map((t) => t.status), statuses, 'the Live one went Live just now, so the map shows it (SP-333)');
      assert.ok(admin.body.tickets.some((t) => t.id === hidden.id), 'an admin sees every project');
      const byStatus = Object.fromEntries(admin.body.tickets.filter((t) => t.project === 'alpha').map((t) => [t.status, t.nextChange]));
      const due = new Date(ended.getTime() + 1800 * 1000).toISOString();
      assert.deepEqual(byStatus.Queued, { kind: 'lane', lane: 'Build', job: 'loop-build', running: false, due });
      assert.deepEqual(byStatus.Rework, byStatus.Queued);
      assert.equal(byStatus['In review'], null, 'no review log: null, never a guess');
      assert.equal(byStatus.Requested, null, 'no intake log');
      assert.deepEqual(byStatus.Building, { kind: 'running', lane: 'Build', job: 'loop-build' });
      assert.deepEqual(byStatus['Needs your input'], { kind: 'operator' });
      assert.equal(admin.body.tickets.find((t) => t.id === hidden.id).nextChange, null, 'beta is not the project whose logs this tracker reads');

      const member = await f.call('GET', '/in-flight', { token: vt, at });
      assert.equal(member.status, 200);
      assert.deepEqual(member.body.projects.map((p) => p.slug), ['alpha']);
      assert.ok(member.body.tickets.every((t) => t.project === 'alpha'));
      assert.ok(!member.text.includes('Hidden comet') && !member.text.includes('Beta'), 'nothing of beta is given away');

      assert.equal((await f.call('GET', '/in-flight', { token: null, at })).status, 401);
    } finally { await new Promise((r) => server.close(r)); }
    // A tracker that cannot read the loop logs still answers, with no lane times.
    const blind = await f.call('GET', '/in-flight');
    assert.equal(blind.status, 200);
    assert.equal(blind.body.tickets.find((t) => t.status === 'Queued').nextChange, null);
  } finally { await f.cleanup(); }
});

test('GET /in-flight reads the server\'s own clock for the Live window, not the wall clock (SP-333)', async () => {
  const f = await fixture();
  try {
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Launched', status: 'Live' });
    const launched = (body) => body.tickets.filter((t) => t.status === 'Live').map((t) => t.name);
    assert.deepEqual(launched((await f.call('GET', '/in-flight', { token: f.humanToken })).body), ['Launched'], 'just launched: on the map');
    const later = await f.serve(f.store, { now: () => Date.now() + 2 * 24 * 3_600_000 });
    const answer = await f.call('GET', '/in-flight', { token: f.humanToken, at: later });
    assert.equal(answer.status, 200, answer.text);
    assert.deepEqual(launched(answer.body), [], 'two days on by the server\'s clock: gone');
  } finally { await f.cleanup(); }
});

test('GET /documentation lists the docs folder\'s Markdown by title and reads one; a path outside it is 404 and reads nothing (SP-175)', async () => {
  const f = await fixture();
  try {
    const docs = join(f.dir, 'docs');
    mkdirSync(join(docs, 'onboarding'), { recursive: true });
    writeFileSync(join(docs, 'LOOP_CONTRACT.md'), '# Loop Contract\n\n## Statuses\n\n- Queued\n');
    writeFileSync(join(docs, 'onboarding', 'WIZARD.md'), 'No heading here.\n');
    writeFileSync(join(docs, 'notes.txt'), 'not Markdown');
    // A file beside the folder, and one a link inside the folder points at: neither may ever be read.
    writeFileSync(join(f.dir, 'secret.md'), '# Secret\nSECRET-WORDS\n');
    symlinkSync(join(f.dir, 'secret.md'), join(docs, 'linked.md'));
    const server = await startServer({ store: f.store, port: 0, docsDir: docs });
    try {
      const at = `http://127.0.0.1:${server.address().port}`;
      for (const token of [f.humanToken, f.machineToken]) {
        const list = await f.call('GET', '/documentation', { token, at });
        assert.equal(list.status, 200);
        assert.deepEqual(list.body.files, [
          { path: 'LOOP_CONTRACT.md', title: 'Loop Contract' },
          { path: 'onboarding/WIZARD.md', title: 'WIZARD' },
        ]);
      }
      const one = await f.call('GET', '/documentation/LOOP_CONTRACT.md', { at });
      assert.equal(one.status, 200);
      assert.deepEqual(one.body, { path: 'LOOP_CONTRACT.md', title: 'Loop Contract', text: '# Loop Contract\n\n## Statuses\n\n- Queued\n' });
      assert.equal((await f.call('GET', '/documentation/onboarding/WIZARD.md', { at })).body.title, 'WIZARD');
      for (const path of [
        '/documentation/..%2Fsecret.md', '/documentation/%2E%2E/secret.md', '/documentation/onboarding/..%2F..%2Fsecret.md',
        `/documentation/${encodeURIComponent(join(f.dir, 'secret.md'))}`, '/documentation/%2Fetc%2Fpasswd',
        '/documentation/linked.md', '/documentation/notes.txt', '/documentation/missing.md', '/documentation/onboarding',
      ]) {
        const answer = await f.call('GET', path, { at });
        assert.equal(answer.status, 404, path);
        assert.doesNotMatch(answer.text, /SECRET-WORDS/, path);
      }
      assert.equal((await f.call('GET', '/documentation', { token: null, at })).status, 401);
      assert.equal((await f.call('GET', '/documentation/LOOP_CONTRACT.md', { token: null, at })).status, 401);
    } finally { await new Promise((r) => server.close(r)); }
    // With no folder named, the tracker reads this repository's own docs/.
    const own = await f.call('GET', '/documentation');
    assert.ok(own.body.files.some((d) => d.path === 'LOOP_CONTRACT.md'));
    assert.ok(own.body.files.some((d) => d.path.startsWith('work-log/')));
  } finally { await f.cleanup(); }
});

test('a /docs/spirality/<path> address is the page, whatever the browser asks for (SP-175)', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    for (const path of ['/docs/spirality/LOOP_CONTRACT.md', '/docs/spirality/onboarding/WIZARD.md']) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type'), /text\/html/);
    }
  } finally { await f.cleanup(); }
});

test('pipeline controls: anyone signed in reads them, defaults marked; the operator changes one and the change is logged; anyone else or a loop is refused 403; a bad value is 400; neither writes (SP-224)', async () => {
  const f = await fixture();
  try {
    const other = f.store.createActor({ kind: 'human', name: 'Someone Else' });
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    const otherToken = f.store.issueToken(other.id);
    const control = (view, key) => view.controls.find((c) => c.key === key);

    const all = await f.call('GET', '/pipeline-controls');
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.body.projects.map((p) => p.project.slug), ['alpha']);
    const read = await f.call('GET', '/pipeline-controls/alpha');
    assert.equal(read.status, 200);
    assert.deepEqual(control(read.body, 'wake.loop-build'), { ...control(read.body, 'wake.loop-build'), value: '1800', isDefault: true });
    assert.equal(read.body.canChange, false, 'a loop may never change its own controls');
    assert.deepEqual(read.body.groups.map((g) => g.wiredBy), [null, null, null, null, null, null, null, null, null, null]);
    // This tracker reads no loop logs, so no wake time claims what its lane used (SP-236).
    assert.deepEqual([control(read.body, 'wake.loop-build').used, control(read.body, 'wake.loop-build').inEffect], [null, null]);
    assert.equal(control(read.body, 'wip-cap').used, undefined, 'only a wake time has a value last used');
    // Nor does any model claim what its lane's last pass ran on (SP-239).
    assert.equal(control(read.body, 'model.loop-build').lastModel, null);
    assert.equal(control(read.body, 'wip-cap').lastModel, undefined, 'only a model has a last pass\'s model');
    assert.equal((await f.call('GET', '/pipeline-controls/alpha', { token: f.humanToken })).body.canChange, true);
    assert.equal((await f.call('GET', '/pipeline-controls/alpha', { token: otherToken })).body.canChange, false);
    assert.equal((await f.call('GET', '/pipeline-controls/nope')).status, 404);
    assert.equal((await f.call('GET', '/pipeline-controls', { token: null })).status, 401);

    const saved = await f.call('PUT', '/pipeline-controls/alpha', { token: f.humanToken, body: { setting: 'wake.loop-build', value: '900' } });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.saved, { setting: 'wake.loop-build', from: '1800', to: '900', changed: true });
    assert.equal(control(saved.body, 'wake.loop-build').value, '900');
    assert.deepEqual(saved.body.changes.map((c) => [c.actorName, c.label, c.from, c.to]), [['Operator', 'loop-build wake time', '1800', '900']]);
    assert.equal(control((await f.call('GET', '/pipeline-controls/alpha')).body, 'wake.loop-build').value, '900', 'read back by another sign-in');

    for (const [token, why] of [[f.machineToken, /a loop sign-in may not/], [otherToken, /you are not its operator/]]) {
      const refused = await f.call('PUT', '/pipeline-controls/alpha', { token, body: { setting: 'wake.loop-build', value: '600' } });
      assert.equal(refused.status, 403, refused.text);
      assert.match(refused.body.message, why);
    }
    for (const body of [{ setting: 'wake.loop-build', value: '30' }, { setting: 'wip-cap', value: 0 }, { setting: 'model.loop-build', value: 'gpt-9' }, { setting: 'nope', value: '1' }, { setting: 'wip-cap', value: 3, extra: 1 }]) {
      const bad = await f.call('PUT', '/pipeline-controls/alpha', { token: f.humanToken, body });
      assert.equal(bad.status, 400, JSON.stringify(body));
      assert.ok(bad.body.message);
    }
    assert.equal(f.store.pipelineSettingChanges('alpha').length, 1, 'a refused change logs nothing');
    assert.equal(control(f.store.pipelineSettings('alpha').reduce((v, c) => ({ controls: [...v.controls, c] }), { controls: [] }), 'wake.loop-build').value, '900');
  } finally { await f.cleanup(); }
});

test('Quiet Days Before Moving: 0 to 30, default 0; set for another project, refused 409 for the tracker\'s home, whose page view leaves it out (SP-277)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    const at = await f.serve(f.store, { ownProject: 'home' });
    const value = (view) => view.controls.find((c) => c.key === 'release.quiet-days');
    const alpha = (await f.call('GET', '/pipeline-controls/alpha', { at })).body;
    assert.equal(alpha.own, false);
    assert.deepEqual({ ...value(alpha) }, { ...value(alpha), value: '0', isDefault: true, min: 0, max: 30, kind: 'days', group: 'release-move' });
    assert.deepEqual(alpha.groups.at(-1), { key: 'release-move', title: 'Quiet Days Before Moving', wiredBy: null, notOnOwnProject: true });
    assert.equal((await f.call('GET', '/pipeline-controls/home', { at })).body.own, true);

    const saved = await f.call('PUT', '/pipeline-controls/alpha', { at, token: f.humanToken, body: { setting: 'release.quiet-days', value: '7' } });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.saved, { setting: 'release.quiet-days', from: '0', to: '7', changed: true });
    for (const bad of ['31', '-1', 'soon']) {
      assert.equal((await f.call('PUT', '/pipeline-controls/alpha', { at, token: f.humanToken, body: { setting: 'release.quiet-days', value: bad } })).status, 400, bad);
    }
    const own = await f.call('PUT', '/pipeline-controls/home', { at, token: f.humanToken, body: { setting: 'release.quiet-days', value: '3' } });
    assert.equal(own.status, 409, own.text);
    assert.match(own.body.message, /Home is the tracker's home project: its lanes always run main, so "Quiet Days Before Moving" is not set for it/);
    assert.equal(f.store.pipelineSettingChanges('home').length, 0, 'the refusal wrote nothing');
    const wake = await f.call('PUT', '/pipeline-controls/home', { at, token: f.humanToken, body: { setting: 'wake.relay', value: '900' } });
    assert.equal(wake.status, 200, 'the home project\'s other controls still change');
  } finally { await f.cleanup(); }
});

test('Disk Space: set on the tracker\'s home project only, refused 409 elsewhere, and the alarm limit must sit below the warning limit (SP-447)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    const at = await f.serve(f.store, { ownProject: 'home' });
    const put = (slug, setting, value) => f.call('PUT', `/pipeline-controls/${slug}`, { at, token: f.humanToken, body: { setting, value } });
    const home = (await f.call('GET', '/pipeline-controls/home', { at })).body;
    assert.deepEqual(home.groups.find((g) => g.key === 'disk'), { key: 'disk', title: 'Disk Space', wiredBy: null, onlyOnOwnProject: true });
    assert.equal(home.controls.find((c) => c.key === 'disk.warn-gb').value, '20');

    const saved = await put('home', 'disk.warn-gb', '30');
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.saved, { setting: 'disk.warn-gb', from: '20', to: '30', changed: true });
    const crossed = await put('home', 'disk.alarm-gb', '30');
    assert.equal(crossed.status, 400, crossed.text);
    assert.match(crossed.body.message, /alarm limit must be below the disk warning limit \(30 GB\)/);
    const under = await put('home', 'disk.warn-gb', '5');
    assert.equal(under.status, 400, under.text);
    assert.equal((await put('home', 'disk.warn-gb', '1001')).status, 400);
    assert.equal(f.store.pipelineSettingChanges('home').length, 1, 'refusals log nothing');

    const other = await put('alpha', 'disk.warn-gb', '30');
    assert.equal(other.status, 409, other.text);
    assert.match(other.body.message, /"Disk Space" is set on the tracker's home project only/);
    assert.equal(f.store.pipelineSettingChanges('alpha').length, 0, 'the refusal wrote nothing');
  } finally { await f.cleanup(); }
});

test('Paid API spend: every project\'s paid_api rows add up to one figure against the home project\'s limit, which only its operator sets (SP-890)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const clock = Date.parse('2026-12-30T22:00:00Z'); // 3 PM Mountain
    const at = await f.serve(f.store, { ownProject: 'home', now: () => clock });
    const ask = (more = {}) => f.call('GET', '/paid-api-spend', { at, ...more });
    const put = (slug, token, value) => f.call('PUT', '/pipeline-controls/' + slug, { at, token, body: { setting: 'paid-api.daily-limit', value } });
    // 1,000,000 output tokens on Opus 5.6 is $20.
    const spend = (project, when, over = {}) => f.store.addUsage({ project, at: when, action: '/loop-build', model: 'claude-opus-5-6', output: 1000000, account: 'paid_api', actor: f.machine.id, ...over });

    assert.deepEqual((await ask()).body, { verdict: 'open', today: '0.00', month: '0.00', limit: 50, secondsToMidnight: 9 * 3600, unknownModels: [], pricesReadOn: '2026-12-30' });
    spend('alpha', '2026-12-30T07:00:00Z'); // midnight Mountain: today
    spend('beta', '2026-12-30T20:00:00Z', { account: 'PAID_API' });
    spend('alpha', '2026-12-30T06:59:59Z'); // a second before: yesterday, this month
    spend('alpha', '2026-12-01T07:00:00Z'); // the month's first second
    spend('alpha', '2026-12-01T06:59:59Z'); // November
    spend('alpha', '2026-12-30T20:00:00Z', { account: 'richbenvin' });
    spend('alpha', '2026-12-30T20:00:00Z', { account: null });
    const both = (await ask()).body;
    assert.deepEqual([both.verdict, both.today, both.month], ['open', '40.00', '80.00']);
    assert.deepEqual(Object.keys(both).sort(), ['limit', 'month', 'pricesReadOn', 'secondsToMidnight', 'today', 'unknownModels', 'verdict'], 'totals only, no project\'s rows');

    // Only the home project's operator, as a person, moves the limit.
    assert.equal((await put('home', f.machineToken, '40')).status, 403, 'a machine sign-in');
    const other = await put('alpha', f.humanToken, '40');
    assert.equal(other.status, 409, other.text);
    assert.match(other.body.message, /"Paid API Key" is set on the tracker's home project only: every project shares one key and one limit/);
    assert.equal((await ask()).body.limit, 50, 'a refusal changes nothing');
    const saved = await put('home', f.humanToken, '40');
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.saved, { setting: 'paid-api.daily-limit', from: '50', to: '40', changed: true });
    assert.equal((await ask()).body.verdict, 'closed', 'spend equal to the limit');

    spend('beta', '2026-12-30T21:00:00Z', { model: 'claude-next-9' });
    assert.deepEqual((await ask()).body.unknownModels, ['claude-next-9']);

    const lost = await f.serve(f.store, {});
    assert.equal((await f.call('GET', '/paid-api-spend', { at: lost })).status, 503, 'a tracker that does not know its home cannot say');
  } finally { await f.cleanup(); }
});

test('the wake times set on the Settings page reach the Pipeline Status pod, and each says what its lane last used and whether that is the set value (SP-236)', async () => {
  const f = await fixture();
  try {
    const logs = join(f.dir, 'logs');
    mkdirSync(logs);
    const stamp = (d) => d.toLocaleString('sv-SE').replace('T', ' ');
    const clock = (d) => d.toLocaleTimeString('en-GB', { hour12: false });
    const began = new Date('2026-11-09T18:22:34');
    const ended = new Date('2026-11-09T18:25:36');
    writeFileSync(join(logs, 'alpha-loop-build.log'), [
      `===== ${stamp(began)} START /loop-build =====`,
      `===== ${stamp(ended)} END /loop-build (exit 0 — not a verdict; the pass's report above is) =====`,
      `[loop-runner] ${clock(ended)} sleeping 1800s before the next /loop-build (a wake ends it early)`,
    ].join('\n'));
    writeFileSync(join(logs, 'alpha-relay.log'), `===== ${stamp(began)} START relay — /repo =====\n===== ${stamp(ended)} END relay — pass complete (exit 0) =====\n`);
    writeFileSync(join(logs, 'alpha-relay.interval'), '300\n');
    const server = await startServer({ store: f.store, port: 0, pipeline: { logDir: logs, slug: 'alpha' } });
    try {
      const at = `http://127.0.0.1:${server.address().port}`;
      const control = (view, key) => view.controls.find((c) => c.key === key);
      const saved = await f.call('PUT', '/pipeline-controls/alpha', { at, token: f.humanToken, body: { setting: 'wake.loop-build', value: '600' } });
      assert.equal(saved.status, 200, saved.text);
      // Set to 600; the lane is sleeping its 1800 still, so not in effect, and the pod says when it really wakes.
      assert.deepEqual([control(saved.body, 'wake.loop-build').used, control(saved.body, 'wake.loop-build').inEffect], [1800, false]);
      const stages = Object.fromEntries((await f.call('GET', '/pipeline', { at })).body.stages.map((s) => [s.job, s]));
      assert.deepEqual([stages['loop-build'].set, stages['loop-build'].used], [600, 1800]);
      assert.equal(stages['loop-build'].nextDue, new Date(ended.getTime() + 1800 * 1000).toISOString());
      // The relay goes by the 300 it kept; set to 300, it is in effect, and its next pass is 300s after its start.
      assert.equal((await f.call('PUT', '/pipeline-controls/alpha', { at, token: f.humanToken, body: { setting: 'wake.relay', value: '300' } })).status, 200);
      const read = (await f.call('GET', '/pipeline-controls/alpha', { at })).body;
      assert.deepEqual([control(read, 'wake.relay').used, control(read, 'wake.relay').inEffect], [300, true]);
      const relay = (await f.call('GET', '/pipeline', { at })).body.stages.find((s) => s.job === 'relay');
      assert.deepEqual([relay.set, relay.used, relay.nextDue], [300, 300, new Date(began.getTime() + 300 * 1000).toISOString()]);
      // A lane with no log here says nothing it does not know.
      assert.deepEqual([control(read, 'wake.loop-intake').used, control(read, 'wake.loop-intake').inEffect], [null, null]);
      // The lane slept the new value: in effect.
      writeFileSync(join(logs, 'alpha-loop-build.log'), `\n[loop-runner] ${clock(new Date(ended.getTime() + 1000))} sleeping 600s before the next /loop-build (a wake ends it early)\n`, { flag: 'a' });
      const after = (await f.call('GET', '/pipeline-controls', { at })).body.projects.find((p) => p.project.slug === 'alpha');
      assert.deepEqual([control(after, 'wake.loop-build').used, control(after, 'wake.loop-build').inEffect], [600, true]);
    } finally { await new Promise((r) => server.close(r)); }
  } finally { await f.cleanup(); }
});

test('releases: GET answers each project\'s release, Spirality\'s own as main; a loop or the operator names one and rolls it back, read back (SP-265)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    const at = await f.serve(f.store, { ownProject: 'home' });
    const all = await f.call('GET', '/releases', { at });
    assert.equal(all.status, 200);
    assert.equal(all.body.ownProject, 'home');
    assert.equal(all.body.ownRelease, 'main (always the newest)');
    assert.deepEqual(all.body.projects.map((p) => [p.slug, p.own, p.release]), [['alpha', false, null], ['home', true, null]]);
    // The monthly audit card's day comes from each project's place in the list, oldest first (SP-851).
    assert.deepEqual(all.body.projects.map((p) => [p.slug, p.place]), [['alpha', 1], ['home', 2]]);

    const named = await f.call('PUT', '/releases/alpha', { at, body: { release: 'release-1' } });
    assert.equal(named.status, 200);
    assert.deepEqual(named.body.saved, { project: 'alpha', from: null, to: 'release-1', changed: true });
    assert.equal(named.body.release, 'release-1');
    await f.call('PUT', '/releases/alpha', { at, token: f.humanToken, body: { release: 'release-2' } });
    const read = await f.call('GET', '/releases/alpha', { at, token: f.humanToken });
    assert.equal(read.body.release, 'release-2', 'read back by another sign-in');
    assert.deepEqual(read.body.history.map((h) => [h.release, h.actor]), [['release-2', f.human.id], ['release-1', f.machine.id]]);

    const back = await f.call('POST', '/releases/alpha/back', { at });
    assert.equal(back.status, 200);
    assert.deepEqual(back.body.saved, { project: 'alpha', from: 'release-2', to: 'release-1', changed: true });
    assert.equal((await f.call('GET', '/releases/alpha', { at })).body.release, 'release-1');
    assert.ok(f.lines.some((l) => l === `release alpha release-2 -> release-1 (roll-back) actor=${f.machine.id}`));
  } finally { await f.cleanup(); }
});

test('the Settings page\'s release group: each project\'s release, when and by whom, the one before it and the newest; Move to Newest names the newest, read fresh; Roll Back goes back; Spirality\'s own has no buttons (SP-275)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    let newest = 'release-2';
    let reads = 0;
    const newestRelease = async ({ fresh = false } = {}) => { reads += 1; return { newest: { name: fresh ? newest : 'release-2', number: 2, commit: 'a'.repeat(40) }, problem: null }; };
    const at = await f.serve(f.store, { ownProject: 'home', newestRelease });
    const group = async (slug, token = f.humanToken) => (await f.call('GET', `/pipeline-controls/${slug}`, { at, token })).body.release;

    const none = await group('alpha');
    assert.deepEqual({ ...none, ownLine: undefined }, {
      key: 'release', title: 'Spirality Release', wiredBy: 'SP-276', known: true, own: false, ownLine: undefined,
      current: null, previous: null, rollBackTo: null, newest: 'release-2', newestProblem: null, canChange: true,
    });
    const home = await group('home');
    assert.equal(home.own, true);
    assert.equal(home.canChange, false, 'Spirality\'s own project has no buttons');
    assert.equal(home.ownLine, "Always the newest release: Spirality's own lanes meet every change first.");
    assert.equal((await group('alpha', f.machineToken)).canChange, false, 'the page\'s buttons are the operator\'s, as a person');
    const all = await f.call('GET', '/pipeline-controls', { at });
    assert.deepEqual(all.body.projects.map((p) => [p.project.slug, p.release.own]), [['alpha', false], ['home', true]]);

    f.store.nameRelease({ project: 'alpha', release: 'release-1', actor: f.machine.id, ownProject: 'home' });
    newest = 'release-3';
    const moved = await f.call('POST', '/releases/alpha/newest', { at, token: f.humanToken, body: {} });
    assert.equal(moved.status, 200, moved.text);
    assert.deepEqual(moved.body.saved, { project: 'alpha', from: 'release-1', to: 'release-3', changed: true }, 'the newest read fresh at the click, not the kept one');
    const after = await group('alpha');
    assert.deepEqual([after.current.release, after.current.actorName, after.previous.release, after.previous.actorName, after.rollBackTo], ['release-3', 'Operator', 'release-1', 'Loop', 'release-1']);
    assert.ok(after.current.at);
    assert.ok(f.lines.some((l) => l === `release alpha release-1 -> release-3 (move to newest) actor=${f.human.id}`));

    const back = await f.call('POST', '/releases/alpha/back', { at, token: f.humanToken, body: {} });
    assert.equal(back.status, 200, back.text);
    assert.equal((await group('alpha')).current.release, 'release-1');
    assert.ok(reads >= 1);
  } finally { await f.cleanup(); }
});

test('Move to Newest refuses Spirality\'s own project, a release that cannot be read, none cut yet, and someone else, writing nothing (SP-275)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    let answer = { newest: null, problem: 'git ls-remote --tags origin failed: offline' };
    const at = await f.serve(f.store, { ownProject: 'home', newestRelease: async () => answer });
    const own = await f.call('POST', '/releases/home/newest', { at, token: f.humanToken, body: {} });
    assert.equal(own.status, 409);
    assert.equal(own.body.error, 'own-project');
    const blind = await f.call('POST', '/releases/alpha/newest', { at, token: f.humanToken, body: {} });
    assert.equal(blind.status, 503);
    assert.match(blind.body.message, /could not be read, so nothing was named: git ls-remote --tags origin failed: offline/);
    assert.equal((await f.call('GET', '/pipeline-controls/alpha', { at, token: f.humanToken })).body.release.newestProblem, answer.problem);
    answer = { newest: null, problem: null };
    const empty = await f.call('POST', '/releases/alpha/newest', { at, token: f.humanToken, body: {} });
    assert.equal(empty.status, 409);
    assert.equal(empty.body.error, 'no-release');
    answer = { newest: { name: 'release-1', number: 1, commit: 'a'.repeat(40) }, problem: null };
    const someone = f.store.createActor({ kind: 'human', name: 'Someone Else' });
    f.store.addMember({ project: 'alpha', actor: someone.id, by: f.human.id });
    const other = await f.call('POST', '/releases/alpha/newest', { at, token: f.store.issueToken(someone.id), body: {} });
    assert.equal(other.status, 403);
    assert.equal(other.body.error, 'not-allowed');
    assert.equal((await f.call('POST', '/releases/alpha/newest', { at, token: f.humanToken, body: { release: 'release-9' } })).body.error, 'bad-field');
    assert.deepEqual(f.store.projectReleases('alpha'), []);
    // A tracker that reads no tags says so, on the page and to the button.
    const plain = await f.call('GET', '/pipeline-controls/alpha', { token: f.humanToken });
    assert.equal(plain.body.release.newestProblem, 'this tracker does not read the release tags.');
    assert.equal(plain.body.release.known, false);
  } finally { await f.cleanup(); }
});

test('releases: Spirality\'s own project, a bad name, a roll-back with nowhere to go, someone else and a tracker that cannot tell its own project are refused, writing nothing (SP-265)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'home', name: 'Home', prefix: 'HO', operator: f.human.id });
    const at = await f.serve(f.store, { ownProject: 'home' });
    const own = await f.call('PUT', '/releases/home', { at, body: { release: 'release-1' } });
    assert.equal(own.status, 409);
    assert.equal(own.body.error, 'own-project');
    assert.match(own.body.message, /its lanes always run main/);
    assert.equal((await f.call('POST', '/releases/home/back', { at })).body.error, 'own-project');
    const bad = await f.call('PUT', '/releases/alpha', { at, body: { release: 'v2' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'bad-release');
    assert.equal((await f.call('PUT', '/releases/alpha', { at, body: { release: 'release-1', extra: 1 } })).body.error, 'bad-field');
    const nowhere = await f.call('POST', '/releases/alpha/back', { at });
    assert.equal(nowhere.status, 409);
    assert.equal(nowhere.body.error, 'nothing-to-roll-back-to');
    const someone = f.store.createActor({ kind: 'human', name: 'Someone Else' });
    f.store.addMember({ project: 'alpha', actor: someone.id, by: f.human.id });
    const otherToken = f.store.issueToken(someone.id);
    const other = await f.call('PUT', '/releases/alpha', { at, token: otherToken, body: { release: 'release-1' } });
    assert.equal(other.status, 403);
    assert.equal(other.body.error, 'not-allowed');
    assert.equal((await f.call('GET', '/releases/nope', { at })).status, 404);
    assert.equal((await f.call('GET', '/releases', { at, token: null })).status, 401);
    // The fixture's first server was started with no project config.
    const blind = await f.call('PUT', '/releases/alpha', { body: { release: 'release-1' } });
    assert.equal(blind.status, 503);
    assert.equal(blind.body.error, 'no-own-project');
    assert.deepEqual(f.store.projectReleases('alpha'), []);
  } finally { await f.cleanup(); }
});

// ── Topics (SP-243) ─────────────────────────────────────────────────────────

test('a project\'s topics are made by POST and listed by GET for that project only, newest first; a blank name is refused with 400 and nothing is kept', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const h = (method, path, body) => f.call(method, path, { token: f.humanToken, body });
    assert.deepEqual((await h('GET', '/projects/alpha/topics')).body, { project: 'alpha', topics: [] });
    const made = await h('POST', '/projects/alpha/topics', { name: 'Login', description: 'Signing in' });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.name, 'Login');
    assert.equal(made.body.description, 'Signing in');
    assert.equal(made.body.project, 'alpha');
    assert.equal(made.body.createdByName, 'Operator');
    const second = await h('POST', '/projects/alpha/topics', { name: 'Billing' });
    assert.equal(second.status, 201, second.text);
    assert.equal(second.body.description, '');
    assert.deepEqual((await h('GET', '/projects/alpha/topics')).body.topics.map((t) => t.name), ['Billing', 'Login']);
    assert.deepEqual((await h('GET', '/projects/beta/topics')).body.topics, [], 'another project has its own list');
    for (const body of [{ name: '' }, { name: '   ' }, {}, { name: 7 }]) {
      const r = await h('POST', '/projects/beta/topics', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, 'bad-name');
      assert.match(r.body.message, /a topic needs a name/);
    }
    assert.deepEqual(f.store.listTopics('beta'), [], 'nothing was kept');
  } finally { await f.cleanup(); }
});

test('someone who is not on the project gets the same 404 from both topic calls as from the Docs page\'s call; signed out is 401; nothing is made', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    f.store.addTopic({ project: 'alpha', name: 'Secret plan', actor: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    const auth = { authorization: `Bearer ${vt}` };
    const docs = await fetch(`${base}/projects/alpha/docs`, { headers: auth });
    const docsText = await docs.text();
    assert.equal(docs.status, 404);
    const calls = [
      (p, h) => fetch(`${base}/projects/${p}/topics`, { headers: h }),
      (p, h) => fetch(`${base}/projects/${p}/topics`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Mine' }) }),
    ];
    for (const [i, call] of calls.entries()) {
      const r = await call('alpha', auth);
      const text = await r.text();
      assert.equal(r.status, 404, `call ${i}: ${text}`);
      assert.equal(text, docsText, `call ${i}: the same refusal as the Docs page's call`);
      assert.ok(!text.includes('Secret'), `call ${i} gives nothing away`);
      assert.equal((await call('alpha', {})).status, 401, `call ${i} signed out`);
    }
    assert.deepEqual(f.store.listTopics('alpha').map((t) => t.name), ['Secret plan'], 'nothing was made');
    f.store.addMember({ project: 'alpha', actor: viewer.id, by: f.human.id });
    assert.equal((await fetch(`${base}/projects/alpha/topics`, { headers: auth })).status, 200, 'made a member, they reach it');
  } finally { await f.cleanup(); }
});

// ── Saved tags (SP-309) ─────────────────────────────────────────────────────

test("a project's tags are made by POST and listed by GET with their task counts; a blank name is 400 and a name already listed, in any case, is 409, and nothing is kept", async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'One', status: 'queued', tags: ['tracker'] });
    const h = (method, path, body) => f.call(method, path, { token: f.humanToken, body });
    assert.deepEqual((await h('GET', '/projects/beta/tags')).body, { project: 'beta', tags: [] });
    const made = await h('POST', '/projects/alpha/tags', { name: 'design', description: 'Looks' });
    assert.equal(made.status, 201, made.text);
    assert.deepEqual([made.body.name, made.body.description, made.body.createdByName, made.body.count], ['design', 'Looks', 'Operator', 0]);
    const listed = (await h('GET', '/projects/alpha/tags')).body;
    assert.equal(listed.project, 'alpha');
    assert.deepEqual(listed.tags.map((t) => [t.name, t.count]), [['design', 0], ['tracker', 1]]);
    assert.deepEqual((await h('GET', '/projects/beta/tags')).body.tags, [], 'another project has its own list');
    for (const body of [{ name: '' }, { name: '   ' }, {}, { name: 7 }]) {
      const r = await h('POST', '/projects/beta/tags', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.error, 'bad-name');
      assert.match(r.body.message, /a tag needs a name/);
    }
    for (const name of ['Design', 'TRACKER']) {
      const r = await h('POST', '/projects/alpha/tags', { name });
      assert.equal(r.status, 409, name);
      assert.equal(r.body.error, 'tag-exists');
      assert.match(r.body.message, /^a tag named (design|tracker) already exists in Alpha/);
    }
    assert.deepEqual(f.store.listTags('alpha').map((t) => t.name), ['design', 'tracker'], 'nothing more was kept');
    assert.deepEqual(f.store.listTags('beta'), []);
    const board = (await h('GET', '/projects/alpha/board')).body;
    assert.deepEqual(board.tags, ['design', 'tracker'], "the board offers the saved tag to the List view's Add Tag dropdown");
  } finally { await f.cleanup(); }
});

test('someone who is not on the project gets the same 404 from both tag calls as from the Docs page\'s call; signed out is 401; nothing is made', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    f.store.addTag({ project: 'alpha', name: 'secret-plan', actor: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    const auth = { authorization: `Bearer ${vt}` };
    const docs = await fetch(`${base}/projects/alpha/docs`, { headers: auth });
    const docsText = await docs.text();
    assert.equal(docs.status, 404);
    const calls = [
      (p, h) => fetch(`${base}/projects/${p}/tags`, { headers: h }),
      (p, h) => fetch(`${base}/projects/${p}/tags`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'mine' }) }),
    ];
    for (const [i, call] of calls.entries()) {
      const r = await call('alpha', auth);
      const text = await r.text();
      assert.equal(r.status, 404, `call ${i}: ${text}`);
      assert.equal(text, docsText, `call ${i}: the same refusal as the Docs page's call`);
      assert.ok(!text.includes('secret'), `call ${i} gives nothing away`);
      assert.equal((await call('alpha', {})).status, 401, `call ${i} signed out`);
    }
    assert.deepEqual(f.store.listTags('alpha').map((t) => t.name), ['secret-plan'], 'nothing was made');
  } finally { await f.cleanup(); }
});

test('PATCH and DELETE /projects/:slug/tags/:name rename and delete a tag on every task carrying it (SP-310); a name another tag has is 409; an unknown or other project\'s tag is 404; nothing changes', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const h = (method, path, body) => f.call(method, path, { token: f.humanToken, body });
    const one = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'One', status: 'queued', tags: ['ui'] });
    const two = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Two', status: 'queued', tags: ['ui', 'tracker'] });
    const theirs = f.store.fileTicket({ project: 'beta', actor: f.machine.id, name: 'Theirs', status: 'queued', tags: ['ui', 'a/b'] });
    f.store.addTag({ project: 'alpha', name: 'design', actor: f.human.id });

    const clash = await h('PATCH', '/projects/alpha/tags/ui', { name: 'Design' });
    assert.deepEqual([clash.status, clash.body.error], [409, 'tag-exists'], clash.text);
    for (const [method, path] of [['PATCH', '/projects/alpha/tags/nope'], ['DELETE', '/projects/alpha/tags/nope'], ['PATCH', '/projects/alpha/tags/a%2Fb'], ['DELETE', '/projects/alpha/tags/a%2Fb'], ['DELETE', '/projects/alpha/tags/UI']]) {
      const r = await h(method, path, method === 'PATCH' ? { name: 'Mine' } : undefined);
      assert.deepEqual([r.status, r.body.error], [404, 'unknown-tag'], `${method} ${path}`);
    }
    const blank = await h('PATCH', '/projects/alpha/tags/ui', { name: '  ' });
    assert.deepEqual([blank.status, blank.body.error], [400, 'bad-name']);
    assert.deepEqual(f.store.listTags('alpha').map((t) => [t.name, t.count]), [['design', 0], ['tracker', 1], ['ui', 2]], 'nothing changed');

    const changed = await h('PATCH', '/projects/alpha/tags/ui', { name: 'page', description: 'The page' });
    assert.equal(changed.status, 200, changed.text);
    assert.deepEqual([changed.body.tag.name, changed.body.tag.description, changed.body.tag.count, changed.body.tickets], ['page', 'The page', 2, [one.id, two.id]]);
    const board = (await h('GET', '/projects/alpha/board')).body;
    const tagsOf = (b, id) => b.columns.flatMap((c) => c.tickets).find((t) => t.id === id).tags;
    assert.deepEqual([tagsOf(board, one.id), tagsOf(board, two.id)], [['page'], ['page', 'tracker']], 'both tasks now show the new name');
    assert.deepEqual(f.store.getTicket(theirs.id).tags, ['ui', 'a/b'], "another project's tag is never touched");

    const slash = await h('PATCH', '/projects/beta/tags/a%2Fb', { name: 'c/d' });
    assert.deepEqual([slash.status, slash.body.tag?.name], [200, 'c/d'], 'a name holding a slash is found by its encoded address');

    const gone = await h('DELETE', '/projects/alpha/tags/page');
    assert.equal(gone.status, 200, gone.text);
    assert.deepEqual([gone.body.tag.name, gone.body.tag.count, gone.body.tickets], ['page', 2, [one.id, two.id]]);
    assert.deepEqual((await h('GET', '/projects/alpha/tags')).body.tags.map((t) => t.name), ['design', 'tracker']);
    const after = (await h('GET', '/projects/alpha/board')).body;
    assert.deepEqual([tagsOf(after, one.id), tagsOf(after, two.id)], [[], ['tracker']], 'gone from both tasks');
  } finally { await f.cleanup(); }
});

test('someone who is not on the project gets 404 from renaming or deleting its tag, signed out is 401, and nothing changes (SP-310)', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    f.store.addTag({ project: 'alpha', name: 'secret-plan', actor: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    const auth = { authorization: `Bearer ${vt}` };
    const calls = [
      (h) => fetch(`${base}/projects/alpha/tags/secret-plan`, { method: 'PATCH', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'mine' }) }),
      (h) => fetch(`${base}/projects/alpha/tags/secret-plan`, { method: 'DELETE', headers: h }),
    ];
    for (const [i, call] of calls.entries()) {
      const r = await call(auth);
      const text = await r.text();
      assert.equal(r.status, 404, `call ${i}: ${text}`);
      assert.ok(!text.includes('secret'), `call ${i} gives nothing away`);
      assert.equal((await call({})).status, 401, `call ${i} signed out`);
    }
    assert.deepEqual(f.store.listTags('alpha').map((t) => t.name), ['secret-plan'], 'nothing changed');
  } finally { await f.cleanup(); }
});

test('PATCH and DELETE /projects/:slug/topics/:id change and delete a topic (SP-308); a delete takes it off its tasks; another project\'s topic is 404 and nothing changes', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const h = (method, path, body) => f.call(method, path, { token: f.humanToken, body });
    const login = f.store.addTopic({ project: 'alpha', name: 'Login', description: 'Signing in', actor: f.human.id });
    const theirs = f.store.addTopic({ project: 'beta', name: 'Theirs', actor: f.human.id });
    const one = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'One', status: 'queued' });
    f.store.changeTicket(one.id, { actor: f.human.id, topics: [login.id] });
    assert.equal((await h('GET', '/projects/alpha/topics')).body.topics[0].tickets, 1, 'the list says how many tasks carry it');

    const changed = await h('PATCH', `/projects/alpha/topics/${login.id}`, { name: 'Sign-in', description: 'Getting in' });
    assert.equal(changed.status, 200, changed.text);
    assert.deepEqual([changed.body.name, changed.body.description], ['Sign-in', 'Getting in']);
    const blank = await h('PATCH', `/projects/alpha/topics/${login.id}`, { name: '  ' });
    assert.deepEqual([blank.status, blank.body.error], [400, 'bad-name']);

    for (const [method, path] of [['PATCH', `/projects/alpha/topics/${theirs.id}`], ['DELETE', `/projects/alpha/topics/${theirs.id}`], ['PATCH', `/projects/beta/topics/${login.id}`], ['DELETE', `/projects/beta/topics/${login.id}`], ['DELETE', '/projects/alpha/topics/nope']]) {
      const r = await h(method, path, method === 'PATCH' ? { name: 'Mine' } : undefined);
      assert.deepEqual([r.status, r.body.error], [404, 'unknown-topic'], `${method} ${path}`);
    }
    assert.deepEqual(f.store.listTopics('beta').map((t) => t.name), ['Theirs'], 'nothing changed');
    assert.deepEqual(f.store.listTopics('alpha').map((t) => t.name), ['Sign-in']);

    const gone = await h('DELETE', `/projects/alpha/topics/${login.id}`);
    assert.equal(gone.status, 200, gone.text);
    assert.deepEqual([gone.body.topic.id, gone.body.tickets], [login.id, [one.id]]);
    assert.deepEqual((await h('GET', '/projects/alpha/topics')).body.topics, []);
    const board = (await h('GET', '/projects/alpha/board')).body;
    const ticket = board.columns.flatMap((c) => c.tickets).find((t) => t.id === one.id);
    assert.deepEqual(ticket.topics, [], "the task's Topics cell no longer shows it");
  } finally { await f.cleanup(); }
});

test('someone who is not on the project gets 404 from changing or deleting its topic, signed out is 401, and nothing changes (SP-308)', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    const secret = f.store.addTopic({ project: 'alpha', name: 'Secret plan', actor: f.human.id });
    const viewer = f.store.createActor({ kind: 'human', name: 'Viewer' });
    const vt = f.store.issueToken(viewer.id);
    f.store.setRole({ actor: viewer.id, role: 'viewer', by: f.human.id });
    const auth = { authorization: `Bearer ${vt}` };
    const calls = [
      (h) => fetch(`${base}/projects/alpha/topics/${secret.id}`, { method: 'PATCH', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Mine' }) }),
      (h) => fetch(`${base}/projects/alpha/topics/${secret.id}`, { method: 'DELETE', headers: h }),
    ];
    for (const [i, call] of calls.entries()) {
      const r = await call(auth);
      const text = await r.text();
      assert.equal(r.status, 404, `call ${i}: ${text}`);
      assert.ok(!text.includes('Secret'), `call ${i} gives nothing away`);
      assert.equal((await call({})).status, 401, `call ${i} signed out`);
    }
    assert.deepEqual(f.store.listTopics('alpha').map((t) => t.name), ['Secret plan'], 'nothing changed');
  } finally { await f.cleanup(); }
});

test('/topics is the page itself', async () => {
  const f = await fixture();
  try {
    const base = await f.serve();
    const r = await fetch(`${base}/topics`, { headers: { accept: 'text/html' } });
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<nav class="site" id="site-menu" hidden>/);
  } finally { await f.cleanup(); }
});

test('the API usage rows (SP-398): a loop records one, a session recorded twice is a 409, the list carries totals per model, and a person changes and removes one, each read back', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE' });
    const row = { at: '2026-11-19T18:00:00Z', action: '/loop-build', model: 'claude-opus-5-5', ticket: 'AL-4', input: 10, output: 20, cacheWrite: 30, cacheRead: 40, session: 's1' };
    const made = await f.call('POST', '/projects/alpha/usage', { body: row });
    assert.equal(made.status, 201);
    assert.equal(made.body.total, 100);
    assert.equal((await f.call('POST', '/projects/alpha/usage', { body: row })).status, 409, 'the same session and model twice');
    assert.equal((await f.call('POST', '/projects/alpha/usage', { token: f.humanToken, body: { at: '2026-11-19T19:00:00Z', action: 'Hand-run session', model: 'claude-opus-5-5', output: 5 } })).status, 201);
    await f.call('POST', '/projects/alpha/usage', { body: { ...row, model: 'claude-haiku-5-5', session: 's1', input: 1, output: 0, cacheWrite: 0, cacheRead: 0 } });
    const bad = await f.call('POST', '/projects/alpha/usage', { body: { ...row, session: 's2', project: 'beta' } });
    assert.deepEqual([bad.status, bad.body.error], [400, 'bad-field'], 'a body may not name another project');
    assert.equal((await f.call('POST', '/projects/alpha/usage', { body: { ...row, session: 's3', output: -1 } })).status, 400);
    assert.equal((await f.call('POST', '/projects/alpha/usage', { body: [] })).status, 400);

    // SP-602: an account name is kept when sent, null when not, and a malformed one is a 400.
    const acct = await f.call('POST', '/projects/alpha/usage', { body: { ...row, session: 's9', model: 'claude-sonnet-5-5', account: 'acct_one' } });
    assert.deepEqual([acct.status, acct.body.account], [201, 'acct_one']);
    assert.equal(made.body.account, null);
    assert.equal((await f.call('POST', '/projects/alpha/usage', { body: { ...row, session: 's8', account: 'bad name' } })).status, 400);
    assert.equal((await f.call('PATCH', `/projects/alpha/usage/${acct.body.id}`, { token: f.humanToken, body: { account: 'bad name' } })).status, 400);
    assert.equal((await f.call('PATCH', `/projects/alpha/usage/${acct.body.id}`, { token: f.humanToken, body: { account: 'acct_two' } })).body.account, 'acct_two');
    await f.call('DELETE', `/projects/alpha/usage/${acct.body.id}`, { token: f.humanToken });

    const list = await f.call('GET', '/projects/alpha/usage', { token: f.humanToken });
    assert.equal(list.status, 200);
    assert.ok(list.body.rows.every((r) => r.account === null));
    assert.deepEqual(list.body.rows.map((r) => [r.action, r.model]), [['Hand-run session', 'claude-opus-5-5'], ['/loop-build', 'claude-haiku-5-5'], ['/loop-build', 'claude-opus-5-5']], 'newest first; at the same time, the later recorded first');
    assert.deepEqual(list.body.byModel, [
      { model: 'claude-opus-5-5', actions: 2, input: 10, output: 25, cacheWrite: 30, cacheRead: 40, total: 105 },
      { model: 'claude-haiku-5-5', actions: 1, input: 1, output: 0, cacheWrite: 0, cacheRead: 0, total: 1 },
    ]);
    assert.deepEqual((await f.call('GET', '/projects/beta/usage')).body.rows, []);
    assert.ok(Array.isArray(list.body.byAccount));

    // This week by account: Monday 00:00 Mountain starts the week; a row before it is left out.
    const wk = (iso) => usageWeekStart(Date.parse(iso));
    assert.equal(new Date(wk('2026-12-16T18:00:00Z')).toISOString(), '2026-12-14T07:00:00.000Z', 'winter: Mountain is 7 hours behind');
    assert.equal(new Date(wk('2026-12-14T06:59:00Z')).toISOString(), '2026-12-07T07:00:00.000Z', 'Sunday night is still last week');
    assert.equal(new Date(wk('2026-07-01T12:00:00Z')).toISOString(), '2026-06-29T06:00:00.000Z', 'summer: 6 hours behind');
    const mk = (at, account, total) => ({ at, account, input: total, output: 0, cacheWrite: 0, cacheRead: 0, total });
    assert.deepEqual(usageByAccount([mk('2026-12-15T10:00:00Z', 'acct_a', 10), mk('2026-12-15T11:00:00Z', 'acct_a', 5), mk('2026-12-15T12:00:00Z', null, 30),
      mk('2026-12-14T06:00:00Z', 'acct_b', 99)], Date.parse('2026-12-16T18:00:00Z')).map((a) => [a.account, a.actions, a.total]), [[null, 1, 30], ['acct_a', 2, 15]]);

    const id = made.body.id;
    const changed = await f.call('PATCH', `/projects/alpha/usage/${id}`, { token: f.humanToken, body: { ticket: 'AL-5', output: 200 } });
    assert.deepEqual([changed.status, changed.body.ticket, changed.body.total], [200, 'AL-5', 280]);
    assert.equal((await f.call('PATCH', `/projects/alpha/usage/${id}`, { token: f.humanToken, body: { session: 'x' } })).status, 400, 'a session is set only when recorded');
    assert.equal((await f.call('PATCH', `/projects/beta/usage/${id}`, { token: f.humanToken, body: { output: 1 } })).status, 404, "another project's row");
    assert.equal((await f.call('DELETE', `/projects/alpha/usage/${id}`, { token: f.humanToken })).status, 200);
    assert.equal((await f.call('DELETE', `/projects/alpha/usage/${id}`, { token: f.humanToken })).status, 404, 'already gone');
    assert.equal((await f.call('GET', '/projects/alpha/usage')).body.rows.length, 2);
    assert.equal((await f.call('GET', '/projects/nope/usage')).status, 404);
  } finally { await f.cleanup(); }
});

test('GET /all-projects/topics: every visible project\'s topics and tags, each naming its project; the same tag in two projects stays two rows and a change reaches only its own (SP-789)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    f.store.addTopic({ project: 'alpha', name: 'Login', description: '', actor: f.human.id });
    f.store.addTopic({ project: 'beta', name: 'Billing', description: '', actor: f.human.id });
    f.store.addTag({ project: 'alpha', name: 'ui', description: 'alpha ui', actor: f.human.id });
    f.store.addTag({ project: 'beta', name: 'ui', description: 'beta ui', actor: f.human.id });
    const all = await f.call('GET', '/all-projects/topics', { token: f.humanToken });
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.body.topics.map((t) => [t.name, t.project, t.projectName]).sort(), [['Billing', 'beta', 'Beta'], ['Login', 'alpha', 'Alpha']]);
    assert.deepEqual(all.body.tags.map((t) => [t.name, t.project, t.projectName]), [['ui', 'alpha', 'Alpha'], ['ui', 'beta', 'Beta']], 'one row per project, not merged');
    // Editing and deleting beta's tag leaves alpha's as it was.
    assert.equal((await f.call('PATCH', '/projects/beta/tags/ui', { token: f.humanToken, body: { name: 'ux', description: 'renamed' } })).status, 200);
    let after = await f.call('GET', '/all-projects/topics', { token: f.humanToken });
    assert.deepEqual(after.body.tags.map((t) => [t.name, t.project, t.description]), [['ui', 'alpha', 'alpha ui'], ['ux', 'beta', 'renamed']]);
    assert.equal((await f.call('DELETE', '/projects/beta/tags/ux', { token: f.humanToken })).status, 200);
    after = await f.call('GET', '/all-projects/topics', { token: f.humanToken });
    assert.deepEqual(after.body.tags.map((t) => [t.name, t.project]), [['ui', 'alpha']]);
    // Someone on alpha only sees alpha's rows, and beta is named nowhere.
    const other = f.store.createActor({ kind: 'human', name: 'Other' });
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    const theirs = await f.call('GET', '/all-projects/topics', { token: f.store.issueToken(other.id) });
    assert.equal(theirs.status, 200, theirs.text);
    assert.deepEqual(theirs.body.topics.map((t) => t.project), ['alpha']);
    assert.doesNotMatch(theirs.text, /beta|Beta|Billing/);
    // Someone on no project: empty lists. Signed out: refused.
    const none = f.store.createActor({ kind: 'human', name: 'Nobody Yet' });
    const empty = await f.call('GET', '/all-projects/topics', { token: f.store.issueToken(none.id) });
    assert.deepEqual(empty.body, { topics: [], tags: [] });
    assert.equal((await f.call('GET', '/all-projects/topics', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('GET /all-projects/board: every project an admin or a loop may see, only their own projects for anyone else, each ticket naming its project (SP-402)', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const a = f.store.fileTicket({ project: 'alpha', name: 'In alpha', status: 'queued', actor: f.machine.id });
    const b = f.store.fileTicket({ project: 'beta', name: 'In beta', status: 'queued', actor: f.machine.id });
    // SP-429: Live comes as its count, with no tickets.
    f.store.fileTicket({ project: 'alpha', name: 'Shipped alpha', status: 'live', actor: f.machine.id });
    f.store.fileTicket({ project: 'beta', name: 'Shipped beta', status: 'live', actor: f.machine.id });
    const liveOf = (board) => board.columns.find((c) => c.status === 'Live');
    const ids = (board) => board.columns.flatMap((c) => c.tickets).map((t) => t.id).sort();
    for (const token of [f.humanToken, f.machineToken]) {
      const all = await f.call('GET', '/all-projects/board', { token });
      assert.equal(all.status, 200, all.text);
      assert.equal(all.body.project, null);
      assert.equal(all.body.all, true);
      assert.deepEqual(all.body.columns.map((c) => c.status), ['Requested', 'Rework', 'Queued', 'Building', 'In review', 'Needs your input', 'Ready to launch', 'Live']);
      assert.deepEqual(ids(all.body), [a.id, b.id].sort());
      const queued = all.body.columns.find((c) => c.status === 'Queued').tickets;
      assert.deepEqual(queued.map((t) => [t.id, t.project, t.projectName]).sort(), [[a.id, 'alpha', 'Alpha'], [b.id, 'beta', 'Beta']].sort());
      assert.deepEqual(all.body.projects.map((p) => p.slug), ['alpha', 'beta']);
      assert.equal(liveOf(all.body).count, 2);
      assert.deepEqual(liveOf(all.body).tickets, []);
      assert.doesNotMatch(all.text, /Shipped/);
    }
    // One project's board still lists its Live tickets.
    const alpha = await f.call('GET', '/projects/alpha/board', { token: f.humanToken });
    assert.deepEqual(liveOf(alpha.body).tickets.map((t) => t.name), ['Shipped alpha']);
    // Someone on alpha only: alpha's tickets, never beta's, and beta named nowhere.
    const other = f.store.createActor({ kind: 'human', name: 'Other' });
    const otherToken = f.store.issueToken(other.id);
    f.store.addMember({ project: 'alpha', actor: other.id, by: f.human.id });
    const theirs = await f.call('GET', '/all-projects/board', { token: otherToken });
    assert.equal(theirs.status, 200, theirs.text);
    assert.deepEqual(ids(theirs.body), [a.id]);
    assert.equal(liveOf(theirs.body).count, 1, 'only their own project\'s Live tickets are counted');
    assert.deepEqual(theirs.body.projects.map((p) => p.slug), ['alpha']);
    assert.doesNotMatch(theirs.text, /beta|Beta|In beta/);
    // On no project at all: an empty board, never someone else's.
    const none = f.store.createActor({ kind: 'human', name: 'Nobody Yet' });
    const empty = await f.call('GET', '/all-projects/board', { token: f.store.issueToken(none.id) });
    assert.equal(empty.status, 200);
    assert.deepEqual(ids(empty.body), []);
    // Signed out: refused.
    assert.equal((await f.call('GET', '/all-projects/board', { token: null })).status, 401);
  } finally { await f.cleanup(); }
});

test('delegate: the thread, the events and the people list name the person a delegate acts for, and leave every other actor exactly as it was (SP-522)', async () => {
  const f = await fixture();
  try {
    const { delegate, token } = makeDelegate(f);
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Existing', status: 'queued' });
    const filed = await f.call('POST', '/projects/alpha/tickets', { token, body: { name: 'From Phoebe', description: 'Please look.' } });
    assert.equal(filed.status, 201, filed.text);
    assert.equal((await f.call('POST', `/tickets/${t.id}/comments`, { token, body: { body: 'From the delegate.' } })).status, 201);
    f.store.postComment({ ticket: t.id, author: f.human.id, body: 'From the person.' });
    f.store.postComment({ ticket: t.id, author: f.machine.id, body: 'From a loop.' });

    const { comments } = (await f.call('GET', `/tickets/${t.id}/thread`, { token: f.humanToken })).body;
    const by = (body) => comments.find((c) => c.body === body);
    assert.deepEqual(by('From the delegate.').author.actsFor, { id: f.human.id, name: f.human.name });
    assert.equal(by('From the delegate.').author.name, delegate.name);
    assert.equal(by('From the delegate.').machine, false);
    assert.equal('actsFor' in by('From the person.').author, false, 'a person shows as before');
    assert.equal('actsFor' in by('From a loop.').author, false, 'a machine that is not a delegate shows as before');
    assert.equal(by('From a loop.').machine, true);

    const events = (await f.call('GET', `/tickets/${filed.body.id}/events`, { token: f.humanToken })).body.events;
    assert.ok(events.some((e) => e.actsFor?.id === f.human.id), 'the filing names the person');
    const loopEvents = (await f.call('GET', `/tickets/${t.id}/events`, { token: f.humanToken })).body.events;
    assert.ok(loopEvents.every((e) => !('actsFor' in e)), "a loop's events are as before");

    const people = (await f.call('GET', '/people', { token: f.humanToken })).body;
    assert.deepEqual(people.delegates, [{ id: delegate.id, name: delegate.name, actsFor: { id: f.human.id, name: f.human.name } }]);
    assert.ok(people.people.every((p) => p.id !== delegate.id), 'a delegate is not listed as a person');
  } finally { await f.cleanup(); }
});

test('a browser opening an address with no page, or a data address while signed out, is sent to the front page; callers with a token or no HTML ask keep their JSON', async () => {
  const f = await fixture();
  const s = await signInServer(f);
  try {
    const html = { accept: 'text/html' };
    const get = (path, headers = {}, method = 'GET') => fetch(`${s.base}${path}`, { method, headers, redirect: 'manual' });
    const goesHome = (r, what) => {
      assert.equal(r.status, 302, what);
      assert.equal(r.headers.get('location'), '/', what);
      assert.equal(r.headers.get('cache-control'), 'no-store', what);
      assert.equal(r.headers.get('vary'), 'accept', what);
    };
    // Signed out: old bookmarks, guesses and a real data address all go home.
    for (const path of ['/app-home', '/spirality', '/login', '/no/such/place', '/tickets']) {
      goesHome(await get(path, html), `${path} signed out`);
    }
    goesHome(await get('/app-home', html, 'HEAD'), 'HEAD signed out');
    const front = await get('/', html);
    assert.equal(front.status, 200);
    assert.match(front.headers.get('content-type'), /text\/html/);

    // Signed in with a cookie: a made-up address goes home too; a real one answers as before.
    const cookie = cookieOf((await s.signIn({ email: s.email, password: s.password })).cookie);
    goesHome(await get('/no/such/place', { ...html, cookie }), 'made-up address signed in');
    assert.equal((await get('/me', { cookie })).status, 200);

    // No HTML asked for, or a bearer token: the JSON answers are unchanged.
    for (const path of ['/app-home', '/spirality', '/login']) {
      const r = await get(path);
      assert.equal(r.status, 401, `${path} without text/html`);
      assert.equal((await r.json()).error, 'unauthorized');
    }
    const missing = await get('/no/such/place', { cookie });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'no-such-call');
    const withToken = await get('/app-home', { ...html, authorization: `Bearer ${f.machineToken}` });
    assert.equal(withToken.status, 404);
    const badToken = await get('/app-home', { ...html, authorization: 'Bearer nope' });
    assert.equal(badToken.status, 401);

    // Writes are never sent anywhere.
    const post = await fetch(`${s.base}/app-home`, { method: 'POST', headers: { ...html, ...s.json }, body: '{}', redirect: 'manual' });
    assert.equal(post.status, 401);
  } finally { await s.close(); await f.cleanup(); }
});

test('GET /running names the commit the server started on and keeps it after a later commit', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'tracker-running-'));
  // scratchGit's git() runs in `repo` alone and throws on a refused command (SP-104).
  const git = (...args) => scratchGit.git(repo, ...args);
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'first');
  const first = git('rev-parse', 'HEAD');
  const f = await fixture();
  try {
    const at = await f.serve(f.store, { runningFrom: repo });
    const before = Date.now();
    const got = await f.call('GET', '/running', { at });
    assert.equal(got.status, 200);
    assert.equal(got.body.commit, first);
    assert.match(got.body.commit, /^[0-9a-f]{40}$/);
    assert.ok(!Number.isNaN(Date.parse(got.body.startedAt)) && Date.parse(got.body.startedAt) <= before);
    git('commit', '-q', '--allow-empty', '-m', 'second');
    assert.notEqual(git('rev-parse', 'HEAD'), first);
    assert.deepEqual((await f.call('GET', '/running', { at })).body, got.body);
  } finally { await f.cleanup(); rmSync(repo, { recursive: true, force: true }); }
});

test('GET /running is refused without a sign-in', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('GET', '/running', { token: null })).status, 401);
    assert.equal((await f.call('GET', '/running', { token: 'wrong' })).status, 401);
  } finally { await f.cleanup(); }
});

test('a server started where the commit cannot be read still starts, logs one line and answers commit null', async () => {
  const nowhere = mkdtempSync(join(tmpdir(), 'tracker-nogit-'));
  const f = await fixture();
  try {
    const at = await f.serve(f.store, { runningFrom: nowhere });
    const got = await f.call('GET', '/running', { at });
    assert.equal(got.status, 200);
    assert.equal(got.body.commit, null);
    assert.ok(typeof got.body.startedAt === 'string');
    assert.equal(f.lines.filter((l) => l.startsWith('running commit:')).length, 1);
  } finally { await f.cleanup(); rmSync(nowhere, { recursive: true, force: true }); }
});

test('the Claude account switch route (SP-642): anyone reads it on the home project, only the operator switches, a failure keeps the old account, and no token text is in any answer or log', async () => {
  const SECRET = 'sk-ant-oat01-NEVER-SHOWN';
  const f = await fixture();
  try {
    let value = 'alpha';
    let refuse = false;
    const read = async (cmd, args) => {
      if (args.includes('--only-names')) return { stdout: JSON.stringify({ CLAUDE_CODE_OAUTH_TOKEN_ALPHA: {}, CLAUDE_CODE_OAUTH_TOKEN_BETA: {} }) };
      return { stdout: `${value}\n` };
    };
    const write = { run: async (cmd, args) => { if (refuse) { const e = new Error(SECRET); e.stderr = SECRET; throw e; } value = args.find((a) => a.startsWith('CLAUDE_ACCOUNT=')).slice(15); return { stdout: '' }; } };
    const woken = [];
    const accountSwitch = createAccountSwitch({ project: 'p', config: 'dev', read, write, wake: async (l) => { woken.push(l); return { code: 0, line: 'ok' }; }, log: (l) => f.lines.push(l) });
    const base = await f.serve(f.store, { accountSwitch, ownProject: 'alpha' });
    const call = (m, p, token, body) => f.call(m, p, { token, body, at: base });

    const seen = await call('GET', '/projects/alpha/claude-account', f.humanToken);
    assert.deepEqual([seen.status, seen.body.inUse.account, seen.body.accounts, seen.body.isOperator, seen.body.canSwitch], [200, 'alpha', ['alpha', 'beta'], true, true]);
    const loop = await call('GET', '/projects/alpha/claude-account', f.machineToken);
    assert.deepEqual([loop.body.isOperator, loop.body.canSwitch], [false, false]);
    assert.ok(!('why' in loop.body), 'the reason (which can name a path) goes only to the operator');
    assert.ok('why' in seen.body);

    const denied = await call('POST', '/projects/alpha/claude-account', f.machineToken, { account: 'beta' });
    assert.deepEqual([denied.status, denied.body.error], [403, 'not-operator']);
    assert.equal(value, 'alpha', 'a refused switch changes nothing');

    const missing = await call('POST', '/projects/alpha/claude-account', f.humanToken, { account: 'gamma' });
    assert.deepEqual([missing.status, missing.body.error], [409, 'no-token']);
    refuse = true;
    const failed = await call('POST', '/projects/alpha/claude-account', f.humanToken, { account: 'beta' });
    assert.deepEqual([failed.status, failed.body.error], [502, 'write-refused']);
    assert.equal((await call('GET', '/projects/alpha/claude-account', f.humanToken)).body.inUse.account, 'alpha', 'the old account still shows');
    refuse = false;

    const noSwitch = await call('POST', '/projects/beta/claude-account', f.humanToken, { account: 'beta' });
    assert.ok([404, 409].includes(noSwitch.status), 'a POST for a project with no switch is an error, not a 200');
    if (noSwitch.status === 409) assert.equal(noSwitch.body.error, 'no-account-switch');
    assert.equal(value, 'alpha');

    const done = await call('POST', '/projects/alpha/claude-account', f.humanToken, { account: 'beta' });
    assert.deepEqual([done.status, done.body.inUse.account, done.body.switched], [200, 'beta', 'beta']);
    assert.deepEqual(woken, ['loop-build', 'loop-review', 'loop-intake']);
    for (const text of [seen.text, denied.text, missing.text, failed.text, done.text, f.lines.join('\n')]) assert.ok(!text.includes(SECRET), 'no token text anywhere');
  } finally {
    await f.cleanup();
  }
});

test('POST /tickets/:id/suggest-titles answers three titles, none the current name, and writes nothing (SP-775)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', name: 'Add a title suggester', description: 'Offer better titles: quokka-77', status: 'queued', actor: f.machine.id });
    const six = ['Add a title suggester', 'Suggest better titles beside the ticket title', 'Offer three titles on Task Details', 'Show a star after the ticket title', 'Rename a task from three choices', 'Let the tracker rewrite titles'];
    const good = stubClaude(f.dir, 'star', `process.stdout.write(${JSON.stringify(six.join('\n'))});`);
    const at = await f.serve(f.store, { claudeCommand: good.command, suggestTimeoutMs: 5000 });
    const path = `/tickets/${t.id}/suggest-titles`;
    const before = JSON.stringify([f.store.listTickets('alpha'), f.store.listEvents(t.id)]);
    const ok = await f.call('POST', path, { at, token: f.humanToken, body: {} });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.titles.length, 3);
    assert.equal(new Set(ok.body.titles).size, 3, 'three different titles');
    assert.ok(!ok.body.titles.includes('Add a title suggester'), 'never the current title');
    assert.match(good.seen().input, /quokka-77/, 'the description is what it works from');
    assert.equal(JSON.stringify([f.store.listTickets('alpha'), f.store.listEvents(t.id)]), before, 'nothing written');
    const thread = await f.call('GET', `/tickets/${t.id}/thread`, { at, token: f.humanToken });
    assert.equal(thread.body.canEdit, true);

    // Garbled: a plain refusal, nothing changed. Unknown ticket: 404. No token: 401.
    const bad = stubClaude(f.dir, 'badstar', `process.stdout.write('a\\nb');`);
    const badAt = await f.serve(f.store, { claudeCommand: bad.command, suggestTimeoutMs: 5000 });
    assert.equal((await f.call('POST', path, { at: badAt, body: {} })).status, 502);
    assert.equal((await f.call('POST', '/tickets/AL-999/suggest-titles', { at, body: {} })).status, 404);
    assert.equal((await f.call('POST', path, { at, token: null, body: {} })).status, 401);
  } finally { await f.cleanup(); }
});

test('POST /tickets/:id/suggest-titles is 403 cannot-edit for a viewer, and claude never starts (SP-775)', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', name: 'Add a title suggester', description: 'run:no', status: 'queued', actor: f.machine.id });
    const gate = gatedClaude(f.dir, 'starviewer');
    const at = await f.serve(f.store, { claudeCommand: gate.command, suggestTimeoutMs: 10000 });
    const v = memberOf(f, 'Vera', 'viewer');
    const r = await f.call('POST', `/tickets/${t.id}/suggest-titles`, { at, token: v.token, body: {} });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.body.error, 'cannot-edit');
    const thread = await f.call('GET', `/tickets/${t.id}/thread`, { at, token: v.token });
    assert.equal(thread.body.canEdit, false);
    await new Promise((res) => setTimeout(res, 200));
    assert.deepEqual(gate.started(), [], 'no run started');
  } finally { await f.cleanup(); }
});

// ── Related Tasks route (SP-778) ─────────────────────────────────────────────

test('related-tasks: ranks by words and by the ticket open, names no project the person is not on, and writes nothing', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const mk = (project, name, description = '') => f.store.fileTicket({ project, name, description, status: 'queued', actor: f.human.id });
    const a1 = mk('alpha', 'Colour the console tiles by feature');
    const a2 = mk('alpha', 'Unrelated plumbing', `Waits on: ${a1.id}`);
    const b1 = mk('beta', 'Console tiles colour feature in beta', `Waits on: ${a1.id}`);
    const before = f.store.listTickets('alpha').length;
    // An operator (sees every project): the series crosses into beta, with its project named.
    const seen = await f.call('POST', '/related-tasks', { token: f.humanToken, body: { ticket: a1.id } });
    assert.equal(seen.status, 200, seen.text);
    assert.equal(seen.body.basis, 'ticket');
    assert.deepEqual(seen.body.rows.slice(0, 2).map((r) => [r.id, r.reason, r.projectName]).sort(), [[a2.id, 'Same series', 'Alpha'], [b1.id, 'Same series', 'Beta']].sort());
    // Typed words, and a typed id that is Mentioned first.
    const typed = await f.call('POST', '/related-tasks', { token: f.humanToken, body: { project: 'alpha', description: `console tiles colour, like ${a2.id}` } });
    assert.equal(typed.body.basis, 'words');
    assert.deepEqual(typed.body.rows.map((r) => r.id).slice(0, 2), [a2.id, a1.id]);
    assert.equal(typed.body.rows[0].reason, 'Mentioned');
    // Nothing typed, no ticket: nothing to relate to.
    assert.deepEqual((await f.call('POST', '/related-tasks', { token: f.humanToken, body: {} })).body, { basis: 'none', rows: [] });
    // A person on alpha only never gets a beta ticket, through a series or a typed id.
    const a = memberOf(f, 'Only Alpha');
    const mine = await f.call('POST', '/related-tasks', { token: a.token, body: { ticket: a1.id, description: `colour tiles console ${b1.id}` } });
    assert.equal(mine.status, 200, mine.text);
    assert.ok(mine.body.rows.length > 0);
    assert.ok(mine.body.rows.every((r) => r.project === 'alpha'), mine.text);
    assert.ok(!mine.text.includes(b1.id));
    const wrong = await f.call('POST', '/related-tasks', { token: a.token, body: { project: 'beta' } });
    assert.equal(wrong.status, 404);
    // Refusals: no sign-in, unknown field, a field that is not text.
    assert.equal((await f.call('POST', '/related-tasks', { token: null, body: {} })).status, 401);
    assert.equal((await f.call('POST', '/related-tasks', { token: f.humanToken, body: { nope: 1 } })).status, 400);
    assert.equal((await f.call('POST', '/related-tasks', { token: f.humanToken, body: { name: 5 } })).status, 400);
    assert.equal(f.store.listTickets('alpha').length, before, 'a search writes nothing');
  } finally { await f.cleanup(); }
});

// ── The titles the operator changed (SP-827) ─────────────────────────────────

test('title-examples: only the operator\'s renames, newest first, one per ticket, on projects the caller may see; a title run is sent them', async () => {
  const f = await fixture();
  try {
    f.store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: f.human.id });
    const mk = (project, name) => f.store.fileTicket({ project, name, description: 'words', status: 'queued', actor: f.machine.id });
    const patch = (t, token, name) => f.call('PATCH', `/tickets/${t.id}`, { token, body: { name, ifVersion: f.store.getTicket(t.id).version } });
    const [a, b, c, d] = [mk('alpha', 'Gibberish one'), mk('beta', 'Gibberish two'), mk('alpha', 'Loop name'), mk('alpha', 'Member name')];
    const member = memberOf(f, 'Mel', 'editor');
    for (const [t, token, name] of [[a, f.humanToken, 'First try'], [b, f.humanToken, 'Secret beta title'], [a, f.humanToken, 'Say it plainly'], [c, f.machineToken, 'Loop rename'], [d, member.token, 'Member rename']]) {
      const r = await patch(t, token, name);
      assert.equal(r.status, 200, r.text);
    }
    const all = await f.call('GET', '/title-examples', { token: f.machineToken });
    assert.equal(all.status, 200, all.text);
    assert.deepEqual(all.body.examples.map((e) => [e.ticket, e.from, e.to]), [[a.id, 'Gibberish one', 'Say it plainly'], [b.id, 'Gibberish two', 'Secret beta title']]);
    const theirs = await f.call('GET', '/title-examples', { token: member.token });
    assert.deepEqual(theirs.body.examples.map((e) => e.to), ['Say it plainly'], 'never one from a project they are not on');
    assert.equal((await f.call('GET', '/title-examples', { token: null })).status, 401);
    assert.equal(f.store.titleExamples({ limit: 1 }).length, 1);

    const stub = stubClaude(f.dir, 'examples', `process.stdout.write(${JSON.stringify(['Suggest better titles beside the title', 'Offer three titles on Task Details', 'Show a star after the title', 'Rename a task from three choices'].join('\n'))});`);
    const at = await f.serve(f.store, { claudeCommand: stub.command, suggestTimeoutMs: 5000 });
    const run = await f.call('POST', `/tickets/${d.id}/suggest-titles`, { at, token: member.token, body: {} });
    assert.equal(run.status, 200, run.text);
    assert.match(stub.seen().input, /^Titles the operator changed \(old => new\):\n- Gibberish one => Say it plainly\n\nDescription: words/);
    assert.doesNotMatch(stub.seen().input, /Secret beta/);
  } finally { await f.cleanup(); }
});
