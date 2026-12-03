// The tracker and its nightly backup as system services (SP-491):
// install_loop_runner.sh --system-tracker, --uninstall-system-tracker and
// --print-system-plists, run for real against a scratch copy of the
// installer, with launchctl, id, dscl, chown and plutil stood in. Nothing here
// touches /Library/LaunchDaemons or this machine's launchd.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const USER = 'fakeuser';
const UID = '501';

// launchd, kept in files: one file per loaded job, named <domain>__<label>
// with the slash in gui/<uid> turned into a dash. FAKE_FAIL_SYSTEM makes
// every bootstrap into the system domain fail, as a bad plist would;
// FAKE_STUCK_GUI makes a bootout in the desktop session never finish. Like
// the real one, \`list\` shows the system domain when run as root and the
// desktop session's otherwise.
const FAKE_LAUNCHCTL = `#!/bin/bash
S="$FAKE_STATE"
echo "$*" >> "$S/calls"
key() { echo "$S/jobs/$(echo "$1" | tr '/' '-')__$2"; }
case "$1" in
  print)
    d="\${2%/*}"; l="\${2##*/}"
    [ -f "$(key "$d" "$l")" ] || exit 113
    printf '%s = {\\n\\tpid = 4242\\n\\tlast exit code = 0\\n}\\n' "$2"; exit 0 ;;
  bootout)
    d="\${2%/*}"; l="\${2##*/}"
    [ "$d" != system ] && [ -n "\${FAKE_STUCK_GUI:-}" ] && exit 0
    rm -f "$(key "$d" "$l")"; exit 0 ;;
  bootstrap)
    if [ "$2" = system ] && [ -n "\${FAKE_FAIL_SYSTEM:-}" ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
    l="$(awk '/<key>Label<\\/key>/ { getline; gsub(/.*<string>|<\\/string>.*/, ""); print; exit }' "$3")"
    touch "$(key "$2" "$l")"; exit 0 ;;
  list)
    printf 'PID\\tStatus\\tLabel\\n'
    if [ -n "\${FAKE_ROOT:-}" ]; then dom=system; else dom="gui-${UID}"; fi
    for f in "$S/jobs/\${dom}__"*; do [ -e "$f" ] && printf '123\\t0\\t%s\\n' "\${f##*__}"; done
    exit 0 ;;
esac
exit 0
`;
// Root when FAKE_ROOT is set, the Mac user otherwise.
const FAKE_ID = `#!/bin/bash
case "$*" in
  -u) [ -n "\${FAKE_ROOT:-}" ] && echo 0 || echo ${UID} ;;
  -un) [ -n "\${FAKE_ROOT:-}" ] && echo root || echo ${USER} ;;
  "-u ${USER}") echo ${UID} ;;
  *) exec /usr/bin/id "$@" ;;
esac
`;
const FAKE_DSCL = `#!/bin/bash
[ -n "\${FAKE_DSCL_FAIL:-}" ] && { echo "eDSRecordNotFound" >&2; exit 56; }
echo "NFSHomeDirectory: $FAKE_HOME"
`;
// The tracker answers /me with 401 while launchd has a copy of it loaded,
// unless FAKE_TRACKER_DEAD (a server that crashes on every start).
const FAKE_CURL = `#!/bin/bash
if [ -z "\${FAKE_TRACKER_DEAD:-}" ] && ls "$FAKE_STATE"/jobs/*__com.scratch.tracker >/dev/null 2>&1; then printf 401; else printf 000; fi
`;
// plutil is the Mac's own (CI runs on Linux): a plist with no <plist> fails its lint.
const FAKE_PLUTIL = `#!/bin/bash
echo "plutil $*" >> "$FAKE_STATE/calls"
grep -q '</plist>' "\${@: -1}"
`;
const FAKE_CHOWN = `#!/bin/bash
echo "chown $*" >> "$FAKE_STATE/calls"
`;

/** A scratch Spirality folder with the installer, a manifest and a home, and the stand-ins. */
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'system-tracker-'));
  const sp = join(root, 'spirality');
  const home = join(root, 'home');
  const state = join(root, 'state');
  const bin = join(root, 'bin');
  const daemons = join(root, 'LaunchDaemons');
  for (const d of [join(sp, 'scripts/lib'), join(home, '.local/bin'), join(home, 'Library/LaunchAgents'), join(state, 'jobs'), bin, daemons]) mkdirSync(d, { recursive: true });
  copyFileSync(join(REPO, 'scripts/install_loop_runner.sh'), join(sp, 'scripts/install_loop_runner.sh'));
  symlinkSync(join(REPO, 'scripts/project_config.mjs'), join(sp, 'scripts/project_config.mjs'));
  for (const f of ['launchd_reload.sh', 'gh_auth.sh', 'loopSchedule.mjs', 'releaseCheckout.mjs', 'claudeTrust.mjs']) symlinkSync(join(REPO, 'scripts/lib', f), join(sp, 'scripts/lib', f));
  symlinkSync(process.execPath, join(home, '.local/bin/node'));
  const own = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));
  writeFileSync(join(sp, 'spirality.project.json'), JSON.stringify({
    ...own, launchdPrefix: 'com.scratch', projectSlug: 'scratch', logDir: join(root, 'logs'),
    trackerDataDir: join(root, 'data'), trackerPort: 1, trackerHost: '127.0.0.1',
  }));
  for (const [name, text] of [['launchctl', FAKE_LAUNCHCTL], ['id', FAKE_ID], ['dscl', FAKE_DSCL], ['chown', FAKE_CHOWN], ['plutil', FAKE_PLUTIL], ['curl', FAKE_CURL]]) writeFileSync(join(bin, name), text, { mode: 0o755 });
  writeFileSync(join(state, 'calls'), '');
  // --status reads the checkout's branch: a git folder, as on the Mini.
  spawnSync('git', ['init', '-q', '-b', 'main', sp]);
  const agent = (job) => join(home, 'Library/LaunchAgents', `com.scratch.${job}.plist`);
  const daemon = (job) => join(daemons, `com.scratch.${job}.plist`);
  const loaded = (domain, job) => existsSync(join(state, 'jobs', `${domain.replace('/', '-')}__com.scratch.${job}`));
  /** Put a desktop-session copy of a job in place, loaded. */
  const desktopCopy = (job) => {
    writeFileSync(agent(job), `<plist><dict><key>Label</key>\n<string>com.scratch.${job}</string></dict></plist>\n`);
    writeFileSync(join(state, 'jobs', `gui-${UID}__com.scratch.${job}`), '');
  };
  const run = (args, env = {}) => {
    const r = spawnSync('bash', [join(sp, 'scripts/install_loop_runner.sh'), ...args], {
      encoding: 'utf8',
      cwd: sp,
      env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, FAKE_HOME: home, FAKE_STATE: state,
        SUDO_USER: USER, SPIRALITY_DAEMONS_DIR: daemons, LAUNCHD_WAIT_SECONDS: '2', TRACKER_ANSWER_WAIT_SECONDS: '2', SPIRALITY_PROJECT: '', ...env,
      },
    });
    return { ...r, calls: readFileSync(join(state, 'calls'), 'utf8').trim().split('\n').filter(Boolean) };
  };
  return { root, sp, home, daemons, agent, daemon, loaded, desktopCopy, run, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('without administrator rights, --system-tracker changes nothing and prints the exact sudo command', () => {
  const s = scratch();
  try {
    s.desktopCopy('tracker');
    const r = s.run(['--system-tracker']);
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stdout, /^Nothing was changed: /m);
    assert.match(r.stdout, new RegExp(`^  sudo ${s.sp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/scripts/install_loop_runner\\.sh --system-tracker$`, 'm'));
    assert.deepEqual(readdirSync(s.daemons), [], 'no system plist written');
    assert.ok(existsSync(s.agent('tracker')), 'the desktop copy is untouched');
    assert.ok(s.loaded(`gui/${UID}`, 'tracker'), 'and still running');
    assert.ok(!r.calls.some((c) => /^(bootout|bootstrap|chown)/.test(c)), r.calls.join('\n'));
  } finally { s.done(); }
});

test('--print-system-plists shows both plists, run as the Mac user, kept alive and started at load, and writes nothing', () => {
  const s = scratch();
  try {
    const r = s.run(['--print-system-plists']);
    assert.equal(r.status, 0, r.stderr);
    const parts = Object.fromEntries(r.stdout.split(/^=== /m).slice(1).map((p) => [p.slice(0, p.indexOf('\n')), p.slice(p.indexOf('\n') + 1)]));
    const tracker = parts[s.daemon('tracker')];
    const backup = parts[s.daemon('tracker-backup')];
    assert.ok(tracker && backup, Object.keys(parts).join(', '));
    for (const text of [tracker, backup]) {
      assert.match(text, new RegExp(`<key>UserName</key>\\s*<string>${USER}</string>`));
      assert.match(text, /<key>HOME<\/key>\s*<string>[^<]*\/home<\/string>/);
    }
    assert.match(tracker, /<key>KeepAlive<\/key>\s*<true\/>/);
    assert.match(tracker, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(tracker, /tracker\/server\.mjs<\/string>/);
    assert.match(backup, /<key>StartCalendarInterval<\/key>/);
    assert.match(backup, /scripts\/run_backup\.sh<\/string>/);
    assert.deepEqual(readdirSync(s.daemons), []);
    // A desktop-session plist carries no UserName.
    const own = s.run(['--print-plists']);
    assert.doesNotMatch(own.stdout, /UserName/);
  } finally { s.done(); }
});

test('with sudo: the desktop copies are stopped and removed first, then both load in the system domain', () => {
  const s = scratch();
  try {
    s.desktopCopy('tracker');
    s.desktopCopy('tracker-backup');
    const r = s.run(['--system-tracker'], { FAKE_ROOT: '1' });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    for (const job of ['tracker', 'tracker-backup']) {
      assert.ok(existsSync(s.daemon(job)), `${job}: system plist written`);
      assert.match(readFileSync(s.daemon(job), 'utf8'), new RegExp(`<key>UserName</key>\\s*<string>${USER}</string>`));
      assert.ok(!existsSync(s.agent(job)), `${job}: desktop plist removed`);
      assert.ok(s.loaded('system', job), `${job}: loaded in the system domain`);
      assert.ok(!s.loaded(`gui/${UID}`, job), `${job}: no desktop copy running`);
      const stop = r.calls.indexOf(`bootout gui/${UID}/com.scratch.${job}`);
      const load = r.calls.indexOf(`bootstrap system ${s.daemon(job)}`);
      assert.ok(stop >= 0 && load > stop, `${job}: the desktop copy stops before the system copy loads\n${r.calls.join('\n')}`);
      assert.ok(r.calls.includes(`chown root:wheel ${s.daemon(job)}`), `${job}: owned by root`);
      assert.ok(r.calls.some((c) => c.startsWith('plutil -lint')), 'the plist is linted before it is written');
      assert.match(r.stdout, new RegExp(`Installed com\\.scratch\\.${job} as a system service`));
    }
    assert.equal(readdirSync(join(s.root, 'logs')).filter((f) => f.includes('desktop-copy')).length, 0, 'the set-aside copies are gone once the system ones load');
    assert.match(r.stdout, /^kind:     system service — macOS starts it at boot, with nobody logged in, and runs it as fakeuser$/m);
    assert.match(r.stdout, /^loaded:   yes — 4242\t0\tcom\.scratch\.tracker$/m);
    assert.match(r.stdout, /^answers:  yes/m, 'the tracker is checked');
    assert.match(r.stdout, /^Done: the tracker answers/m);
    assert.match(r.stdout, /^Check the next text you get from the tracker/m);
    assert.match(r.stdout, /undo with: sudo .*--uninstall-system-tracker$/m);

    // The undo puts both back in the desktop session.
    const u = s.run(['--uninstall-system-tracker'], { FAKE_ROOT: '1' });
    assert.equal(u.status, 0, `${u.stdout}\n${u.stderr}`);
    for (const job of ['tracker', 'tracker-backup']) {
      assert.ok(!existsSync(s.daemon(job)) && !s.loaded('system', job), `${job}: system service gone`);
      assert.ok(existsSync(s.agent(job)) && s.loaded(`gui/${UID}`, job), `${job}: desktop copy back and loaded`);
      assert.doesNotMatch(readFileSync(s.agent(job), 'utf8'), /UserName/);
    }
    assert.match(u.stdout, /^kind:     desktop-session job — it stops when the Mac's desktop session ends/m);
    // Run under sudo, the status asks the desktop session by name: \`launchctl list\` as root shows only system jobs.
    assert.match(u.stdout, /^loaded:   yes — 4242\t0\tcom\.scratch\.tracker$/m);
    assert.match(u.stdout, /^loaded:   yes — 4242\t0\tcom\.scratch\.tracker-backup$/m);
  } finally { s.done(); }
});

test('with sudo, a system copy that does not load: said, never a success line, and the desktop copy is put back running', () => {
  const s = scratch();
  try {
    s.desktopCopy('tracker');
    const before = readFileSync(s.agent('tracker'), 'utf8');
    const r = s.run(['--system-tracker'], { FAKE_ROOT: '1', FAKE_FAIL_SYSTEM: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /NOT LOADED: system\/com\.scratch\.tracker — launchctl bootstrap kept failing/);
    assert.match(r.stderr, /FAILED: 2 job\(s\) are NOT system services/);
    assert.doesNotMatch(r.stdout, /as a system service \(/);
    assert.doesNotMatch(r.stdout, /^Done\./m);
    assert.deepEqual(readdirSync(s.daemons), [], 'no system plist left behind');
    assert.equal(readFileSync(s.agent('tracker'), 'utf8'), before, 'the desktop plist is back, unchanged');
    assert.ok(s.loaded(`gui/${UID}`, 'tracker'), 'and running again');
  } finally { s.done(); }
});

test('run as root, the installer refuses everything but the system-service steps', () => {
  const s = scratch();
  try {
    for (const args of [['--install'], ['--uninstall'], []]) {
      const r = s.run(args, { FAKE_ROOT: '1' });
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /only does --system-tracker and --uninstall-system-tracker/);
    }
    const noSudo = s.run(['--system-tracker'], { FAKE_ROOT: '1', SUDO_USER: '' });
    assert.equal(noSudo.status, 1);
    assert.match(noSudo.stderr, /run this with sudo from the account of the Mac user/);
  } finally { s.done(); }
});

test('--status names a system service as one, in the lanes\' loaded-line shape, and warns when a desktop copy sits beside it', () => {
  const s = scratch();
  try {
    const r0 = s.run(['--system-tracker'], { FAKE_ROOT: '1' });
    assert.equal(r0.status, 0, r0.stderr);
    s.desktopCopy('tracker');
    const r = s.run(['--status']);
    assert.equal(r.status, 0, r.stderr);
    const tracker = r.stdout.slice(r.stdout.indexOf('── tracker\n'));
    assert.match(tracker, new RegExp(`^schedule: INSTALLED at ${s.daemon('tracker').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.match(tracker, /^kind:     system service/m);
    assert.match(tracker, /^WARNING:  a desktop-session copy is installed too/m);
    assert.match(tracker, /^loaded:   yes — 4242\t0\tcom\.scratch\.tracker$/m);
  } finally { s.done(); }
});

test('a re-run that fails never deletes the system copy that was there: its plist goes back, and is loaded again when it can be', () => {
  const s = scratch();
  try {
    s.desktopCopy('tracker');
    s.desktopCopy('tracker-backup');
    const first = s.run(['--system-tracker'], { FAKE_ROOT: '1' });
    assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
    const before = { tracker: readFileSync(s.daemon('tracker'), 'utf8'), 'tracker-backup': readFileSync(s.daemon('tracker-backup'), 'utf8') };
    const r = s.run(['--system-tracker'], { FAKE_ROOT: '1', FAKE_FAIL_SYSTEM: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /NOT INSTALLED: com\.scratch\.tracker as a system service/);
    assert.doesNotMatch(r.stdout, /^Done/m);
    for (const job of ['tracker', 'tracker-backup']) {
      assert.equal(readFileSync(s.daemon(job), 'utf8'), before[job], `${job}: the earlier system plist is back, unchanged`);
      assert.ok(!existsSync(s.agent(job)), `${job}: no desktop copy appears`);
    }
    // FAKE_FAIL_SYSTEM fails every system bootstrap, so the restore says it did not load, with the command.
    assert.match(r.stderr, /earlier plist is back at .*com\.scratch\.tracker\.plist, but did not load\. Start it with: sudo launchctl bootstrap system /);

    // With loads working again, a re-run whose tracker never answers restores the earlier copy, loaded.
    const d = s.run(['--system-tracker'], { FAKE_ROOT: '1', FAKE_TRACKER_DEAD: '1' });
    assert.equal(d.status, 1);
    assert.match(d.stderr, /NOT ANSWERING: com\.scratch\.tracker — launchd has it, but .*\/me did not answer 401/);
    assert.match(d.stderr, /The system service as it was before is back in place and running/);
    assert.equal(readFileSync(s.daemon('tracker'), 'utf8'), before.tracker);
    assert.ok(s.loaded('system', 'tracker'));
  } finally { s.done(); }
});

test('a first install whose tracker never answers is rolled back: the desktop copy is put back, running, and no success line', () => {
  const s = scratch();
  try {
    s.desktopCopy('tracker');
    const before = readFileSync(s.agent('tracker'), 'utf8');
    const r = s.run(['--system-tracker'], { FAKE_ROOT: '1', FAKE_TRACKER_DEAD: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /NOT ANSWERING: com\.scratch\.tracker/);
    assert.match(r.stderr, /FAILED: 1 job\(s\) are NOT system services: com\.scratch\.tracker /);
    assert.doesNotMatch(r.stdout, /^Done/m);
    assert.ok(!existsSync(s.daemon('tracker')) && !s.loaded('system', 'tracker'), 'no system copy left');
    assert.equal(readFileSync(s.agent('tracker'), 'utf8'), before);
    assert.ok(s.loaded(`gui/${UID}`, 'tracker'), 'the desktop copy runs again');
  } finally { s.done(); }
});

test('a desktop copy that does not stop in time: nothing else changes, and the command that starts it again is printed', () => {
  const s = scratch();
  try {
    s.desktopCopy('tracker');
    const r = s.run(['--system-tracker'], { FAKE_ROOT: '1', FAKE_STUCK_GUI: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /desktop-session copy did not stop/);
    assert.ok(r.stderr.includes(`start it again (as yourself, no sudo): launchctl bootstrap gui/${UID} ${s.agent('tracker')}`), r.stderr);
    assert.ok(existsSync(s.agent('tracker')), 'the desktop plist is left where it was');
    assert.ok(!existsSync(s.daemon('tracker')));
  } finally { s.done(); }
});

test('under sudo, a dscl that fails says so instead of ending silently', () => {
  const s = scratch();
  try {
    const r = s.run(['--system-tracker'], { FAKE_ROOT: '1', FAKE_DSCL_FAIL: '1' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not find fakeuser's home folder/);
  } finally { s.done(); }
});
