// Ready to launch hands over a pull request's database files (SP-534).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openStore } from '../../tracker/store.mjs';
import { startServer } from '../../tracker/server.mjs';
import { sqlBlockFor } from '../lib/operatorCard.mjs';

const DOOR = fileURLToPath(new URL('../clickup.mjs', import.meta.url));
const SHA = 'a'.repeat(40);

const FAKE_GH = `#!/usr/bin/env node
const world = JSON.parse(require('fs').readFileSync(process.env.FAKE_GH_WORLD, 'utf8'));
const a = process.argv.slice(2).join(' ');
const fail = (why) => { process.stderr.write(why); process.exit(1); };
if (a.includes('/pulls/7/files')) {
  if (!world.files) fail('HTTP 502');
  process.stdout.write(JSON.stringify(world.files));
} else if (a.includes('/contents/')) process.stdout.write('-- FEATURE: saving fails until this runs\\n');
else if (a.startsWith('pr view')) process.stdout.write(JSON.stringify({ state: 'OPEN', mergedAt: null, baseRefName: 'main' }));
else fail('unexpected gh ' + a);
`;

const card = (needed) => `@@ASKED
build it
@@CONTEXT
${'word '.repeat(60)}
@@NEEDED
${needed}
Your move: Merge — the pull request is ready.`;

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'launch-sql-'));
  const store = openStore(join(dir, 'tracker.db'));
  const human = store.createActor({ kind: 'human', name: 'Dana' });
  const machine = store.createActor({ kind: 'machine', name: 'Loop' });
  const token = store.issueToken(machine.id);
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id });
  const server = await startServer({ store, port: 0 });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'spirality.project.json'), JSON.stringify({
    manifestVersion: 2, workspaceId: '111', spaceId: '222', loopQueueListId: '333',
    operatorUserId: human.id, machineUserId: machine.id,
    githubRepo: 'owner/repo', dopplerProject: 'proj', dopplerConfig: 'dev',
    launchdPrefix: 'com.example', logDir: '~/loop-logs', mergePhrases: ['merge'],
    governancePaths: [], autoMergeLanes: [], operatorName: 'Dane', projectSlug: 'alpha',
    legacyMachinePrefixes: [], projectScripts: {}, tracker: 'api',
    trackerUrl: `http://127.0.0.1:${server.address().port}`, trackerPrefix: 'AL',
  }));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), FAKE_GH);
  chmodSync(join(bin, 'gh'), 0o755);
  const worldFile = join(dir, 'world.json');
  const { id } = store.fileTicket({ project: 'alpha', actor: machine.id, status: 'in review', name: 'one' });
  store.postComment({ ticket: id, author: machine.id, body: 'PR opened: https://github.com/owner/repo/pull/7' });
  return {
    store, id,
    ask(files, needed) {
      writeFileSync(worldFile, JSON.stringify({ files }));
      return new Promise((resolve) => {
        const env = { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME, TRACKER_TOKEN_HAND_RUN: token, FAKE_GH_WORLD: worldFile };
        const child = spawn(process.execPath, [DOOR, 'ask', '--task', id, '--status', 'Ready to launch', '--operator-asked', '--body-file', '-'], { cwd: dir, env });
        let err = '';
        child.stderr.on('data', (c) => { err += c; });
        child.stdout.resume();
        child.on('close', (code) => resolve({ code, err }));
        child.stdin.end(card(needed));
      });
    },
  };
}

const sqlFile = { filename: 'db/x.sql', status: 'added', changes: 2, contents_url: `https://api.github.com/repos/owner/repo/contents/db/x.sql?ref=${SHA}` };

test('a card without the run block is refused and moves nothing; with it, it launches (SP-534)', async (t) => {
  const f = await fixture(t);
  const refused = await f.ask([sqlFile], 'Merge it.');
  assert.equal(refused.code, 2, refused.err);
  assert.ok(refused.err.includes(sqlBlockFor('db/x.sql', 'owner/repo', SHA)), refused.err);
  assert.match(refused.err, /Saving fails until this runs\./);
  assert.equal(f.store.listComments(f.id).length, 1);
  assert.equal(f.store.getTicket(f.id).status, 'in review');

  const ok = await f.ask([sqlFile], `Run this before you test.\n\n\n${sqlBlockFor('db/x.sql', 'owner/repo', SHA)}\n\n\nThen merge.`);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(f.store.getTicket(f.id).status, 'ready to launch');
});

test('a pull request with no database file launches as before (SP-534)', async (t) => {
  const f = await fixture(t);
  const ok = await f.ask([{ filename: 'a.js', status: 'modified', changes: 1 }], 'Merge it.');
  assert.equal(ok.code, 0, ok.err);
});

test('files that cannot be read refuse, and nothing is posted (SP-534)', async (t) => {
  const f = await fixture(t);
  const r = await f.ask(null, 'Merge it.');
  assert.equal(r.code, 1, r.err);
  assert.match(r.err, /Could not read PR #7's files/);
  assert.equal(f.store.listComments(f.id).length, 1);
  assert.equal(f.store.getTicket(f.id).status, 'in review');
});
