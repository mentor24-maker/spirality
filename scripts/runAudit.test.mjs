/**
 * scripts/run_audit.sh (SP-862), run for real with a stand-in `claude`, a stand-in
 * Doppler and a stand-in door, so nothing reaches Claude, Doppler or a tracker.
 * Each test is one way a run can end; the ticket the stand-in door holds says how.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as R from './lib/auditRun.mjs';

const A = createRequire(import.meta.url)('../lib/auditReport.js');
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'run_audit.sh');
const START = Date.now() - 90_000;

const GOOD = A.reportDescription({
  scope: A.scopeLine({ level: 'light', project: 'demo', from: 'abc1234', to: 'def4567', date: '2026-12-29', took: 'unknown' }),
  body: 'Bottom line.\n\n### 1. Fix thing\nLens: Correctness\n',
  findings: 1,
});

/** Builds a scratch world and runs the script in it. `claudeBody` is the stand-in claude's shell body. */
function world(t, claudeBody, { limit = '30', extraEnv = {}, realProbe = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'run-audit-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const logs = join(root, 'logs');
  mkdirSync(logs);
  const project = join(root, 'project');
  mkdirSync(project);
  // The run reads the project's name from its manifest (its folder's name can differ).
  const real = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'spirality.project.json'), 'utf8'));
  writeFileSync(join(project, 'spirality.project.json'), JSON.stringify({ ...real, projectSlug: 'demo', trackerUrl: 'http://tracker.test:1/' }));
  const codeDir = join(root, 'release');
  mkdirSync(join(codeDir, 'commands', 'audit'), { recursive: true });
  writeFileSync(join(codeDir, 'commands', 'audit', 'SKILL.md'), '# audit\n');
  writeFileSync(join(root, 'no-usage.txt'), '');
  const state = join(root, 'ticket.json');
  writeFileSync(state, JSON.stringify({ body: A.runningDescription({ level: 'light', when: new Date(START) }), status: 'queued', cards: [] }));
  // The stand-in door: get, describe and ask on one ticket held in a file.
  const door = join(root, 'door.mjs');
  writeFileSync(door, `
import { readFileSync, writeFileSync } from 'node:fs';
const f = process.env.AUDIT_TEST_STATE;
const st = JSON.parse(readFileSync(f, 'utf8'));
const a = process.argv.slice(2);
const flag = (n) => a[a.indexOf('--' + n) + 1];
if (a[0] === 'get') { console.log('id: DM-7\\nstatus: ' + st.status + '\\n---\\n' + st.body); process.exit(0); }
if (a[0] === 'describe') { st.body = readFileSync(flag('body-file'), 'utf8'); writeFileSync(f, JSON.stringify(st)); process.exit(0); }
if (a[0] === 'ask') { st.status = 'needs your input'; st.cards.push(readFileSync(flag('body-file'), 'utf8')); writeFileSync(f, JSON.stringify(st)); process.exit(0); }
process.exit(1);
`);
  writeFileSync(join(root, 'report.md'), GOOD);
  const claude = join(root, 'claude');
  writeFileSync(claude, `#!/bin/bash\n${claudeBody}\n`);
  chmodSync(claude, 0o755);
  const doppler = join(root, 'doppler');
  writeFileSync(doppler, '#!/bin/bash\necho "Doppler Error: stand-in" >&2\nexit 1\n');
  chmodSync(doppler, 0o755);
  const log = join(logs, 'audit-dm-7.log');
  R.acquire(logs, { pid: 1, adopted: false, startedAt: START, folder: project, slug: 'demo', level: 'light', ticket: 'DM-7', link: 'http://t.test/t/DM-7', log });
  const alarms = join(root, 'alarms');
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, AUDIT_LOG_DIR: logs, AUDIT_TEST_DOOR: door, AUDIT_TEST_STATE: state,
    AUDIT_TEST_ALARM_FILE: alarms, CLAUDE_BIN: claude, DOPPLER_BIN: doppler, AUDIT_LIMIT_SECONDS: limit,
    LOOP_PASS_TMP_PARENT: join(root, 'passes'), RUN_WITH_TIME_LIMIT_POLL: '1', RUN_WITH_TIME_LIMIT_GRACE: '2', AUDIT_ROOT: root,
    // The usage check runs the stand-in claude unless it is told what to read: nothing over the cutoff.
    USAGE_PROBE_SETTINGS: 'usage.stop-at=95', USAGE_PROBE_OUTPUT: join(root, 'no-usage.txt'),
    ...extraEnv,
  };
  if (realProbe) delete env.USAGE_PROBE_OUTPUT; // the usage check runs the stand-in claude itself
  const go = () => spawnSync('/bin/bash', [SCRIPT, '--project', project, '--level', 'light', '--ticket', 'DM-7', '--code-dir', codeDir, '--log', log], { encoding: 'utf8', env, timeout: 120_000 });
  const ticket = () => JSON.parse(readFileSync(state, 'utf8'));
  return { root, logs, log, go, ticket, alarms: () => (existsSync(alarms) ? readFileSync(alarms, 'utf8') : ''), passes: join(root, 'passes') };
}

// The stand-in pass hands the door a report the test wrote beforehand (world() puts it at $AUDIT_ROOT/report.md).
const WRITE_REPORT = () => 'cp "$AUDIT_ROOT/report.md" "$TMPDIR/report.md"; node "$AUDIT_TEST_DOOR" describe --task DM-7 --body-file "$TMPDIR/report.md"';

test('a finished run: the report passes the check, the ticket goes to Dane, nothing is left behind', (t) => {
  const w = world(t, `echo "args: $*" > "$AUDIT_ROOT/args"; ${WRITE_REPORT()}`);
  const r = w.go();
  assert.equal(r.status, 0, r.stdout + r.stderr + (existsSync(w.log) ? readFileSync(w.log, 'utf8') : ''));
  const tk = w.ticket();
  assert.equal(tk.status, 'needs your input');
  assert.match(tk.body.split('\n')[0], /^Scope: level light; .*; took /);
  assert.match(tk.cards[0], /File the recommended findings/);
  assert.equal(w.alarms(), '');
  assert.equal(R.readLock(w.logs), null, 'the lock is freed');
  assert.deepEqual(existsSync(w.passes) ? readdirSync(w.passes) : [], [], 'the pass folder is removed');
  const seen = readFileSync(join(w.root, 'args'), 'utf8');
  assert.match(seen, /-p Run an audit with nobody to ask/);
  assert.match(seen, /--disallowedTools Edit NotebookEdit/);
  assert.match(seen, /--session-id [0-9a-f]{8}-[0-9a-f-]{27}/, 'the run has its own session id, so its usage can be recorded');
  const allowed = seen.split('--allowedTools')[1].split('--disallowedTools')[0];
  assert.doesNotMatch(allowed, /\bEdit\b/, 'Edit is not among the allowed tools');
  assert.match(seen, /--allowedTools Bash Write Read Glob Grep Task TodoWrite WebFetch/);
  assert.match(readFileSync(w.log, 'utf8'), /time limit 30s/);
});

test('an audit started with ANTHROPIC_API_KEY in its environment hands it to neither its usage check nor the audit (SP-891)', (t) => {
  const KEY = 'sk-ant-paid-VALUE-1234';
  const w = world(t, `echo "ANTHROPIC_API_KEY=[\${ANTHROPIC_API_KEY-unset}] args: $*" >> "$AUDIT_ROOT/seen"; ${WRITE_REPORT()}`, { extraEnv: { ANTHROPIC_API_KEY: KEY }, realProbe: true });
  const r = w.go();
  assert.equal(r.status, 0, r.stdout + r.stderr + (existsSync(w.log) ? readFileSync(w.log, 'utf8') : ''));
  const text = readFileSync(join(w.root, 'seen'), 'utf8');
  const seen = text.split('\n').filter((l) => l.startsWith('ANTHROPIC_API_KEY='));
  assert.ok(!text.includes(KEY));
  assert.ok(seen.length >= 2, `the usage check and the audit both ran the stand-in claude: ${seen.join(' | ')}`);
  for (const line of seen) assert.match(line, /^ANTHROPIC_API_KEY=\[unset\] /);
  assert.ok(!readFileSync(w.log, 'utf8').includes(KEY), 'the key is never in the log');
});

test('a pass that exits non-zero fails the run: first line, card, alarm, lock freed, folder removed', (t) => {
  const w = world(t, 'echo "something broke"; exit 7');
  assert.equal(w.go().status, 0);
  const tk = w.ticket();
  assert.match(tk.body.split('\n')[0], /^AUDIT FAILED: .*the Claude pass exited with code 7/);
  assert.equal(tk.status, 'needs your input');
  assert.match(w.alarms(), /audit light of demo \(DM-7\)/);
  assert.equal(R.readLock(w.logs), null);
  assert.deepEqual(existsSync(w.passes) ? readdirSync(w.passes) : [], []);
});

test('a run past its time limit is stopped and says so', (t) => {
  const w = world(t, 'sleep 60', { limit: '2' });
  assert.equal(w.go().status, 0);
  assert.match(w.ticket().body.split('\n')[0], /^AUDIT FAILED: .*stopped at its 1-hour time limit/);
  assert.match(w.alarms(), /time limit/);
});

test('a pass that wrote no report is an incomplete run', (t) => {
  const w = world(t, 'echo "I looked around"');
  assert.equal(w.go().status, 0);
  assert.match(w.ticket().body.split('\n')[0], /filed an incomplete report: the first line still says the audit is running/);
  assert.match(w.alarms(), /incomplete report/);
});

test('a usage limit is named as such in the first line', (t) => {
  const w = world(t, 'echo "Claude usage limit reached. Your limit will reset at 3pm."; exit 1');
  assert.equal(w.go().status, 0);
  assert.match(w.ticket().body.split('\n')[0], /^AUDIT FAILED: .*met a Claude usage limit/);
});

test('a short level name that is not one is refused at once', (t) => {
  const w = world(t, 'exit 0');
  const r = spawnSync('/bin/bash', [SCRIPT, '--project', w.root, '--level', 'heavy', '--ticket', 'DM-7', '--code-dir', w.root, '--log', w.log], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not a level/);
});

test('a good report written before the time limit stopped the pass is still handed over', (t) => {
  const w = world(t, `${WRITE_REPORT()}; sleep 60`, { limit: '3' });
  assert.equal(w.go().status, 0);
  const tk = w.ticket();
  assert.equal(tk.status, 'needs your input');
  assert.doesNotMatch(tk.body.split('\n')[0], /^AUDIT FAILED/);
  assert.match(tk.cards[0], /File the recommended findings/);
  assert.equal(w.alarms(), '');
  assert.equal(R.readLock(w.logs), null);
});

test('an account past the usage cutoff starts no Claude pass: the run ends as a usage-limit failure', (t) => {
  const w = world(t, 'echo ran > "$AUDIT_ROOT/claude-ran"; exit 0');
  const resets = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(join(w.root, 'no-usage.txt'), `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.99, resetsAt: resets } } } })}\n`);
  assert.equal(w.go().status, 0);
  assert.equal(existsSync(join(w.root, 'claude-ran')), false, 'Claude was never started');
  assert.match(w.ticket().body.split('\n')[0], /^AUDIT FAILED: .*met a Claude usage limit/);
  assert.match(readFileSync(w.log, 'utf8'), /NOT STARTED/);
  assert.equal(R.readLock(w.logs), null);
});
