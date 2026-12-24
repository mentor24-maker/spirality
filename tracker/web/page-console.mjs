/**
 * The Console (/console): every ticket in flight, drawn as a map of stage areas, with its feature pick.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { stageLooks, renderConsole, consoleForProject, MAP_DETOURS, routeName, routeHelpHtml, renderFeatureKey, renderProjectPicker, renderFilterBar, renderTopicPicker, renderClassFilters, filterByClass, runningAreas, tileMoves, GLIDE_AREAS, GLIDE_AREA, PIPELINE_READ } from './render.mjs';
import { main, refreshing, api, SignedOut, VIEW_KEY, PROJECT_KEY, PROJECT_NAME_KEY, savedProject, showProject, ALL_PROJECTS, setTitle, viewSwitch, putTrail, lastPipeline, drawSignIn, showError, wirePipeline, refreshPipeline, route } from './app.mjs';
import { pickedClass, searchForm, wireSearch } from './page-tasks.mjs';
import { renderAddTask, filedNote, filedPod, wireFiledPod, wireAddTask, wireSuggestSide } from './page-add-task.mjs';

/**
 * The Console view (SP-233): every ticket in flight on every project he can
 * see, as icon tiles on a map of the loop, each placed by its status
 * (renderConsole, SP-333), from GET /in-flight. The stages' colours come
 * from GET /stage-colours; an unreadable answer there draws each area in its
 * own default colour. Choosing it is remembered, so "Tasks" in the header
 * reopens it. A view only: nothing here changes a ticket. The beat draws it
 * again every minute (route marks it `ticking`), so "in 12 min" counts down.
 */
/**
 * The feature picked in the Console's Features key (SP-234), or null: kept
 * here so the minute's redraw keeps it. A reload clears it.
 */
let pickedFeature = null;

/**
 * The project picked in the Console's Project picker, a slug, or '' for "All
 * Projects". It is the same remembered project Board and List use (SP-668):
 * each draw reads it from savedProject(), and choosing one here saves it
 * there, so the choice holds across the three views.
 */
let pickedProject = '';

/**
 * Show the Console's pick: every tile of another feature (or of none) dims,
 * and the picked feature's button reads pressed. A picked feature no longer
 * on screen is let go, so no tile stays dimmed with nothing pressed.
 */
function showFeaturePick() {
  const picks = [...main.querySelectorAll('.feature-pick')];
  if (!picks.some((b) => b.dataset.feature === pickedFeature)) pickedFeature = null;
  for (const b of picks) b.setAttribute('aria-pressed', String(b.dataset.feature === pickedFeature));
  for (const tile of main.querySelectorAll('.console .tile')) {
    // A "+N More" tile carries its hidden tickets' features (render.mjs moreFeatures), one per line.
    const has = tile.dataset.features !== undefined
      ? tile.dataset.features.split('\n').includes(pickedFeature)
      : tile.dataset.feature === pickedFeature;
    tile.classList.toggle('dimmed', pickedFeature !== null && !has);
  }
}

/**
 * Put each area and tile of the Console's map where renderConsole placed it
 * (SP-333): its data-x, data-y, data-w / data-size and data-fade become CSS
 * values (--at-x and the rest), because the page's rules forbid a style attribute in the HTML itself.
 */
function placeOnMap() {
  const put = { x: '--at-x', y: '--at-y', w: '--at-w', h: '--at-h', size: '--at-size', fade: '--at-fade', glideFrom: '--glide-from', glideTo: '--glide-to' };
  for (const el of main.querySelectorAll('.console-map [data-x]')) {
    for (const [key, prop] of Object.entries(put)) if (el.dataset[key] !== undefined) el.style.setProperty(prop, el.dataset[key]);
    if (el.dataset.glideMs !== undefined) el.style.setProperty('--glide-ms', `${el.dataset.glideMs}ms`);
  }
}

/** One pulse of the Building area, lighter to darker and back, in app.css's area-pulse (two 4s halves). */
const PULSE_MS = 8000;

/**
 * Keep each glide area's `running` class in step with the last GET
 * /pipeline read: Building with Build (SP-365), In review with Review
 * (SP-366). On, its tiles glide toward its exit (and Building's background
 * pulses, app.css); off, or the answer unreadable, it is still. The pulse is
 * set to the clock's place in its cycle, so the minute's redraw does not restart it.
 */
function showLanesRunning() {
  const running = runningAreas(lastPipeline());
  for (const status of Object.keys(GLIDE_AREAS)) {
    const area = main.querySelector(`.console-map .map-area[data-area="${status}"]`);
    if (!area) continue;
    if (status === GLIDE_AREA) area.style.setProperty('--pulse-delay', `-${Date.now() % PULSE_MS}ms`);
    area.classList.toggle('running', running.includes(status));
  }
}
document.addEventListener(PIPELINE_READ, showLanesRunning);

/** How long a tile takes to slide, fade in or fade out (SP-335): app.css's tile-moving, tile-arriving and tile-leaving. */
const SLIDE_MS = 450;

/** A map tile's id across redraws: its ticket's address, or its area for a "+N More" tile. */
const tileKey = (el) => (el.classList.contains('more') ? `more|${el.dataset.stage}` : el.getAttribute('href'));

/**
 * Every tile on the Console's map with its place in pixels from the map's
 * corner, or null when the page is not showing the map (its first draw).
 * Measured from the map, not the window, so a scroll the redraw loses and
 * keepPlace puts back moves no tile.
 */
function mapTiles() {
  const map = main.querySelector('.console-map');
  if (!map) return null;
  const box = map.getBoundingClientRect();
  return {
    box,
    tiles: [...map.querySelectorAll('.tile')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: tileKey(el), x: r.left - box.left, y: r.top - box.top, w: r.width, el };
    }),
  };
}

/** True when the browser asks for reduced motion: then every redraw places tiles at once. */
const stillPlease = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/**
 * Show the work move (SP-335): each tile whose place changed since `before`
 * (mapTiles, read just before the redraw) is drawn in its new place, offset
 * back to its old one, then let go so app.css's transition carries it home;
 * a ticket new to the board fades in; one gone from it fades out where it
 * was, as its old tile laid over the map. Nothing moves on the page's first
 * draw or when reduced motion is asked for.
 */
function slideTiles(before) {
  const after = mapTiles();
  if (!before || !after || stillPlease()) return;
  const { moved, added, gone } = tileMoves(before.tiles, after.tiles);
  const now = new Map(after.tiles.map((t) => [t.id, t.el]));
  const was = new Map(before.tiles.map((t) => [t.id, t]));
  for (const id of added) now.get(id)?.classList.add('tile-arriving');
  const map = main.querySelector('.console-map');
  const { width, height } = after.box;
  for (const { id } of gone) {
    const { el, x, y, w } = was.get(id);
    if (!width || !height) break;
    el.classList.remove('tile-moving', 'tile-arriving');
    el.classList.add('tile-leaving');
    el.style.removeProperty('transform');
    el.style.setProperty('--at-x', String(x / width));
    el.style.setProperty('--at-y', String(y / height));
    el.style.setProperty('--at-size', String(w / width));
    el.setAttribute('aria-hidden', 'true');
    el.inert = true;
    map.append(el);
    setTimeout(() => el.remove(), SLIDE_MS + 100);
  }
  if (!moved.length) return;
  const moving = moved.map(({ id, dx, dy }) => {
    const el = now.get(id);
    el.style.setProperty('transform', `translate(${-dx}px, ${-dy}px)`);
    return el;
  });
  // Lay the offset out before letting it go, so the transition starts from the old place.
  map.getBoundingClientRect();
  for (const el of moving) {
    el.classList.add('tile-moving');
    el.style.removeProperty('transform');
    setTimeout(() => el.classList.remove('tile-moving'), SLIDE_MS + 100);
  }
}

/**
 * Make each arrow on the map open the route-help dialog (SP-685): a click, or
 * Enter or Space on a focused arrow, shows that route's title and help; a
 * route link inside the help swaps the dialog to that route. Closing it puts
 * the focus back on the arrow that opened it.
 */
function wireRouteHelp() {
  const dialog = main.querySelector('dialog.route-help');
  if (!dialog) return;
  const title = dialog.querySelector('h2');
  const text = dialog.querySelector('.route-help-text');
  const show = (name) => {
    const route = MAP_DETOURS.find((d) => routeName(d) === name);
    if (!route) return;
    title.textContent = name;
    text.innerHTML = routeHelpHtml(route);
    for (const b of text.querySelectorAll('.route-link')) b.addEventListener('click', () => { show(b.dataset.route); title.focus(); });
  };
  let opener = null;
  const open = (arrow) => {
    opener = arrow;
    show(`${arrow.dataset.from} → ${arrow.dataset.to}`);
    if (!dialog.open) dialog.showModal();
  };
  for (const arrow of main.querySelectorAll('.map-detours .detour')) {
    arrow.addEventListener('click', () => open(arrow));
    arrow.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      open(arrow);
    });
  }
  dialog.addEventListener('close', () => opener?.focus());
}

/**
 * The tile popup (SP-686): one shared box that shows what a tile's hidden
 * `.tile-popup-text` holds (renderTilePopup). It opens about POPUP_DELAY_MS
 * after the mouse rests on a tile, or at once when a tile takes keyboard
 * focus; it closes when the mouse or focus leaves, or on Escape. Placed from
 * script (no inline style), below the tile, flipping above or to the left so
 * it stays whole on screen. A tap on a touch screen opens the ticket as ever.
 */
const POPUP_DELAY_MS = 300;
let popup = null;
let popupTimer = null;

function hidePopup() {
  clearTimeout(popupTimer);
  popupTimer = null;
  popup?.classList.remove('shown');
}

function showPopup(anchor) {
  const text = anchor.querySelector(':scope > .tile-popup-text') ?? anchor.closest('li')?.querySelector('.tile-popup-text');
  if (!text) return;
  if (!popup?.isConnected) {
    popup = document.createElement('div');
    popup.className = 'tile-popup';
    popup.setAttribute('role', 'tooltip');
    document.body.append(popup);
  }
  popup.innerHTML = text.innerHTML;
  popup.classList.add('shown');
  const a = anchor.getBoundingClientRect();
  const { width, height } = popup.getBoundingClientRect();
  const room = document.documentElement.clientWidth;
  const high = document.documentElement.clientHeight;
  const gap = 8;
  let top = a.bottom + gap;
  if (top + height > high) top = Math.max(gap, a.top - gap - height);
  let left = a.left;
  if (left + width > room - gap) left = Math.max(gap, room - gap - width);
  popup.style.setProperty('top', `${top + window.scrollY}px`);
  popup.style.setProperty('left', `${left + window.scrollX}px`);
}

/** Wire hover, focus and Escape on every tile and "+N More" list entry on the map. */
export function wireTilePopups() {
  hidePopup();
  const targets = main.querySelectorAll('.console-map a.tile, .console-map .more-list li, .lanes a.tile');
  for (const el of targets) {
    el.addEventListener('mouseenter', () => {
      clearTimeout(popupTimer);
      popupTimer = setTimeout(() => showPopup(el), POPUP_DELAY_MS);
    });
    el.addEventListener('mouseleave', hidePopup);
    el.addEventListener('focusin', () => { clearTimeout(popupTimer); showPopup(el); });
    el.addEventListener('focusout', hidePopup);
  }
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hidePopup(); });

/** The filing warnings the Console last showed: the beat redraws it every minute, so they stay until he leaves (SP-223, SP-669). */
let lastWarning = { unchecked: false, notUploaded: [] };

export async function drawConsole({ adding = false, filed = null, unchecked = false, uploaded = [], notUploaded = [] } = {}) {
  if (filed) lastWarning = { unchecked, notUploaded };
  else if (!refreshing) lastWarning = { unchecked: false, notUploaded: [] };
  const warned = filed || lastWarning.unchecked || lastWarning.notUploaded.length > 0;
  const [answer, colours] = await Promise.all([
    api('GET', '/in-flight'),
    api('GET', '/stage-colours').catch((err) => { if (err instanceof SignedOut) throw err; return null; }),
  ]);
  try { localStorage.setItem(VIEW_KEY, 'console'); } catch { /* the page still works; it is only not remembered */ }
  const looks = stageLooks(colours);
  const project = savedProject();
  // With All Projects remembered, Board and List are /board and /list, so a tab keeps it (SP-429).
  const all = project === ALL_PROJECTS && answer.projects.length > 0;
  const slug = all ? null : (answer.projects.some((p) => p.slug === project) ? project : answer.projects[0]?.slug);
  setTitle('Console · Tracker');
  // SP-383: only the picked project's tickets, everywhere on the page; a project no longer listed is let go.
  pickedProject = answer.projects.some((p) => p.slug === project) ? project : '';
  // A project filed into from the box becomes the remembered one (wireAddTask), so its name is kept with it for the header.
  const pickedName = answer.projects.find((p) => p.slug === pickedProject)?.name;
  if (pickedName) {
    try { localStorage.setItem(PROJECT_NAME_KEY, pickedName); } catch { /* the page still works; it is only not remembered */ }
    showProject();
  }
  const inProject = consoleForProject(answer, pickedProject);
  // SP-668: the Type, Started By and How It Ended picks Board and List keep (page-tasks.mjs pickedClass) filter the map too.
  const shown = { ...inProject, tickets: filterByClass([{ tickets: inProject.tickets }], pickedClass)[0].tickets };
  // The Topic picker offers the picked project's topics, or every project's, each naming its project (as on Board and List).
  const topics = (answer.topics ?? []).filter((t) => !pickedProject || t.project === pickedProject)
    .map((t) => (pickedProject ? { id: t.id, name: t.name } : t));
  // Where each tile was, read the moment before the map is drawn again (SP-335).
  const before = mapTiles();
  // SP-383: the row under the title holds the same filter bar as Board and List (Project, Topic, class filters, Search), then the Features key (SP-650: the pod is in the title row).
  main.innerHTML = `
    <div class="tasks-head title-row"><h1>Tasks</h1><button type="button" class="pipeline-pod" aria-haspopup="dialog" title="Open Pipeline Status"></button>${filed ? filedPod(filed, uploaded) : ''}${all || slug ? viewSwitch(slug, 'console') : ''}</div>
    <div class="toolbar tasks-bar">${renderFilterBar({
    project: renderProjectPicker(answer.projects, pickedProject, { all: true }),
    pickers: [renderTopicPicker(topics), renderClassFilters(answer.classes, pickedClass)],
    search: searchForm(''),
    after: renderFeatureKey(shown.tickets),
  })}</div>
    ${filedNote(warned, lastWarning.unchecked, lastWarning.notUploaded)}
    ${renderAddTask({ projects: answer.projects, project: pickedProject || null, projectName: answer.projects.find((p) => p.slug === pickedProject)?.name ?? 'All Projects' })}
    <dialog class="pipeline-status" aria-labelledby="pipeline-status-title">
      <form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <h2 id="pipeline-status-title">Pipeline Status</h2>
        <div class="pipeline-details"></div>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>
    </dialog>
    <dialog class="route-help" aria-labelledby="route-help-title">
      <form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <h2 id="route-help-title" tabindex="-1">Route Help</h2>
        <p class="route-help-text"></p>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>
    </dialog>
    ${shown.tickets.some((t) => t.status !== 'Live') ? '' : '<p class="quiet">Nothing is in flight.</p>'}
    ${renderConsole(shown, Date.now(), { running: runningAreas(lastPipeline()) })}`;
  // SP-669: the Add Task box, where Board and List have it; its redraws draw the Console again.
  wireAddTask(pickedProject || null, 'console', adding, inProject.tickets.map((t) => ({ ...t, projectName: answer.projects.find((p) => p.slug === t.project)?.name })));
  wireSuggestSide(pickedProject || null, 'console');
  wireFiledPod();
  wirePipeline();
  refreshPipeline();
  wireRouteHelp();
  wireTilePopups();
  // Picking a project draws the Console again for it, and Board and List open on it too (SP-668).
  main.querySelector('.project-picker select').addEventListener('change', (e) => {
    pickedProject = e.target.value;
    const picked = answer.projects.find((p) => p.slug === pickedProject);
    try {
      localStorage.setItem(PROJECT_KEY, picked ? picked.slug : ALL_PROJECTS);
      localStorage.setItem(PROJECT_NAME_KEY, picked ? picked.name : 'All Projects');
    } catch { /* the page still works; it is only not remembered */ }
    showProject();
    route();
  });
  // A class filter changed: keep it, and draw the Console again through it.
  for (const select of main.querySelectorAll('.class-filters select')) {
    select.addEventListener('change', () => {
      pickedClass[select.name] = select.value;
      drawConsole().catch((err) => (err instanceof SignedOut ? drawSignIn() : showError(err)));
    });
  }
  wireSearch();
  placeOnMap();
  showLanesRunning();
  for (const el of main.querySelectorAll('[data-stage]')) {
    const look = looks[el.dataset.stage];
    if (!look) continue;
    el.classList.add('coloured');
    el.style.setProperty('--stage-border', look.border);
    el.style.setProperty('--stage-tint', look.tint);
    el.style.setProperty('--stage-text', look.text);
  }
  // A click on a feature in the key dims every other tile; a second click on it shows them all again.
  for (const b of main.querySelectorAll('.feature-pick')) {
    b.addEventListener('click', () => {
      pickedFeature = pickedFeature === b.dataset.feature ? null : b.dataset.feature;
      showFeaturePick();
    });
  }
  slideTiles(before);
  showFeaturePick();
  putTrail([{ label: 'Tasks' }, { label: 'Console' }]);
}
