/**
 * The Tasks page (/tasks): a project's queue as a list or in lanes, its sortable headings and list pickers, the Search field and results (/search), and the copy buttons other pages share.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { noProjectsLine, hangupsHidden, boardTasks, canDelete, deleteQuestion, deleteRefusal, escapeHtml, MOVED_MESSAGE, renderProjectPicker, renderFilterBar, renderTopicPicker, stageLooks, renderSearchFilters, renderSearchResults, lookupTicket, renderSortHeadings, renderListPriority, renderListHangup, renderListAssignee, renderListTags, renderListTopics, projectTags, renderClassFilters, filterByClass, readShow, renderShowFilter, filterByShow, validPicks, sortTickets, nextSort, renderLanes, renderHangupStale, hangupOf, setLanesCheck, laneFit, LANE_TILE_SIZES, renderTick, renderCheckAll, renderBulkFields, renderBulkButtons, renderBulkOptions, BULK_FIELDS, bulkChoices, keptDraft, checkAllState, bulkBody, bulkResult } from './render.mjs';
import { showMessage, messageIs, keptFilters, keepFilters, api, setTitle, main, putTrail, savedProject, ALL_PROJECTS, VIEW_KEY, PROJECT_KEY, PROJECT_NAME_KEY, showProject, statusIcon, action, ICONS, actionButton, when, viewSwitch, savedViewSwitch, tasksHeader, SignedOut, drawSignIn, showError, wirePipeline, refreshPipeline, route, drawAgain, Refused } from './app.mjs';
import { field } from './page-projects.mjs';
import { drawConsole, wireTilePopups } from './page-console.mjs';
import { wireAddTask, wireSuggestSide, wireFiledPod } from './page-add-task.mjs';
import { askFirst, keepHeld } from './page-dialog.mjs';
import { wireFilterFit } from './page-filter-fit.mjs';

/**
 * "Tasks" in the header: the selected project, or All Projects when that
 * was picked last, in the view last used. With none selected, or one that
 * no longer exists, the first project.
 */
export async function drawTasks(view, opts = {}) {
  if (view === 'console') {
    history.replaceState(null, '', '/console');
    return drawConsole({ adding: opts.adding });
  }
  const { projects, yourProjectsOnly } = await api('GET', '/projects');
  if (!projects.length) {
    setTitle('Tasks · Tracker');
    main.innerHTML = `<h1>Tasks</h1><p class="quiet">${escapeHtml(noProjectsLine(yourProjectsOnly, 'there are no tasks to show'))}</p>`;
    putTrail([{ label: 'Tasks' }]);
    return;
  }
  if (savedProject() === ALL_PROJECTS) {
    history.replaceState(null, '', `/${view}`);
    return drawProject(null, view, opts);
  }
  const slug = projects.some((p) => p.slug === savedProject()) ? savedProject() : projects[0].slug;
  history.replaceState(null, '', `/${view}/${encodeURIComponent(slug)}`);
  await drawProject(slug, view, opts);
}

/**
 * SP-174: a click on a stage's table heading sorts that stage's rows by that
 * column, ascending first, the other way on a second click; each stage
 * sorts on its own. The rows already drawn are moved, not redrawn, so their
 * buttons keep working. `stages` are the drawn stages, each with its tickets
 * in the order the page drew them (the order a sort's ties keep). The sort
 * each table shows (null before any click) is kept in `sorted`, so the
 * minute's redraw puts it back (keepPlace); a reload or a fresh visit
 * shows the usual order.
 */
export const sorted = new WeakMap();
/** Each sortable table on the page, with its stage: what keepPlace reads and restores. */
export const sortableTables = (root = main) => [...root.querySelectorAll('[data-stage] table.sortable')]
  .map((table) => ({ table, stage: table.closest('[data-stage]').dataset.stage }));
/** `root` is where the tables to wire are: the page, or one folded stage as it opens (SP-405). */
function wireSortHeadings(stages, root = main) {
  const ticketsOf = new Map(stages.map((c) => [c.status, c.tickets]));
  for (const { table, stage } of sortableTables(root)) {
    const tickets = ticketsOf.get(stage);
    if (!tickets) continue;
    const apply = (sort) => {
      table.tHead.innerHTML = renderSortHeadings(sort, { project: table.classList.contains('with-project'), ticks: table.classList.contains('with-ticks') });
      const rows = new Map([...table.tBodies[0].rows].map((tr) => [tr.dataset.id, tr]));
      for (const t of sortTickets(tickets, sort)) {
        const tr = rows.get(t.id);
        if (tr) table.tBodies[0].append(tr);
      }
      sorted.set(table, { sort, apply });
    };
    sorted.set(table, { sort: null, apply });
    table.tHead.addEventListener('click', (e) => {
      const button = e.target.closest('button[data-sort]');
      if (!button) return;
      const sort = nextSort(sorted.get(table)?.sort ?? null, button.dataset.sort);
      apply(sort);
      table.tHead.querySelector(`button[data-sort="${sort.column}"]`).focus();
    });
  }
}

/**
 * One project, as a list or in lanes. Both draw the same object, the
 * server's board (pageData.mjs boardOf): the eight statuses in the
 * contract's order, each holding its tickets in `queue` order, so the two
 * views cannot disagree about what is where. Read-only: moves stay with the
 * door and the loops. Every stage folds by a click on its heading, or Enter
 * or Space on it (SP-196); `Live` starts folded, its count showing,
 * because it only grows, and every other stage starts open.
 *
 * The lanes are the working statuses across, one lane per project
 * (renderLanes); the list is every
 * status as a group of rows, with a ticket's priority, tags, assignee and
 * last change in their own columns, like ClickUp's List, and an Actions
 * column of icons. Each icon goes somewhere that already exists: the ticket,
 * the ticket's reply box, the ticket's pull request on GitHub. The one
 * exception is the bin, on a ticket nobody has started: it asks, then deletes.
 *
 * Each status wears the colour chosen for it on the Settings page: its
 * border, a light tint behind its heading, its heading text. The colours go
 * on as properties after drawing, never as markup (the page allows no inline
 * style), and a stage with none, or colours that cannot be read, looks as
 * it always did.
 *
 * Above the stages sits the Add Task box (wireAddTask), closed unless
 * `adding` asks for it open (a kept draft or a Suggest run does not). `filed` is the
 * id of the ticket the box just filed, named after the redraw in a pod
 * that fades (filedPod); `unchecked` and `notUploaded` are warnings, kept
 * as a lasting line under the toolbar. The question box
 * (the Add Task box's "Did you mean ...?") is drawn here, closed.
 *
 * In the List view each row's priority (SP-208) and assignee (SP-244) is a
 * dropdown that saves on change, and its tags (SP-246) gain a × each and an
 * Add Tag dropdown, and its topics (SP-247) the same with Add Topic
 * (wireListPickers); `said` is
 * `{ id, field, text, error }`, the note that save leaves beside that
 * ticket's dropdown after the redraw.
 */
/**
 * SP-345: the Tasks page's Type, Started By and How It Ended filters, key ->
 * value ('' for Any). Kept here so the minute's redraw and a save keep them,
 * across projects and all three views. SP-737: they are also kept in the
 * browser (FILTERS_KEY, with the Topic pick), so a reload brings them back:
 * the first draw after a load fills this record from what is kept, and later
 * draws check the picks held here (applyKeptFilters).
 */
export const pickedClass = {};

/** SP-737: where the Tasks views keep their filter choices in the browser. */
const FILTERS_KEY = 'tracker-task-filters';

/** SP-737: set once the kept choices have been read, so only the first draw after a load reads the browser's storage. */
let filtersRead = false;
/** SP-737: the Topic pick, held in memory so a redraw keeps it when storage is off. */
let pickedTopic = '';

/**
 * SP-737: fill `pickedClass` from the kept choices on the first draw after a
 * load; later draws only check the picks held in memory (a redraw must not
 * lose a pick that storage could not keep). Either way, drop any choice the
 * board no longer offers, and keep what is left.
 */
export function applyKeptFilters(classes, topics) {
  const source = filtersRead ? { ...pickedClass, topic: pickedTopic } : keptFilters(FILTERS_KEY);
  filtersRead = true;
  const checked = validPicks(source, classes, topics);
  // An answer with no filter list says nothing about the picks: hold them as they are.
  const offered = Array.isArray(classes) && classes.length > 0;
  const picks = offered ? checked.picks : Object.fromEntries(Object.entries(source).filter(([k, v]) => k !== 'topic' && typeof v === 'string' && v));
  const topic = checked.topic;
  for (const key of Object.keys(pickedClass)) delete pickedClass[key];
  Object.assign(pickedClass, picks);
  pickedTopic = topic;
  // Save only when a choice was dropped; a pick is saved when it is made (keepPickedFilters), so a redraw writes nothing.
  const dropped = Object.keys(source).some((k) => (k === 'topic' ? topic : picks[k] ?? '') !== (source[k] ?? ''));
  if (dropped) keepFilters(FILTERS_KEY, { ...picks, topic });
}

/** SP-804: set every Tasks filter (Topic, Type, Started By, How It Ended) back to Any, held and kept, for a count link that must show exactly its number. */
export function clearKeptFilters() {
  for (const key of Object.keys(pickedClass)) delete pickedClass[key];
  pickedTopic = '';
  keepFilters(FILTERS_KEY, {});
}

/** SP-737: the Topic pick held now, for the Topic picker to be drawn with it selected. */
export function heldTopic() {
  return pickedTopic;
}

/** SP-737: keep the pickers as they stand now: the class choices in `pickedClass` and the Topic picker's. */
export function keepPickedFilters() {
  pickedTopic = main.querySelector('.topic-picker select')?.value ?? '';
  keepFilters(FILTERS_KEY, { ...pickedClass, topic: pickedTopic });
}

/** SP-737: a Topic pick is kept like the class picks; it changes nothing else on the board. */
export function wireKeptTopic() {
  main.querySelector('.topic-picker select')?.addEventListener('change', keepPickedFilters);
}

/**
 * SP-854: the tickets ticked on the List, by id, and what the edit bar's
 * fields are set to (field -> value, only those set). Held here, not on the
 * page, so the minute's redraw, a save and a sort keep them; a page opened
 * anew starts with none (app.mjs route calls clearTicks).
 */
const tickedIds = new Set();
let bulkDraft = {};
export function clearTicks() {
  tickedIds.clear();
  bulkDraft = {};
}

/**
 * SP-402: with no `slug`, All Projects: the server's every-project board
 * (pageData.mjs everyProjectBoardOf), drawn the same way. Each List row has a Project column, and each List row's
 * dropdowns offer that row's own project's operator, tags and topics. Live
 * comes as its count only (SP-429): every project's Live tickets at once
 * froze the page (SP-404), so opening it says to pick a single project. The Add Task box asks which project
 * the task is for before it files it or suggests next tasks (SP-723).
 *
 * With `into` (an element already on the page), only the stages are drawn,
 * into it, as the project's Overview page shows them under its two columns:
 * no title, filter bar or Add Task box; the page title, trail and the
 * remembered project and view are left alone, and the Tasks page's class
 * filters do not apply (that page shows none of them). `redraw(opts)` then
 * draws the whole page again after a save or a delete, in place of drawing
 * the Tasks page.
 */
export async function drawProject(slug, view, { adding = false, filed = null, unchecked = false, uploaded = [], notUploaded = [], said = null, into = null, redraw = null } = {}) {
  const [board, looks, { projects }] = await Promise.all([
    api('GET', slug == null ? '/all-projects/board' : `/projects/${encodeURIComponent(slug)}/board`),
    api('GET', '/stage-colours').then(stageLooks, (err) => { keepHeld(err); return {}; }),
    api('GET', '/projects'),
  ]);
  // Drawn into another page: after a save or a delete, that page is drawn again.
  const again = redraw ?? ((opts) => drawProject(slug, view, opts));
  // Opening a project selects it, and remembers the view: "Tasks" comes back here.
  if (!into) {
    try {
      localStorage.setItem(VIEW_KEY, view);
      localStorage.setItem(PROJECT_KEY, board.project ?? ALL_PROJECTS);
      localStorage.setItem(PROJECT_NAME_KEY, board.projectName);
    } catch { /* the page still works; it is only not remembered */ }
    showProject();
    setTitle(`${board.projectName} ${view} · Tracker`);
  }
  const at = (v, s) => (s ? `/${v}/${encodeURIComponent(s)}` : `/${v}`);
  const all = board.project == null;
  // SP-804: the Show pick lives in the address (?show=open or ?show=completed), so a link, a reload, Back and the minute's redraw keep it; Completed is on a project's List only.
  const completedOffered = !all && view === 'list';
  const show = into ? '' : readShow(new URLSearchParams(location.search).get('show'), { completedOffered });
  // All Projects: each ticket's own project, by slug, for its name and its List row's choices.
  const projectOf = new Map((board.projects ?? []).map((p) => [p.slug, p]));
  // All Projects: a List row has a Project column (SP-429).
  const projectCell = (t) => (all ? `<td class="project">${escapeHtml(t.projectName ?? t.project ?? '')}</td>` : '');
  // SP-429: in All Projects the server sends Live as its count only, with no tickets.
  const liveOnlyCounted = (c) => all && c.status === 'Live' && typeof c.count === 'number';
  /**
   * A stage's heading (SP-196): its name on the left, its count right-aligned,
   * then the fold arrow, which the stylesheet draws from the block's open
   * state (down when open, right when folded).
   */
  const head = (c) => `<h2><span class="stage-name">${escapeHtml(c.status)}</span><span class="count quiet">${liveOnlyCounted(c) ? c.count : c.tickets.length}</span></h2><span class="fold" aria-hidden="true"></span>`;
  /** Whether a stage starts open: every one but Live, which only grows (Show: Completed opens it, it is all that is drawn). */
  const startsOpen = (c) => c.status !== 'Live' || show === 'completed';
  /**
   * SP-405: a stage that starts folded is drawn with its heading only; its
   * rows wait here, by stage, and are built the first time it opens
   * (fillStage). StarCaster's 914 Live tickets were 118,931 page elements
   * nobody could see, built on every visit and every minute's redraw, and
   * Chrome said "Page Unresponsive".
   */
  const folded = new Map();
  /** A status's block: every stage folds; its heading is the summary that folds it. */
  const block = (c, cls, body) => {
    if (startsOpen(c)) return `<details class="${cls}" data-stage="${escapeHtml(c.status)}" open><summary>${head(c)}</summary>${body}</details>`;
    folded.set(c.status, body);
    return `<details class="${cls}" data-stage="${escapeHtml(c.status)}"><summary>${head(c)}</summary></details>`;
  };

  const actions = (t, status) => {
    const at = `/t/${encodeURIComponent(t.id)}`;
    return [
      statusIcon(t),
      action(at, 'Open Ticket', ICONS.open),
      t.pullRequest ? action(t.pullRequest, 'Open Pull Request on GitHub', ICONS.pullRequest, true) : '',
      canDelete(status) ? actionButton('Delete Ticket', ICONS.delete, { delete: t.id }) : '',
    ].join('');
  };
  // The project's tags, for each List row's Add Tag dropdown (SP-246); in
  // All Projects, each row's own project's, its operator and its topics.
  const known = projectTags(board);
  const knownOf = new Map([...projectOf.values()].map((p) => [p.slug, projectTags({
    tags: p.tags,
    columns: board.columns.map((c) => ({ tickets: c.tickets.filter((t) => t.project === p.slug) })),
  })]));
  const choicesOf = (t) => (all
    ? { tags: knownOf.get(t.project) ?? [], topics: projectOf.get(t.project)?.topics ?? [], operator: projectOf.get(t.project)?.operator ?? null }
    : { tags: known, topics: board.topics, operator: board.operator });
  // SP-854: the Tasks page's List has a checkbox in every row; a list drawn into another page has no bar to edit from, so none.
  const ticks = view === 'list' && !into;
  const tickCell = (t) => (ticks ? `<td class="tick">${renderTick(t)}</td>` : '');
  const row = (status) => (t) => `
    <tr data-id="${escapeHtml(t.id)}"${hangupOf(t) ? ' class="hung"' : ''}>
      ${tickCell(t)}
      <td class="id"><span class="id-stack"><a href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.id)}</a>${renderListHangup(t, t.projectName ?? board.projectName)}</span></td>
      <td class="name"><a href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.name)}</a></td>
      ${projectCell(t)}
      <td class="priority">${renderListPriority(t)}</td>
      <td class="tags">${renderListTags(t, choicesOf(t).tags)}</td>
      <td class="topics">${renderListTopics(t, choicesOf(t).topics)}</td>
      <td class="assignee">${renderListAssignee(t, choicesOf(t).operator)}</td>
      <td class="when">${escapeHtml(when(t.updatedAt))}</td>
      <td class="actions">${actions(t, status)}</td>
    </tr>`;
  const group = (c) => block(c, 'group', liveOnlyCounted(c)
    ? `<p class="quiet live-pick">Pick a single project to see its Live tasks.${filtering ? ' The count is every Live task, before the Type, Started By and How It Ended filters.' : ''}</p>`
    : c.tickets.length
      ? `<div class="table-wrap"><table class="sortable${all ? ' with-project' : ''}${ticks ? ' with-ticks' : ''}"><thead>${renderSortHeadings(null, { project: all, ticks })}</thead><tbody>${c.tickets.map(row(c.status)).join('')}</tbody></table></div>`
      : '');

  // SP-737: the choices kept in the browser fill the filters first (not on a list drawn into another page).
  if (!into) applyKeptFilters(board.classes, board.topics ?? []);
  // SP-345: only the tickets the Type, Started By and How It Ended filters let through.
  const columns = filterByShow(filterByClass(board.columns, into ? {} : pickedClass), show);
  const filtering = !into && Object.values(pickedClass).some(Boolean);
  const working = columns.filter((c) => c.status !== 'Live');

  // Lanes: the working stages across, one lane per project with a task in them, icon tiles only.
  const laneHead = (c) => `<h2><span class="stage-name">${escapeHtml(c.status)}</span><span class="count quiet">${c.tickets.length}</span></h2>`;
  const laneColumns = working.map((c) => ({ ...c, tickets: c.tickets.map((t) => ({ ...t, project: t.project ?? board.project })) }));
  const stages = `${view === 'lanes'
    ? `${renderHangupStale(board.hangupsCheckedAt)}${renderLanes(laneColumns, projects, laneHead)}`
    : `<div class="list">${columns.map(group).join('')}</div>`}`;
  setLanesCheck(view === 'lanes' && !into ? (board.hangupsCheckedAt ?? null) : undefined);
  // The standard Tasks header (SP-732), then the stages; drawn into another page, the stages alone.
  if (into) into.innerHTML = stages;
  else main.innerHTML = `${tasksHeader({
    step: view === 'lanes' ? 'Lanes' : 'List',
    tabs: viewSwitch(board.project, view),
    projects,
    project: board.project,
    projectName: board.projectName,
    filters: renderFilterBar({
      project: renderProjectPicker(projects, board.project, { all: true }),
      pickers: [renderTopicPicker(board.topics ?? [], heldTopic()), renderShowFilter(show, { completedOffered }), renderClassFilters(board.classes, pickedClass), ...(ticks ? [renderBulkFields()] : [])],
      search: searchForm(''),
      lead: ticks ? renderCheckAll() : '',
      after: ticks ? renderBulkButtons() : '',
    }),
    filed,
    uploaded,
    unchecked,
    notUploaded,
  })}
    ${stages}`;
  for (const el of main.querySelectorAll('[data-stage]')) {
    const look = looks[el.dataset.stage];
    if (!look) continue;
    el.classList.add('coloured');
    el.style.setProperty('--stage-border', look.border);
    el.style.setProperty('--stage-tint', look.tint);
    el.style.setProperty('--stage-text', look.text);
  }
  wireSortHeadings(columns);
  if (view === 'lanes') fitLanes(main);
  wireTilePopups();
  if (!into) {
    wireKeptTopic();
  }
  // SP-804: Show changed: it goes in the address as a new history step, so Back returns to the old pick.
  main.querySelector('.show-picker select')?.addEventListener('change', (e) => {
    history.pushState(null, '', `${at(view, board.project)}${e.target.value ? `?show=${encodeURIComponent(e.target.value)}` : ''}`);
    route();
  });
  // A class filter changed: keep it, and draw the project again through it.
  for (const select of main.querySelectorAll('.class-filters select')) {
    select.addEventListener('change', () => {
      pickedClass[select.name] = select.value;
      keepPickedFilters();
      drawProject(board.project, view).catch((err) => (err instanceof SignedOut ? drawSignIn() : showError(err)));
    });
  }
  // The Tasks page's own controls; a list drawn into another page has none of them.
  let refit = () => {};
  if (!into) {
    wireSearch();
    wireAddTask(board.project, view, adding, boardTasks(board));
    wireSuggestSide(board.project, view);
    wireFiledPod();
    wirePipeline();
    refreshPipeline();
    // SP-804: Show made the bar wider than 1024 pixels, so when it cannot fit one row the pickers fold into the Filters panel (Alphire UX 8.10).
    refit = wireFilterFit({
      key: 'tasks',
      fold: ['.project-picker', '.topic-picker', '.show-picker', '.class-filters'],
      whole: () => ticks && tickedIds.size > 0,
      clear: () => {
        for (const name of Object.keys(pickedClass)) delete pickedClass[name];
        const topic = main.querySelector('.topic-picker select');
        if (topic) topic.value = '';
        keepPickedFilters();
        const search = main.querySelector('form.search input');
        if (search) search.value = '';
        const project = main.querySelector('.project-picker select');
        if (project && project.value !== '') {
          project.value = '';
          project.dispatchEvent(new Event('change'));
        } else {
          history.pushState(null, '', at(view, board.project));
          route();
        }
      },
    });
    // Picking a project opens it in this same view, as a link would: Back returns here.
    main.querySelector('.project-picker select').addEventListener('change', (e) => {
      history.pushState(null, '', at(view, e.target.value));
      route();
    });
  }
  const wireRows = wireListPickers(board, said, again);
  const wireTicks = ticks ? wireBulkEdit({ board, columns, projectOf, again, refit }) : () => {};
  // Delete: ask first, naming the ticket; then redraw from the server. A
  // refusal is said in the message strip and nothing leaves the list until a redraw.
  const names = new Map(board.columns.flatMap((c) => c.tickets).map((t) => [t.id, t.name]));
  wireDeletes(main);
  // SP-405: a folded stage's rows are built, and wired like the rest, the
  // first time it opens: by a click on its heading, or by the minute's
  // redraw putting back a stage he had opened (keepPlace calls fillStage).
  for (const el of main.querySelectorAll('details[data-stage]')) {
    if (!folded.has(el.dataset.stage)) continue;
    let body = folded.get(el.dataset.stage);
    const fill = () => {
      if (body === null) return;
      el.insertAdjacentHTML('beforeend', body);
      body = null;
      wireSortHeadings(columns.filter((c) => c.status === el.dataset.stage), el);
      wireRows(el);
      wireDeletes(el);
      wireTicks();
    };
    fillers.set(el, fill);
    el.addEventListener('toggle', () => { if (el.open) fill(); });
  }

  function wireDeletes(root) {
    for (const button of root.querySelectorAll('button[data-delete]')) wireDelete(button);
  }
  function wireDelete(button) {
    button.addEventListener('click', async () => {
      const id = button.dataset.delete;
      if (!await askFirst({ question: deleteQuestion({ id, name: names.get(id) }), button: 'Delete', tone: 'danger' })) return;
      button.disabled = true;
      showMessage({ kind: 'info', text: `Deleting ${id}…` }, { inPlace: true });
      try {
        await api('DELETE', `/tickets/${encodeURIComponent(id)}`);
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${id} was not deleted.`);
        showMessage({ kind: 'error', text: deleteRefusal(id, err) }, { inPlace: true });
        button.disabled = false;
        return;
      }
      try {
        await drawAgain(() => again());
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out; ${id} was deleted, but the page could not show it.`);
        showMessage({ kind: 'error', text: `Deleted ${id}, but the page could not refresh (${err.message}). Reload to see the list as stored.` }, { inPlace: true });
        return;
      }
      showMessage({ kind: 'success', text: `Deleted ${id}.` }, { inPlace: true });
    });
  }
}

/**
 * Size each Lanes cell's tiles to the cell (laneFit): the largest step that
 * holds them all, or the smallest with the tiles that fit and a "+N" for the
 * rest. The size is set as a property after drawing (the page allows no
 * inline style), and a tile past the count is hidden, never scrolled.
 */
export function fitLanes(root = main) {
  const grid = root.querySelector('.lanes');
  if (grid && lanesWatch && !watchedLanes.has(grid)) { watchedLanes.add(grid); lanesWatch.observe(grid); }
  for (const cell of root.querySelectorAll('.lanes .lane-cell')) {
    const tiles = [...cell.querySelectorAll('a.lane-tile')];
    const look = getComputedStyle(cell);
    const gap = parseFloat(look.columnGap) || 0;
    const edge = (a, b) => (parseFloat(look[a]) || 0) + (parseFloat(look[b]) || 0);
    // The room tiles really get: the cell's inner box, without padding or border.
    // getBoundingClientRect keeps the grid's fractions of a pixel (clientWidth rounds up
    // and counted a column the browser did not have); floor what is left, never round up.
    const box = cell.getBoundingClientRect();
    const width = Math.floor(box.width - edge('paddingLeft', 'paddingRight') - edge('borderLeftWidth', 'borderRightWidth'));
    const height = Math.floor(box.height - edge('paddingTop', 'paddingBottom') - edge('borderTopWidth', 'borderBottomWidth'));
    const more = cell.querySelector('.lane-more');
    // The "+N" needs the room its text takes, in whole smallest-tile slots.
    more.textContent = `+${tiles.length}`;
    more.hidden = false;
    const small = LANE_TILE_SIZES[LANE_TILE_SIZES.length - 1];
    const reserve = Math.max(1, Math.ceil((more.scrollWidth + gap) / (small + gap)));
    const { size, shown } = laneFit(tiles.length, width, height, gap, reserve);
    cell.style.setProperty('--lane-size', `${size}px`);
    tiles.forEach((tile, i) => { tile.hidden = i >= shown; });
    more.textContent = `+${tiles.length - shown}`;
    more.hidden = shown >= tiles.length;
    // A hung-up ticket folded into the "+N" still shows its dot and says so aloud.
    const hung = hangupsHidden(tiles.slice(shown).filter((tile) => tile.hasAttribute('data-hangup')).map((tile) => tile.dataset.hangup === 'hand-run'));
    more.classList.toggle('hung', hung.count > 0);
    more.classList.toggle('hand-run', hung.handRun);
    if (hung.count) more.setAttribute('aria-label', `${tiles.length - shown} more; ${hung.spoken}`);
    else more.removeAttribute('aria-label');
  }
}
window.addEventListener('resize', () => fitLanes());
// Anything else that changes the cells' width (a scrollbar appearing) refits too.
const watchedLanes = new WeakSet();
const lanesWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitLanes()) : null;

/** SP-405: each folded stage's builder, by its block, until it has been opened once. */
const fillers = new WeakMap();
/** Build a folded stage's rows now if they are not built yet (keepPlace, before it puts the sorts back). */
export function fillStage(el) {
  fillers.get(el)?.();
}

/**
 * The List view's dropdowns that save on change, by the field each sends:
 * priority (SP-208) as picked, assignee (SP-244) as the person's id, or null
 * for Nobody. `before` is the value the board drew, put back on a refusal.
 */
const LIST_PICKERS = Object.freeze({
  priority: { value: (select) => select.value, before: (t) => t.priority ?? '' },
  assignee: { value: (select) => (select.value ? Number(select.value) : null), before: (t) => String(t.assigneeId ?? '') },
});

/**
 * SP-208, SP-244, SP-246, SP-247: the List view's priority and assignee
 * dropdowns and its tag and topic controls. Each change sends only that field
 * (tags and topics as the whole new list), with the version the board drew (`ifVersion`), to the same PATCH
 * /tickets/:id the ticket page's Change panel uses. One save at a time: every
 * dropdown, ×, and tag box in the list is held while a save is in flight, and
 * "Saving…" shows beside the one changed. Saved, the list is drawn again from
 * the server with "Saved" beside it. A 409 means a loop moved the ticket: the
 * list is drawn again as stored, with the moved message beside it. Any other
 * refusal shows the server's words and puts the control back as it was.
 * `again(opts)` draws the page again: the Tasks page, or the page the list
 * was drawn into.
 */
function wireListPickers(board, said, again) {
  const fields = Object.keys(LIST_PICKERS);
  const selectsIn = (root) => [...root.querySelectorAll(fields.map((f) => `select[data-${f}-of]`).join(', '))];
  // Read when a save starts, so a folded stage opened since (SP-405) is held too.
  const controls = () => [...selectsIn(main), ...main.querySelectorAll('select[data-tags-of], button[data-untag-of], input[data-new-tag-of], select[data-topics-of], button[data-untopic-of], [data-bulk]')];
  const fieldOf = (select) => fields.find((f) => select.hasAttribute(`data-${f}-of`));
  /** What a save of `field` on `id` is called in a message: "SP-12 priority". */
  const calls = (field, id) => `${id} ${field}`;
  /** A save's result on the strip, where the reader is. */
  const showResult = (r) => showMessage({ kind: r.error ? 'error' : 'success', text: `${calls(r.field, r.id)}: ${r.text}${/[.!?]$/.test(r.text) ? '' : '.'}` }, { afterSave: true, inPlace: true });
  const tickets = new Map(board.columns.flatMap((c) => c.tickets).map((t) => [t.id, t]));
  let saving = false;
  /** Sends `value` as `field` of ticket `id`; `undo` puts the control back when nothing is sent or it is refused. */
  const save = async (id, field, value, undo) => {
    const t = tickets.get(id);
    if (!t) return;
    if (saving) {
      undo();
      return;
    }
    saving = true;
    const was = field === 'tags' || field === 'topics' ? 'were' : 'was';
    const held = controls().filter((c) => !c.disabled);
    for (const c of held) c.disabled = true;
    const progress = `Saving ${calls(field, id)}…`;
    showMessage({ kind: 'info', text: progress }, { inPlace: true });
    let after;
    try {
      await api('PATCH', `/tickets/${encodeURIComponent(id)}`, { [field]: value, ifVersion: t.version });
      after = { id, field, text: 'Saved' };
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; the ${field} of ${id} ${was} not saved.`);
      if (err instanceof Refused && err.status === 409) {
        after = { id, field, text: MOVED_MESSAGE, error: true };
      } else {
        showMessage({ kind: 'error', text: `Not saved: ${calls(field, id)}: ${err.message}` }, { inPlace: true });
        undo();
        for (const c of held) c.disabled = false;
        saving = false;
        return;
      }
    }
    try {
      await drawAgain(() => again({ said: after }));
      // A page that drew without showing the result (its list read failed and it said so itself) still owes it: the progress line does not stay.
      if (messageIs(progress)) showResult(after);
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out; the ${field} of ${id} ${was} ${after.error ? 'not ' : ''}saved, but the page could not show it.`);
      showMessage({ kind: 'error', text: `The page could not refresh (${err.message}): the ${field} of ${id} ${was} ${after.error ? 'not ' : ''}saved. Reload to see the list as stored.` }, { inPlace: true });
    }
  };
  /**
   * Wires the controls under `root`: the whole page as it is drawn, then each
   * folded stage as it opens (SP-405). The note a save left (`said`) goes
   * beside its control wherever that is drawn, so one in Live shows once
   * Live is open again.
   */
  const wire = (root) => {
    if (said && root === main) showResult(said);
    for (const select of selectsIn(root)) {
      const field = fieldOf(select);
      const picker = LIST_PICKERS[field];
      select.addEventListener('change', () => {
        const t = tickets.get(select.getAttribute(`data-${field}-of`));
        if (!t) return;
        const before = picker.before(t);
        save(t.id, field, picker.value(select), () => { select.value = before; });
      });
    }
    wireListTags(root, tickets, save);
    wireListTopics(root, tickets, save);
  };
  wire(main);
  return wire;
}

/**
 * SP-854: ticking tickets on the List, and changing the ticked ones together.
 * While any is ticked the filter bar is the edit bar (`editing` on it; the
 * stylesheet swaps what shows): the filters keep their choices, unseen, and
 * Project and Search are held. Check All covers the stages that are open
 * (`columns`, as the filters leave them), so a folded Live is never ticked
 * by it. Edit All saves one ticket at a time through the same PATCH the row's
 * dropdowns use, with the version drawn; one refused does not stop the rest,
 * is named with its reason, and stays ticked with the fields still set.
 * Answers the function that puts the ticks on rows built later (a folded
 * stage opening).
 */
function wireBulkEdit({ board, columns, projectOf, again, refit }) {
  const bar = main.querySelector('.tasks-bar');
  const list = main.querySelector('.list');
  const checkAll = bar.querySelector('[data-tick-all]');
  const saveButton = bar.querySelector('[data-bulk-save]');
  const fields = new Map([...bar.querySelectorAll('[data-bulk-field]')].map((el) => [el.dataset.bulkField, el]));
  const tickets = new Map(columns.flatMap((c) => c.tickets).map((t) => [t.id, t]));
  // A ticket no longer on the list, as filtered, is no longer ticked.
  for (const id of [...tickedIds]) if (!tickets.has(id)) tickedIds.delete(id);
  if (!tickedIds.size) bulkDraft = {};
  const openIds = () => {
    const open = new Set([...list.querySelectorAll('details[data-stage][open]')].map((d) => d.dataset.stage));
    return columns.filter((c) => open.has(c.status)).flatMap((c) => c.tickets).map((t) => t.id);
  };
  const setSave = () => { saveButton.disabled = !BULK_FIELDS.some((f) => bulkDraft[f]); };

  /** Draw the ticks, Check All and the bar from what is held. */
  const sync = () => {
    // Edit All is running: everything stays held until its redraw.
    if (bar.hasAttribute('data-holds-beat')) return;
    for (const box of list.querySelectorAll('input[data-tick]')) box.checked = tickedIds.has(box.dataset.tick);
    const ids = openIds();
    const state = checkAllState(ids, tickedIds);
    checkAll.checked = state === 'all';
    checkAll.indeterminate = state === 'some';
    checkAll.disabled = !ids.length && !tickedIds.size;
    const editing = tickedIds.size > 0;
    bar.querySelector('.tick-count').textContent = editing ? `${tickedIds.size} checked` : '';
    bar.querySelector('.project-picker select').disabled = editing;
    bar.querySelector('form.search input').disabled = editing;
    const choices = bulkChoices([...tickedIds].map((id) => tickets.get(id)), {
      classes: board.classes,
      projectOf: (slug) => (slug == null ? board : projectOf.get(slug)),
    });
    bulkDraft = keptDraft(bulkDraft, choices);
    for (const [key, el] of fields) {
      el.innerHTML = renderBulkOptions(choices[key], bulkDraft[key]);
      el.disabled = Boolean(choices[key].why);
      el.closest('label').title = choices[key].why || (key === 'assignee' ? 'Assigned To' : '');
    }
    setSave();
    if (bar.classList.contains('editing') !== editing) {
      bar.classList.toggle('editing', editing);
      refit();
    }
  };

  list.addEventListener('change', (e) => {
    const id = e.target.dataset?.tick;
    if (!id) return;
    if (e.target.checked) tickedIds.add(id);
    else tickedIds.delete(id);
    sync();
  });
  checkAll.addEventListener('change', () => {
    const ids = openIds();
    // Pressed while full it unticks everything; otherwise it ticks the open stages. With every stage folded there is nothing to tick, so it unticks.
    if (!ids.length || checkAllState(ids, tickedIds) === 'all') tickedIds.clear();
    else for (const id of ids) tickedIds.add(id);
    sync();
  });
  // Folding or opening a stage changes what Check All covers (toggle does not bubble).
  list.addEventListener('toggle', sync, true);
  for (const [key, el] of fields) {
    el.addEventListener('change', () => {
      bulkDraft = { ...bulkDraft, [key]: el.value };
      setSave();
    });
  }
  bar.querySelector('[data-bulk-cancel]').addEventListener('click', () => {
    clearTicks();
    sync();
    checkAll.focus();
  });
  saveButton.addEventListener('click', async () => {
    const chosen = [...tickedIds].map((id) => tickets.get(id));
    const draft = { ...bulkDraft };
    // Held until the end: the controls, and the minute's redraw between two saves.
    for (const el of main.querySelectorAll('.list :is(select, input, button), .tasks-bar :is(select, input, button)')) el.disabled = true;
    bar.setAttribute('data-holds-beat', '');
    const refused = [];
    let changed = 0;
    for (const [i, t] of chosen.entries()) {
      showMessage({ kind: 'info', text: `Saving ${i + 1} of ${chosen.length}: ${t.id}…` }, { inPlace: true });
      try {
        await api('PATCH', `/tickets/${encodeURIComponent(t.id)}`, { ...bulkBody(t, draft), ifVersion: t.version });
        changed += 1;
      } catch (err) {
        if (err instanceof SignedOut) return drawSignIn(`You were signed out: ${changed} of ${chosen.length} tickets were changed.`);
        refused.push({ id: t.id, reason: err instanceof Refused && err.status === 409 ? 'it changed while you were looking at it (a loop moved it, or another page saved first), so nothing was overwritten' : err.message });
      }
    }
    const result = bulkResult(changed, refused);
    const say = () => showMessage(result, { afterSave: true, inPlace: true });
    // He opened another page meanwhile: say how it went there, and leave that page and its ticks alone.
    if (!bar.isConnected) return say();
    tickedIds.clear();
    for (const { id } of refused) tickedIds.add(id);
    if (!refused.length) bulkDraft = {};
    try {
      await drawAgain(() => again());
    } catch (err) {
      if (err instanceof SignedOut) return drawSignIn(`You were signed out. ${result.text} The page could not show it.`);
      showMessage({ kind: 'error', text: `${result.text} The page could not refresh (${err.message}). Reload to see the list as stored.` }, { inPlace: true });
      return;
    }
    say();
    main.querySelector('[data-tick-all]')?.focus({ preventScroll: true });
  });
  sync();
  return sync;
}

/**
 * SP-247: a List row's topic controls, saving through wireListPickers' `save`
 * with the whole new list of topic ids. Picking a topic from Add Topic adds
 * it; a chip's × removes that topic.
 */
function wireListTopics(root, tickets, save) {
  const idsOf = (t) => (t.topics ?? []).map((topic) => topic.id);
  for (const select of root.querySelectorAll('select[data-topics-of]')) {
    select.addEventListener('change', () => {
      const t = tickets.get(select.getAttribute('data-topics-of'));
      const topic = Number(select.value);
      if (!t || !Number.isInteger(topic) || topic < 1) return;
      save(t.id, 'topics', [...idsOf(t), topic], () => { select.value = ''; });
    });
  }
  for (const button of root.querySelectorAll('button[data-untopic-of]')) {
    button.addEventListener('click', () => {
      const t = tickets.get(button.getAttribute('data-untopic-of'));
      if (!t) return;
      const topic = Number(button.dataset.topic);
      save(t.id, 'topics', idsOf(t).filter((id) => id !== topic), () => {});
    });
  }
}

/**
 * SP-246: a List row's tag controls, saving through wireListPickers' `save`.
 * Picking a tag from Add Tag adds it; New Tag… opens the row's text box
 * (Enter adds what is typed, trimmed, and a blank entry adds nothing; Escape
 * closes it); a chip's × removes that tag. A tag the ticket already has is
 * said, not sent.
 */
function wireListTags(root, tickets, save) {
  const boxOf = (id) => [...main.querySelectorAll('input[data-new-tag-of]')].find((b) => b.getAttribute('data-new-tag-of') === id);
  const add = (t, tag, undo) => {
    if (t.tags.includes(tag)) {
      showMessage({ kind: 'info', text: `${t.id}: ${tag} is already a tag.` }, { inPlace: true });
      undo();
      return;
    }
    save(t.id, 'tags', [...t.tags, tag], undo);
  };
  for (const select of root.querySelectorAll('select[data-tags-of]')) {
    select.addEventListener('change', () => {
      const t = tickets.get(select.getAttribute('data-tags-of'));
      if (!t) return;
      const reset = () => { select.value = ''; };
      if (select.selectedOptions[0]?.hasAttribute('data-new-tag')) {
        reset();
        const box = boxOf(t.id);
        box.hidden = false;
        box.focus();
        return;
      }
      if (!select.value) return;
      add(t, select.value, reset);
    });
  }
  for (const box of root.querySelectorAll('input[data-new-tag-of]')) {
    const t = tickets.get(box.getAttribute('data-new-tag-of'));
    if (!t) continue;
    const close = () => {
      box.value = '';
      box.hidden = true;
    };
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
        return;
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const tag = box.value.trim();
      if (!tag) return close();
      add(t, tag, () => {});
    });
  }
  for (const button of root.querySelectorAll('button[data-untag-of]')) {
    button.addEventListener('click', () => {
      const t = tickets.get(button.getAttribute('data-untag-of'));
      if (!t) return;
      save(t.id, 'tags', t.tags.filter((tag) => tag !== button.dataset.tag), () => {});
    });
  }
}

/** The Search field, holding `term`. The page allows no form to submit itself; wireSearch sends it. */
export const searchForm = (term) => `
  <form class="search" role="search">
    <label for="search-q">Search:</label>
    <input type="search" id="search-q" name="q" placeholder="merge conflict" value="${escapeHtml(term)}">
  </form>`;

/**
 * The search results page's address: the term, then each filter chosen on
 * the page's filter row, so a reload or a pasted link shows the same
 * results. On the Tasks page, which has no filter row, the project chosen
 * in its project picker goes in as the Project filter (SP-191), and the
 * topic in its Topic picker as the Topic filter.
 */
function searchAddress(term) {
  const params = new URLSearchParams({ q: term });
  for (const select of main.querySelectorAll('.project-picker select, .topic-picker select, .search-filters select')) {
    if (select.value) params.set(select.name, select.value);
  }
  // All Projects: a topic belongs to one project, so its project goes in as the Project filter (SP-402).
  const owner = main.querySelector('.topic-picker select')?.selectedOptions[0]?.dataset.project;
  if (owner && !params.has('project')) params.set('project', owner);
  return `/search?${params}`;
}

/** Enter in the Search field, or a filter changed, opens the results page at searchAddress. */
export function wireSearch() {
  const form = main.querySelector('form.search');
  const go = () => {
    history.pushState(null, '', searchAddress(form.elements.q.value.trim()));
    route();
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    go();
  });
  // A topic belongs to one project, so changing Project drops the topic chosen.
  for (const select of main.querySelectorAll('.search-filters select')) {
    select.addEventListener('change', () => {
      const topic = main.querySelector('.search-filters select[name="topic"]');
      if (select.name === 'project' && topic) topic.value = '';
      go();
    });
  }
}

/**
 * The Search page's "Ticket number" field (SP-192): Enter, or picking one
 * of the tickets its list offers, opens that ticket's page; a number that
 * is not one of them (render.mjs lookupTicket) shows its plain line in
 * place of the results. `answer` is the server's: the tickets offered and
 * the Project filter, whose chosen name the line uses.
 */
function wireTicketLookup(answer) {
  const form = main.querySelector('form.ticket-lookup');
  if (!form) return;
  const box = form.elements.ticket;
  const project = answer.filters.find((f) => f.key === 'project');
  const projectName = project?.value == null ? null : project.options.find((o) => o.value === project.value)?.label ?? project.value;
  const look = (typed, { quiet = false } = {}) => {
    const found = lookupTicket(typed, answer.tickets, projectName);
    if (!found) return;
    if (found.href) {
      history.pushState(null, '', found.href);
      route();
    } else if (!quiet) {
      main.querySelector('.search-answer').innerHTML = `<p class="quiet search-note">${escapeHtml(found.note)}</p>`;
      // The note sits under the bar: close an open Filters panel so it does not cover it.
      const open = main.querySelector('.filters-button[aria-expanded="true"]');
      if (open) { open.click(); open.focus(); }
    }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    look(box.value);
  });
  // A pick from the list arrives as an input with no typing behind it.
  box.addEventListener('input', (e) => {
    if (e.inputType == null || e.inputType === 'insertReplacementText') look(box.value, { quiet: true });
  });
}

/**
 * The search results page: every ticket in every project matching the
 * address's term and filters, best matches first, as the server ranks and
 * filters them (pageData.mjs searchTickets), drawn by render.mjs
 * renderSearchResults, which escapes each ticket's text before bolding the
 * term. The Search field holds the term and the filter row the filters,
 * each choice from the server's answer; changing either searches again. A
 * filter the server refuses shows its message in place of the results.
 * Read-only but for the header's Add Task box (SP-733), which files into the
 * Project filter's project, or asks for one; `filed` and the rest are what it just filed.
 */
export async function drawSearch(params, { filed = null, unchecked = false, uploaded = [], notUploaded = [] } = {}) {
  const term = (params.get('q') ?? '').trim();
  let answer;
  let refusal = null;
  try {
    answer = await api('GET', `/search?${params}`);
  } catch (err) {
    if (!(err instanceof Refused) || err.status !== 400) throw err;
    refusal = err.message;
    answer = await api('GET', `/search?${new URLSearchParams({ q: term })}`);
  }
  setTitle(answer.query ? `Search: ${answer.query} · Tracker` : 'Search · Tracker');
  const { projects } = await api('GET', '/projects');
  const within = projects.find((p) => p.slug === answer.filters.find((f) => f.key === 'project')?.value);
  main.innerHTML = `${tasksHeader({
    step: 'Search',
    title: 'Search',
    tabs: savedViewSwitch(projects),
    projects,
    project: within?.slug ?? null,
    projectName: within?.name ?? 'All Projects',
    filters: renderFilterBar({
      pickers: [renderSearchFilters(answer.filters, { tickets: answer.tickets ?? [] })],
      search: searchForm(answer.query),
    }),
    filed,
    uploaded,
    unchecked,
    notUploaded,
  })}
    <div class="search-answer">${refusal ? `<p class="error">${escapeHtml(refusal)}</p>` : `
    ${answer.results.length ? `<p class="quiet">${answer.results.length} ${answer.results.length === 1 ? 'ticket matches' : 'tickets match'}</p>` : ''}
    ${renderSearchResults(answer)}`}</div>`;
  const again = (opts) => drawSearch(params, opts);
  wireAddTask(within?.slug ?? null, again, false);
  wireSuggestSide(within?.slug ?? null, again);
  wireFiledPod();
  wirePipeline();
  refreshPipeline();
  wireSearch();
  // SP-771: when the bar cannot fit one row, every filter folds into the Filters panel, leaving Search, Filters and Clear (Alphire UX 8.10).
  wireFilterFit({
    key: 'search',
    fold: ['.search-filters'],
    clear: () => {
      for (const select of main.querySelectorAll('.search-filters select')) select.value = '';
      history.pushState(null, '', searchAddress(''));
      route();
    },
  });
  wireTicketLookup({ ...answer, tickets: answer.tickets ?? [] });
  if (!answer.query && main.querySelector('.filters-panel')?.hidden !== false) main.querySelector('form.search input').focus();
}

/**
 * Put `text` on the clipboard; true when it got there. The page is served
 * over plain http on the Mini, where the browser hides navigator.clipboard,
 * so off a secure page it copies from a hidden text box instead, put in
 * `home` (an open modal dialog, when the button is in one).
 */
export async function copyText(text, button, home = document.body) {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fall through to the text box */ }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'offscreen';
  home.append(area);
  // Safari copies the page's selection, which a text box only holds while focused.
  area.focus();
  area.setSelectionRange(0, area.value.length);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    button?.focus();
  }
}

/** Copy: each command exactly as drawn, onto the clipboard. The page never runs it. */
export function wireCopyButtons() {
  for (const button of main.querySelectorAll('button.copy-command')) {
    let reset;
    button.addEventListener('click', async () => {
      const text = button.parentElement.querySelector('code').textContent;
      button.textContent = (await copyText(text, button)) ? 'Copied' : 'Not Copied';
      clearTimeout(reset);
      reset = setTimeout(() => { button.textContent = 'Copy'; }, 1500);
    });
  }
}
