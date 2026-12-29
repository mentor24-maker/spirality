/**
 * The door's `health-report` through a real tracker server on a temporary
 * database: the report is read back before success is said, a bad one is
 * exit 2, a read-back that differs is exit 1, and the endpoint takes a
 * loop's sign-in only.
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
  const dir = mkdtempSync(join(tmpdir(), 'health-door-'));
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
    store, human, machine, url, machineToken,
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

const REPORT = ['health-report', '--check', 'Drive Sign-In', '--state', 'alarm', '--every', '60', '--note', 'refused since 9:02 AM'];

test('health-report saves the report, reads it back and exits 0', async () => {
  const f = await fixture();
  try {
    const r = await f.door(REPORT);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Drive Sign-In\talarm\t/);
    assert.match(r.err, /is alarm, read back\./);
    const [kept] = f.store.healthReports('alpha');
    assert.deepEqual([kept.check, kept.state, kept.note, kept.every, kept.by], ['Drive Sign-In', 'alarm', 'refused since 9:02 AM', 60, f.machine.id]);
    assert.deepEqual(f.store.healthReports('beta'), []);
  } finally { await f.cleanup(); }
});

test('health-report exits 2 on a bad state or a missing --every, saving nothing', async () => {
  const f = await fixture();
  try {
    for (const [args, why] of [
      [['health-report', '--check', 'X', '--state', 'bad', '--every', '60'], /state must be one of/],
      [['health-report', '--check', 'X', '--state', 'ok'], /how often/],
      [['health-report', '--check', 'X', '--state', 'ok', '--every', '1.5'], /how often/],
      [['health-report', '--state', 'ok', '--every', '60'], /needs a name/],
      [['health-report', '--check', 'X', '--state', 'ok', '--every', '60', '--note'], /--note needs/],
    ]) {
      const r = await f.door(args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.err, why);
      assert.equal(r.out, '');
    }
    assert.deepEqual(f.store.healthReports('alpha'), []);
  } finally { await f.cleanup(); }
});

for (const [what, method, broken] of [
  ['the write fails', 'recordHealthReport', () => { throw new Error('disk is full'); }],
  ['the read-back differs', 'healthReports', () => []],
]) {
  test(`health-report exits non-zero with no success line when ${what}`, async () => {
    const f = await fixture({
      wrap: (store) => new Proxy(store, { get: (s, key) => (key === method ? broken : typeof s[key] === 'function' ? s[key].bind(s) : s[key]) }),
    });
    try {
      const r = await f.door(REPORT);
      assert.equal(r.code, 1, r.err);
      assert.equal(r.out, '');
      assert.doesNotMatch(r.err, /, read back\./);
    } finally { await f.cleanup(); }
  });
}

test('the health report endpoint refuses a person', async () => {
  const f = await fixture();
  try {
    const res = await fetch(`${f.url}/health-reports/alpha`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${f.store.issueToken(f.human.id)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ check: 'X', state: 'ok', every: 5 }),
    });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code ?? 'machines-only', 'machines-only');
    assert.deepEqual(f.store.healthReports('alpha'), []);
  } finally { await f.cleanup(); }
});

test('health-reports prints each report with its age and marks a stale one', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.door(REPORT)).code, 0);
    const r = await f.door(['health-reports']);
    assert.equal(r.code, 0, r.err);
    const cells = r.out.trim().split('\t');
    assert.deepEqual(cells.slice(0, 4), ['alpha', 'Drive Sign-In', 'alarm', 'refused since 9:02 AM']);
    assert.match(cells[4], /^\d+ min ago$/);
    assert.equal(cells.length, 5, 'a fresh report is not marked STALE');
    assert.match(r.err, /1 report\(s\) for alpha/);
  } finally { await f.cleanup(); }
});

test('health-reports exits 1 and prints nothing when the reports cannot be read', async () => {
  const f = await fixture({
    wrap: (store) => new Proxy(store, { get: (s, key) => (key === 'healthReports' ? () => { throw new Error('disk gone'); } : typeof s[key] === 'function' ? s[key].bind(s) : s[key]) }),
  });
  try {
    const r = await f.door(['health-reports']);
    assert.notEqual(r.code, 0);
    assert.equal(r.out, '');
    assert.match(r.err, /health reports/);
  } finally { await f.cleanup(); }
});

// ── --clear (SP-845) ────────────────────────────────────────────────────────

test('health-report --clear removes only that check in that project, reads it back and exits 0', async () => {
  const f = await fixture();
  try {
    await f.door(REPORT);
    await f.door(['health-report', '--check', 'Other', '--state', 'ok', '--every', '5']);
    f.store.recordHealthReport({ project: 'beta', check: 'Drive Sign-In', state: 'alarm', note: '', every: 60, actor: f.machine.id });
    const r = await f.door(['health-report', '--check', 'Drive Sign-In', '--clear']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Drive Sign-In\tcleared/);
    assert.match(r.err, /cleared, read back as gone/);
    assert.deepEqual(f.store.healthReports('alpha').map((x) => x.check), ['Other']);
    assert.deepEqual(f.store.healthReports('beta').map((x) => x.check), ['Drive Sign-In']);
  } finally { await f.cleanup(); }
});

test('health-report --clear with nothing there exits 0 and says so, every time', async () => {
  const f = await fixture();
  try {
    for (let i = 0; i < 2; i++) {
      const r = await f.door(['health-report', '--check', 'Production SQL', '--clear']);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /^Production SQL\tnone/);
      assert.match(r.err, /nothing to clear/);
    }
  } finally { await f.cleanup(); }
});

test('health-report --clear is refused (exit 2) with --state, --every or --note, or with no --check, and removes nothing', async () => {
  const f = await fixture();
  try {
    await f.door(REPORT);
    for (const extra of [['--state', 'ok'], ['--every', '5'], ['--note', 'x']]) {
      const r = await f.door(['health-report', '--check', 'Drive Sign-In', '--clear', ...extra]);
      assert.equal(r.code, 2, extra.join(' '));
      assert.equal(r.out, '');
    }
    assert.equal((await f.door(['health-report', '--clear'])).code, 2);
    assert.equal(f.store.healthReports('alpha').length, 1);
  } finally { await f.cleanup(); }
});

for (const [what, method, broken] of [
  ['the delete fails', 'forgetHealthReport', () => { throw new Error('disk is full'); }],
  ['the report is still there on read-back', 'forgetHealthReport', () => ({ project: 'alpha', check: 'Drive Sign-In', cleared: true })],
]) {
  test(`health-report --clear exits non-zero with no success line when ${what}`, async () => {
    const f = await fixture({
      wrap: (store) => new Proxy(store, { get: (s, key) => (key === method ? broken : typeof s[key] === 'function' ? s[key].bind(s) : s[key]) }),
    });
    try {
      await f.door(REPORT);
      const r = await f.door(['health-report', '--check', 'Drive Sign-In', '--clear']);
      assert.equal(r.code, 1, r.err);
      assert.equal(r.out, '');
      assert.doesNotMatch(r.err, /read back as gone/);
    } finally { await f.cleanup(); }
  });
}

test('the clear endpoint refuses a person (403) and a loop sign-in for a project it cannot see', async () => {
  const f = await fixture();
  try {
    await f.door(REPORT);
    const res = await fetch(`${f.url}/health-reports/alpha?check=${encodeURIComponent('Drive Sign-In')}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${f.store.issueToken(f.human.id)}` },
    });
    assert.equal(res.status, 403);
    assert.equal(f.store.healthReports('alpha').length, 1);
    const none = await fetch(`${f.url}/health-reports/nowhere?check=X`, { method: 'DELETE', headers: { authorization: `Bearer ${f.machineToken}` } });
    assert.ok([403, 404].includes(none.status), String(none.status));
  } finally { await f.cleanup(); }
});
