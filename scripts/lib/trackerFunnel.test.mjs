// scripts/install_tracker_funnel.sh (SP-152) against a stand-in `tailscale`
// that keeps its routes in a JSON file, a stand-in `launchctl`, and real
// tracker servers on a free port: one on today's code, one standing in for
// a tracker still running code from before the public address existed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../tracker/store.mjs';
import { startServer } from '../../tracker/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, '..', 'install_tracker_funnel.sh');
const OWN_CONFIG = JSON.parse(readFileSync(join(HERE, '..', '..', 'spirality.project.json'), 'utf8'));
// .invalid never resolves, so the outside check can never reach the internet from a test.
const PUBLIC = 'https://mini.invalid:8443';

/** StarCaster's routes on 443, as the Mini had them on 2026-11-06. */
const STARCASTER = {
  TCP: { 443: { HTTPS: true } },
  Web: { 'mini.invalid:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' }, '/live': { Proxy: 'http://127.0.0.1:8091' } } } },
  AllowFunnel: { 'mini.invalid:443': true },
};

// The stand-in tailscale: `--socket S serve status --json`, `--socket S funnel --bg --yes --https=P TARGET`
// and `--socket S funnel --yes --https=P off`, against $FAKE_TS_STATE. Every call is logged to $FAKE_TS_LOG.
const FAKE_TS = `#!/usr/bin/env node
const { readFileSync, writeFileSync, appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_TS_LOG, args.join(' ') + '\\n');
if (args[0] !== '--socket' || !args[1]) { console.error('no --socket'); process.exit(1); }
const rest = args.slice(2);
const state = JSON.parse(readFileSync(process.env.FAKE_TS_STATE, 'utf8'));
const save = () => writeFileSync(process.env.FAKE_TS_STATE, JSON.stringify(state));
if (rest.join(' ') === 'status --json') {
  // Up only while the stand-in launchd has a copy of tailscaled loaded (SP-492).
  const jobs = process.env.FAKE_STATE ? require('node:fs').readdirSync(process.env.FAKE_STATE + '/jobs') : ['x'];
  if (!jobs.some((j) => j.endsWith('tailscaled'))) { console.error('failed to connect to local tailscaled'); process.exit(1); }
  process.stdout.write(JSON.stringify({ BackendState: process.env.FAKE_TS_BACKEND || 'Running', Self: { DNSName: (process.env.FAKE_TS_NAME || 'mini.invalid') + '.' } }));
  process.exit(0);
}
if (rest.join(' ') === 'serve status --json') { process.stdout.write(Object.keys(state).length ? JSON.stringify(state) : ''); process.exit(0); }
if (rest[0] === 'funnel') {
  if (process.env.FAKE_TS_FAIL) { console.error('funnel failed'); process.exit(1); }
  const port = (rest.find((a) => a.startsWith('--https=')) ?? '').slice(8);
  const key = 'mini.invalid:' + port;
  if (rest.at(-1) === 'off') {
    delete state.TCP[port]; delete state.Web[key]; delete state.AllowFunnel[key]; save(); process.exit(0);
  }
  if (!rest.includes('--bg')) { console.error('foreground'); process.exit(1); }
  state.TCP ??= {}; state.Web ??= {}; state.AllowFunnel ??= {};
  state.TCP[port] = { HTTPS: true };
  state.Web[key] = { Handlers: { '/': { Proxy: rest.at(-1) } } };
  state.AllowFunnel[key] = true;
  if (process.env.FAKE_TS_CLOBBER) delete state.Web['mini.invalid:443'].Handlers['/live'];
  save(); process.exit(0);
}
console.error('unknown call: ' + rest.join(' ')); process.exit(1);
`;

function scratch(port, { loaded = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-funnel-'));
  const config = { ...OWN_CONFIG, trackerPort: port, trackerPublicUrl: PUBLIC, tailscaleLabel: 'com.example.tailscaled', tailscaleSocket: join(dir, 'ts.sock'), logDir: join(dir, 'logs') };
  mkdirSync(join(dir, 'LaunchDaemons'));
  mkdirSync(join(dir, 'LaunchAgents'));
  writeFileSync(join(dir, 'spirality.project.json'), JSON.stringify(config));
  writeFileSync(join(dir, 'tailscale'), FAKE_TS);
  chmodSync(join(dir, 'tailscale'), 0o755);
  writeFileSync(join(dir, 'launchctl'), `#!/bin/bash\n${loaded ? 'printf "123\\t0\\tcom.example.tailscaled\\n"' : 'true'}\n`);
  chmodSync(join(dir, 'launchctl'), 0o755);
  writeFileSync(join(dir, 'state.json'), JSON.stringify(STARCASTER));
  writeFileSync(join(dir, 'calls.log'), '');
  return dir;
}

// Asynchronous on purpose: the trackers answer from this same process, so a
// blocking spawn would leave the script's curl with nobody to answer it.
function run(dir, args = [], extra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [SCRIPT, ...args], {
      cwd: dir,
      env: { ...process.env, SPIRALITY_PROJECT: dir, SPIRALITY_DAEMONS_DIR: join(dir, 'LaunchDaemons'), SPIRALITY_AGENTS_DIR: join(dir, 'LaunchAgents'), FUNNEL_OUTSIDE_TRIES: '2', FUNNEL_OUTSIDE_PAUSE: '0', TAILSCALE_BIN: join(dir, 'tailscale'), LAUNCHCTL_BIN: join(dir, 'launchctl'), FAKE_TS_STATE: join(dir, 'state.json'), FAKE_TS_LOG: join(dir, 'calls.log'), ...extra },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, out, err, state: JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')), calls: readFileSync(join(dir, 'calls.log'), 'utf8') }));
  });
}

async function tracker() {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-funnel-db-'));
  const store = openStore(join(dir, 'tracker.db'));
  const server = await startServer({ store, port: 0, publicUrl: PUBLIC });
  return { port: server.address().port, close: () => new Promise((r) => server.close(() => { store.close?.(); r(); })) };
}

/** A tracker on code from before SP-152: answers /me 401 with no Strict-Transport-Security. */
async function oldTracker() {
  const server = createServer((req, res) => { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"unauthorized"}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, close: () => new Promise((r) => server.close(r)) };
}

test('putting the route on: port 8443 leads to the tracker, StarCaster\'s 443 routes are untouched, and it is read back', async () => {
  const t = await tracker();
  try {
    const dir = scratch(t.port);
    const r = await run(dir);
    assert.deepEqual(r.state.Web['mini.invalid:8443'], { Handlers: { '/': { Proxy: `http://127.0.0.1:${t.port}` } } });
    assert.equal(r.state.AllowFunnel['mini.invalid:8443'], true);
    assert.deepEqual(r.state.Web['mini.invalid:443'], STARCASTER.Web['mini.invalid:443'], 'StarCaster\'s routes are as they were');
    assert.match(r.calls, /--socket \S+ts\.sock funnel --bg --yes --https=8443 http:\/\/127\.0\.0\.1:\d+/, 'through the socket, in the background');
    assert.match(r.out, /Read back: port 8443 leads to the tracker, and every other route is as it was/);
    assert.match(r.out, /funnel: +on/);
    assert.match(r.out, new RegExp(`tracker: +http://127.0.0.1:${t.port}/me answers 401`));
    // The outside address cannot be reached from a test (.invalid), and the run says so rather than passing.
    assert.match(r.out, /outside: +https:\/\/mini\.invalid:8443\/me answers 000/);
    assert.match(r.out, /Waiting for https:\/\/mini\.invalid:8443\/me to answer \(a new Funnel port's certificate can take a minute\)/);
    assert.match(r.err, /The route is on, but https:\/\/mini\.invalid:8443\/me has not answered 401 yet/);
    assert.equal(r.status, 1);

    // Run again: nothing is rewritten.
    const again = await run(dir);
    assert.match(again.out, /The route was already on/);
    assert.equal(again.calls.match(/funnel --bg/g).length, 1);

    // --status says it is on; --off takes it off and leaves 443 alone.
    assert.match((await run(dir, ["--status"])).out, /funnel: +on/);
    const off = await run(dir, ['--off']);
    assert.equal(off.status, 0, off.err);
    assert.match(off.out, /Taken off and read back/);
    assert.equal(off.state.Web['mini.invalid:8443'], undefined);
    assert.deepEqual(off.state.Web['mini.invalid:443'], STARCASTER.Web['mini.invalid:443']);
    const status = await run(dir, ['--status']);
    assert.equal(status.status, 1);
    assert.match(status.out, /funnel: +OFF/);
    assert.equal((await run(dir, ["--off"])).status, 0, 'off when already off is fine');
  } finally { await t.close(); }
});

test('a tracker still on older code is never published: refused, exit 3, nothing written', async () => {
  const t = await oldTracker();
  try {
    const r = await run(scratch(t.port));
    assert.equal(r.status, 3);
    assert.match(r.err, /running code from before SP-152/);
    assert.doesNotMatch(r.calls, /funnel/);
    assert.deepEqual(r.state, STARCASTER);
  } finally { await t.close(); }
});

test('a port someone else already uses is refused, and so is taking off a route that is not ours', async () => {
  const t = await tracker();
  try {
    const dir = scratch(t.port);
    const theirs = { ...STARCASTER, Web: { ...STARCASTER.Web, 'mini.invalid:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } };
    writeFileSync(join(dir, 'state.json'), JSON.stringify(theirs));
    const r = await run(dir);
    assert.equal(r.status, 3);
    assert.match(r.err, /Refusing: other: port 8443 carries/);
    assert.deepEqual(r.state, theirs);
    const off = await run(dir, ['--off']);
    assert.equal(off.status, 3);
    assert.deepEqual(off.state, theirs);
  } finally { await t.close(); }
});

test('a failed write, a change to another route, or tailscaled not loaded each says so and fails', async () => {
  const t = await tracker();
  try {
    const failed = await run(scratch(t.port), [], { FAKE_TS_FAIL: '1' });
    assert.equal(failed.status, 1);
    assert.match(failed.err, /FAILED: tailscale funnel did not take the route/);
    assert.doesNotMatch(failed.out, /Read back/);

    const clobbered = await run(scratch(t.port), [], { FAKE_TS_CLOBBER: '1' });
    assert.equal(clobbered.status, 1);
    assert.match(clobbered.err, /FAILED: another route changed/);

    const down = await run(scratch(t.port, { loaded: false }));
    assert.equal(down.status, 1);
    assert.match(down.err, /tailscaled: NOT loaded under com\.example\.tailscaled/);
    assert.doesNotMatch(down.calls, /funnel/);

    // A job whose label only starts the same is not Tailscale's job.
    const lookalike = scratch(t.port, { loaded: false });
    writeFileSync(join(lookalike, 'launchctl'), '#!/bin/bash\nprintf "123\\t0\\tcom.example.tailscaled.helper\\n"\n');
    const near = await run(lookalike);
    assert.equal(near.status, 1);
    assert.match(near.err, /tailscaled: NOT loaded under com\.example\.tailscaled/);
    assert.doesNotMatch(near.calls, /funnel/);
  } finally { await t.close(); }
});

test('bad usage exits 2', () => {
  const r = spawnSync('bash', [SCRIPT, '--bogus'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage:/);
});

// ── tailscaled as a system service (SP-492) ───────────────────────────────
// --system-tailscale, --uninstall-system-tailscale and the status line, run
// for real against launchd, id, dscl, chown, plutil and curl stood in (as
// scripts/lib/systemTracker.test.mjs does for the tracker). Nothing here
// touches /Library/LaunchDaemons or this machine's launchd.
const UID = '501';
const USER = 'fakeuser';
// launchd kept in files, one per loaded job: <domain>__<label>, gui/<uid> as gui-<uid>.
const FAKE_LAUNCHCTL = `#!/bin/bash
S="$FAKE_STATE"
echo "$*" >> "$S/calls"
key() { echo "$S/jobs/$(echo "$1" | tr '/' '-')__$2"; }
case "$1" in
  print)
    if [ "$2" = "gui/${UID}" ]; then [ -z "\${FAKE_NO_GUI:-}" ] && exit 0; exit 113; fi
    d="\${2%/*}"; l="\${2##*/}"
    [ -f "$(key "$d" "$l")" ] || exit 113
    printf '%s = {\\n\\tpid = 4242\\n\\tlast exit code = 0\\n}\\n' "$2"; exit 0 ;;
  bootout)
    d="\${2%/*}"; l="\${2##*/}"
    [ "$d" = system ] && [ -n "\${FAKE_SLOW_SYSTEM_STOP:-}" ] && exit 0
    rm -f "$(key "$d" "$l")"; exit 0 ;;
  bootstrap)
    if [ "$2" = system ] && [ -n "\${FAKE_SYSTEM_BOOTSTRAPS:-}" ]; then
      echo x >> "$S/sysboots"
      [ "$(wc -l < "$S/sysboots")" -le "$FAKE_SYSTEM_BOOTSTRAPS" ] || { echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; }
    fi
    l="$(awk '/<key>Label<\\/key>/ { getline; gsub(/.*<string>|<\\/string>.*/, ""); print; exit }' "$3")"
    [ -f "$(key "$2" "$l")" ] && { echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; }
    touch "$(key "$2" "$l")"; exit 0 ;;
  list)
    for f in "$S/jobs/gui-${UID}__"*; do [ -e "$f" ] && printf '123\\t0\\t%s\\n' "\${f##*__}"; done
    exit 0 ;;
esac
exit 0
`;
const FAKE_ID = `#!/bin/bash
case "$*" in
  -u) [ -n "\${FAKE_ROOT:-}" ] && echo 0 || echo ${UID} ;;
  -un) [ -n "\${FAKE_ROOT:-}" ] && echo root || echo ${USER} ;;
  "-u ${USER}") echo ${UID} ;;
  *) exec /usr/bin/id "$@" ;;
esac
`;
const STUBS = {
  launchctl: FAKE_LAUNCHCTL,
  id: FAKE_ID,
  dscl: '#!/bin/bash\necho "NFSHomeDirectory: $FAKE_HOME"\n',
  chown: '#!/bin/bash\necho "chown $*" >> "$FAKE_STATE/calls"\n',
  plutil: '#!/bin/bash\ngrep -q "</plist>" "${@: -1}"\n',
  // The process launchd runs holds the socket $FAKE_LSOF_SOCK (ours, unless a test says another copy holds it).
  lsof: '#!/bin/bash\nprintf "p4242\\nn%s\\n" "$FAKE_LSOF_SOCK"\n',
  // The public address answers 502 for its first $FAKE_PUBLIC_502 calls, then 401.
  curl: `#!/bin/bash
if [[ "$*" == *mini.invalid* ]] && [ -n "\${FAKE_PUBLIC_502:-}" ]; then
  echo x >> "$FAKE_STATE/public-calls"
  [ "$(wc -l < "$FAKE_STATE/public-calls")" -gt "$FAKE_PUBLIC_502" ] || { printf 502; exit 0; }
fi
printf 401
`,
};

/** A scratch Mac: the funnel's scratch folder, a home, a stand-in launchd, and StarCaster's desktop tailscaled loaded on our socket. */
function systemScratch() {
  const dir = scratch(1);
  const bin = join(dir, 'bin');
  const state = join(dir, 'launchd');
  for (const d of [bin, join(state, 'jobs'), join(dir, 'home'), join(dir, 'logs')]) mkdirSync(d, { recursive: true });
  for (const [name, text] of Object.entries(STUBS)) writeFileSync(join(bin, name), text, { mode: 0o755 });
  writeFileSync(join(state, 'calls'), '');
  // The tracker's route is already on, as on the Mini: it lives in tailscaled's state.
  writeFileSync(join(dir, 'state.json'), JSON.stringify({
    TCP: { ...STARCASTER.TCP, 8443: { HTTPS: true } },
    Web: { ...STARCASTER.Web, 'mini.invalid:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:1' } } } },
    AllowFunnel: { ...STARCASTER.AllowFunnel, 'mini.invalid:8443': true },
  }));
  writeFileSync(join(dir, 'tailscaled'), '#!/bin/bash\n', { mode: 0o755 });
  const sock = join(dir, 'ts.sock');
  const agents = join(dir, 'LaunchAgents');
  // Its file is not named after its label, as nothing says it must be.
  const theirs = join(agents, 'other-tailscaled.plist');
  writeFileSync(theirs, `<plist><dict><key>Label</key>\n<string>com.other.tailscaled</string>\n<key>ProgramArguments</key>\n<array>\n<string>/opt/x/bin/tailscaled</string>\n<string>--socket=${sock}</string>\n</array></dict></plist>\n`);
  // A job on another socket is someone else's and is never touched.
  const unrelated = join(agents, 'com.other.unrelated.plist');
  writeFileSync(unrelated, `<plist><dict><key>Label</key>\n<string>com.other.unrelated</string>\n<string>/opt/x/bin/tailscaled</string>\n<string>--socket=/elsewhere.sock</string>\n</dict></plist>\n`);
  writeFileSync(join(state, 'jobs', `gui-${UID}__com.other.tailscaled`), '');
  writeFileSync(join(state, 'jobs', `gui-${UID}__com.other.unrelated`), '');
  const daemon = join(dir, 'LaunchDaemons', 'com.example.tailscaled.plist');
  const loaded = (domain, label) => existsSync(join(state, 'jobs', `${domain}__${label}`));
  const go = (args, env = {}) => {
    const r = spawnSync('bash', [SCRIPT, ...args], {
      cwd: dir, encoding: 'utf8',
      env: {
        ...process.env, SPIRALITY_PROJECT: dir, PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, 'home'), FAKE_HOME: join(dir, 'home'), FAKE_STATE: state,
        SUDO_USER: USER, SPIRALITY_DAEMONS_DIR: join(dir, 'LaunchDaemons'), SPIRALITY_AGENTS_DIR: agents,
        TAILSCALE_BIN: join(dir, 'tailscale'), TAILSCALED_BIN: join(dir, 'tailscaled'), FAKE_TS_STATE: join(dir, 'state.json'), FAKE_TS_LOG: join(dir, 'calls.log'),
        LAUNCHD_WAIT_SECONDS: '2', TS_READY_WAIT_SECONDS: '1', FUNNEL_OUTSIDE_TRIES: '1', FAKE_LSOF_SOCK: sock, ...env,
      },
    });
    return r;
  };
  const root = (args, env = {}) => go(args, { FAKE_ROOT: '1', ...env });
  const aside = join(dir, 'logs', `${OWN_CONFIG.projectSlug}-tailscaled.set-aside.other-tailscaled.plist`);
  const env = (extra = {}) => ({
    ...process.env, SPIRALITY_PROJECT: dir, PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, 'home'), FAKE_HOME: join(dir, 'home'), FAKE_STATE: state,
    SUDO_USER: USER, SPIRALITY_DAEMONS_DIR: join(dir, 'LaunchDaemons'), SPIRALITY_AGENTS_DIR: agents,
    TAILSCALE_BIN: join(dir, 'tailscale'), TAILSCALED_BIN: join(dir, 'tailscaled'), FAKE_TS_STATE: join(dir, 'state.json'), FAKE_TS_LOG: join(dir, 'calls.log'),
    LAUNCHD_WAIT_SECONDS: '2', TS_READY_WAIT_SECONDS: '1', FUNNEL_OUTSIDE_TRIES: '1', FAKE_LSOF_SOCK: sock, FAKE_ROOT: '1', ...extra,
  });
  return { dir, sock, theirs, unrelated, daemon, aside, state, loaded, go, root, env };
}

test('--system-tailscale without sudo changes nothing and prints the one command (exit 3)', () => {
  const m = systemScratch();
  const r = m.go(['--system-tailscale']);
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stdout, /needs administrator rights/);
  assert.match(r.stdout, /sudo \S+install_tracker_funnel\.sh --system-tailscale/);
  assert.equal(existsSync(m.daemon), false);
  assert.ok(existsSync(m.theirs));
  assert.ok(m.loaded(`gui-${UID}`, 'com.other.tailscaled'));
  // --status names the desktop-session job on our socket, and says it stops with the session.
  const st = m.go(['--status']);
  assert.match(st.stdout, /tailscaled: desktop-session job — 123\t0\tcom\.other\.tailscaled\. It stops when the Mac's desktop session ends/);
  assert.match(st.stdout, /to start it at boot instead: sudo \S+ --system-tailscale/);
});

test('--system-tailscale: the desktop job on our socket is stopped and set aside, the system service runs as the user on the same state, and the undo puts it back', () => {
  const m = systemScratch();
  const r = m.root(['--system-tailscale']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const plist = readFileSync(m.daemon, 'utf8');
  assert.match(plist, /<key>Label<\/key>\s*<string>com\.example\.tailscaled<\/string>/);
  assert.match(plist, /<key>UserName<\/key>\s*<string>fakeuser<\/string>/);
  assert.ok(plist.includes(`<string>--socket=${m.sock}</string>`), 'the same socket');
  assert.ok(plist.includes(`<string>--statedir=${m.dir}</string>`), 'the same state folder: no new sign-in, the same name');
  assert.ok(plist.includes('<string>--tun=userspace-networking</string>'));
  assert.ok(m.loaded('system', 'com.example.tailscaled'));
  assert.equal(m.loaded(`gui-${UID}`, 'com.other.tailscaled'), false, 'two copies on one state folder never run');
  assert.equal(existsSync(m.theirs), false, 'its plist is set aside so the next login does not start it');
  assert.ok(existsSync(join(m.dir, 'logs', `${OWN_CONFIG.projectSlug}-tailscaled.set-aside.other-tailscaled.plist`)), 'set aside under its own file name');
  assert.ok(existsSync(m.unrelated) && m.loaded(`gui-${UID}`, 'com.other.unrelated'), 'a job on another socket is left alone');
  assert.match(r.stdout, /Installed com\.example\.tailscaled as a system service .* signed in as mini\.invalid/);
  assert.match(r.stdout, /tailscaled: system service com\.example\.tailscaled — 4242\t0\tcom\.example\.tailscaled/);
  assert.match(r.stdout, /funnel: +on/);
  assert.match(r.stdout, /Done: Tailscale runs as a system service/);

  // --status, without sudo, reads the system domain.
  const st = m.go(['--status']);
  assert.equal(st.status, 0, st.stdout + st.stderr);
  assert.match(st.stdout, /tailscaled: system service com\.example\.tailscaled — 4242/);

  // The undo: the system service goes, the desktop job comes back loaded.
  const un = m.root(['--uninstall-system-tailscale']);
  assert.equal(un.status, 0, un.stdout + un.stderr);
  assert.equal(existsSync(m.daemon), false);
  assert.equal(m.loaded('system', 'com.example.tailscaled'), false);
  assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'));
  assert.match(un.stdout, /The desktop-session job com\.other\.tailscaled is back in place and running/);
  assert.match(un.stdout, /tailscaled: desktop-session job/);

  // With nothing set aside, the undo refuses: it would leave no tailscaled at all.
  const again = m.root(['--uninstall-system-tailscale']);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /Refusing: no desktop-session job was set aside/);
});

test('a system copy that needs a sign-in, or comes up under another name, is removed and the desktop job put back', () => {
  for (const [env, why] of [[{ FAKE_TS_BACKEND: 'NeedsLogin' }, /needs a browser sign-in/], [{ FAKE_TS_NAME: 'mini-1.invalid' }, /runs as mini-1\.invalid, not mini\.invalid/]]) {
    const m = systemScratch();
    const r = m.root(['--system-tailscale'], env);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, why);
    assert.match(r.stderr, /NOT INSTALLED: com\.example\.tailscaled as a system service/);
    assert.equal(existsSync(m.daemon), false);
    assert.equal(m.loaded('system', 'com.example.tailscaled'), false);
    assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'), 'what ran before runs again');
  }
});

test('the undo with nobody logged in refuses and changes nothing', () => {
  const m = systemScratch();
  assert.equal(m.root(['--system-tailscale']).status, 0);
  const r = m.root(['--uninstall-system-tailscale'], { FAKE_NO_GUI: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has no desktop session on this Mac right now/);
  assert.ok(existsSync(m.daemon) && m.loaded('system', 'com.example.tailscaled'));
});

test('a system service that comes up but whose status fails is never called done', () => {
  const m = systemScratch();
  // Someone else's route on the tracker's port.
  writeFileSync(join(m.dir, 'state.json'), JSON.stringify({ ...STARCASTER, Web: { ...STARCASTER.Web, 'mini.invalid:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } } } } }));
  const r = m.root(['--system-tailscale']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /funnel: +NOT OURS/);
  assert.match(r.stderr, /NOT DONE: Tailscale runs as a system service, but a line above did not pass/);
  assert.match(r.stderr, /Undo, if needed: sudo \S+ --uninstall-system-tailscale/);
  assert.doesNotMatch(r.stdout, /Done:/);
});

test('on a new Mac, a route that is not on yet is said, not failed: the next step puts it on', () => {
  const m = systemScratch();
  writeFileSync(join(m.dir, 'state.json'), JSON.stringify(STARCASTER));
  const r = m.root(['--system-tailscale']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /funnel: +OFF/);
  assert.match(r.stdout, /Done: Tailscale runs as a system service/);
  assert.match(r.stdout, /The public route is off; put it on \(no sudo\): \S+install_tracker_funnel\.sh/);
  // --status, though, still fails while it is off.
  assert.equal(m.go(['--status']).status, 1);
});

test('a public address that answers 502 once, then 401, is waited for: a good install is done', () => {
  const m = systemScratch();
  const r = m.root(['--system-tailscale'], { FAKE_PUBLIC_502: '1', FUNNEL_OUTSIDE_TRIES: '3', FUNNEL_OUTSIDE_PAUSE: '0' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Waiting for https:\/\/mini\.invalid:8443\/me to answer/);
  assert.match(r.stdout, /outside: .* answers 401/);
  assert.match(r.stdout, /Done:/);
  assert.doesNotMatch(r.stderr, /NOT DONE/);
});

test('the printed sudo command works from any folder: the config is read from the repository', () => {
  const env = { ...process.env, TAILSCALE_BIN: '/usr/bin/true' };
  delete env.SPIRALITY_PROJECT;
  const r = spawnSync('bash', [SCRIPT, '--system-tailscale'], { cwd: tmpdir(), encoding: 'utf8', env });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /sudo \S+install_tracker_funnel\.sh --system-tailscale/);
});

/** Run the script (--system-tailscale unless ARGS say) in its own process group, and send the group SIGNAL once stdout shows WHEN. */
function cutOff(m, signal, when, extra = {}, { closeOutput = false, args = ['--system-tailscale'] } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [SCRIPT, ...args], { cwd: m.dir, detached: true, env: m.env(extra) });
    let out = ''; let err = ''; let sent = false;
    child.stdout.on('data', (d) => {
      out += d;
      if (!sent && when.test(out)) {
        sent = true;
        // A terminal that has closed: nothing reads what the script says any more.
        if (closeOutput) { child.stdout.destroy(); child.stderr.destroy(); }
        process.kill(-child.pid, signal);
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, out, err, sent }));
  });
}

test('a switch cut off part way puts back what ran before, even with its terminal gone', async () => {
  // Right after the desktop job stopped, before the system plist is written:
  // the system stop hangs a moment so the signal lands there.
  for (const [signal, extra] of [['SIGHUP', {}], ['SIGINT', {}], ['SIGTERM', {}]]) {
    const m = systemScratch();
    writeFileSync(join(m.dir, 'bin', 'launchctl'), FAKE_LAUNCHCTL.replace('case "$1" in', 'case "$1" in\n  bootout) [ "$2" = system/com.example.tailscaled ] && [ ! -e "$S/slowed" ] && { touch "$S/slowed"; sleep 2; } ;;\nesac\ncase "$1" in'), { mode: 0o755 });
    const r = await cutOff(m, signal, /Stopped the desktop-session job/, extra, { closeOutput: signal === 'SIGHUP' });
    assert.ok(r.sent);
    assert.equal(r.status, 1, `${signal}: ${r.out}${r.err}`);
    assert.equal(existsSync(m.daemon), false, `${signal}: no system plist left`);
    assert.equal(m.loaded('system', 'com.example.tailscaled'), false);
    assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'), `${signal}: the desktop job is back and running`);
    assert.equal(existsSync(m.aside), false);
    const record = readFileSync(join(m.dir, 'logs', `${OWN_CONFIG.projectSlug}-tailscaled-switch.log`), 'utf8');
    assert.match(record, /Putting back what ran before/, `${signal}: the switch log keeps the record`);
    assert.match(record, /The desktop-session job com\.other\.tailscaled is back in place and running/);
    if (signal !== 'SIGHUP') assert.match(r.err, /Putting back what ran before/, `${signal}: the rollback is said on the terminal`);
  }
  // While the new system copy is waiting to come up (it needs a sign-in), terminal gone.
  const m = systemScratch();
  const r = await cutOff(m, 'SIGHUP', /Stopped the desktop-session job/, { FAKE_TS_BACKEND: 'NeedsLogin', TS_READY_WAIT_SECONDS: '20' }, { closeOutput: true });
  assert.equal(r.status, 1);
  assert.equal(existsSync(m.daemon), false);
  assert.equal(m.loaded('system', 'com.example.tailscaled'), false);
  assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'));
});

test('a system copy slow to stop in the rollback: the desktop plist goes back and the start command is printed', () => {
  const m = systemScratch();
  const r = m.root(['--system-tailscale'], { FAKE_TS_BACKEND: 'NeedsLogin', FAKE_SLOW_SYSTEM_STOP: '1' });
  assert.equal(r.status, 1);
  assert.equal(existsSync(m.daemon), false, 'the system plist is gone, so a reboot never starts it');
  assert.ok(existsSync(m.theirs), 'the desktop plist is back, so a login starts it');
  assert.ok(r.stderr.includes(`once it has, start it (as yourself, no sudo): launchctl bootstrap gui/${UID} ${m.theirs}`.replace(/^o/, 'O')), r.stderr);
});

test('a re-run whose earlier system plist goes back but does not load keeps the desktop job set aside', () => {
  const m = systemScratch();
  assert.equal(m.root(['--system-tailscale']).status, 0);
  const r = m.root(['--system-tailscale'], { FAKE_TS_BACKEND: 'NeedsLogin', FAKE_SYSTEM_BOOTSTRAPS: '1' });
  assert.equal(r.status, 1);
  assert.ok(existsSync(m.daemon), 'the earlier system plist is back');
  assert.match(r.stderr, /earlier plist is back at \S+, but did not load\. Start it with: sudo launchctl bootstrap system /);
  assert.match(r.stderr, /The desktop-session job stays set aside/);
  assert.equal(existsSync(m.theirs), false, 'never both at the next reboot and login');
  assert.ok(existsSync(m.aside));
});

test('the undo stops a desktop copy already loaded before loading it again, and waits for it to answer', () => {
  const m = systemScratch();
  assert.equal(m.root(['--system-tailscale']).status, 0);
  writeFileSync(join(m.state, 'jobs', `gui-${UID}__com.other.tailscaled`), '');
  const un = m.root(['--uninstall-system-tailscale']);
  assert.equal(un.status, 0, un.stdout + un.stderr);
  assert.ok(m.loaded(`gui-${UID}`, 'com.other.tailscaled'));
  assert.match(un.stdout, /back in place and running/);
  // A desktop copy that never comes up signed in is not called done.
  assert.equal(m.root(['--system-tailscale']).status, 0);
  const bad = m.root(['--uninstall-system-tailscale'], { FAKE_TS_BACKEND: 'NeedsLogin' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /FAILED: the desktop-session job is loaded, but within 1s it needs a browser sign-in/);
});

test('as root, only the system steps and --status run', () => {
  const m = systemScratch();
  const r = m.root(['--off']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Refusing: run as root/);
});

/** The stand-in launchd, with one call slowed once: MATCH is a bash test on "$1" and "$2". */
function slowOnce(m, match) {
  writeFileSync(join(m.dir, 'bin', 'launchctl'), FAKE_LAUNCHCTL.replace('case "$1" in', `case "$1" in\n  *) if ${match} && [ ! -e "$S/slowed" ]; then touch "$S/slowed"; sleep 2; fi ;;\nesac\ncase "$1" in`), { mode: 0o755 });
}

test('a switch cut off while the desktop job is still stopping starts it again', async () => {
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) {
    const m = systemScratch();
    slowOnce(m, '[ "$1" = bootout ] && [ "$2" = gui/501/com.other.tailscaled ]');
    const r = await cutOff(m, signal, /Stopping the desktop-session job/);
    assert.ok(r.sent);
    assert.equal(r.status, 1, `${signal}: ${r.out}${r.err}`);
    assert.equal(existsSync(m.daemon), false);
    assert.equal(m.loaded('system', 'com.example.tailscaled'), false);
    assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'), `${signal}: the desktop job runs again: ${r.err}`);
    assert.match(r.err, /Putting back what ran before/, `${signal}: said on the terminal`);
    assert.match(r.out + r.err, /The desktop-session job com\.other\.tailscaled is back in place and running/);
  }
});

test('an undo cut off while the system copy stops puts the system service back', async () => {
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) {
    const m = systemScratch();
    assert.equal(m.root(['--system-tailscale']).status, 0);
    slowOnce(m, '[ "$1" = bootout ] && [ "$2" = system/com.example.tailscaled ]');
    const r = await cutOff(m, signal, /Stopping the system service/, {}, { args: ['--uninstall-system-tailscale'] });
    assert.ok(r.sent);
    assert.equal(r.status, 1, `${signal}: ${r.out}${r.err}`);
    assert.ok(existsSync(m.daemon) && m.loaded('system', 'com.example.tailscaled'), `${signal}: the system service runs again: ${r.err}`);
    assert.equal(m.loaded(`gui-${UID}`, 'com.other.tailscaled'), false, 'never both');
    assert.ok(existsSync(m.aside), 'the desktop job stays set aside');
    assert.match(r.err, /The undo was cut off/);
    assert.match(r.err, /The system service com\.example\.tailscaled is running again, as before; nothing was undone/);
  }
});

test('an undo cut off while the desktop job loads still starts it', async () => {
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) {
    const m = systemScratch();
    assert.equal(m.root(['--system-tailscale']).status, 0);
    slowOnce(m, `[ "$1" = bootstrap ] && [ "$2" = gui/${UID} ]`);
    const r = await cutOff(m, signal, /Starting the desktop-session job/, {}, { args: ['--uninstall-system-tailscale'] });
    assert.ok(r.sent);
    assert.equal(r.status, 1, `${signal}: ${r.out}${r.err}`);
    assert.equal(existsSync(m.daemon), false);
    assert.equal(m.loaded('system', 'com.example.tailscaled'), false);
    assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'), `${signal}: the desktop job runs: ${r.err}`);
    assert.match(r.err, /the desktop-session job is put back/);
  }
});

test('an undo whose public address answers 502 once, then 401, is waited for: exit 0', () => {
  const m = systemScratch();
  assert.equal(m.root(['--system-tailscale']).status, 0);
  const un = m.root(['--uninstall-system-tailscale'], { FAKE_PUBLIC_502: '1', FUNNEL_OUTSIDE_TRIES: '3', FUNNEL_OUTSIDE_PAUSE: '0' });
  assert.equal(un.status, 0, un.stdout + un.stderr);
  assert.match(un.stdout, /Waiting for https:\/\/mini\.invalid:8443\/me to answer/);
  assert.match(un.stdout, /outside: .* answers 401/);
});

test('a tailscaled started some other way, answering on the socket, is never taken for the system service', () => {
  const m = systemScratch();
  const r = m.root(['--system-tailscale'], { FAKE_LSOF_SOCK: '/somewhere/else.sock' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /NOT READY: com\.example\.tailscaled .* is not system\/com\.example\.tailscaled's own process \(pid 4242\)/);
  assert.equal(existsSync(m.daemon), false);
  assert.ok(existsSync(m.theirs) && m.loaded(`gui-${UID}`, 'com.other.tailscaled'), 'what ran before runs again');
});
