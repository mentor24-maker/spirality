import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { EXPECTED_SECRETS, TRACKER_SEATS, doctorTarget, usesClickUp, doctorReport, formatReport, laneSeats, laneSecret, projectSeats, claudeSignIn } from './expectedSecrets.mjs';
import { ProjectConfigError, RESERVED_LANE_NAMES, validateProjectConfig } from '../../lib/projectConfig.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SPIRALITY_FILE = JSON.parse(readFileSync(join(ROOT, 'spirality.project.json'), 'utf8'));
// Spirality as every project but the tracker's home sees it: one Doppler
// config for everything. Its real file keeps the operator's own sign-in in a
// config of its own (dopplerOperatorConfig, SP-465), tested on its own below.
const { dopplerOperatorConfig: OPERATOR_CONFIG, ...SPIRALITY } = SPIRALITY_FILE;
// A second project that does not run the tracker (no trackerPort).
const { trackerPort, trackerHost, trackerDataDir, ...rest } = SPIRALITY;
const GUEST = { ...rest, projectSlug: 'normie', dopplerProject: 'normie', dopplerConfig: 'prd', githubRepo: 'owner/normie', trackerPrefix: 'NO' };
// The same project as it really is: on the tracker and never on ClickUp, its ClickUp ids "0".
const NEVER_CLICKUP = { ...GUEST, workspaceId: '0', spaceId: '0', loopQueueListId: '0' };

/**
 * A stand-in tracker answering GET /projects/<slug> with `repo` as the
 * project's GitHub repository, so doctor's repository check never reaches
 * the real one. Returns the config pointed at it, and `close`.
 */
async function standInTracker(config, repo) {
  const server = createServer((req, res) => {
    const known = req.url === `/projects/${config.projectSlug}` && req.headers.authorization === 'Bearer stand-in-token';
    res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' });
    // `undefined` leaves the field out altogether, as a tracker older than SP-80 would.
    res.end(JSON.stringify(known ? { slug: config.projectSlug, repo } : { message: 'no' }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { config: { ...config, trackerUrl: url, trackerApiUrl: url }, close: () => new Promise((done) => server.close(done)) };
}

const home = doctorTarget(SPIRALITY);
const { expected, configs: CONFIGS } = home;
const all = (config) => new Set(expected.filter((s) => s.configs.includes(config)).map((s) => s.name));
const two = [
  { name: 'CLICKUP_API_TOKEN', configs: ['dev'] },
  { name: 'OTHER_KEY', configs: ['dev', 'prd'] },
];

test('names are unique, and every one is expected in the config the project config names', () => {
  const names = EXPECTED_SECRETS.map((s) => s.name);
  assert.equal(new Set(names).size, names.length);
  assert.equal(home.project, SPIRALITY.dopplerProject);
  assert.deepEqual(CONFIGS, [SPIRALITY.dopplerConfig]);
  // Spirality reads no ClickUp list any more (SP-22): every key but the ClickUp ones.
  assert.deepEqual(expected.map((s) => s.name), EXPECTED_SECRETS.filter((s) => !s.clickup).map((s) => s.name));
  for (const s of expected) assert.deepEqual(s.configs, CONFIGS, s.name);
});

test('another project checks its own Doppler project and config, without the keys only the tracker home needs', () => {
  const guest = doctorTarget(GUEST);
  assert.equal(guest.project, 'normie');
  assert.deepEqual(guest.configs, ['prd']);
  const names = guest.expected.map((s) => s.name);
  for (const only of ['TRACKER_TOKEN_OPERATOR', 'RESEND_API_KEY', 'TRACKER_NOTIFY_TO']) assert.ok(!names.includes(only), only);
  assert.ok(names.includes('TRACKER_TOKEN_LOOP_BUILD'));
  assert.ok(names.includes('TRACKER_TOKEN_HAND_RUN'));
  assert.ok(guest.expected.every((s) => s.configs[0] === 'prd'));
});

test('Spirality, its ClickUp list an archive since SP-22, is not asked for the ClickUp key; still reading a list, it would be', () => {
  assert.equal(SPIRALITY.tracker, 'api');
  assert.equal(usesClickUp(SPIRALITY), false);
  assert.ok(!home.expected.some((s) => s.name === 'CLICKUP_API_TOKEN'));
  const reading = { ...SPIRALITY, loopQueueListId: '901418065068' };
  assert.equal(usesClickUp(reading), true);
  assert.ok(doctorTarget(reading).expected.some((s) => s.name === 'CLICKUP_API_TOKEN'));
});

test('a project on the tracker with ClickUp ids "0" is not asked for the ClickUp key; one on ClickUp is', () => {
  assert.equal(usesClickUp(NEVER_CLICKUP), false);
  const names = doctorTarget(NEVER_CLICKUP).expected.map((s) => s.name);
  assert.ok(!names.includes('CLICKUP_API_TOKEN'));
  assert.ok(names.includes('TRACKER_TOKEN_LOOP_BUILD'));
  for (const config of [{ ...NEVER_CLICKUP, tracker: 'clickup' }, (({ tracker, ...c }) => c)(NEVER_CLICKUP)]) {
    assert.equal(usesClickUp(config), true);
    assert.ok(doctorTarget(config).expected.some((s) => s.name === 'CLICKUP_API_TOKEN'));
  }
});

test('doctor passes for a project never on ClickUp whose Doppler has no ClickUp key', async () => {
  const t = await standInTracker(NEVER_CLICKUP, 'owner/normie');
  const names = doctorTarget(NEVER_CLICKUP).expected.map((s) => s.name);
  const f = projectFolder(t.config, names);
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /CLICKUP_API_TOKEN/);
  } finally { f.cleanup(); await t.close(); }
});

test('all present: ok', () => {
  const report = doctorReport({ dev: all('dev') }, expected, CONFIGS);
  assert.equal(report.ok, true);
  assert.deepEqual(report.rows.find((r) => r.name === 'TRACKER_TOKEN_LOOP_BUILD').cells, { dev: 'present' });
});

test('a name not needed in a config is not a failure; one missing name fails the whole report', () => {
  const okReport = doctorReport({ dev: new Set(['CLICKUP_API_TOKEN', 'OTHER_KEY']), prd: new Set(['OTHER_KEY']) }, two, ['dev', 'prd']);
  assert.equal(okReport.ok, true);
  assert.deepEqual(okReport.rows.find((r) => r.name === 'CLICKUP_API_TOKEN').cells, { dev: 'present', prd: 'not needed' });
  const bad = doctorReport({ dev: new Set(['CLICKUP_API_TOKEN', 'OTHER_KEY']), prd: new Set() }, two, ['dev', 'prd']);
  assert.equal(bad.ok, false);
  assert.equal(bad.rows.find((r) => r.name === 'OTHER_KEY').cells.prd, 'MISSING');
});

test('a config that could not be read is a failure, never a pass', () => {
  const report = doctorReport({ dev: null }, expected, CONFIGS);
  assert.equal(report.ok, false);
  assert.equal(report.rows[0].cells.dev, 'unreadable');
});

test('the table has a header and one line per expected name', () => {
  const text = formatReport(doctorReport({ dev: all('dev') }, expected, CONFIGS), CONFIGS);
  const lines = text.split('\n');
  assert.equal(lines.length, expected.length + 1);
  assert.match(lines[0], /^NAME\s+dev$/);
  assert.match(text, /TRACKER_TOKEN_LOOP_BUILD\s+present/);
});

test('every tracker token a runner names is on the list, so doctor reports it', () => {
  const names = new Set(EXPECTED_SECRETS.map((s) => s.name));
  const installer = readFileSync(new URL('../install_loop_runner.sh', import.meta.url), 'utf8');
  const skills = installer.match(/^SKILLS=\(([^)]*)\)/m)[1].trim().split(/\s+/);
  assert.ok(skills.length > 0);
  // loop_runner.sh: TRACKER_TOKEN_ + the skill name, upper case, dashes to underscores.
  const runner = readFileSync(new URL('../loop_runner.sh', import.meta.url), 'utf8');
  assert.match(runner, /export TRACKER_TOKEN_NAME="TRACKER_TOKEN_\$\(printf '%s' "\$SKILL" \| tr 'a-z-' 'A-Z_'\)"/);
  for (const skill of skills) assert.ok(names.has(`TRACKER_TOKEN_${skill.toUpperCase().replaceAll('-', '_')}`), skill);
  const relay = readFileSync(new URL('../run_relay.sh', import.meta.url), 'utf8');
  assert.ok(names.has(relay.match(/^export TRACKER_TOKEN_NAME=(\S+)$/m)[1]));
  assert.ok(names.has('TRACKER_TOKEN_OPERATOR'));
});

/**
 * A folder holding a project config and a stand-in `doppler` on PATH that
 * logs its arguments and answers `secrets --only-names` with `names`.
 */
function projectFolder(config, names) {
  const dir = mkdtempSync(join(tmpdir(), 'doctor-'));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'spirality.project.json'), JSON.stringify(config));
  const answer = JSON.stringify(Object.fromEntries(names.map((n) => [n, {}])));
  writeFileSync(join(dir, 'bin', 'doppler'), `#!/bin/sh\necho "$*" >> "${join(dir, 'calls')}"\ncase "$1" in secrets) echo '${answer}' ;; run) export TRACKER_TOKEN_HAND_RUN=stand-in-token CLICKUP_API_TOKEN=stand-in-token; shift; while [ "$1" != "--" ]; do shift; done; shift; exec "$@" ;; esac\n`);
  chmodSync(join(dir, 'bin', 'doppler'), 0o755);
  const run = (args, input) => spawnSync(process.execPath, args, {
    cwd: dir, input, encoding: 'utf8', env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: dir },
  });
  // The same, without blocking, for a run that calls a stand-in tracker in this process.
  const runAsync = (args) => new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd: dir, env: { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: dir } });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
  return { dir, run, runAsync, calls: () => readFileSync(join(dir, 'calls'), 'utf8'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('doctor checks the Doppler project and config the project config names, and says which', async () => {
  const guest = doctorTarget(GUEST);
  const t = await standInTracker(GUEST, 'owner/normie');
  const f = projectFolder(t.config, guest.expected.map((s) => s.name));
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^Doppler project normie, config prd /m);
    assert.doesNotMatch(r.stdout, /TRACKER_TOKEN_OPERATOR|RESEND_API_KEY/);
    assert.equal(f.calls().split('\n')[0], 'secrets --project normie --config prd --only-names --json --no-check-version');
    assert.match(r.stdout, /^repository: the tracker project "normie" and githubRepo agree: owner\/normie\.$/m);
  } finally { f.cleanup(); await t.close(); }
});

test('doctor fails, never passes, on a key the project needs that is missing', async () => {
  const t = await standInTracker(GUEST, 'owner/normie');
  const f = projectFolder(t.config, ['CLICKUP_API_TOKEN']);
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /TRACKER_TOKEN_LOOP_BUILD\s+MISSING/);
  } finally { f.cleanup(); await t.close(); }
});

test('doctor reports an empty repository field with where to fill it in, and still passes', async () => {
  const guest = doctorTarget(GUEST);
  const t = await standInTracker(GUEST, null);
  const f = projectFolder(t.config, guest.expected.map((s) => s.name));
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^repository: the tracker project "normie" has no GitHub repository recorded; the loops use githubRepo owner\/normie\. Fill it in on http:\/\/127\.0\.0\.1:\d+\/projects\/normie\/edit\.$/m);
    assert.match(f.calls(), /^run --project normie --config prd --no-check-version -- .*clickup\.mjs repo-check$/m);
  } finally { f.cleanup(); await t.close(); }
});

test('doctor fails on a repository field that differs from githubRepo, naming both', async () => {
  const guest = doctorTarget(GUEST);
  const t = await standInTracker(GUEST, 'someone-else/normie');
  const f = projectFolder(t.config, guest.expected.map((s) => s.name));
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /repository: DIFFERENT\. The tracker project "normie" records someone-else\/normie, but githubRepo .* is owner\/normie/);
    assert.match(r.stdout, /the repository check FAILED/);
  } finally { f.cleanup(); await t.close(); }
});

test('doctor fails, never passes, when the tracker project cannot be read', async () => {
  const guest = doctorTarget(GUEST);
  const t = await standInTracker({ ...GUEST, projectSlug: 'elsewhere' }, 'owner/normie');
  const f = projectFolder({ ...t.config, projectSlug: 'normie' }, guest.expected.map((s) => s.name));
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /read the tracker project "normie" FAILED — HTTP 404/);
  } finally { f.cleanup(); await t.close(); }
});

test('doctor fails, never passes, when the tracker answers with no repository field at all', async () => {
  const guest = doctorTarget(GUEST);
  const t = await standInTracker(GUEST, undefined);
  const f = projectFolder(t.config, guest.expected.map((s) => s.name));
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /has no repo field at all, so this check cannot tell/);
  } finally { f.cleanup(); await t.close(); }
});

test('repo-check on a ClickUp project says it is not checked, and passes', () => {
  const f = projectFolder({ ...GUEST, tracker: 'clickup' }, []);
  try {
    const r = f.run([join(ROOT, 'scripts/with_doppler.mjs'), process.execPath, join(ROOT, 'scripts/clickup.mjs'), 'repo-check']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^repository: not checked; the "clickup" tracker has no GitHub repository field\. The loops use githubRepo owner\/normie\.$/m);
  } finally { f.cleanup(); }
});

test('with_doppler runs the command under the project config\'s Doppler project, passing stdin and the exit code through', () => {
  const f = projectFolder(GUEST, []);
  try {
    const wrapper = join(ROOT, 'scripts/with_doppler.mjs');
    const r = f.run([wrapper, 'sh', '-c', 'cat; exit 3'], 'a body on stdin');
    assert.equal(r.status, 3);
    assert.equal(r.stdout, 'a body on stdin');
    assert.equal(f.calls().trim(), 'run --project normie --config prd --no-check-version -- sh -c cat; exit 3');
  } finally { f.cleanup(); }
});

test('with_doppler takes the Doppler project from the settings file a command names with --config', () => {
  const f = projectFolder(GUEST, []);
  try {
    mkdirSync(join(f.dir, 'far'));
    writeFileSync(join(f.dir, 'far', 'spirality.project.json'), JSON.stringify({ ...GUEST, dopplerProject: 'far-project', dopplerConfig: 'dev' }));
    const wrapper = join(ROOT, 'scripts/with_doppler.mjs');
    for (const args of [['--config', 'far/spirality.project.json'], ['--config=far/spirality.project.json']]) {
      writeFileSync(join(f.dir, 'calls'), '');
      const r = f.run([wrapper, 'sh', '-c', 'exit 0', 'sh', ...args]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(f.calls(), /^run --project far-project --config dev --no-check-version -- /);
    }
    const missing = f.run([wrapper, 'true', '--config', 'nowhere.json']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /nowhere\.json: could not be read/);
  } finally { f.cleanup(); }
});

test('no npm script names a Doppler project of its own: every doppler run goes through with_doppler', () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  for (const [name, line] of Object.entries(scripts)) {
    assert.doesNotMatch(line, /doppler run|--project/, name);
  }
  assert.match(scripts.clickup, /^node scripts\/with_doppler\.mjs node scripts\/clickup\.mjs$/);
});

test('a lane the project config names in projectLanes is an expected secret; one it does not name is not', () => {
  assert.equal(laneSecret('loop-handoff'), 'TRACKER_TOKEN_LOOP_HANDOFF');
  const names = (config) => doctorTarget(config).expected.map((s) => s.name);
  for (const config of [SPIRALITY, GUEST]) {
    assert.ok(!names(config).includes('TRACKER_TOKEN_LOOP_HANDOFF'), 'no lane named, no seat');
    const withLane = names({ ...config, projectLanes: ['loop-handoff'] });
    assert.ok(withLane.includes('TRACKER_TOKEN_LOOP_HANDOFF'));
    // The built-in seats are all still there, in the same order.
    assert.deepEqual(withLane.filter((n) => n !== 'TRACKER_TOKEN_LOOP_HANDOFF'), names(config));
  }
  const row = doctorTarget({ ...GUEST, projectLanes: ['loop-handoff'] }).expected.find((s) => s.name === 'TRACKER_TOKEN_LOOP_HANDOFF');
  assert.deepEqual(row.configs, [GUEST.dopplerConfig]);
  assert.match(row.what, /loop-handoff lane/);
});

test('projectSeats: the built-in seats untouched, then one machine seat per project lane; a lane that is a built-in seat is refused', () => {
  assert.deepEqual(projectSeats(SPIRALITY), TRACKER_SEATS);
  assert.deepEqual(projectSeats({}), TRACKER_SEATS);
  const seats = projectSeats({ projectLanes: ['loop-handoff'] });
  assert.deepEqual(seats.slice(0, TRACKER_SEATS.length), TRACKER_SEATS);
  assert.deepEqual(seats.slice(TRACKER_SEATS.length).map((s) => [s.secret, s.kind, s.name, Boolean(s.handRun)]), [['TRACKER_TOKEN_LOOP_HANDOFF', 'machine', 'loop-handoff', false]]);
  for (const taken of ['loop-build', 'relay', 'hand-run', 'app', 'operator']) {
    assert.throws(() => laneSeats({ projectLanes: [taken] }), (err) => err instanceof ProjectConfigError && err.message.includes(`"${taken}"`) && /built-in tracker seat/.test(err.message), taken);
  }
});

test('nothing in the substrate names a project\'s own lane: the built-in seats are the same for every project', () => {
  const builtIn = TRACKER_SEATS.map((s) => s.name).filter(Boolean);
  assert.deepEqual(builtIn, ['loop-build', 'loop-review', 'loop-intake', 'relay', 'hand-run', 'app']);
});

test('the config refuses every built-in seat as a lane: RESERVED_LANE_NAMES covers TRACKER_SEATS and TRACKER_TOKEN_NAME, so the door never sees one', () => {
  const reservedSecrets = RESERVED_LANE_NAMES.map(laneSecret);
  for (const seat of TRACKER_SEATS) assert.ok(reservedSecrets.includes(seat.secret), `${seat.secret} is not reserved`);
  assert.ok(reservedSecrets.includes('TRACKER_TOKEN_NAME'));
  for (const taken of RESERVED_LANE_NAMES) {
    assert.throws(() => validateProjectConfig({ ...SPIRALITY, projectLanes: [taken] }), ProjectConfigError, taken);
    // The backstop, for a config built by hand without loading.
    assert.throws(() => laneSeats({ projectLanes: [taken] }), ProjectConfigError, taken);
  }
});

// The lanes' long-lived Claude sign-in (SP-385): one token, in the Doppler
// project of the folder every lane runs from, which is Spirality's.
test('doctor asks Spirality for CLAUDE_CODE_OAUTH_TOKEN, and never a project whose lanes run from Spirality\'s folder', async () => {
  assert.ok(home.expected.some((s) => s.name === 'CLAUDE_CODE_OAUTH_TOKEN'));
  for (const project of [GUEST, NEVER_CLICKUP]) {
    assert.ok(!doctorTarget(project).expected.some((s) => s.name === 'CLAUDE_CODE_OAUTH_TOKEN'), project.projectSlug);
  }
  // Run for real against Spirality's own config, the key missing: doctor names it and fails.
  const t = await standInTracker(SPIRALITY, SPIRALITY.githubRepo);
  const f = projectFolder(t.config, expected.map((s) => s.name).filter((n) => n !== 'CLAUDE_CODE_OAUTH_TOKEN'));
  try {
    const r = await f.runAsync([join(ROOT, 'scripts/doctor.mjs')]);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stdout, /^CLAUDE_CODE_OAUTH_TOKEN\s+MISSING$/m);
  } finally { f.cleanup(); await t.close(); }
});

/**
 * scripts/claude_token_to_doppler.sh with a stand-in doppler (DOPPLER_BIN)
 * that keeps what `secrets set` is given on stdin in a file and answers
 * `secrets get` from it, printing a table holding the value on a set, as the
 * real one does. `set` and `get` say how each answers: 'ok', 'fail', or
 * (get only) 'other' for a different value.
 */
function storeToken(input, { set = 'ok', get = 'ok' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'token-store-'));
  try {
    const stored = join(dir, 'stored');
    const doppler = join(dir, 'doppler');
    writeFileSync(doppler, [
      '#!/bin/bash',
      `printf '%s\\n' "$*" >> "${join(dir, 'calls')}"`,
      'if [ "$1 $2" = "secrets set" ]; then',
      `  [ "${set}" = ok ] || { echo "Doppler Error: forbidden" >&2; exit 1; }`,
      `  cat > "${stored}"; echo "| NAME | VALUE |"; echo "| $3 | $(cat "${stored}") |"; exit 0`,
      'fi',
      'if [ "$1 $2" = "secrets get" ]; then',
      `  [ "${get}" = fail ] && { echo "Doppler Error: unable to reach" >&2; exit 1; }`,
      `  [ "${get}" = other ] && { echo "something-else"; exit 0; }`,
      `  cat "${stored}"; echo; exit 0`,
      'fi',
      'exit 9',
    ].join('\n'), { mode: 0o755 });
    const r = spawnSync('bash', [join(ROOT, 'scripts/claude_token_to_doppler.sh')], {
      cwd: ROOT, input, encoding: 'utf8', env: { ...process.env, DOPPLER_BIN: doppler, SPIRALITY_PROJECT: '' },
    });
    const read = (f) => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } };
    return { ...r, calls: read('calls'), stored: read('stored') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const STORE_TOKEN = 'standin-claude-store-token-9c1d';

test('claude_token_to_doppler.sh stores the pasted token in Spirality\'s Doppler on stdin, reads it back, and never prints it (SP-385)', () => {
  const r = storeToken(`alpha\n  ${STORE_TOKEN}\r\nn\n`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stored, STORE_TOKEN, 'what reached Doppler is not the pasted token, trimmed');
  assert.match(r.stdout, new RegExp(`^Stored: CLAUDE_CODE_OAUTH_TOKEN_ALPHA is set in Doppler ${SPIRALITY.dopplerProject}/${SPIRALITY.dopplerConfig} and reads back the same \\(the value is not shown\\)\\.$`, 'm'));
  assert.ok(!(r.stdout + r.stderr).includes(STORE_TOKEN), 'the token was printed');
  assert.ok(!r.calls.includes(STORE_TOKEN), 'the token went on a command line');
  assert.deepEqual(r.calls.trim().split('\n'), [
    `secrets set CLAUDE_CODE_OAUTH_TOKEN_ALPHA --project ${SPIRALITY.dopplerProject} --config ${SPIRALITY.dopplerConfig} --silent`,
    `secrets get CLAUDE_CODE_OAUTH_TOKEN_ALPHA --plain --project ${SPIRALITY.dopplerProject} --config ${SPIRALITY.dopplerConfig}`,
  ]);
});

test('claude_token_to_doppler.sh exits non-zero, saying so and never printing the token, when the write or the read-back fails (SP-385)', () => {
  for (const [how, said] of [
    [{ set: 'fail' }, /^NOT stored: Doppler refused the write to /m],
    [{ get: 'fail' }, /^NOT stored: the write was sent, but CLAUDE_CODE_OAUTH_TOKEN_ALPHA could not be read back from Doppler .* \(doppler exited 1\)/m],
    [{ get: 'other' }, /^NOT stored: CLAUDE_CODE_OAUTH_TOKEN_ALPHA in Doppler .* reads back different from what was pasted\./m],
  ]) {
    const r = storeToken(`alpha\n${STORE_TOKEN}\nn\n`, how);
    assert.equal(r.status, 1, JSON.stringify(how));
    assert.match(r.stderr, said);
    assert.doesNotMatch(r.stdout, /^Stored:/m);
    assert.ok(!(r.stdout + r.stderr).includes(STORE_TOKEN), `the token was printed (${JSON.stringify(how)})`);
  }
  const empty = storeToken('alpha\n\n');
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /^NOT stored: no token was pasted\./m);
  assert.equal(empty.calls, '', 'doppler was called with nothing to store');
  const spaced = storeToken('alpha\ntwo words\n');
  assert.equal(spaced.status, 1);
  assert.match(spaced.stderr, /is not one token/);
  assert.equal(spaced.calls, '');
});

test('with dopplerOperatorConfig set, doctor expects the operator\'s sign-in there and nowhere else, every other key in dopplerConfig (SP-465)', () => {
  assert.ok(OPERATOR_CONFIG, 'Spirality\'s own file names the operator\'s config');
  const target = doctorTarget(SPIRALITY_FILE);
  assert.deepEqual(target.configs, [SPIRALITY_FILE.dopplerConfig, OPERATOR_CONFIG]);
  const operatorSeat = TRACKER_SEATS.find((s) => s.kind === 'human').secret;
  for (const s of target.expected) {
    assert.deepEqual(s.configs, s.name === operatorSeat ? [OPERATOR_CONFIG] : [SPIRALITY_FILE.dopplerConfig], s.name);
  }
  // Before the move: in the lanes' config, and inherited into the operator's.
  // Doctor flags the lanes' copy rather than calling it "not needed" (SP-465 review).
  const lanesNames = new Set(target.expected.map((s) => s.name));
  const before = doctorReport({ [SPIRALITY_FILE.dopplerConfig]: lanesNames, [OPERATOR_CONFIG]: new Set([operatorSeat]) }, target.expected, target.configs);
  assert.equal(before.ok, false);
  assert.deepEqual(before.rows.find((r) => r.name === operatorSeat).cells, { [SPIRALITY_FILE.dopplerConfig]: 'MUST GO', [OPERATOR_CONFIG]: 'present' });
  // After the move: only in the operator's config, and everything is in place.
  const afterLanes = new Set([...lanesNames].filter((n) => n !== operatorSeat));
  const after = doctorReport({ [SPIRALITY_FILE.dopplerConfig]: afterLanes, [OPERATOR_CONFIG]: new Set([operatorSeat]) }, target.expected, target.configs);
  assert.equal(after.ok, true);
  assert.deepEqual(after.rows.find((r) => r.name === operatorSeat).cells, { [SPIRALITY_FILE.dopplerConfig]: 'not needed', [OPERATOR_CONFIG]: 'present' });
  // A report with the operator's sign-in only in the lanes' config fails: it is missing where it belongs.
  const left = doctorReport({ [SPIRALITY_FILE.dopplerConfig]: lanesNames, [OPERATOR_CONFIG]: new Set() }, target.expected, target.configs);
  assert.equal(left.ok, false);
  const row = left.rows.find((r) => r.name === operatorSeat);
  assert.deepEqual(row.cells, { [SPIRALITY_FILE.dopplerConfig]: 'MUST GO', [OPERATOR_CONFIG]: 'MISSING' });
  // A project that does not run the tracker has no operator seat, so the field changes nothing for it.
  assert.deepEqual(doctorTarget({ ...GUEST, dopplerOperatorConfig: 'prd_operator' }).configs, ['prd']);
});

test('doctor knows the per-account Claude tokens and the switch (SP-583)', () => {
  const { configs, expected } = doctorTarget(SPIRALITY);
  const lanes = configs[0];
  const base = new Set(expected.map((e) => e.name).filter((n) => n !== 'CLAUDE_ACCOUNT' && n !== 'CLAUDE_CODE_OAUTH_TOKEN'));
  const cell = (report, name) => report.rows.find((r) => r.name === name).cells[lanes];
  // Only the plain key, no switch: as before, with the switch shown as not set and still ok.
  const plain = doctorReport({ [lanes]: new Set([...base, 'CLAUDE_CODE_OAUTH_TOKEN']) }, expected, configs);
  assert.equal(plain.ok, true);
  assert.equal(cell(plain, 'CLAUDE_ACCOUNT'), 'not set');
  // Neither: the plain key is MISSING, as before.
  const none = doctorReport({ [lanes]: base }, expected, configs);
  assert.equal(none.ok, false);
  assert.equal(cell(none, 'CLAUDE_CODE_OAUTH_TOKEN'), 'MISSING');
  // The switch names an account whose token is stored: the plain key is not needed.
  const names = new Set([...base, 'CLAUDE_ACCOUNT', 'CLAUDE_CODE_OAUTH_TOKEN_ACME']);
  const via = doctorReport({ [lanes]: names }, expected, configs, { switchValue: 'acme' });
  assert.equal(via.ok, true);
  assert.equal(cell(via, 'CLAUDE_CODE_OAUTH_TOKEN'), 'via account');
  // The switch names an account with no token and there is no plain key: not ok.
  assert.equal(doctorReport({ [lanes]: new Set([...base, 'CLAUDE_ACCOUNT']) }, expected, configs, { switchValue: 'acme' }).ok, false);
});

test('claudeSignIn says which account the lanes use, by name and never by value (SP-583)', () => {
  const s = (names, v) => claudeSignIn(new Set(names), v);
  assert.equal(s(['CLAUDE_CODE_OAUTH_TOKEN'], null).line, null);
  assert.match(s(['CLAUDE_CODE_OAUTH_TOKEN_ACME'], 'acme').line, /sign in as account acme \(CLAUDE_CODE_OAUTH_TOKEN_ACME\)/);
  assert.match(s(['CLAUDE_CODE_OAUTH_TOKEN'], 'acme').line, /names account acme, but CLAUDE_CODE_OAUTH_TOKEN_ACME is not stored, so the plain CLAUDE_CODE_OAUTH_TOKEN is used/);
  assert.match(s([], 'acme').line, /machine's own sign-in/);
  assert.match(s([], 'a b').line, /not a plain account name/);
});
