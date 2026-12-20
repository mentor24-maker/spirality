'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { refusal } = require('./block_plutil_in_place.cjs');

const HOOK = join(__dirname, 'block_plutil_in_place.cjs');
const run = (command, env = {}) => spawnSync('node', [HOOK], {
  input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
  encoding: 'utf8',
  env: { PATH: process.env.PATH, ...env },
});

const REFUSED = [
  'plutil -extract ProgramArguments json "$P"',
  'P=a.plist\nplutil -extract ProgramArguments json "$P" 2>/dev/null | head -c 400',
  'plutil -extract Label xml1 f.plist',
  'plutil -convert xml1 f.plist',
  'plutil -convert json f.plist',
  'plutil -convert "$FMT" f.plist',
  'plutil -convert xml1 f.plist > out.xml',
  'plutil -convert xml1 f.plist 2>&1',
  "ssh mac-mini.local 'plutil -convert xml1 ~/Library/LaunchAgents/x.plist'",
  'ssh mac-mini.local "plutil -extract Label json \\"$P\\""',
  "ssh mac-mini.local <<'EOF'\nplutil -convert xml1 x.plist\nEOF",
  'bash -c "cd x && plutil -convert xml1 f.plist"',
  'cd x && plutil -convert xml1 f.plist',
  'true; plutil -convert xml1 f.plist',
  'echo f.plist | xargs plutil -convert xml1',
  '/usr/bin/plutil -convert xml1 f.plist',
  '$(which plutil) -convert xml1 f.plist',
  '"$(command -v plutil)" -convert xml1 f.plist',
  '`which plutil` -convert xml1 f.plist',
  '"plutil" -convert xml1 f.plist',
  "plu''til -convert xml1 f.plist",
  '\\plutil -convert xml1 f.plist',
  'plutil \\\n  -convert xml1 f.plist',
  'echo "$(plutil -extract Label json f.plist)"',
  // -o on the next command does not cover this one.
  'plutil -convert xml1 f.plist && cc -o out x.c',
];

const ALLOWED = [
  'plutil -extract ProgramArguments json -o - "$P"',
  'plutil -extract Label xml1 f.plist -o /tmp/copy.plist',
  'plutil -convert json -o - f.plist',
  'plutil -convert xml1 -o /tmp/copy.plist f.plist',
  "ssh mac-mini.local 'plutil -convert xml1 -o - x.plist'",
  'plutil -p f.plist',
  'plutil -lint f.plist',
  'plutil -lint -s "$tmp"',
  'for f in ~/Library/LaunchAgents/*.plist; do plutil -lint "$f" >/dev/null || echo "DAMAGED $f"; done',
  'plutil -extract Label raw f.plist',
  'plutil -extract Label raw -expect string f.plist',
  'plutil -help',
  'grep -n plutil docs/DOCTRINE.md',
  'grep -rn "plutil -convert" docs',
  'git log --grep="plutil -extract"',
  '',
];

for (const command of REFUSED) {
  test(`refused: ${JSON.stringify(command)}`, () => assert.ok(refusal(command)));
}
for (const command of ALLOWED) {
  test(`let through: ${JSON.stringify(command)}`, () => assert.equal(refusal(command), null));
}

test('the installers\' own plutil lines are let through', () => {
  for (const name of ['install_loop_runner.sh', 'install_tracker_funnel.sh']) {
    const lines = readFileSync(join(__dirname, '..', name), 'utf8').split('\n').filter((l) => l.includes('plutil'));
    assert.ok(lines.length > 0, `${name} no longer mentions plutil`);
    for (const line of lines) assert.equal(refusal(line), null, line);
  }
});

test('refused in a hand-run session and a lane alike, naming the safe forms', () => {
  for (const env of [{}, { LOOP_RUNNER_PID: '1' }]) {
    const r = run('plutil -convert xml1 x.plist', env);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /plutil -p <file>/);
    assert.match(r.stderr, /-o - <file>/);
    assert.match(r.stderr, /DOCTRINE 6\.27/);
  }
});

test('a safe command, another tool and unreadable input pass silently', () => {
  const safe = run('plutil -extract Label json -o - x.plist');
  assert.equal(safe.status, 0);
  assert.equal(safe.stderr, '');
  for (const input of ['not json', JSON.stringify({ tool_name: 'Read', tool_input: { command: 'plutil -convert xml1 x' } })]) {
    assert.equal(spawnSync('node', [HOOK], { input, encoding: 'utf8' }).status, 0);
  }
});
