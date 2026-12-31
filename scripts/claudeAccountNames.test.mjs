import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CLAUDE_ACCOUNT_SWITCH_KEY, CLAUDE_TOKEN_KEY_PREFIX, CLAUDE_PAID_API_KEY_NAME, CLAUDE_PAID_API_SWITCH_KEY, CLAUDE_PAID_API_ACCOUNT, claudeAccountKey, claudeAccountChoice, claudeAccountRecordFile } from './lib/claudeAccount.mjs';

const SH = fileURLToPath(new URL('./lib/claude_account.sh', import.meta.url));

test('the Node names for the per-account Claude sign-in agree with the shell file the runner sources (SP-583)', () => {
  const sh = (code) => spawnSync('bash', ['-c', `source "${SH}"; ${code}`], { encoding: 'utf8' });
  assert.equal(sh('printf %s "$CLAUDE_ACCOUNT_SWITCH_KEY"').stdout, CLAUDE_ACCOUNT_SWITCH_KEY);
  assert.equal(sh('printf %s "$CLAUDE_TOKEN_KEY_PREFIX"').stdout, CLAUDE_TOKEN_KEY_PREFIX);
  assert.equal(sh('printf %s "$CLAUDE_PAID_API_KEY_NAME"').stdout, CLAUDE_PAID_API_KEY_NAME);
  assert.equal(sh('printf %s "$CLAUDE_PAID_API_SWITCH_KEY"').stdout, CLAUDE_PAID_API_SWITCH_KEY);
  assert.equal(sh('printf %s "$CLAUDE_PAID_API_ACCOUNT"').stdout, CLAUDE_PAID_API_ACCOUNT);
  for (const name of ['acme', 'Acme_2', '9x', '', 'a b', '_x', 'a-b']) {
    const r = sh(`claude_account_key "${name}"`);
    assert.equal(r.status === 0 ? r.stdout.trim() : null, claudeAccountKey(name), `name "${name}"`);
  }
});

test('the account record reader picks the accounts with quota, the switch first, and says which is in use (SP-645)', () => {
  const now = Date.parse('2026-12-18T20:00:00Z');
  const keys = ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA', 'CLAUDE_CODE_OAUTH_TOKEN_BETA', 'CLAUDE_CODE_OAUTH_TOKEN_GAMMA', 'CLAUDE_CODE_OAUTH_TOKEN'];
  const rec = (out) => JSON.stringify({ out, inUse: '', switchSeen: 'alpha' });
  const future = new Date(now + 3600_000).toISOString();
  const r = claudeAccountChoice({ keys, switchValue: 'alpha', recordText: rec({ alpha: future }), nowMs: now });
  assert.equal(r.kind, 'use');
  assert.deepEqual(r.order, ['beta', 'gamma']);
  assert.equal(r.inUse, 'beta');
  assert.equal(r.skipped[0].account, 'alpha');
  for (const recordText of [null, 'nope', rec({}), rec({ alpha: new Date(now - 1).toISOString() })]) {
    assert.equal(claudeAccountChoice({ keys, switchValue: 'alpha', recordText, nowMs: now }).kind, 'none');
  }
  const all = claudeAccountChoice({ keys, switchValue: 'alpha', recordText: rec({ alpha: future, beta: future, gamma: new Date(now + 60_000).toISOString() }), nowMs: now });
  assert.equal(all.kind, 'all-out');
  assert.equal(all.first.account, 'gamma');
  assert.match(claudeAccountRecordFile({ logDir: '/tmp/x', projectSlug: 'demo' }), /\/tmp\/x\/demo-claude-accounts$/);
});
