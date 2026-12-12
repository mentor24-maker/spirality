import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CLAUDE_ACCOUNT_SWITCH_KEY, CLAUDE_TOKEN_KEY_PREFIX, claudeAccountKey } from './lib/claudeAccount.mjs';

const SH = fileURLToPath(new URL('./lib/claude_account.sh', import.meta.url));

test('the Node names for the per-account Claude sign-in agree with the shell file the runner sources (SP-583)', () => {
  const sh = (code) => spawnSync('bash', ['-c', `source "${SH}"; ${code}`], { encoding: 'utf8' });
  assert.equal(sh('printf %s "$CLAUDE_ACCOUNT_SWITCH_KEY"').stdout, CLAUDE_ACCOUNT_SWITCH_KEY);
  assert.equal(sh('printf %s "$CLAUDE_TOKEN_KEY_PREFIX"').stdout, CLAUDE_TOKEN_KEY_PREFIX);
  for (const name of ['acme', 'Acme_2', '9x', '', 'a b', '_x', 'a-b']) {
    const r = sh(`claude_account_key "${name}"`);
    assert.equal(r.status === 0 ? r.stdout.trim() : null, claudeAccountKey(name), `name "${name}"`);
  }
});
