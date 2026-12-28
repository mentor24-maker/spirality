/**
 * `npm run clickup -- title-examples` (SP-827): prints the operator's renames
 * one per line, says "(none)" with none, and says plainly that ClickUp keeps
 * none. A real tracker server on a temporary database.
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
import { createClickupTracker, NO_TITLE_EXAMPLES_ON_CLICKUP } from './clickupTracker.mjs';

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

test('title-examples prints the old title then the new, and (none) before any', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'title-examples-door-'));
  const store = openStore(join(dir, 'tracker.db'));
  const human = store.createActor({ kind: 'human', name: 'Dana' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  const token = store.issueToken(machine.id);
  const server = await startServer({ store, port: 0 });
  try {
    const project = projectDir(dir, `http://127.0.0.1:${server.address().port}`, human.id, machine.id);
    const none = await runDoor(project, token, ['title-examples']);
    assert.equal(none.code, 0, none.err);
    assert.match(none.out, /title-examples: \(none\)/);
    const t = store.fileTicket({ project: 'alpha', name: 'Gibberish', status: 'queued', actor: machine.id });
    store.changeTicket(t.id, { name: 'Say it plainly', actor: human.id, ifVersion: t.version });
    const some = await runDoor(project, token, ['title-examples']);
    assert.equal(some.code, 0, some.err);
    assert.match(some.out, /^- Gibberish => Say it plainly$/m);
  } finally {
    await new Promise((r) => server.close(r));
    store.close?.();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ClickUp keeps no title examples, and says so', async () => {
  const t = createClickupTracker({ token: 'tok', apiBase: 'http://127.0.0.1:1', log: () => {} });
  const out = await t.listTitleExamples();
  assert.equal(out.unsupported, true);
  assert.equal(out.json.err, NO_TITLE_EXAMPLES_ON_CLICKUP);
});
