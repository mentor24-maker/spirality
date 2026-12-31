/**
 * The AI Account section of Settings (SP-798; the switch is SP-642's):
 * drawing it, switching, adding, renewing, editing and deleting an account,
 * and reading each account's usage. Drawing is render-account.mjs.
 *
 * The page says a thing worked only when the server read it back. No token
 * is ever read or sent: adding an account sends the one-time code Claude's
 * page shows, and the server makes and stores the token itself.
 */
import { api, SignedOut, drawSignIn, showMessage, when, ICONS, actionButton } from './app.mjs';
import { renderAiAccount, renderAddAccount, renderSignInStep, renderEditAccount, renderHandRun, accountDeleteQuestion, accountTitle, switchLabel, paidSwitchQuestion } from './render.mjs';
import { wireCopyButtons } from './page-tasks.mjs';
import { askFirst } from './page-dialog.mjs';

/** A reading older than this is read again when the operator opens the page. */
const USAGE_STALE_MS = 15 * 60_000;

/** Two overlapping sheets, for Clone; the other icons are the list's own. */
const CLONE_ICON = '<rect x="9" y="9" width="11" height="11" rx="1"/><path d="M15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4"/>';

/** What the strip says after a switch, from the server's answer: success only when the switch reads back as the one wanted. */
export function switchSaid(done, wanted) {
  const named = done.switchAccount ?? null;
  if (!named || named.toLowerCase() !== wanted.toLowerCase()) {
    return { kind: 'error', text: `The tracker said the account was switched, but the switch reads ${named ?? 'no account'}, not ${wanted}.` };
  }
  const lanes = Array.isArray(done.woke) ? done.woke : [];
  const missed = lanes.filter((w) => !w.ok).map((w) => w.lane);
  const woke = missed.length ? `${missed.join(', ')} could not be woken and pick the switch up on their next timed pass.` : 'A lane paused on the old account\'s limit starts again.';
  const skipped = done.inUse?.account && done.inUse.account.toLowerCase() !== wanted.toLowerCase() ? ` The lanes will still use ${done.inUse.account} for now, because ${wanted} is out of quota.` : '';
  return { kind: missed.length ? 'info' : 'success', text: `Switched: the switch now names ${named}, read back from Doppler. ${woke}${skipped}${done.note ? ` ${done.note}` : ''}`, afterSave: true };
}

/** What the strip says after the paid key is switched on: the server read it back before it answered. */
export function paidSwitchSaid(done) {
  if (done?.on !== true) return { kind: 'error', text: 'The tracker answered, but not that the paid API key is on, so do not trust it. Reload and check.' };
  const missed = (Array.isArray(done.woke) ? done.woke : []).filter((w) => !w.ok).map((w) => w.lane);
  return { kind: missed.length ? 'info' : 'success', text: `Switched: the paid API key is on, read back from Doppler. The lanes use it only while every plan account is out and today's spend is under the limit. ${missed.length ? `${missed.join(', ')} could not be woken and pick it up on their next timed pass.` : 'A lane paused on the plan accounts starts again.'}`, afterSave: true };
}

/**
 * Draw the section into `box` for the tracker's home project (`slug`); any
 * other tracker has none and nothing is drawn. The open form sits beside the
 * table, not in it, so a usage reading that arrives redraws only the table.
 */
export async function drawAiAccount(box, slug) {
  if (!slug) return;
  const base = `/projects/${encodeURIComponent(slug)}`;
  box.innerHTML = '<section class="ai-account"><div class="ai-top"></div><div class="ai-form"></div><div class="ai-hand-run"></div></section>';
  const top = box.querySelector('.ai-top');
  const panel = box.querySelector('.ai-form');
  let view = null;
  let picked = null;
  let signIn = null;
  let setupHref = null;

  const say = (kind, text, more = {}) => showMessage({ kind, text }, { inPlace: true, ...more });
  /** Run one write; a refusal is said on the strip, with `failed` in front, and answers null. */
  const attempt = async (failed, work, button = null) => {
    if (button) button.disabled = true;
    try { return await work(); } catch (err) {
      if (err instanceof SignedOut) { drawSignIn('You were signed out; nothing was changed.'); return null; }
      say('error', `${failed}: ${err.message}`);
      return null;
    } finally { if (button?.isConnected) button.disabled = false; }
  };
  /**
   * One switch press, for the paid key and a plan account alike. A press that
   * failed after the write may have changed the switch, so the table is read
   * again on any failure and the message stays showing. "Not switched" goes in
   * front only when the refusal said nothing changed.
   */
  const pressSwitch = async (url, body, button) => {
    let failure = null;
    const done = await attempt('Not switched', () => api('POST', url, body).catch((err) => { failure = err; throw err; }), button);
    if (!done && failure && !(failure instanceof SignedOut)) {
      const changedNothing = /Nothing changed\.?$/.test(failure.message);
      await load();
      say('error', changedNothing ? `Not switched: ${failure.message}` : failure.message);
    }
    return done;
  };
  const rowOf = (name) => view?.rows?.find((r) => r.name === name) ?? null;
  const icons = (r) => actionButton('Edit Account', ICONS.edit, { 'edit-account': r.name })
    + (view.canSwitch ? actionButton('Clone Account', CLONE_ICON, { 'clone-account': r.name }) + actionButton('Delete Account', ICONS.delete, { 'delete-account': r.name }) : '');
  const paint = () => {
    if (!rowOf(picked)) picked = view.rows?.find((r) => r.inUse)?.name ?? view.rows?.find((r) => r.chosen)?.name ?? null;
    top.innerHTML = renderAiAccount(view, { timeOf: when, picked, icons, setupHref });
  };
  /** Read the table again and draw it. A failed read leaves what is showing. */
  const load = async () => {
    try { view = await api('GET', `${base}/ai-accounts`, undefined, { unrecorded: true }); } catch (err) {
      if (err instanceof SignedOut) { drawSignIn(); return false; }
      if (view) return false;
      view = { available: true, unreadable: `The accounts could not be read: ${err.message}` };
    }
    paint();
    return true;
  };
  // Counts every close or open of the panel, so a sign-in link that arrives after its panel was closed or replaced is known stale.
  let panelEpoch = 0;
  const closePanel = () => { panelEpoch += 1; panel.innerHTML = ''; signIn = null; };
  const openPanel = (html) => { panelEpoch += 1; panel.innerHTML = html; panel.querySelector('input')?.focus(); };
  /** Give up a sign-in under way, on the server too. */
  const cancelPanel = () => {
    const id = signIn?.id;
    closePanel();
    if (id) api('DELETE', `${base}/ai-sign-in/${id}`).catch(() => {});
  };

  /** Read these accounts' usage, each drawn as it arrives; answers the ones that failed. */
  const readUsage = async (rows) => {
    const problems = [];
    await Promise.all(rows.map(async (r) => {
      try {
        const got = await api('POST', `${base}/ai-accounts/${encodeURIComponent(r.name)}/usage`, {});
        if (got.problem) problems.push(`${r.label}: ${got.problem}`);
      } catch (err) { problems.push(`${r.label}: ${err instanceof SignedOut ? 'you were signed out' : err.message}`); }
    }));
    if (box.isConnected && !(await load())) problems.push('the table could not be read again, so the figures shown may be old');
    return problems;
  };

  const startSignIn = async (body, label, button) => {
    say('info', 'Asking Claude for a sign-in link…');
    const epoch = panelEpoch;
    const got = await attempt('No sign-in link', () => api('POST', `${base}/ai-sign-in`, body), button);
    if (!got || !box.isConnected) return;
    if (epoch !== panelEpoch) {
      // Cancelled, or another panel opened, while the link was being fetched: drop this one, on the server too.
      if (got.id) api('DELETE', `${base}/ai-sign-in/${got.id}`).catch(() => {});
      return;
    }
    signIn = { id: got.id, name: got.account, label, renew: Boolean(body.renew) };
    openPanel(renderSignInStep({ label, link: got.link, renew: signIn.renew }));
    say('success', 'The sign-in link is ready.');
  };

  top.addEventListener('change', (e) => {
    if (e.target.name !== 'ai-account') return;
    picked = e.target.value;
    const button = top.querySelector('button.switch-account');
    if (!button) return;
    button.disabled = picked === view.rows.find((r) => r.chosen)?.name;
    button.querySelector('.switch-target').textContent = switchLabel(view, picked);
  });

  top.addEventListener('click', async (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const { editAccount, cloneAccount, deleteAccount } = button.dataset;
    if (button.matches('.switch-account') && rowOf(picked)?.paid) {
      const r = rowOf(picked);
      if (!(await askFirst({ question: paidSwitchQuestion(r), button: 'Switch' }))) return;
      say('info', 'Switching…');
      const done = await pressSwitch(`${base}/paid-api`, {}, button);
      if (!done) return;
      const { afterSave = false, ...said } = paidSwitchSaid(done);
      picked = null;
      await load();
      showMessage(said, { afterSave, inPlace: true });
    } else if (button.matches('.switch-account')) {
      const wanted = picked;
      say('info', 'Switching…');
      const done = await pressSwitch(`${base}/claude-account`, { account: wanted }, button);
      if (!done) return;
      const { afterSave = false, ...said } = switchSaid(done, wanted);
      picked = null;
      await load();
      showMessage(said, { afterSave, inPlace: true });
    } else if (button.matches('.refresh-usage')) {
      say('info', 'Reading usage…');
      button.disabled = true;
      let problems;
      try { problems = await readUsage(view.rows.filter((r) => !r.paid)); } finally { if (button.isConnected) button.disabled = false; }
      if (problems.length) say('error', `Usage not read. ${problems.join('. ')}`);
      else say('success', 'Usage is up to date.');
    } else if (button.matches('.add-account')) {
      cancelPanel();
      openPanel(renderAddAccount(view));
    } else if (cloneAccount) {
      cancelPanel();
      openPanel(renderAddAccount(view, rowOf(cloneAccount)));
    } else if (editAccount) {
      cancelPanel();
      const r = rowOf(editAccount);
      openPanel(renderEditAccount(r, { canSignIn: view.canSwitch }));
      panel.querySelector('form').dataset.account = r.name;
    } else if (deleteAccount) {
      const r = rowOf(deleteAccount);
      if (r.inUse || r.chosen) return say('error', `${accountTitle(r)} is the account the loops use. Switch to another account first, then delete it.`);
      if (!(await askFirst({ question: accountDeleteQuestion(r), button: 'Delete', tone: 'danger' }))) return;
      say('info', 'Deleting…');
      if (!(await attempt('Not deleted', () => api('DELETE', `${base}/ai-accounts/${encodeURIComponent(r.name)}`)))) return;
      cancelPanel();
      await load();
      say('success', `Deleted ${accountTitle(r)}.`);
    }
  });

  panel.addEventListener('click', (e) => {
    if (e.target.closest('.cancel-panel')) return cancelPanel();
    const again = e.target.closest('.sign-in-again');
    if (!again) return;
    const r = rowOf(panel.querySelector('form').dataset.account);
    if (r) startSignIn({ provider: r.provider, account: r.name, renew: true }, r.label, again);
  });

  panel.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const button = form.querySelector('button[type="submit"]');
    const text = (name) => form.elements[name].value.trim();
    if (form.matches('.ai-add')) {
      if (!text('account')) return say('error', 'Give the account a name first.');
      await startSignIn({ provider: form.elements.provider.value, account: text('account'), note: text('note') }, text('account'), button);
    } else if (form.matches('.ai-edit')) {
      say('info', 'Saving…');
      const epoch = panelEpoch;
      const back = await attempt('Not saved', () => api('PATCH', `${base}/ai-accounts/${encodeURIComponent(form.dataset.account)}`, { label: text('label'), note: text('note') }), button);
      if (!back) return;
      // Close the form only if it is still this one; the operator may have opened another while the save ran.
      if (epoch === panelEpoch) closePanel();
      await load();
      say('success', `Saved ${back.label}.`);
    } else if (form.matches('.ai-code')) {
      if (!text('code')) return say('error', 'Paste the code Claude shows first.');
      const { id, name, label, renew } = signIn;
      const epoch = panelEpoch;
      say('info', 'Checking the code with Claude…');
      const done = await attempt('Not signed in', () => api('POST', `${base}/ai-sign-in/${id}`, { code: text('code') }), button);
      if (!done) return;
      if (epoch === panelEpoch) closePanel();
      await load();
      say('info', 'Signed in. Reading usage…');
      const problems = await readUsage([rowOf(name) ?? { name, label }]);
      const twin = rowOf(name)?.sameAs;
      if (twin) return say('error', `${label} was stored, but its usage matches ${twin} exactly, so the browser was probably signed in to ${twin}. Sign in to claude.ai as ${label}, then edit it and choose Sign In Again.`);
      if (problems.length) return say('error', `${label} was stored, but its usage could not be read. ${problems.join('. ')}`);
      say('success', renew ? `${label} has a new sign-in.` : `Added ${label}. To use it, select it and press Switch to.`);
    }
  });

  if (!(await load()) || !view.available) return;
  if (view.isOperator) {
    box.querySelector('.ai-hand-run').innerHTML = renderHandRun();
    wireCopyButtons();
  }
  // The repository's address, for the setup link; without it the line names the file.
  if (view.isOperator && !view.canSwitch) {
    try {
      const repo = (await api('GET', '/projects')).projects.find((p) => p.slug === slug)?.repo ?? null;
      if (repo) { setupHref = `https://github.com/${repo}/blob/main/docs/LOOP_ENGINEERING.md`; paint(); }
    } catch { /* the line then names the file without a link */ }
  }
  if (view.isOperator && view.rows?.length) {
    const stale = view.rows.filter((r) => !r.paid && (!r.usage || Date.now() - Date.parse(r.usage.at) > USAGE_STALE_MS));
    if (stale.length) await readUsage(stale);
  }
}
