/**
 * Which Claude account the loops use, and the switch to another (SP-642):
 * what `scripts/claude_account_switch.sh` does, for the Reporting page.
 *
 * The switch is `CLAUDE_ACCOUNT` in the project's Doppler config; the stored
 * accounts are the `CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>` keys there. Reading
 * goes through `read` (the lanes' read-only token); writing goes through
 * `write` (its own token, `dopplerWriteTokenFile`), or is off when there is
 * none. The switch itself reads no token value: only key names, and its own
 * value (an account name). A token passes through only to store one, to check
 * it arrived, and to read that account's usage (SP-798); it is never logged,
 * never in a message and never on a command line.
 *
 * A switch: refuse a bad name or one with no stored token, write, read the
 * value back, and answer success only when it matches (engineering rules 5
 * and 6). The usage-limit pause lifts itself on the lanes' next check
 * (SP-640); the lanes are then woken so that is within seconds.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CLAUDE_ACCOUNT_SWITCH_KEY, CLAUDE_PAID_API_KEY_NAME, CLAUDE_PAID_API_SWITCH_KEY, CLAUDE_PAID_API_ACCOUNT, CLAUDE_TOKEN_KEY_PREFIX, CLAUDE_PLAIN_TOKEN_KEY, claudeAccountValid, claudeAccountKey, claudeSignIn, claudeAccountChoice, claudeAccountsOutUntil, claudeInstantText } from '../scripts/lib/claudeAccount.mjs';

const require = createRequire(import.meta.url);
const policy = require('../lib/loopPolicy.js');

/** The lanes that pick the account up on a pass. */
export const SWITCH_WAKES = Object.freeze(['loop-build', 'loop-review', 'loop-intake']);

const TIME_LIMIT_MS = 20_000;

/** The account record's text, or null when the file is missing. Any other read error throws: the page's reads treat it as nothing out, Delete refuses on it. */
function readRecordFile(file) {
  try { return readFileSync(file, 'utf8'); } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/** What the page shows when a read or write could not be made, never a value. */
export class SwitchError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

/**
 * @param {object} o
 * @param {string} o.project   Doppler project
 * @param {string} o.config    Doppler config
 * @param {Function} o.read    execFile-like, promised, with the read token
 * @param {{run: Function|null, why?: string}|(() => {run: Function|null, why?: string})} o.write  the write access, or a function that answers it afresh each time the control is read or used (so a token made after the server started turns the control on)
 * @param {Function} [o.wake]  `(lane) => Promise<{code, line}>`
 * @param {Function} [o.log]
 * @param {string|null} [o.recordFile]  the lanes' account record (SP-641), where an account found out of quota is marked
 * @param {string|null} [o.paidPauseFile]  the lanes' `<lane>-paid-pause` file (line 1 until when in epoch seconds, line 2 why), written when the paid key has no credit, hit its spend limit or was refused
 * @param {(() => {project: string, file: string}[])|null} [o.recordFiles]  every project's account record, for Delete: all projects' lanes sign in with these same tokens
 * @param {Function} [o.readRecord]  `(file) => text|null`; null when the file is missing, throws when it cannot be read
 * @param {Function} [o.now]
 */
export function createAccountSwitch({ project, config, read = promisify(execFile), write = { run: null, why: 'no write token' }, wake = null, log = () => {}, recordFile = null, paidPauseFile = null, recordFiles = null, readRecord: readRecordRaw = readRecordFile, now = Date.now }) {
  /** For the page's own reads: a record that cannot be read marks nothing out. */
  const readRecord = (file) => { try { return readRecordRaw(file); } catch { return null; } };
  const where = `Doppler ${project}/${config}`;
  const writeNow = () => (typeof write === 'function' ? write() : write);
  const args = (...a) => [...a, '--project', project, '--config', config, '--no-check-version'];

  async function names() {
    try {
      const { stdout } = await read('doppler', args('secrets', '--only-names', '--json'), { timeout: TIME_LIMIT_MS, maxBuffer: 256 * 1024 });
      const parsed = JSON.parse(String(stdout ?? ''));
      return new Set((Array.isArray(parsed) ? parsed.map(String) : Object.keys(parsed ?? {})));
    } catch (err) {
      throw new SwitchError(502, 'doppler-unreadable', `${where} could not be read (${err?.code ?? 'failed'}), so the accounts are not known.`);
    }
  }

  async function switchValue(run = read, key = CLAUDE_ACCOUNT_SWITCH_KEY) {
    try {
      const { stdout } = await run('doppler', args('secrets', 'get', key, '--plain'), { timeout: TIME_LIMIT_MS, maxBuffer: 64 * 1024 });
      return String(stdout ?? '').replace(/\r?\n$/, '');
    } catch (err) {
      if (/could not find requested secret/i.test(String(err?.stderr ?? ''))) return '';
      throw new SwitchError(502, 'doppler-unreadable', `${key} could not be read from ${where} (${err?.code ?? 'failed'}).`);
    }
  }

  /**
   * The paid API key: whether its key is stored, and whether the operator has
   * switched it on. Only the two names and the word `on` are read, never the
   * key's value. The switch's value is read only when the switch exists.
   */
  async function paidOf(keys) {
    const on = keys.has(CLAUDE_PAID_API_SWITCH_KEY) && (await switchValue(read, CLAUDE_PAID_API_SWITCH_KEY)).trim() === 'on';
    return { stored: keys.has(CLAUDE_PAID_API_KEY_NAME), on, project, config, pause: paidPause() };
  }

  /** `{ untilMs, why }` while the lanes have paused paid passes (the file's time not yet passed), else null. A file that cannot be read pauses nothing. */
  function paidPause() {
    if (!paidPauseFile) return null;
    const text = readRecord(paidPauseFile);
    if (!text) return null;
    const [first, ...rest] = text.split('\n');
    const seconds = /^\d+$/.test(first.trim()) ? Number(first.trim()) : 0;
    if (seconds * 1000 <= now()) return null;
    return { untilMs: seconds * 1000, why: rest[0]?.trim().slice(0, 300) || 'the lanes paused it' };
  }

  /** Wake the lanes that pick a switch up, answering what each said. */
  async function wakeLanes() {
    const woke = [];
    if (wake) {
      for (const lane of SWITCH_WAKES) {
        try { const r = await wake(lane); woke.push({ lane, ok: r?.code === 0, line: r?.line ?? '' }); } catch (err) { woke.push({ lane, ok: false, line: String(err?.message ?? err) }); }
      }
    }
    return woke;
  }

  /** Take the paid switch away and check it is gone. Throws when it is still there or cannot be known. A delete that errors may still have landed, so the names are read again. */
  async function removePaidSwitch(w) {
    try {
      await w.run('doppler', args('secrets', 'delete', CLAUDE_PAID_API_SWITCH_KEY, '--yes', '--silent'), { timeout: TIME_LIMIT_MS, maxBuffer: 64 * 1024 });
    } catch (err) {
      log(`paid API switch: Doppler gave an error on deleting ${CLAUDE_PAID_API_SWITCH_KEY} (${err?.code ?? 'failed'})`);
      let seen;
      try { seen = await names(); } catch { seen = null; }
      if (seen === null) throw new SwitchError(502, 'paid-unknown', `${where} gave an error on removing ${CLAUDE_PAID_API_SWITCH_KEY} (${err?.code ?? 'failed'}), and it could not be read back, so it is not known whether the paid API key is still switched on.`);
      if (seen.has(CLAUDE_PAID_API_SWITCH_KEY)) throw new SwitchError(502, 'paid-not-cleared', `${where} refused to remove ${CLAUDE_PAID_API_SWITCH_KEY} (${err?.code ?? 'failed'}), so the paid API key is still switched on.`);
      return;
    }
    if ((await names()).has(CLAUDE_PAID_API_SWITCH_KEY)) throw new SwitchError(502, 'paid-not-cleared', `${CLAUDE_PAID_API_SWITCH_KEY} is still in ${where} after the delete, so the paid API key may still be switched on. Try again.`);
  }

  /** Stored account names as typed in the switch, else as the token keys spell them (lower case). */
  const accountsOf = (keys, current) => {
    const stored = policy.accountsFromKeys([...keys]);
    return stored.map((a) => (current && a === current.toLowerCase() ? current : a)).sort((a, b) => a.localeCompare(b));
  };

  /**
   * `{ available, switchAccount, inUse, accounts, canSwitch, why }`: the
   * switch's own value, the account the lanes sign in with now, the stored accounts, and whether this server can write.
   */
  async function state() {
    const [keys, current] = await Promise.all([names(), switchValue()]);
    const paid = await paidOf(keys);
    const sign = claudeSignIn(keys, current.trim());
    const w = writeNow();
    const accounts = accountsOf(keys, current.trim());
    const choice = recordFile ? claudeAccountChoice({ keys: [...keys], switchValue: current.trim(), recordText: readRecord(recordFile), nowMs: now() }) : { kind: 'none' };
    const recordSeen = recordFile ? policy.readAccountRecord(readRecord(recordFile)).record?.switchSeen : null;
    // A hand switch (the switch differs from the one the record last saw) clears the switch account's out mark, as claudeAccountChoice does.
    const handSwitched = (a) => Boolean(current.trim()) && String(a).toLowerCase() === current.trim().toLowerCase() && Boolean(recordSeen) && String(recordSeen).toLowerCase() !== current.trim().toLowerCase();
    const said = (s) => `${s.account} is out until ${claudeInstantText(s.untilMs)}`;
    const sameAccount = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
    const useText = () => {
      const own = choice.skipped.filter((x) => sameAccount(x.account, current.trim()));
      const others = choice.skipped.filter((x) => !sameAccount(x.account, current.trim()));
      const alsoOut = others.map((x) => `${x.account} is also out until ${claudeInstantText(x.untilMs)}`).join('; ');
      if (!own.length) return `Account ${choice.inUse}${alsoOut ? ` (${alsoOut.replace(/ is also out/g, ' is out')})` : ''}`;
      const named = `the switch names ${own[0].account}, which is out until ${claudeInstantText(own[0].untilMs)}, so the lanes use the next stored account`;
      return `Account ${choice.inUse} (${named}${alsoOut ? `; ${alsoOut}` : ''})`;
    };
    const inUse = choice.kind === 'use'
      ? { account: choice.inUse, text: useText() }
      : choice.kind === 'all-out'
        ? { account: sign.account, text: `Every stored account is out of quota: ${choice.skipped.map(said).join('; ')}. The lanes wait for the first to reset, ${claudeInstantText(choice.first.untilMs)}.` }
      : sign.via === 'account'
      ? { account: sign.account, text: `Account ${sign.account}` }
      : sign.via === 'plain'
        ? { account: null, text: `The plain ${CLAUDE_PLAIN_TOKEN_KEY} (no account named)${sign.account ? `: the switch names ${sign.account}, which has no stored token` : ''}` }
        : { account: null, text: sign.account ? `No stored token for ${sign.account}; the lanes use this machine's own sign-in` : "No account switch is set; the lanes use this machine's own sign-in" };
    return { available: true, switchAccount: current.trim() || null, inUse, accounts, paid, out: (recordFile ? claudeAccountsOutUntil(readRecord(recordFile), now()) : []).filter((o) => !handSwitched(o.account)).map((o) => ({ account: o.account, until: new Date(o.untilMs).toISOString() })), canSwitch: Boolean(w.run), why: w.run ? null : (w.why ?? 'this server has no write access to Doppler') };
  }

  /**
   * Switch to `account`. Resolves `{ account, state, woke }` once the switch
   * reads back; throws SwitchError (status, code, plain message) otherwise,
   * having changed nothing the reader could see as success.
   */
  async function switchTo(account) {
    if (!claudeAccountValid(account)) throw new SwitchError(400, 'bad-account', `"${String(account ?? '').slice(0, 40)}" is not an account name: use letters, digits and _ only. Nothing changed.`);
    if (account.toLowerCase() === CLAUDE_PAID_API_ACCOUNT) throw new SwitchError(400, 'reserved-account', `${CLAUDE_PAID_API_ACCOUNT} is the paid API key, not a plan account. Use the paid key's own row. Nothing changed.`);
    const w = writeNow();
    if (!w.run) throw new SwitchError(409, 'no-write-access', `This server cannot write to Doppler (${w.why ?? 'no write token'}), so nothing changed. Terminal: bash scripts/claude_account_switch.sh ${account}`);
    const keys = await names();
    const have = accountsOf(keys, null);
    if (!have.includes(account.toLowerCase())) {
      throw new SwitchError(409, 'no-token', `${CLAUDE_TOKEN_KEY_PREFIX}${account.toUpperCase()} is not stored in ${where}, so the lanes would have no token for ${account}. Nothing changed.`);
    }
    try {
      await w.run('doppler', args('secrets', 'set', `${CLAUDE_ACCOUNT_SWITCH_KEY}=${account}`, '--silent'), { timeout: TIME_LIMIT_MS, maxBuffer: 64 * 1024 });
    } catch (err) {
      log(`account switch to ${account}: Doppler refused the write (${err?.code ?? 'failed'})`);
      throw new SwitchError(502, 'write-refused', `${where} refused the write (${err?.code ?? 'failed'}); its token may be read-only. Nothing changed.`);
    }
    let back;
    try { back = (await switchValue()).trim(); } catch (err) {
      throw new SwitchError(502, 'read-back-failed', `The write was sent, but ${CLAUDE_ACCOUNT_SWITCH_KEY} could not be read back from ${where}; do not trust it. Try again.`);
    }
    if (back !== account) {
      log(`account switch to ${account}: read back a different name`);
      throw new SwitchError(502, 'read-back-mismatch', `${CLAUDE_ACCOUNT_SWITCH_KEY} in ${where} reads back "${back}", not "${account}". Try again.`);
    }
    // Choosing a plan account takes the paid key's switch away, read back.
    const paidWasOn = keys.has(CLAUDE_PAID_API_SWITCH_KEY);
    if (paidWasOn) {
      try { await removePaidSwitch(w); } catch (err) {
        // The account write read back, so the lanes are woken before the error goes on: they pick the new account up.
        const woke = await wakeLanes();
        log(`account switch to ${account}: read back, but the paid switch was not cleared (${err?.code ?? 'failed'}); woke ${woke.filter((x) => x.ok).map((x) => x.lane).join(', ') || 'no lane'}`);
        if (err instanceof SwitchError) throw new SwitchError(err.status, err.code, `The switch now names ${account}, but ${err.message} Try again.`);
        throw err;
      }
      log(`paid API key: switched off by choosing ${account} (read back gone from ${where})`);
    }
    const woke = await wakeLanes();
    log(`account switch: the lanes now use ${account} (read back from ${where}); woke ${woke.filter((w) => w.ok).map((w) => w.lane).join(', ') || 'no lane'}`);
    let after;
    try { after = await state(); } catch {
      // The write read back: it worked. Only the refreshed view is missing.
      after = { available: true, switchAccount: account, inUse: { account, text: `Account ${account}` }, accounts: have, paid: null, canSwitch: true, why: null, note: 'The switch was made and read back, but the rest of the view could not be refreshed; reload the page to see it.' };
    }
    return { account, state: after, woke, paidCleared: paidWasOn };
  }

  /**
   * Switch the paid API key on or off, and read it back. Only the paid key's
   * own switch is touched; the account switch is left as it is. Nothing here
   * decides whether it may be on: that is the caller's, and the only caller
   * that turns it on is the operator's press.
   */
  async function setPaid(on) {
    const w = requireWrite();
    const keys = await names();
    if (on) {
      if (!keys.has(CLAUDE_PAID_API_KEY_NAME)) throw new SwitchError(409, 'no-paid-key', `${CLAUDE_PAID_API_KEY_NAME} is not stored in ${where}, so there is no paid API key to switch on. Nothing changed.`);
      try {
        await w.run('doppler', args('secrets', 'set', `${CLAUDE_PAID_API_SWITCH_KEY}=on`, '--silent'), { timeout: TIME_LIMIT_MS, maxBuffer: 64 * 1024 });
      } catch (err) {
        log(`paid API switch on: Doppler refused the write (${err?.code ?? 'failed'})`);
        // A write that errors (a timeout, say) may still have landed: read the switch before saying nothing changed.
        let seen;
        try { seen = (await switchValue(read, CLAUDE_PAID_API_SWITCH_KEY)).trim(); } catch { seen = null; }
        if (seen === null) throw new SwitchError(502, 'write-unknown', `${where} gave an error on the write (${err?.code ?? 'failed'}), and ${CLAUDE_PAID_API_SWITCH_KEY} could not be read back, so it is not known whether the paid API key is on.`);
        if (seen === 'on') {
          // The write landed: the lanes are woken as after a normal press.
          const woke = await wakeLanes();
          log(`paid API key: switched on (the write errored, but it read back "on" from ${where}); woke ${woke.filter((x) => x.ok).map((x) => x.lane).join(', ') || 'no lane'}`);
          throw new SwitchError(502, 'write-landed', `${where} gave an error on the write (${err?.code ?? 'failed'}), but ${CLAUDE_PAID_API_SWITCH_KEY} reads back "on", so the paid API key IS switched on.`);
        }
        throw new SwitchError(502, 'write-refused', `${where} refused the write (${err?.code ?? 'failed'}); its token may be read-only. Nothing changed.`);
      }
      let back;
      try { back = (await switchValue(read, CLAUDE_PAID_API_SWITCH_KEY)).trim(); } catch {
        throw new SwitchError(502, 'read-back-failed', `The write was sent, but ${CLAUDE_PAID_API_SWITCH_KEY} could not be read back from ${where}; do not trust it. Try again.`);
      }
      if (back !== 'on') throw new SwitchError(502, 'read-back-mismatch', `${CLAUDE_PAID_API_SWITCH_KEY} in ${where} reads back "${back}", not "on". Try again.`);
    } else if (keys.has(CLAUDE_PAID_API_SWITCH_KEY)) {
      await removePaidSwitch(w);
    }
    log(`paid API key: switched ${on ? 'on' : 'off'} (read back from ${where})`);
    return { on, woke: await wakeLanes() };
  }

  /** The stored accounts' names, lower case. */
  const storedNames = async () => accountsOf(await names(), null);

  /** The write access, or a refusal saying why there is none. */
  function requireWrite() {
    const w = writeNow();
    if (!w.run) throw new SwitchError(409, 'no-write-access', `This server cannot write to Doppler (${w.why ?? 'no write token'}), so nothing changed.`);
    return w;
  }

  /** One account's token, for a run signed in as it. */
  async function tokenOf(account) {
    try {
      const { stdout } = await read('doppler', args('secrets', 'get', claudeAccountKey(account), '--plain'), { timeout: TIME_LIMIT_MS, maxBuffer: 64 * 1024 });
      const token = String(stdout ?? '').replace(/\r?\n$/, '');
      if (!token.trim() || /\s/.test(token.trim())) throw Object.assign(new Error('not a token'), { code: 'not-a-token' });
      return token;
    } catch (err) {
      throw new SwitchError(502, 'doppler-unreadable', `${claudeAccountKey(account)} could not be read from ${where} (${err?.code ?? 'failed'}), or is empty or not a single word.`);
    }
  }

  /** Store an account's token and read it back. The value goes to doppler on standard input. */
  async function storeToken(account, token) {
    const w = requireWrite();
    const key = claudeAccountKey(account);
    try {
      const sent = w.run('doppler', args('secrets', 'set', key, '--silent'), { timeout: TIME_LIMIT_MS, maxBuffer: 256 * 1024 });
      sent.child.stdin.on('error', () => {});
      sent.child.stdin.end(token);
      await sent;
    } catch (err) {
      log(`account ${account}: Doppler refused its token (${err?.code ?? 'failed'})`);
      throw new SwitchError(502, 'write-refused', `${where} refused the write (${err?.code ?? 'failed'}), so the sign-in was not stored. Press Save Account to try again.`);
    }
    if (await tokenOf(account) !== token) throw new SwitchError(502, 'read-back-mismatch', `${key} in ${where} did not read back the same, so do not trust it. Press Save Account to try again.`);
  }

  /** Take an account's token out of Doppler, and check it is gone. */
  async function removeAccount(account) {
    const w = requireWrite();
    const s = await state();
    const isIt = (a) => String(a ?? '').toLowerCase() === account.toLowerCase();
    if (isIt(s.switchAccount) || isIt(s.inUse?.account)) throw new SwitchError(409, 'account-in-use', `${account} is the account the loops use, so it was not deleted. Switch to another account first.`);
    let records;
    try { records = recordFiles ? recordFiles() : []; } catch { throw new SwitchError(409, 'record-unreadable', `The loops' account records could not be listed, so it is not known whether another project's loops use ${account}. Nothing changed.`); }
    for (const { project: who, file } of records) {
      let text;
      try { text = readRecordRaw(file); } catch { throw new SwitchError(409, 'record-unreadable', `${who}'s account record could not be read, so it is not known whether its loops use ${account}. Nothing changed.`); }
      if (text == null) continue;
      const { record } = policy.readAccountRecord(text);
      if (!record) throw new SwitchError(409, 'record-unreadable', `${who}'s account record could not be read, so it is not known whether its loops use ${account}. Nothing changed.`);
      if (isIt(record.inUse)) throw new SwitchError(409, 'account-in-use', `${account} is the account ${who}'s loops use, so it was not deleted. ${who}'s loops must run once on the new account first; a paused project's record changes only when its lanes run.`);
    }
    const key = claudeAccountKey(account);
    try {
      await w.run('doppler', args('secrets', 'delete', key, '--yes', '--silent'), { timeout: TIME_LIMIT_MS, maxBuffer: 256 * 1024 });
    } catch (err) {
      throw new SwitchError(502, 'write-refused', `${where} refused to delete ${key} (${err?.code ?? 'failed'}). Nothing changed.`);
    }
    if ((await storedNames()).includes(account.toLowerCase())) throw new SwitchError(502, 'read-back-mismatch', `${key} is still in ${where} after the delete. Try again.`);
    log(`account ${account}: its token was deleted from ${where} (read back gone)`);
  }

  return { state, switchTo, setPaid, names: storedNames, requireWrite, tokenOf, storeToken, removeAccount };
}
