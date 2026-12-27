/**
 * SP-795 through the real door: `rename` changes a ticket's name, read back;
 * refuses once a pull request is recorded; warns on a name breaking the title
 * rule. A real tracker server on a temporary database.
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
import { createApiTracker } from './apiTracker.mjs';
import conflictWork from '../../lib/conflictWork.js';

const DOOR = fileURLToPath(new URL('../clickup.mjs', import.meta.url));

async function fixture({ tracker = 'api' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-rename-door-'));
  const store = openStore(join(dir, 'tracker.db'));
  const human = store.createActor({ kind: 'human', name: 'Dana' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const machineToken = store.issueToken(machine.id);
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  const server = await startServer({ store, port: 0 });
  const url = `http://127.0.0.1:${server.address().port}`;
  const project = join(dir, 'project');
  mkdirSync(project);
  writeFileSync(join(project, 'spirality.project.json'), JSON.stringify({
    manifestVersion: 2, workspaceId: '111', spaceId: '222', loopQueueListId: '333',
    operatorUserId: human.id, machineUserId: machine.id,
    githubRepo: 'owner/repo', dopplerProject: 'proj', dopplerConfig: 'dev',
    launchdPrefix: 'com.example', logDir: '~/loop-logs', mergePhrases: ['merge'],
    governancePaths: [], autoMergeLanes: [], operatorName: 'Dane', projectSlug: 'alpha',
    legacyMachinePrefixes: [], projectScripts: {}, tracker, trackerUrl: url, trackerPrefix: 'AL',
  }));
  return {
    store, machine, url, machineToken,
    door(args, stdin = '') {
      return new Promise((resolve) => {
        const env = { PATH: process.env.PATH, HOME: process.env.HOME, TRACKER_TOKEN_HAND_RUN: machineToken, CLICKUP_API_TOKEN: 'not-used' };
        const child = spawn(process.execPath, [DOOR, ...args], { cwd: project, env });
        let out = '';
        let err = '';
        child.stdout.on('data', (c) => { out += c; });
        child.stderr.on('data', (c) => { err += c; });
        child.on('close', (code) => resolve({ code, out, err }));
        child.stdin.end(stdin);
      });
    },
    async cleanup() {
      await new Promise((r) => server.close(r));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function filed(f, name = 'Add a rename command for tickets') {
  return f.store.fileTicket({ project: 'alpha', actor: f.machine.id, name, status: 'queued', description: 'The spec.' }).id;
}

test('rename changes only the name, read back, printing old and new', async () => {
  const f = await fixture();
  try {
    const id = filed(f);
    const before = f.store.getTicket(id);
    const out = await f.door(['rename', '--task', id, '--name', 'Rename tickets with one checked command']);
    assert.equal(out.code, 0, out.err);
    assert.match(out.out, /name "Add a rename command for tickets" -> "Rename tickets with one checked command" \(read back\)/);
    assert.equal(out.err.includes('warning'), false);
    const t = f.store.getTicket(id);
    assert.equal(t.name, 'Rename tickets with one checked command');
    assert.deepEqual([t.status, t.description, t.priority, t.type], [before.status, before.description, before.priority, before.type]);
  } finally { await f.cleanup(); }
});

test('rename refuses once a PR is recorded, naming it, writing nothing', async () => {
  const f = await fixture();
  try {
    const id = filed(f);
    f.store.postComment({ ticket: id, author: f.machine.id, body: 'PR opened: https://github.com/owner/repo/pull/7' });
    const out = await f.door(['rename', '--task', id, '--name', 'Another name entirely here']);
    assert.equal(out.code, 2);
    assert.match(out.err, /pull\/7/);
    assert.equal(f.store.getTicket(id).name, 'Add a rename command for tickets');
  } finally { await f.cleanup(); }
});

test('a 12-word name and a name with a colon are saved with a warning', async () => {
  const f = await fixture();
  try {
    const id = filed(f);
    const long = 'one two three four five six seven eight nine ten eleven twelve';
    const a = await f.door(['rename', '--task', id, '--name', long]);
    assert.equal(a.code, 0, a.err);
    assert.match(a.err, /warning: .*title rule.*task-title\/SKILL\.md/);
    assert.equal(f.store.getTicket(id).name, long);
    const b = await f.door(['rename', '--task', id, '--name', 'Fix it: now']);
    assert.equal(b.code, 0, b.err);
    assert.match(b.err, /warning/);
    assert.equal(f.store.getTicket(id).name, 'Fix it: now');
  } finally { await f.cleanup(); }
});

test('a blank name exits 2; the same name exits 0; both write nothing', async () => {
  const f = await fixture();
  try {
    const id = filed(f);
    const blank = await f.door(['rename', '--task', id, '--name', '   ']);
    assert.equal(blank.code, 2);
    const none = await f.door(['rename', '--task', id]);
    assert.equal(none.code, 2);
    const same = await f.door(['rename', '--task', id, '--name', 'Add a rename command for tickets']);
    assert.equal(same.code, 0, same.err);
    assert.match(same.out, /nothing written/);
    assert.equal(f.store.getTicket(id).name, 'Add a rename command for tickets');
  } finally { await f.cleanup(); }
});
