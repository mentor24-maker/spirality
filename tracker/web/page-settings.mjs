/**
 * The Settings page (/settings): its tabs, the stage colours and the pipeline controls.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { escapeHtml, renderPipelineControls, renderSqlHandoffs, drainLine, refusalMemory } from './render.mjs';
import { api, setTitle, main, showMessage, onMessageClosed, SignedOut, NotReadBack, unreadBack, drawSignIn, action } from './app.mjs';
import { drawAiAccount } from './page-account.mjs';
import { copyText } from './page-tasks.mjs';
import { askFirst } from './page-dialog.mjs';

/**
 * The Settings page: every stage in the contract's order, as the server lists
 * them, each with a colour picker and a Clear button. One Save stores them
 * all; the page then reads the colours back and says they were saved only
 * when what it reads is what it sent. A loop's sign-in is refused by the
 * server, and the page shows that refusal as it is.
 *
 * Two tabs (SP-289), chosen from a menu under the heading: Pipeline Controls
 * (shown first) and Styles (Stage Colours). The chosen tab is kept in the
 * address (`#pipeline-controls`, `#styles`), so a reload or a shared link
 * opens the same one.
 */
export async function drawSettings() {
  const { stages } = await api('GET', '/stage-colours');
  const { projects: controls = [] } = await api('GET', '/pipeline-controls');
  setTitle('Settings · Tracker');
  /** What each stage will be saved as: `#rrggbb`, or null for no colour. */
  const chosen = Object.fromEntries(stages.map((s) => [s.status, s.colour]));
  const row = (s, i) => `
    <tr data-status="${escapeHtml(s.status)}">
      <td class="status"><label for="colour-${i}">${escapeHtml(s.status)}</label></td>
      <td class="picker"><input id="colour-${i}" type="color"></td>
      <td class="value"></td>
      <td class="clear"><button type="button" class="btn btn-sm">Clear</button></td>
    </tr>`;
  main.innerHTML = `
    <h1>Settings</h1>
    <nav class="tabs settings-tabs" aria-label="Settings">${SETTINGS_TABS.map((t) => `<a href="#${t.id}" data-tab="${t.id}">${t.title}</a>`).join('')}</nav>
    <div class="settings-tab" data-tab="pipeline-controls">
      <p class="quiet">How each project's loop runs, for experimenting with the pipeline. Everyone can see them; only a project's operator can change them. Every change is logged below its project.</p>
      <div class="ai-account"></div>
      <div class="pipeline-controls">${controls.length ? '' : '<p class="quiet">No projects to show: none exists yet, so there are no pipeline controls.</p>'}</div>
    </div>
    <div class="settings-tab" data-tab="database-setup"><div class="sql-handoffs-box"></div></div>
    <div class="settings-tab" data-tab="styles">
      <h2>Stage Colours</h2>
      <p class="quiet">Choose a colour for each stage of the loop. The same colours show for everyone.</p>
      <form class="colours">
        <div class="table-wrap"><table class="colours"><thead><tr><th>Stage</th><th>Colour</th><th></th><th></th></tr></thead><tbody>${stages.map(row).join('')}</tbody></table></div>
        <div class="row"><button type="submit" class="btn btn-save">Save</button></div>
      </form>
    </div>`;
  showSettingsTab(settingsTabAt());
  // The SQL list is read on the tab's own request, never with every page.
  let sqlLoaded = false;
  const loadSqlHandoffs = async () => {
    if (sqlLoaded) return;
    sqlLoaded = true;
    const box = main.querySelector('div.sql-handoffs-box');
    box.innerHTML = '<p class="quiet">Loading…</p>';
    try {
      drawSqlHandoffs(box, await api('GET', '/sql-handoffs'));
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out.');
      sqlLoaded = false;
      box.innerHTML = `<p class="error" role="alert">The SQL list could not be read: ${escapeHtml(err.message)} This is not the same as having none.</p>`;
    }
  };
  if (settingsTabAt() === 'database-setup') loadSqlHandoffs();
  for (const a of main.querySelectorAll('nav.settings-tabs a')) {
    a.addEventListener('click', (e) => {
      // The tab changes in place: no redraw, so nothing typed is lost.
      e.preventDefault();
      e.stopPropagation();
      history.replaceState(null, '', `${location.pathname}${location.search}#${a.dataset.tab}`);
      showSettingsTab(a.dataset.tab);
      if (a.dataset.tab === 'database-setup') loadSqlHandoffs();
    });
  }
  drawAiAccount(main.querySelector('div.ai-account'), controls.find((v) => v.own)?.project.slug);
  drawPipelineControls(main.querySelector('div.pipeline-controls'), controls);
  const form = main.querySelector('form.colours');
  const rows = [...form.querySelectorAll('tbody tr')];
  const show = (tr) => {
    const colour = chosen[tr.dataset.status];
    // A picker cannot show "none": it shows black, greyed, beside the words "no colour".
    tr.querySelector('input').value = colour ?? '#000000';
    tr.classList.toggle('unset', colour == null);
    tr.querySelector('.value').textContent = colour ?? 'no colour';
  };
  for (const tr of rows) {
    show(tr);
    tr.querySelector('input').addEventListener('input', (e) => { chosen[tr.dataset.status] = e.target.value; show(tr); });
    tr.querySelector('button').addEventListener('click', () => { chosen[tr.dataset.status] = null; show(tr); });
  }
  // The first Save on the message strip (UI_DOCTRINE 7, SP-323): its outcome
  // is said in the strip under the header, never beside the button.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    showMessage({ kind: 'info', text: 'Saving…' });
    try {
      await api('PUT', '/stage-colours', { colours: chosen });
      // Read back before saying it worked.
      const back = await api('GET', '/stage-colours').catch(unreadBack);
      const wrong = back.stages.filter((s) => s.colour !== (chosen[s.status] ?? null));
      if (wrong.length) throw new Error(`the tracker read back different colours for ${wrong.map((s) => s.status).join(', ')}.`);
      showMessage({ kind: 'success', text: 'Saved: the colours are stored on the tracker.' }, { afterSave: true });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; the colours were not saved.');
      showMessage({ kind: 'error', text: err instanceof NotReadBack ? err.message : `Not saved: ${err.message}` });
    }
    button.disabled = false;
  });
}

/**
 * The Database Setup tab (SP-824): the list, and each row's copy icon, which
 * reads that file's SQL from the tracker (which reads GitHub at the card's
 * commit) and puts it on the clipboard. A failed read says so and copies
 * nothing; the address is never copied in place of the SQL.
 */
function drawSqlHandoffs(box, view) {
  const open = new Set([...box.querySelectorAll('details.sql-handoffs[open]')].map((d) => d.dataset.project));
  box.innerHTML = renderSqlHandoffs(view, open);
  wireSqlMarks(box, view);
  for (const button of box.querySelectorAll('button[data-copy-sql]')) {
    let reset;
    let kept = null;
    const original = button.innerHTML;
    button.addEventListener('click', async () => {
      const query = new URLSearchParams({ project: button.dataset.project, path: button.dataset.path, ref: button.dataset.ref });
      // The SQL already read is kept, so a second click after a slow read copies at once.
      const read = kept != null ? Promise.resolve(kept) : (async () => (await api('GET', `/sql-handoffs/file?${query}`)).text)();
      read.then((t) => { kept = t; }, () => {});
      let copied = false;
      try {
        // Handing the clipboard the promise keeps the copy inside the click, which Safari needs.
        if (window.isSecureContext && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': read.then((t) => new Blob([t], { type: 'text/plain' })) })]);
          copied = true;
        } else {
          copied = await copyText(await read, button);
        }
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn('You were signed out; nothing was copied.');
        // The promise form may be refused by a browser while the read itself worked: try the plain copy once.
        try { copied = await copyText(await read, button); } catch (again) {
          showMessage({ kind: 'error', text: `Nothing was copied: ${again.message}` }, { inPlace: true });
        }
      }
      if (!copied && kept != null) showMessage({ kind: 'error', text: 'The SQL was read, but the browser would not copy it after the wait. Click the copy icon again to copy it now.' }, { inPlace: true });
      button.textContent = copied ? 'Copied' : 'Not Copied';
      clearTimeout(reset);
      reset = setTimeout(() => { button.innerHTML = original; }, 1500);
    });
  }
}

/**
 * The mark buttons of the Database Setup tab (SP-825). A press sends the files
 * with the card each was drawn under; the tracker answers with the list read
 * again from its store, and the page says it saved only when every file is in
 * that answer's Already Handled list with the mark sent (or, for Undo, back in
 * the outstanding list). A refusal or a mismatch goes on the message strip.
 */
function wireSqlMarks(box, view) {
  const send = async (url, body, check, said) => {
    showMessage({ kind: 'info', text: 'Saving…' });
    try {
      const back = await api('POST', url, body);
      const project = back.projects.find((p) => p.slug === body.project);
      const wrong = project ? check(project) : ['the project'];
      if (wrong.length) throw new Error(`the tracker read back a different list for ${wrong.join(', ')}.`);
      drawSqlHandoffs(box, back);
      showMessage({ kind: 'success', text: said }, { afterSave: true });
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn('You were signed out; nothing was saved.');
      showMessage({ kind: 'error', text: `Not saved: ${err.message}` });
    }
  };
  const fileOf = (b) => ({ path: b.dataset.path, card: Number(b.dataset.card) });
  const markFiles = (project, files, mark, said) => send('/sql-handoffs/marks', { project, files, mark },
    (p) => files.filter((f) => !(p.handled ?? []).some((h) => h.path === f.path && h.mark === mark)).map((f) => f.path), said);
  for (const b of box.querySelectorAll('button[data-mark]')) {
    b.addEventListener('click', () => {
      b.disabled = true;
      markFiles(b.dataset.project, [fileOf(b)], b.dataset.mark, b.dataset.mark === 'run' ? 'Saved: the file is marked as run.' : 'Saved: the file is marked as not needed.')
        .finally(() => { b.disabled = false; });
    });
  }
  for (const b of box.querySelectorAll('button[data-undo-mark]')) {
    b.addEventListener('click', () => {
      b.disabled = true;
      send('/sql-handoffs/marks/undo', { project: b.dataset.project, path: b.dataset.path },
        (p) => (p.files.some((f) => f.path === b.dataset.path) ? [] : [b.dataset.path]), 'Saved: the file is back in the outstanding list.')
        .finally(() => { b.disabled = false; });
    });
  }
  for (const b of box.querySelectorAll('button[data-mark-all]')) {
    b.addEventListener('click', async () => {
      // Only the files drawn in this project's list now: one added later is not marked.
      const files = [...box.querySelectorAll(`button[data-mark="run"][data-project="${CSS.escape(b.dataset.project)}"]`)].map(fileOf);
      if (!files.length) return;
      const yes = await askFirst({ question: `Mark all ${files.length} outstanding SQL ${files.length === 1 ? 'file' : 'files'} in ${b.dataset.name} as run?`, button: 'Mark All as Run', tone: 'choice' });
      if (!yes) return;
      await markFiles(b.dataset.project, files, 'run', `Saved: ${files.length} ${files.length === 1 ? 'file is' : 'files are'} marked as run.`);
    });
  }
}

/** The Settings page's tabs (SP-289), in menu order; the first opens by default. */
const SETTINGS_TABS = [
  { id: 'pipeline-controls', title: 'Pipeline Controls' },
  { id: 'database-setup', title: 'Database Setup' },
  { id: 'styles', title: 'Styles' },
];

/** The Settings tab the address names (`#styles`), or the first one. */
function settingsTabAt() {
  const named = location.hash.slice(1);
  return SETTINGS_TABS.some((t) => t.id === named) ? named : SETTINGS_TABS[0].id;
}

/** Show one Settings tab, hide the others, and mark its menu item chosen. */
function showSettingsTab(id) {
  for (const tab of main.querySelectorAll('div.settings-tab')) tab.hidden = tab.dataset.tab !== id;
  for (const a of main.querySelectorAll('nav.settings-tabs a')) {
    if (a.dataset.tab === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/**
 * The Settings page's Pipeline Controls (SP-224): one section per project
 * (renderPipelineControls), each control with its own Save. A Save sends the
 * one control and says "Saved" only when the value the tracker answers, read
 * back from its store, is the one sent; anything else, a refusal included,
 * says plainly that it did not save and why. The section is then drawn again
 * from that answer, so the change log shows the new row. The result goes on
 * the message strip, never beside the button (SP-758).
 */
// What the strip's × does to the refusals kept beside Settings rows; drawPipelineControls sets it.
let closeRefusals = (_id) => {};
let watchingClose = false;

function drawPipelineControls(box, views) {
  // Registered on first use, never at load: app.mjs imports this file (the page import cycle).
  if (!watchingClose) { watchingClose = true; onMessageClosed((id) => closeRefusals(id)); }
  // A row whose Save was refused (SP-758): what was typed and the refusal, written in red beside its own row at once and
  // kept there until that row is saved again or the strip's error is closed with its ×. A later Save on another row redraws
  // the section, so each box's value as it stands then is read first and put back after, and the red line written again.
  // `memory` also holds the Saves still in flight, so a redraw by another row's Save keeps what they sent and a refusal that
  // arrives after the redraw still finds its row.
  const memory = refusalMemory();
  const rowOf = (id) => {
    const [slug, key] = id.split('|');
    const section = [...box.querySelectorAll('details.pipeline-controls')].find((d) => d.dataset.project === slug);
    return key === 'release' ? section?.querySelector('.release-actions') : section?.querySelector(`tr[data-control="${CSS.escape(key)}"]`);
  };
  const isRelease = (id) => id.endsWith('|release');
  /** Write a row's refusal in red beside it, once, and put its typed value back. */
  const markRefused = ({ id, value, text }) => {
    const target = rowOf(id);
    if (!target) return;
    const input = isRelease(id) ? null : target.querySelector('input, select');
    if (input) input.value = value;
    target.querySelector('.row-error')?.remove();
    const refusal = document.createElement('span');
    refusal.className = 'error row-error';
    refusal.setAttribute('role', 'alert');
    refusal.textContent = text;
    (isRelease(id) ? target : target.querySelector('td.save'))?.append(refusal);
  };
  // The × on a refusal's own message closes that refusal for good: it is not written again beside its row. The strip
  // shows one message at a time, each tagged with its row's id; a × on any other message drops no refusal.
  closeRefusals = (closed) => {
    if (closed == null || !memory.refusals().some((r) => r.id === closed)) return;
    rowOf(closed)?.querySelector('.row-error')?.remove();
    memory.close(closed);
  };
  const draw = () => {
    // A box open before the redraw stays open after it (SP-289).
    const open = new Set([...box.querySelectorAll('details.pipeline-controls[open]')].map((d) => d.dataset.project));
    memory.remember((id) => (isRelease(id) ? undefined : rowOf(id)?.querySelector('input, select')?.value));
    box.innerHTML = views.map((v) => renderPipelineControls(v, open.has(v.project.slug))).join('');
    for (const refusal of memory.refusals()) markRefused(refusal);
    // A Save still in flight keeps what was sent and stays off until it is answered.
    for (const { id, value } of memory.inFlight()) {
      const target = rowOf(id);
      if (!target) continue;
      if (isRelease(id)) { for (const b of target.closest('details')?.querySelectorAll('button[data-release-action]') ?? []) b.disabled = true; continue; }
      const input = target.querySelector('input, select');
      if (input) input.value = value;
      const button = target.querySelector('button');
      if (button) button.disabled = true;
    }
    for (const section of box.querySelectorAll('details.pipeline-controls')) {
      const slug = section.dataset.project;
      for (const tr of section.querySelectorAll('tr[data-control]')) {
        const button = tr.querySelector('button');
        if (button) button.addEventListener('click', () => save(slug, tr, button));
      }
      for (const button of section.querySelectorAll('button[data-release-action]')) {
        button.addEventListener('click', () => moveRelease(slug, button.dataset.releaseAction, section));
      }
    }
  };
  /**
   * Move to Newest or Roll Back (SP-275): the write, then the project's
   * controls read again, and "Now runs" only when the release read back is
   * the one the tracker says it named. A refusal shows its reason.
   */
  const moveRelease = async (slug, action, section) => {
    const id = `${slug}|release`;
    const buttonsNow = () => [...(rowOf(id)?.closest('details') ?? section).querySelectorAll('button[data-release-action]')];
    const wasOff = buttonsNow().map((b) => b.disabled);
    memory.begin(id, '');
    for (const b of buttonsNow()) b.disabled = true;
    section.querySelector('.release-actions .row-error')?.remove();
    showMessage({ kind: 'info', text: 'Saving…' }, { inPlace: true });
    try {
      const answer = await api('POST', `/releases/${encodeURIComponent(slug)}/${action}`, {});
      const to = answer.saved?.to;
      // Read back before saying it worked.
      const back = await api('GET', `/pipeline-controls/${encodeURIComponent(slug)}`).catch(unreadBack);
      const now = back.release?.current?.release ?? null;
      if (!to || now !== to) throw new Error(`the tracker read it back as ${now ?? 'no release'}, not ${to ?? 'the one asked for'}.`);
      views = views.map((v) => (v.project.slug === slug ? back : v));
      memory.succeed(id);
      draw();
      showMessage({ kind: 'success', text: answer.saved.changed ? `Saved: it now runs ${to}.` : `Saved (it already ran ${to}).` }, { afterSave: true, inPlace: true });
    } catch (err) {
      if (err instanceof SignedOut) { memory.succeed(id); return drawSignIn('You were signed out; the release was not changed.'); }
      // Nothing is redrawn: the page stays as it was, the buttons come back and the refusal is written beside them now.
      buttonsNow().forEach((b, i) => { b.disabled = wasOff[i] ?? false; });
      // The move was made and only the read-back failed, so it is not a refusal to keep beside the row.
      if (err instanceof NotReadBack) { memory.succeed(id); showMessage({ kind: 'error', text: err.message, id }, { inPlace: true }); return; }
      memory.refuse(id, '', `Not saved: ${err.message}`);
      markRefused(memory.refusals().find((r) => r.id === id));
      showMessage({ kind: 'error', text: `Not saved: ${err.message}`, id }, { inPlace: true });
    }
  };
  const save = async (slug, tr, button) => {
    const key = tr.dataset.control;
    const id = `${slug}|${key}`;
    const raw = tr.querySelector('input, select').value.trim();
    const numeric = ['seconds', 'count', 'days', 'gigabytes', 'percent', 'hours'].includes(tr.dataset.kind);
    const sent = numeric && /^-?[0-9]+$/.test(raw) ? String(Number(raw)) : raw;
    const label = tr.querySelector('label')?.textContent ?? key;
    button.disabled = true;
    memory.begin(id, raw);
    tr.querySelector('.row-error')?.remove();
    showMessage({ kind: 'info', text: 'Saving…' }, { inPlace: true });
    try {
      const answer = await api('PUT', `/pipeline-controls/${encodeURIComponent(slug)}`, { setting: key, value: sent });
      // Read back before saying it worked: the stored value must be the one sent.
      const stored = answer.controls?.find((c) => c.key === key)?.value;
      if (stored !== sent || answer.saved?.to !== sent) throw new Error(`the tracker read it back as ${stored ?? 'nothing'}, not ${sent}.`);
      views = views.map((v) => (v.project.slug === slug ? answer : v));
      memory.succeed(id);
      draw();
      showMessage({ kind: 'success', text: answer.saved.changed ? `Saved ${label}.` : `Saved ${label} (it already had that value).` }, { afterSave: true, inPlace: true });
    } catch (err) {
      if (err instanceof SignedOut) { memory.succeed(id); return drawSignIn('You were signed out; the setting was not saved.'); }
      // The row may have been drawn again since (another row's Save): find it as it is now, give back its Save, write the
      // refusal beside it and keep what was typed.
      const live = rowOf(id)?.querySelector('button');
      if (live) live.disabled = false;
      // What is in the box now wins over what was sent: a value typed while this Save was being answered is kept (SP-760).
      const typed = rowOf(id)?.querySelector('input, select')?.value ?? raw;
      memory.refuse(id, typed, `Not saved: ${err.message}`);
      markRefused(memory.refusals().find((r) => r.id === id));
      showMessage({ kind: 'error', text: `Not saved: ${err.message}`, id }, { inPlace: true });
    }
  };
  draw();
  // While a pause is draining (SP-237), its line is read again every
  // DRAIN_REFRESH_MS, so "Draining" turns to "Paused: nothing in flight" as
  // the last pass finishes. Only the drain lines are redrawn, never a control
  // being edited; it stops once the page is left.
  const timer = setInterval(async () => {
    if (!box.isConnected) return clearInterval(timer);
    if (!box.querySelector('.drain.draining')) return;
    let fresh;
    try {
      ({ projects: fresh = [] } = await api('GET', '/pipeline-controls'));
    } catch {
      return; // the next tick tries again; the line already shown stays
    }
    for (const v of fresh) {
      const slot = [...box.querySelectorAll('details.pipeline-controls')].find((s) => s.dataset.project === v.project.slug)?.querySelector('.drain-box');
      if (slot) slot.innerHTML = drainLine(v);
    }
  }, DRAIN_REFRESH_MS);
}

/** How often a draining pause's line is read again on the Settings page. */
const DRAIN_REFRESH_MS = 15_000;
