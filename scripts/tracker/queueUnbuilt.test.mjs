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
