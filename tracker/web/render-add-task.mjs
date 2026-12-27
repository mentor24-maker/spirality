/**
 * The Add Task page (page-add-task.mjs): the title choices and Suggest Next
 * Tasks.
 *
 * Split out of render.mjs (SP-364), which re-exports it, so every importer
 * still names render.mjs. Its rule holds here too: every character of
 * ticket text is escaped before it is drawn.
 */
import { escapeHtml, INFO_ICON, option, capital } from './render-common.mjs';

/**
 * The Add Task box's two ways to name a task (SP-248): `suggest`, where the
 * title is picked from suggestions made from the description alone, and
 * `own`, where he types a title first and it is offered beside them.
 */
export const TITLE_MODES = Object.freeze(['suggest', 'own']);

/** A kept title mode read back from the browser: `own` only when it says so, else `suggest`. */
export function titleModeOf(text) {
  return text === 'own' ? 'own' : 'suggest';
}

/**
 * The Add Task box's choice list: in Write My Own Title his own title first
 * ("Keep my title: ..."), then the suggested ones, each a radio button whose
 * value is the title exactly as it is filed. A suggestion that repeats his
 * own title is not offered twice. The first choice starts picked. Every
 * title is escaped; an empty list draws nothing.
 */
export function renderTitleChoices({ own = null, titles = [] } = {}) {
  const mine = typeof own === 'string' && own.trim() ? own : null;
  const choices = [
    ...(mine == null ? [] : [{ value: mine, text: `Keep my title: ${mine}` }]),
    ...titles.filter((t) => typeof t === 'string' && t.trim() && t !== mine).map((t) => ({ value: t, text: t })),
  ];
  return choices.map((c, i) => `<label class="title-choice"><input type="radio" name="title-choice" value="${escapeHtml(c.value)}"${i === 0 ? ' checked' : ''}> <span>${escapeHtml(c.text)}</span></label>`).join('');
}

/** How often the Suggest Next Tasks box checks back while a run is going. */
export const SUGGEST_POLL_MS = 10_000;

/**
 * `order` (the suggestions' keys, first place first) with the one at `from`
 * moved to `to` (both 0-based, `to` held inside the list), the rest closing
 * up behind it: moving the fifth to second makes the old second to fourth
 * the third to fifth. A new array; the numbers shown are always place + 1,
 * so they stay 1, 2, 3 ... with no gaps or repeats.
 */
export function moveSuggestion(order, from, to) {
  const list = [...order];
  if (!Number.isInteger(from) || from < 0 || from >= list.length) return list;
  const at = Math.max(0, Math.min(list.length - 1, Number.isInteger(to) ? to : from));
  const [moved] = list.splice(from, 1);
  list.splice(at, 0, moved);
  return list;
}

/**
 * The Suggest Next Tasks box's kept state for a run that finished at `at`
 * with `count` suggestions: `saved` when it is for that same run and still
 * holds every suggestion once, else a fresh one (the list order, all kept,
 * none filed). `order` holds each suggestion's index in the run's list,
 * `dropped` the indexes unticked, `filed` index -> `{ id, project }`.
 */
export function suggestState(saved, at, count) {
  const fresh = { at, order: Array.from({ length: count }, (_, i) => i), dropped: [], filed: {} };
  if (!saved || typeof saved !== 'object' || saved.at !== at || !Array.isArray(saved.order)) return fresh;
  const order = saved.order;
  if (order.length !== count || [...order].sort((a, b) => a - b).some((v, i) => v !== i)) return fresh;
  const dropped = Array.isArray(saved.dropped) ? saved.dropped.filter((i) => Number.isInteger(i) && i >= 0 && i < count) : [];
  const filed = {};
  for (const [k, v] of Object.entries(saved.filed ?? {})) {
    if (Number(k) >= 0 && Number(k) < count && typeof v?.id === 'string' && typeof v?.project === 'string') filed[k] = { id: v.id, project: v.project };
  }
  return { at, order: [...order], dropped, filed };
}

/**
 * What "File in This Order" does with `state` (suggestState): `file`, the
 * kept suggestions not yet filed, in the order shown; `kept`, every kept
 * one in that order (filed before or now), whose tickets get places 1, 2,
 * 3 ... A suggestion already filed is never in `file`, so a retry files
 * nothing twice.
 */
export function filingPlan(state) {
  const dropped = new Set(state.dropped);
  const kept = state.order.filter((i) => !dropped.has(i));
  return { kept, file: kept.filter((i) => !state.filed[i]) };
}

/**
 * Which kept rows' tickets File in This Order puts in order (SP-251).
 * `kept` is filingPlan's kept rows in the order shown, `filed` the state's
 * filed tickets (`{ id, project }` by row), and `now` the tickets filed by
 * an earlier press as read back just now, by row: the ticket, or null when
 * it no longer answers. A row missing from `now` was filed by this press.
 *
 * Only a ticket still waiting (Requested, in the project it was filed into)
 * is ordered: placing a started one bumps its version, and a lane's or the
 * page's guarded write on it then fails (orderTickets, tracker/store.mjs).
 * A started one is left alone; one deleted or moved to another project is
 * `gone`, since naming it would make the whole order call fail.
 * Answers `{ byProject, leftAlone, gone }`: byProject maps a project to its
 * ids in the order shown; the other two are lists of `{ index, id }`. Rows
 * filed as one ticket (the checklist, SP-563) share its id: it takes one
 * place, the first of theirs, and is named once as left alone, while `gone`
 * keeps every row so each is unticked.
 */
export function orderPlan(kept, filed, now = {}) {
  const byProject = new Map();
  const leftAlone = [];
  const gone = [];
  for (const index of kept) {
    const f = filed[index];
    if (!f) continue;
    if (Object.hasOwn(now, index)) {
      const t = now[index];
      if (!t || t.project !== f.project) { gone.push({ index, id: f.id }); continue; }
      if (t.status !== 'requested') {
        if (!leftAlone.some((l) => l.id === f.id)) leftAlone.push({ index, id: f.id });
        continue;
      }
    }
    const ids = byProject.get(f.project) ?? [];
    if (!ids.includes(f.id)) byProject.set(f.project, [...ids, f.id]);
  }
  return { byProject, leftAlone, gone };
}

/** The kept, not yet filed rows the run marked as the operator's own, in the order shown (SP-563). */
export function ownRows(suggestions, state) {
  return filingPlan(state).file.filter((i) => suggestions[i]?.whose === 'operator');
}

/**
 * The one ticket those rows file as (SP-563): named for the day of the run
 * that finished at `at`, Mountain time, with one checklist line per row and
 * that row's description indented under it.
 */
export function checklistTicket(suggestions, rows, at) {
  const day = new Date(at).toLocaleDateString('en-US', { timeZone: 'America/Denver', month: 'long', day: 'numeric', year: 'numeric' });
  const line = (s) => {
    const under = String(s.description ?? '').trim();
    const indented = under ? `\n${under.split('\n').map((l) => (l.trim() ? `  ${l.trimEnd()}` : '')).join('\n')}` : '';
    return `- [ ] ${String(s.title ?? '').replace(/\s+/g, ' ').trim()}${indented}`;
  };
  return { name: `Do my own steps from the suggestions of ${day}`, description: rows.map((i) => line(suggestions[i] ?? {})).join('\n') };
}

/** "SP-1", "SP-1 and SP-2", "SP-1, SP-2 and SP-3". */
export function andList(items) {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * The box's line for a run: what is going on, or why it failed. A finished
 * one is named only by what it was asked for: its type, and whether the
 * operator's own steps were left out (SP-563).
 */
export function suggestRunLine(run) {
  if (!run) return '';
  if (run.shape === 'map') {
    if (run.state === 'running') return 'Reading the project to draw its map… This takes a few minutes; the map shows here when it is done.';
    return run.state === 'failed' ? `No map this time: ${run.message ?? 'the run failed.'}` : '';
  }
  const type = SUGGEST_TYPES.find((t) => t.name === run.type);
  const left = run.leaveOutOperator;
  if (run.state === 'running') return `Reading the project for its next ${type ? type.running : 'tasks'}… This takes a few minutes; the list shows here when it is done.${left ? ' Your own steps are left out.' : ''}`;
  if (run.state === 'failed') return `No suggestions this time: ${run.message ?? 'the run failed.'}`;
  if (left) return `${type ? `Suggested ${type.heading}. ` : ''}Your own steps were left out.`;
  return type ? `Suggested ${type.heading}` : '';
}

/**
 * The types a next-tasks run may be asked for: the tracker's own five
 * (lib/ticketClass.js TYPE_LABELS), each
 * with how a run's line names it.
 */
export const SUGGEST_TYPES = Object.freeze([
  { name: 'Feature', heading: 'Features', running: 'features' },
  { name: 'Fix', heading: 'Fixes', running: 'fixes' },
  { name: 'Operational', heading: 'Operational Tasks', running: 'operational tasks' },
  { name: 'Documentation', heading: 'Documentation Tasks', running: 'documentation tasks' },
  { name: 'UX', heading: 'UX Improvements', running: 'UX improvements' },
]);

/** The two answers a run may be asked for. */
export const SUGGEST_SHAPES = Object.freeze([{ value: 'tasks', label: 'Tasks' }, { value: 'map', label: 'Map' }]);

/** The Answer picker's options, `picked` selected; Tasks otherwise. */
export function renderSuggestShapeOptions(picked) {
  const shape = picked === 'map' ? 'map' : 'tasks';
  return SUGGEST_SHAPES.map((o) => `<option value="${o.value}"${o.value === shape ? ' selected' : ''}>${o.label}</option>`).join('');
}

/** What the Guidance box asks for, by the answer picked: with Map it names the subject. */
export function suggestGuidancePlaceholder(shape) {
  return shape === 'map'
    ? 'The subject to map, for example: every account and system this project should control'
    : 'Optional: what should the suggestions focus on or avoid?';
}

/**
 * A finished map as drawn: its title and summary, the plan note when there is
 * one, then Have, Missing and Suggested Order. A file in Have opens on the
 * project's GitHub repository (`repo`), a ticket on its page. Every word is
 * escaped: a map is text, never markup.
 */
export function renderSuggestMap(map, { repo = null } = {}) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const seen = (l) => {
    if (typeof l?.ticket === 'string' && l.ticket) return ` <a href="/t/${encodeURIComponent(l.ticket)}">${escapeHtml(l.ticket)}</a>`;
    if (typeof l?.path !== 'string' || !l.path) return '';
    const href = suggestionFileHref(repo, l.path);
    const path = `<code>${escapeHtml(l.path)}</code>`;
    return href ? ` <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${path}</a>` : ` ${path}`;
  };
  const have = list(map?.have).map((h) => `<li><strong>${escapeHtml(h.name)}</strong>${h.note ? `: ${escapeHtml(h.note)}` : ''}${seen(h.seen)}</li>`).join('');
  const missing = list(map?.missing).map((m) => `<li><strong>${escapeHtml(m.name)}</strong>${m.why ? `: ${escapeHtml(m.why)}` : ''}${m.from ? ` <span class="quiet">From: ${escapeHtml(m.from)}</span>` : ''}</li>`).join('');
  const order = list(map?.order).map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  return `<h2>${escapeHtml(map?.title ?? '')}</h2>`
    + (map?.summary ? `<p>${escapeHtml(map.summary)}</p>` : '')
    + (map?.planNote ? `<p class="plan-note">${escapeHtml(map.planNote)}</p>` : '')
    + `<h3>Have</h3>${have ? `<ul>${have}</ul>` : '<p class="quiet">Nothing found.</p>'}`
    + `<h3>Missing</h3>${missing ? `<ul>${missing}</ul>` : '<p class="quiet">Nothing found.</p>'}`
    + (order ? `<h3>Suggested Order</h3><ol>${order}</ol>` : '');
}

/**
 * The one ticket a map files as: the map's title, and a description asking
 * for the map to be written into the project's `docs/` folder, with the map
 * itself below.
 */
export function mapTicket(map) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const where = (l) => (l?.ticket || l?.path ? ` (seen in ${l.ticket ?? l.path})` : '');
  const section = (heading, lines) => `## ${heading}\n\n${lines.length ? lines.join('\n') : 'Nothing found.'}`;
  return {
    name: map.title,
    description: [
      'Write the map below into a document in this project\'s `docs/` folder, where later runs of Suggest Next Tasks will read it. Check each line against the project as you write it, and correct what is wrong.',
      ...(map.summary ? [map.summary] : []),
      ...(map.planNote ? [map.planNote] : []),
      section('Have', list(map.have).map((h) => `- ${h.name}${h.note ? `: ${h.note}` : ''}${where(h.seen)}`)),
      section('Missing', list(map.missing).map((m) => `- ${m.name}${m.why ? `: ${m.why}` : ''}${m.from ? ` (from ${m.from})` : ''}`)),
      section('Suggested Order', list(map.order).map((n, i) => `${i + 1}. ${n}`)),
    ].join('\n\n'),
  };
}

/** The longest guidance a run takes: the server's own limit (tracker/nextSuggest.mjs). */
export const SUGGEST_GUIDANCE_LIMIT = 1000;

/** What to say when the typed guidance is over the limit, or '' when it is not. */
export function suggestGuidanceOver(text) {
  const length = String(text ?? '').trim().length;
  return length > SUGGEST_GUIDANCE_LIMIT ? `Guidance can be at most 1,000 characters; this is ${length.toLocaleString('en-US')}. Shorten it to get suggestions.` : '';
}

/** The line under a run's own: the guidance it was asked with, as plain text, or ''. */
export function suggestGuidedLine(run) {
  return run?.guidance ? `Guided by: ${run.guidance}` : '';
}

/** The Type picker's options, `picked` selected; Any Type (no value) otherwise. */
export function renderSuggestTypeOptions(picked) {
  return [{ value: '', label: 'Any Type' }, ...SUGGEST_TYPES.map((t) => ({ value: t.name, label: t.name }))]
    .map((o) => `<option value="${o.value}"${o.value === (picked ?? '') ? ' selected' : ''}>${o.label}</option>`).join('');
}

/**
 * The Suggest Next Tasks rows for `suggestions` in `state`'s order (suggestState):
 * each a drag handle (arrow keys move it too), its place as a dropdown of
 * 1 to the number of rows, a Keep checkbox, the title, an i button that
 * opens the row's About box (SP-304, renderSuggestionInfo), and the why and
 * description under More. The i carries the suggestion's own index, not its
 * place, so a moved row's i still opens its own suggestion. A filed row names its ticket. Every word is
 * escaped: a suggestion is text, never markup.
 */
export function renderSuggestRows(suggestions, state) {
  const n = state.order.length;
  const dropped = new Set(state.dropped);
  return state.order.map((i, place) => {
    const s = suggestions[i] ?? {};
    const title = escapeHtml(s.title ?? '');
    const options = Array.from({ length: n }, (_, k) => `<option value="${k + 1}"${k === place ? ' selected' : ''}>${k + 1}</option>`).join('');
    const filed = state.filed[i];
    const whose = s.whose === 'operator' ? 'Your Step' : s.whose === 'loop' ? 'Loop' : '';
    return `<li class="suggestion" data-index="${i}" draggable="true">`
      + `<button type="button" class="drag-handle" aria-label="Move ${title}: arrow keys, or drag" title="Drag, or use the arrow keys">⠿</button>`
      + `<select class="place" aria-label="Place of ${title}">${options}</select>`
      // The value is written out: a checkbox without one reads "on" against a
      // drawn value of "", which the page's redraw hold takes for typing, and
      // the minute's redraw would never run while the list shows.
      + `<label class="keep"><input type="checkbox" value="keep"${dropped.has(i) ? '' : ' checked'}> Keep</label>`
      + `<span class="suggestion-title">${title}</span>`
      + `<button type="button" class="suggestion-info-open" data-index="${i}" aria-label="About ${title}" title="About This Task">${INFO_ICON}</button>`
      + (whose ? `<span class="whose" title="${escapeHtml('The run\'s guess at who does this')}">${whose}</span>` : '')
      + (filed ? `<span class="filed">Filed <a href="/t/${encodeURIComponent(filed.id)}">${escapeHtml(filed.id)}</a></span>` : '')
      + `<details class="more"><summary>More</summary>`
      + (s.why ? `<p class="why"><strong>Why:</strong> ${escapeHtml(s.why)}</p>` : '')
      + (s.description ? `<p class="suggestion-description">${escapeHtml(s.description)}</p>` : '')
      + `</details></li>`;
  }).join('');
}

/** A GitHub repository's `owner/name`, the store's own shape; anything else links no file. */
const GITHUB_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/**
 * A suggested file's address on GitHub, at `main` (SP-305), or null when
 * `repo` is not an `owner/name` or `path` is not a plain relative path (the
 * server checks it too: no `..`, no leading `/`, no scheme or `:`).
 */
export function suggestionFileHref(repo, path) {
  if (typeof repo !== 'string' || !GITHUB_REPO.test(repo) || typeof path !== 'string' || !path) return null;
  if (path.startsWith('/') || /[\u0000-\u001f\u007f\\:]/.test(path)) return null;
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '..')) return null;
  return `https://github.com/${repo}/blob/main/${parts.map(encodeURIComponent).join('/')}`;
}

/**
 * What a suggestion's About box holds (SP-304): its title as the heading,
 * Why It Matters and Description, then (SP-305) About This Task, Related
 * Tickets (each a link to its ticket, with its name), Topics and Tags as
 * chips, and Links: a file opens on the project's GitHub repository
 * (`repo`) at main, a ticket opens its page. Each only when the suggestion
 * has it; a file with no repository to link it to is named, unlinked.
 * Every word is escaped: a suggestion is text, never markup.
 */
export function renderSuggestionInfo(suggestion, { repo = null } = {}) {
  const s = suggestion ?? {};
  const list = (v) => (Array.isArray(v) ? v : []);
  const section = (heading, text) => (text
    ? `<h3>${heading}</h3><p>${escapeHtml(text)}</p>`
    : '');
  const ticketLink = (id, label) => `<a href="/t/${encodeURIComponent(id)}">${escapeHtml(label)}</a>`;
  const related = list(s.related).filter((r) => typeof r?.id === 'string' && r.id)
    .map((r) => `<li>${ticketLink(r.id, r.id)}${r.name ? ` ${escapeHtml(r.name)}` : ''}</li>`).join('');
  const chips = (heading, cls, names) => {
    const shown = list(names).filter((n) => typeof n === 'string' && n);
    return shown.length ? `<h3>${heading}</h3><p class="chips">${shown.map((n) => `<span class="${cls}">${escapeHtml(n)}</span>`).join('')}</p>` : '';
  };
  const links = list(s.links).map((l) => {
    if (typeof l?.ticket === 'string' && l.ticket) return `<li>${ticketLink(l.ticket, l.label || l.ticket)}</li>`;
    if (typeof l?.path !== 'string' || !l.path) return '';
    const href = suggestionFileHref(repo, l.path);
    const label = escapeHtml(l.label || l.path);
    const where = l.label && l.label !== l.path ? ` <code>${escapeHtml(l.path)}</code>` : '';
    return href
      ? `<li><a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>${where}</li>`
      : `<li>${label}${where}</li>`;
  }).join('');
  const body = section('Why It Matters', s.why) + section('Description', s.description)
    + section('About This Task', s.about)
    + (related ? `<h3>Related Tickets</h3><ul class="related">${related}</ul>` : '')
    + chips('Topics', 'tag topic', s.topics)
    + chips('Tags', 'tag', s.tags)
    + (links ? `<h3>Links</h3><ul class="links">${links}</ul>` : '');
  return `<h2 id="suggestion-info-title">${escapeHtml(s.title ?? '')}</h2>`
    + (body || '<p class="quiet">This suggestion came with nothing more to say.</p>');
}

// ── Related Tasks (SP-778), with the nearest-to-launch order (SP-721) for when there is nothing to relate to ──

/** The statuses of an open task, nearest to launch first. Live is not open. */
export const LAUNCH_ORDER = Object.freeze(['Ready to launch', 'In review', 'Rework', 'Building', 'Queued', 'Needs your input', 'Requested']);

/** How many tasks the Add Task box's right column lists. */
export const CLOSEST_MOST = 7;

/** A board answer's tickets as one list, each with its column's status. */
export function boardTasks(board) {
  return (board?.columns ?? []).flatMap((c) => c.tickets.map((t) => ({ ...t, status: c.status })));
}

/**
 * The open tasks nearest to going live: by status (LAUNCH_ORDER), and inside
 * one status the most recently updated first. `project` keeps one project's.
 */
export function closestToLaunching(tasks, { project = null, most = CLOSEST_MOST } = {}) {
  const rank = (t) => LAUNCH_ORDER.indexOf(t.status);
  return tasks
    .filter((t) => rank(t) !== -1 && (project == null || t.project === project))
    .sort((a, b) => rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, most);
}

/** The one quiet line above the list while there is nothing to relate to yet. */
export const NEAREST_LINE = 'Nearest to launch, until you describe the task.';

/** The right column's list; `named` adds each task's project (All Projects), `quiet` one quiet line above it. Every word is escaped. */
export function renderClosest(tasks, { named = false, quiet = null } = {}) {
  const line = quiet ? `<p class="quiet">${escapeHtml(quiet)}</p>` : '';
  if (!tasks.length) return `${line}<p>No open tasks.</p>`;
  return `${line}<ol>${tasks.map((t) => `<li><a href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.id)}</a> <span class="name">${escapeHtml(t.name)}</span> `
    + `<span class="where">${named ? `${escapeHtml(t.projectName ?? t.project ?? '')} · ` : ''}${escapeHtml(t.status)}</span></li>`).join('')}</ol>`;
}

/** The related tasks the server ranked: each row's id, name, project (when `named`), status and its one reason. Every word is escaped. */
export function renderRelated(rows, { named = false, project = null } = {}) {
  if (!rows.length) return '<p>No related tasks.</p>';
  return `<ol>${rows.map((r) => `<li><a href="/t/${encodeURIComponent(r.id)}">${escapeHtml(r.id)}</a> <span class="name">${escapeHtml(r.name)}</span> `
    + `<span class="where">${named || (project && r.project !== project) ? `${escapeHtml(r.projectName ?? r.project ?? '')} · ` : ''}${escapeHtml(capital(r.status))}</span> `
    + `<span class="reason">${escapeHtml(r.reason)}</span></li>`).join('')}</ol>`;
}

// ── The message strip (UI_DOCTRINE section 7, SP-323) ──────────────────────
// What a button reports (Saving…, Saved, Not saved: …) appears once, in one
// strip between the header and the page, one message at a time. app.mjs's
// showMessage puts it there; these draw what it shows.

/**
 * The project picked in the Add Task box, kept only for the address it was
 * made on (SP-748). The page's redraws on that address keep the pick; the route
 * forgets it the moment the address changes, so coming back later starts on
 * the page's own project.
 */
let boxPickState = { project: null, page: null, address: null };
const boxAddressNow = () => globalThis.location?.pathname ?? null;

/** Remember a pick made on `page` (the project shown, or null for All Projects) at the current address. */
export function setBoxPick(project, page) {
  boxPickState = { project, page, address: boxAddressNow() };
}

/** Drop the pick (filing clears it). */
export function clearBoxPick() {
  boxPickState = { project: null, page: null, address: null };
}

/** The picked slug when it was made on this page at this address, else null. */
export function boxPickFor(page) {
  return boxPickState.page === page && boxPickState.address === boxAddressNow() ? boxPickState.project : null;
}

/** Called by the route on every draw: drops the pick once the address is not the one it was made on. */
export function forgetBoxPick() {
  if (boxPickState.address !== null && boxPickState.address !== boxAddressNow()) clearBoxPick();
}
