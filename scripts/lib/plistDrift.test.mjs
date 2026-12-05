// The command-drift check (lib/plistDrift.mjs, scripts/plist_drift.mjs, SP-499).
// Every plist lives in a scratch folder; nothing here reads or writes the real
// ~/Library/LaunchAgents or /Library/LaunchDaemons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkAndPost, compareJobs, parseExpected, programArguments, renderPost, signature, statusLine, updateCommand,
} from './plistDrift.mjs';

const CLI = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'plist_drift.mjs');

const plist = (label, args, { hour = 3, env = 'a' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
${args.map((a) => `        <string>${a}</string>`).join('\n')}
    </array>
    <key>StartCalendarInterval</key>
    <dict><key>Hour</key><integer>${hour}</integer></dict>
    <key>EnvironmentVariables</key>
    <dict><key>TRACKER_DB</key><string>${env}</string></dict>
</dict>
</plist>`;

const COMMANDS = { agentCommand: '/inst --install', systemCommand: 'sudo /inst --system-tracker', takeOverCommand: '' };

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'plist-drift-'));
  const agents = join(root, 'LaunchAgents');
  const daemons = join(root, 'LaunchDaemons');
  mkdirSync(agents); mkdirSync(daemons);
  const expectedText = (entries) => entries.map(([path, args, opt]) => `=== ${path}\n${plist(path.split('/').pop().replace('.plist', ''), args, opt)}\n`).join('');
  const put = (path, args, opt) => writeFileSync(path, plist('x', args, opt));
  return { root, agents, daemons, expectedText, put, agent: (j) => join(agents, `com.t.${j}.plist`), daemon: (j) => join(daemons, `com.t.${j}.plist`) };
}

const NEW_BACKUP = ['/bin/bash', '/r/scripts/run_backup.sh', '/n/node', 'tracker-backup', '/l/log', '/l/stamp'];
const OLD_BACKUP = ['/n/node', 'tracker/backup.mjs'];

test('programArguments reads the strings in order, and null for text with none', () => {
  assert.deepEqual(programArguments(plist('a', ['/bin/bash', 'a &amp; b'])), ['/bin/bash', 'a & b']);
  assert.equal(programArguments('not a plist'), null);
  assert.equal(programArguments('<key>ProgramArguments</key>\n<array>\n<string>x</string>'), null);
});

test('parseExpected splits the installer output into one block per plist path', () => {
  const blocks = parseExpected('=== /a/one.plist\nL1\nL2\n=== /b/two.plist\nM1\n');
  assert.deepEqual(blocks.map((b) => b.path), ['/a/one.plist', '/b/two.plist']);
  assert.match(blocks[0].text, /L1\nL2/);
});

test('an installed backup plist running tracker/backup.mjs is out of date, with both commands and the plain install', () => {
  const s = scratch();
  s.put(s.agent('tracker-backup'), OLD_BACKUP);
  const expected = parseExpected(s.expectedText([[s.agent('tracker-backup'), NEW_BACKUP]]));
  const [r] = compareJobs({ expected, daemonsDir: s.daemons });
  assert.equal(r.status, 'drift');
  assert.equal(r.job, 'tracker-backup');
  assert.equal(r.kind, 'agent');
  assert.equal(
    statusLine(r, COMMANDS),
    `command:  OUT OF DATE: installed runs /n/node tracker/backup.mjs, the installer now writes ${NEW_BACKUP.join(' ')}. Run /inst --install to update it.`,
  );
});

test('matching plists are up to date, even with a different environment value or time', () => {
  const s = scratch();
  s.put(s.agent('tracker-backup'), NEW_BACKUP, { hour: 5, env: 'elsewhere' });
  const expected = parseExpected(s.expectedText([[s.agent('tracker-backup'), NEW_BACKUP, { hour: 3, env: 'a' }]]));
  const [r] = compareJobs({ expected, daemonsDir: s.daemons });
  assert.equal(r.status, 'ok');
  assert.equal(statusLine(r, COMMANDS), 'command:  up to date');
});

test('arguments are compared item by item: one argument with a space is not two (SP-499)', () => {
  const s = scratch();
  s.put(s.agent('relay'), ['/r/run.sh', 'a b']);
  const expected = parseExpected(s.expectedText([[s.agent('relay'), ['/r/run.sh', 'a', 'b']]]));
  const [r] = compareJobs({ expected, daemonsDir: s.daemons });
  assert.equal(r.status, 'drift');
});

test('--status from a worktree compares nothing and says why; --project reaches the installer and the update command (SP-499)', () => {
  const s = scratch();
  s.put(s.agent('tracker-backup'), OLD_BACKUP);
  const installer = join(s.root, 'installer.sh');
  writeFileSync(installer, `#!/bin/bash\n[ "$1" = --print-expected-plists ] || exit 2\necho "$@" >> "${join(s.root, 'asked')}"\ncat <<'EOF'\n${s.expectedText([[s.agent('tracker-backup'), NEW_BACKUP]])}EOF\n`);
  const wt = spawnSync('node', [CLI, 'status', '--installer', installer, '--daemons-dir', s.daemons, '--from-worktree'], { encoding: 'utf8' });
  assert.match(wt.stdout, /^tracker-backup\tcommand:  not compared: .*worktree/m);
  assert.doesNotMatch(wt.stdout, /OUT OF DATE/);
  const proj = spawnSync('node', [CLI, 'status', '--installer', installer, '--daemons-dir', s.daemons, '--project', '/p/proj', '--label', 'proj'], { encoding: 'utf8' });
  assert.equal(readFileSync(join(s.root, 'asked'), 'utf8').trim().split('\n').pop(), '--print-expected-plists --project /p/proj');
  assert.ok(proj.stdout.trim().endsWith(`Run ${installer} --install --project /p/proj to update it.`), proj.stdout);
  const bad = spawnSync('node', [CLI, 'status', '--installer', installer, '--label', '../x'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});

test('a job installed as a system service is checked against its system copy and told the sudo command; one installed nowhere has no result', () => {
  const s = scratch();
  s.put(s.daemon('tracker-backup'), OLD_BACKUP);
  const expected = parseExpected(s.expectedText([
    [s.agent('tracker-backup'), NEW_BACKUP],
    [s.daemon('tracker-backup'), NEW_BACKUP],
    [s.agent('relay'), ['/r/run_relay.sh', '--tick']],
  ]));
  const results = compareJobs({ expected, daemonsDir: s.daemons });
  assert.equal(results.length, 1, 'the relay is installed nowhere');
  assert.equal(results[0].kind, 'system');
  assert.match(statusLine(results[0], COMMANDS), /Run sudo \/inst --system-tracker to update it\.$/);
});

test('a plist that cannot be read says so on its line, and the rest are still checked', () => {
  const s = scratch();
  writeFileSync(s.agent('relay'), 'garbage');
  s.put(s.agent('tracker-backup'), NEW_BACKUP);
  const expected = parseExpected(s.expectedText([[s.agent('relay'), ['/r/run_relay.sh']], [s.agent('tracker-backup'), NEW_BACKUP]]));
  const results = compareJobs({ expected, daemonsDir: s.daemons });
  assert.equal(results.find((r) => r.job === 'relay').status, 'unreadable');
  assert.match(statusLine(results.find((r) => r.job === 'relay'), COMMANDS), /^command:  could not be checked: .*no ProgramArguments/);
  assert.equal(results.find((r) => r.job === 'tracker-backup').status, 'ok');
  const unreadable = compareJobs({ expected, daemonsDir: s.daemons, readFile: () => { throw Object.assign(new Error('x'), { code: 'EACCES' }); } });
  assert.match(unreadable[0].why, /could not be read \(EACCES\)/);
});

test('a program swapped for another (a project\'s wizard copy) is told the take-over command when one is given', () => {
  const r = { kind: 'agent', installed: ['/proj/scripts/loop_runner.sh', 'loop-build'], expected: ['/sp/scripts/loop_runner.sh', 'loop-build'] };
  assert.equal(updateCommand(r, { ...COMMANDS, takeOverCommand: '/inst --install --take-over' }), '/inst --install --take-over');
  assert.equal(updateCommand({ ...r, installed: ['/sp/scripts/loop_runner.sh', 'loop-build', '60'] }, { ...COMMANDS, takeOverCommand: '/inst --install --take-over' }), '/inst --install');
});

function daily(s, { drift = true } = {}) {
  s.put(s.agent('tracker-backup'), drift ? OLD_BACKUP : NEW_BACKUP);
  s.put(s.agent('relay'), ['/r/run_relay.sh', '--tick']);
  const expected = parseExpected(s.expectedText([[s.agent('tracker-backup'), NEW_BACKUP], [s.agent('relay'), ['/r/run_relay.sh', '--tick']]]));
  const memory = { text: '' };
  const state = { read: () => memory.text, write: (t) => { memory.text = t; return ''; }, clear: () => { memory.text = ''; } };
  const posts = [];
  const post = async (text) => { posts.push(text); return { ok: true }; };
  return { expected, state, memory, posts, post };
}

test('the daily check posts one warning naming the out-of-date job and its update command, and not again the next day', async () => {
  const s = scratch();
  const d = daily(s);
  const run = () => checkAndPost({ expected: d.expected, daemonsDir: s.daemons, commands: COMMANDS, state: d.state, post: d.post, node: 'the-mini' });
  const first = await run();
  assert.equal(first.code, 0);
  assert.equal(d.posts.length, 1);
  assert.match(d.posts[0], /^Warning: a job on the-mini runs an older command/);
  assert.match(d.posts[0], /com\.t\.tracker-backup: installed runs \/n\/node tracker\/backup\.mjs/);
  assert.match(d.posts[0], /to update it, run: \/inst --install/);
  assert.doesNotMatch(d.posts[0], /relay/, 'a job that is up to date is not named');
  await run();
  assert.equal(d.posts.length, 1, 'the same list is not said again');
  // The list changes (a second job drifts): said again.
  s.put(s.agent('relay'), ['/r/run_relay.sh']);
  await run();
  assert.equal(d.posts.length, 2);
  assert.match(d.posts[1], /^Warning: 2 jobs on the-mini run /);
});

test('the daily check posts nothing when all match, and a job that drifts again after matching is said at once', async () => {
  const s = scratch();
  const d = daily(s, { drift: false });
  const run = () => checkAndPost({ expected: d.expected, daemonsDir: s.daemons, commands: COMMANDS, state: d.state, post: d.post, node: 'n' });
  const quiet = await run();
  assert.equal(d.posts.length, 0);
  assert.match(quiet.lines.join('\n'), /every command is up to date/);
  s.put(s.agent('tracker-backup'), OLD_BACKUP);
  await run();
  assert.equal(d.posts.length, 1);
  s.put(s.agent('tracker-backup'), NEW_BACKUP);
  await run();
  s.put(s.agent('tracker-backup'), OLD_BACKUP);
  await run();
  assert.equal(d.posts.length, 2, 'fixed, then broken again: said again');
});

test('a post that does not land exits 1, remembers nothing, and the next check tries again; a dry run posts and remembers nothing', async () => {
  const s = scratch();
  const d = daily(s);
  const failing = await checkAndPost({ expected: d.expected, daemonsDir: s.daemons, commands: COMMANDS, state: d.state, post: async () => ({ ok: false, why: 'tracker down' }), node: 'n' });
  assert.equal(failing.code, 1);
  assert.match(failing.lines.join('\n'), /could NOT post .*tracker down/);
  assert.equal(d.memory.text, '');
  const dry = await checkAndPost({ expected: d.expected, daemonsDir: s.daemons, commands: COMMANDS, state: d.state, post: d.post, node: 'n', dry: true });
  assert.equal(dry.code, 0);
  assert.equal(d.posts.length, 0);
  assert.equal(d.memory.text, '');
  assert.match(dry.lines.join('\n'), /--dry-run/);
});

test('an unreadable plist is a line, never a post', async () => {
  const s = scratch();
  writeFileSync(s.agent('relay'), 'garbage');
  const expected = parseExpected(s.expectedText([[s.agent('relay'), ['/r/run_relay.sh']]]));
  const posts = [];
  const r = await checkAndPost({ expected, daemonsDir: s.daemons, commands: COMMANDS, state: { read: () => '', write: () => '', clear() {} }, post: async (t) => { posts.push(t); return { ok: true }; }, node: 'n' });
  assert.equal(r.code, 0);
  assert.equal(posts.length, 0);
  assert.match(r.lines.join('\n'), /plist drift: relay: could not be checked/);
});

test('signature and renderPost are empty when nothing is out of date', () => {
  assert.equal(signature([{ status: 'ok' }], COMMANDS), '');
  assert.equal(renderPost([{ status: 'ok' }], COMMANDS), '');
});

test('the command line: `status` prints one line per installed job from a stand-in installer, and --dry-run `check` prints the post and sends nothing', () => {
  const s = scratch();
  s.put(s.agent('tracker-backup'), OLD_BACKUP);
  const installer = join(s.root, 'installer.sh');
  writeFileSync(installer, `#!/bin/bash\n[ "$1" = --print-expected-plists ] || exit 2\ncat <<'EOF'\n${s.expectedText([[s.agent('tracker-backup'), NEW_BACKUP]])}EOF\n`);
  const env = { ...process.env, SPIRALITY_DAEMONS_DIR: s.daemons };
  const status = spawnSync('node', [CLI, 'status', '--installer', installer, '--daemons-dir', s.daemons], { encoding: 'utf8', env });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /^tracker-backup\tcommand:  OUT OF DATE: installed runs \/n\/node tracker\/backup\.mjs, the installer now writes \/bin\/bash/m);
  assert.ok(status.stdout.trim().endsWith(`Run ${installer} --install to update it.`), status.stdout);

  const dry = spawnSync('node', [CLI, 'check', '--installer', installer, '--daemons-dir', s.daemons, '--dry-run'], { encoding: 'utf8', env });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Warning: a job on .* runs an older command/);

  const broken = join(s.root, 'broken.sh');
  writeFileSync(broken, '#!/bin/bash\necho boom >&2\nexit 7\n');
  const bad = spawnSync('node', [CLI, 'status', '--installer', broken], { encoding: 'utf8', env });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /could not read what the installer would write/);
  assert.ok(!existsSync(join(s.root, 'logs')));
  assert.equal(readFileSync(installer, 'utf8').includes('print-expected-plists'), true);
});
