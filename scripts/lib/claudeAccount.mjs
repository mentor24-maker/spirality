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
// The paid API key (SP-891), kept in step with claude_account.sh.
export const CLAUDE_PAID_API_KEY_NAME = 'CLAUDE_PAID_API_KEY';
export const CLAUDE_PAID_API_SWITCH_KEY = 'CLAUDE_PAID_API';
export const CLAUDE_PAID_API_ACCOUNT = 'paid_api';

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

// ---------------------------------------------------------------------------
// The account record the runner keeps (SP-641) and the tracker reads (SP-645).
// One reader here, over lib/loopPolicy.js's own parsing, so the lanes and the
// tracker never disagree about which account is out and which is in use.
// ---------------------------------------------------------------------------
import { createRequire } from 'node:module';
import { laneFile } from './laneFiles.mjs';

const require = createRequire(import.meta.url);
const policy = require('../../lib/loopPolicy.js');

/** The account record's name after the project's slug: `<logDir>/<slug>-claude-accounts`. */
export const CLAUDE_ACCOUNT_RECORD = 'claude-accounts';

/** Where a project's account record lives, from its config (`logDir`, `projectSlug`, `laneName`). */
export const claudeAccountRecordFile = (config, opts) => laneFile(config, CLAUDE_ACCOUNT_RECORD, opts);

/**
 * Which stored account do the tracker's runs sign in with, given the key
 * names Doppler holds, the switch's value and the record's text (null when
 * there is no record)?
 *   kind 'none'     no answer: behave as before (no record, an unreadable one,
 *                   nothing out, or a switch that names no stored account)
 *   kind 'use'      `order`: the accounts with quota, the switch's first;
 *                   `skipped`: [{ account, untilMs }] for those out, and `inUse`
 *   kind 'all-out'  every stored account is out: `first` = { account, untilMs }
 * A hand switch (the switch differs from the one the record last saw) clears
 * the switch account's out mark, as the runner does. Never takes a token.
 */
export function claudeAccountChoice({ keys = [], switchValue = '', recordText = null, nowMs = Date.now() } = {}) {
  const sw = String(switchValue || '').trim();
  const accounts = policy.accountsFromKeys(keys);
  if (recordText == null || !sw || !accounts.includes(sw.toLowerCase())) return { kind: 'none' };
  const { record } = policy.readAccountRecord(recordText);
  if (!record) return { kind: 'none' };
  const swLower = sw.toLowerCase();
  const out = {};
  for (const [name, until] of Object.entries(record.out)) {
    if (name === swLower && record.switchSeen && record.switchSeen.toLowerCase() !== swLower) continue;
    if (accounts.includes(name) && Date.parse(until) > nowMs) out[name] = Date.parse(until);
  }
  const order = [...accounts].sort((a, b) => (a === swLower ? -1 : b === swLower ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const show = (a) => (a === swLower ? sw : a);
  const skipped = order.filter((a) => out[a]).map((a) => ({ account: show(a), untilMs: out[a] }));
  if (!skipped.length) return { kind: 'none' };
  const free = order.filter((a) => !out[a]).map(show);
  if (!free.length) {
    const first = skipped.reduce((best, s) => (s.untilMs < best.untilMs ? s : best));
    return { kind: 'all-out', first, skipped };
  }
  return { kind: 'use', order: free, skipped, inUse: free[0] };
}

/** A moment as Mountain time, the way the lanes' own lines write it. */
export const claudeInstantText = (ms) => policy.instantText(ms);

/** The names the record marks out until a time still to come (empty for a missing or unreadable record). */
export function claudeAccountsOutNow(recordText, nowMs = Date.now()) {
  if (recordText == null) return [];
  const { record } = policy.readAccountRecord(recordText);
  if (!record) return [];
  return Object.entries(record.out).filter(([, until]) => Date.parse(until) > nowMs).map(([name]) => name);
}

/** The accounts the record marks out until a time still to come, soonest reset first: `[{ account, untilMs }]` (empty for a missing or unreadable record). */
export function claudeAccountsOutUntil(recordText, nowMs = Date.now()) {
  if (recordText == null) return [];
  const { record } = policy.readAccountRecord(recordText);
  if (!record) return [];
  return Object.entries(record.out)
    .map(([account, until]) => ({ account, untilMs: Date.parse(until) }))
    .filter((a) => a.untilMs > nowMs)
    .sort((a, b) => a.untilMs - b.untilMs);
}
