/**
 * SP-501 through the real door: `context-docs` lists a project's Context
 * Documents, saves them checked against their sizes, refuses a short
 * download, and says plainly that ClickUp keeps none. A real tracker server
 * on a temporary database; the short download comes from a stand-in server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../tracker/store.mjs';
import { startServer } from '../../tracker/server.mjs';
import { createClickupTracker, NO_CONTEXT_DOCS_ON_CLICKUP } from './clickupTracker.mjs';

const DOOR = fileURLToPath(new URL('../clickup.mjs', import.meta.url));

function projectDir(dir, url, human, machine) {
  const project = join(dir, 'project');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'spirality.project.json'), JSON.stringify({
    manifestVersion: 2, workspaceId: '111', spaceId: '222', loopQueueListId: '333',
    operatorUserId: human, machineUserId: machine,
    githubRepo: 'owner/repo', dopplerProject: 'proj', dopplerConfig: 'dev',
    launchdPrefix: 'com.example', logDir: '~/loop-logs', mergePhrases: ['merge'],
    governancePaths: [], autoMergeLanes: [], operatorName: 'Dane', projectSlug: 'alpha',
    legacyMachinePrefixes: [], projectScripts: {}, tracker: 'api', trackerUrl: url, trackerPrefix: 'AL',
  }));
  return project;
}

function runDoor(project, token, args) {
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, TRACKER_TOKEN_HAND_RUN: token };
    const child = spawn(process.execPath, [DOOR, ...args], { cwd: project, env });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end('');
  });
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'context-docs-door-'));
  const store = openStore(join(dir, 'tracker.db'));
  const human = store.createActor({ kind: 'human', name: 'Dana' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const token = store.issueToken(machine.id);
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  const server = await startServer({ store, port: 0 });
  const url = `http://127.0.0.1:${server.address().port}`;
  const project = projectDir(dir, url, human.id, machine.id);
  return {
    dir,
    add: (name, text) => store.addProjectDoc({ project: 'alpha', name, type: 'text/plain', bytes: Buffer.from(text), actor: machine.id }),
    door: (args) => runDoor(project, token, args),
    async cleanup() {
      await new Promise((r) => server.close(r));
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('with no documents it says (none), listing and saving', async () => {
  const f = await fixture();
  try {
    const l = await f.door(['context-docs']);
    assert.equal(l.code, 0, l.err);
    assert.match(l.out, /^context-docs: \(none\)$/m);
    const s = await f.door(['context-docs', '--to', join(f.dir, 'out')]);
    assert.equal(s.code, 0, s.err);
    assert.match(s.out, /context-docs: \(none\)/);
  } finally { await f.cleanup(); }
});

test('--to with no folder after it exits 1 and lists nothing', async () => {
  const f = await fixture();
  try {
    f.add('brief.txt', 'hello');
    const r = await f.door(['context-docs', '--to']);
    assert.equal(r.code, 1);
    assert.match(r.err, /--to needs a folder/);
    assert.doesNotMatch(r.out, /context-doc:/);
  } finally { await f.cleanup(); }
});

test('it lists each document with its size and number', async () => {
  const f = await fixture();
  try {
    const a = f.add('brief.txt', 'hello');
    const l = await f.door(['context-docs']);
    assert.equal(l.code, 0, l.err);
    assert.match(l.out, new RegExp(`^context-doc: brief\\.txt \\(5 bytes, doc ${a.id}\\)$`, 'm'));
  } finally { await f.cleanup(); }
});

test('--to saves every document, never over a file already there', async () => {
  const f = await fixture();
  try {
    f.add('brief.txt', 'hello');
    f.add('brief.txt', 'second one');
    const out = join(f.dir, 'out');
    mkdirSync(out);
    writeFileSync(join(out, 'brief.txt'), 'mine');
    const s = await f.door(['context-docs', '--to', out]);
    assert.equal(s.code, 0, s.err);
    assert.equal((s.out.match(/^saved /gm) || []).length, 2);
    assert.equal(readFileSync(join(out, 'brief.txt'), 'utf8'), 'mine');
    const saved = [...s.out.matchAll(/^saved (.+) \((\d+) bytes\)$/gm)];
    const texts = saved.map((m) => readFileSync(m[1], 'utf8')).sort();
    assert.deepEqual(texts, ['hello', 'second one']);
  } finally { await f.cleanup(); }
});

test('a download shorter than the listed size fails the command and names the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-docs-short-'));
  const fake = createServer((req, res) => {
    if (req.url === '/projects/alpha/docs') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ project: 'alpha', docs: [{ id: 7, name: 'big.txt', type: 'text/plain', size: 99 }] }));
    } else {
      res.setHeader('content-type', 'text/plain');
      res.end('short');
    }
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  try {
    const project = projectDir(dir, `http://127.0.0.1:${fake.address().port}`, 1, 2);
    const out = join(dir, 'out');
    const s = await runDoor(project, 'tok', ['context-docs', '--to', out]);
    assert.equal(s.code, 1, s.err);
    assert.match(s.err, /NOT saved big\.txt \(doc 7\): 5 bytes arrived, the tracker lists 99/);
    assert.match(s.err, /did NOT save: big\.txt/);
    assert.equal(existsSync(join(out, 'big.txt')), false);
  } finally {
    await new Promise((r) => fake.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ClickUp keeps no context documents and says so, never (none)', async () => {
  const t = createClickupTracker({ token: 'tok', apiBase: 'http://127.0.0.1:1', log: () => {} });
  for (const out of [await t.listProjectDocs(), await t.downloadProjectDoc(1)]) {
    assert.equal(out.unsupported, true);
    assert.equal(out.json.err, NO_CONTEXT_DOCS_ON_CLICKUP);
  }
});
