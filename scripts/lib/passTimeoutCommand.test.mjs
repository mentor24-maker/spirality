import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../tracker/store.mjs';
import { startServer } from '../../tracker/server.mjs';
import { seatsForConfig } from '../../tracker/signins.mjs';
import { validateProjectConfig } from '../../lib/projectConfig.mjs';

/**
 * SP-455. The build runner calls `clickup pass-timeout` after the two-hour
 * limit stops a pass; the door had no such command, so nothing was written
 * and a ticket that kept timing out was never escalated. These run the real
 * door against a scratch tracker, from a project folder whose git directory
 * holds the claim marker, as the runner's pass leaves it.
 */

const DOOR = fileURLToPath(new URL('../clickup.mjs', import.meta.url));

// What run_with_time_limit.sh writes: depth, pid, elapsed, command.
const GATE_STOP = [
  "1\t501\t07:12\t/bin/zsh -c eval 'cd .claude/worktrees/x && TRACKER_TOKEN_LOOP_BUILD=abcdef0123456789secret npm run check:render 2>&1 | tail -40'",
  '2\t601\t07:11\tnpm run check:render',
  '3\t701\t07:10\tnode scripts/check_render.mjs --token Zq9xY8wV7uT6sR5qP4oN3mL2kJ1i',
].join('\n');

async function fixture(t, { refuseComments = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pass-timeout-cmd-'));
  const store = openStore(join(dir, 'tracker.db'));
  const operator = store.createActor({ kind: 'human', name: 'Dana' });
  const raw = {
    manifestVersion: 2, workspaceId: '0', spaceId: '0', loopQueueListId: '0',
    operatorUserId: String(operator.id), machineUserId: '0',
    githubRepo: 'owner/pressplay', dopplerProject: 'pressplay', dopplerConfig: 'dev',
    launchdPrefix: 'com.pressplay', logDir: join(dir, 'logs'), mergePhrases: ['merge'],
    governancePaths: [], autoMergeLanes: [], operatorName: 'Dana', projectSlug: 'pressplay',
    legacyMachinePrefixes: [], projectScripts: {}, trackerPrefix: 'PP', tracker: 'api',
    trackerUrl: 'http://tracker.test',
  };
  const seats = seatsForConfig(validateProjectConfig(raw, { env: {} })).seats;
  const loops = Object.fromEntries(seats.map((s) => [s.secret, store.createActor({ kind: 'machine', name: s.name })]));
  raw.machineUserId = String(loops.TRACKER_TOKEN_LOOP_BUILD.id);
  store.createProject({ slug: 'pressplay', name: 'PressPlay', prefix: 'PP', operator: operator.id });
  // A store whose comment writes are refused, for the failed-write case.
  const served = refuseComments
    ? new Proxy(store, { get: (o, k) => (k === 'postComment' ? () => { throw new Error('refused for the test'); } : o[k]) })
    : store;
  const server = await startServer({ store: served, port: 0 });
  t.after(() => new Promise((r) => server.close(r)));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const folder = join(dir, 'pressplay');
  mkdirSync(folder, { recursive: true });
  assert.equal(spawnSync('git', ['init', '-q', folder]).status, 0, 'git init');
  writeFileSync(join(folder, 'spirality.project.json'), JSON.stringify({ ...raw, trackerUrl: `http://127.0.0.1:${server.address().port}` }));
  const token = store.issueToken(loops.TRACKER_TOKEN_LOOP_BUILD.id);
  const marker = join(folder, '.git', 'loop-pass-claim.json');
  const door = (args) => new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, TRACKER_TOKEN_NAME: 'TRACKER_TOKEN_LOOP_BUILD', TRACKER_TOKEN_LOOP_BUILD: token };
    const child = spawn(process.execPath, [DOOR, ...args], { cwd: folder, env });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end('');
  });
  const ticket = (status = 'building') => store.fileTicket({ project: 'pressplay', actor: loops.TRACKER_TOKEN_LOOP_BUILD.id, status, name: 'Build the poll page' });
  const mark = (task, skill = 'loop-build') => writeFileSync(marker, JSON.stringify({ task, skill, at: new Date().toISOString(), pid: 1 }));
  const snapshot = (text) => { const f = join(dir, `snap-${Math.random()}`); writeFileSync(f, text); return f; };
  const comments = (id) => store.listComments(id).map((c) => c.body ?? c.text ?? c.comment_text ?? '');
  return { dir, store, operator, door, ticket, mark, marker, snapshot, comments };
}

const run = (f, snap, pass = 'loop-build') => f.door(['pass-timeout', '--pass', pass, '--limit', '7200', ...(snap === undefined ? [] : ['--snapshot', snap])]);

test('first stop: one note naming the gate, read back; the ticket stays in Building', async (t) => {
  const f = await fixture(t);
  const tk = f.ticket();
  f.mark(tk.id);
  const r = await run(f, f.snapshot(GATE_STOP));
  assert.equal(r.code, 0, `${r.out}\n${r.err}`);
  assert.match(r.out, new RegExp(`${tk.id} note \\d+ posted \\(read back\\): stop 1`));
  const notes = f.comments(tk.id).filter((c) => c.startsWith('⏱ Time limit:'));
  assert.equal(notes.length, 1);
  assert.match(notes[0], /What it was doing: it was running `npm run check:render` \(7m 12s in\)/);
  assert.equal(f.store.getTicket(tk.id).status, 'building');
});

test('second stop on the same ticket: the card is posted and the ticket is in Needs your input, assigned', async (t) => {
  const f = await fixture(t);
  const tk = f.ticket();
  f.mark(tk.id);
  assert.equal((await run(f, f.snapshot(GATE_STOP))).code, 0);
  const r = await run(f, f.snapshot(GATE_STOP));
  assert.equal(r.code, 0, `${r.out}\n${r.err}`);
  assert.match(r.out, /stop 2/);
  assert.match(r.out, /card \d+ posted, "Building" -> "Needs your input", assigned: Dana \(\d+\) \(read back\)/);
  const after = f.store.getTicket(tk.id);
  assert.equal(after.status, 'needs your input');
  assert.ok(f.comments(tk.id).some((c) => /No instruction of yours caused this hand-off/.test(c)), 'the card is on the ticket');
  assert.equal(existsSync(f.marker), false, 'the hand-off clears the marker, as ask does');
});

test('a token-looking value in a process line is blanked before it reaches the ticket', async (t) => {
  const f = await fixture(t);
  const tk = f.ticket();
  f.mark(tk.id);
  assert.equal((await run(f, f.snapshot(GATE_STOP))).code, 0);
  const note = f.comments(tk.id).find((c) => c.startsWith('⏱ Time limit:'));
  assert.match(note, /TRACKER_TOKEN_LOOP_BUILD=\[hidden\]/);
  assert.match(note, /--token \[hidden\]/);
  assert.doesNotMatch(note, /abcdef0123456789secret|Zq9xY8wV7uT6sR5qP4oN3mL2kJ1i/);
});

test('no marker, another lane\'s marker, or a ticket already handed on: nothing is written, exit 0', async (t) => {
  const f = await fixture(t);
  const tk = f.ticket();
  const none = await run(f, f.snapshot(GATE_STOP));
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /no ticket was held/);
  f.mark(tk.id, 'loop-review');
  const other = await run(f, f.snapshot(GATE_STOP));
  assert.equal(other.code, 0, other.err);
  assert.match(other.out, /no ticket was held by \/loop-build/);
  const moved = f.ticket('in review');
  f.mark(moved.id);
  const on = await run(f, f.snapshot(GATE_STOP));
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /had handed it on/);
  assert.deepEqual(f.comments(tk.id).filter((c) => c.startsWith('⏱')), []);
  assert.deepEqual(f.comments(moved.id).filter((c) => c.startsWith('⏱')), []);
});

test('a missing or empty snapshot is reported as unknown, never as idle', async (t) => {
  const f = await fixture(t);
  const tk = f.ticket();
  f.mark(tk.id);
  assert.equal((await run(f, join(f.dir, 'no-such-snapshot'))).code, 0);
  const tk2 = f.ticket();
  f.mark(tk2.id);
  assert.equal((await run(f, f.snapshot('\n'))).code, 0);
  for (const id of [tk.id, tk2.id]) {
    const note = f.comments(id).find((c) => c.startsWith('⏱ Time limit:'));
    assert.match(note, /what was running under it is unknown/);
    assert.doesNotMatch(note, /gone quiet/);
  }
});

test('a refused write exits non-zero and names the step; so does an unreadable ticket', async (t) => {
  const f = await fixture(t, { refuseComments: true });
  const tk = f.ticket();
  f.mark(tk.id);
  const r = await run(f, f.snapshot(GATE_STOP));
  assert.equal(r.code, 1, `${r.out}\n${r.err}`);
  assert.match(r.err, new RegExp(`step "post the time-out note" FAILED on ${tk.id}`));
  assert.doesNotMatch(r.out, /posted/);
  assert.equal(f.store.getTicket(tk.id).status, 'building');
  f.mark('PP-999');
  const gone = await run(f, f.snapshot(GATE_STOP));
  assert.equal(gone.code, 1);
  assert.match(gone.err, /step "read the ticket" FAILED for PP-999/);
});
