/**
 * The Console (/console): every ticket in flight, drawn as a map of stage areas, with its feature pick.
 *
 * Part of Dane's page: app.mjs is the entry the page loads, holds what
 * every page shares (signing in, the API call, the header, routing and the
 * message strip) and imports this file. Moved out of app.mjs unchanged
 * (Spirality SP-352), so a ticket that changes one page no longer edits the
 * same file as a ticket that changes another.
 */
import { stageLooks, renderConsole, consoleForProject, helpOf, renderFeatureKey, renderProjectPicker, renderFilterBar, renderTopicPicker, renderClassFilters, filterByClass, runningAreas, renderHangupStale, tileMoves, GLIDE_AREAS, GLIDE_AREA, PIPELINE_READ, placePopup, clearBoxPick, placeLinkIcon, linkIconSize, COPY_ICON } from './render.mjs';
import { keepHeld } from './page-dialog.mjs';
import { wireFilterFit } from './page-filter-fit.mjs';
import { main, refreshing, api, SignedOut, VIEW_KEY, PROJECT_KEY, PROJECT_NAME_KEY, savedProject, showProject, ALL_PROJECTS, setTitle, viewSwitch, tasksHeader, lastPipeline, drawSignIn, showError, wirePipeline, refreshPipeline, route } from './app.mjs';
import { pickedClass, searchForm, wireSearch, applyKeptFilters, heldTopic, wireKeptTopic, keepPickedFilters, copyText } from './page-tasks.mjs';
import { wireFiledPod, wireAddTask, wireSuggestSide } from './page-add-task.mjs';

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
 * Projects". It is the same remembered project List and Lanes use (SP-668):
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

/** One pulse of the Building area, lighter to darker and back, in app.css's area-pulse (two 2s halves). */
const PULSE_MS = 4000;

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
  // The icons were placed before the slide began; place them again once the tiles are home.
  setTimeout(() => placeLinks?.(), SLIDE_MS + 150);
}

/**
 * Make each arrow on the map, and the background of each stage, open the
 * route-help dialog (SP-685, SP-800): a click, or Enter or Space on a focused
 * arrow or stage name, shows that help's title and text; a link inside it
 * (another route, a stage or a loop) swaps the dialog to that help. A click on
 * a stage that is on a tile, a "+N More" box, a link icon or another control
 * is theirs and opens nothing here. Closing it puts the focus back on what
 * opened it.
 */
function wireRouteHelp() {
  const dialog = main.querySelector('dialog.route-help');
  if (!dialog) return;
  const title = dialog.querySelector('h2');
  const text = dialog.querySelector('.route-help-text');
  const show = (name) => {
    const help = helpOf(name);
    if (!help) return;
    title.textContent = help.title;
    text.innerHTML = help.html;
    for (const b of text.querySelectorAll('.route-link')) b.addEventListener('click', () => { show(b.dataset.route ?? b.dataset.help); title.focus(); });
  };
  let opener = null;
  const open = (name, from) => {
    opener = from;
    show(name);
    if (!dialog.open) dialog.showModal();
  };
  for (const arrow of main.querySelectorAll('.map-detours .detour')) {
    arrow.addEventListener('click', () => open(`${arrow.dataset.from} → ${arrow.dataset.to}`, arrow));
    arrow.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      open(`${arrow.dataset.from} → ${arrow.dataset.to}`, arrow);
    });
  }
  for (const area of main.querySelectorAll('.map-area')) {
    const name = area.querySelector('.stage-name');
    area.addEventListener('click', (e) => {
      // A tile, "+N More", a link icon or any other control answers for itself; the stage's own name button is the one control that opens the stage.
      const own = e.target.closest('a, summary, details, button, input, select, textarea, .tile, .link-icon');
      if (own && own !== name) return;
      open(area.dataset.area, name);
    });
  }
  dialog.addEventListener('close', () => opener?.focus({ preventScroll: true }));
}

/**
 * The link icons on the Queued area (SP-780, renderLinkIcon): put each one
 * where placeLinkIcon says (the middle of its gap, or its tile's top left
 * corner), measured from the drawn tiles, and again whenever the map
 * changes size (the tiles scale with the window). Sets --link-x, --link-y and
 * --link-size on the button, because the page's rules forbid a style attribute
 * in the HTML itself. A click, or Enter or Space, opens the box saying why
 * (dialog.link-why) and Closing it puts the focus back on the icon. While the
 * cursor or the focus is on an icon, the tiles it joins are outlined.
 */
let linkResize = null;
/** Places the link icons again; set by wireLinkIcons, called when a slide ends. */
let placeLinks = null;
function wireLinkIcons() {
  linkResize?.disconnect();
  linkResize = null;
  const icons = [...main.querySelectorAll('.console-map .link-icon')];
  const tileOf = (box, id) => box.querySelector(`a.tile[href="/t/${CSS.escape(id)}"]`);
  const place = () => {
    for (const icon of icons) {
      const box = icon.closest('.tiles');
      const origin = box.getBoundingClientRect();
      const rel = (r) => ({ left: r.left - origin.left, right: r.right - origin.left, top: r.top - origin.top, bottom: r.bottom - origin.top });
      const ids = icon.dataset.tiles.split(' ');
      const tiles = (icon.dataset.link === 'gap' ? ids : ids.slice(0, 1)).map((id) => tileOf(box, id)).filter(Boolean);
      if (!tiles.length) continue;
      const size = linkIconSize(Math.min(...tiles.map((t) => t.getBoundingClientRect().width)));
      const spot = placeLinkIcon({ kind: icon.dataset.link, size, tiles: tiles.map((t) => rel(t.getBoundingClientRect())) });
      if (!spot) continue;
      icon.style.setProperty('--link-size', `${size}px`);
      icon.style.setProperty('--link-x', `${spot.x}px`);
      icon.style.setProperty('--link-y', `${spot.y}px`);
      icon.classList.add('placed');
    }
  };
  place();
  placeLinks = icons.length ? place : null;
  const map = main.querySelector('.console-map');
  if (map && icons.length && typeof ResizeObserver === 'function') {
    // The observer also fires once by itself on observe(), while a slide may have
    // started: tiles then measure at their OLD places. Only a real size change
    // places again, and never mid-slide; slideTiles places once more when it ends.
    let lastW = map.clientWidth;
    let lastH = map.clientHeight;
    linkResize = new ResizeObserver(() => {
      const w = map.clientWidth;
      const h = map.clientHeight;
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      if (!map.querySelector('.tile-moving')) place();
    });
    linkResize.observe(map);
  }

  const dialog = main.querySelector('dialog.link-why');
  if (!dialog) return;
  const text = dialog.querySelector('.link-why-body');
  let opener = null;
  // Across the whole map: a link may join a tile in another stage.
  const joined = (icon) => icon.dataset.tiles.split(' ').map((id) => tileOf(icon.closest('.console-map') ?? main, id)).filter(Boolean);
  const outline = (icon, on) => { for (const tile of joined(icon)) tile.classList.toggle('link-joined', on); };
  for (const icon of icons) {
    icon.addEventListener('click', () => {
      opener = icon;
      text.innerHTML = icon.querySelector('.link-why-text').innerHTML;
      if (!dialog.open) dialog.showModal();
    });
    icon.addEventListener('mouseenter', () => outline(icon, true));
    icon.addEventListener('mouseleave', () => outline(icon, false));
    icon.addEventListener('focus', () => outline(icon, true));
    icon.addEventListener('blur', () => outline(icon, false));
  }
  dialog.addEventListener('close', () => opener?.focus());
}

/**
 * The tile popup (SP-686): one shared box that shows what a tile's hidden
 * `.tile-popup-text` holds (renderTilePopup). It opens about POPUP_DELAY_MS
 * after the mouse rests on a tile, or at once when a tile takes keyboard
 * focus; it closes when the mouse or focus leaves, or on Escape. Placed from
 * script (no inline style), above the tile, clear of the cursor, their left
 * edges in line; below it when there is no room (placePopup). A tap on a touch screen opens the ticket as ever.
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
  const screen = { top: Math.max(0, document.querySelector('body > header').getBoundingClientRect().bottom), width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  const { top, left } = placePopup(a, popup.getBoundingClientRect(), screen);
  popup.style.setProperty('top', `${top + window.scrollY}px`);
  popup.style.setProperty('left', `${left + window.scrollX}px`);
}

/** Wire hover, focus and Escape on every tile and "+N More" list entry on the map. */
export function wireTilePopups() {
  hidePopup();
  const targets = main.querySelectorAll('.console-map a.tile, .console-map .more-list li, .lanes a.tile, .group .hangup-mark');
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

/**
 * A green dot's dialog (SP-884): the task, why it waits and the prompt to
 * paste into Claude, from what renderHangupDot hid in the dot. Built when it
 * is first needed, inside `main`, so every page that draws the dot has it and
 * an open one holds the minute's redraw.
 */
function openHandRun(from) {
  hidePopup();
  let dialog = main.querySelector('dialog.hand-run-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.className = 'hand-run-dialog';
    dialog.setAttribute('aria-labelledby', 'hand-run-title');
    dialog.innerHTML = `<form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <h2 id="hand-run-title" tabindex="-1"></h2>
        <p class="hand-run-summary"></p>
        <h3>Why It Waits</h3>
        <p class="hand-run-reason"></p>
        <h3>Prompt for Claude</h3>
        <div class="hand-run-copy"><code></code><button type="button" class="action" aria-label="Copy Prompt" title="Copy Prompt">${COPY_ICON}</button></div>
        <p class="hand-run-said" role="status"></p>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>`;
    main.append(dialog);
    const copy = dialog.querySelector('.hand-run-copy button');
    copy.addEventListener('click', async () => {
      const said = dialog.querySelector('.hand-run-said');
      said.textContent = '';
      // The text box copyText falls back to must sit inside the dialog: a modal one makes the rest of the page unfocusable.
      const copied = await copyText(dialog.querySelector('.hand-run-copy code').textContent, copy, dialog);
      said.classList.toggle('failed', !copied);
      said.textContent = copied ? 'Prompt copied' : 'Prompt not copied';
    });
    // The browser puts the focus back on the tile, which would open its popup again.
    dialog.addEventListener('close', hidePopup);
  }
  const text = (name) => from.querySelector(`.hand-run-${name}`)?.textContent ?? '';
  dialog.querySelector('h2').textContent = text('title');
  dialog.querySelector('.hand-run-summary').textContent = text('summary');
  dialog.querySelector('.hand-run-summary').hidden = !text('summary');
  dialog.querySelector('.hand-run-reason').textContent = text('reason');
  dialog.querySelector('.hand-run-copy code').textContent = text('prompt');
  dialog.querySelector('.hand-run-said').textContent = '';
  if (!dialog.open) dialog.showModal();
}
// One listener for every page and every redraw. It runs before the page's own link handler, so the tile under the dot does not open the ticket.
document.addEventListener('click', (e) => {
  const from = e.target instanceof Element ? e.target.closest('.hangup-dot.hand-run, .hangup-open')?.querySelector('.hand-run-text') : null;
  if (!from) return;
  e.preventDefault();
  e.stopPropagation();
  openHandRun(from);
}, true);

// The keyboard's way to the same dialog, on a tile whose dot cannot be a button (a button cannot sit inside a link): P on the focused tile. The tile's popup and spoken label name it.
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'p' || e.ctrlKey || e.metaKey || e.altKey || !(e.target instanceof Element)) return;
  const from = e.target.matches('a.tile') ? e.target.querySelector('.hangup-dot.hand-run > .hand-run-text') : null;
  if (!from) return;
  e.preventDefault();
  openHandRun(from);
});

/** The filing warnings the Console last showed: the beat redraws it every minute, so they stay until he leaves (SP-223, SP-669). */
let lastWarning = { unchecked: false, notUploaded: [] };

export async function drawConsole({ adding = false, filed = null, unchecked = false, uploaded = [], notUploaded = [] } = {}) {
  if (filed) lastWarning = { unchecked, notUploaded };
  else if (!refreshing) lastWarning = { unchecked: false, notUploaded: [] };
  const warned = filed || lastWarning.unchecked || lastWarning.notUploaded.length > 0;
  const [answer, colours] = await Promise.all([
    api('GET', '/in-flight'),
    api('GET', '/stage-colours').catch((err) => { keepHeld(err); if (err instanceof SignedOut) throw err; return null; }),
  ]);
  try { localStorage.setItem(VIEW_KEY, 'console'); } catch { /* the page still works; it is only not remembered */ }
  const looks = stageLooks(colours);
  const project = savedProject();
  // With All Projects remembered, List and Lanes are /list and /lanes, so a tab keeps it (SP-429).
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
  // The Topic picker offers the picked project's topics, or every project's, each naming its project (as on List and Lanes).
  const topics = (answer.topics ?? []).filter((t) => !pickedProject || t.project === pickedProject)
    .map((t) => (pickedProject ? { id: t.id, name: t.name } : t));
  // SP-737: the choices kept in the browser fill the filters before the map is narrowed.
  applyKeptFilters(answer.classes, topics);
  // SP-668: the Type, Started By and How It Ended picks List and Lanes keep (page-tasks.mjs pickedClass) filter the map too.
  const shown = { ...inProject, tickets: filterByClass([{ tickets: inProject.tickets }], pickedClass)[0].tickets };
  // Where each tile was, read the moment before the map is drawn again (SP-335).
  const before = mapTiles();
  // The standard Tasks header (SP-732); its filter bar is List and Lanes' (SP-383), then the Features key.
  main.innerHTML = `${tasksHeader({
    step: 'Console',
    tabs: all || slug ? viewSwitch(slug, 'console') : '',
    projects: answer.projects,
    project: pickedProject || null,
    projectName: answer.projects.find((p) => p.slug === pickedProject)?.name ?? 'All Projects',
    filters: renderFilterBar({
      project: renderProjectPicker(answer.projects, pickedProject, { all: true }),
      pickers: [renderTopicPicker(topics, heldTopic()), renderClassFilters(answer.classes, pickedClass)],
      search: searchForm(''),
      after: renderFeatureKey(shown.tickets),
    }),
    filed,
    uploaded,
    warned,
    unchecked: lastWarning.unchecked,
    notUploaded: lastWarning.notUploaded,
  })}
    <dialog class="route-help" aria-labelledby="route-help-title">
      <form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <h2 id="route-help-title" tabindex="-1">Route Help</h2>
        <p class="route-help-text"></p>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>
    </dialog>
    <dialog class="link-why" aria-labelledby="link-why-title">
      <form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <h2 id="link-why-title" tabindex="-1">Why It Waits</h2>
        <div class="link-why-body"></div>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>
    </dialog>
    ${shown.tickets.some((t) => t.status !== 'Live') ? '' : '<p class="quiet">Nothing is in flight.</p>'}
    ${renderHangupStale(answer.hangupsCheckedAt)}
    ${renderConsole(shown, Date.now(), { running: runningAreas(lastPipeline()) })}`;
  // SP-669: the Add Task box, where List and Lanes have it; its redraws draw the Console again.
  wireAddTask(pickedProject || null, 'console', adding, inProject.tickets.map((t) => ({ ...t, projectName: answer.projects.find((p) => p.slug === t.project)?.name })));
  wireSuggestSide(pickedProject || null, 'console');
  wireFiledPod();
  wirePipeline();
  refreshPipeline();
  wireRouteHelp();
  wireTilePopups();
  // Picking a project draws the Console again for it, and List and Lanes open on it too (SP-668).
  main.querySelector('.project-picker select').addEventListener('change', (e) => {
    pickedProject = e.target.value;
    // The Console keeps its address when its project changes, so a pick in the Add Task box is dropped here (SP-748).
    clearBoxPick();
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
      keepPickedFilters();
      drawConsole().catch((err) => (err instanceof SignedOut ? drawSignIn() : showError(err)));
    });
  }
  wireKeptTopic();
  wireSearch();
  // SP-771: when the bar cannot fit one row, the pickers and the Features key fold into the Filters panel (Alphire UX 8.10).
  wireFilterFit({
    key: 'console',
    fold: ['.project-picker', '.topic-picker', '.class-filters', '.feature-key'],
    clear: () => {
      // Every picker back to Any, the Search box empty, and All Projects; the Features key is a dimmer, not a filter, so it stays.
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
        drawConsole().catch((err) => (err instanceof SignedOut ? drawSignIn() : showError(err)));
      }
    },
  });
  placeOnMap();
  showLanesRunning();
  wireLinkIcons();
  for (const el of main.querySelectorAll('[data-stage]')) {
    const look = looks[el.dataset.stage];
    if (!look) continue;
    el.classList.add('coloured');
    el.style.setProperty('--stage-border', look.border);
    el.style.setProperty('--stage-tint', look.tint);
    el.style.setProperty('--stage-text', look.text);
    // SP-776: the ribbon of a tile that is not Live fills with the stage's colour, stronger the longer it sits.
    const facts = el.closest('.tile-facts');
    if (facts?.dataset.fill !== undefined) {
      facts.classList.add('filled');
      facts.style.setProperty('--ribbon-colour', look.border);
      facts.style.setProperty('--ribbon-fill', facts.dataset.fill);
    }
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
}
