// The paid API key (SP-891): the sign-in gate in scripts/lib/lane_signin.sh, the
// failure reader in scripts/lib/paidApi.mjs, the stand-down that does not hold
// a pass on the key, and the runner's rule that no other pass ever receives
// ANTHROPIC_API_KEY. Stand-ins for the secret store, npm and claude; nothing is spent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
function bench({ secrets, spend = 'open', pickKind = 'all-out', mayUse = 'yes', files = {}, recordExit = 0, recordSays = '', lifted = '', pickFails = false }) {
  const dir = mkdtempSync(join(tmpdir(), 'paid-api-'));
  try {
    mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'home')); mkdirSync(join(dir, 'logs'));
    executable(join(dir, 'store'), `#!/bin/bash\n${STAND_IN(secrets)}\n`);
    executable(join(dir, 'bin', 'npm'), `#!/bin/bash\ncase "$*" in *paid-api-spend*) ${spend === null ? 'true' : `echo '${spend}'`}; exit 0 ;; *usage-record*) echo "usage-record $*" >> "${dir}/records"; ${recordSays ? `echo '${recordSays}';` : ''} exit ${recordExit} ;; esac\n`);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'logs', name), text);
    const lib = join(SCRIPTS, 'lib/claude_account.sh');
    const cut = SIGNIN.slice(SIGNIN.indexOf('doppler_reason() {'));
    const script = `source "${lib}"; source "${join(SCRIPTS, 'lib/lock_holder.sh')}"; TOKEN_PROJECT=proj; TOKEN_CONFIG=cfg; LANE=scratch; SKILL=loop-build; REPO="${dir}/home"; LOG_DIR="${dir}/logs"; DOPPLER_BIN="${dir}/store"
${mayUse ? `LANE_MAY_USE_PAID_API=${mayUse}` : ''}
PAID_STANDDOWN_LIFTED=${lifted}
${cut}
pick_claude_account() { PICK_ACCOUNT="$1"; PICK_KIND=${pickFails ? '' : pickKind}; PICK_SENTENCE="every Claude account is out"; PICK_NO_MODEL_SECONDS=""; }
read_claude_token
printf '%s\\n' "$TOKEN_LINE"
printf 'mode=[%s] account=[%s] token=[%s] key=[%s] refused=[%s]\\n' "$PAID_MODE" "$CLAUDE_TOKEN_ACCOUNT" "$CLAUDE_TOKEN" "$PAID_KEY" "$PAID_REFUSED"`;
    const r = spawnSync('bash', ['-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, TMPDIR: dir } });
    const out = r.stdout.trim().split('\n');
    return { line: out[0], state: out[1], err: r.stderr, records: existsSync(join(dir, 'records')) ? readFileSync(join(dir, 'records'), 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('with the switch absent, an all-out lane uses no key even when one is stored, as before', () => {
  const r = bench({ secrets: PLAN });
  assert.match(r.state, /^mode=\[\] account=\[alpha\] token=\[alpha-value\] key=\[\] refused=\[\]$/);
  assert.ok(!r.line.includes(KEY));
});

test('switched on and every plan account out with spend open: the pass has the key and no plan token', () => {
  const r = bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on' } });
  assert.match(r.state, /^mode=\[yes\] account=\[paid_api\] token=\[\] key=\[sk-ant-paid-VALUE-1234\] refused=\[\]$/);
  assert.match(r.line, /signs in to Claude with the paid API key CLAUDE_PAID_API_KEY \(account paid_api\) from Doppler proj\/cfg/);
  assert.ok(!r.line.includes(KEY), 'the key never reaches the log line');
});

test('a plan account with quota always comes first, even switched on', () => {
  const r = bench({ secrets: { ...PLAN, CLAUDE_PAID_API: 'on' }, pickKind: 'use' });
  assert.match(r.state, /^mode=\[\] account=\[alpha\] token=\[alpha-value\] key=\[\] refused=\[\]$/);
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
  const note = (session, text = 'loop-build\n0\n') => ({ [`scratch-paid-norecord.${session}`]: text });
  const stuck = bench({ secrets: on, files: note('abc'), recordExit: 1 });
  assert.match(stuck.state, /^mode=\[\] /);
  assert.match(stuck.line, /could not be recorded/);
  const freed = bench({ secrets: on, files: note('abc'), recordExit: 0 });
  assert.match(freed.state, /^mode=\[yes\] /, 'a recording that works lifts the hold');
  assert.match(freed.records, /usage-record .*--session abc .*--action \/loop-build .*--account paid_api/);
  // usage-record's exit 2 is "no transcript" (spend unknown: wait) or "spent no tokens" (nothing to count).
  const noTranscript = bench({ secrets: on, files: note('none'), recordExit: 2, recordSays: 'usage-record: no transcript of session none under /x; nothing recorded.' });
  assert.match(noTranscript.state, /^mode=\[\] /, 'exit 2 with no transcript is not recorded');
  const unknown = bench({ secrets: on, files: note('zzz'), recordExit: 2 });
  assert.match(unknown.state, /^mode=\[\] /, 'an unknown session is not recorded');
  const spentNothing = bench({ secrets: on, files: note('abc'), recordExit: 2, recordSays: 'usage-record: session abc spent no tokens (1 transcript file(s)); nothing recorded.' });
  assert.match(spentNothing.state, /^mode=\[yes\] /, 'a pass that spent nothing is no reason to wait');
  // Every lane's note is kept apart, so a second failure never hides the first.
  const two = bench({ secrets: on, files: { ...note('one'), ...note('two') }, recordExit: 1 });
  assert.match(two.line, /session one|session two/);
  // A note whose runner is alive is a pass in flight: not retried, not a reason to wait.
  const started = spawnSync('ps', ['-p', String(process.pid), '-o', 'lstart='], { encoding: 'utf8' }).stdout.trim();
  const live = bench({ secrets: on, files: note('abc', `loop-build\n${process.pid}\n${started}\n`), recordExit: 1 });
  assert.match(live.state, /^mode=\[yes\] /);
  assert.equal(live.records, '', 'a pass in flight is never recorded half written');
  // After a restart the number can belong to another program: the start time tells them apart.
  for (const when of ['Thu Nov 26 03:00:00 2026', '']) {
    const reused = bench({ secrets: on, files: note('abc', `loop-build\n${process.pid}\n${when}\n`), recordExit: 1 });
    assert.match(reused.state, /^mode=\[\] /, `a reused process number is not a pass in flight (${when || 'no start time'})`);
    assert.match(reused.records, /--session abc /);
  }
});

test('the stand-down was passed only for the key and the key is now refused: no plan token of an out account, nothing starts', () => {
  const on = { ...PLAN, CLAUDE_PAID_API: 'on' };
  const r = bench({ secrets: on, spend: 'closed 52.10 of 50', lifted: 'yes' });
  assert.match(r.state, /^mode=\[\] account=\[\] token=\[\] key=\[\] refused=\[yes\]$/);
  assert.match(r.line, /no pass starts/);
  const plain = bench({ secrets: on, spend: 'closed 52.10 of 50' });
  assert.match(plain.state, /token=\[alpha-value\] key=\[\] refused=\[\]$/, 'a lane that was never lifted behaves as before');
});

test('let past the stand-down for the key, a lane whose sign-in then cannot be worked out starts nothing; a plan account with quota still starts', () => {
  const on = { ...PLAN, CLAUDE_PAID_API: 'on' };
  const refused = /^mode=\[\] account=\[\] token=\[\] key=\[\] refused=\[yes\]$/;
  const noNames = bench({ secrets: on, lifted: 'yes', pickFails: true });
  assert.match(noNames.state, refused, 'the account names could not be listed: never the out account');
  assert.match(noNames.line, /no pass starts$/);
  const { CLAUDE_ACCOUNT: _gone, ...noSwitch } = on;
  assert.match(bench({ secrets: { ...noSwitch, CLAUDE_CODE_OAUTH_TOKEN: 'plain-value' }, lifted: 'yes' }).state, refused, 'no switch: never the plain key');
  assert.match(bench({ secrets: noSwitch, lifted: 'yes' }).state, refused, "no switch and no plain key: never this machine's own sign-in");
  const { CLAUDE_CODE_OAUTH_TOKEN_ALPHA: _token, ...noToken } = on;
  assert.match(bench({ secrets: { ...noToken, CLAUDE_CODE_OAUTH_TOKEN: 'plain-value' }, lifted: 'yes', pickKind: 'use' }).state, refused, "the picked account's token is missing: never the plain key");
  assert.match(bench({ secrets: on, lifted: 'yes', pickKind: 'use' }).state, /^mode=\[\] account=\[alpha\] token=\[alpha-value\] key=\[\] refused=\[\]$/, 'a plan account is back');
  assert.match(bench({ secrets: noSwitch }).state, /refused=\[\]$/, 'a lane that was never lifted falls back as before');
});

test('the failures are recognised in the words Claude Code prints, and a network block is not one of them', () => {
  const kinds = {
    credit: ['Credit balance too low · Add funds: https://platform.claude.com/spending/billing', "API Error: 402 There's an issue with your billing or payment information."],
    'spend-limit': [
      'API Error: 400 You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
      'You have reached your API usage limits: your organization has crossed its monthly API usage threshold',
      "You've hit your org's monthly spend limit",
    ],
    refused: [
      'API Error: 403 Your API key does not have permission to use the specified resource.',
      'Failed to authenticate. API Error: 401 Invalid authentication credentials',
      'This organization has been disabled',
      'Your ANTHROPIC_API_KEY belongs to a disabled organization',
      'Your organization has disabled API key authentication',
      'Invalid API key · Fix external API key',
    ],
    none: [
      "API Error: Request blocked before it reached Anthropic's API (HTTP 403)",
      'API Error: 403 Request blocked before it reached Anthropic',
      'API Error: 529 Overloaded',
      'API Error: 500 Internal server error',
      "You've hit your weekly limit · resets 4pm (America/Denver)",
    ],
  };
  for (const [kind, texts] of Object.entries(kinds)) for (const text of texts) assert.equal(classifyPaidFailure(`working\n${text}`).kind, kind, text);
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

test('a later stand-down on file keeps its time and gains the every-plan-account-out mark', () => {
  const now = Date.parse('2026-12-30T20:00:00Z');
  const later = policy.standDownText({ lane: 'a/loop-build', sleepSeconds: 7200, nowMs: now, account: 'alpha' });
  const marked = policy.standDownText({ lane: 'b/loop-review', sleepSeconds: 3600, nowMs: now, account: 'beta', allOut: true, existingText: later });
  assert.ok(marked, 'written, not skipped');
  assert.equal(JSON.parse(marked).allOut, true);
  assert.equal(JSON.parse(marked).until, JSON.parse(later).until, 'the later time stays');
  assert.equal(policy.standDownText({ lane: 'b/x', sleepSeconds: 3600, nowMs: now, existingText: later }), null, 'without the mark a shorter one is still skipped');
  assert.equal(policy.standDownText({ lane: 'b/x', sleepSeconds: 3600, nowMs: now, allOut: true, existingText: marked }), null);
});

test('a later stand-down that replaces a marked one still in force keeps the every-plan-account-out mark, and one that has ended is not carried', () => {
  const now = Date.parse('2026-12-30T20:00:00Z');
  const marked = policy.standDownText({ lane: 'a/loop-build', sleepSeconds: 3600, nowMs: now, account: 'alpha', allOut: true });
  const longer = (nowMs) => JSON.parse(policy.standDownText({ lane: 'b/loop-review', sleepSeconds: 7200, nowMs, account: 'alpha', existingText: marked }));
  assert.equal(longer(now + 60_000).allOut, true);
  assert.equal(longer(now + 60_000).until, new Date(now + 60_000 + 7200_000).toISOString(), 'with its own later time');
  assert.equal(longer(now + 3600_000).allOut, undefined, 'the marked one has ended');
});

test('the runner removes ANTHROPIC_API_KEY for everything but a paid pass, and a paid pass never marks a plan account out', () => {
  assert.match(RUNNER, /^unset ANTHROPIC_API_KEY$/m);
  assert.match(RUNNER, /if \[ -n "\$PAID_MODE" \]; then\n\s+unset CLAUDE_CODE_OAUTH_TOKEN\n\s+export ANTHROPIC_API_KEY="\$PAID_KEY"/);
  assert.match(RUNNER, /\[ -n "\$USAGE_LIMIT_SLEEP" \] && \[ -z "\$PAID_MODE" \]/, 'no plan usage check for a paid pass');
  assert.match(RUNNER, /\[ -n "\$PAID_MODE" \] && \[ "\$CODE" -ne 0 \]/, 'a failure is read from a pass that exited non-zero only');
  assert.match(RUNNER, /\[ "\$CODE" -ne 0 \] && \[ -z "\$PAID_MODE" \]/, 'the usage-limit guard that marks accounts out skips a paid pass');
  assert.match(RUNNER, /grep -q '"allOut": true' .* && paid_standdown_in_force_and_liftable && paid_api_gate; then/, 'the usage-limit sleep asks again whether the key may be used');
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

// The runner with the whole sign-in: a stand-in secret store, a stand-in door, a stand-in claude.
const STAND_IN_GET = (secrets) => `case "$3" in ${Object.entries(secrets).map(([k, v]) => `${k}) printf '%s' '${v}' ;;`).join(' ')} *) echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1 ;; esac`;

function fullRunner({ secrets, spend = 'open', standDown = false, says = 'pass report', exits = 0, namesFail = false, switchReads = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'paid-full-'));
  const repo = join(dir, 'repo');
  const logs = join(dir, 'logs');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  mkdirSync(logs);
  for (const f of ['loop_runner.sh', 'run_with_time_limit.sh', 'loop_runner_delay.mjs', 'loop_policy.mjs']) copyFileSync(join(SCRIPTS, f), join(repo, 'scripts', f));
  cpSync(join(SCRIPTS, 'lib'), join(repo, 'scripts', 'lib'), { recursive: true });
  cpSync(join(ROOT, 'lib'), join(repo, 'lib'), { recursive: true });
  writeFileSync(join(repo, 'spirality.project.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(repo, 'scripts', 'project_config.mjs'), `const v = { projectSlug: 'proj', laneName: 'proj', logDir: ${JSON.stringify(logs)}, launchdPrefix: 'com.example', trackerPort: '', usageLimitSleep: true, dopplerProject: 'proj', dopplerConfig: 'cfg' };\nconsole.log(v[process.argv[2]] ?? "");\n`);
  executable(join(repo, 'scripts', 'pause_check.sh'), '#!/bin/bash\necho "running"\nexit 0\n');
  writeFileSync(join(repo, 'door.mjs'), `import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2);
if (a[0] === 'paid-api-spend') { console.log(${JSON.stringify(spend)}); process.exit(0); }
if (a[0] === 'usage-record') { appendFileSync(${JSON.stringify(join(dir, 'records'))}, a.join(' ') + '\\n'); process.exit(0); }
process.exit(0);
`);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'scratch', private: true, scripts: { clickup: 'node door.mjs' } }));
  const FAIL = 'echo "Doppler Error: timed out" >&2; exit 1';
  const names = namesFail ? FAIL : `echo '{"CLAUDE_ACCOUNT":{},"CLAUDE_CODE_OAUTH_TOKEN_ALPHA":{}}'`;
  // With `switchReads`, the account switch can be read that many times and never again.
  const counted = switchReads === null ? '' : `if [ "$2 $3" = "get CLAUDE_ACCOUNT" ]; then echo x >> "${dir}/switch-reads"; [ "$(wc -l < "${dir}/switch-reads")" -le ${switchReads} ] || { ${FAIL}; }; fi`;
  executable(join(dir, 'bin', 'store'), `#!/bin/bash\n${counted}\nif [ "$2" = get ]; then ${STAND_IN_GET(secrets)}; else ${names}; fi\n`);
  executable(join(dir, 'bin', 'claude'), `#!/bin/bash\necho "ANTHROPIC_API_KEY=[\${ANTHROPIC_API_KEY-unset}] OAUTH=[\${CLAUDE_CODE_OAUTH_TOKEN-unset}]" >> "${dir}/seen"\necho "${says}"\nexit ${exits}\n`);
  const future = new Date(Date.now() + 3 * 3600_000).toISOString();
  if (standDown) {
    writeFileSync(join(logs, 'proj-claude-accounts'), JSON.stringify({ out: { alpha: future }, models: {}, resets: {}, inUse: 'alpha', switchSeen: 'alpha' }));
    writeFileSync(join(logs, 'proj-standdown'), JSON.stringify({ until: future, setBy: 'proj/loop-review', reason: 'a usage limit closed a pass', writtenAt: new Date().toISOString(), account: 'alpha', allOut: true }));
  }
  const env = { ...scratchGitEnv(), GIT_CEILING_DIRECTORIES: dir, CLAUDE_BIN: join(dir, 'bin', 'claude'), DOPPLER_BIN: join(dir, 'bin', 'store'), LOOP_WAKE_POLL_SECONDS: '1', RUN_WITH_TIME_LIMIT_POLL: '1', LOOP_USAGE_LIMIT_BEAT_SECONDS: '1', ANTHROPIC_API_KEY: KEY };
  return { dir, repo, logs, env, log: () => (existsSync(join(logs, 'proj-loop-build.log')) ? readFileSync(join(logs, 'proj-loop-build.log'), 'utf8') : '') };
}

async function runFull(s, until) {
  const child = spawn('bash', [join(s.repo, 'scripts', 'loop_runner.sh'), 'loop-build', '3600'], { cwd: s.repo, env: s.env, detached: true, stdio: 'ignore' });
  try {
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline && !until()) await new Promise((r) => setTimeout(r, 150));
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
  }
}

test('a plan pass and its usage check are handed no ANTHROPIC_API_KEY, though the runner started with one', { timeout: 90_000 }, async () => {
  const s = fullRunner({ secrets: { CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value' } });
  try {
    const lines = () => (existsSync(join(s.dir, 'seen')) ? readFileSync(join(s.dir, 'seen'), 'utf8').trim().split('\n') : []);
    await runFull(s, () => lines().length >= 2 && /END \/loop-build/.test(s.log()));
    assert.ok(lines().length >= 2, `the usage check and the pass both ran the stand-in claude: ${s.log().slice(-1500)}`);
    for (const l of lines()) assert.match(l, /^ANTHROPIC_API_KEY=\[unset\] OAUTH=\[alpha-value\]$/);
    assert.ok(!s.log().includes(KEY));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('every plan account out, key on, spend open: a paid pass gets the key and no plan token, is recorded, and the stand-down file stays', { timeout: 90_000 }, async () => {
  const s = fullRunner({ standDown: true, secrets: { CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value', CLAUDE_PAID_API: 'on', CLAUDE_PAID_API_KEY: KEY } });
  try {
    // The runner clears the note just after the recording: wait for its turn to end, not for the record alone.
    await runFull(s, () => existsSync(join(s.dir, 'records')) && /sleeping [0-9]+s before the next/.test(s.log()));
    assert.ok(existsSync(join(s.dir, 'seen')), `no paid pass started: ${s.log().slice(-2000)}`);
    const lines = readFileSync(join(s.dir, 'seen'), 'utf8').trim().split('\n');
    assert.deepEqual(lines, [`ANTHROPIC_API_KEY=[${KEY}] OAUTH=[unset]`], 'one pass, no usage check, the key and no plan token');
    assert.match(readFileSync(join(s.dir, 'records'), 'utf8'), /--account paid_api/);
    assert.ok(existsSync(join(s.logs, 'proj-standdown')), 'switching the key off brings the pause back');
    assert.deepEqual(readdirSync(s.logs).filter((f) => f.includes('paid-norecord')), [], 'a recorded pass leaves no pending note');
    assert.ok(!s.log().includes(KEY), 'the key is never in the log');
    assert.match(s.log(), /signs in to Claude with the paid API key CLAUDE_PAID_API_KEY/);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('every plan account out, key on, spend closed: no pass starts, and the log says why', { timeout: 90_000 }, async () => {
  const s = fullRunner({ standDown: true, spend: 'closed 52.10 of 50', secrets: { CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value', CLAUDE_PAID_API: 'on', CLAUDE_PAID_API_KEY: KEY } });
  try {
    await runFull(s, () => /SKIP \/loop-build/.test(s.log()));
    assert.ok(!existsSync(join(s.dir, 'seen')), 'claude never ran');
    assert.match(s.log(), /SKIP \/loop-build \(.*paid API key is switched on but not used: closed 52\.10 of 50/, 'the reason is on the SKIP line');
    assert.ok(!s.log().includes(KEY));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

const PAID_ON = { CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'alpha-value', CLAUDE_PAID_API: 'on', CLAUDE_PAID_API_KEY: KEY };

test('a paid pass that fails on billing pauses paid passes with its own line, is still recorded, and no other sign-in or account mark follows', { timeout: 90_000 }, async () => {
  const s = fullRunner({ standDown: true, secrets: PAID_ON, says: "API Error: 402 There's an issue with your billing or payment information.", exits: 1 });
  try {
    const before = readFileSync(join(s.logs, 'proj-claude-accounts'), 'utf8');
    // Woken after the failure, the next turn's SKIP proves nothing else was started.
    await runFull(s, () => {
      const after = s.log().split('PAID API:')[1] ?? '';
      if (/sleeping 3600s/.test(after) && !/SKIP|woken/.test(after)) writeFileSync(join(s.logs, 'proj-loop-build.wake'), '');
      return /SKIP \/loop-build/.test(after);
    });
    assert.match(s.log(), /PAID API: Anthropic reports a billing or payment problem/, s.log().slice(-2000));
    assert.match(s.log().split('PAID API:')[1], /SKIP \/loop-build \(.*the paid API key is not used: Anthropic reports a billing/);
    assert.deepEqual(readFileSync(join(s.dir, 'seen'), 'utf8').trim().split('\n'), [`ANTHROPIC_API_KEY=[${KEY}] OAUTH=[unset]`], 'one pass, on the key, and none after it');
    assert.match(readFileSync(join(s.logs, 'proj-paid-pause'), 'utf8'), /^[0-9]+\nAnthropic reports/);
    assert.match(readFileSync(join(s.dir, 'records'), 'utf8'), /--account paid_api/);
    assert.deepEqual(JSON.parse(readFileSync(join(s.logs, 'proj-claude-accounts'), 'utf8')).out, JSON.parse(before).out, 'no plan account is marked out by it');
    assert.ok(!s.log().includes(KEY));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

for (const [what, broken] of [['the account names cannot be listed', { namesFail: true }], ['the account switch cannot be read the second time', { switchReads: 1 }]]) {
  test(`let past the stand-down for the key, then ${what}: the runner starts nothing`, { timeout: 90_000 }, async () => {
    const s = fullRunner({ standDown: true, secrets: PAID_ON, ...broken });
    try {
      await runFull(s, () => existsSync(join(s.dir, 'seen')) || /SKIP \/loop-build/.test(s.log()));
      assert.match(s.log(), /SKIP \/loop-build \(this lane was let past the every-account-out pause only for the paid API key/, s.log().slice(-2000));
      assert.ok(!existsSync(join(s.dir, 'seen')), 'claude never ran');
    } finally { rmSync(s.dir, { recursive: true, force: true }); }
  });
}

test('a paid pass whose pending note cannot be written does not start', { timeout: 90_000 }, async () => {
  const s = fullRunner({ standDown: true, secrets: PAID_ON });
  try {
    // A stand-in uuidgen names a session whose note is already a folder, so the write fails.
    const id = '11111111-2222-4333-8444-555555555555';
    executable(join(s.dir, 'bin', 'uuidgen'), `#!/bin/bash\necho ${id}\n`);
    s.env.PATH = `${join(s.dir, 'bin')}:${s.env.PATH ?? process.env.PATH}`;
    mkdirSync(join(s.logs, `proj-paid-norecord.${id}`));
    await runFull(s, () => existsSync(join(s.dir, 'seen')) || /SKIP \/loop-build/.test(s.log()));
    assert.match(s.log(), /SKIP \/loop-build \(the paid pass's pending note could not be written/, s.log().slice(-2000));
    assert.ok(!existsSync(join(s.dir, 'seen')), 'claude never ran');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('a model limit with no account name and an ended every-account-out file on disk sleeps the limit out and starts no second pass', { timeout: 90_000 }, async () => {
  // Plain sign-in (no account name), the switch on, spend open. The file is written the way the runner writes it (indented); its time is yesterday's.
  const s = fullRunner({ secrets: { CLAUDE_PAID_API: 'on', CLAUDE_PAID_API_KEY: KEY }, says: "You've hit your Fable limit · resets 11pm (America/Denver)", exits: 1 });
  try {
    const past = new Date(Date.now() - 24 * 3600_000).toISOString();
    writeFileSync(join(s.logs, 'proj-standdown'), JSON.stringify({ until: past, setBy: 'proj/loop-review', reason: 'a usage limit closed a pass', writtenAt: past, account: 'alpha', allOut: true }, null, 2));
    let settled = 0;
    await runFull(s, () => {
      if (/usage limit, [0-9]+s left until it resets/.test(s.log()) && !settled) settled = Date.now();
      return settled && Date.now() - settled > 6_000;
    });
    assert.ok(existsSync(join(s.dir, 'seen')), `the first pass never ran: ${s.log().slice(-2000)}`);
    assert.equal((s.log().match(/START \/loop-build/g) ?? []).length, 1, `one pass only: ${s.log().slice(-2000)}`);
    assert.ok(!s.log().includes(KEY));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('the runner clears PAID_STANDDOWN_LIFTED at the top of every turn, so a lift never carries into a turn that did not earn it', () => {
  const top = RUNNER.indexOf('# 2b. A usage limit another lane');
  const clear = RUNNER.indexOf('PAID_STANDDOWN_LIFTED=""', top);
  const read = RUNNER.indexOf('read_usage_limit_sleep\n', top);
  assert.ok(clear > top && clear < read, 'cleared before the usage-limit block');
});

test('the paid gate and the recording ask Spirality\'s own checkout, never a release left from the last pass', () => {
  assert.match(SIGNIN, /cd "\$REPO" && npm run --silent clickup -- paid-api-spend/);
  assert.match(SIGNIN, /cd "\$REPO" && npm run --silent clickup -- usage-record/);
  assert.ok(!/RUN_DIR:-\$REPO[^\n]*(paid-api-spend|usage-record)/.test(SIGNIN));
});
