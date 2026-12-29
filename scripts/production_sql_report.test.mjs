// The relay's Production SQL report (SP-684): Spirality reads production
// and writes the reserved health report. The reader and the door are stubbed;
// the shell step runs for real with a stand-in `node`-free scratch checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, reportFor, missingNote, everyMinutes, clearThroughDoor, sayThroughDoor } from './production_sql_report.mjs';
import { readHealthReport, PRODUCTION_SQL_CHECK, MAX_NOTE } from '../lib/healthReport.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const TOKEN = 'sbp_fake_token_value_123';
const REF = 'fakeprojectref456';

const MANIFEST = {
  manifestVersion: 2, workspaceId: '111', spaceId: '222', loopQueueListId: '333', operatorUserId: 444, machineUserId: '555',
  githubRepo: 'owner/repo', dopplerProject: 'proj', dopplerConfig: 'dev', launchdPrefix: 'com.example', logDir: '~/loop-logs',
  mergePhrases: ['merge'], governancePaths: ['CLAUDE.md'], autoMergeLanes: [], operatorName: 'Dana', projectSlug: 'example',
  legacyMachinePrefixes: [], projectScripts: {},
};
const PSQL = { history: 'supabase-migrations', dopplerProject: 'p', dopplerConfig: 'prd', tokenKey: 'TOKEN_NAME', refKey: 'REF_NAME' };

function projectWith(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'psql-report-'));
  writeFileSync(join(dir, 'spirality.project.json'), JSON.stringify({ ...MANIFEST, ...extra }));
  return dir;
}

/** Stubs: the reader's answer and the door, recording what each saw. */
function harness({ ran = ['1', '2'], files = ['1_a.sql', '2_b.sql'], query, doorCode = 0, doorSaid = '', clearCode = 0, clearSaid = 'Production SQL\tcleared' } = {}) {
  const lines = [];
  const sent = [];
  const cleared = [];
  const deps = {
    log: (l) => lines.push(l),
    err: (l) => lines.push(l),
    reader: {
      readDir: () => files,
      getSecret: async (name) => (name === 'TOKEN_NAME' ? TOKEN : REF),
      query: query ?? (async () => ran.map((version) => ({ version }))),
    },
    say: (report) => { sent.push(report); return { code: doorCode, said: doorSaid }; },
    clear: () => { cleared.push(PRODUCTION_SQL_CHECK); return { code: clearCode, said: clearSaid }; },
  };
  return { lines, sent, cleared, deps };
}
const run = (dir, h, extra = []) => main(['--project', dir, '--every-seconds', '600', ...extra], h.deps);

test('missing files: an alarm naming them, every 10 minutes, and it passes the door\'s own rule', async () => {
  const dir = projectWith({ sqlPaths: ['db'], productionSql: PSQL });
  const h = harness({ ran: ['1'] });
  assert.equal(await run(dir, h), 0);
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.sent[0], { state: 'alarm', note: '1 database file not on production: db/2_b.sql', every: 10 });
  assert.ok(readHealthReport({ check: PRODUCTION_SQL_CHECK, ...h.sent[0] }).report, 'the door would accept it');
  assert.match(h.lines.join('\n'), /alarm, saved and read back/);
});

test('ok: only when production was read and nothing is missing', async () => {
  const dir = projectWith({ sqlPaths: ['db'], productionSql: PSQL });
  const h = harness();
  assert.equal(await run(dir, h), 0);
  assert.equal(h.sent[0].state, 'ok');
  assert.ok(readHealthReport({ check: PRODUCTION_SQL_CHECK, ...h.sent[0] }).report);
});

test('cannot tell: a warn carrying the reason, never an ok', async () => {
  const dir = projectWith({ sqlPaths: ['db'], productionSql: PSQL });
  const h = harness({ query: async () => { throw new Error('production answered HTTP 503'); } });
  assert.equal(await run(dir, h), 0);
  assert.equal(h.sent[0].state, 'warn');
  assert.match(h.sent[0].note, /^could not read production: .*HTTP 503/);
});

test('a database folder with no reader settings is a warn, not silence and not ok', async () => {
  const dir = projectWith({ sqlPaths: ['db'] });
  const h = harness();
  await run(dir, h);
  assert.equal(h.sent[0].state, 'warn');
  assert.match(h.sent[0].note, /no reader settings/);
});

test('a project with no database folder clears its old report and sends no ok', async () => {
  const dir = projectWith();
  const h = harness();
  assert.equal(await run(dir, h), 0);
  assert.equal(h.sent.length, 0, 'no ok, no warn: production was not read');
  assert.deepEqual(h.cleared, [PRODUCTION_SQL_CHECK]);
  const out = h.lines.join('\n');
  assert.match(out, /old report was cleared and read back as gone/);
  assert.doesNotMatch(out, /production was read|saved and read back/);
});

test('with no old report to clear, the run exits 0 and says so', async () => {
  const dir = projectWith();
  const h = harness({ clearSaid: 'Production SQL\tnone' });
  assert.equal(await run(dir, h), 0);
  assert.match(h.lines.join('\n'), /no old report to clear/);
});

test('a clear that fails exits 1 with a FAILED line and no success line', async () => {
  const dir = projectWith();
  const h = harness({ clearCode: 1, clearSaid: 'health-report FAILED — still there after the clear' });
  assert.equal(await run(dir, h), 1);
  const out = h.lines.join('\n');
  assert.match(out, /production-sql: FAILED/);
  assert.doesNotMatch(out, /cleared and read back/);
});

test('the door is started for the --project folder, not whatever SPIRALITY_PROJECT names', () => {
  const bin = mkdtempSync(join(tmpdir(), 'psql-report-'));
  const seen = join(bin, 'seen.txt');
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "$SPIRALITY_PROJECT" >> "${seen}"\necho cleared\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  const saved = { PATH: process.env.PATH, SPIRALITY_PROJECT: process.env.SPIRALITY_PROJECT };
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.SPIRALITY_PROJECT = '/some/other/project';
  try {
    assert.equal(clearThroughDoor({ cwd: bin, project: '/the/named/project' }).code, 0);
    assert.equal(sayThroughDoor({ state: 'ok', every: 5, note: 'n' }, { cwd: bin, project: '/the/named/project' }).code, 0);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.SPIRALITY_PROJECT === undefined) delete process.env.SPIRALITY_PROJECT; else process.env.SPIRALITY_PROJECT = saved.SPIRALITY_PROJECT;
  }
  assert.deepEqual(readFileSync(seen, 'utf8').trim().split('\n'), ['/the/named/project', '/the/named/project']);
});

test('a dry run for a project with no database folder says what it would clear and clears nothing', async () => {
  const dir = projectWith();
  const h = harness();
  assert.equal(await run(dir, h, ['--dry-run']), 0);
  assert.equal(h.cleared.length, 0);
  assert.match(h.lines.join('\n'), /would clear any old "Production SQL" report/);
});

test('a manifest that cannot be read clears nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'psql-report-'));
  writeFileSync(join(dir, 'spirality.project.json'), '{ not json');
  const h = harness();
  assert.equal(await run(dir, h), 2);
  assert.equal(h.cleared.length, 0);
});

test('"cannot tell" clears nothing: a database folder with no reader settings, or an unreadable production', async () => {
  for (const extra of [{ sqlPaths: ['db'] }, { sqlPaths: ['db'], productionSql: PSQL }]) {
    const h = harness({ query: async () => { throw new Error('production answered HTTP 503'); } });
    await run(projectWith(extra), h);
    assert.equal(h.cleared.length, 0);
    assert.equal(h.sent[0].state, 'warn');
  }
});

test('a stale alarm with no new run still shows: the reader of reports clears nothing by age', async () => {
  const { productionSqlWaiting } = await import('../lib/healthReport.mjs');
  const old = { check: PRODUCTION_SQL_CHECK, state: 'alarm', note: '1 database file not on production: db/x.sql', every: 10, at: 1_000, okAt: null };
  const w = productionSqlWaiting([old], 1_000 + 30 * 24 * 3600 * 1000);
  assert.equal(w.stale, true);
  assert.match(w.note, /not on production/);
});

test('a report that fails to save says so, never a success line', async () => {
  const dir = projectWith({ sqlPaths: ['db'], productionSql: PSQL });
  const h = harness({ doorCode: 1, doorSaid: 'health-report FAILED — did not read back as sent' });
  assert.equal(await run(dir, h), 1);
  const out = h.lines.join('\n');
  assert.match(out, /production-sql: FAILED/);
  assert.match(out, /did not read back/);
  assert.doesNotMatch(out, /saved and read back/);
});

test('a dry run prints what it would say and writes nothing', async () => {
  const dir = projectWith({ sqlPaths: ['db'], productionSql: PSQL });
  const h = harness({ ran: [] });
  assert.equal(await run(dir, h, ['--dry-run']), 0);
  assert.equal(h.sent.length, 0);
  assert.match(h.lines.join('\n'), /would report alarm/);
});

test('no secret value reaches a note or a log line', async () => {
  const dir = projectWith({ sqlPaths: ['db'], productionSql: PSQL });
  const h = harness({ query: async () => { throw new Error(`rejected ${TOKEN} for ${REF}`); } });
  await run(dir, h);
  const everything = JSON.stringify([h.sent, h.lines]);
  assert.ok(!everything.includes(TOKEN) && !everything.includes(REF));
  assert.match(h.sent[0].note, /\[hidden\]/);
});

test('--every follows the relay\'s own gap, rounded up to whole minutes', () => {
  assert.equal(everyMinutes(600), 10);
  assert.equal(everyMinutes(61), 2);
  assert.equal(everyMinutes(60), 1);
  assert.equal(everyMinutes(86400), 1440);
});

test('a missing-file note stays within the door\'s limit, giving a count when the paths do not all fit', () => {
  const many = Array.from({ length: 40 }, (_, i) => `supabase/migrations/2026122100${String(i).padStart(4, '0')}_some_long_name.sql`);
  const note = missingNote(many);
  assert.ok(note.length <= MAX_NOTE, `${note.length} chars`);
  assert.match(note, /^40 database files not on production: supabase\/migrations\/.*, and \d+ more$/);
  assert.ok(readHealthReport({ check: PRODUCTION_SQL_CHECK, state: 'alarm', note, every: 10 }).report);
  assert.equal(missingNote(['a.sql', 'b.sql']), '2 database files not on production: a.sql, b.sql');
});

test('a reason longer than the limit is cut to fit, on one line', () => {
  const r = reportFor({ state: 'cannot-tell', reason: `x\ny${'z'.repeat(500)}` });
  assert.ok(r.note.length <= MAX_NOTE);
  assert.doesNotMatch(r.note, /\n/);
  assert.ok(readHealthReport({ check: PRODUCTION_SQL_CHECK, state: r.state, note: r.note, every: 10 }).report);
});

test('no project name, id or path in the code', () => {
  for (const f of ['production_sql_report.mjs', 'lib/relay_production_sql.sh']) {
    const src = readFileSync(join(HERE, f), 'utf8');
    assert.doesNotMatch(src, /starcaster|wavecenter|reel.?spinner/i, f);
  }
});

// ── the shell step ──────────────────────────────────────────────────────────

function scratchStep({ withScript = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'relay-psql-'));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'bin'));
  copyFileSync(join(HERE, 'run_with_time_limit.sh'), join(repo, 'scripts', 'run_with_time_limit.sh'));
  writeFileSync(join(repo, 'bin', 'node'), `#!/bin/sh\necho "$*" >> "${join(repo, 'calls')}"\nexit "\${NODE_EXIT:-0}"\n`);
  chmodSync(join(repo, 'bin', 'node'), 0o755);
  writeFileSync(join(repo, 'calls'), '');
  if (withScript) writeFileSync(join(repo, 'scripts', 'production_sql_report.mjs'), '');
  return { repo, calls: () => readFileSync(join(repo, 'calls'), 'utf8').split('\n').filter(Boolean) };
}
const step = (s, args = [], env = {}) => spawnSync('bash', ['-c', 'source "$1"; shift; run_relay_production_sql "$@"; echo "returned $?"', 'x', join(HERE, 'lib', 'relay_production_sql.sh'), s.repo, '/the/project', '30', '600', ...args], {
  encoding: 'utf8', env: { ...process.env, PATH: `${join(s.repo, 'bin')}:${process.env.PATH}`, ...env },
});

test('the step runs the report script for the project with the relay\'s gap, and passes --dry-run on', () => {
  const s = scratchStep();
  const r = step(s);
  assert.deepEqual(s.calls(), ['scripts/production_sql_report.mjs --project /the/project --every-seconds 600']);
  assert.match(r.stdout, /returned 0/);
  const d = scratchStep();
  step(d, ['--dry-run']);
  assert.match(d.calls()[0], /--dry-run$/);
});

test('a failing report is named with its exit code and never fails the relay', () => {
  const r = step(scratchStep(), [], { NODE_EXIT: '1' });
  assert.match(r.stdout, /\[relay\] production-sql FAILED \(exit 1;/);
  assert.match(r.stdout, /returned 0/);
});

test('a release without the script says so in one line and runs nothing', () => {
  const s = scratchStep({ withScript: false });
  const r = step(s);
  assert.match(r.stdout, /production-sql: not run: this Spirality release has no production_sql_report\.mjs yet/);
  assert.equal(s.calls().length, 0);
  assert.match(r.stdout, /returned 0/);
});

test('run_relay.sh sources the step and runs it after the application checks, before the END line', () => {
  const sh = readFileSync(join(REPO, 'scripts', 'run_relay.sh'), 'utf8');
  assert.match(sh, /source "\$REPO\/scripts\/lib\/relay_production_sql\.sh"/);
  const at = sh.indexOf('run_relay_production_sql "$RUN_DIR"');
  assert.ok(at > sh.indexOf('run_relay_app_checks "$CHECKS_LIMIT"'), 'after the application checks');
  assert.ok(at < sh.lastIndexOf('END relay —'), 'before the END line');
});
