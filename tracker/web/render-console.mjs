/**
 * The Console page (page-console.mjs): the map of stage areas, its tiles,
 * the detours and the feature key.
 *
 * Split out of render.mjs (SP-364), which re-exports it, so every importer
 * still names render.mjs. Its rule holds here too: every character of
 * ticket text is escaped before it is drawn.
 */
import { escapeHtml, mountainTime, share } from './render-common.mjs';
import { LOOP_QUEUE_STAGES } from './render-docs.mjs';

/** What a Console tile shows when a fact is not known. */
export const CONSOLE_UNKNOWN = '—';

/**
 * A ticket's next change as a tile's short fact and its hover text, from
 * the answer's `nextChange`: `You` when it is the operator's move, `Now`
 * while Building (or while the lane that acts on it runs), `in 12 min` /
 * `in 2 h` until the lane's next pass (its clock time in Mountain time on
 * hover), `Now` for a pass already due, and CONSOLE_UNKNOWN when no time is
 * known. `now` is a time in milliseconds, given so a test can fix the clock.
 */
export function consoleNextChange(nextChange, now = Date.now()) {
  const lane = typeof nextChange?.lane === 'string' ? nextChange.lane : 'The lane';
  if (nextChange?.kind === 'operator') return { text: 'You', title: 'Your move: no lane acts on it until you do' };
  if (nextChange?.kind === 'running') return { text: 'Now', title: `${lane} is working on it now` };
  if (nextChange?.kind !== 'lane') return { text: CONSOLE_UNKNOWN, title: 'When the next pass picks it up is not known' };
  if (nextChange.running) return { text: 'Now', title: `${lane} is running now` };
  const due = Date.parse(nextChange.due);
  if (Number.isNaN(due)) return { text: CONSOLE_UNKNOWN, title: 'When the next pass picks it up is not known' };
  const away = due - now;
  const at = `${lane}'s next pass is due ${mountainTime(nextChange.due)}`;
  if (away <= 0) return { text: 'Now', title: at };
  const minutes = Math.ceil(away / 60_000);
  // Whole hours count down the same way minutes do: 89 minutes is still "in 1 h", never rounded up to 2.
  return { text: minutes < 60 ? `in ${minutes} min` : `in ${Math.floor(minutes / 60)} h`, title: at };
}

/**
 * How long a ticket has sat in its stage, short: `5m`, `3h`, `2d` (under a
 * minute is `0m`), or CONSOLE_UNKNOWN for a time that cannot be read.
 */
export function consoleAge(since, now = Date.now()) {
  const at = Date.parse(since);
  if (Number.isNaN(at)) return CONSOLE_UNKNOWN;
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * True when a tile is ringed as waiting on the operator: the loop's own
 * verdict (`waitingOnOperator`), the rule his Waiting on You list goes by,
 * and nothing else. Not his status alone, and not an answer of his that is
 * in: those are the relay's move, and the tile says when it comes.
 */
export function consoleWaiting(t) {
  return t?.waitingOnOperator === true;
}

/**
 * The tag a ticket from the tracker page carries (SP-221): it says where the
 * request came from, not what feature it is part of.
 */
export const REQUEST_FORM_TAG = 'request-form';

/**
 * The Console's feature colours (SP-234): light backgrounds, so the ticket
 * number (the page's ink) reads on every one of them. app.css has one
 * `.tile.feature-<n>` rule per colour, in this order; a test holds the two
 * together and checks each colour's contrast.
 */
export const FEATURE_PALETTE = Object.freeze([
  '#ffd6d6', '#ffe2c2', '#fff3b0', '#d9f2c4', '#c8f0e4',
  '#cfe8ff', '#dcd6ff', '#f5d0f0', '#e6dccb', '#d5dde6',
]);

/**
 * The true grey of a tile's background by how many times its ticket went into
 * Rework: none (no grey), one, two, three or more (SP-740, SP-766). Each grey
 * has equal red, green and blue parts and is darker than the one before, and
 * wins over the feature colour. app.css has one `.tile.sent-<n>` rule per
 * step, taking its grey from `--tile-sent-<n>`; a test holds the two together
 * and checks the text reads on every grey. A Live tile never gets a grey: the
 * history no longer matters once the work shipped (SP-772).
 */
export const SENT_BACK_SHADES = Object.freeze([null, '#e6e6e6', '#c7c7c7', '#a8a8a8']);

/** The number of times a tile's ticket was sent back, as a whole number (0 when unknown). */
export function consoleSentBack(t) {
  const n = Math.floor(Number(t?.sentBack));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const ROUND_STAGES = new Set(['Requested', 'Queued', 'Building', 'In review', 'Rework']);

/**
 * The round a tile's ticket is on (SP-779): the send-back count plus one, and
 * in Rework the count itself (never less than 1). null for a stage whose
 * ribbon keeps its own words (Needs your input, Ready to launch, Live).
 */
export function consoleRound(t) {
  const status = String(t?.status ?? '');
  if (!ROUND_STAGES.has(status)) return null;
  const n = consoleSentBack(t);
  return status === 'Rework' ? Math.max(n, 1) : n + 1;
}

/** "Sent back 2 times", or '' for a ticket never sent back. */
export function sentBackText(t) {
  const n = consoleSentBack(t);
  return n ? `Sent back ${n} time${n === 1 ? '' : 's'}` : '';
}

/**
 * A ticket's feature: its first tag (the loops tag each ticket with its
 * epic's name), passing over `request-form`, which says only where the
 * request came from. Null for a ticket with no such tag, which keeps the
 * plain tile.
 */
export function consoleFeature(t) {
  const tags = Array.isArray(t?.tags) ? t.tags : [];
  const tag = tags.find((x) => typeof x === 'string' && x.trim() && x.trim() !== REQUEST_FORM_TAG);
  return tag ? tag.trim() : null;
}

/**
 * Which FEATURE_PALETTE colour a feature gets: a pure function of the tag
 * (an FNV-1a hash of its characters), so the same tag has the same colour on
 * every load and every machine. Two tags can share a colour, more often once
 * there are more features than colours.
 */
export function featureColourIndex(tag) {
  let hash = 0x811c9dc5;
  for (const ch of String(tag)) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % FEATURE_PALETTE.length;
}

/**
 * The Console's Features key as HTML (SP-234): each feature on screen, with
 * its colour swatch and how many tickets in flight carry it, most tickets
 * first (ties by name). Each is a button; the page dims every other tile
 * while one is picked (`picked`, the feature's tag, shown pressed). Nothing
 * when no ticket on screen has a feature.
 */
export function renderFeatureKey(tickets, picked = null) {
  const counts = new Map();
  for (const t of Array.isArray(tickets) ? tickets : []) {
    const feature = consoleFeature(t);
    if (feature) counts.set(feature, (counts.get(feature) ?? 0) + 1);
  }
  if (!counts.size) return '';
  const order = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const pick = ([feature, n]) => {
    const on = feature === picked;
    const say = `${feature}: ${n} ticket${n === 1 ? '' : 's'}`;
    return `<button type="button" class="feature-pick feature-${featureColourIndex(feature)}" data-feature="${escapeHtml(feature)}" aria-pressed="${on}" title="${escapeHtml(on ? `Show every ticket again` : `Show only ${feature}`)}" aria-label="${escapeHtml(say)}">`
      + `<span class="swatch" aria-hidden="true"></span>${escapeHtml(feature)}<span class="count">${n}</span></button>`;
  };
  return `<div class="feature-key" role="group" aria-label="Features"><span class="key-title">Features</span>${order.map(pick).join('')}</div>`;
}

/**
 * One Console tile as HTML: a link to the ticket, its full name on hover;
 * the project's logo as its picture (only an http(s) address is drawn), or
 * the project's ticket prefix in large letters when it has none; the ticket
 * number over it; and along the bottom the stage, the next change
 * (consoleNextChange) and the time in stage (consoleAge); a Live tile has no next change. A ticket waiting
 * on the operator carries `waiting` (the ring). A ticket with a feature
 * (consoleFeature) carries `feature feature-<n>` (its colour, from app.css)
 * and `data-feature`, which the Features key's pick dims by. The stage fact carries
 * `data-stage`, so the page puts the Settings page's stage colour on it
 * after drawing (no inline style). Every piece of ticket and project text
 * is escaped. On the map (SP-333), `size` is its size class (tileSizeClass)
 * and `attrs` its place (placeAttrs), both written by the map itself.
 */
/**
 * Why a Queued ticket is held from the build loop (SP-377): the reasons in
 * its answer's `hold` (pageData.mjs holdOf), joined by "; ", or '' when
 * nothing holds it. Its own word, never "waiting on you" (consoleWaiting).
 */
export function consoleHeld(t) {
  const reasons = Array.isArray(t?.hold?.reasons) ? t.hold.reasons.map(String).filter(Boolean) : [];
  return reasons.join('; ');
}

/**
 * Where a tile's popup goes on screen (SP-734), in pixels from the window's
 * top left. `tile` is the tile's box, `popup` the popup's size, `screen` the
 * window's, its `top` the bottom of the page header, which stays in front of
 * everything as the page scrolls. Above the tile, `gap` clear of it, left edges in line, so the
 * cursor resting on the tile covers none of it; below the tile when there is
 * no room above; slid left when it would run off the right edge. With room on
 * neither side, as low as it can be and stay whole.
 */
export function placePopup(tile, popup, screen, gap = 8) {
  const above = tile.top - gap - popup.height;
  const below = tile.bottom + gap;
  const top = above >= screen.top ? above : Math.max(screen.top, Math.min(below, screen.height - popup.height));
  const left = Math.max(gap, Math.min(tile.left, screen.width - gap - popup.width));
  return { top, left };
}

/** How old the hang-up check's last good answer may be before the pages say so. */
export const HANGUP_STALE_MS = 15 * 60 * 1000;

/** Whose move it is when only a live session can: `MOVES.HAND_RUN` in lib/hangup.js, which the page cannot load (a test holds the two together). */
export const HAND_RUN_MOVE = 'A hand-run session';

/** The rule in lib/hangup.js for a ticket free but for hand-run sessions only (a test holds the two together). */
export const HAND_RUN_FREE_RULE = 'hand-run-free';

/**
 * A ticket's hang-up answer as `{ reason, move, holdsUp, handRun }`, or null
 * when the ticket has none (pageData.mjs gives each ticket `hangup`, SP-815).
 * `handRun` is true when a hand-run session is what moves it: its dot is
 * green, not red (SP-884).
 */
export function hangupOf(t) {
  const h = t?.hangup;
  if (!h || typeof h !== 'object' || !String(h.reason ?? '').trim()) return null;
  return { rule: String(h.rule ?? '').trim(), reason: String(h.reason).trim(), move: String(h.move ?? '').trim(), holdsUp: Number(h.holdsUp) || 0, handRun: String(h.move ?? '').trim() === HAND_RUN_MOVE };
}

/** What a hung-up ticket's spoken label says, no full stop at its end: '' for a ticket that is not hung up. */
export function hangupSpoken(t) {
  const h = hangupOf(t);
  return h ? `${h.handRun ? 'needs a hand-run session' : 'hung up'}: ${h.reason.replace(/\.$/, '')}` : '';
}

/** The prompt a green dot's dialog offers to copy into a Claude Code session (SP-884). Plain text: the caller escapes it. */
export function handRunPrompt(t, projectName = '') {
  const flat = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  // Only a ticket free "for a hand-run session only" is one no loop claims. Any other rule that names a hand-run session
  // (a quiet Rework, a Building ticket whose first session may still be working) may have someone on it already.
  const alone = hangupOf(t)?.rule === HAND_RUN_FREE_RULE
    ? 'No loop will pick it up. '
    : 'First check that nobody else, session or loop, is working on it. ';
  return `Take ticket ${flat(t?.id)}${flat(projectName) ? ` (${flat(projectName)})` : ''}, "${flat(t?.name)}", as a hand-run session. ${alone}`
    + 'Read the ticket, its comments and its pull request if it has one, then carry on from where it stands, following the project\'s CLAUDE.md. '
    + 'Work in your own worktree. Stop when it is in review or needs an answer from me, and tell me in plain words which.';
}

/**
 * How several hidden hung-up tickets are counted on one "+N": `count`,
 * `handRun` (true only when every one is a hand-run session's, so one red
 * ticket keeps the dot red) and the `spoken` words.
 */
export function hangupsHidden(kinds) {
  const count = kinds.length;
  const handRun = count > 0 && kinds.every((k) => k === true);
  return { count, handRun, spoken: count ? `${count} ${handRun ? `need${count === 1 ? 's' : ''} a hand-run session` : 'hung up'}` : '' };
}

/**
 * The dot a hung-up ticket carries, as HTML ('' for any other ticket): red,
 * or green when a hand-run session is what moves it. One function for the
 * Console and Lanes tiles and the List. It is decoration: the tile's spoken
 * label and popup say why. A green dot holds, hidden, what its dialog shows
 * (page-console.mjs opens it on a click): title, short description, reason
 * and prompt.
 */
export function renderHangupDot(t, projectName = '') {
  const hung = hangupOf(t);
  if (!hung) return '';
  if (!hung.handRun) return '<span class="hangup-dot" aria-hidden="true"></span>';
  const summary = String(t?.summary ?? '').trim();
  return '<span class="hangup-dot hand-run" aria-hidden="true"><span class="hand-run-text" hidden>'
    + `<span class="hand-run-title">${escapeHtml(t?.id ?? '')}: ${escapeHtml(t?.name ?? '')}</span>`
    + (summary ? `<span class="hand-run-summary">${escapeHtml(summary)}</span>` : '')
    + `<span class="hand-run-reason">${escapeHtml(hung.reason)}</span>`
    + `<code class="hand-run-prompt">${escapeHtml(handRunPrompt(t, projectName))}</code></span></span>`;
}

/** The dot as a control of its own, where it does not sit inside a link: a green one is a button that opens its dialog, a red one only the dot. */
export function renderHangupButton(t, projectName = '') {
  const dot = renderHangupDot(t, projectName);
  if (!hangupOf(t)?.handRun) return dot;
  return `<button type="button" class="hangup-open" aria-haspopup="dialog" aria-label="${escapeHtml(`${t?.id ?? ''} ${hangupSpoken(t)}. Show the prompt`)}">${dot}</button>`;
}

/**
 * The line both pages show when the hang-up check is not current, so no dots
 * never wrongly means no hangups: '' when `checkedAt` (ISO) is under 15
 * minutes old.
 */
export function renderHangupStale(checkedAt, now = Date.now()) {
  const at = Date.parse(String(checkedAt ?? ''));
  if (Number.isFinite(at) && now - at <= HANGUP_STALE_MS) return '';
  return `<p class="quiet hangup-stale">${Number.isFinite(at) ? `Hangup check last ran at ${escapeHtml(mountainTime(at))}.` : 'Hangup check has not run.'}</p>`;
}

// The check time of the Lanes page on screen (undefined when Lanes is not drawn),
// so an open page can say "Hangup check last ran at ..." the beat it goes stale.
let lanesCheck;
export function setLanesCheck(checkedAt) { lanesCheck = checkedAt; }

/**
 * Keep the stale line on an open Lanes page current without redrawing it:
 * `root` is the page's container. Returns true when it added, changed or
 * removed the line.
 */
export function syncHangupStale(root, now = Date.now()) {
  if (lanesCheck === undefined || !root || !root.querySelector('.lanes')) return false;
  const html = renderHangupStale(lanesCheck, now);
  const line = root.querySelector('.hangup-stale');
  if (!html) { if (!line) return false; line.remove(); return true; }
  if (line) return false;
  root.querySelector('.lanes').insertAdjacentHTML('beforebegin', html);
  return true;
}

/**
 * What a Console tile's popup holds (SP-686), as HTML from one ticket: its id
 * and full title, its short description (`summary`, already shortened by the
 * server), then one line per detail it has a value for: stage and time in it,
 * next change (not on a Live ticket), waiting on you or the hold reason, type
 * and feature, who is working it, and its pull request number. Every piece of
 * ticket text is escaped. The page keeps it hidden inside the tile and shows
 * it in one shared popup.
 */
export function renderTilePopup(t, now = Date.now()) {
  const id = String(t?.id ?? '');
  const status = String(t?.status ?? '');
  const summary = String(t?.summary ?? '').trim();
  const held = consoleHeld(t);
  const type = String(t?.type ?? '').trim();
  const feature = consoleFeature(t);
  const pr = /\/pull\/(\d+)/.exec(String(t?.pullRequest ?? ''))?.[1];
  const lines = [];
  const hung = hangupOf(t);
  if (hung) { lines.push([hung.handRun ? 'Needs a Hand-Run Session' : 'Hung Up', hung.reason]); if (hung.move) lines.push(['Whose Move', hung.move]); if (hung.holdsUp > 0) lines.push(['Holds Up', `${hung.holdsUp} ticket${hung.holdsUp === 1 ? '' : 's'}`]); if (hung.handRun) lines.push([null, 'Click the green dot, or press P on the tile, for a prompt to copy']); }
  // A value the Console cannot read is left out, never drawn as its dash (SP-686).
  const age = consoleAge(t?.stageSince, now);
  if (status) lines.push(['Stage', age === CONSOLE_UNKNOWN ? status : `${status} for ${age}`]);
  const next = consoleNextChange(t?.nextChange, now).text;
  if (status !== 'Live' && status && next !== CONSOLE_UNKNOWN) lines.push(['Next Change', next]);
  if (consoleWaiting(t)) lines.push([null, 'Waiting on you']);
  if (held) lines.push([null, `Waiting: ${held}`]);
  if (type) lines.push(['Type', type.charAt(0).toUpperCase() + type.slice(1)]);
  if (feature) lines.push(['Feature', feature]);
  if (sentBackText(t)) lines.push([null, sentBackText(t)]);
  if (t?.assignee) lines.push(['Assigned To', String(t.assignee)]);
  if (pr) lines.push(['Pull Request', `#${pr}`]);
  return `<strong class="pop-title">${escapeHtml(id)}: ${escapeHtml(t?.name ?? '')}</strong>`
    + (summary ? `<span class="pop-summary">${escapeHtml(summary)}</span>` : '')
    + (lines.length ? `<span class="pop-details">${lines.map(([k, v]) => `<span class="pop-line">${k ? `<span class="pop-key">${escapeHtml(k)}</span> ` : ''}${escapeHtml(v)}</span>`).join('')}</span>` : '');
}

/**
 * A tile's icon as HTML: the project's logo (only an http(s) address is
 * drawn), or its ticket prefix in large letters when it has none. The
 * Console's tile and the Lanes view's tile share it.
 */
export function renderTilePicture(t, project = null) {
  const prefix = project?.prefix ?? String(t?.id ?? '').replace(/-.*$/, '');
  const logo = typeof project?.logo === 'string' && /^https?:\/\//i.test(project.logo) ? project.logo : null;
  return logo
    ? `<img class="tile-logo" src="${escapeHtml(logo)}" alt="" referrerpolicy="no-referrer">`
    : `<span class="tile-prefix" aria-hidden="true">${escapeHtml(prefix)}</span>`;
}

export function renderConsoleTile(t, project = null, now = Date.now(), { attrs = '', size = '' } = {}) {
  const id = String(t?.id ?? '');
  const picture = renderTilePicture(t, project);
  const next = consoleNextChange(t?.nextChange, now);
  const age = consoleAge(t?.stageSince, now);
  const waiting = consoleWaiting(t);
  const feature = consoleFeature(t);
  const held = consoleHeld(t);
  const status = String(t?.status ?? '');
  const label = `${id}: ${t?.name ?? ''}`;
  // A launched ticket has no next change (SP-333's Live area): finished work says only how long ago.
  const done = status === 'Live';
  // A Ready to launch tile says the short word, "Ready", or "Merging" once his merge word stands; the stage colour and the spoken label keep the full status.
  const ready = status === 'Ready to launch';
  const merging = ready && t?.mergeStands === true;
  // A Needs your input tile says "Needs Input" while his answer is not in, then "Feedback Received" (drawn green by the `feedback-in` class) until the ticket leaves the area.
  const asking = status === 'Needs your input';
  const answered = asking && t?.answerIn === true;
  const round = consoleRound(t);
  const stageWord = ready ? (merging ? 'Merging' : 'Ready') : asking ? (answered ? 'Feedback Received' : 'Needs Input') : round ? `Round ${round}` : status;
  const stageTitle = ready ? `${status}${merging ? ', merging' : ''}` : asking ? `${status}${answered ? ', answer is in' : ''}` : round ? `${status}, round ${round}` : '';
  const spoken = `${label}. ${status}${round ? `, round ${round}` : ''}${merging ? ' (merging)' : ''}${answered ? ' (your answer is in)' : ''}${done ? '' : `; next change ${next.text}`}; in this stage ${age}${feature ? `; feature ${feature}` : ''}${held ? `; held: ${held}` : ''}${waiting ? '; waiting on you' : ''}${sentBackText(t) ? `; ${sentBackText(t).toLowerCase()}` : ''}${hangupOf(t) ? `; ${hangupSpoken(t)}${hangupOf(t).handRun ? '; press P for a prompt to copy' : ''}` : ''}.`;
  const sent = done ? 0 : consoleSentBack(t);
  const classes = `tile${size ? ` ${size}` : ''}${sent ? ` sent sent-${Math.min(sent, SENT_BACK_SHADES.length - 1)}` : ''}${feature ? ` feature feature-${featureColourIndex(feature)}` : ''}${waiting ? ' waiting' : ''}${held ? ' held' : ''}`;
  const marked = feature ? ` data-feature="${escapeHtml(feature)}"` : '';
  return `<a class="${classes}"${marked}${attrs} href="/t/${encodeURIComponent(id)}" aria-label="${escapeHtml(spoken)}">`
    + `<span class="tile-popup-text" hidden>${renderTilePopup(t, now)}</span>`
    + `<span class="tile-picture">${picture}</span>`
    + renderHangupDot(t, project?.name)
    + `<span class="tile-number">${escapeHtml(id)}</span>`
    + (held ? `<span class="tile-held">Waiting</span>` : '')
    + `<span class="tile-facts"${done ? '' : ` data-fill="${ribbonFill(t, now)}"`}>`
    + `<span class="fact stage${answered ? ' feedback-in' : ''}" data-stage="${escapeHtml(status)}"${stageTitle ? ` title="${escapeHtml(stageTitle)}"` : ''}>${escapeHtml(stageWord)}</span>`
    // The age comes before the next change so the next change is what drops off a full ribbon first (app.css .tile-facts).
    + `<span class="fact age">${escapeHtml(age)}</span>`
    + (done ? '' : `<span class="fact next">${escapeHtml(next.text)}</span>`)
    + '</span></a>';
}

// ── Link icons between Queued tiles (SP-780) ─────────────────────────────────

/** The smallest a link icon is drawn, in pixels; it grows with its tiles to LINK_ICON_MAX. */
export const LINK_ICON_MIN = 10;
export const LINK_ICON_MAX = 16;
/** The Lucide "link" icon at stroke width 1 (UI_DOCTRINE section 10). */
export const LINK_ICON = '<svg viewBox="0 0 24 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
/** What the box says for a link whose tickets give no reason. */
export const LINK_NO_REASON = 'The ticket does not say why.';

/**
 * The link icons one Queued area draws, from its placed tiles
 * (`[{ ticket, col, row }]`, placeArea): one `{ kind: 'gap', ids, links }`
 * for every two neighbouring tiles (side by side or one above the other)
 * with a link between them in either direction, and one `{ kind: 'corner',
 * id, links }` for every waiting tile with links to anything else (further
 * away, in another stage, under "+N More", filtered out, in a project not on
 * screen). Each link is `{ waiter, target }`: the waiting ticket and one of
 * its `waitsFor` entries. A ticket never waits on itself here, and two that
 * wait on each other share one gap icon, so a loop of waits draws and ends.
 */
export function linkIconsOf(tiles) {
  const at = new Map();
  for (const t of Array.isArray(tiles) ? tiles : []) at.set(String(t.ticket?.id ?? ''), t);
  const gaps = new Map();
  const corners = new Map();
  for (const { ticket } of at.values()) {
    for (const target of Array.isArray(ticket.waitsFor) ? ticket.waitsFor : []) {
      const id = String(target?.id ?? '');
      if (!id || id === String(ticket.id)) continue;
      const mine = at.get(String(ticket.id));
      const other = at.get(id);
      const link = { waiter: ticket, target };
      if (other && Math.abs(other.col - mine.col) + Math.abs(other.row - mine.row) === 1) {
        const ids = [String(ticket.id), id].sort();
        const key = ids.join('|');
        if (!gaps.has(key)) gaps.set(key, { kind: 'gap', ids, links: [] });
        gaps.get(key).links.push(link);
      } else {
        if (!corners.has(ticket.id)) corners.set(ticket.id, { kind: 'corner', id: String(ticket.id), links: [] });
        corners.get(ticket.id).links.push(link);
      }
    }
  }
  return [...gaps.values(), ...corners.values()];
}

/** One link as the box shows it: who waits on whom, each named, and why. Every word from a ticket is escaped. */
export function linkWhyHtml(link) {
  const waiter = link.waiter;
  const target = link.target;
  const tid = String(target.id ?? '');
  const anchor = (id) => `<a href="/t/${encodeURIComponent(id)}">${escapeHtml(id)}</a>`;
  const known = typeof target.name === 'string';
  const names = `<p class="link-why-names">${escapeHtml(String(waiter.id))}: ${escapeHtml(waiter.name ?? '')}`
    + `<br>${escapeHtml(tid)}: ${known ? `${escapeHtml(target.name)}${target.status ? ` (now in ${escapeHtml(target.status)})` : ''}` : (target.unreadable ? 'could not be read' : '')}</p>`;
  const why = Array.isArray(target.why) ? target.why.map(String).filter(Boolean) : [];
  const reasons = !known ? ''
    : `<ul class="link-why-reasons">${(why.length ? why : [LINK_NO_REASON]).map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`;
  return `<section class="link-why-item"><p class="link-why-head">${anchor(String(waiter.id))} waits on ${anchor(tid)}</p>${names}${reasons}</section>`;
}

/** The button's spoken name: "Why SP-777 waits on SP-776" (several joined by "; "). */
export function linkIconLabel(icon) {
  return icon.links.map((l) => `Why ${l.waiter.id} waits on ${l.target.id}`).join('; ');
}

/** One link icon as HTML: a round button beside the tiles (a tile is itself a link), its box text riding hidden inside. */
export function renderLinkIcon(icon) {
  // The tiles it joins, outlined while it is in use: a gap icon's two, a corner icon's own and every tile it points to.
  const joined = icon.kind === 'gap' ? icon.ids : [...new Set([icon.id, ...icon.links.map((l) => String(l.target.id))])];
  const body = icon.links.map(linkWhyHtml).join('');
  return `<button type="button" class="link-icon" data-link="${icon.kind}" data-tiles="${escapeHtml(joined.join(' '))}" aria-label="${escapeHtml(linkIconLabel(icon))}">`
    + `${LINK_ICON}<span class="link-why-text" hidden>${body}</span></button>`;
}

/** How big a link icon is for tiles `width` pixels wide: a fifth of it, between LINK_ICON_MIN and LINK_ICON_MAX. */
export function linkIconSize(width) {
  const w = Number(width);
  return Math.max(LINK_ICON_MIN, Math.min(LINK_ICON_MAX, Math.round(Number.isFinite(w) ? w * 0.2 : 0)));
}

/**
 * Where a link icon's centre goes, in the units the boxes are given in
 * (pixels from one corner of the area). `tiles` is the box of each tile it
 * joins (`{ left, top, right, bottom }`: two for a gap icon, one for a corner
 * icon). A gap icon sits on the middle of the gap between the two tiles; a
 * corner icon sits on the tile's top left corner. There is no search: the
 * icon shrinks with its tiles (linkIconSize) so a fixed spot stays clear of
 * the words, and it always stays on its own gap or corner (Dane chose this on
 * SP-780, round 5, over a search that sent icons a tile away). `{ x, y }`.
 */
export function placeLinkIcon({ kind, tiles }) {
  if (kind === 'gap' && tiles.length === 2) {
    const [a, b] = tiles;
    const side = Math.abs(a.top - b.top) < Math.abs(a.left - b.left);
    if (side) {
      return { x: (Math.min(a.right, b.right) + Math.max(a.left, b.left)) / 2, y: (Math.min(a.top, b.top) + Math.max(a.bottom, b.bottom)) / 2 };
    }
    return { x: (Math.min(a.left, b.left) + Math.max(a.right, b.right)) / 2, y: (Math.min(a.bottom, b.bottom) + Math.max(a.top, b.top)) / 2 };
  }
  if (tiles.length) return { x: tiles[0].left, y: tiles[0].top };
  return null;
}

/**
 * The Console's map (SP-333, laid out as the operator drew it in SP-374): the
 * loop drawn as areas of the screen, one per stage, each tile placed by its
 * status. Requested is one tall area on the left; the main path runs left to
 * right along the top row, Queued → Building → In review; each stop off it
 * sits under the stage it comes back to or leads on to (Needs your input under
 * Queued, Rework under Building, Ready to launch under In review); and Live is
 * one strip along the whole bottom, where every route ends. Areas are in map
 * units, MAP_UNITS wide and high; the page draws every place as a share of the
 * map, so the layout scales to the window. `exit` is the side of an area its
 * tickets leave by, toward the next stage (Live, where nothing leaves, keeps
 * its newest launch on the right, under Ready to launch, where they arrive).
 * `head` and `foot` are how far in from an area's top and bottom its tiles
 * stop: the room for its name, and the strips the green arrows lie in
 * (MAP_DETOURS), which no tile may cover.
 */
export const MAP_UNITS = Object.freeze({ width: 160, height: 100 });
export const MAP_AREAS = Object.freeze([
  { status: 'Requested', x: 0, y: 0, w: 32, h: 80, exit: 'right', place: 'order', head: 6, foot: 5 },
  { status: 'Needs your input', x: 32, y: 50, w: 52, h: 30, exit: 'up', place: 'order', head: 6, foot: 5 },
  { status: 'Queued', x: 32, y: 0, w: 52, h: 50, exit: 'right', place: 'order', head: 9.75, foot: 6 },
  { status: 'Building', x: 84, y: 0, w: 38, h: 50, exit: 'right', place: 'drift', head: 9.75, foot: 6 },
  { status: 'In review', x: 122, y: 0, w: 38, h: 50, exit: 'down', place: 'drift', head: 9.75, foot: 4.5 },
  { status: 'Rework', x: 84, y: 50, w: 38, h: 30, exit: 'up', place: 'order', head: 6, foot: 5 },
  { status: 'Ready to launch', x: 122, y: 50, w: 38, h: 30, exit: 'down', place: 'order', head: 6, foot: 4.5 },
  { status: 'Live', x: 0, y: 80, w: 160, h: 20, exit: 'right', place: 'newest', head: 6, foot: 1.5 },
].map((a) => Object.freeze(a)));

/** Space each side of an area's tiles, in map units (above and below them is the area's `head` and `foot`). */
const AREA_PAD = 1.5;
/** The largest and smallest tile, in map units: tiles shrink as an area fills. */
export const TILE_MAX = 16;
export const TILE_MIN = 5;
/** Below this size a tile's ribbon shows only its time in the stage; below TILE_TINY it is a thin colour band with no words, the number shrinks and the logo fills the tile (SP-792: the ribbon is an overlay, never dropped). */
export const TILE_COMPACT = 14;
export const TILE_TINY = 9;
/**
 * How long a ticket sits in Building or In review before it is pressed
 * against its area's exit (SP-333 "drift"): a build pass takes about an hour,
 * a review about the same, so three hours in Building and six in review is
 * stuck.
 */
export const DRIFT_FULL_MS = Object.freeze({ Building: 3 * 3_600_000, 'In review': 6 * 3_600_000 });
/**
 * SP-776: a tile's ribbon (its facts strip) fills with the stage's colour as
 * the ticket sits: RIBBON_FILL_PER_MINUTE more opaque for every whole minute
 * in the stage, up to RIBBON_FILL_CEILING (reached at 15 minutes). The
 * ceiling keeps black words readable on the darkest stage colour.
 */
export const RIBBON_FILL_PER_MINUTE = 0.04;
export const RIBBON_FILL_CEILING = 0.6;
/** How filled a tile's ribbon is, 0 to RIBBON_FILL_CEILING: 0 when `stageSince` is missing, unreadable or in the future. */
export function ribbonFill(t, now = Date.now()) {
  const at = Date.parse(t?.stageSince);
  if (Number.isNaN(at) || at > now) return 0;
  const minutes = Math.floor((now - at) / 60_000);
  return Math.min(RIBBON_FILL_CEILING, Math.round(minutes * RIBBON_FILL_PER_MINUTE * 100) / 100);
}
/** Live shows the last day's launches, fading with age down to LIVE_FADE_FLOOR. */
export const LIVE_SHOWN_MS = 24 * 3_600_000;
export const LIVE_FADE_FLOOR = 0.3;

/** Round to 0.01 of a unit, so the same data always writes the same number. */
const tidy = (n) => Math.round(n * 100) / 100;
/**
 * The tile size an area of `n` tiles draws at, and its grid: the largest
 * size from TILE_MAX down to TILE_MIN (half-unit steps) whose grid holds all
 * `n`; at TILE_MIN, the most it holds. Never a tile taller or wider than the
 * area's room for tiles (Live's strip is shorter than TILE_MAX), so no tile
 * hangs out of its area. `{ size, gap, cols, rows }`.
 */
export function areaGrid(area, n) {
  const w = area.w - 2 * AREA_PAD;
  const h = area.h - area.head - area.foot;
  const biggest = Math.max(TILE_MIN, Math.floor(Math.min(TILE_MAX, w, h) * 2) / 2);
  let fit = null;
  for (let size = biggest; size >= TILE_MIN; size -= 0.5) {
    const gap = Math.max(0.4, size * 0.05);
    const cols = Math.max(1, Math.floor((w + gap) / (size + gap)));
    const rows = Math.max(1, Math.floor((h + gap) / (size + gap)));
    fit = { size, gap: tidy(gap), cols, rows };
    if (cols * rows >= n) break;
  }
  return fit;
}

/**
 * An area's slots, nearest its exit first: for an exit on the right, the
 * right-hand column top to bottom, then the one left of it; down, the bottom
 * row first; left, the left-hand column first; up, the top row first (reading
 * order). Each `{ col, row }`.
 */
export function slotsByExit(grid, exit) {
  const slots = [];
  for (let row = 0; row < grid.rows; row++) for (let col = 0; col < grid.cols; col++) slots.push({ col, row });
  const by = {
    right: (a, b) => b.col - a.col || a.row - b.row,
    left: (a, b) => a.col - b.col || a.row - b.row,
    down: (a, b) => b.row - a.row || a.col - b.col,
    up: (a, b) => a.row - b.row || a.col - b.col,
  }[exit] ?? ((a, b) => a.row - b.row || a.col - b.col);
  return slots.sort(by);
}

/** A `stageSince` as milliseconds: date text (the Console) or a number of milliseconds (the pipeline video); NaN when missing or unreadable. */
export function stageMs(t) {
  const v = t?.stageSince;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  return Date.parse(v);
}

/** How far a ticket has drifted toward its area's exit, 0 (just in) to 1 (stuck). */
export function driftOf(t, now = Date.now()) {
  const full = DRIFT_FULL_MS[t?.status];
  const at = stageMs(t);
  if (!full || Number.isNaN(at)) return 0;
  return Math.min(1, Math.max(0, (now - at) / full));
}

/** How solid a Live tile is drawn: 1 just launched, down to LIVE_FADE_FLOOR a day on. */
export function liveFade(t, now = Date.now()) {
  const at = Date.parse(t?.stageSince);
  if (Number.isNaN(at)) return LIVE_FADE_FLOOR;
  const age = Math.min(1, Math.max(0, (now - at) / LIVE_SHOWN_MS));
  return tidy(1 - age * (1 - LIVE_FADE_FLOOR));
}

/**
 * Where each of an area's tickets sits: `{ status, tiles: [{ ticket, col,
 * row }], more: null | { col, row, hidden: [tickets] }, grid }`, the same
 * answer for the same data, so the minute's redraw moves nothing that did
 * not change.
 *  - `order` (Requested, Queued, Needs your input, Rework, Ready to launch):
 *    the answer's order (in Queued, the order they will be built), the first
 *    nearest the exit.
 *  - `newest` (Live): the newest launch nearest the exit, back toward Requested.
 *  - `drift` (Building, In review): read across the area (Building column by
 *    column from the left, top to bottom in each; In review row by row from
 *    the top, left to right in each), the tickets run from the newest in the
 *    stage to the oldest (SP-793), so the oldest is always nearest the exit: at
 *    the bottom of the last column, at the right of the bottom row. A ticket
 *    aims for the line (column or row) its drift (driftOf) puts it on; the
 *    newest are placed first, and when a line is full the oldest in it go on
 *    to the next, never the newest. Each line fills from its far end (the
 *    bottom of a column, the right of a row), so a ticket alone in its line
 *    sits there. Ties in age, and tickets with no readable time (counted the
 *    newest), are settled by id, so the answer does not depend on the order
 *    the tickets arrive in.
 * More tickets than the grid holds at TILE_MIN: the slot furthest from the
 * exit is a "+N more" tile holding the rest (the last in order; in a drift
 * area, the newest in, at the top left).
 */
export function placeArea(area, tickets, now = Date.now()) {
  const list = Array.isArray(tickets) ? tickets.slice() : [];
  if (area.place === 'newest') list.sort((a, b) => (Date.parse(b.stageSince) || 0) - (Date.parse(a.stageSince) || 0));
  if (area.place === 'drift') return placeDrift(area, list, now);
  const grid = areaGrid(area, list.length);
  const ranked = slotsByExit(grid, area.exit);
  const room = ranked.length;
  let more = null;
  let shown = list;
  if (list.length > room) {
    const slot = ranked[room - 1];
    shown = list.slice(0, room - 1);
    more = { col: slot.col, row: slot.row, hidden: list.slice(room - 1) };
  }
  return { status: area.status, grid, tiles: shown.map((ticket, i) => ({ ticket, ...ranked[i] })), more };
}

/** Newest in the stage first (SP-793): a missing or unreadable time counts as the newest, equal times go by id. */
function newestFirst(a, b) {
  const at = (t) => { const n = stageMs(t); return Number.isNaN(n) ? Infinity : n; };
  const [x, y] = [at(a), at(b)];
  if (x !== y) return x > y ? -1 : 1;
  const [i, j] = [String(a?.id ?? ''), String(b?.id ?? '')];
  return i === j ? 0 : i < j ? -1 : 1;
}

/** placeArea for a drift area (Building, In review), which leaves right or down; see placeArea. */
function placeDrift(area, tickets, now) {
  const list = tickets.sort(newestFirst);
  const grid = areaGrid(area, list.length);
  const room = grid.cols * grid.rows;
  // Lines run across the exit: columns for an exit right, rows for one down.
  const across = area.exit === 'right';
  const lines = across ? grid.cols : grid.rows;
  const depth = across ? grid.rows : grid.cols;
  let more = null;
  let shown = list;
  if (list.length > room) {
    const hidden = list.length - (room - 1);
    more = { col: 0, row: 0, hidden: list.slice(0, hidden) };
    shown = list.slice(hidden);
  }
  // The "+N More" tile takes the first place of the first line, so that line holds one fewer.
  const capacity = (line) => depth - (more && line === 0 ? 1 : 0);
  const count = new Array(lines).fill(0);
  const freeFrom = (line) => { let n = 0; for (let i = line; i < lines; i++) n += capacity(i) - count[i]; return n; };
  const byLine = Array.from({ length: lines }, () => []);
  let prev = 0;
  shown.forEach((ticket, i) => {
    let line = Math.max(prev, Math.round(driftOf(ticket, now) * (lines - 1)));
    // Never so far on that the tickets still to place (this one and the older) have no room left.
    while (line > prev && freeFrom(line) < shown.length - i) line--;
    while (count[line] >= capacity(line)) line++;
    count[line]++;
    byLine[line].push(ticket);
    prev = line;
  });
  const tiles = [];
  byLine.forEach((here, line) => here.forEach((ticket, j) => {
    const place = depth - here.length + j;
    tiles.push({ ticket, ...(across ? { col: line, row: place } : { col: place, row: line }) });
  }));
  return { status: area.status, grid, tiles, more };
}

/**
 * Whether a lane is running a pass now, from GET /pipeline's answer: its
 * stage named `stage` (`Build`, `Review`) says `running: true`. An answer
 * not read, or one without that stage, is not running.
 */
export function laneRunning(pipeline, stage) {
  return Array.isArray(pipeline?.stages) && pipeline.stages.some((s) => s?.name === stage && s.running === true);
}

/** Whether the build lane is running a pass now (SP-365). */
export const buildRunning = (pipeline) => laneRunning(pipeline, 'Build');

/**
 * The event app.mjs's refreshPipeline sends on the document after every GET
 * /pipeline read, failed ones too, which the Console follows (SP-365). Here,
 * not in app.mjs, because page-console.mjs listens as it loads, before
 * app.mjs (which imports it) has run.
 */
export const PIPELINE_READ = 'pipeline-read';

/**
 * The areas whose tiles glide while their lane runs a pass, each with the
 * Pipeline Status stage that moves it on: Building while Build runs (SP-365),
 * In review while Review runs (SP-366).
 */
export const GLIDE_AREAS = Object.freeze({ Building: 'Build', 'In review': 'Review' });

/** The area that also pulses while its lane runs (SP-365); In review only glides. */
export const GLIDE_AREA = 'Building';

/** The glide areas whose lane is running now, by GET /pipeline's answer: `['Building', ...]`. */
export function runningAreas(pipeline) {
  return Object.entries(GLIDE_AREAS).filter(([, stage]) => laneRunning(pipeline, stage)).map(([status]) => status);
}

/**
 * How each tile in a drift area glides toward its exit while its lane runs:
 * Building's right toward In review (SP-365), In review's down toward Ready
 * to launch (SP-366). `[{ ticket, from, to, ms }]`, `from` and `to` its
 * leading edge along the way out as a share of the area (its left edge as
 * data-x is, for an exit right; its top as data-y is, for an exit down),
 * `ms` how long the move takes. A tile starts where its time in the area
 * puts it on a straight line from the entrance line (just in) to the exit
 * line (DRIFT_FULL_MS in; the exit line is where the tile meets the far
 * side of the area's room), and moves at (distance left) / (time left), so it
 * reaches the exit at three hours in Building, six in review. That is the
 * same speed for every tile, so tiles in one lane keep their gaps; the same
 * answer for a later clock is where the glide had brought them, so the
 * minute's redraw carries on with no jump back. Never on top of another: in
 * each lane (a row for an exit right, a column for an exit down; placeArea
 * keeps them apart) tiles are kept a whole slot apart, and the nth from the
 * exit stops n slots short of it, so none runs into one that has stopped. A
 * "+N More" tile in the lane stays put at the entrance. One order holds
 * across all the lanes too (SP-793): at the start, along the way and at the
 * end, a newer tile is never nearer the exit than an older one. A tile past the full
 * time sits at the exit with `ms` 0. An area leaving any other way has none.
 */
export function glidesOf(area, placed, now = Date.now()) {
  const grid = placed?.grid;
  const way = {
    right: { along: 'col', lane: 'row', lead: AREA_PAD, count: grid?.cols, span: area?.w },
    down: { along: 'row', lane: 'col', lead: area?.head, count: grid?.rows, span: area?.h },
  }[area?.exit];
  const trail = area?.exit === 'down' ? area.foot : AREA_PAD;
  if (!grid || !way) return [];
  const pitch = grid.size + grid.gap;
  const first = way.lead;
  // The way out ends where a tile touches the far side of the area's room, not at its last slot: In review's
  // row (SP-374) holds a single row of full-size tiles, and a glide that ended at the last slot would not move.
  const last = Math.max(way.lead + (way.count - 1) * pitch, way.span - trail - grid.size);
  const full = DRIFT_FULL_MS[area.status];
  const speed = full ? (last - first) / full : 0;
  // placed.tiles runs newest to oldest (placeDrift), so one order holds across every lane (SP-793): at the
  // start, along the way and at the end, a newer tile is never nearer the exit than an older one.
  const items = placed.tiles.map((tile) => ({ tile, lane: tile[way.lane], at: first + driftOf(tile.ticket, now) * (last - first) }));
  // From the oldest back: each no nearer the exit than the older, and a slot behind the one ahead in its lane.
  const ahead = new Map();
  let older = last + pitch;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    older = item.at = Math.min(item.at, older, (ahead.has(item.lane) ? ahead.get(item.lane) : last + pitch) - pitch);
    ahead.set(item.lane, item.at);
  }
  // From the newest on: each no nearer the entrance than the newer, and a slot past the one behind (or the +N More tile).
  const behind = new Map();
  let newer = first - pitch;
  for (const item of items) {
    const base = behind.has(item.lane) ? behind.get(item.lane) : (placed.more && placed.more[way.lane] === item.lane ? first : first - pitch);
    newer = item.at = Math.max(item.at, newer, base + pitch);
    behind.set(item.lane, item.at);
  }
  // Where each stops: the nth from the exit in its lane n slots short of it, and no nearer than any older tile's stop.
  const glides = new Map();
  const taken = new Map();
  let stop = last;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const n = taken.get(item.lane) || 0;
    taken.set(item.lane, n + 1);
    stop = Math.min(stop, last - n * pitch);
    const from = Math.min(item.at, stop);
    glides.set(item.tile, { from, to: stop, ms: speed > 0 ? Math.round((stop - from) / speed) : 0 });
  }
  return placed.tiles.map((tile) => {
    const g = glides.get(tile);
    return { ticket: tile.ticket, from: share(g.from / way.span), to: share(g.to / way.span), ms: g.ms };
  });
}

/** A slot's place inside its area, as shares of the area: `{ x, y, size }`, size a share of the area's width. */
export function slotShare(area, grid, { col, row }) {
  const x = area.x + AREA_PAD + col * (grid.size + grid.gap);
  const y = area.y + area.head + row * (grid.size + grid.gap);
  return { x: share((x - area.x) / area.w), y: share((y - area.y) / area.h), size: share(grid.size / area.w) };
}

/**
 * Which way a "+N More" tile's list opens, so it stays on the map (SP-333):
 * a tile in the left half of the map opens its list to the right
 * (`opens-right`, anchored on the tile's left edge), one in the right half
 * to the left; a tile whose middle is in the bottom half opens upward
 * (`opens-up`), one in the top half downward. Returned as the classes to add.
 */
export function moreOpens(area, grid, { col, row }) {
  const left = area.x + AREA_PAD + col * (grid.size + grid.gap);
  const middle = area.y + area.head + row * (grid.size + grid.gap) + grid.size / 2;
  const across = left / MAP_UNITS.width < 0.5 ? 'opens-right' : 'opens-left';
  const down = middle / MAP_UNITS.height > 0.5 ? 'opens-up' : 'opens-down';
  return `${across} ${down}`;
}

/** A tile's size class: `tile-compact` (a time-only ribbon) or `tile-tiny` (a thin colour band, no words), or ''. */
export function tileSizeClass(size) {
  if (size < TILE_TINY) return 'tile-tiny';
  return size < TILE_COMPACT ? 'tile-compact' : '';
}

/**
 * Where a tile sits, as data the page turns into its place after drawing
 * (no `style=""`: the page's rules forbid it): `data-x`, `data-y` and
 * `data-size`, shares of its area, and `data-fade` on a Live tile.
 */
function placeAttrs(area, grid, slot, fade = null, glide = null) {
  const { x, y, size } = slotShare(area, grid, slot);
  const moves = glide ? ` data-glide="${area.exit}" data-glide-from="${glide.from}" data-glide-to="${glide.to}" data-glide-ms="${glide.ms}"` : '';
  return ` data-x="${x}" data-y="${y}" data-size="${size}"${fade === null ? '' : ` data-fade="${fade}"`}${moves}`;
}

/**
 * The features of the tickets a "+N More" tile holds, one per line, each
 * once: its `data-features`, so a pick in the Features key dims the More
 * tile only when none of its hidden tickets is the picked feature.
 */
export function moreFeatures(hidden) {
  return [...new Set((Array.isArray(hidden) ? hidden : []).map(consoleFeature).filter(Boolean))].join('\n');
}

/**
 * The routes (SP-334, every one drawn since SP-374): each way a ticket moves
 * from one stage to another, drawn as an arrow over the map, in map units.
 * `kind` is `forward` (green: a step on toward Live) or `back` (red: work
 * stops for a question, or goes back to be built again). Each route is the
 * code's, not a picture's:
 *  - Requested → Needs your input: loop-intake writes the spec and asks for
 *    the operator's go; every new ticket takes this route once. There is no
 *    route from Requested straight to Queued.
 *  - Queued → Building: loop-build claims it. Building → In review: its pull
 *    request is open. In review → Ready to launch: review passes it. Ready to
 *    launch → Live: his merge word.
 *  - Building / In review → Needs your input: `ask` mid-build or mid-review.
 *  - Needs your input → Queued, Rework or Live: the relay's hand-back of his
 *    answer (lib/busRelayPlan.js handbackDestination): no pull request yet,
 *    Queued ("go" is one such answer); an open one, Rework; a close word or a
 *    merged one, Live.
 *  - In review → Rework: loop-review's send-back.
 *  - Rework → Building: loop-build claims Rework before fresh work
 *    (lib/loopStatuses.js CLAIMABLE_BY_BUILD).
 * A dead pass's ticket handed back from Building (pass-reconcile) is a
 * repair, not a route work is meant to take, so it is not drawn. `path` is
 * the arrow's points, tail first. Each green arrow is 9 units long, and the
 * border its two areas share passes through the middle of its shaft (the
 * line from the tail to the head's base, the head not counted), so 3.2 units
 * of shaft lie each side of the border and the head is 5.8 past it. The
 * arrows run round the outer edges: across the top row just under the
 * counts, down the right side beside Ready to launch's count, along the
 * bottom of the middle row, up the left. Each lies where no tile can sit (an
 * area's `head` or `foot`) and clear of each area's name and count.
 * Rework → Building stands on the center line of Building's first column of
 * full-size tasks (SP-805): 93.5, the same for one to four tasks.
 * The red arrows are three straight segments (SP-765): one horizontal line
 * along the border between the rows, and a 45 degree diagonal at each end,
 * down and to the left. The left diagonal runs from Building across the
 * corner Queued, Building, Needs your input and Rework share, into Needs
 * your input. The right one runs from In review across the matching point
 * on its own border, into Rework. In review → Needs your input starts on the
 * right diagonal, runs the horizontal line and ends on the left diagonal, so
 * it adds no segment of its own and the two routes into Needs your input show
 * one arrowhead. The stylesheet keeps the Needs your input and Rework counts
 * clear of the arrowheads.
 */
export const MAP_DETOURS = Object.freeze([
  { from: 'Requested', to: 'Needs your input', kind: 'forward', why: 'A new request: its spec waits for your go', help: 'A new request you filed. The [[loop:intake|intake loop]] writes it up as a spec, keeps your own words, and asks for your go. Every new ticket takes this route once; there is no way from [[Requested]] straight to [[Queued]]. Your go then sends it on: [[Needs your input → Queued]].', path: [[28.8, 77], [37.8, 77]] },
  { from: 'Queued', to: 'Building', kind: 'forward', why: 'The build loop takes the next queued ticket', help: 'The [[loop:build|build loop]] claims the next queued ticket. It skips a ticket that waits on another ticket, or that shares files with work already open. Sent-back work is taken first: [[Rework → Building]]. When the pull request is open, the ticket moves on: [[Building → In review]].', path: [[80.8, 5.3], [89.8, 5.3]] },
  { from: 'Building', to: 'In review', kind: 'forward', why: 'Built: its pull request is open for review', help: 'The [[loop:build|build loop]] finished its work and opened a pull request, so the ticket goes to the [[loop:review|review loop]]. The [[loop:review|review loop]] either passes it ([[In review → Ready to launch]]) or sends it back ([[In review → Rework]]).', path: [[118.8, 5.3], [127.8, 5.3]] },
  { from: 'In review', to: 'Ready to launch', kind: 'forward', why: 'Review passes it: it waits for your merge', help: 'The [[loop:review|review loop]] ran the checks, read the code and tried the change, and it passed. The ticket now waits for your merge word, which is the last step: [[Ready to launch → Live]].', path: [[153.8, 46.8], [153.8, 55.8]] },
  { from: 'Ready to launch', to: 'Live', kind: 'forward', why: 'Your merge word: Live', help: 'You gave the merge word. The pull request merges into main and the ticket is [[Live]]. Only you take this route; no loop merges on its own.', path: [[153.8, 76.8], [153.8, 85.8]] },
  { from: 'Needs your input', to: 'Queued', kind: 'forward', why: 'Your go, or an answer before anything is built: back to Queued', help: 'You answered, or said go, on a ticket that has no pull request yet. The ticket goes back to [[Queued]] and the [[loop:build|build loop]] takes it in turn: [[Queued → Building]].', path: [[35, 53.2], [35, 44.2]] },
  { from: 'Needs your input', to: 'Rework', kind: 'forward', why: 'Your answer on a ticket with an open pull request: back to Rework', help: 'You answered on a ticket that already has an open pull request. It goes back to [[Rework]], and the [[loop:build|build loop]] takes it before any fresh work: [[Rework → Building]].', path: [[80.8, 77], [89.8, 77]] },
  { from: 'Needs your input', to: 'Live', kind: 'forward', why: 'Your close word, or its pull request already merged: Live', help: 'You said to close the ticket, or its pull request had already merged. Nothing more is built, and the ticket is [[Live]].', path: [[72.2, 76.8], [72.2, 85.8]] },
  { from: 'Rework', to: 'Building', kind: 'forward', why: 'The build loop takes Rework before fresh work', help: 'The [[loop:build|build loop]] takes a [[Rework]] ticket before any queued one. It fixes what the notes named and pushes to the same pull request. Then the ticket returns to review: [[Building → In review]].', path: [[93.5, 53.2], [93.5, 44.2]] },
  { from: 'Building', to: 'Needs your input', kind: 'back', why: 'A question for you mid-build', help: 'The [[loop:build|build loop]] hit something only you can decide and asked you a question mid-build. The ticket waits for your reply. Your answer takes it back: [[Needs your input → Queued]] or, with a pull request open, [[Needs your input → Rework]].', path: [[87, 47], [78.5, 55.5]] },
  { from: 'In review', to: 'Needs your input', kind: 'back', why: 'A question for you mid-review', help: 'The [[loop:review|review loop]] hit something only you can decide and asked you a question mid-review. The ticket waits for your reply. Your answer takes it back: [[Needs your input → Rework]], or [[Needs your input → Live]] if you close it.', path: [[125, 47], [122, 50], [84, 50], [78.5, 55.5]] },
  { from: 'In review', to: 'Rework', kind: 'back', why: 'Review sends it back', help: 'The [[loop:review|review loop]] found something to fix and sent the ticket back with notes. The [[loop:build|build loop]] picks it up next: [[Rework → Building]].', path: [[125, 47], [116.5, 55.5]] },
].map((d) => Object.freeze({ ...d, path: Object.freeze(d.path.map((p) => Object.freeze(p))) })));

/** An arrowhead's length and half its width, in map units. */
const HEAD_LONG = 2.6;
const HEAD_HALF = 1.8;

/** An arrow's line and its head as SVG path data, the head pointing along the last stretch. */
export function detourPathData(path) {
  const pts = path.map(([x, y]) => [tidy(x), tidy(y)]);
  const [tx, ty] = pts[pts.length - 1];
  const [px, py] = pts[pts.length - 2];
  const len = Math.hypot(tx - px, ty - py) || 1;
  const ux = (tx - px) / len;
  const uy = (ty - py) / len;
  const bx = tx - ux * HEAD_LONG;
  const by = ty - uy * HEAD_LONG;
  // The line stops at the head's base, so its end does not poke through the point.
  const line = [...pts.slice(0, -1), [bx, by]].map(([x, y], i) => `${i ? 'L' : 'M'}${tidy(x)} ${tidy(y)}`).join(' ');
  const head = `M${tx} ${ty} L${tidy(bx - uy * HEAD_HALF)} ${tidy(by + ux * HEAD_HALF)} L${tidy(bx + uy * HEAD_HALF)} ${tidy(by - ux * HEAD_HALF)} Z`;
  return { line, head };
}

/** A route's name as the help shows it and links to it: "Queued → Building". */
export const routeName = (d) => `${d.from} → ${d.to}`;

/**
 * What each stage is, for the help its background opens (SP-800): at most 120
 * words, agreeing with docs/LOOP_CONTRACT.md and the arrow help in MAP_DETOURS.
 * Markers as in MAP_DETOURS: `[[Stage]]`, `[[Route → Name]]` and
 * `[[loop:build|build loop]]` each become a button that swaps the dialog to
 * that help. A test holds each text to every arrow into and out of its stage.
 */
export const STAGE_HELP = Object.freeze({
  Requested: 'Requested holds the words you typed on the tracker page, before anyone has written them up. It exists so nothing you ask for is lost. No ticket is built from here. The [[loop:intake|intake loop]] takes the oldest one, writes the spec and keeps your own words, then asks for your go: [[Requested → Needs your input]]. A request from the page never goes straight to [[Queued]]; it stops in [[Needs your input]] first.',
  'Needs your input': 'Needs your input is where a ticket waits for you. It arrives with a question: a new spec waiting for your go ([[Requested → Needs your input]]), or a decision the [[loop:build|build loop]] or the [[loop:review|review loop]] could not make ([[Building → Needs your input]], [[In review → Needs your input]]). Your reply moves it on, carried out by the [[loop:relay|relay]]: to [[Queued]] ([[Needs your input → Queued]]), to [[Rework]] if it has an open pull request ([[Needs your input → Rework]]), or to [[Live]] if you close it ([[Needs your input → Live]]). No loop moves a ticket out of here by itself.',
  Queued: 'Queued is the line of specified tickets waiting to be built. A ticket arrives when you say go ([[Needs your input → Queued]]), or is filed here directly by a spec pass. The [[loop:build|build loop]] takes the most urgent one next, skipping a ticket that waits on another ticket or shares files with work already open ([[Queued → Building]]). It takes no Queued ticket while a [[Rework]] ticket waits, because finishing sent-back work comes first.',
  Building: 'Building holds the tickets the [[loop:build|build loop]] is working on. It claims one from [[Queued]] ([[Queued → Building]]), or takes sent-back work from [[Rework]] first ([[Rework → Building]]), builds it in its own worktree until the checks pass and opens a pull request. The ticket then moves to [[In review]] ([[Building → In review]]). If it needs a decision only you can make, it asks, and the ticket waits in [[Needs your input]] ([[Building → Needs your input]]). Nothing is merged here.',
  'In review': 'In review holds finished work waiting for a second look. The [[loop:review|review loop]] takes the next ticket that arrives from [[Building]] ([[Building → In review]]), runs the checks, reads the change and tries it. A pass moves the ticket to [[Ready to launch]] ([[In review → Ready to launch]]). Something to fix sends it to [[Rework]] with notes ([[In review → Rework]]). A question only you can answer sends it to [[Needs your input]] ([[In review → Needs your input]]).',
  Rework: 'Rework holds work that must be fixed: a pull request the [[loop:review|review loop]] sent back with notes ([[In review → Rework]]), or one whose question you answered ([[Needs your input → Rework]]). The [[loop:build|build loop]] takes Rework before any new work, claims it into [[Building]] ([[Rework → Building]]), fixes what the notes named and pushes to the same pull request. The ticket then returns to [[In review]] ([[Building → In review]]).',
  'Ready to launch': 'Ready to launch holds work that passed review and waits for your word to merge. A ticket arrives from [[In review]] ([[In review → Ready to launch]]). When you give the merge word, the pull request merges into main and the ticket becomes [[Live]] ([[Ready to launch → Live]]). The [[loop:relay|relay]] carries it out once every check passes again. Where a project has auto-merge lanes, it also merges after an hour with no word from you.',
  Live: 'Live holds work that has shipped. A ticket arrives from [[Ready to launch]] when you give the merge word, or after an hour of silence in an auto-merge lane ([[Ready to launch → Live]]), or from [[Needs your input]] when you close it or its pull request had already merged ([[Needs your input → Live]]). Nothing leaves Live: it is the end of the line. The map shows only the last day\'s launches, fading with age.',
});

/** The title a loop's help shows: "Build Loop" (the relay is just "Relay"). */
const loopTitle = (stage) => (stage.id === 'relay' ? stage.name : `${stage.name} Loop`);

/**
 * One help, by the name a marker or a click gives it (SP-800): a route's name
 * ("Queued → Building"), a stage's ("Building") or `loop:<id>` for one of the
 * Docs page's loop texts (LOOP_QUEUE_STAGES, reused, never copied). Returns
 * `{ title, html }`, or null for a name that is none of these.
 */
export function helpOf(name) {
  const route = MAP_DETOURS.find((d) => routeName(d) === name);
  if (route) return { title: name, html: helpTextHtml(route.help) };
  if (Object.hasOwn(STAGE_HELP, name)) return { title: name, html: helpTextHtml(STAGE_HELP[name]) };
  const loop = name.startsWith('loop:') ? LOOP_QUEUE_STAGES.find((s) => s.id === name.slice(5)) : null;
  return loop ? { title: loopTitle(loop), html: escapeHtml(loop.copy) } : null;
}

/** Help text as HTML: escaped, each `[[name]]` or `[[name|shown words]]` marker a button swapping the dialog to that help. A marker naming no help is left as its words. */
function helpTextHtml(text) {
  return escapeHtml(text).replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name, words) => {
    const shown = words ?? name;
    if (MAP_DETOURS.some((d) => routeName(d) === name)) return `<button type="button" class="link route-link" data-route="${name}">${shown}</button>`;
    const known = Object.hasOwn(STAGE_HELP, name) || (name.startsWith('loop:') && LOOP_QUEUE_STAGES.some((s) => s.id === name.slice(5)));
    return known ? `<button type="button" class="link route-link" data-help="${name}">${shown}</button>` : shown;
  });
}

/**
 * A route's help as HTML (SP-685): its text, escaped, with each `[[Route Name]]`
 * marker turned into a button that opens that route's help (`data-route`);
 * stage and loop markers (SP-800) carry `data-help`. A marker naming no help
 * is left as plain text, though a test fails on one.
 */
export function routeHelpHtml(route) {
  return helpTextHtml(route.help);
}

/**
 * The routes as one SVG laid over the map (SP-334), in the map's own units
 * (viewBox MAP_UNITS), so each arrow stays on the border it crosses as the
 * map scales. Each arrow is a `detour detour-<kind>` group (`forward` green,
 * `back` red) naming its route (`data-from`, `data-to`) with a hover title
 * saying when a ticket takes it. Each is also a button (SP-685): reached with
 * Tab, opened with a click, Enter or Space, showing the route's help.
 */
export function renderDetours() {
  // An SVG has no z-index: later in the markup is on top, so the red arrows are drawn first and the green ones over them.
  const drawOrder = [...MAP_DETOURS.filter((d) => d.kind === 'back'), ...MAP_DETOURS.filter((d) => d.kind !== 'back')];
  const arrows = drawOrder.map((d) => {
    const { line, head } = detourPathData(d.path);
    return `<g class="detour detour-${d.kind}" data-from="${escapeHtml(d.from)}" data-to="${escapeHtml(d.to)}" tabindex="0" role="button" aria-label="${escapeHtml(`${routeName(d)}: open its help`)}">`
      + `<title>${escapeHtml(`${routeName(d)}: ${d.why}`)}</title>`
      + `<path class="detour-line" d="${line}"/><path class="detour-head" d="${head}"/></g>`;
  });
  const said = MAP_DETOURS.map((d) => `${d.from} to ${d.to}`).join('; ');
  return `<svg class="map-detours" viewBox="0 0 ${MAP_UNITS.width} ${MAP_UNITS.height}" role="group" aria-label="${escapeHtml(`Routes: ${said}`)}">${arrows.join('')}</svg>`;
}

/** The line above the map, under the filter bar, saying what the arrows are. */
export const DETOURS_KEY = 'Green arrows move a ticket forward; red arrows send it back, to wait on your answer or to be built again. Click an arrow to read when a ticket takes it, or the empty part of a stage to read what the stage is for.';

/**
 * The /in-flight answer as the Console shows it for one project (its
 * Project picker): only that project's tickets, every project still listed
 * for the picker. `slug` empty, or naming no project in the answer, is "All
 * Projects": the answer as it came. The map, its counts and the
 * Features key are all drawn from what this returns, so they agree.
 */
export function consoleForProject(answer, slug) {
  const projects = Array.isArray(answer?.projects) ? answer.projects : [];
  const tickets = Array.isArray(answer?.tickets) ? answer.tickets : [];
  if (!slug || !projects.some((p) => p.slug === slug)) return { ...answer, projects, tickets };
  return { ...answer, projects, tickets: tickets.filter((t) => t.project === slug) };
}

/**
 * The Console as HTML (SP-333, replacing SP-233's stage columns): the map,
 * MAP_AREAS each a
 * `map-area` with its name, its count and its tiles placed by placeArea. The
 * map's areas come in the loop's own order, so a narrow screen, which stacks
 * them, reads the same path. Live shows the launches /in-flight sends (the last day's, on the server's clock), each
 * fading with age. The routes' arrows (renderDetours, SP-334) lie over the
 * areas, with a line above the map saying what green and red mean. A ticket whose
 * status is not on the map is listed under it ("Other Statuses"), so no
 * ticket is ever left off. `running` lists the glide areas whose lane is
 * running a pass (runningAreas): each carries `running`, and its tiles glide
 * toward its exit by their data-glide, data-glide-from, data-glide-to and
 * data-glide-ms (glidesOf); app.css also pulses Building's background while
 * it runs (SP-365), never In review's (SP-366). The page keeps the class in step
 * with GET /pipeline between redraws.
 */
export function renderConsole(answer, now = Date.now(), { running = [] } = {}) {
  const tickets = Array.isArray(answer?.tickets) ? answer.tickets : [];
  const projects = new Map((Array.isArray(answer?.projects) ? answer.projects : []).map((p) => [p.slug, p]));
  const onMap = new Set(MAP_AREAS.map((a) => a.status));
  // Which Live tickets are recent enough to show is the server's answer (consoleOf, on its clock); the page only fades them.
  const shown = tickets;
  const tile = (t, opts) => renderConsoleTile(t, projects.get(t.project), now, opts);
  const areaHtml = (area) => {
    const here = shown.filter((t) => t.status === area.status);
    const placed = placeArea(area, here, now);
    const sizeClass = tileSizeClass(placed.grid.size);
    const glides = Object.hasOwn(GLIDE_AREAS, area.status) ? glidesOf(area, placed, now) : [];
    const tiles = placed.tiles.map(({ ticket, col, row }, i) => {
      const fade = area.status === 'Live' ? liveFade(ticket, now) : null;
      return tile(ticket, { attrs: placeAttrs(area, placed.grid, { col, row }, fade, glides[i] ?? null), size: sizeClass });
    });
    if (placed.more) {
      const n = placed.more.hidden.length;
      const hung = hangupsHidden(placed.more.hidden.map(hangupOf).filter(Boolean).map((h) => h.handRun));
      tiles.push(`<details class="tile more ${moreOpens(area, placed.grid, placed.more)}${sizeClass ? ` ${sizeClass}` : ''}" data-stage="${escapeHtml(area.status)}" data-features="${escapeHtml(moreFeatures(placed.more.hidden))}"${placeAttrs(area, placed.grid, placed.more)}>`
        + `<summary aria-label="${escapeHtml(`${n} more in ${area.status}${hung.count ? `; ${hung.spoken}` : ''}`)}">+${n} More${hung.count ? `<span class="hangup-dot${hung.handRun ? ' hand-run' : ''}" aria-hidden="true"></span>` : ''}</summary>`
        + `<ul class="more-list">${placed.more.hidden.map((t) => `<li${hangupOf(t) ? ' class="hung"' : ''}><a href="/t/${encodeURIComponent(String(t.id ?? ''))}">${escapeHtml(String(t.id ?? ''))}</a>${renderHangupButton(t, projects.get(t.project)?.name)} ${escapeHtml(t.name ?? '')}<span class="tile-popup-text" hidden>${renderTilePopup(t, now)}</span></li>`).join('')}</ul></details>`);
    }
    // SP-780: Queued's link icons stand beside the tiles, never inside one (each tile is a link itself).
    if (area.status === 'Queued') tiles.push(...linkIconsOf(placed.tiles).map(renderLinkIcon));
    const runs = running.includes(area.status) ? ' running' : '';
    return `<section class="map-area${runs}" data-stage="${escapeHtml(area.status)}" data-area="${escapeHtml(area.status)}"`
      + ` data-x="${share(area.x / MAP_UNITS.width)}" data-y="${share(area.y / MAP_UNITS.height)}" data-w="${share(area.w / MAP_UNITS.width)}" data-h="${share(area.h / MAP_UNITS.height)}">`
      + `<h2><button type="button" class="stage-name" aria-haspopup="dialog">${escapeHtml(area.status)}</button><span class="count quiet">${here.length}</span></h2>`
      + `<div class="tiles">${tiles.join('')}</div></section>`;
  };
  const others = shown.filter((t) => !onMap.has(t.status));
  const other = others.length
    ? `<section class="console-other"><h2>Other Statuses</h2><div class="tiles">${others.map((t) => tile(t)).join('')}</div></section>`
    : '';
  return `<div class="console"><p class="map-detours-key quiet">${escapeHtml(DETOURS_KEY)}</p>`
    + `<div class="console-map" role="group" aria-label="The loop">${MAP_AREAS.map(areaHtml).join('')}${renderDetours()}</div>${other}</div>`;
}

// ── Suggest Next Tasks (SP-251) ──────────────────────────────────────────────

// ── Tiles that moved between two redraws (SP-335) ─────────────────────────────
/**
 * How far a tile must have shifted, in the units its places are given in (the
 * page gives pixels from the map's corner), before it slides: less is a
 * rounding wobble, drawn in place.
 */
export const MOVE_MIN = 1;

/**
 * What changed on the Console's map between two redraws (SP-335), from two
 * lists of `{ id, x, y }`, each tile's place by ticket id: `moved` the tiles in
 * both whose place changed (each with `dx`, `dy`, how far it went), `still`
 * the ids in both that stayed put, `added` the ids new to the board, `gone`
 * the tiles that left it (with their old place, where they fade out). A
 * `before` of null is the page's first draw: every tile is `still`, so nothing
 * moves or fades on arrival. An id listed twice counts once, its first place.
 */
export function tileMoves(before, after, min = MOVE_MIN) {
  const byId = (list) => {
    const out = new Map();
    for (const t of Array.isArray(list) ? list : []) {
      if (t && t.id != null && !out.has(String(t.id))) out.set(String(t.id), t);
    }
    return out;
  };
  const now = byId(after);
  if (before == null) return { moved: [], still: [...now.keys()], added: [], gone: [] };
  const was = byId(before);
  const moved = [];
  const still = [];
  const added = [];
  for (const [id, t] of now) {
    const old = was.get(id);
    if (!old) { added.push(id); continue; }
    const dx = Number(t.x) - Number(old.x);
    const dy = Number(t.y) - Number(old.y);
    if (Math.abs(dx) >= min || Math.abs(dy) >= min) moved.push({ id, dx, dy });
    else still.push(id);
  }
  const gone = [...was].filter(([id]) => !now.has(id)).map(([id, t]) => ({ id, x: t.x, y: t.y }));
  return { moved, still, added, gone };
}
