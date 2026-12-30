/**
 * The Tasks page (page-tasks.mjs): the project and topic pickers, the type
 * filters, the search, the list's cells and its sorting.
 *
 * Split out of render.mjs (SP-364), which re-exports it, so every importer
 * still names render.mjs. Its rule holds here too: every character of
 * ticket text is escaped before it is drawn.
 */
import { escapeHtml, capital, option, byText, lastIfMissing } from './render-common.mjs';
import { renderTilePicture, renderTilePopup, renderHangupDot, hangupOf, hangupSpoken, consoleFeature, featureColourIndex, consoleWaiting } from './render-console.mjs';

/**
 * The words every filter bar's project picker offers for "every project"
 * (SP-403): spelled here once, Title Case (UI_DOCTRINE), so no page can
 * spell it its own way.
 */
export const ALL_PROJECTS_CHOICE = 'All Projects';

/**
 * The one project picker every filter bar draws (SP-403): List, Lanes,
 * Console, Topics, API Usage and Reporting. "Project: " and a dropdown of
 * every project by name, `current` (a slug) selected. Each option's value is
 * its slug, which the page opens on a change. Names are typed by people, so
 * every one is escaped. With `all` (a page that can show every project),
 * ALL_PROJECTS_CHOICE comes first, its value empty, chosen when `current` is none
 * of the projects.
 */
export function renderProjectPicker(projects, current, { all = false } = {}) {
  const counted = (p) => Number.isFinite(p.open);
  const withCount = (name, p) => (counted(p) ? `${name} (${p.open})` : name);
  const options = projects.map((p) => `<option value="${escapeHtml(p.slug)}"${p.slug === current ? ' selected' : ''}>${escapeHtml(withCount(p.name, p))}</option>`);
  const total = projects.length > 0 && projects.every(counted) ? projects.reduce((n, p) => n + p.open, 0) : null;
  if (all) options.unshift(`<option value=""${projects.some((p) => p.slug === current) ? '' : ' selected'}>${total === null ? ALL_PROJECTS_CHOICE : `${ALL_PROJECTS_CHOICE} (${total})`}</option>`);
  return `<label class="project-picker">Project: <select name="project">${options.join('')}</select></label>`;
}

/**
 * A filter bar's controls in the one order every bar uses (SP-403): the
 * project picker first, then the page's other pickers (Topic, Type, Started
 * By, How It Ended), then the search, then
 * anything the page keeps after them (the Console's Features key). `lead` goes
 * before all of them: the List's Check All (SP-854). Each part
 * is already-drawn HTML (the Pipeline Status pod is in the title row, SP-650); a part a page does not have is left out.
 */
export function renderFilterBar({ project = '', pickers = [], search = '', after = '', lead = '' } = {}) {
  return [lead, project, ...[].concat(pickers), search, after].filter(Boolean).join('');
}

/**
 * The Topic picker on the Tasks page's toolbar, beside the project picker:
 * "Topic: " and a dropdown of "Any" then `topics` (the board's, `{ id, name }`,
 * already alphabetical), each by its id. It changes nothing on the board:
 * the topic chosen goes into the search as its Topic filter. In All
 * Projects each topic also carries its `project` and `projectName`: it is
 * shown as "Docs (Spirality)", and holds its project's slug, which the
 * search takes as its Project filter, a topic belonging to one project.
 * Names are typed by people, so every one is escaped.
 */
export function renderTopicPicker(topics = [], chosen = '') {
  const on = (t) => chosen !== '' && String(t.id) === String(chosen);
  const options = topics.map((t) => (t.project == null
    ? option(String(t.id), t.name, on(t))
    : `<option value="${escapeHtml(String(t.id))}" data-project="${escapeHtml(t.project)}"${on(t) ? ' selected' : ''}>${escapeHtml(`${t.name} (${t.projectName})`)}</option>`));
  const any = chosen === '' || !topics.some(on);
  return `<label class="topic-picker">Topic: <select name="topic">${option('', 'Any', any)}${options.join('')}</select></label>`;
}

/**
 * SP-345: the Tasks page's class filters, one picker each for Type, Started
 * By and How It Ended, from the board's `classes` (each `{ key, label,
 * options }`). "Any" first, then "None" (a ticket not given one yet), then
 * the choices; `chosen` holds each picker's value ('' for Any).
 */
export function renderClassFilters(classes = [], chosen = {}) {
  if (!Array.isArray(classes) || !classes.length) return '';
  const picker = (f) => {
    const on = chosen[f.key] ?? '';
    const choices = [option('', 'Any', on === ''), option(NO_CLASS, 'None', on === NO_CLASS),
      ...(f.options ?? []).map((o) => option(o.value, o.label, on === o.value))].join('');
    const short = SHORT_CLASS_LABELS[f.key];
    // A shortened label keeps its full words on hover and for a screen reader (SP-769, Alphire UX 8.10).
    return short
      ? `<label title="${escapeHtml(f.label)}">${escapeHtml(short)}: <select name="${escapeHtml(f.key)}" aria-label="${escapeHtml(f.label)}">${choices}</select></label>`
      : `<label>${escapeHtml(f.label)}: <select name="${escapeHtml(f.key)}">${choices}</select></label>`;
  };
  return `<div class="class-filters" role="group" aria-label="Filter by Type, Started By and How It Ended">${classes.map(picker).join('')}</div>`;
}

/** The shorter words the filter bar shows for a class filter, so the bar stays one row (SP-769). */
const SHORT_CLASS_LABELS = Object.freeze({ startedBy: 'Started', outcome: 'Ended' });

/** SP-804: the Tasks page's Show picker values: Any (''), the open tasks, the completed ones. */
export const SHOW_VALUES = Object.freeze(['open', 'completed']);

/**
 * SP-804: the Show value an address's `show` names for this page: 'open' or
 * 'completed', or '' (Any) for anything else. Completed is offered on a single
 * project's List only (`completedOffered`), so it reads as Any elsewhere.
 */
export function readShow(value, { completedOffered = false } = {}) {
  if (value === 'open') return 'open';
  return value === 'completed' && completedOffered ? 'completed' : '';
}

/** SP-804: the Show picker, beside the class filters: Any, Open, and Completed where offered. */
export function renderShowFilter(chosen = '', { completedOffered = false } = {}) {
  const choices = [option('', 'Any', chosen === ''), option('open', 'Open', chosen === 'open'),
    ...(completedOffered ? [option('completed', 'Completed', chosen === 'completed')] : [])].join('');
  return `<label class="show-picker">Show: <select name="show">${choices}</select></label>`;
}

/**
 * SP-804: the board's columns narrowed by Show. Open leaves out Live;
 * Completed keeps only Live, with just the tickets the board marked
 * `finished`; Any changes nothing.
 */
export function filterByShow(columns = [], show = '') {
  if (show === 'open') return columns.filter((c) => c.status !== 'Live');
  if (show === 'completed') return columns.filter((c) => c.status === 'Live').map((c) => ({ ...c, tickets: c.tickets.filter((t) => t.finished === true) }));
  return columns;
}

/** The class filters' value for "a ticket with none yet". */
export const NO_CLASS = 'none';

/**
 * SP-737: the filter choices a page kept in the browser (`kept`, key -> value,
 * and `topic`), cleaned against what the board offers now: a Type, Started By
 * or How It Ended choice is kept only when it is Any-or-None or one of that
 * filter's `classes` options, and a topic only when it is among `topics`.
 * Anything else falls back to Any and is left out. Returns
 * `{ picks, topic }`, `picks` holding only the class choices that were set.
 */
export function validPicks(kept, classes = [], topics = []) {
  const picks = {};
  for (const f of Array.isArray(classes) ? classes : []) {
    const v = kept?.[f.key];
    if (typeof v === 'string' && v && (v === NO_CLASS || (f.options ?? []).some((o) => o.value === v))) picks[f.key] = v;
  }
  const t = kept?.topic;
  const topic = typeof t === 'string' && (topics ?? []).some((x) => String(x.id) === t) ? t : '';
  return { picks, topic };
}

/**
 * SP-345: the board's columns with only the tickets every chosen class
 * filter lets through (`chosen`: key -> value, '' or absent for Any,
 * NO_CLASS for none). Every column stays, so a stage with none left shows
 * its empty line; nothing here changes `columns`.
 */
export function filterByClass(columns = [], chosen = {}) {
  const on = Object.entries(chosen ?? {}).filter(([, v]) => v);
  if (!on.length) return columns;
  const passes = (t) => on.every(([key, v]) => (v === NO_CLASS ? t[key] == null : t[key] === v));
  return columns.map((c) => ({ ...c, tickets: c.tickets.filter(passes) }));
}

/** Characters with a meaning in a regular expression, so a search term is matched as typed. */
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/**
 * A search term as a pattern: the whole term as one phrase, as typed,
 * ignoring upper and lower case. Null for an empty term. The server's search
 * (tracker/pageData.mjs searchTickets) and the bolding below both use it, so
 * what is found and what is bolded cannot differ.
 */
export function searchPattern(term, flags = '') {
  const text = String(term ?? '').trim();
  if (!text) return null;
  return new RegExp(text.replace(REGEXP_SPECIAL, '\\$&'), `iu${flags}`);
}

/**
 * Text with every occurrence of `term` in bold, safe for the page. The raw
 * text is split at each match first, each piece escaped, and only then the
 * `<b>` added, so a ticket's own text can never inject markup, and a term
 * that happens to spell part of an escape (`amp`) never breaks one.
 */
export function boldMatches(text, term) {
  const raw = String(text ?? '');
  const pattern = searchPattern(term, 'g');
  if (!pattern) return escapeHtml(raw);
  let out = '';
  let at = 0;
  for (const m of raw.matchAll(pattern)) {
    out += `${escapeHtml(raw.slice(at, m.index))}<b>${escapeHtml(m[0])}</b>`;
    at = m.index + m[0].length;
  }
  return out + escapeHtml(raw.slice(at));
}

/** Where an excerpt was found, in the words the results page says it. */
const PLACE_WORDS = Object.freeze({
  description: 'in the description',
  discussion: 'in the discussion',
  development: 'in the development',
});

/** The filters chosen in the server's answer, as the page says them: "Status: Queued". */
export function activeFilters(filters = []) {
  return filters.filter((f) => f.value != null)
    .map((f) => `${f.label}: ${f.options.find((o) => o.value === f.value)?.label ?? f.value}`);
}

/**
 * The search results page's filter row, from the server's answer: one
 * picker for each filter, its choices as the server lists them, "Any"
 * first, the chosen value selected. The Topic filter offers the chosen
 * project's topics, so while Project is "Any" it is greyed out, "Any"
 * alone, with the hint "Pick a project first".
 */
export function renderSearchFilters(filters = [], { tickets = null } = {}) {
  const noProject = filters.find((f) => f.key === 'project')?.value == null;
  const picker = (f) => {
    const idle = f.key === 'topic' && noProject;
    const choices = idle ? '' : f.options.map((o) => option(o.value, o.label, o.value === f.value)).join('');
    return `
    <label>${escapeHtml(f.label)}
      <select name="${escapeHtml(f.key)}"${idle ? ' disabled title="Pick a project first"' : ''}>${option('', 'Any', idle || f.value == null)}${choices}</select>${idle ? '<span class="quiet hint">Pick a project first</span>' : ''}
    </label>${f.key === 'project' && tickets ? renderTicketLookup(tickets) : ''}`;
  };
  return `<div class="search-filters">${filters.map(picker).join('')}</div>`;
}

/**
 * The Search page's "Ticket number" field (SP-192), drawn beside the
 * Project filter: a plain text box whose browser list offers each of
 * `tickets` (the server's `{ id, name }`, already narrowed to the chosen
 * project and to the projects the reader may see) as "<id> · <title>",
 * the last of them shown greyed in the empty box as an example.
 * Its own small form, so Enter in it is a lookup, never a search.
 */
export function renderTicketLookup(tickets = []) {
  const example = tickets.length ? ` placeholder="${escapeHtml(tickets[tickets.length - 1].id)}"` : '';
  const offered = tickets.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(`${t.id} · ${t.name}`)}</option>`).join('');
  return `
    <form class="ticket-lookup">
      <label>Ticket Number
        <input type="text" name="ticket" list="ticket-numbers" autocomplete="off" spellcheck="false"${example} size="9">
      </label>
      <datalist id="ticket-numbers">${offered}</datalist>
    </form>`;
}

/**
 * What the "Ticket number" field does with `typed` (SP-192): the ticket
 * page's address when it names one of `tickets` (ignoring case and spaces,
 * so "sp-12" finds SP-12), otherwise one plain line saying there is no such
 * ticket in `projectName`, or in any project when none is chosen. Nothing
 * typed is neither. Answers `{ href }`, `{ note }` or null.
 */
export function lookupTicket(typed, tickets = [], projectName = null) {
  const wanted = String(typed ?? '').replace(/\s+/g, '').toUpperCase();
  if (!wanted) return null;
  const hit = tickets.find((t) => String(t.id).toUpperCase() === wanted);
  if (hit) return { href: `/t/${encodeURIComponent(hit.id)}` };
  return { note: `No ticket ${wanted} in ${projectName ?? 'any project'}` };
}

/**
 * The search results page's list, from the server's answer
 * (`{ query, filters, results }`): one plain line for an empty search or
 * one with no matches, naming the filters chosen; otherwise each ticket
 * with its id, its title as a link to its page, its project and status,
 * and its excerpt with the place it was found, the term bold in title and
 * excerpt.
 */
export function renderSearchResults({ query, filters = [], results = [] }) {
  const term = String(query ?? '').trim();
  if (!term) return '<p class="quiet search-note">Type a word to search every task.</p>';
  if (!results.length) {
    const active = activeFilters(filters);
    return `<p class="quiet search-note">No tickets match ${escapeHtml(term)}${active.length ? ` with ${escapeHtml(active.join(', '))}` : ''}</p>`;
  }
  const item = (r) => `
    <li>
      <p class="result-head"><a class="result-id" href="/t/${encodeURIComponent(r.id)}">${escapeHtml(r.id)}</a> <a href="/t/${encodeURIComponent(r.id)}">${boldMatches(r.name, term)}</a></p>
      <p class="quiet">${escapeHtml(r.projectName)} · ${escapeHtml(r.status)}</p>
      ${r.excerpt ? `<p class="excerpt">${boldMatches(r.excerpt, term)} <span class="quiet">${escapeHtml(PLACE_WORDS[r.place] ?? '')}</span></p>` : ''}
    </li>`;
  return `<ol class="search-results">${results.map(item).join('')}</ol>`;
}

// ── Set up a project (SP-127) ────────────────────────────────────────────────
//
// The page that walks a project's setup: the answers form, the steps the
// wizard (scripts/onboard/onboard.mjs) recorded in its state file, and at
// every stop the exact command for Dane to paste into a Terminal on the
// Mini. The page never runs anything; the server only reads the wizard's
// files and writes the answers file (tracker/setup.mjs). Nothing about any
// one project is written here: every name, step, command and default comes
// from the server's answer.

/**
 * SP-174: the Tasks tables' sortable headings. The priorities in order of
 * importance, the same order `PRIORITY_RANK` in lib/loopStatuses.js gives
 * (a test holds the two together; the page cannot load that file).
 */
export const PRIORITY_ORDER = Object.freeze(['urgent', 'high', 'normal', 'low']);

/**
 * The List's hung-up mark (SP-817): under the Ticket number, the same red dot
 * the Console and Lanes draw, as a focusable mark that says why on hover or
 * focus (the page's one shared popup) and to a screen reader. '' for a ticket
 * that is not hung up. A green one (SP-884) is a button that opens its dialog.
 */
export function renderListHangup(t, projectName = '') {
  const hung = hangupOf(t);
  if (!hung) return '';
  const spoken = hangupSpoken(t);
  const label = spoken.charAt(0).toUpperCase() + spoken.slice(1);
  const inside = `${renderHangupDot(t, projectName)}<span class="tile-popup-text" hidden>${renderTilePopup(t)}</span>`;
  if (hung.handRun) return `<button type="button" class="hangup-mark hangup-open" aria-haspopup="dialog" aria-label="${escapeHtml(`${label}. Show the prompt`)}">${inside}</button>`;
  return `<span class="hangup-mark" tabindex="0" role="img" aria-label="${escapeHtml(label)}">${inside}</span>`;
}

/**
 * SP-208: a List view row's Priority cell, a dropdown that saves on change
 * (app.mjs wireListPriorities). The same choices and rule as the Change
 * panel's picker: Urgent, High, Normal, Low, the ticket's own selected; a
 * ticket with none shows "None", and once one is picked "None" is no longer
 * offered. Its result goes to the message strip.
 */
export function renderListPriority({ id, priority }) {
  const options = [
    ...(priority == null ? [option('', 'None', true)] : []),
    ...PRIORITY_ORDER.map((p) => option(p, capital(p), p === priority)),
  ].join('');
  return `<select class="list-priority" data-priority-of="${escapeHtml(id)}" aria-label="Priority of ${escapeHtml(id)}">${options}</select>`;
}

/**
 * SP-244: a List view row's Assigned To cell, a dropdown that saves on change
 * (app.mjs wireListPickers). The same choices and rule as the Change panel's
 * picker: the project's operator, the current assignee marked "(now)" when
 * it is someone else, and Nobody. `operator` is the board's `{ id, name }`,
 * or null. Its result goes to the message strip.
 */
export function renderListAssignee({ id, assignee, assigneeId }, operator) {
  const options = [
    ...(operator ? [option(String(operator.id), operator.name, assigneeId === operator.id)] : []),
    ...(assigneeId != null && assigneeId !== operator?.id ? [option(String(assigneeId), `${assignee ?? `actor ${assigneeId}`} (now)`, true)] : []),
    option('', 'Nobody', assigneeId == null),
  ].join('');
  return `<select class="list-assignee" data-assignee-of="${escapeHtml(id)}" aria-label="Assignee of ${escapeHtml(id)}">${options}</select>`;
}

/**
 * SP-246: every tag used on a board's tickets, each once, alphabetical
 * (case aside), for the List view's Add Tag dropdowns, with the project's
 * saved tags (the board's `tags`, SP-309) among them, so a tag made on the
 * Topics page is offered before any task carries it. `board` is the
 * server's board answer; anything unreadable in it is skipped.
 */
export function projectTags(board) {
  const seen = new Set();
  for (const tag of Array.isArray(board?.tags) ? board.tags : []) if (typeof tag === 'string' && tag) seen.add(tag);
  for (const c of Array.isArray(board?.columns) ? board.columns : []) {
    for (const t of Array.isArray(c?.tickets) ? c.tickets : []) {
      for (const tag of Array.isArray(t?.tags) ? t.tags : []) if (typeof tag === 'string' && tag) seen.add(tag);
    }
  }
  return [...seen].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * SP-246: a List view row's Tags cell (app.mjs wireListPickers). Each tag a
 * chip with a × that removes it; then an Add Tag dropdown of the project's
 * other tags (`known`, from projectTags), never one the ticket already has,
 * with New Tag… last, which opens the hidden text box beside it (Enter adds,
 * Escape cancels). Its result goes to the message strip.
 */
export function renderListTags({ id, tags = [] }, known = []) {
  const own = Array.isArray(tags) ? tags : [];
  const chips = own.map((tag) => `<span class="tag">${escapeHtml(tag)}<button type="button" class="remove-tag" data-untag-of="${escapeHtml(id)}" data-tag="${escapeHtml(tag)}" title="Remove ${escapeHtml(tag)}" aria-label="Remove tag ${escapeHtml(tag)} from ${escapeHtml(id)}">×</button></span>`).join('');
  const options = [
    option('', 'Add Tag', true),
    ...known.filter((tag) => !own.includes(tag)).map((tag) => option(tag, tag, false)),
    '<option value="" data-new-tag>New Tag…</option>',
  ].join('');
  return `${chips}<select class="list-tags" data-tags-of="${escapeHtml(id)}" aria-label="Add a tag to ${escapeHtml(id)}">${options}</select><input type="text" class="new-tag" data-new-tag-of="${escapeHtml(id)}" aria-label="New tag for ${escapeHtml(id)}: type it and press Enter" placeholder="docs" hidden>`;
}

/**
 * SP-247: a List view row's Topics cell (app.mjs wireListPickers). Each of
 * the ticket's topics a chip with a × that removes it (a quiet dash when it
 * has none); then an Add Topic dropdown of the project's other topics
 * (`known`, the board's `topics`, each `{ id, name }`), never one the ticket
 * already has. A project with no topics says where they are made. A save
 * reports in the message strip.
 */
export function renderListTopics({ id, topics = [] }, known = []) {
  const own = Array.isArray(topics) ? topics.filter((t) => t && Number.isInteger(t.id)) : [];
  const all = Array.isArray(known) ? known.filter((t) => t && Number.isInteger(t.id)) : [];
  const ownIds = new Set(own.map((t) => t.id));
  const chips = own.length
    ? own.map((t) => `<span class="tag topic">${escapeHtml(t.name)}<button type="button" class="remove-tag" data-untopic-of="${escapeHtml(id)}" data-topic="${t.id}" title="Remove ${escapeHtml(t.name)}" aria-label="Remove topic ${escapeHtml(t.name)} from ${escapeHtml(id)}">×</button></span>`).join('')
    : '<span class="quiet">–</span>';
  const options = [
    option('', 'Add Topic', true),
    ...all.filter((t) => !ownIds.has(t.id)).map((t) => option(String(t.id), t.name, false)),
    ...(all.length ? [] : ['<option value="" disabled>No topics yet: make one on the Topics page</option>']),
  ].join('');
  return `${chips}<select class="list-topics" data-topics-of="${escapeHtml(id)}" aria-label="Add a topic to ${escapeHtml(id)}">${options}</select>`;
}

/** The columns a stage's table sorts on, in the order they are drawn, with the class each cell wears. */
export const SORT_COLUMNS = Object.freeze([
  { key: 'id', label: 'Ticket #' },
  { key: 'name', label: 'Ticket' },
  { key: 'priority', label: 'Priority' },
  { key: 'tags', label: 'Tags' },
  { key: 'topics', label: 'Topics' },
  { key: 'assignee', label: 'Assigned To' },
  { key: 'when', label: 'Last Change' },
]);

/** All Projects only (SP-429): the List's Project column, drawn after Ticket by renderSortHeadings' `project`. */
export const PROJECT_COLUMN = Object.freeze({ key: 'project', label: 'Project' });

const rankOf = (p) => {
  const i = PRIORITY_ORDER.indexOf(String(p ?? '').toLowerCase());
  return i === -1 ? null : i;
};
/** SP-193: the number after a ticket id's prefix (`SP-12` gives 12), or null when it has none. */
const numberOf = (id) => {
  const m = /(\d+)\s*$/.exec(String(id ?? ''));
  return m ? Number(m[1]) : null;
};
const COMPARE = {
  id: (a, b) => lastIfMissing((x, y) => x - y)(numberOf(a.id), numberOf(b.id)) || byText(String(a.id ?? ''), String(b.id ?? '')),
  name: (a, b) => byText(String(a.name ?? ''), String(b.name ?? '')),
  project: (a, b) => lastIfMissing(byText)(a.projectName || null, b.projectName || null),
  priority: (a, b) => lastIfMissing((x, y) => x - y)(rankOf(a.priority), rankOf(b.priority)),
  tags: (a, b) => lastIfMissing(byText)(a.tags?.[0] ?? null, b.tags?.[0] ?? null),
  topics: (a, b) => lastIfMissing(byText)(a.topics?.[0]?.name ?? null, b.topics?.[0]?.name ?? null),
  assignee: (a, b) => lastIfMissing(byText)(a.assignee || null, b.assignee || null),
  when: (a, b) => {
    const x = Date.parse(a.updatedAt);
    const y = Date.parse(b.updatedAt);
    return lastIfMissing((p, q) => p - q)(Number.isNaN(x) ? null : x, Number.isNaN(y) ? null : y);
  },
};

/**
 * A stage's tickets sorted by `column` (a SORT_COLUMNS key), `ascending` or
 * `descending`; descending is ascending turned round, so "none" comes first
 * there. Ties keep the order `tickets` came in. No sort, or a column it does
 * not know, gives the tickets back in the order they came. Never changes
 * `tickets`.
 */
export function sortTickets(tickets, sort) {
  const compare = sort && COMPARE[sort.column];
  if (!compare) return tickets.slice();
  const flip = sort.direction === 'descending' ? -1 : 1;
  return tickets
    .map((t, i) => [t, i])
    .sort(([a, i], [b, j]) => flip * compare(a, b) || i - j)
    .map(([t]) => t);
}

/**
 * A stage's table heading row: each sortable heading a button (Tab reaches
 * it, Enter or Space sorts), the sorted one marked with `aria-sort` and an
 * arrow, ▲ ascending, ▼ descending; Actions a plain heading. The Project
 * heading is drawn only with `project` (All Projects, SP-429): one
 * project's table has no Project column. With `ticks` (the Tasks page's List,
 * SP-854) a narrow column for the checkboxes comes first, its heading plain
 * and read only by a screen reader.
 */
export function renderSortHeadings(sort, { project = false, ticks = false } = {}) {
  const heading = ({ key, label }) => {
    const on = sort?.column === key && (sort.direction === 'ascending' || sort.direction === 'descending');
    const arrow = on ? ` <span class="arrow" aria-hidden="true">${sort.direction === 'ascending' ? '▲' : '▼'}</span>` : '';
    return `<th class="${key}"${on ? ` aria-sort="${sort.direction}"` : ''}><button type="button" class="sort" data-sort="${key}">${escapeHtml(label)}${arrow}</button></th>`;
  };
  const columns = project ? SORT_COLUMNS.flatMap((c) => (c.key === 'name' ? [c, PROJECT_COLUMN] : [c])) : SORT_COLUMNS;
  return `<tr>${ticks ? '<th class="tick"><span class="hidden">Select</span></th>' : ''}${columns.map(heading).join('')}<th class="actions">Actions</th></tr>`;
}

// ── Ticking tickets on the List and changing them together (SP-854) ─────────

/** A List row's checkbox. Whether it is ticked is set after drawing (page-tasks.mjs syncTicks), so a row built late is never ticked by mistake. */
export const renderTick = ({ id }) => `<input type="checkbox" class="tick" data-bulk data-tick="${escapeHtml(id)}" aria-label="Select ${escapeHtml(id)}">`;

/** The left end of the List's filter bar: Check All, then how many are ticked (empty while none is). */
export const renderCheckAll = () => '<label class="check-all"><input type="checkbox" class="tick" data-bulk data-tick-all> Check All</label><span class="tick-count" role="status"></span>';

/** What an edit field says while it changes nothing. */
const LEAVE = '—';
/** Assigned To's value for Nobody: '' already means "leave unchanged". */
export const BULK_NOBODY = 'nobody';
/** The fields the edit bar can set, in the order they are drawn. */
export const BULK_FIELDS = Object.freeze(['topic', 'type', 'priority', 'assignee']);

/**
 * What the ticked tickets can be given: Type (from the board's `classes`) and
 * Priority always; Topic and Assigned To belong to one project, so only while
 * every ticked ticket is in the same one (`projectOf(slug)` gives its topics
 * and operator). Each field is `{ options: [{ value, label }], why }`; `why`
 * says why a field is off, '' when it is on.
 */
export function bulkChoices(tickets = [], { classes = [], projectOf = () => null } = {}) {
  const slugs = new Set(tickets.map((t) => t.project ?? null));
  const one = slugs.size === 1 ? projectOf([...slugs][0]) : null;
  const mixed = slugs.size > 1 ? 'The checked tickets are in more than one project.' : '';
  const topics = (one?.topics ?? []).map((t) => ({ value: String(t.id), label: t.name }));
  return {
    topic: { options: topics, why: mixed || (topics.length ? '' : 'This project has no topics yet.') },
    type: { options: (classes.find((c) => c.key === 'type')?.options ?? []).map((o) => ({ value: o.value, label: o.label })), why: '' },
    priority: { options: PRIORITY_ORDER.map((p) => ({ value: p, label: capital(p) })), why: '' },
    assignee: { options: mixed ? [] : [...(one?.operator ? [{ value: String(one.operator.id), label: one.operator.name }] : []), { value: BULK_NOBODY, label: 'Nobody' }], why: mixed },
  };
}

/** The draft with only what `choices` still offers: a topic of another project is let go. */
export function keptDraft(draft = {}, choices = {}) {
  return Object.fromEntries(BULK_FIELDS
    .filter((f) => draft[f] && !choices[f]?.why && choices[f]?.options.some((o) => o.value === draft[f]))
    .map((f) => [f, draft[f]]));
}

/** One edit field's options: "—" (leave unchanged) first, then its choices, `value` chosen. */
export const renderBulkOptions = (field, value = '') => [option('', LEAVE, !value), ...field.options.map((o) => option(o.value, o.label, o.value === value))].join('');

/**
 * The edit bar's own controls, drawn in the filter bar and shown in the room
 * of the filters while a ticket is ticked: the four fields (their choices are
 * filled in as tickets are ticked), and Edit All and Cancel at the right.
 */
export function renderBulkFields() {
  const field = (key, label, full = label) => `<label class="bulk-field"${full === label ? '' : ` title="${full}"`}>${label}: <select data-bulk data-bulk-field="${key}" aria-label="Set ${full}">${option('', LEAVE, true)}</select></label>`;
  return `${field('topic', 'Topic')}${field('type', 'Type')}${field('priority', 'Priority')}${field('assignee', 'Assigned', 'Assigned To')}`;
}
export const renderBulkButtons = () => '<span class="bulk-buttons"><button type="button" class="btn btn-save btn-sm" data-bulk data-bulk-save disabled>Edit All</button><button type="button" class="btn btn-sm" data-bulk data-bulk-cancel>Cancel</button></span>';

/**
 * Check All's state: 'all' when every ticket in the open stages (`openIds`)
 * is ticked, 'some' when any ticket is, 'none' otherwise.
 */
export function checkAllState(openIds, ticked) {
  if (openIds.length && openIds.every((id) => ticked.has(id))) return 'all';
  return ticked.size ? 'some' : 'none';
}

/** What Edit All sends for one ticket: only the fields set, a topic added to the ones it has. */
export function bulkBody(t, draft = {}) {
  const body = {};
  if (draft.topic) body.topics = [...new Set([...(t.topics ?? []).map((x) => x.id), Number(draft.topic)])];
  if (draft.type) body.type = draft.type;
  if (draft.priority) body.priority = draft.priority;
  if (draft.assignee) body.assignee = draft.assignee === BULK_NOBODY ? null : Number(draft.assignee);
  return body;
}

/** "SP-1", "SP-1 and SP-2", "SP-1, SP-2 and SP-3". */
const listed = (ids) => (ids.length < 2 ? ids.join('') : `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`);

/**
 * What Edit All says when it is done: how many were changed, then every
 * ticket that was not, by name, with its reason (`refused`: `{ id, reason }`,
 * those with one reason together). An error whenever any was refused.
 */
export function bulkResult(changed, refused = []) {
  const done = `${changed === 0 ? 'No tickets were' : changed === 1 ? '1 ticket was' : `${changed} tickets were`} changed.`;
  if (!refused.length) return { kind: 'success', text: done };
  const byReason = new Map();
  for (const { id, reason } of refused) byReason.set(reason, [...(byReason.get(reason) ?? []), id]);
  const why = [...byReason].map(([reason, ids]) => `Not changed: ${listed(ids)}: ${reason}${/[.!?]$/.test(reason) ? '' : '.'}`);
  return { kind: 'error', text: [done, ...why].join(' ') };
}

/** What Waiting on You says when its filters hide every row (not the plain "Nothing is waiting on you."). */
export const WAITING_NO_MATCH = 'No tickets match these filters.';

/** A time as its Mountain-time day, "2026-12-20": the day the Last Change column shows, so a late-evening change lands on its own day. */
export const mountainDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

/** True when Waiting on You has a filter set (`chosen`: project, status, ticket, from, to; '' is not set). */
export const waitingFiltered = (chosen = {}) => ['project', 'status', 'ticket', 'from', 'to'].some((k) => chosen[k]);

/**
 * The rows of Waiting on You's lists that pass every filter chosen: project
 * (its slug), status (as stored), ticket text (in the name or the id, any
 * case), and a Last Change range of Mountain-time days, ends included, either
 * end optional. Nothing here changes `list`.
 */
export function filterWaiting(list = [], chosen = {}) {
  const text = String(chosen.ticket ?? '').trim().toLowerCase();
  return list.filter((t) => {
    if (chosen.project && t.project !== chosen.project) return false;
    if (chosen.status && t.status !== chosen.status) return false;
    if (text && !`${t.name ?? ''} ${t.id ?? ''}`.toLowerCase().includes(text)) return false;
    if (chosen.from || chosen.to) {
      const day = mountainDay(t.updatedAt);
      if (chosen.from && day < chosen.from) return false;
      if (chosen.to && day > chosen.to) return false;
    }
    return true;
  });
}

/**
 * The Waiting on You filters kept in the browser, checked against the rows now
 * on the page: a project or status no row has any more falls back to Any, a
 * date that is not a YYYY-MM-DD day to empty, anything that is not text to
 * empty. With no rows at all nothing is offered to check against, so the
 * choices are kept as they are. Always the five fields.
 */
export function validWaitingChoices(kept, rows = []) {
  const k = kept && typeof kept === 'object' ? kept : {};
  const text = (v) => (typeof v === 'string' ? v : '');
  const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v)) ? v : '');
  const any = rows.length === 0;
  return {
    project: text(k.project) && (any || rows.some((t) => t.project === k.project)) ? k.project : '',
    status: text(k.status) && (any || rows.some((t) => t.status === k.status)) ? k.status : '',
    ticket: text(k.ticket),
    from: day(k.from),
    to: day(k.to),
  };
}

/**
 * Waiting on You's filter bar (SP-658) over every row on the page (`rows`,
 * both tables): the shared project picker with its "All Projects" first, a
 * Status dropdown of the statuses present (`statusLabel` names each), the
 * Ticket text box and the Start Date and End Date of Last Change, in the one
 * order every bar uses. `chosen` holds what is set. Names are typed by
 * people, so every one is escaped.
 */
export function renderWaitingFilters(rows = [], chosen = {}, statusLabel = (s) => s) {
  const projects = [...new Map(rows.map((t) => [t.project, { slug: t.project, name: t.projectName }])).values()].sort((a, b) => byText(a.name, b.name));
  const statuses = [...new Set(rows.map((t) => t.status))].sort();
  const statusPicker = `<label class="status-picker">Status: <select name="status">${option('', 'Any', !chosen.status)}${statuses.map((s) => option(s, statusLabel(s), s === chosen.status)).join('')}</select></label>`;
  return `<form class="waiting-filters">${renderFilterBar({
    project: renderProjectPicker(projects, chosen.project ?? '', { all: true }),
    pickers: [
      statusPicker,
      `<label class="ticket-filter">Ticket: <input type="text" name="ticket" value="${escapeHtml(chosen.ticket ?? '')}" autocomplete="off"></label>`,
      `<label class="date-picker">Start Date: <input type="date" name="from" value="${escapeHtml(chosen.from ?? '')}"></label>`,
      `<label class="date-picker">End Date: <input type="date" name="to" value="${escapeHtml(chosen.to ?? '')}"></label>`,
    ],
  })}</form>`;
}

/** The line shown where a table would be when the filters hide every row, with the link that clears them. */
export const renderWaitingNoMatch = () => `<p class="quiet no-match">${WAITING_NO_MATCH} <a href="/" class="clear-filters">Clear Filters</a></p>`;

/**
 * The Lanes view's tile sizes in pixels, largest first: a cell draws its tiles
 * at the largest that lets all of them fit, and at the last one shows what
 * fits and a "+N" count for the rest.
 */
export const LANE_TILE_SIZES = Object.freeze([40, 32, 26, 22, 18, 15]);

/**
 * What a cell `width` by `height` pixels (tiles `gap` apart) draws for `n`
 * tiles: the largest size from LANE_TILE_SIZES whose grid holds all of them,
 * and how many are `shown`. Past the smallest size, one slot goes to the "+N"
 * count (`reserve` slots wide, 1 by default) and the rest of the tiles are shown.
 * `{ size, shown }`.
 */
export function laneFit(n, width, height, gap = 2, reserve = 1) {
  const holds = (size) => Math.max(0, Math.floor((width + gap) / (size + gap))) * Math.max(0, Math.floor((height + gap) / (size + gap)));
  for (const size of LANE_TILE_SIZES) if (holds(size) >= n) return { size, shown: n };
  const size = LANE_TILE_SIZES[LANE_TILE_SIZES.length - 1];
  return { size, shown: Math.max(0, Math.min(n, holds(size) - reserve)) };
}

/**
 * One Lanes tile as HTML: the Console's icon (logo or prefix letters), its
 * ring when the ticket waits on Dane and its feature colour, and nothing
 * else drawn; the Console's popup text rides hidden inside it for the page's
 * hover popup. `t` is a board ticket, `status` its column's stage.
 */
export function renderLaneTile(t, project, status) {
  const id = String(t?.id ?? '');
  const waiting = consoleWaiting({ waitingOnOperator: t?.waiting });
  const feature = consoleFeature(t);
  const full = { ...t, status, waitingOnOperator: waiting };
  const spoken = `${id}: ${t?.name ?? ''}. ${status}${feature ? `; feature ${feature}` : ''}${waiting ? '; waiting on you' : ''}${hangupOf(t) ? `; ${hangupSpoken(t)}${hangupOf(t).handRun ? '; press P for a prompt to copy' : ''}` : ''}.`;
  const classes = `tile lane-tile${feature ? ` feature feature-${featureColourIndex(feature)}` : ''}${waiting ? ' waiting' : ''}`;
  return `<a class="${classes}" href="/t/${encodeURIComponent(id)}"${hangupOf(t) ? (hangupOf(t).handRun ? ' data-hangup="hand-run"' : ' data-hangup') : ''} aria-label="${escapeHtml(spoken)}">`
    + `<span class="tile-popup-text" hidden>${renderTilePopup(full)}</span>`
    + `<span class="tile-picture">${renderTilePicture(t, project)}</span>${renderHangupDot(t, project?.name)}</a>`;
}

/**
 * The Lanes view (Tasks > Lanes) as HTML: the working stages across the top
 * (`head(column)` draws each heading, so the counts and colours are the
 * List's), then one lane per project holding at least one task in them
 * (`projects` is the picker's order, each `{ slug, name, prefix, logo }`),
 * each cell the lane's tasks in that stage as icon tiles. The page sizes the
 * tiles to their cell after drawing (laneFit). A project with none gets no
 * lane. Every piece of ticket and project text is escaped.
 */
export function renderLanes(columns, projects, head) {
  const lanes = projects.filter((p) => columns.some((c) => c.tickets.some((t) => t.project === p.slug)));
  const heads = columns.map((c) => `<div class="lane-stage" data-stage="${escapeHtml(c.status)}">${head(c)}</div>`).join('');
  const lane = (p) => {
    const logo = typeof p.logo === 'string' && /^https?:\/\//i.test(p.logo) ? `<img class="lane-logo" src="${escapeHtml(p.logo)}" alt="" referrerpolicy="no-referrer">` : '';
    const cells = columns.map((c) => {
      const mine = c.tickets.filter((t) => t.project === p.slug);
      return `<div class="lane-cell" data-count="${mine.length}">${mine.map((t) => renderLaneTile(t, p, c.status)).join('')}<span class="lane-more" hidden></span></div>`;
    }).join('');
    return `<div class="lane" data-project="${escapeHtml(p.slug)}"><div class="lane-name">${logo}<span>${escapeHtml(p.name)}</span></div>${cells}</div>`;
  };
  if (!lanes.length) return '<p class="quiet">No project has a task in these stages right now.</p>';
  return `<div class="lanes" data-stages="${columns.length}"><div class="lanes-head"><span class="lane-corner"></span>${heads}</div>${lanes.map(lane).join('')}</div>`;
}
