/**
 * The AI Account table on Settings (SP-798): the accounts the loops can sign
 * in with, each with its usage, and adding, renewing, editing and deleting one.
 *
 * Doppler stays the one record of which accounts exist and which is chosen
 * (claudeAccountSwitch.mjs): the lanes read it, not this. The tracker's store
 * keeps only what Doppler cannot say: a display name, a note, when the
 * sign-in was made and the last usage reading. An account stored from
 * Terminal therefore shows here too, with those left empty.
 *
 * An account's name is its Doppler key's (lower case) and never changes; its
 * display name can.
 */
import { randomBytes } from 'node:crypto';
import { claudeAccountValid } from '../scripts/lib/claudeAccount.mjs';
import { SwitchError } from './claudeAccountSwitch.mjs';
import { startSetupToken, SetupTokenError, codeValid } from './claudeSetupToken.mjs';
import { readAccountUsage } from './accountUsage.mjs';

/** The companies whose models can be signed in to from here. One today; a second needs its own sign-in and its own lanes' support. */
export const PROVIDERS = Object.freeze([{ id: 'anthropic', label: 'Anthropic' }]);

/** How long a sign-in link waits for its code. */
export const SIGN_IN_WAIT_MS = 15 * 60_000;
/** A setup-token lasts about a year. */
const SIGN_IN_LASTS_MS = 365 * 24 * 3600_000;

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/** Do two readings end their windows at the same moments? Two accounts do not; one account stored under two names does. */
export function sameReading(a, b, nowMs) {
  const ends = (u) => ['five_hour', 'seven_day'].map((w) => u?.windows?.find((x) => x.window === w)?.resetsAt ?? null);
  const [x, y] = [ends(a), ends(b)];
  return x.every((t, i) => t && t === y[i] && Date.parse(t) > nowMs);
}

export function createAiAccounts({ accountSwitch, store, command = 'claude', startSetup = startSetupToken, readUsage = readAccountUsage, now = Date.now, log = () => {} }) {
  let pending = null;
  const reading = new Map();
  // Counts each account's sign-in changes, so a usage reading begun on an older sign-in is never joined or kept as the new one's.
  const signIns = new Map();
  const bump = (name) => signIns.set(name, (signIns.get(name) ?? 0) + 1);

  const drop = (p) => {
    if (!p) return;
    clearTimeout(p.timer);
    p.run.cancel();
    p.token = null;
    if (pending === p) pending = null;
  };

  /** The switch's state with one row per stored account. `weekStart` is when this week's token count begins. */
  async function view({ weekStart }) {
    const state = await accountSwitch.state();
    const kept = new Map(store.listAiAccounts().map((r) => [r.name, r]));
    const week = new Map(store.usageTotalsByAccount(weekStart).map((r) => [r.account, r]));
    const rows = state.accounts.map((shown) => {
      const name = shown.toLowerCase();
      const k = kept.get(name);
      const signedInAt = k?.signedInAt ?? null;
      return {
        provider: PROVIDERS[0].id,
        providerLabel: PROVIDERS[0].label,
        name,
        label: k?.label || shown,
        note: k?.note ?? '',
        inUse: same(state.inUse?.account, name),
        chosen: same(state.switchAccount, name),
        outUntil: state.out?.find((o) => same(o.account, name))?.until ?? null,
        usage: k?.usage ?? null,
        week: { actions: week.get(name)?.actions ?? 0, tokens: week.get(name)?.total ?? 0 },
        signedInAt,
        expiresAt: signedInAt ? new Date(Date.parse(signedInAt) + SIGN_IN_LASTS_MS).toISOString() : null,
      };
    });
    for (const r of rows) r.sameAs = rows.find((o) => o !== r && sameReading(o.usage, r.usage, now()))?.label ?? null;
    return { ...state, rows, providers: PROVIDERS };
  }

  const stored = async (account) => {
    if (!claudeAccountValid(account)) throw new SwitchError(400, 'bad-account', 'An account name is letters, digits and _ only, starting with a letter or digit. Nothing changed.');
    const name = account.toLowerCase();
    return { name, exists: (await accountSwitch.names()).includes(name) };
  };
  const mustExist = async (account) => {
    const { name, exists } = await stored(account);
    if (!exists) throw new SwitchError(404, 'unknown-account', `No account "${name}" has a stored sign-in. Nothing changed.`);
    return name;
  };

  return {
    view,

    /** Read one account's usage now and keep it. A failed read keeps the last reading and says why. */
    async readUsage(account) {
      const name = await mustExist(account);
      const gen = signIns.get(name) ?? 0;
      const current = reading.get(name);
      if (current?.gen === gen) return current.promise;
      const entry = { gen };
      entry.promise = (async () => {
        const got = await readUsage({ command, token: await accountSwitch.tokenOf(name) });
        if ((signIns.get(name) ?? 0) !== gen) return { account: name, problem: 'its sign-in changed while the usage was being read, so that reading was dropped' };
        if (got.windows) store.saveAiAccount({ name, usage: { windows: got.windows, at: new Date(now()).toISOString() } });
        else log(`usage of account ${name}: not read (${got.problem})`);
        return { account: name, problem: got.problem ?? null };
      })().finally(() => { if (reading.get(name) === entry) reading.delete(name); });
      reading.set(name, entry);
      return entry.promise;
    },

    /** Start a sign-in for a new account, or (`renew`) a fresh one for a stored account. Answers the link to open. */
    async startSignIn({ provider = PROVIDERS[0].id, account, note = '', renew = false }) {
      if (!PROVIDERS.some((p) => p.id === provider)) throw new SwitchError(400, 'bad-provider', 'Only Anthropic accounts can be added so far. Nothing changed.');
      const { name, exists } = await stored(account);
      if (exists && !renew) throw new SwitchError(409, 'account-exists', `${account} already has a stored sign-in. Edit it and choose Sign In Again to renew it, or give this one another name.`);
      if (!exists && renew) throw new SwitchError(404, 'unknown-account', `No account "${name}" has a stored sign-in to renew. Nothing changed.`);
      accountSwitch.requireWrite();
      // One at a time: a new link ends the one before it.
      drop(pending);
      const p = { id: randomBytes(12).toString('hex'), name, label: account, note, renew, run: startSetup({ command }), token: null, busy: false };
      p.timer = setTimeout(() => drop(p), SIGN_IN_WAIT_MS);
      p.timer.unref?.();
      pending = p;
      try {
        const link = await p.run.link;
        log(`account ${name}: a sign-in link was made`);
        return { id: p.id, account: name, link };
      } catch (err) {
        drop(p);
        if (err instanceof SetupTokenError) throw new SwitchError(502, `sign-in-${err.code}`, err.message);
        throw err;
      }
    },

    /** Finish a sign-in with the code from Claude's page: the token goes to Doppler and is read back before this answers. */
    async finishSignIn(id, code) {
      const p = pending;
      if (!p || p.id !== id) throw new SwitchError(410, 'sign-in-gone', 'That sign-in link has expired or a newer one replaced it. Get a new sign-in link.');
      if (p.busy) throw new SwitchError(409, 'sign-in-busy', 'That code is already being checked.');
      const text = String(code ?? '').trim();
      // A mistyped code is refused before Claude sees it, so the link still works.
      if (!p.token && !codeValid(text)) throw new SwitchError(400, 'bad-code', 'That is not a sign-in code. Copy the whole code Claude\'s page shows and paste it again; the link still works.');
      p.busy = true;
      try {
        // Kept until it is stored, so a Doppler refusal can be tried again without a new sign-in.
        p.token ??= await p.run.submit(text);
        // Cancelled while Claude checked the code: nothing is stored.
        if (pending !== p) throw new SwitchError(410, 'sign-in-gone', 'That sign-in was cancelled, so nothing was stored.');
        p.storing = true;
        bump(p.name);
        await accountSwitch.storeToken(p.name, p.token);
      } catch (err) {
        p.busy = false;
        p.storing = false;
        if (err instanceof SetupTokenError) { drop(p); throw new SwitchError(502, `sign-in-${err.code}`, err.message); }
        throw err;
      }
      bump(p.name);
      drop(p);
      store.saveAiAccount({ name: p.name, signedInAt: new Date(now()).toISOString(), usage: null, ...(p.renew ? {} : { label: p.label, note: p.note }) });
      log(`account ${p.name}: sign-in ${p.renew ? 'renewed' : 'added'} (stored in Doppler and read back)`);
      return { account: p.name };
    },

    /** Forget a sign-in under way; nothing was stored. */
    cancelSignIn(id) {
      if (pending?.id === id && pending.storing) throw new SwitchError(409, 'sign-in-saving', 'The sign-in is being saved to Doppler now and can no longer be cancelled. Wait for it to finish.');
      if (pending?.id === id) drop(pending);
    },

    /** Change the display name or the note. The stored name, which the lanes use, stays. */
    async edit(account, { label, note }) {
      const name = await mustExist(account);
      if (label !== undefined && !String(label).trim()) throw new SwitchError(400, 'bad-label', 'An account needs a display name. Nothing changed.');
      return store.saveAiAccount({ name, ...(label !== undefined ? { label } : {}), ...(note !== undefined ? { note } : {}) });
    },

    /** Take an account's sign-in out of Doppler. The one chosen or in use is refused. */
    async remove(account) {
      const name = await mustExist(account);
      await accountSwitch.removeAccount(name);
      if (pending?.name === name) drop(pending);
      store.removeAiAccount(name);
      return { account: name };
    },
  };
}
