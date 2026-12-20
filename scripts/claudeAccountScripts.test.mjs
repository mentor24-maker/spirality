// One Claude token per account and a switch naming the account (SP-581): the
// store script and the switch script, run against a stand-in `doppler` that
// keeps its secrets as files in a scratch folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const STORE = join(REPO, 'scripts/claude_token_to_doppler.sh');
const SWITCH = join(REPO, 'scripts/claude_account_switch.sh');

/** A scratch Doppler: `get KEY` prints the file, `set KEY` stores stdin; every argv is logged. */
function bench(seed = {}, { refuseWrites = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-account-'));
  const store = join(dir, 'store');
  mkdirSync(store);
  for (const [k, v] of Object.entries(seed)) writeFileSync(join(store, k), v);
  const doppler = join(dir, 'doppler');
  writeFileSync(doppler, `#!/bin/bash
echo "$*" >> "${dir}/argv.log"
[ "$1" = secrets ] || exit 1
case "$2" in
  get) [ -f "${store}/$3" ] || { echo "Doppler Error: Could not find requested secret: $3" >&2; exit 1; }; cat "${store}/$3" ;;
  set) ${refuseWrites ? 'exit 1' : `cat > "${store}/$3"`} ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (script, args, input, env = {}) => {
    const r = spawnSync('bash', [script, ...args], {
      input, encoding: 'utf8', env: { ...process.env, DOPPLER_BIN: doppler, ...env },
    });
    return { ...r, out: `${r.stdout}${r.stderr}` };
  };
  const secret = (k) => (existsSync(join(store, k)) ? readFileSync(join(store, k), 'utf8') : null);
  const argv = () => (existsSync(join(dir, 'argv.log')) ? readFileSync(join(dir, 'argv.log'), 'utf8') : '');
  return { run, secret, argv, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('the store script stores the token under the account\'s key, reads it back, and offers the switch', () => {
  const b = bench();
  try {
    const r = b.run(STORE, [], 'alpha\nsekret-token-1\ny\n');
    assert.equal(r.status, 0, r.out);
    assert.equal(b.secret('CLAUDE_CODE_OAUTH_TOKEN_ALPHA'), 'sekret-token-1');
    assert.equal(b.secret('CLAUDE_ACCOUNT'), 'alpha');
    assert.match(r.out, /Stored: CLAUDE_CODE_OAUTH_TOKEN_ALPHA is set/);
    assert.match(r.out, /Switched: CLAUDE_ACCOUNT is "alpha"/);
    assert.ok(!r.out.includes('sekret-token-1'), 'the value is never shown');
    assert.ok(!b.argv().includes('sekret-token-1'), 'the value is never on a command line');
  } finally { b.done(); }
});

test('answering no leaves the switch alone', () => {
  const b = bench({ CLAUDE_ACCOUNT: 'other', CLAUDE_CODE_OAUTH_TOKEN_OTHER: 'o' });
  try {
    const r = b.run(STORE, [], 'beta\ntok-2\n\n');
    assert.equal(r.status, 0, r.out);
    assert.equal(b.secret('CLAUDE_CODE_OAUTH_TOKEN_BETA'), 'tok-2');
    assert.equal(b.secret('CLAUDE_ACCOUNT'), 'other');
    assert.match(r.out, /account is unchanged/);
  } finally { b.done(); }
});

test('the store script refuses an empty or malformed account name and stores nothing', () => {
  for (const [name, status] of [['', 2], ['a b', 1], ['me@x.com', 1], ['-x', 1]]) {
    const b = bench();
    try {
      const r = b.run(STORE, [], `${name}\ntok\nn\n`);
      assert.equal(r.status, status, `${JSON.stringify(name)}: ${r.out}`);
      assert.match(r.out, /NOT stored/);
      assert.equal(b.argv().includes('set'), false);
    } finally { b.done(); }
  }
});

test('the store script says so when Doppler refuses the write', () => {
  const b = bench({}, { refuseWrites: true });
  try {
    const r = b.run(STORE, [], 'alpha\ntok\ny\n');
    assert.equal(r.status, 1);
    assert.match(r.out, /NOT stored: Doppler refused the write/);
  } finally { b.done(); }
});

test('the switch sets CLAUDE_ACCOUNT to an account that has a token, reads it back, and says the lanes move next pass', () => {
  const b = bench({ CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'tok-a', CLAUDE_CODE_OAUTH_TOKEN_BETA: 'tok-b' });
  try {
    let r = b.run(SWITCH, ['alpha']);
    assert.equal(r.status, 0, r.out);
    assert.equal(b.secret('CLAUDE_ACCOUNT'), 'alpha');
    r = b.run(SWITCH, ['beta']);
    assert.equal(r.status, 0, r.out);
    assert.equal(b.secret('CLAUDE_ACCOUNT'), 'beta');
    assert.match(r.out, /from their next pass; no restart/);
    assert.match(r.out, /paused on another account's usage limit starts again at its next check, within 15 minutes/);
    assert.match(r.out, /wakeLane\.mjs/);
    assert.ok(!r.out.includes('tok-b'));
  } finally { b.done(); }
});

test('the switch refuses an account with no stored token, an empty one, a bad name, or none given', () => {
  const b = bench({ CLAUDE_ACCOUNT: 'alpha', CLAUDE_CODE_OAUTH_TOKEN_ALPHA: 'tok-a', CLAUDE_CODE_OAUTH_TOKEN_EMPTY: '' });
  try {
    for (const name of ['ghost', 'empty']) {
      const r = b.run(SWITCH, [name]);
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /NOT switched: CLAUDE_CODE_OAUTH_TOKEN_\w+ is not stored/);
    }
    assert.equal(b.run(SWITCH, ['a b']).status, 1);
    assert.equal(b.run(SWITCH, []).status, 2);
    assert.equal(b.secret('CLAUDE_ACCOUNT'), 'alpha', 'a refusal changes nothing');
  } finally { b.done(); }
});
