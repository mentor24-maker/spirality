/**
 * `queue --status Requested --unbuilt` through a real tracker server on a
 * temporary database: a Requested ticket with a loop-written "PR opened:" line
 * is dropped and named on the error stream; a person's line, a mid-line one and
 * a ticket whose comments cannot be read all stay; without the flag the list
 * is unchanged (SP-671).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../tracker/store.mjs';
import { startServer } from '../../tracker/server.mjs';

const DOOR = fileURLToPath(new URL('../clickup.mjs', import.meta.url));

/** A tracker with projects alpha and beta. `wrap` may replace the store the server is given. */
async function fixture({ wrap = (s) => s } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'move-door-'));
  const store = openStore(join(dir, 'tracker.db'));
  const human = store.createActor({ kind: 'human', name: 'Dana' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const machineToken = store.issueToken(machine.id);
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: human.id });
  const server = await startServer({ store: wrap(store), port: 0 });
  const url = `http://127.0.0.1:${server.address().port}`;
  const project = join(dir, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'spirality.project.json'), JSON.stringify({
    manifestVersion: 2, workspaceId: '111', spaceId: '222', loopQueueListId: '333',
    operatorUserId: human.id, machineUserId: machine.id,
    githubRepo: 'owner/repo', dopplerProject: 'proj', dopplerConfig: 'dev',
    launchdPrefix: 'com.example', logDir: '~/loop-logs', mergePhrases: ['merge'],
    governancePaths: [], autoMergeLanes: [], operatorName: 'Dane', projectSlug: 'alpha',
    legacyMachinePrefixes: [], projectScripts: {}, tracker: 'api', trackerUrl: url, trackerPrefix: 'AL',
  }));
  return {
    store, human, machine,
    door(args) {
      return new Promise((resolve) => {
        const env = { PATH: process.env.PATH, HOME: process.env.HOME, TRACKER_TOKEN_HAND_RUN: machineToken, CLICKUP_API_TOKEN: 'not-used' };
        const child = spawn(process.execPath, [DOOR, ...args], { cwd: project, env });
        let out = '';
        let err = '';
        child.stdout.on('data', (c) => { out += c; });
        child.stderr.on('data', (c) => { err += c; });
        child.on('close', (code) => resolve({ code, out, err }));
        child.stdin.end();
      });
    },
    async cleanup() {
      await new Promise((r) => server.close(r));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const PR = 'https://github.com/owner/repo/pull/7';

function seed(f) {
  const ask = (name) => f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name, status: 'requested' });
  const built = ask('Built job');
  f.store.postComment({ ticket: built.id, author: f.machine.id, body: `PR opened: ${PR}` });
  const plain = ask('Plain request');
  const quoted = ask('Quoted by a person');
  f.store.postComment({ ticket: quoted.id, author: f.human.id, body: `PR opened: ${PR}` });
  const midLine = ask('Mid-line mention');
  f.store.postComment({ ticket: midLine.id, author: f.machine.id, body: `see also PR opened: ${PR}` });
  return { built, plain, quoted, midLine };
}

const ids = (out) => out.trim().split('\n').filter(Boolean).map((l) => l.split('\t')[0]);

test('--unbuilt drops a ticket with a loop-written PR opened line and names it; a person\'s or mid-line one stays', async () => {
  const f = await fixture();
  try {
    const t = seed(f);
    const r = await f.door(['queue', '--status', 'Requested', '--unbuilt']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(ids(r.out).sort(), [t.plain.id, t.quoted.id, t.midLine.id].sort());
    assert.match(r.err, new RegExp(`skipped ${t.built.id}: already built, PR opened: ${PR}`));
  } finally { await f.cleanup(); }
});

test('without --unbuilt the Requested list is unchanged', async () => {
  const f = await fixture();
  try {
    const t = seed(f);
    const r = await f.door(['queue', '--status', 'Requested']);
    assert.equal(r.code, 0, r.err);
    assert.equal(ids(r.out).length, 4);
    assert.ok(ids(r.out).includes(t.built.id));
    assert.ok(!/already built/.test(r.err));
  } finally { await f.cleanup(); }
});

test('--unbuilt keeps a ticket whose comments cannot be read, and says so', async () => {
  let broken = null;
  const f = await fixture({
    wrap: (store) => new Proxy(store, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target);
        if (prop === 'listComments') return (id, ...rest) => { if (id === broken) throw new Error('boom'); return v.call(target, id, ...rest); };
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }),
  });
  try {
    const t = seed(f);
    broken = t.built.id;
    const r = await f.door(['queue', '--status', 'Requested', '--unbuilt']);
    assert.equal(r.code, 0, r.err);
    assert.ok(ids(r.out).includes(t.built.id), 'an unreadable ticket is kept');
    assert.match(r.err, new RegExp(`kept ${t.built.id}: its comments could not be read`));
  } finally { await f.cleanup(); }
});

test('--unbuilt without --status is refused', async () => {
  const f = await fixture();
  try {
    const r = await f.door(['queue', '--unbuilt']);
    assert.equal(r.code, 2);
    assert.match(r.err, /--unbuilt goes with --status/);
  } finally { await f.cleanup(); }
});

// --not-given-up (SP-724): the intake work check's rule, through the real door.
const pause = () => new Promise((r) => setTimeout(r, 5));
async function say(f, ticket, author, body) { await pause(); f.store.postComment({ ticket, author, body }); }

test('--not-given-up drops a GAVE UP ticket, keeps one Dane answered, a FAILED one, a person\'s note and unreadable comments', async () => {
  let broken = null;
  const f = await fixture({
    wrap: (store) => new Proxy(store, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target);
        if (prop === 'listComments') return (id, ...rest) => { if (id === broken) throw new Error('boom'); return v.call(target, id, ...rest); };
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }),
  });
  try {
    const ask = (name) => f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name, status: 'requested' });
    const gaveUp = ask('Gave up');
    await say(f, gaveUp.id, f.machine.id, 'loop-intake GAVE UP: step 3');
    const answered = ask('Answered');
    await say(f, answered.id, f.machine.id, 'loop-intake GAVE UP: step 3');
    await say(f, answered.id, f.human.id, 'try again');
    const failed = ask('Failed');
    await say(f, failed.id, f.machine.id, 'loop-intake GAVE UP: old');
    await say(f, failed.id, f.human.id, 'again');
    await say(f, failed.id, f.machine.id, 'loop-intake FAILED: step 2');
    const typed = ask('Typed by a person');
    await say(f, typed.id, f.human.id, 'loop-intake GAVE UP: pretend');
    const unreadable = ask('Unreadable');
    await say(f, unreadable.id, f.machine.id, 'loop-intake GAVE UP: x');
    const fresh = ask('Fresh');
    broken = unreadable.id;
    const r = await f.door(['queue', '--status', 'Requested', '--unbuilt', '--not-given-up']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(ids(r.out).sort(), [answered.id, failed.id, typed.id, unreadable.id, fresh.id].sort());
    assert.match(r.err, new RegExp(`skipped ${gaveUp.id}: loop-intake gave up on it`));
    assert.match(r.err, new RegExp(`kept ${unreadable.id}: its comments could not be read`));
    const without = await f.door(['queue', '--status', 'Requested']);
    assert.ok(ids(without.out).includes(gaveUp.id), 'without the flag the list is unchanged');
  } finally { await f.cleanup(); }
});

test('--not-given-up with one given-up ticket lists nothing; without --status it exits 2', async () => {
  const f = await fixture();
  try {
    const t = f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name: 'Only one', status: 'requested' });
    await say(f, t.id, f.machine.id, 'loop-intake GAVE UP: x');
    const r = await f.door(['queue', '--status', 'Requested', '--unbuilt', '--not-given-up']);
    assert.equal(r.code, 0, r.err);
    assert.equal(ids(r.out).length, 0);
    const bad = await f.door(['queue', '--not-given-up']);
    assert.equal(bad.code, 2);
    assert.match(bad.err, /--not-given-up goes with --status/);
  } finally { await f.cleanup(); }
});
