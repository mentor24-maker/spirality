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
import { createRequire } from 'node:module';
import { claudeAccountValid, claudeInstantText, CLAUDE_PAID_API_ACCOUNT } from '../scripts/lib/claudeAccount.mjs';
import { SwitchError } from './claudeAccountSwitch.mjs';
import { startSetupToken, SetupTokenError, codeValid } from './claudeSetupToken.mjs';
import { readAccountUsage } from './accountUsage.mjs';

const require = createRequire(import.meta.url);
const { usageVerdict } = require('../lib/usageCutoff.js');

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

/** The paid key's row name on the table, and the Doppler key it is stored under. */
export const PAID_ROW = CLAUDE_PAID_API_ACCOUNT;

/** How often a paid key that is on looks for a plan account that has come back. */
export const PAID_RETURN_EVERY_MS = 15 * 60_000;
export const PAID_RETURN_FIRST_MS = 60_000;

/**
 * `paidSpend` answers `paidApiSpendOf`'s figures (tracker/pageData.mjs) and
 * `stopPct` the Settings page's usage cutoff; without `paidSpend` the paid key
 * has no row and no switch.
 */
export function createAiAccounts({ accountSwitch, store, command = 'claude', startSetup = startSetupToken, readUsage = readAccountUsage, paidSpend = null, stopPct = () => null, now = Date.now, log = () => {} }) {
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
    const paid = paidSpend && state.paid?.stored ? paidView(state) : null;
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
        inUse: !paid?.inUse && same(state.inUse?.account, name),
        chosen: !state.paid?.on && same(state.switchAccount, name),
        outUntil: state.out?.find((o) => same(o.account, name))?.until ?? null,
        usage: k?.usage ?? null,
        week: { actions: week.get(name)?.actions ?? 0, tokens: week.get(name)?.total ?? 0 },
        signedInAt,
        expiresAt: signedInAt ? new Date(Date.parse(signedInAt) + SIGN_IN_LASTS_MS).toISOString() : null,
      };
    });
    for (const r of rows) r.sameAs = rows.find((o) => o !== r && sameReading(o.usage, r.usage, now()))?.label ?? null;
    if (paid) {
      rows.push({
        provider: PROVIDERS[0].id, providerLabel: PROVIDERS[0].label, name: PAID_ROW, label: 'Paid API Key', note: '', paid,
        inUse: paid.inUse, chosen: paid.on, outUntil: null, usage: null, signedInAt: null, expiresAt: null, sameAs: null,
        week: { actions: week.get(PAID_ROW)?.actions ?? 0, tokens: week.get(PAID_ROW)?.total ?? 0 },
      });
      // The paid key's own line says what the lanes use now.
      if (paid.inUse) state.inUse = { account: PAID_ROW, text: `The paid API key: every plan account is out, and today's estimated spend of $${paid.today} is under the $${paid.limit} daily limit` };
      else if (paid.on && paid.allOut && !paid.reachable) state.inUse = { account: state.inUse?.account ?? null, text: 'The paid API key is switched on, but no stored plan account is chosen on the account switch, so the lanes cannot reach it. Choose a plan account first.' };
      else if (paid.on && paid.allOut && paid.pause) state.inUse = { account: state.inUse?.account ?? null, text: `The paid API key is switched on, but the lanes have paused it until ${new Date(paid.pause.untilMs).toLocaleString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} Mountain time: ${paid.pause.why}.` };
      else if (paid.on && paid.allOut && paid.spendError) state.inUse = { account: state.inUse?.account ?? null, text: `The paid API key is switched on, but the lanes cannot use it: ${paid.spendError}.` };
      else if (paid.on && paid.allOut) state.inUse = { account: state.inUse?.account ?? null, text: `The paid API key is switched on, but the lanes are paused: today's estimated spend of $${paid.today} has reached the $${paid.limit} daily limit. They start again after midnight Mountain time, or when a plan account resets.` };
    }
    return { ...state, rows, providers: PROVIDERS };
  }

  /** The paid key's figures and what the lanes do with it now. Never the key. */
  function paidView(state) {
    const allOut = state.accounts.length > 0 && state.accounts.every((a) => state.out?.some((o) => same(o.account, a)));
    // The lanes reach the paid key only when the switch names a stored account (scripts/lib/lane_signin.sh).
    const reachable = Boolean(state.switchAccount) && state.accounts.some((a) => same(a, state.switchAccount));
    let spend;
    try { spend = paidSpend(); } catch (err) { spend = { error: String(err?.message ?? err) }; }
    const open = spend.verdict === 'open';
    const pause = state.paid.pause ?? null;
    return {
      on: state.paid.on, allOut, reachable, open, pause, inUse: state.paid.on && allOut && reachable && open && !pause,
      today: spend.today ?? null, month: spend.month ?? null, limit: spend.limit ?? null,
      secondsToMidnight: spend.secondsToMidnight ?? null, unknownModels: spend.unknownModels ?? [], pricesReadOn: spend.pricesReadOn ?? null,
      spendError: spend.error ? `the spend could not be worked out (${spend.error})` : null,
    };
  }

  const stored = async (account) => {
    if (String(account ?? '').toLowerCase() === PAID_ROW) throw new SwitchError(400, 'reserved-account', `${PAID_ROW} is the name of the paid API key, so no plan account can use it. Nothing changed.`);
    if (!claudeAccountValid(account)) throw new SwitchError(400, 'bad-account', 'An account name is letters, digits and _ only, starting with a letter or digit. Nothing changed.');
    const name = account.toLowerCase();
    return { name, exists: (await accountSwitch.names()).includes(name) };
  };
  const mustExist = async (account) => {
    const { name, exists } = await stored(account);
    if (!exists) throw new SwitchError(404, 'unknown-account', `No account "${name}" has a stored sign-in. Nothing changed.`);
    return name;
  };

  /**
   * The operator's press on the paid key's row. Refused, changing nothing,
   * while a plan account still has quota or the daily limit is reached: the
   * lanes would not use the key in either case. The one place that turns the
   * paid switch on.
   */
  async function switchToPaid() {
    if (!paidSpend) throw new SwitchError(409, 'no-paid-key', 'This tracker has no paid API key set up, so nothing changed.');
    accountSwitch.requireWrite();
    const state = await accountSwitch.state();
    if (!state.paid?.stored) throw new SwitchError(409, 'no-paid-key', 'No paid API key is stored in Doppler, so there is nothing to switch to. Nothing changed.');
    if (!state.accounts.length) throw new SwitchError(409, 'no-plan-account', 'No plan account is stored, so the lanes would not reach the paid key. Nothing changed.');
    if (!state.switchAccount || !state.accounts.some((a) => same(a, state.switchAccount))) throw new SwitchError(409, 'no-account-chosen', 'The account switch names no stored plan account, so the lanes would not reach the paid key. Choose a plan account first. Nothing changed.');
    const quota = state.accounts.find((a) => !state.out?.some((o) => same(o.account, a)));
    if (quota) throw new SwitchError(409, 'plan-has-quota', `${quota} still has quota, so the lanes would not use the paid key. Nothing changed.`);
    const pause = state.paid?.pause;
    if (pause) throw new SwitchError(409, 'lanes-paused-key', `The lanes have paused the paid key until ${claudeInstantText(pause.untilMs)} (${pause.why}), so switching it on would start no lane. Nothing changed.`);
    let spend;
    try { spend = paidSpend(); } catch (err) { throw new SwitchError(502, 'spend-unknown', `Today's paid spend could not be worked out (${String(err?.message ?? err)}), so the key was not switched on. Nothing changed.`); }
    if (spend.verdict !== 'open') throw new SwitchError(409, 'limit-reached', `Today's estimated paid spend of $${spend.today} has reached the $${spend.limit} daily limit, so the lanes would not use the key. Nothing changed.`);
    const done = await accountSwitch.setPaid(true);
    log('paid API key: switched on by the operator');
    return { on: true, woke: done.woke };
  }

  /**
   * While the paid key is on: look at each plan account whose out time has
   * ended, and when one reads under the usage cutoff switch the key off. A
   * reading that fails or says nothing leaves the key on, and says so in the
   * log. Answers what happened, for the log and the tests.
   */
  async function returnFromPaid() {
    let state;
    try { state = await accountSwitch.state(); } catch (err) { log(`paid API key: not checked, the accounts could not be read (${err.message})`); return { kind: 'unread' }; }
    if (!state.paid?.on) return { kind: 'off' };
    const back = state.accounts.filter((a) => !state.out?.some((o) => same(o.account, a)));
    if (!back.length) return { kind: 'all-out' };
    const stop = stopPct();
    for (const name of back) {
      let got;
      try { got = await readUsage({ command, token: await accountSwitch.tokenOf(name) }); } catch (err) { got = { problem: String(err?.message ?? err) }; }
      if (!got.windows) { log(`paid API key: kept on, ${name}'s usage was not read (${got.problem ?? 'no answer'})`); continue; }
      const verdict = usageVerdict({ usage: got.windows.map((w) => ({ window: w.window, utilization: w.utilization, resetsAtMs: w.resetsAt ? Date.parse(w.resetsAt) : null })), stopPct: stop ?? undefined, nowMs: now() });
      const full = got.windows.find((w) => Number(w.utilization) >= 1);
      if (full) { log(`paid API key: kept on, ${name}'s ${full.window} window is full`); continue; }
      if (verdict.kind !== 'under') { log(`paid API key: kept on, ${name} is not back (${verdict.sentence})`); continue; }
      try { await accountSwitch.setPaid(false); } catch (err) { log(`paid API key: ${name} is back but the key could not be switched off (${err.message})`); return { kind: 'failed', account: name }; }
      log(`paid API key: switched off, ${name} is back (${verdict.sentence})`);
      return { kind: 'off-now', account: name };
    }
    return { kind: 'kept' };
  }

  return {
    view,
    switchToPaid,
    returnFromPaid,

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
