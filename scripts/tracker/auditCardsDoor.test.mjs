/**
 * SP-851 through the real door: the monthly audit card, posted with `ask` on a
 * real tracker server (temporary database), is read back for its options from the
 * comment the tracker stored, at every recommendation. `ask` wraps each line in
 * bold, so a stand-in that stores the raw text hides a reader that cannot parse it.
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
import { createRequire } from 'node:module';

const C = createRequire(import.meta.url)('../../lib/auditCards.js');

const DOOR = fileURLToPath(new URL('../clickup.mjs', import.meta.url));

async function fixture({ tracker = 'api' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-class-door-'));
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


for (const [label, rec] of [
  ['A', { level: 'standard', why: '20 pull requests merged since the last audit, 15 or more' }],
  ['B', { level: 'deep', why: '120 pull requests merged since the last audit, 100 or more' }],
  ['C', { level: 'skip', why: 'no pull requests have merged since the last audit' }],
]) {
  test(`a card posted by ask is read back for its options when ${label} is recommended`, async () => {
    const f = await fixture();
    try {
      const filed = await f.door(['task', '--name', 'Decide on the January 2027 audit of Alpha', '--body-file', '-', '--status', 'Queued', '--tags', C.CARD_TAG], 'Body.');
      assert.equal(filed.code, 0, filed.err);
      const id = /Created task (\S+)/.exec(filed.out)[1];
      const text = C.card({ project: 'Alpha', lastAudit: { date: '2026-12-01', level: 'standard' }, merged: 20, rec, link: `http://x.test/t/${id}` });
      const asked = await f.door(['ask', '--task', id, '--status', 'Needs your input', '--body-file', '-'], text);
      assert.equal(asked.code, 0, asked.err);
      const got = await f.door(['comments', '--task', id, '--json']);
      const sent = JSON.parse(got.out).find((c) => String(c.text).includes(C.CARD_MARK));
      assert.ok(sent, 'the stored card comment is found by its mark');
      const opts = C.readCardOptions(sent.text);
      assert.ok(opts, `the stored text must be readable:\n${sent.text}`);
      assert.equal(opts.recommended, label);
      assert.deepEqual(C.parseAnswer('go', opts), label === 'C' ? { ok: true, action: 'skip' } : { ok: true, action: 'run', level: label === 'B' ? 'deep' : 'standard' });
    } finally { await f.cleanup(); }
  });
}
