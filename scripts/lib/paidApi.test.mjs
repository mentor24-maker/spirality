// The paid API key (SP-891): the sign-in gate in scripts/lib/lane_signin.sh, the
// failure reader in scripts/lib/paidApi.mjs, the stand-down that does not hold
// a pass on the key, and the runner's rule that no other pass ever receives
// ANTHROPIC_API_KEY. Stand-ins for the secret store, npm and claude; nothing is spent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { classifyPaidFailure, paidKeyUsable, paidSpendOpen } from './paidApi.mjs';

const require = createRequire(import.meta.url);
const policy = require('../../lib/loopPolicy.js');
const { scratchGitEnv } = require('../../lib/scratchGit.js');
const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(SCRIPTS, '..');
const SIGNIN = readFileSync(join(SCRIPTS, 'lib/lane_signin.sh'), 'utf8');
const RUNNER = readFileSync(join(SCRIPTS, 'loop_runner.sh'), 'utf8');
const AUDIT = readFileSync(join(SCRIPTS, 'run_audit.sh'), 'utf8');
const KEY = 'sk-ant-paid-VALUE-1234';

const executable = (file, text) => { writeFileSync(file, text); chmodSync(file, 0o755); };
const STAND_IN = (secrets) => `case "$3" in ${Object.entries(secrets).map(([k, v]) => `${k}) printf '%s' '${v}' ;;`).join(' ')} *) echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1 ;; esac`;
const PLAN = { CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value', CLAUDE_PAID_API_KEY: KEY };

/**
 * read_claude_token with the pick forced to `pickKind`, a stand-in secret store and a stand-in npm
 * whose `paid-api-spend` prints `spend` and whose `usage-record` exits `recordExit`.
 */
function bench({ secrets, spend = 'open', pickKind = 'all-out', mayUse = 'yes', files = {}, recordExit = 0 }) {
  const dir = mkdtempSync(join(tmpdir(), 'paid-api-'));
  try {
    mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'home')); mkdirSync(join(dir, 'logs'));
    executable(join(dir, 'store'), `#!/bin/bash\n${STAND_IN(secrets)}\n`);
    executable(join(dir, 'bin', 'npm'), `#!/bin/bash\ncase "$*" in *paid-api-spend*) ${spend === null ? 'true' : `echo '${spend}'`}; exit 0 ;; *usage-record*) echo "usage-record $*" >> "${dir}/records"; exit ${recordExit} ;; esac\n`);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'logs', name), text);
    const lib = join(SCRIPTS, 'lib/claude_account.sh');
    const cut = SIGNIN.slice(SIGNIN.indexOf('doppler_reason() {'));
    const script = `source "${lib}"; TOKEN_PROJECT=proj; TOKEN_CONFIG=cfg; LANE=scratch; SKILL=loop-build; REPO="${dir}/home"; LOG_DIR="${dir}/logs"; DOPPLER_BIN="${dir}/store"
${mayUse ? `LANE_MAY_USE_PAID_API=${mayUse}` : ''}
${cut}
pick_claude_account() { PICK_ACCOUNT="$1"; PICK_KIND=${pickKind}; PICK_SENTENCE="every Claude account is out"; PICK_NO_MODEL_SECONDS=""; }
read_claude_token
printf '%s\\n' "$TOKEN_LINE"
printf 'mode=[%s] account=[%s] token=[%s] key=[%s]\\n' "$PAID_MODE" "$CLAUDE_TOKEN_ACCOUNT" "$CLAUDE_TOKEN" "$PAID_KEY"`;
    const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, TMPDIR: dir } });
    const out = r.stdout.trim().split('\n');
    return { line: out[0], state: out[1], err: r.stderr, records: existsSync(join(dir, 'records')) ? readFileSync(join(dir, 'records'), 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('with the switch absent, an all-out lane uses no key even when one is stored, as before', () => {
  const r = bench({ secrets: PLAN });
  assert.match(r.state, /^mode=\[\] account=\[alpha\] token=\[alpha-value\] key=\[\]$/);
  assert.ok(!r.line.includes(KEY));
});

test('switched on and every plan account out with spend open: the pass has the key and no plan token', () => {
  const r = bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on' } });
  assert.match(r.state, /^mode=\[yes\] account=\[paid_api\] token=\[\] key=\[sk-ant-paid-VALUE-1234\]$/);
  assert.match(r.line, /signs in to Claude with the paid API key CLAUDE_PAID_API_KEY \(account paid_api\) from Doppler proj\/cfg/);
  assert.ok(!r.line.includes(KEY), 'the key never reaches the log line');
});

test('a plan account with quota always comes first, even switched on', () => {
  const r = bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on' }, pickKind: 'use' });
  assert.match(r.state, /^mode=\[\] account=\[alpha\] token=\[alpha-value\] key=\[\]$/);
});

test('spend closed, an error, an empty answer or a missing command: the key is not used', () => {
  for (const spend of ['closed 52.10 of 50', 'opened', 'error cannot read', null]) {
    const r = bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on' }, spend });
    assert.match(r.state, /^mode=\[\] /, String(spend));
    assert.ok(!r.line.includes(KEY));
  }
});

test('any switch value but on, a spaced or missing key, and a job that may not use the key (an audit) never use it', () => {
  assert.match(bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'yes' } }).state, /^mode=\[\] /);
  assert.match(bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on', CLAUDE_PAID_API_KEY: 'two words' } }).state, /^mode=\[\] /);
  const { CLAUDE_PAID_API_KEY: _drop, ...noKey } = PLAN;
  assert.match(bench({ secrets: { ...noKey, CLAUDE_PAID_API: 'on' } }).state, /^mode=\[\] /);
  assert.match(bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on' }, mayUse: '' }).state, /^mode=\[\] account=\[alpha\]/);
  assert.match(AUDIT, /unset ANTHROPIC_API_KEY LANE_MAY_USE_PAID_API\nread_claude_token/, 'an audit unsets it before it signs in');
});

test('a paid-failure pause holds paid passes until it ends, and an unrecorded paid pass holds them until a recording works', () => {
  const on = { ...PLAN, CLAUDE_PAID_API: 'on' };
  const future = Math.floor(Date.now() / 1000) + 3600;
  const held = bench({ secrets: on, files: { 'scratch-paid-pause': `${future}\nthe paid API key is out of credit\n` } });
  assert.match(held.state, /^mode=\[\] /);
  assert.match(held.line, /out of credit/);
  const past = bench({ secrets: on, files: { 'scratch-paid-pause': `${future - 7200}\nold\n` } });
  assert.match(past.state, /^mode=\[yes\] /, 'an ended pause lifts by itself');
  const stuck = bench({ secrets: on, files: { 'scratch-paid-norecord': 'abc\n' }, recordExit: 1 });
  assert.match(stuck.state, /^mode=\[\] /);
  assert.match(stuck.line, /could not be recorded/);
  const freed = bench({ secrets: on, files: { 'scratch-paid-norecord': 'abc\n' }, recordExit: 0 });
  assert.match(freed.state, /^mode=\[yes\] /, 'a recording that works lifts the hold');
  assert.match(freed.records, /usage-record .*--session abc .*--account paid_api/);
});

test('out of credit, a spend limit and a refused key each get their own plain line, and nothing else does', () => {
  assert.equal(classifyPaidFailure('x\nYour credit balance is too low to access the Anthropic API. Please go to Plans & Billing.').kind, 'credit');
  assert.equal(classifyPaidFailure('API Error: 400 You have reached your specified workspace API usage limits. You will regain access on 2027-01-01.').kind, 'spend-limit');
  assert.equal(classifyPaidFailure('API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}').kind, 'refused');
  assert.equal(classifyPaidFailure('Done. Opened PR #5.').kind, 'none');
  assert.equal(classifyPaidFailure(`credit balance is too low\n${'ok\n'.repeat(40)}`).kind, 'none', "only the pass's last lines count");
  const said = ['credit balance is too low', 'reached your specified workspace API usage limits', 'invalid x-api-key'].map((t) => classifyPaidFailure(t).line);
  assert.equal(new Set(said).size, 3);
  const dir = mkdtempSync(join(tmpdir(), 'paid-classify-'));
  try {
    writeFileSync(join(dir, 'out'), `leaked ${KEY} credit balance is too low`);
    const r = spawnSync('node', [join(SCRIPTS, 'lib/paidApi.mjs'), 'classify', join(dir, 'out')], { encoding: 'utf8' });
    assert.match(r.stdout, /^credit 3600 /);
    assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY), 'the pass output is never echoed');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(paidKeyUsable('one-word') && !paidKeyUsable('two words') && !paidKeyUsable(''));
  assert.ok(paidSpendOpen('open 3 of 50') && !paidSpendOpen('closed') && !paidSpendOpen('') && !paidSpendOpen('opened'));
});

test("a stand-down written because every plan account is out does not hold a pass on the key; any other stand-down still does", () => {
  const now = Date.parse('2026-12-30T20:00:00Z');
  const written = (extra) => policy.standDownText({ lane: 'x/loop-build', sleepSeconds: 3600, nowMs: now, account: 'alpha', ...extra });
  const every = written({ allOut: true });
  const other = written({});
  assert.equal(JSON.parse(every).allOut, true);
  assert.equal(JSON.parse(other).allOut, undefined);
  const verdict = (markerText, paid) => policy.policyVerdict({ markerText, nowMs: now + 60_000, paid });
  assert.equal(verdict(every, false).action, 'stand-down', 'without the key it holds, as now');
  assert.equal(verdict(every, true).action, 'run');
  assert.equal(verdict(other, true).action, 'stand-down', "a limit that is not the plan accounts' still holds");
  assert.equal(verdict(every, true).lift, undefined, 'the file stays, so switching the key off brings the pause back');
});

test('the runner removes ANTHROPIC_API_KEY for everything but a paid pass, and a paid pass never marks a plan account out', () => {
  assert.match(RUNNER, /^unset ANTHROPIC_API_KEY$/m);
  assert.match(RUNNER, /if \[ -n "\$PAID_MODE" \]; then\n\s+unset CLAUDE_CODE_OAUTH_TOKEN\n\s+export ANTHROPIC_API_KEY="\$PAID_KEY"/);
  assert.match(RUNNER, /\[ -n "\$USAGE_LIMIT_SLEEP" \] && \[ -z "\$PAID_MODE" \]/, 'no plan usage check for a paid pass');
  assert.match(RUNNER, /\[ "\$CODE" -ne 0 \] && \[ -z "\$PAID_MODE" \]/, 'the usage-limit guard that marks accounts out skips a paid pass');
  assert.ok(!/ANTHROPIC_API_KEY=.*CLAUDE_PAID_API_KEY/.test(SIGNIN), 'the key is never stored under that name');
});

const MANIFEST = {
  manifestVersion: 2, workspaceId: '111', spaceId: '222', loopQueueListId: '333', operatorUserId: '444', machineUserId: '555', githubRepo: 'owner/repo',
  dopplerProject: 'proj', dopplerConfig: 'dev', launchdPrefix: 'com.example', logDir: '/nowhere', mergePhrases: ['merge'], governancePaths: ['CLAUDE.md'],
  autoMergeLanes: [], operatorName: 'Dana', projectSlug: 'proj', legacyMachinePrefixes: [], projectScripts: {},
};

// The runner itself, started with ANTHROPIC_API_KEY in its own environment: a plan pass must not receive it.
function scratchRunner() {
  const dir = mkdtempSync(join(tmpdir(), 'paid-runner-'));
  const repo = join(dir, 'repo');
  const logs = join(dir, 'logs');
  mkdirSync(join(repo, 'scripts', 'lib'), { recursive: true });
  mkdirSync(join(repo, 'lib'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  mkdirSync(logs);
  for (const f of ['loop_runner.sh', 'run_with_time_limit.sh', 'loop_runner_delay.mjs', 'loop_policy.mjs']) copyFileSync(join(SCRIPTS, f), join(repo, 'scripts', f));
  for (const f of ['back_to_main.sh', 'lock_holder.sh', 'lane_signin.sh', 'tracker_restart.sh', 'laneFiles.mjs', 'laneSettings.mjs']) copyFileSync(join(SCRIPTS, 'lib', f), join(repo, 'scripts', 'lib', f));
  for (const f of ['loopRunnerGuard.js', 'loopPolicy.js', 'passClaim.js', 'pipelinePause.js', 'projectConfig.mjs', 'package.json']) copyFileSync(join(ROOT, 'lib', f), join(repo, 'lib', f));
  writeFileSync(join(repo, 'spirality.project.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(repo, 'scripts', 'project_config.mjs'), `const v = { projectSlug: 'proj', laneName: 'proj', logDir: ${JSON.stringify(logs)}, launchdPrefix: 'com.example', trackerPort: '', usageLimitSleep: false };\nconsole.log(v[process.argv[2]] ?? "");\n`);
  executable(join(repo, 'scripts', 'pause_check.sh'), '#!/bin/bash\necho "running"\nexit 0\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'scratch', private: true, scripts: { clickup: 'true' } }));
  executable(join(dir, 'bin', 'claude'), `#!/bin/bash\necho "ANTHROPIC_API_KEY=[\${ANTHROPIC_API_KEY-unset}]" >> "${dir}/seen"\necho "pass report"\n`);
  const env = { ...scratchGitEnv(), GIT_CEILING_DIRECTORIES: dir, CLAUDE_BIN: join(dir, 'bin', 'claude'), DOPPLER_BIN: join(dir, 'bin', 'none'), LOOP_WAKE_POLL_SECONDS: '1', RUN_WITH_TIME_LIMIT_POLL: '1', ANTHROPIC_API_KEY: KEY };
  return { dir, repo, logs, env };
}

test('a runner started with ANTHROPIC_API_KEY in its environment hands it to no plan pass', { timeout: 60_000 }, async () => {
  const s = scratchRunner();
  const child = spawn('bash', [join(s.repo, 'scripts', 'loop_runner.sh'), 'loop-build', '3600'], { cwd: s.repo, env: s.env, detached: true, stdio: 'ignore' });
  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && !existsSync(join(s.dir, 'seen'))) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(join(s.dir, 'seen')), `the stand-in claude never ran: ${existsSync(join(s.logs, 'proj-loop-build.log')) ? readFileSync(join(s.logs, 'proj-loop-build.log'), 'utf8').slice(-1500) : 'no log'}`);
    assert.equal(readFileSync(join(s.dir, 'seen'), 'utf8').trim().split('\n')[0], 'ANTHROPIC_API_KEY=[unset]');
    const log = existsSync(join(s.logs, 'proj-loop-build.log')) ? readFileSync(join(s.logs, 'proj-loop-build.log'), 'utf8') : '';
    assert.ok(!log.includes(KEY), 'the key is never in the log');
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    rmSync(s.dir, { recursive: true, force: true });
  }
});
