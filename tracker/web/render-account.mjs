/**
 * The AI Account section of Settings > Pipeline Controls (SP-798): which
 * account the loops run on, every stored account with its quota, and the
 * forms that add, renew and edit one. `view` is the server's /ai-accounts
 * answer. No token is ever in it, so none can be drawn.
 */
import { escapeHtml, renderCopyRow } from './render-common.mjs';
import { tokens } from './render-usage.mjs';

/** "Anthropic | account", the way an account is named everywhere here. */
export const accountTitle = (r) => `${r.providerLabel} | ${r.label}`;

/** The account the loops run on, as the subheading says it. */
export function runningOn(view) {
  const row = (view.rows ?? []).find((r) => r.inUse);
  return row ? accountTitle(row) : 'No Stored Account';
}

const WINDOW_NAMES = { five_hour: '5-hour', seven_day: 'weekly' };

/** One usage window's cell: percent used, a bar, and when it resets. A window that has reset since it was read says so. */
export function usageCell(row, window, { timeOf, stopAt, now = Date.now() }) {
  const w = row.usage?.windows?.find((x) => x.window === window);
  if (!w) return `<span class="quiet">${row.usage ? 'Not reported' : 'Not read yet'}</span>`;
  if (w.resetsAt && Date.parse(w.resetsAt) <= now) return `<span class="reading">Reset</span><span class="hint">${escapeHtml(timeOf(w.resetsAt))}, not read since</span>`;
  const pct = Math.round(w.utilization * 100);
  const high = stopAt && stopAt < 100 ? ` high="${stopAt}"` : '';
  return `<strong class="reading">${pct}% used</strong><meter min="0" max="100"${high} value="${Math.min(pct, 100)}" aria-label="${escapeHtml(`${row.label}: ${WINDOW_NAMES[window]} usage`)}"></meter>${w.resetsAt ? `<span class="hint">Resets ${escapeHtml(timeOf(w.resetsAt))}</span>` : ''}`;
}

/** A day with its year: a sign-in lasts about twelve months, so the year matters. */
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', year: 'numeric' });

/** The paid key's status: in use, paused by the limit, waiting for every plan account to be out, or off. */
function paidStatus(p) {
  if (p.inUse) return '<strong class="reading">In Use</strong>';
  if (!p.on) return '<span class="reading">Off</span>';
  if (p.allOut && !p.reachable) return '<span class="reading">Switched On</span><span class="hint">No stored plan account is chosen, so the lanes cannot reach it</span>';
  if (p.allOut && p.pause) return `<span class="reading">Paused</span><span class="hint">${escapeHtml(p.pause.why)}</span>`;
  if (p.allOut && p.spendError) return '<span class="reading">Switched On</span><span class="hint">Spend could not be worked out</span>';
  if (p.allOut && !p.open) return '<span class="reading">Paused</span><span class="hint">The daily limit is reached</span>';
  return '<span class="reading">Switched On</span><span class="hint">Used only when every plan account is out</span>';
}

/** Dollars spent today and this month against the daily limit, always marked as estimates. */
function paidSpendCell(p) {
  if (p.spendError) return `<span class="error">${escapeHtml(p.spendError)}</span>`;
  const unknown = p.unknownModels?.length ? `<span class="hint">Priced at the dearest rate: ${escapeHtml(p.unknownModels.join(', '))}</span>` : '';
  return `<strong class="reading">$${escapeHtml(p.today)} today</strong><span class="hint">$${escapeHtml(p.month)} this month. Daily limit $${escapeHtml(String(p.limit))}.</span><span class="hint">Estimated at list prices, not Anthropic's bill.</span>${unknown}`;
}

/** The question asked before the paid key is switched on. */
export const paidSwitchQuestion = (r) => `Switch to ${accountTitle(r)}? It bills your Anthropic account for each pass. Today's estimated spend is $${r.paid.today} of the $${r.paid.limit} daily limit.`;

/** What an account is doing now, in a word or two. */
function statusCell(r, { timeOf }) {
  if (r.paid) return paidStatus(r.paid);
  const out = r.outUntil ? `<span class="hint">Out of quota until ${escapeHtml(timeOf(r.outUntil))}</span>` : '';
  const twin = r.sameAs ? `<span class="error">Same usage as ${escapeHtml(r.sameAs)}: these may be one Claude account stored twice.</span>` : '';
  const word = r.inUse ? '<strong class="reading">In Use</strong>' : r.outUntil ? '<span class="reading">Waiting</span>' : '<span class="reading">Ready</span>';
  return `${word}${r.chosen && !r.inUse ? '<span class="hint">Chosen; the loops return to it</span>' : ''}${out}${twin}`;
}

/** The table's rows. `picked` is the radio that is on; `icons` draws one row's action icons. */
export function renderAccountRows(view, { timeOf, picked, icons, now }) {
  return view.rows.map((r) => (r.paid ? paidRow(view, r, picked) : `<tr data-account="${escapeHtml(r.name)}">
      ${view.isOperator ? `<td class="pick"><input type="radio" name="ai-account" value="${escapeHtml(r.name)}" aria-label="${escapeHtml(accountTitle(r))}"${r.name === picked ? ' checked' : ''}></td>` : ''}
      <td class="model">${escapeHtml(r.providerLabel)}</td>
      <td class="name note-cell">${escapeHtml(r.label)}${r.label.toLowerCase() !== r.name ? `<span class="hint">Stored as ${escapeHtml(r.name)}</span>` : ''}${r.note ? `<span class="hint">${escapeHtml(r.note)}</span>` : ''}</td>
      <td class="status">${statusCell(r, { timeOf })}</td>
      <td class="five-hour">${usageCell(r, 'five_hour', { timeOf, stopAt: view.stopAt, now })}</td>
      <td class="weekly">${usageCell(r, 'seven_day', { timeOf, stopAt: view.stopAt, now })}</td>
      <td class="week">${tokens(r.week.tokens)}<span class="hint">${tokens(r.week.actions)} ${r.week.actions === 1 ? 'action' : 'actions'}</span></td>
      <td class="expires">${r.expiresAt ? escapeHtml(dayOf(r.expiresAt)) : '<span class="quiet">Not recorded</span>'}</td>
      ${view.isOperator ? `<td class="actions">${icons(r)}</td>` : ''}</tr>`)).join('');
}

/** The paid key's row: spend where the usage bars are, and no Edit, Clone or Delete (the key is changed in Doppler). */
function paidRow(view, r, picked) {
  return `<tr data-account="${escapeHtml(r.name)}" class="paid-row">
      ${view.isOperator ? `<td class="pick"><input type="radio" name="ai-account" value="${escapeHtml(r.name)}" aria-label="${escapeHtml(accountTitle(r))}"${r.name === picked ? ' checked' : ''}></td>` : ''}
      <td class="model">${escapeHtml(r.providerLabel)}</td>
      <td class="name note-cell">${escapeHtml(r.label)}<span class="hint">Pay per use, not a plan</span></td>
      <td class="status">${paidStatus(r.paid)}</td>
      <td class="paid-spend" colspan="2">${paidSpendCell(r.paid)}</td>
      <td class="week">${tokens(r.week.tokens)}<span class="hint">${tokens(r.week.actions)} ${r.week.actions === 1 ? 'action' : 'actions'}</span></td>
      <td class="expires"><span class="quiet">Set in Doppler</span></td>
      ${view.isOperator ? '<td class="actions"></td>' : ''}</tr>`;
}

/** With no paid key stored, the one line that says how to add one (the operator's; it names Doppler's project). */
function paidMissing(view) {
  const p = view.paid;
  if (!view.isOperator || !p || p.stored) return '';
  const left = p.on ? '<strong>The paid switch is still on</strong> with no key stored, so a key saved later would be used with no new press. Choose a plan account to take it away. ' : '';
  return `<p class="quiet paid-key-missing">${left}To add a paid API key, make one in the <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener noreferrer">Claude Console</a>, buy credit and set a spend limit there, then save it in the Doppler dashboard under project ${escapeHtml(p.project)}, config ${escapeHtml(p.config)}, as CLAUDE_PAID_API_KEY. Never paste it here.</p>`;
}

/** The Switch button's words for the account picked. */
export const switchLabel = (view, picked) => {
  const row = view.rows.find((r) => r.name === picked);
  return row ? accountTitle(row) : '';
};

/** Everything but the open form: the headings, the table and its buttons. */
export function renderAiAccount(view, { timeOf, picked, icons, setupHref = null, now = Date.now() }) {
  if (!view?.available) return '';
  if (view.unreadable) return `<h2>AI Account</h2><p class="error">${escapeHtml(view.unreadable)}</p>`;
  const running = view.rows.find((r) => r.inUse);
  const chosen = view.rows.find((r) => r.chosen);
  const setup = setupHref
    ? ` <a href="${escapeHtml(setupHref)}" target="_blank" rel="noopener noreferrer">How to set it up</a>.`
    : ' The one-time setup is in docs/LOOP_ENGINEERING.md, under dopplerWriteTokenFile.';
  const buttons = view.isOperator && view.canSwitch
    ? '<button type="button" class="btn refresh-usage">Refresh Usage</button><button type="button" class="btn add-account">Add Account</button>'
    : view.isOperator ? '<button type="button" class="btn refresh-usage">Refresh Usage</button>' : '';
  const table = view.rows.length
    ? `<div class="table-wrap"><table class="projects ai-accounts"><thead><tr>${view.isOperator ? '<th aria-label="Choose"></th>' : ''}<th>Model</th><th>Account</th><th>Status</th><th>5-Hour Usage</th><th>Weekly Usage</th><th>Loop Tokens This Week</th><th>Sign-In Expires</th>${view.isOperator ? '<th class="actions">Actions</th>' : ''}</tr></thead>
      <tbody>${renderAccountRows(view, { timeOf, picked, icons, now })}</tbody></table></div>`
    : '<p class="quiet">No account is stored yet, so the loops use the sign-in of the computer they run on.</p>';
  // The switch names an account; picking that one again would change nothing.
  const off = !picked || picked === chosen?.name;
  const control = view.isOperator && view.canSwitch && view.rows.length
    ? `<div class="row switch-row"><button type="button" class="btn btn-primary switch-account"${off ? ' disabled' : ''}><span>Switch to: <span class="switch-target">${escapeHtml(switchLabel(view, picked))}</span></span></button></div>`
    : view.isOperator && !view.canSwitch ? `<p class="quiet switch-off">Switching and adding accounts is off: ${escapeHtml(view.why ?? 'this server cannot write to Doppler')}.${setup}</p>` : '';
  const paidOn = view.rows.some((r) => r.paid?.on);
  const why = paidOn || !running || (chosen && !running.chosen) || view.rows.filter((r) => !r.paid).every((r) => r.outUntil) ? `<p class="quiet account-now">${escapeHtml(view.inUse?.text ?? '')}</p>` : '';
  const moves = view.stopAt && view.stopAt < 100 && view.rows.filter((r) => !r.paid).length > 1 ? ` At ${view.stopAt}% of either limit the loops move to the next account by themselves.` : '';
  // The oldest reading, so the line never claims a figure is newer than it is.
  const readAt = view.rows.map((r) => r.usage?.at).filter(Boolean).sort()[0];
  return `<h2>AI Account</h2>
    <h3 class="running-on">Currently Running On: ${escapeHtml(runningOn(view))}</h3>${why}
    <div class="section-head"><h3>Accounts</h3>${buttons}</div>
    ${table}${control}${paidMissing(view)}
    <p class="quiet">${readAt ? `Usage read ${escapeHtml(timeOf(readAt))}. ` : ''}Usage covers everything done on the account, yours included. Loop tokens are the loops' own, since Monday.${moves}</p>`;
}

/** The first step of adding an account, or of a clone (`from`: its model and note carried over, its sign-in never). */
export function renderAddAccount(view, from = null) {
  return `<section class="ai-panel" data-holds-beat aria-labelledby="ai-panel-title"><h4 id="ai-panel-title">${from ? 'Clone Account' : 'Add Account'}</h4>
    <form class="ai-add fields">
      ${from ? `<p class="hint">Copies the model and note of ${escapeHtml(accountTitle(from))}. The new account needs a sign-in of its own.</p>` : ''}
      <div class="beside"><label for="ai-provider">Model</label><select id="ai-provider" name="provider">${view.providers.map((p) => `<option value="${escapeHtml(p.id)}"${p.id === from?.provider ? ' selected' : ''}>${escapeHtml(p.label)}</option>`).join('')}</select></div>
      <label for="ai-name">Account Name</label>
      <input id="ai-name" name="account" maxlength="60" autocomplete="off" aria-describedby="ai-name-hint">
      <span class="hint" id="ai-name-hint">Letters, digits and _ only. It cannot be changed later, but the name shown can.</span>
      <label for="ai-note">Note</label>
      <input id="ai-note" name="note" maxlength="500" autocomplete="off" value="${escapeHtml(from?.note ?? '')}">
      <div class="row"><button type="submit" class="btn btn-primary">Get Sign-In Link</button><button type="button" class="btn cancel-panel">Cancel</button></div>
    </form></section>`;
}

/** The second step: open the link, approve, paste the code. `link` is an https address the server checked is Claude's. */
export function renderSignInStep({ label, link, renew = false }) {
  return `<section class="ai-panel" data-holds-beat aria-labelledby="ai-panel-title"><h4 id="ai-panel-title">Sign In: ${escapeHtml(label)}</h4>
    <form class="ai-code fields">
      <ol>
        <li>Make sure this browser is signed in to claude.ai as <strong>${escapeHtml(label)}</strong>. Claude uses whichever account is signed in there.</li>
        <li><a class="btn" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">Open Claude Sign-In</a></li>
        <li>Approve it, then copy the code Claude shows and paste it below.</li>
      </ol>
      <label for="ai-code">Sign-In Code</label>
      <input id="ai-code" name="code" maxlength="4000" autocomplete="off" spellcheck="false">
      <span class="hint">The link works for 15 minutes.</span>
      <div class="row"><button type="submit" class="btn btn-save">${renew ? 'Save Sign-In' : 'Save Account'}</button><button type="button" class="btn cancel-panel">Cancel</button></div>
    </form></section>`;
}

/** Edit an account: the name shown, its note, and a fresh sign-in. */
export function renderEditAccount(r, { canSignIn = true } = {}) {
  return `<section class="ai-panel" data-holds-beat aria-labelledby="ai-panel-title"><h4 id="ai-panel-title">Edit: ${escapeHtml(accountTitle(r))}</h4>
    <form class="ai-edit fields">
      <label for="ai-label">Display Name</label>
      <input id="ai-label" name="label" maxlength="100" autocomplete="off" value="${escapeHtml(r.label)}">
      <span class="hint">The loops' logs keep the stored name, ${escapeHtml(r.name)}.</span>
      <label for="ai-note">Note</label>
      <input id="ai-note" name="note" maxlength="500" autocomplete="off" value="${escapeHtml(r.note ?? '')}">
      <div class="row"><button type="submit" class="btn btn-save">Save</button>${canSignIn ? '<button type="button" class="btn sign-in-again">Sign In Again</button>' : ''}<button type="button" class="btn cancel-panel">Cancel</button></div>
    </form></section>`;
}

/** The question asked before an account is deleted. */
export const accountDeleteQuestion = (r) => `Delete ${accountTitle(r)}? Its sign-in is removed from Doppler and the loops can no longer use it. Adding it back takes a new sign-in.`;

/** What this page cannot reach: the sign-in of a computer you work at yourself. */
export function renderHandRun() {
  return `<h3>Hand-Run Sessions</h3>
    <p class="quiet">Sessions you start yourself use the sign-in of the computer they run on, not the account above. To change it, run this in Terminal on that computer:</p>
    ${renderCopyRow('claude auth login')}`;
}
