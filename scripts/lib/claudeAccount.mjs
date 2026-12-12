/**
 * The names for the lanes' per-account Claude sign-in, for Node code (SP-583).
 * scripts/lib/claude_account.sh is the original (the runner and the store and
 * switch scripts source it); this is the same two names and the same rule for
 * building a token's key, and scripts/claudeAccountNames.test.mjs sources the
 * shell file to prove the two agree. No account name is written here: the
 * names live in Doppler.
 */
export const CLAUDE_ACCOUNT_SWITCH_KEY = 'CLAUDE_ACCOUNT';
export const CLAUDE_TOKEN_KEY_PREFIX = 'CLAUDE_CODE_OAUTH_TOKEN_';
export const CLAUDE_PLAIN_TOKEN_KEY = 'CLAUDE_CODE_OAUTH_TOKEN';

/** Is `name` an account name? Letters, digits and _, starting with a letter or digit. */
export const claudeAccountValid = (name) => typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_]*$/.test(name);

/** The token's key for an account (the name upper-cased), or null for a malformed name. */
export const claudeAccountKey = (name) => (claudeAccountValid(name) ? `${CLAUDE_TOKEN_KEY_PREFIX}${name.toUpperCase()}` : null);

/**
 * What the lanes will sign in with, from the names Doppler holds and the
 * switch's value (null when there is no switch). Mirrors read_claude_token in
 * scripts/loop_runner.sh: the switch's account token, else the plain key.
 * Returns `{ via, key, account, line }`; `via` is 'account', 'plain' or
 * 'none'. Never takes or returns a token value.
 */
export function claudeSignIn(names, switchValue) {
  const has = (k) => names.has(k);
  const plain = has(CLAUDE_PLAIN_TOKEN_KEY);
  const fallback = plain ? `the plain ${CLAUDE_PLAIN_TOKEN_KEY} is used` : `no plain ${CLAUDE_PLAIN_TOKEN_KEY} either, so the lanes use the machine's own sign-in`;
  if (switchValue == null || switchValue === '') {
    return { via: plain ? 'plain' : 'none', key: plain ? CLAUDE_PLAIN_TOKEN_KEY : null, account: null, line: null };
  }
  const key = claudeAccountKey(switchValue);
  if (!key) return { via: plain ? 'plain' : 'none', key: plain ? CLAUDE_PLAIN_TOKEN_KEY : null, account: null, line: `${CLAUDE_ACCOUNT_SWITCH_KEY} is not a plain account name (letters, digits and _), so ${fallback}` };
  if (has(key)) return { via: 'account', key, account: switchValue, line: `the lanes sign in as account ${switchValue} (${key})` };
  return { via: plain ? 'plain' : 'none', key: plain ? CLAUDE_PLAIN_TOKEN_KEY : null, account: switchValue, line: `${CLAUDE_ACCOUNT_SWITCH_KEY} names account ${switchValue}, but ${key} is not stored, so ${fallback}` };
}
