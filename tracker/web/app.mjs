/**
 * Dane's page (docs/TRACKER_MVP.md, "Dane's page"): sign in, see what waits
 * on you, open a ticket, answer it, change its priority, tags, assignee,
 * status, name or description (a person only), pick a project, see that project's
 * whole queue as a list or in lanes, see one project's details, add,
 * change or delete a project (a person only), file a new request from the
 * Tasks page's Add Task box, copy a ticket into another
 * project, choose a colour for each stage on the Settings page, read the
 * Reporting page's figures, see and invite people on the Users page
 * (a person only), and search every ticket from the Tasks page's Search field. Plain browser
 * JavaScript, no packages,
 * no build step; tracker/server.mjs serves it.
 *
 * This file is the entry the page loads and holds what every page shares:
 * signing in, the API call, the header, routing and the message strip. Each
 * page lives in its own file beside it (page-tasks.mjs, page-ticket.mjs,
 * page-console.mjs, page-add-task.mjs, page-reporting.mjs,
 * page-settings.mjs, page-projects.mjs, page-users.mjs, page-docs.mjs,
 * page-topics.mjs), which this file imports and which import what they
 * share from it (SP-352), so two tickets changing two pages no longer edit
 * one file.
 *
 * Every word of ticket text reaches the page through render.mjs, which
 * escapes it. Anything else drawn here is either these files' own fixed
 * wording or passed through escapeHtml.
 *
 * Signing in is the person's email and password. The server answers with
 * a 30-day session cookie this script cannot read, so a pinned tab stays
 * signed in and nothing secret is kept in local storage. Every write says
 * `content-type: application/json`, which the server requires of a cookie's
 * writes. "Sign out" ends the session at the server. "Forgot password?"
 * asks for a reset link by email.
 *
 * `/set-password?link=<token>` is the one view drawn without signing in:
 * an emailed link's own page. The link's token is sent only in a JSON body,
 * never in an address.
 */
import { forgetBoxPick, PIPELINE_READ, escapeHtml, renderTrail, tabTitle, bellColour, bellCount, faviconBadge, busLink, linkProblem, passwordProblem, renderPasswordSet, renderSetPassword, renderSignIn, renderForgot, redrawHold, drawnChoice, renderPipelinePod, renderPipelineDetails, renderStageOverlay, stageLiveLine, pipelinePodLabel, renderHealth, healthLines, lowerMeridiem, renderMessage, waitingTotal, renderProductionSqlBanner, renderOfflineStrip, syncHangupStale, filterWaiting, validWaitingChoices, renderWaitingFilters, renderWaitingNoMatch, renderSavedCard, MESSAGE_CLOSES_MS, SAVED_CARD_MS } from './render.mjs';
import { field, drawSetupNew, drawSetup, drawProjects, drawCreateProject, drawEditProject, drawProjectDetails, drawProjectOverview } from './page-projects.mjs';
import { drawSearch, drawTasks, drawProject, sortableTables, sorted, fillStage, clearTicks } from './page-tasks.mjs';
import { openAddTask, ADD_TASK_BUTTON, renderAddTask, wireAddTask, wireSuggestSide, filedPod, filedNote, wireFiledPod } from './page-add-task.mjs';
import { drawConsole } from './page-console.mjs';
import { drawTicket } from './page-ticket.mjs';
import { isAsking, closeAsk, markTimed, giveUpIfAsking, leavingPage, HeldByQuestion } from './page-dialog.mjs';
import { drawReporting, reportingAsks } from './page-reporting.mjs';
import { drawUsage } from './page-usage.mjs';
import { drawSettings } from './page-settings.mjs';
import { drawUsers } from './page-users.mjs';
import { docAt, commandAt, underDocs, drawDocs, drawCommand, drawDoc } from './page-docs.mjs';
import { drawTopics } from './page-topics.mjs';
import { drawMlist, phoneLayout } from './page-mlist.mjs';
import { wireMenu } from './page-menu.mjs';

/** Where an earlier version of the page kept a pasted token; removed on load, never read. */
const OLD_TOKEN_KEY = 'tracker-token';
/** List, lanes or console: the last one opened, so "Tasks" in the header opens it again. */
export const VIEW_KEY = 'tracker-view';
/** The selected project: the one "Tasks" in the header opens. */
export const PROJECT_KEY = 'tracker-project';
/** The selected project's name, shown in the header beside the person signed in. */
export const PROJECT_NAME_KEY = 'tracker-project-name';
/**
 * What the saved project holds when All Projects was picked last on List or
 * Lanes: never a slug (a slug is letters, digits and dashes), so the two
 * cannot be mistaken. All Projects' own address is `/list` or `/lanes` with
 * no project. Kept here, beside PROJECT_KEY, so every page reads it the same.
 */
export const ALL_PROJECTS = '*';
/** The Add Task box's text while it is being typed, so a sign-out or a reload does not lose it. */
export const DRAFT_KEY = 'tracker-request-draft';
/** The Add Task box's title toggle, Suggest a Title or Write My Own Title, kept beside the draft; it outlives a filing. */
export const TITLE_MODE_KEY = 'tracker-request-title-mode';
/** The Suggest Next Tasks box's order, ticks and filed tickets, per project (SP-251), so a redraw or a retry keeps them. */
export const SUGGEST_STATE_KEY = 'tracker-suggest-next';
/** The Suggest Next Tasks box's picked type, per project. */
export const SUGGEST_TYPE_KEY = 'tracker-suggest-next-type';
/** The Suggest Next Tasks box's picked answer, Tasks or Map, per project. */
export const SUGGEST_SHAPE_KEY = 'tracker-suggest-next-shape';
/** The Suggest Next Tasks box's typed guidance, per project. */
export const SUGGEST_GUIDANCE_KEY = 'tracker-suggest-next-guidance';
/** Whether a project's next-tasks runs leave out the operator's own steps. */
export const SUGGEST_LEAVE_KEY = 'tracker-suggest-next-leave-out';
/** The side the Add Task box's Suggest button shows (SP-303): '1' shows Suggest Next Tasks in the box, anything else the Add Task form. */
export const SUGGEST_SWITCH_KEY = 'tracker-add-task-suggest';
export const main = document.getElementById('main');
const who = document.getElementById('who');
const headerProject = document.getElementById('project');
const signOut = document.getElementById('sign-out');
const bell = document.getElementById('bell');
const bellNumber = document.getElementById('bell-count');
const busCount = document.getElementById('bus');
const health = document.getElementById('health');
const siteNav = document.querySelector('header nav.site');
const menuToggle = document.getElementById('menu-toggle');
export let me = null;

/**
 * How often the page reads again: the waiting count in the tab title, and
 * the open page itself (Waiting on you, a list or lanes, a ticket), which
 * is drawn again when what it was drawn from has changed.
 */
const REFRESH_EVERY_MS = 60_000;
/**
 * A setup page reads again far sooner: a step can finish in seconds, and he
 * is watching it. Only while the page says it follows (setupFollows).
 */
const SETUP_REFRESH_EVERY_MS = 4_000;
/** How often GET /pipeline is read again: the Tasks page's pod (SP-168) and, on every page, the header's health lines (SP-218). */
const PIPELINE_REFRESH_EVERY_MS = 60_000;
/** The title the page itself asks for, and the last waiting count read (null: none yet). */
let pageTitle = 'Tracker';
let waitingCount = null;

/** Every GET of the draw under way, as path -> its answer in JSON; null between draws. */
let recording = null;
/** The page showing, if it is one that keeps itself current: its address and what it was drawn from. */
let lastDrawn = null;
/** Draws and writes under way; a beat never redraws over either. */
let drawing = 0;
let writing = 0;
/** True while a beat is redrawing the page, so the draw does not jump to the reply box again. */
export let refreshing = false;

export function setTitle(title) {
  pageTitle = title;
  document.title = tabTitle(waitingCount, pageTitle);
}

/** Colour the header bell and show the count beside it, from the last count read; before any read it stays grey with no number. */
function showBell() {
  bell.dataset.colour = bellColour(waitingCount);
  bellNumber.textContent = bellCount(waitingCount);
  bellNumber.hidden = !bellNumber.textContent;
  const label = waitingCount > 0 ? `${waitingCount} Waiting on You` : 'Waiting on You';
  bell.title = label;
  bell.setAttribute('aria-label', label);
}

/** The plain icon's address, and the page's icon link. */
const PLAIN_ICON = '/web/icon.png';
let iconImage = null;

/** Put the Waiting on you count on the tab's icon: a round badge over the icon, or the plain icon when nothing waits. */
function showFavicon() {
  const link = document.querySelector('link[rel="icon"]');
  if (!link) return;
  const badge = faviconBadge(waitingCount);
  if (!badge) { link.href = PLAIN_ICON; return; }
  const draw = () => {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(iconImage, 0, 0, size, size);
    const r = 22;
    ctx.beginPath();
    ctx.arc(size - r, size - r, r, 0, Math.PI * 2);
    ctx.fillStyle = badge.colour;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${badge.text.length > 1 ? 24 : 32}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(badge.text, size - r, size - r + 2);
    link.href = canvas.toDataURL('image/png');
  };
  if (iconImage) { draw(); return; }
  const img = new Image();
  img.onload = () => { iconImage = img; if (faviconBadge(waitingCount)) showFavicon(); };
  img.src = PLAIN_ICON;
}

/** Draw the red Production SQL banner above the page, or hide it when no project has changes waiting. */
function showProductionSql(list) {
  const box = document.getElementById('production-sql');
  box.innerHTML = renderProductionSqlBanner(list);
  box.hidden = !box.innerHTML;
}

/** Read the waiting count again and put it in the tab title and the bell. A failed read leaves both alone. */
async function refreshCount() {
  if (!me) return;
  try {
    const answer = await api('GET', '/waiting');
    waitingCount = waitingTotal(answer);
    showProductionSql(answer.productionSql);
  } catch (err) {
    if (err instanceof SignedOut) drawSignIn();
    return;
  }
  document.title = tabTitle(waitingCount, pageTitle);
  showBell();
  showFavicon();
  await refreshBus();
}

/** The last bus answer read (GET /bus), or null before any. */
let busState = null;

/** Show the bus count in the header from the last answer read; nothing unseen, nothing shown. */
function showBus() {
  const link = me ? busLink(busState) : null;
  busCount.hidden = !link;
  if (!link) return;
  busCount.textContent = link.text;
  busCount.href = link.href;
  busCount.title = link.title;
  busCount.setAttribute('aria-label', link.title);
}

/**
 * Read the bus count again (Dane's choice D on the bus ticket). When the ticket open on the page is a
 * Team chat ticket with posts he has not seen, and the tab is in view, he is looking at them: mark
 * them seen, then read the count again. A failed read leaves the count alone.
 */
async function refreshBus() {
  if (!me) return;
  try {
    busState = await api('GET', '/bus');
    const open = ticketAt();
    // A tab in the background is not him looking: its posts stay counted.
    if (open && !document.hidden && busState.unseen.some((u) => u.id === open)) {
      await api('POST', `/tickets/${encodeURIComponent(open)}/seen`);
      busState = await api('GET', '/bus');
    }
  } catch (err) {
    if (err instanceof SignedOut) drawSignIn();
    return;
  }
  showBus();
}

/** A status as the contract writes it: "needs your input" -> "Needs your input". */
export const statusName = (s) => String(s ?? '').replace(/^./, (c) => c.toUpperCase());

/** A time in this computer's own time zone, with the zone named. */
export const when = (iso) => new Date(iso).toLocaleString(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

/** A time of day in this computer's own time zone, for the Pipeline Status pod, am/pm in lowercase (SP-222): "10:45 am". */
const clockTime = (iso) => lowerMeridiem(new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));

/** The last Pipeline Status answer read (GET /pipeline), or null before any or after a failed read. */
let pipelineState = null;
/** The stage whose panel is open over the Pipeline Status table (its id), and the table button that first opened it, or null. */
let stageOverlay = null;
/** Set by wirePipeline: puts a pop-up opened by hovering back inside the window after it changes size (SP-785). */
let keepHoverInWindow = null;
let movedAfterResize = null;
let leftWindow = null;
let stageOrigin = null;

/** When a failing stage's failures began, in the page's own time: "9:00 PM" today, "Nov 10, 9:00 PM" before. */
export const sinceTime = (iso) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? clockTime(iso)
    : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

/**
 * Read GET /pipeline again, on every page while signed in: it fills the
 * header's health lines (SP-218) and, when it is on the page, the Tasks
 * page's Pipeline Status pod (SP-168), at once from the last answer, so a
 * redraw never blanks it, then from a fresh read. A failed read says so in
 * the pod, shows no health line, and touches nothing else.
 */
export async function refreshPipeline() {
  if (!me) return;
  showPipeline();
  try {
    pipelineState = await api('GET', '/pipeline', undefined, { unrecorded: true });
  } catch (err) {
    if (err instanceof SignedOut) return;
    pipelineState = null;
  }
  showPipeline(true);
  // The Console's Building area follows each read (SP-365), between its own minute redraws.
  document.dispatchEvent(new Event(PIPELINE_READ));
}

/** The last Pipeline Status answer read, or null (before any, or after a failed read). */
export const lastPipeline = () => pipelineState;

/** The header's health lines from the last answer: one per failing stage, hidden when none is (or signed out). */
function showHealth() {
  const lines = me ? healthLines(pipelineState, sinceTime) : [];
  health.hidden = !lines.length;
  health.innerHTML = lines.length ? renderHealth(pipelineState, sinceTime) : '';
  // The red Pipeline Offline strip (SP-717) follows each read and goes when the pause ends.
  const strip = document.getElementById('pipeline-offline');
  strip.innerHTML = me ? renderOfflineStrip(pipelineState?.offline) : '';
  strip.hidden = !strip.innerHTML;
}

/** Draw the pod from the last answer; before the first read, it waits quietly. The dialog, when open, redraws with it. */
function showPipeline(read = false) {
  showHealth();
  const pod = main.querySelector('.pipeline-pod');
  if (!pod || (!pipelineState && !read)) return;
  pod.innerHTML = renderPipelinePod(pipelineState, clockTime, Date.now());
  pod.setAttribute('aria-label', pipelinePodLabel(pipelineState, clockTime));
  const dialog = main.querySelector('dialog.pipeline-status');
  if (dialog?.open) fillPipelineDialog(dialog);
}

/** Fill the Pipeline Status dialog's rows from the last answer read. */
function fillPipelineDialog(dialog) {
  const details = dialog.querySelector('.pipeline-details');
  const held = details.querySelector(':focus');
  const keep = held ? ['data-stage-open', 'data-stage-back'].map((a) => [a, held.getAttribute(a)]).find(([, v]) => v !== null) : null;
  // An open stage panel is drawn over the table, so the once-a-minute redraw keeps it (and the focus in it) as it is.
  details.innerHTML = renderPipelineDetails(pipelineState, when) + (stageOverlay ? renderStageOverlay(stageOverlay, stageLiveLine(pipelineState, stageOverlay, when)) : '');
  details.classList.toggle('stage-open', Boolean(stageOverlay));
  dialog.classList.toggle('stage-open', Boolean(stageOverlay));
  keepHoverInWindow?.();
  if (keep) details.querySelector(`[${keep[0]}="${keep[1]}"]`)?.focus();
  else if (stageOverlay && !held) details.querySelector('[data-stage-back]')?.focus();
}

/**
 * The pod is a button (SP-173): clicking it, or Enter or Space on it, opens
 * the Pipeline Status dialog from the last answer read. Escape or Close
 * shuts it, and focus goes back to the pod.
 */
export function wirePipeline() {
  const pod = main.querySelector('.pipeline-pod');
  const dialog = main.querySelector('dialog.pipeline-status');
  if (!pod || !dialog) return;
  // Resting the pointer on the pod opens it too (SP-687): after a short wait,
  // without the backdrop, just under the pod, and it stays while the pointer is
  // on the pod or the dialog, closing a moment after it has left both. Touch
  // has no hover, so a tap still opens it as a click.
  pod.removeAttribute('title');
  let openTimer = null;
  let hoverLeft = null;
  let closeTimer = null;
  const settle = () => { clearTimeout(openTimer); clearTimeout(closeTimer); };
  const hoverOpen = () => {
    clearTimeout(closeTimer);
    if (dialog.open) return;
    clearTimeout(openTimer);
    openTimer = setTimeout(() => {
      if (dialog.open) return;
      fillPipelineDialog(dialog);
      const box = pod.getBoundingClientRect();
      dialog.classList.add('hover');
      hoverLeft = null;
      dialog.style.top = `${box.bottom + 4}px`;
      dialog.style.left = `${box.left}px`;
      dialog.style.maxWidth = 'calc(100vw - 16px)';
      // Not in the top layer like showModal(), so lift it above the page's own stacked parts (List header 2, Console map 2+, tile pop-up 40) and below the banner (100).
      dialog.style.zIndex = '60';
      dialog.show();
      keepHoverInWindow();
    }, PIPELINE_HOVER_OPEN_MS);
  };
  // Keep the whole pop-up inside the window: it is wider than the pod, and fixed, so the page cannot scroll to a cut-off part.
  // Its left edge is the pod's, whatever the size, so it does not jump when a stage panel narrows it or Back widens it (SP-785).
  // The left edge is set when it opens and kept through every stage, swap and Back; it moves only if the box would run off the window.
  keepHoverInWindow = () => {
    if (!dialog.open || !dialog.classList.contains('hover')) return;
    hoverLeft = Math.max(8, Math.min(hoverLeft ?? pod.getBoundingClientRect().left, window.innerWidth - dialog.offsetWidth - 8));
    dialog.style.left = `${hoverLeft}px`;
  };
  // A stage panel changes the box's size under a resting pointer, and the browser may then say the pointer left it. That alone
  // must not start the close timer: it starts only once the pointer itself moves, and is then outside both (SP-785).
  let sizeChanged = false;
  document.removeEventListener('pointermove', movedAfterResize);
  movedAfterResize = (event) => {
    if (!sizeChanged || event.pointerType === 'touch') return;
    sizeChanged = false;
    if (!event.target.closest?.('.pipeline-pod, dialog.pipeline-status')) hoverClose();
  };
  document.addEventListener('pointermove', movedAfterResize);
  // A pointer that goes straight out of the browser window sends no further move: that is a leave, whatever the box did (SP-785).
  document.removeEventListener('pointerout', leftWindow);
  leftWindow = (event) => {
    if (event.relatedTarget || event.pointerType === 'touch') return;
    sizeChanged = false;
    hoverClose();
  };
  document.addEventListener('pointerout', leftWindow);
  const hoverClose = () => {
    clearTimeout(openTimer);
    if (!dialog.classList.contains('hover')) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => dialog.close(), PIPELINE_HOVER_CLOSE_MS);
  };
  for (const part of [pod, dialog]) {
    part.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') hoverOpen(); });
    part.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch' && !sizeChanged) hoverClose(); });
  }
  // A stage's name opens its panel over the table; the stage names inside it swap the panel; Back, or the first Escape, returns to the table with focus on the button that opened it.
  const closeStage = (dialog) => {
    const origin = stageOrigin;
    stageOverlay = null;
    stageOrigin = null;
    sizeChanged = dialog.classList.contains('hover');
    fillPipelineDialog(dialog);
    dialog.querySelector(`.pipeline-details th [data-stage-open="${origin}"]`)?.focus();
  };
  dialog.addEventListener('click', (event) => {
    const open = event.target.closest?.('[data-stage-open]');
    if (open) {
      stageOverlay = open.dataset.stageOpen;
      if (!stageOrigin) stageOrigin = stageOverlay;
      sizeChanged = dialog.classList.contains('hover');
      fillPipelineDialog(dialog);
      dialog.querySelector('[data-stage-back]')?.focus();
    } else if (event.target.closest?.('[data-stage-back]')) closeStage(dialog);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !stageOverlay) return;
    event.preventDefault();
    event.stopPropagation();
    closeStage(dialog);
  });
  pod.addEventListener('click', () => {
    settle();
    if (dialog.open && dialog.classList.contains('hover')) return;
    fillPipelineDialog(dialog);
    dialog.showModal();
  });
  dialog.addEventListener('close', () => {
    settle();
    stageOverlay = null;
    stageOrigin = null;
    const byHover = dialog.classList.contains('hover');
    dialog.classList.remove('hover');
    dialog.style.top = '';
    dialog.style.left = '';
    dialog.style.maxWidth = '';
    dialog.style.zIndex = '';
    if (!byHover) pod.focus();
  });
}

/** Quarter of a second on the pod before the pop-up opens; half a second off both before it closes (SP-687). */
const PIPELINE_HOVER_OPEN_MS = 250;
const PIPELINE_HOVER_CLOSE_MS = 500;

export class SignedOut extends Error {}

/** A refused call, carrying the HTTP status the tracker answered with. */
export class Refused extends Error {
  constructor(message, status, field = null, yourProjectsOnly = false) {
    super(message);
    this.status = status;
    this.field = field;
    // A 404 to someone who sees only their own projects: it may be there, on a project they are not on.
    this.yourProjectsOnly = yourProjectsOnly;
  }
}

/** Whether a refusal is the server's "not on a project you are on" 404 (server.mjs notFound). */
export const notOnProject = (err) => err instanceof Refused && err.status === 404 && err.yourProjectsOnly === true;

/**
 * The plain page a person gets for a ticket or project on a project they are
 * not a member of. The server answers a missing one and a hidden one with
 * the same words, so this page says both, and never shows the ticket.
 */
export function drawNotOnProject({ ticket = null, project = null }) {
  setTitle('Not on This Project · Tracker');
  const line = ticket != null
    ? `Ticket ${ticket} is on a project you are not a member of, or there is no such ticket.`
    : `You are not a member of the project ${project}, or there is no such project.`;
  main.innerHTML = `<h1>You Are Not on This Project</h1>
    <p>${escapeHtml(line)}</p>
    <p class="quiet">An admin can add you to a project from its page.</p>
    <p><a href="/projects">Back to Projects</a></p>`;
  putTrail([{ label: 'Projects', href: '/projects' }, { label: 'Not on This Project' }]);
}

/** True while the address is Reporting's own (not API Usage, under it). */
export const onReporting = () => location.pathname === '/reporting';

/** A read of a Reporting draw that a newer draw, or another page, took the place of: nobody is waiting for it, so nothing is drawn or said. */
export class LeftReporting extends Error {}

/** How long a `limited` read may take before it is given up: far longer than the slowest, short enough that "Loading…" never stays for good. */
const READ_TIMEOUT_MS = 20_000;

/**
 * Read `path`, giving up after `timeoutMs` and asking once more, since a
 * connection that stalled usually answers on a new one. Answers what api()
 * uses of a fetch: `ok`, `status` and `json()`, the body already here, so a
 * body that stalls is given up too. Only the reads that draw Reporting ask
 * for it (SP-863): every other read waits as long as its answer takes.
 */
export async function readWithin(path, options, timeoutMs = READ_TIMEOUT_MS) {
  for (let tries = 1; ; tries += 1) {
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetch(path, { ...options, signal });
      const text = await res.text();
      return { ok: res.ok, status: res.status, json: async () => JSON.parse(text) };
    } catch (err) {
      if (!signal.aborted) throw err;
      if (tries === 2) throw new Error('The tracker did not answer. Reload the page to try again.');
    }
  }
}

/** Call the tracker as the signed-in person. Answers the parsed JSON, or throws with the server's own message. */
export async function api(method, path, body, { unrecorded = false, limited = false } = {}) {
  const write = method !== 'GET' && method !== 'HEAD';
  // `unrecorded`: a read that is not what the page shows (the Pipeline Status pod), so a change in it never redraws the page.
  const reads = unrecorded ? null : recording;
  if (write) writing += 1;
  let res;
  try {
    res = await (limited && !write ? readWithin : fetch)(path, {
      method,
      credentials: 'same-origin',
      headers: write ? { 'content-type': 'application/json' } : {},
      body: write ? JSON.stringify(body ?? {}) : undefined,
    });
  } finally {
    if (write) writing -= 1;
  }
  if (res.status === 401) throw new SignedOut();
  let json = null;
  try { json = await res.json(); } catch { /* reported below */ }
  if (!res.ok) throw new Refused(json?.message ?? `the tracker answered ${res.status}.`, res.status, json?.field ?? null, json?.yourProjectsOnly === true);
  if (!json) throw new Error('the tracker answered with something that is not JSON.');
  // A timed redraw never replaces the page behind an open question: its reads end here, before anything is drawn from them.
  if (!write) giveUpIfAsking(reads);
  if (!write) reads?.set(path, JSON.stringify(json));
  return json;
}

/**
 * Upload one file to a ticket: the file itself as the body, its name and
 * type in headers (tracker/server.mjs, "attachments"). Answers the
 * attachment as listed, or throws with the server's own message. `to` is
 * another upload address taking the same body (a project's context
 * documents, `/projects/<slug>/docs`).
 */
export async function uploadFile(ticketId, file, to = `/tickets/${encodeURIComponent(ticketId)}/attachments`) {
  writing += 1;
  let res;
  try {
    res = await fetch(to, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(file.name),
        'x-file-type': file.type || 'application/octet-stream',
      },
      body: file,
    });
  } finally {
    writing -= 1;
  }
  if (res.status === 401) throw new SignedOut();
  let json = null;
  try { json = await res.json(); } catch { /* reported below */ }
  if (!res.ok) throw new Refused(json?.message ?? `the tracker answered ${res.status}.`, res.status);
  return json;
}

/** The largest file the tracker keeps (MAX_ATTACHMENT in tracker/store.mjs), checked here only to say so before sending it. */
export const MAX_FILE = 10 * 1024 * 1024;

/** A size in bytes in plain words: bytes, KB or MB. */
export function sizeOf(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The pictures a ticket page previews: the plain image kinds, never SVG (a picture that can carry a script). */
const PREVIEW_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** A ticket's attachments on its page: each by name and size, a link that downloads it, a picture also previewed. */
export function renderAttachments(t) {
  const files = t.attachments ?? [];
  if (!files.length) return '';
  const item = (a) => {
    const href = `/tickets/${encodeURIComponent(t.id)}/attachments/${encodeURIComponent(a.id)}`;
    return `<li>
        <a href="${href}" download="${escapeHtml(a.name)}">${escapeHtml(a.name)}</a> <span class="quiet">${escapeHtml(sizeOf(a.size))}</span>
        ${PREVIEW_TYPES.includes(a.type) ? `<a class="preview" href="${href}" download="${escapeHtml(a.name)}"><img src="${href}" alt="${escapeHtml(a.name)}"></a>` : ''}
      </li>`;
  };
  return `<section class="attachments"><h2>Attachments</h2><ul>${files.map(item).join('')}</ul></section>`;
}

/**
 * Call one of the tracker's no-sign-in calls: an emailed link's, signing
 * in or out, or "Forgot password?". Answers `{ ok, body }`: the parsed JSON, or the refusal's
 * `{ error, message }`. Throws only when the tracker could not be reached.
 */
async function linkCall(path, body) {
  const res = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* said below */ }
  return { ok: res.ok, body: json ?? { message: `the tracker answered ${res.status}.` } };
}

/** An emailed link's page: show its email, take a password (and a name, for an invite), use the link once. */
async function drawSetPassword() {
  me = null;
  lastDrawn = null;
  who.textContent = '';
  headerProject.hidden = true;
  signOut.hidden = true;
  bell.hidden = true;
  busCount.hidden = true;
  health.hidden = true;
  siteNav.hidden = true;
  menuToggle.hidden = true;
  document.querySelector('header').classList.remove('menu-open');
  setTitle('Set Your Password · Tracker');
  const link = new URLSearchParams(location.search).get('link') ?? '';
  const refused = (answer) => {
    main.innerHTML = `<h1>Set Your Password</h1><p class="error">${escapeHtml(linkProblem(answer.error) ?? answer.message)}</p>`;
  };
  const info = await linkCall('/account/link', { link });
  if (!info.ok) {
    refused(info.body);
    return;
  }
  const { purpose } = info.body;
  main.innerHTML = renderSetPassword(info.body);
  const form = main.querySelector('form.set-password');
  const note = form.querySelector('.note');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const value = (id) => form.querySelector(`#${id}`)?.value ?? '';
    const typed = { purpose, name: value('name'), password: value('password'), confirm: value('confirm') };
    const problem = passwordProblem(typed);
    note.className = problem ? 'note error' : 'note quiet';
    note.textContent = problem ?? 'Saving…';
    if (problem) return;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    let answer;
    try {
      answer = await linkCall('/account/set-password', { link, password: typed.password, ...(purpose === 'invite' ? { name: typed.name.trim() } : {}) });
    } catch {
      answer = { ok: false, body: { message: 'The tracker did not answer. Nothing was saved; try again.' } };
    }
    if (answer.ok) {
      main.innerHTML = renderPasswordSet(location.origin);
    } else if (linkProblem(answer.body.error)) {
      refused(answer.body);
    } else {
      button.disabled = false;
      note.className = 'note error';
      note.textContent = `Not saved: ${answer.body.message}`;
    }
  });
}

/** Put the trail at the top of the page just drawn: `steps` as renderTrail takes them. */
export function putTrail(steps) {
  main.insertAdjacentHTML('afterbegin', renderTrail(steps));
}

export function showError(err) {
  main.innerHTML = `<p class="error">${escapeHtml(err.message)}</p><p><a href="/">Back to Waiting on you</a></p>`;
}

/** Clear the header for a view drawn signed out. */
function signedOutHeader(title) {
  me = null;
  lastDrawn = null;
  waitingCount = null;
  showFavicon();
  who.textContent = '';
  headerProject.hidden = true;
  signOut.hidden = true;
  bell.hidden = true;
  busCount.hidden = true;
  health.hidden = true;
  siteNav.hidden = true;
  menuToggle.hidden = true;
  document.querySelector('header').classList.remove('menu-open');
  showProductionSql([]);
  setTitle(title);
}

export function drawSignIn(problem) {
  // The step that was running ended signed out; its progress line would never be replaced. The form's own line says what happened.
  clearMessage();
  signedOutHeader('Sign in · Tracker');
  // A question left open when the session ended is answered no: the sign-in form never draws under it.
  closeAsk();
  main.innerHTML = renderSignIn(problem);
  const form = main.querySelector('form.sign-in');
  const note = form.querySelector('.note');
  form.querySelector('button.forgot').addEventListener('click', () => {
    drawForgot(form.querySelector('#email').value.trim());
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    note.className = 'note quiet';
    note.textContent = 'Signing in…';
    let answer;
    try {
      answer = await linkCall('/signin', { email: form.querySelector('#email').value.trim(), password: form.querySelector('#password').value });
    } catch {
      answer = { ok: false, body: { message: 'The tracker did not answer. Try again.' } };
    }
    if (!answer.ok) {
      button.disabled = false;
      note.className = 'note error';
      note.textContent = answer.body.message;
      return;
    }
    await route();
    if (!me) drawSignIn('Signed in, but the tracker did not keep the sign-in. Check this browser allows cookies for this address.');
  });
}

/** "Forgot password?": ask for a reset link by email. The answer is the same whether or not the email has an account. */
function drawForgot(email) {
  signedOutHeader('Forgot password · Tracker');
  main.innerHTML = renderForgot(email);
  const form = main.querySelector('form.forgot');
  const note = form.querySelector('.note');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    let answer;
    try {
      answer = await linkCall('/account/forgot', { email: form.querySelector('#email').value.trim() });
    } catch {
      answer = { ok: false, body: { message: 'The tracker did not answer. Nothing was sent; try again.' } };
    }
    button.disabled = false;
    note.className = answer.ok ? 'note' : 'note error';
    note.textContent = answer.ok ? answer.body.sent : answer.body.message;
  });
}

/** The filing warnings Waiting on You last showed: the beat redraws it, so they stay until he leaves (SP-693). */
let lastWaitingWarning = { unchecked: false, notUploaded: [] };

/** Where Waiting on You keeps its filters in the browser. */
const WAITING_FILTERS_KEY = 'tracker-waiting-filters';
/** The filters held now: read from the browser once, then kept here so a redraw keeps them even when storage is off. */
let waitingChosen = null;

export async function drawWaiting({ filed = null, unchecked = false, uploaded = [], notUploaded = [] } = {}) {
  if (filed) lastWaitingWarning = { unchecked, notUploaded };
  else if (!refreshing) lastWaitingWarning = { unchecked: false, notUploaded: [] };
  const warned = filed || lastWaitingWarning.unchecked || lastWaitingWarning.notUploaded.length > 0;
  const [answer, { projects }] = await Promise.all([api('GET', '/waiting'), api('GET', '/projects')]);
  const { waiting, unsure, productionSql = [] } = answer;
  waitingCount = waitingTotal(answer);
  showProductionSql(productionSql);
  showBell();
  showFavicon();
  setTitle('Waiting on You · Tracker');
  const rows = (list) => list.map((t) => `
    <tr>
      <td class="project"><a class="project-link" href="/list/${encodeURIComponent(t.project)}">${logoOf({ logo: t.projectLogo })}${escapeHtml(t.projectName)}</a></td>
      <td class="status">${escapeHtml(statusName(t.status))}</td>
      <td><a href="/t/${encodeURIComponent(t.id)}">${escapeHtml(t.name)}</a> <span class="quiet">${escapeHtml(t.id)}</span></td>
      <td class="when">${escapeHtml(when(t.updatedAt))}</td>
    </tr>`).join('');
  const table = (list) => `<div class="table-wrap"><table class="tickets"><thead><tr><th>Project</th><th>Status</th><th>Ticket</th><th>Last Change</th></tr></thead><tbody>${rows(list)}</tbody></table></div>`;
  // SP-658: the filters run here, on the rows already loaded; the counts above stay the full count.
  // Kept in the browser: the first draw reads them, a choice no longer offered falls back to Any.
  const held = waitingChosen ?? keptFilters(WAITING_FILTERS_KEY);
  const chosen = validWaitingChoices(held, [...waiting, ...unsure]);
  waitingChosen = chosen;
  if (Object.keys(chosen).some((k) => chosen[k] !== (held?.[k] ?? ''))) keepFilters(WAITING_FILTERS_KEY, chosen);
  const lists = () => {
    const shownWaiting = filterWaiting(waiting, chosen);
    const shownUnsure = filterWaiting(unsure, chosen);
    const none = waiting.length ? renderWaitingNoMatch() : productionSql.length ? '' : '<p class="quiet">Nothing is waiting on you.</p>';
    const sqlRows = productionSql.map((p) => `
    <tr>
      <td class="project"><a class="project-link" href="/list/${encodeURIComponent(p.project)}">${logoOf({ logo: p.projectLogo })}${escapeHtml(p.projectName)}</a></td>
      <td class="status">Production SQL</td>
      <td>${escapeHtml(p.note || 'Database changes are waiting to run.')}${p.stale ? ' <span class="quiet">The check has stopped reporting.</span>' : ''}</td>
      <td class="when">${escapeHtml(when(p.at))}</td>
    </tr>`).join('');
    const sqlTable = productionSql.length ? `<div class="table-wrap"><table class="tickets"><thead><tr><th>Project</th><th>Status</th><th>What Is Waiting</th><th>Last Reported</th></tr></thead><tbody>${sqlRows}</tbody></table></div>` : '';
    return `
    ${sqlTable}
    ${shownWaiting.length ? table(shownWaiting) : none}
    ${shownUnsure.length ? `
      <h2>In Your Statuses but Not Assigned to You</h2>
      <p class="quiet">A hand-off that did not finish: the loop cannot tell whether these need you.</p>
      ${table(shownUnsure)}` : ''}`;
  };
  // The standard Tasks header (SP-733). The Add Task box covers every project, so it asks which one first (SP-693).
  main.innerHTML = `${tasksHeader({
    step: 'Waiting on You',
    title: 'Waiting on You',
    tabs: savedViewSwitch(projects),
    projects,
    project: null,
    projectName: 'All Projects',
    filters: waiting.length + unsure.length ? renderWaitingFilters([...waiting, ...unsure], chosen, statusName) : '',
    filed,
    uploaded,
    warned,
    unchecked: lastWaitingWarning.unchecked,
    notUploaded: lastWaitingWarning.notUploaded,
  })}
    <div class="waiting-lists">${lists()}</div>`;
  wireAddTask(null, 'waiting', false);
  wireSuggestSide(null, 'waiting');
  wireFiledPod();
  wirePipeline();
  refreshPipeline();
  const bar = main.querySelector('form.waiting-filters');
  const area = main.querySelector('.waiting-lists');
  const paint = () => {
    area.innerHTML = lists();
  };
  // One listener on the area, so Clear Filters works on the first draw and after every repaint.
  area.addEventListener('click', (e) => {
    if (!e.target.closest?.('.clear-filters')) return;
    e.preventDefault();
    Object.assign(chosen, { project: '', status: '', ticket: '', from: '', to: '' });
    if (bar) for (const el of bar.elements) el.value = '';
    keepFilters(WAITING_FILTERS_KEY, chosen);
    paint();
  });
  if (bar) {
    const read = () => {
      chosen.project = bar.elements.project.value;
      chosen.status = bar.elements.status.value;
      chosen.ticket = bar.elements.ticket.value;
      chosen.from = bar.elements.from.value;
      chosen.to = bar.elements.to.value;
      keepFilters(WAITING_FILTERS_KEY, chosen);
      paint();
    };
    bar.addEventListener('input', read);
    bar.addEventListener('change', read);
    bar.addEventListener('submit', (e) => e.preventDefault());
  }
}

/** The list's action icons: drawn here, never from ticket text. 24-unit outline icons. */
export const ICONS = Object.freeze({
  open: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  reply: '<path d="M4 5h16v11H9l-5 4z"/>',
  view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  delete: '<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>',
  answerIn: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  waiting: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  overview: '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M8 16v-3"/><path d="M12 16V8"/><path d="M16 16v-5"/>',
  website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z"/>',
  pullRequest: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="M13 3.5L10.5 6 13 8.5"/>',
});

/** One action icon: a link with its name as tooltip and for screen readers. Off-site links open a new tab. */
export function action(href, label, icon, offSite = false) {
  const target = offSite ? ' target="_blank" rel="noopener noreferrer"' : '';
  return `<a class="action" href="${escapeHtml(href)}" title="${label}" aria-label="${label}"${target}>`
    + `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg></a>`;
}

/** The same icon as a button, for an action that writes rather than goes somewhere. `data` is its own data-* attributes. */
export function actionButton(label, icon, data) {
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${escapeHtml(v)}"`).join('');
  return `<button type="button" class="action" title="${label}" aria-label="${label}"${attrs}>`
    + `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg></button>`;
}

/**
 * A list row's status icon, first in its Actions cell (SP-201): a green
 * check when his answer is in, a clock (a link to the ticket) when the
 * ticket waits on the person signed in, else an empty slot the same width,
 * so the icons after it line up down the column. Never both: an answered
 * ticket is not on Waiting on You.
 */
export function statusIcon(t) {
  const at = `/t/${encodeURIComponent(t.id)}`;
  if (t.answerIn || t.mergeStands) {
    // SP-285: a merge word that still stands is his answer too, the same check.
    const said = !t.answerIn && t.mergeStands ? 'Your Merge Word Stands' : 'Your Answer Is In';
    return `<span class="action status-icon answer-in-icon" role="img" title="${said}" aria-label="${said}">`
      + `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS.answerIn}</svg></span>`;
  }
  if (t.waiting) return action(at, 'Waiting on Your Response', ICONS.waiting);
  return '<span class="action status-icon empty" aria-hidden="true"></span>';
}

/** Only an http(s) address is ever drawn as a link or an image; anything else is not drawn. */
export const isWebAddress = (v) => typeof v === 'string' && /^https?:\/\//i.test(v);

/** A project's logo, drawn small, or nothing when it has none. */
export const logoOf = (p, cls = 'logo') => (isWebAddress(p.logo)
  ? `<img class="${cls}" src="${escapeHtml(p.logo)}" alt="" referrerpolicy="no-referrer">`
  : '');

/** A project's web address as a link that opens a new tab, or "none". */
export const addressOf = (p) => (isWebAddress(p.url)
  ? `<a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.url)}</a>`
  : '<span class="quiet">none</span>');

/** A GitHub repository's owner and name, the store's own shape; anything else is not drawn as a link. */
const isRepo = (v) => typeof v === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(v);

/** A project's GitHub repository as a link to it on GitHub that opens a new tab, or "none". */
export const repoOf = (p) => (isRepo(p.repo)
  ? `<a href="https://github.com/${escapeHtml(p.repo)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.repo)}</a>`
  : '<span class="quiet">none</span>');

/**
 * SP-737: a page's filter choices, kept in the browser under the `key` that
 * page passes (this file holds no page's name). Read gives `{}` when nothing
 * is kept or storage is off; save does nothing when storage is off, so the
 * page works and only forgets.
 */
export function keptFilters(key) {
  try {
    const kept = JSON.parse(localStorage.getItem(key));
    return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
  } catch { return {}; }
}

export function keepFilters(key, choices) {
  try { localStorage.setItem(key, JSON.stringify(choices)); } catch { /* the page still works; it is only not remembered */ }
}

/** The remembered project view, Lanes or List; a browser that will not keep it, or that last chose the Console or the Board (retired, SP-729), answers "list". */
export function savedView() {
  try {
    return localStorage.getItem(VIEW_KEY) === 'lanes' ? 'lanes' : 'list';
  } catch { return 'list'; }
}

/** The Tasks view "Tasks" in the header reopens: "console" when the Console was chosen last (SP-233), else savedView(). */
function savedTasksView() {
  try { if (localStorage.getItem(VIEW_KEY) === 'console') return 'console'; } catch { /* nothing remembered */ }
  return savedView();
}

/**
 * The Tasks page's view switch: the Console (every project), then List and
 * Lanes for project `slug`, `current` marked. A tab bar (UI_DOCTRINE 5,
 * SP-322) drawn as the last item of the Tasks title row, at its right-hand
 * end (SP-326): each tab is its own address, so a link with `aria-current`.
 * With no `slug` (All Projects, SP-402), List and Lanes are `/list` and
 * `/lanes`, with no project after them.
 */
export function viewSwitch(slug, current) {
  const at = (v) => (slug == null ? `/${v}` : `/${v}/${encodeURIComponent(slug)}`);
  const views = [['console', 'Console', '/console'], ['list', 'List', at('list')], ['lanes', 'Lanes', at('lanes')]];
  return `<nav class="tabs" aria-label="View">${views.map(([v, label, href]) => `<a href="${href}"${v === current ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}

/**
 * The standard header of every Tasks page (SP-732, docs/UI_DOCTRINE.md
 * section 4), so the pages cannot drift apart. Top to bottom: the trail,
 * "Tasks > <step>", with the Add Task button at its right; the title, the
 * Pipeline Stages pod and the view tabs; the Add Task box, shut; the filter
 * bar. The page's own content goes under it. `tabs` is viewSwitch's markup
 * and `filters` renderFilterBar's, left out (and its row with it) on a page
 * with nothing to filter; `project` is the Add Task box's, null when
 * it asks which. `filed`, `uploaded`, `warned`, `unchecked` and `notUploaded`
 * are what a filing just left (filedPod, filedNote). The page wires it, as it
 * wires its own content: wireAddTask, wireSuggestSide, wireFiledPod,
 * wirePipeline and refreshPipeline.
 */
export function tasksHeader({ step, title = 'Tasks', tabs, projects, project, projectName, filters = '', filed = null, uploaded = [], warned = filed, unchecked = false, notUploaded = [] }) {
  return `
    <div class="trail-row">${renderTrail([{ label: 'Tasks', href: '/tasks' }, { label: step }])}${ADD_TASK_BUTTON}</div>
    <div class="tasks-head title-row"><h1>${escapeHtml(title)}</h1><button type="button" class="pipeline-pod" aria-haspopup="dialog" title="Open Pipeline Status"></button>${filed ? filedPod(filed, uploaded) : ''}${tabs}</div>
    ${renderAddTask({ projects, project, projectName })}
    ${filedNote(warned, unchecked, notUploaded)}
    ${filters ? `<div class="toolbar tasks-bar">${filters}</div>` : ''}
    <dialog class="pipeline-status" aria-labelledby="pipeline-status-title">
      <form method="dialog">
        <button type="submit" class="close" aria-label="Close">×</button>
        <h2 id="pipeline-status-title">Pipeline Status</h2>
        <div class="pipeline-details"></div>
        <div class="row"><button type="submit" class="btn">Close</button></div>
      </form>
    </dialog>`;
}

/**
 * The view tabs on a Tasks page that is none of the views and belongs to no
 * one project (Waiting on You, Search; SP-733): none marked, leading to the
 * remembered project's views, or All Projects' when none of `projects` is it.
 */
export function savedViewSwitch(projects) {
  return viewSwitch(projects.find((p) => p.slug === savedProject())?.slug ?? null, null);
}

/** The selected project's slug, or null when none is remembered. */
export function savedProject() {
  try { return localStorage.getItem(PROJECT_KEY); } catch { return null; }
}

/**
 * The project a page that shows one project at a time draws (Docs, API
 * Usage): the remembered one, or the first when none is remembered or All
 * Projects is. Topics does not use it with All Projects remembered: it draws
 * every project (SP-789). The header names the project drawn, so with All Projects
 * remembered it never reads "All Projects" over one project's page; what is
 * remembered is left as it is, so Tasks still opens All Projects.
 */
export function projectToDraw(projects) {
  const project = projects.find((p) => p.slug === savedProject()) ?? projects[0];
  showProject(project.name);
  return project;
}

/**
 * Put the selected project's name in the header; none selected, nothing
 * shown. `drawn` names the project a page actually shows when that is not
 * the one remembered (projectToDraw).
 */
export function showProject(drawn = null) {
  let name = drawn;
  if (name == null) try { name = localStorage.getItem(PROJECT_NAME_KEY); } catch { /* nothing remembered */ }
  headerProject.textContent = name ?? '';
  headerProject.hidden = !name;
}

/** Underline the header link (or the bell, for Waiting on you) for the screen showing. */
function markNav(which) {
  for (const a of document.querySelectorAll('nav.site a')) a.classList.toggle('current', a.dataset.nav === which);
  bell.classList.toggle('current', which === 'waiting');
  if (which === 'waiting') bell.setAttribute('aria-current', 'page');
  else bell.removeAttribute('aria-current');
}

/** The page's own address, as the beat compares it. */
const here = () => location.pathname + location.search;
/** The ticket id a `/t/<id>` address opens, or null. */
const ticketAt = () => { const m = /^\/t\/([^/]+)$/.exec(location.pathname); return m ? decodeURIComponent(m[1]) : null; };
/** The project slug a `/list/<slug>` or `/lanes/<slug>` address opens, or null. */
const boardAt = () => { const m = /^\/(?:list|lanes)\/([^/]+)$/.exec(location.pathname); return m ? decodeURIComponent(m[1]) : null; };

/** Counts draws, so a late failure can tell whether a newer one has begun. */
let drawSeq = 0;

/**
 * Draw the page the address names. Waiting on you, a list or lanes and a
 * ticket keep themselves current (refreshPage): every read of their draw is
 * kept in `lastDrawn`. `place` is a beat's saved scroll and open sections
 * (keepPlace), put back the moment the page is drawn, before it is shown. A
 * beat's draw that fails leaves the page as it was, to try again next beat.
 * Answers true when the page was drawn, false when it said why it could not
 * (a step that shows its result after route() must not, then: SP-758).
 */
export async function route({ place = null } = {}) {
  const reads = new Map();
  drawing += 1;
  // A page opened anew starts with nothing said; a page that only read itself again keeps its message.
  if (!refreshing) clearMessage();
  // A question open over the old address is answered no, unless this is the timed refresh's own call (only it passes `place`), never the shared flag.
  const timed = place !== null;
  let leaving = false;
  if (!timed) {
    closeAsk();
    // The old page is on its way out: a question asked of it now answers no, and the timed redraw's reads are never taken for this draw's.
    leavingPage(true);
    leaving = true;
    recording = null;
  } else markTimed(reads);
  // Ticks on the List last through its own redraws, never a page opened anew (SP-854).
  if (!timed) clearTicks();
  // A pick made in the Add Task box lasts only while the address it was made on stays (SP-748).
  forgetBoxPick();
  // A draw that fails late speaks only if it is still the newest draw on the address it began on.
  const began = { seq: ++drawSeq, address: here() };
  // Whether this draw is Reporting's: its reads have a time limit, so they can fail long after he has moved on.
  let reportingDraw = onReporting();
  const asksBefore = reportingAsks();
  let signedIn = false;
  // Before anything is drawn, the sign-in form too: a phone opening /mlist signed out gets it at the phone's width.
  phoneLayout(location.pathname === '/mlist');
  try {
    if (location.pathname === '/set-password') {
      await drawSetPassword();
      return false;
    }
    me = await api('GET', '/me', undefined, { limited: reportingDraw });
    // Only the page's own reads are kept: who is signed in and the count are not what it shows.
    recording = reads;
    signedIn = true;
    who.textContent = `Signed in as ${me.name}`;
    signOut.hidden = false;
    bell.hidden = false;
    siteNav.hidden = false;
    menuToggle.hidden = false;
    showProject();
    // The health lines are on every page (SP-218): drawn from the last answer, read at once when there is none yet.
    if (pipelineState) showHealth();
    else refreshPipeline();
    // The Board is retired (SP-729): its old addresses open the List of the same project, or of All Projects.
    const retired = /^\/board(\/[^/]+)?$/.exec(location.pathname);
    if (retired) history.replaceState(null, '', `/list${retired[1] ?? ''}`);
    const ticket = /^\/t\/([^/]+)$/.exec(location.pathname);
    const project = /^\/(list|lanes)(?:\/([^/]+))?$/.exec(location.pathname);
    const projects = location.pathname === '/projects';
    const newProject = location.pathname === '/projects/new';
    const details = !newProject && /^\/projects\/([^/]+)$/.exec(location.pathname);
    const editProject = /^\/projects\/([^/]+)\/edit$/.exec(location.pathname);
    const overview = /^\/projects\/([^/]+)\/overview$/.exec(location.pathname);
    const tasks = location.pathname === '/tasks';
    const consolePage = location.pathname === '/console';
    const isNew = location.pathname === '/new';
    const settings = location.pathname === '/settings';
    // The API Usage report is under Reporting, so Reporting stays marked on it.
    const usagePage = location.pathname === '/reporting/usage';
    const reporting = location.pathname === '/reporting' || usagePage;
    const usersPage = location.pathname === '/users';
    const docsPage = location.pathname === '/docs';
    const topicsPage = location.pathname === '/topics';
    const mlist = location.pathname === '/mlist';
    const docPath = docAt();
    const docsCommand = commandAt();
    const docAny = underDocs();
    const search = location.pathname === '/search';
    const setupNew = location.pathname === '/setup/new';
    const setupAnswers = /^\/setup\/([^/]+)\/answers$/.exec(location.pathname);
    const setupPage = !setupNew && /^\/setup\/([^/]+)$/.exec(location.pathname);
    const setupAny = setupNew || setupAnswers || setupPage;
    let following = false;
    const waiting = !(mlist || setupAny || search || reporting || settings || usersPage || docsPage || topicsPage || docAny || isNew || ticket || projects || newProject || editProject || overview || details || tasks || consolePage || project);
    markNav(reporting ? 'reporting' : settings ? 'settings' : usersPage ? 'users' : topicsPage ? 'topics' : docsPage || docAny ? 'docs' : projects || newProject || details || editProject || overview || setupAny ? 'projects' : ticket || project || tasks || consolePage || isNew || search ? 'tasks' : 'waiting');
    if (mlist) {
      await drawMlist();
    } else if (setupNew) {
      await drawSetupNew(null);
    } else if (setupAnswers) {
      await drawSetupNew(decodeURIComponent(setupAnswers[1]));
    } else if (setupPage) {
      following = await drawSetup(decodeURIComponent(setupPage[1]));
    } else if (search) {
      await drawSearch(new URLSearchParams(location.search));
    } else if (usagePage) {
      await drawUsage();
    } else if (reporting) {
      // An older draw, whose sign-in check was slow, may arrive here from another page: the newest draws Reporting.
      if (began.seq !== drawSeq) return false;
      reportingDraw = true;
      await drawReporting();
      // Left while it was read: the page he is on now has its own draw.
      if (began.address !== here()) return false;
    } else if (settings) {
      await drawSettings();
    } else if (usersPage) {
      await drawUsers();
    } else if (topicsPage) {
      await drawTopics();
    } else if (docsPage) {
      await drawDocs();
    } else if (docsCommand != null) {
      await drawCommand(docsCommand);
    } else if (docAny) {
      await drawDoc(docPath);
    } else if (isNew) {
      // The old New request address: the Tasks page with its Add Task box open.
      await drawTasks(savedView(), { adding: true });
    } else if (consolePage) {
      await drawConsole();
    } else if (ticket) {
      await drawTicket(decodeURIComponent(ticket[1]));
    } else if (projects) {
      await drawProjects();
    } else if (newProject) {
      await drawCreateProject();
    } else if (editProject) {
      await drawEditProject(decodeURIComponent(editProject[1]));
    } else if (overview) {
      await drawProjectOverview(decodeURIComponent(overview[1]));
    } else if (details) {
      await drawProjectDetails(decodeURIComponent(details[1]));
    } else if (tasks) {
      // "Tasks" in the header: the selected project (or All Projects), in the view last used.
      await drawTasks(savedTasksView());
    } else if (project && project[2] == null) {
      // `/list` and `/lanes` with no project after them: All Projects (SP-402).
      await drawProject(null, project[1]);
    } else if (project) {
      await drawProject(decodeURIComponent(project[2]), project[1]);
    } else {
      await drawWaiting();
    }
    place?.restore();
    // The new page is on screen: a question asked of it now is asked of this page, not of one on its way out.
    if (leaving) { leaving = false; leavingPage(false); }
    const kept = recording === reads;
    if (kept) recording = null;
    // Waiting on you read the count as it drew; every other page reads it now.
    if (!waiting) await refreshCount();
    if (kept) lastDrawn = ticket || project || tasks || isNew || waiting || mlist ? { address: here(), reads } : null;
    // The Console's "in 12 min" counts down on its own, so the beat draws it every time, changed or not.
    if (kept && (consolePage || (tasks && here() === '/console'))) lastDrawn = { address: here(), reads, ticking: true };
    // Waiting on you skipped refreshCount, so the bus count in the header is read here.
    if (waiting) await refreshBus();
    // A setup page under way follows it every few seconds (the fast beat below).
    if (kept && following) lastDrawn = { address: here(), reads, fast: true };
    return true;
  } catch (err) {
    if (err instanceof HeldByQuestion) return false;
    // What is on screen now stays, with whatever is typed there.
    if (err instanceof LeftReporting) return false;
    if (reportingDraw && (began.seq !== drawSeq || began.address !== here())) return false;
    // A filter picked while the sign-in check waited has drawn the page, or is drawing it.
    if (reportingDraw && !signedIn && reportingAsks() !== asksBefore) return false;
    if (place && !(err instanceof SignedOut)) {
      if (began.seq === drawSeq && began.address === here()) showStale([`the page itself (${err.message})`]);
      return false;
    }
    lastDrawn = null;
    if (err instanceof SignedOut) drawSignIn();
    else if (notOnProject(err) && ticketAt()) drawNotOnProject({ ticket: ticketAt() });
    else if (notOnProject(err) && boardAt()) drawNotOnProject({ project: boardAt() });
    else showError(err);
    return false;
  } finally {
    if (recording === reads) recording = null;
    if (leaving) leavingPage(false);
    drawing -= 1;
  }
}

/**
 * The page's text boxes and choosers as redrawHold reads them. The List's
 * checkboxes and edit fields (SP-854) are kept by the page itself, so a tick
 * or a field set never holds the beat; an edit field in use still does.
 */
const fieldsOf = (root) => [...root.querySelectorAll('input:not(.tick), textarea, select')].map((el) => ({
  focused: el === document.activeElement,
  value: el.value,
  // A chooser is compared with the choice it was drawn with: "Copy to
  // another project" holds his pick until Copy is pressed.
  initial: el.matches('[data-bulk-field]') ? el.value : el.tagName === 'SELECT' ? drawnChoice(el.options) : el.defaultValue,
}));

/**
 * Draw the page again in place after a save, keeping what the beat compares
 * against current, so the next beat does not find a "change" that was his
 * own save and wipe its "Saved" note. `moved` says the page's address was
 * moved on purpose just before (filing into another project, SP-748): the page
 * now showing is the one the beat should keep refreshing.
 */
export async function drawAgain(draw, { moved = false } = {}) {
  const reads = new Map();
  drawing += 1;
  recording = reads;
  try {
    await draw();
    if (recording === reads && lastDrawn && (moved || lastDrawn.address === here())) lastDrawn = { address: here(), reads, ...(lastDrawn.ticking ? { ticking: true } : {}) };
  } finally {
    if (recording === reads) recording = null;
    drawing -= 1;
  }
}

/** Why this beat must leave the page alone, or null. */
const hold = () => redrawHold({ hidden: document.hidden, drawing: drawing > 0, writing: writing > 0, dialog: Boolean(main.querySelector('dialog[open]')) || isAsking(), busy: Boolean(main.querySelector('[data-holds-beat]')), fields: fieldsOf(main) });

/** The page's areas that scroll sideways, whose place keepPlace keeps. */
const SIDEWAYS = '.console';

/**
 * Where he is on the page: how far down, which folding sections
 * (Details, each Tasks stage, the Add Task box, the Change panel) are open,
 * how each Tasks table is sorted, and how far across the Console is scrolled.
 * `restore` puts them back on the page drawn again.
 */
function keepPlace() {
  // A stage is known by its name alone, so a colour added on Settings between
  // two redraws (which changes its classes) does not lose its fold (SP-196).
  // A Settings project box (SP-289) is known by its project the same way.
  const key = (d) => (d.dataset.stage ? `stage|${d.dataset.stage}` : d.dataset.project ? `project|${d.dataset.project}` : d.className);
  const open = new Map([...main.querySelectorAll('details')].map((d) => [key(d), d.open]));
  // The Add Task box as he left it (SP-722); opening it this way moves no focus (SP-669).
  const adding = main.querySelector('section.add-task')?.hidden === false;
  const y = window.scrollY;
  // Each stage's sort (SP-174), by stage, put back on the stage's new table.
  const sorts = new Map(sortableTables().filter(({ table }) => sorted.get(table)?.sort).map(({ table, stage }) => [stage, sorted.get(table).sort]));
  // How far across each sideways-scrolling area is (the Console's stage
  // columns, SP-233), so his own columns at the right stay in view.
  const across = [...main.querySelectorAll(SIDEWAYS)].map((el) => el.scrollLeft);
  // The List checkbox he is on (SP-854), by its ticket, or Check All: the keyboard goes back to it. The ticks are the page's own (page-tasks.mjs).
  const at = document.activeElement?.closest?.('input.tick')?.dataset;
  return {
    restore() {
      // A folded stage he had opened is built again before its sort goes back (SP-405).
      openAddTask(adding);
      for (const d of main.querySelectorAll('details')) if (open.has(key(d))) { d.open = open.get(key(d)); if (d.open) fillStage(d); }
      for (const { table, stage } of sortableTables()) if (sorts.has(stage)) sorted.get(table)?.apply(sorts.get(stage));
      [...main.querySelectorAll(SIDEWAYS)].forEach((el, i) => { if (i < across.length) el.scrollLeft = across[i]; });
      if (at) [...main.querySelectorAll('input.tick')].find((el) => el.dataset.tick === at.tick)?.focus({ preventScroll: true });
      window.scrollTo(0, y);
    },
  };
}

/**
 * Keep the open page current (SP-94): read again everything it was drawn
 * from and, if any answer differs, draw it again where he left it. Never
 * while the tab is hidden, a draw or a save is under way, or he is typing:
 * that beat is skipped. A failed read leaves the page as it is; signed out
 * goes to sign-in.
 */
let checking = false;
async function refreshPage() {
  const drawn = lastDrawn;
  if (checking || !me || !drawn || drawn.address !== here() || hold()) return;
  checking = true;
  try {
    // A page drawn every beat anyway (the Console) is not read twice to compare.
    // Every read is waited for, so two failing together are both named, not only the first.
    const paths = drawn.ticking ? [] : [...drawn.reads].map(([path]) => path);
    const answers = await Promise.allSettled(paths.map((path) => api('GET', path)));
    if (answers.some((a) => a.status === 'rejected' && a.reason instanceof SignedOut)) throw new SignedOut();
    const failed = [...new Set(paths.flatMap((path, i) => (answers[i].status === 'rejected' ? [`${readName(path)} (${answers[i].reason.message})`] : [])))];
    // He may have moved on while it read; the page then has its own line.
    if (lastDrawn !== drawn || drawn.address !== here()) return;
    if (failed.length) return showStale(failed);
    clearStale();
    // An open Lanes page says the check went stale the beat it does, with no redraw.
    syncHangupStale(main);
    const now = answers.map((a) => a.value);
    const changed = drawn.ticking || [...drawn.reads].some(([, before], i) => JSON.stringify(now[i]) !== before);
    // He may have moved on, or started typing, while it read.
    if (!changed || lastDrawn !== drawn || drawn.address !== here() || hold()) return;
    refreshing = true;
    await route({ place: keepPlace() });
  } catch (err) {
    if (err instanceof SignedOut) drawSignIn();
  } finally {
    refreshing = false;
    checking = false;
  }
}

/** What a read's address is called in the line beside the page. */
export function readName(path) {
  const names = [[/^\/tickets\/[^/]+\/comments/, 'the comments'], [/^\/tickets\//, 'the ticket'], [/^\/projects\/[^/]+\/(tickets|board)|^\/all-projects\/board/, 'the list'], [/^\/projects/, 'the projects'], [/^\/lanes|^\/console/, 'the lanes'], [/^\/in-flight/, 'the work in flight'], [/^\/stage-colours/, 'the stage colours'], [/^\/waiting/, 'the waiting list']];
  return names.find(([pattern]) => pattern.test(path))?.[1] ?? `the data at ${path.split('?')[0]}`;
}

/** Beside the page, never on the strip, so several failing together are all visible: the page stays as drawn and this line says what could not be read. */
function showStale(failed) {
  let line = main.querySelector('p.stale');
  if (!line) {
    line = document.createElement('p');
    line.className = 'error stale';
    line.setAttribute('role', 'alert');
    main.prepend(line);
  }
  line.textContent = `Could not refresh ${failed.join(' or ')}. What shows may be out of date.`;
}

/** A refresh that read everything takes the line away. */
function clearStale() {
  main.querySelector('p.stale')?.remove();
}

/** One beat: the count in the tab title, then the page itself while it is in view. */
async function beat() {
  await refreshCount();
  await refreshPage();
}

// ── The message strip (docs/UI_DOCTRINE.md section 7, SP-323) ───────────────
// One strip between the header and the page, one message at a time: an error
// until its × is pressed, anything else for four seconds, and a Save's success
// as the small card that fades by itself. A button reports here by calling
// showMessage, never by writing a note beside itself. Every signed-in page is
// on it (SP-757, SP-758), and messages.test.mjs fails on any note beside a
// button apart from its named exceptions.
const messages = document.getElementById('messages');
let messageTimer = null;
// Counts every message shown, so a redraw can tell whether its draw said anything (redrawAfter).
let messagesShown = 0;
// The id a page gave the message now on the strip (the row an error belongs to), or null.
let messageId = null;

/** Empty the strip. */
function clearMessage() {
  clearTimeout(messageTimer);
  messageTimer = null;
  messages.hidden = true;
  messages.classList.remove('in-place');
  messages.innerHTML = '';
  messageId = null;
}

/** True while the strip holds exactly this text. */
export function messageIs(text) {
  return Boolean(text) && messages.querySelector('.message-text')?.textContent === text;
}

/** Take back a progress line ("Filing…") once the step it names is over: only when the strip still holds exactly it, so an error shown meanwhile stays until its ×. */
export function clearMessageIf(text) {
  if (messageIs(text)) clearMessage();
}

/**
 * After a step that changed something and then drew the page again with route(): `drew` is route()'s answer. When the
 * page was drawn, the result goes up as it is; when it was not and the reader is still signed in, the result goes up
 * with "The page could not be read again", so a change that was made is never lost (SP-758). Signed out says nothing.
 */
export function showResultAfterRoute(drew, said, opts = {}) {
  if (drew) return showMessage(said, opts);
  if (!me) return;
  showMessage({ kind: 'error', text: `${said.text} The page could not be read again.` }, { inPlace: opts.inPlace });
}

/** What a redraw was asked to say, as the strip takes it: `text` as a success, or as an error when `failed`; nothing when there are no words. */
export const resultSaid = (text, failed = false) => (text ? { kind: failed ? 'error' : 'success', text } : null);

/**
 * Draw a page again after a step that changed something, and say how it went, once, for every page
 * (SP-758). `draw` shows the step's result itself when it draws; if the redraw FAILS, the step's own
 * result (`said`, `{ kind, text }`, or null when no change was made) is put on the strip together with
 * "the page could not be read again", in place of the progress line, so "Saving…" never outlives its
 * step and a change that was made is never lost. A step that made no change says nothing about one.
 * `inPlace` keeps the reader where they are: the page is put back to the same height afterwards.
 */
export async function redrawAfter(draw, said = null, { inPlace = false, moved = false } = {}) {
  const y = window.scrollY;
  const before = messagesShown;
  try {
    await drawAgain(draw, { moved });
    // A draw that returned early (the project is gone, no projects) shows nothing itself: the result still goes up, in place of the progress line.
    if (said && messagesShown === before) showMessage(said, { inPlace });
  } catch (err) {
    if (err instanceof SignedOut) return drawSignIn();
    showError(err);
    const trouble = `The page could not be read again: ${err.message}`;
    showMessage({ kind: 'error', text: said ? `${said.text} ${trouble}` : trouble }, { inPlace });
    return;
  }
  if (inPlace) window.scrollTo({ top: y });
}

/** An error stays until its ×; a progress line (an info ending in "…") stays until the step it names ends and its result replaces it; only a finished result closes itself. */
function messageStays(said) {
  return said.kind === 'error' || (said.kind === 'info' && said.text.endsWith('…'));
}

/**
 * Show one message (`{ kind: 'success' | 'error' | 'info', text }`) in the strip, in place of whatever it held.
 * `inPlace` (a save on a List row) leaves the reader where they are: the page does not scroll, and the strip
 * sticks to the top of the window instead, so the message is still in view (UI_DOCTRINE section 7).
 */
export function showMessage(said, { afterSave = false, inPlace = false } = {}) {
  messagesShown += 1;
  messageId = said.id ?? null;
  clearTimeout(messageTimer);
  messageTimer = null;
  messages.hidden = false;
  messages.classList.toggle('in-place', inPlace);
  if (afterSave && said.kind === 'success') {
    messages.innerHTML = renderSavedCard(said.text);
    if (!inPlace) window.scrollTo({ top: 0 });
    messageTimer = setTimeout(clearMessage, SAVED_CARD_MS);
    return;
  }
  messages.innerHTML = renderMessage(said);
  if (!inPlace) messages.scrollIntoView({ block: 'nearest' });
  if (!messageStays(said)) messageTimer = setTimeout(clearMessage, MESSAGE_CLOSES_MS);
}
// What to do when the reader closes a message with its × (a page keeping a refusal beside its row drops it then).
// Each watcher is told the id the message was shown with (null for a message with none), so it drops only its own.
const closedWatchers = [];
export function onMessageClosed(fn) { closedWatchers.push(fn); }
messages.addEventListener('click', (e) => {
  if (!e.target.closest('.message-close')) return;
  const closed = messageId;
  clearMessage();
  for (const fn of closedWatchers) fn(closed);
});

// A filter picker is a fixed width so its bar stays on one row (SP-769): hovering one shows the whole choice, since a long name is cut short.
document.addEventListener('mouseover', (e) => {
  const pick = e.target instanceof Element ? e.target.closest('select') : null;
  if (pick && pick.closest('.tasks-bar, form.report-scope, form.usage-filter, .waiting-filters')) pick.title = pick.selectedOptions[0]?.textContent ?? '';
});
// Links inside the page change the address without reloading it.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target === '_blank' || a.hasAttribute('download') || a.origin !== location.origin || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  history.pushState(null, '', a.pathname + a.search + a.hash);
  route();
});
window.addEventListener('popstate', route);
wireMenu(menuToggle, document.querySelector('header'));
signOut.addEventListener('click', async () => {
  let answer;
  try {
    answer = await linkCall('/signout', {});
  } catch {
    answer = { ok: false, body: { message: 'The tracker did not answer.' } };
  }
  history.pushState(null, '', '/');
  drawSignIn(answer.ok ? undefined : `Not signed out: ${answer.body.message} Try Sign out again.`);
});

try { localStorage.removeItem(OLD_TOKEN_KEY); } catch { /* nothing kept */ }

// The count in the tab title stays current while the tab sits pinned in the
// background; the page itself is read again only while it is in view.
setInterval(beat, REFRESH_EVERY_MS);
// The header's health lines (SP-218) and the Tasks page's Pipeline Status pod (SP-168) read again once a minute.
setInterval(refreshPipeline, PIPELINE_REFRESH_EVERY_MS);
// A setup page under way reads again every few seconds; every other page waits for the beat.
setInterval(() => {
  if (lastDrawn?.fast) refreshPage();
}, SETUP_REFRESH_EVERY_MS);
// Back to the tab: show what changed while it was hidden straight away.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) beat();
});

// boot.js watches for this: from here on the page reports its own failures.
document.documentElement.dataset.started = 'yes';
route();
