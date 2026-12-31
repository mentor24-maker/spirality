/**
 * The tracker's web API: the addresses the loops and Dane's page call to
 * read and move tickets, and the page itself. Design: docs/TRACKER_MVP.md, "The API".
 *
 * Plain Node `node:http`, no outside packages. Every call carries its
 * caller's own token (`Authorization: Bearer <token>`), so the author of a
 * write is the token's actor, a fact rather than a guess. Each call maps to
 * the store function of the same purpose; the store keeps the data true
 * (statuses, the atomic guards), and the contract's own rules stay in the
 * door.
 *
 * Answers are JSON:
 *   401  no token, or a token no actor holds
 *   403  a call only a person may make, from a machine's token
 *   404  an unknown project, ticket or address, or (to a person who is not
 *        an admin) a project they are not a member of, or a ticket on one:
 *        the same words either way, so it never says the thing exists,
 *        with `yourProjectsOnly: true` (requireProject, requireTicket)
 *   409  a guarded move found the ticket moved: `{ error, status, version }`,
 *        or a delete found the ticket started: `{ error: 'not-deletable', status }`,
 *        or a project delete found it holds tickets: `{ error: 'has-tickets', tickets }`,
 *        or an invite's email already has an account or an open invite,
 *        or a role change would leave the tracker with no admin,
 *        or a member change names someone already a member, or a project's
 *        owner or operator
 *   502  an invite whose email did not go out (no invite is left open)
 *   503  an invite with no mail sender or no tracker address (nothing made)
 *   400  a bad field, or a body that names another author
 *   403  a write only a person may make, asked by a loop's token, or a
 *        role or member change asked by someone who is not an admin,
 *        or a ticket delete by a person whose role lacks ticket.delete:
 *        `{ error: 'cannot-delete', ticket, role }`, or a ticket edit by a
 *        person whose role lacks ticket.edit or who is not on its project:
 *        `{ error: 'cannot-edit', ticket, project, role }`, or a ticket
 *        filed by a person whose role lacks ticket.create:
 *        `{ error: 'cannot-file', project, role }`, or a tracker-wide
 *        setting (a project's details, adding one, an invite, setup
 *        answers, the stage colours) asked by someone who is not an admin:
 *        `{ error: 'admin-only', role }`
 * A ticket's attachments are the one call whose body is not JSON: `POST
 * /tickets/<id>/attachments` takes the file's raw bytes
 * (`content-type: application/octet-stream`), its name in `x-file-name`
 * (percent-encoded) and its type in `x-file-type`, up to MAX_ATTACHMENT
 * (10 MB; bigger answers 413 and stores nothing). That content type and
 * those headers are ones only the page's own script can send, never a form
 * on another site. A download (`GET /tickets/<id>/attachments/<n>`) is
 * always sent as a file to save, never a page to open, so an uploaded HTML
 * file cannot run as the tracker's own page. Renaming one (`PATCH
 * /tickets/<id>/attachments/<n>`, `{ name }`) and removing one (`DELETE`)
 * are ordinary JSON calls. A project's context documents
 * (`/projects/<slug>/docs`) are uploaded and downloaded the same
 * way, listed by `GET /projects/<slug>/docs` and removed one at a time by
 * `DELETE /projects/<slug>/docs/<n>`; only someone who can see the project
 * reaches any of them, and only someone who may change its tickets
 * (`requireCanChange`, else 403 `cannot-edit`) uploads or removes one.
 * A project's topics are listed by `GET /projects/<slug>/topics`
 * and made one at a time by `POST /projects/<slug>/topics` (`{ name,
 * description }`, a name required), behind the same project check;
 * one is changed by `PATCH /projects/<slug>/topics/<n>` and deleted (taken
 * off every ticket carrying it) by `DELETE /projects/<slug>/topics/<n>`.
 * Its tags are listed and made the same way at `/projects/<slug>/tags`;
 * one is renamed or given a description by `PATCH
 * /projects/<slug>/tags/<name>` (`{ name, description }`) and deleted by
 * `DELETE /projects/<slug>/tags/<name>`, on every ticket carrying it.
 * Its API usage rows (the Reporting page's API Usage report) are
 * listed by `GET /projects/<slug>/usage` and recorded one at a time by
 * `POST /projects/<slug>/usage` (`{ at, action, model, ticket, input,
 * output, cacheWrite, cacheRead, session }`; a session already recorded for
 * that model is a 409); one is changed by `PATCH /projects/<slug>/usage/<n>`
 * and removed by `DELETE /projects/<slug>/usage/<n>`, behind the same
 * project check; recording, changing and removing one also need the right
 * to change the project's tickets (403 `cannot-edit` otherwise).
 * What the paid Claude API key has spent over every project, and whether the
 * home project's daily limit allows more, is `GET /paid-api-spend`.
 * A refused write writes nothing. A token never appears in an answer or a
 * log line: the log names the actor id, never the header.
 *
 * Two calls answer without a token, because an emailed link is their proof
 * (docs/TRACKER_MVP.md, "Sign-ins"): `POST /account/link` says what a link
 * is for, and `POST /account/set-password` uses it. The link's token and the
 * password travel only in the JSON body, never in an address, so neither
 * can reach the log; a refusal answers the store's own code.
 *
 * A person signs in from the page with an email and a password
 * (`POST /signin`), which starts a session held in a cookie the page's
 * script cannot read; `POST /signout` ends it, and `POST /account/forgot`
 * emails a reset link. A call is signed in by a bearer token (every loop,
 * and a person's own token, as before) or by a person's session cookie; a
 * cookie never stands for a machine. A write made with the cookie must say
 * `content-type: application/json`, which a plain form on another site
 * cannot send, so another site can never write as the person signed in.
 *
 * Run directly, it opens the store at TRACKER_DB and listens on
 * TRACKER_PORT; both must be set, nothing is assumed. TRACKER_HOST is the
 * address it listens on: 127.0.0.1 (this machine only) unless set, and
 * 0.0.0.0 for every machine on the home network.
 */
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAX_ATTACHMENT, openStore, StoreError } from './store.mjs';
import { claudeAccountRecordFile, CLAUDE_ACCOUNT_RECORD } from '../scripts/lib/claudeAccount.mjs';
import { laneFile } from '../scripts/lib/laneFiles.mjs';
import { claudeCommandOf, CLAUDE_COMMAND_VAR, CLAUDE_TOKEN_VAR, claudeTokenFromDoppler, suggestTitles, ALTERNATIVE_COUNT, EXAMPLE_COUNT, TIME_LIMIT_MS as SUGGEST_TIME_LIMIT_MS, TitleSuggestError } from './titleSuggest.mjs';
import { newestReleaseReader, OWN_PROJECT_RELEASE, releaseRemote } from '../lib/releases.mjs';
import { controlOf, GROUPS } from './pipelineControls.mjs';
import { SOURCE as IMPORT_SOURCE } from './import.mjs';
import { filmDirOf, filmState, noteEnded, watchFilms, startFilm, findFilm, filmReply, pipeFilm, describeFilters } from './films.mjs';
import { boardOf, everyProjectBoardOf, everyProjectTopicsOf, consoleOf, lookupTickets, PRIORITIES, prToCheck, prsToCheck, projectDetailsOf, projectOverviewOf, projectsList, readSearchFilters, recentTasksOf, RECENT_LIMITS, RECENT_RANGES, reportsOf, REPORT_TYPES, searchTickets, stageColoursOf, threadOf, commentAuthorOf, waitingFor, busUnseen, pipelineControlsOf, paidApiSpendOf } from './pageData.mjs';
import { ghPrState, prStateCache } from './prState.mjs';
import { createHangups } from './hangups.mjs';
import { ghMainRuns, mainRunsCache } from './ciState.mjs';
import { alertsOf, healthOf, laneProjectsOf } from './diagnostics.mjs';
import { codeSizeCache, codeSizeOf, ghLanguages } from './codeSize.mjs';
import { ghFileText, listedFile, markable, sqlHandoffsOf } from './sqlHandoffs.mjs';
import { createNotifier, DEFAULT_FROM, handOverEmailLine, MAIL_FROM, MAIL_KEY, mailEnvFromDoppler, mailSettingsFromEnv, resendSender, textSettings } from './notify.mjs';
import { sendInvite, sendResetLink } from './account.mjs';
import { guessProject } from './projectGuess.mjs';
import { relatedTasks } from './relatedTasks.mjs';
import { askProject, CHECK_TIME_LIMIT_MS } from './projectCheck.mjs';
import { createSuggester, recentlyClosedOf, suggestKnown, ticketsInput, GUIDANCE_LIMIT } from './nextSuggest.mjs';
import { findConfigFile, loadProjectConfig } from '../lib/projectConfig.mjs';
import { dopplerAccess, dopplerWriteAccess } from './dopplerAccess.mjs';
import { retryInBackground } from './keysRetry.mjs';
import { createClaudeSignIn, SIGN_IN_CACHE_MS } from './claudeSignIn.mjs';
import { createAccountSwitch, SwitchError } from './claudeAccountSwitch.mjs';
import { createAiAccounts, PAID_RETURN_EVERY_MS, PAID_RETURN_FIRST_MS } from './aiAccounts.mjs';
import { saveAnswers, setupFields, setupList, setupOf, startSetup, SetupError } from './setup.mjs';
import busRelayPlan from '../lib/busRelayPlan.js';
import { pipelineOf, wakeTimesOf } from './pipeline.mjs';
import { offlineOf } from './offline.mjs';
import { visibleProjects } from './pageData-common.mjs';
import { createLaneWaker, runWakeCommand } from './wakeLanes.mjs';
import { listCommands, REPO_ROOT } from './commands.mjs';
import { listDocs, readDoc } from './docsFolder.mjs';
import { writeDueReports } from './progressReport.mjs';
import { createTopFive } from './topDevelopments.mjs';
import { localModelConfig, LOCAL_URL_VAR } from './localModel.mjs';
import { postDueDigests } from './weeklyDigest.mjs';
import { sendDueTexts as sendProductionSqlTexts } from './productionSqlText.mjs';
import loopStatuses from '../lib/loopStatuses.js';
import { CLASS_FIELDS, TYPE_LABELS, filedClass } from '../lib/ticketClass.js';
import { PAGE_SCRIPTS, RENDER_SCRIPTS } from './pageScripts.mjs';

/**
 * The session cookie's name and how long it lasts: 30 days, the store's own
 * session lifetime. On the home network the tracker is plain http, where a
 * `Secure` cookie would never be sent back, so the cookie goes without it
 * there; through the public address (`trackerPublicUrl`, Tailscale Funnel's
 * https) it always carries `Secure` (`cookieFlags`).
 */
const SESSION_COOKIE = 'tracker_session';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const COOKIE_FLAGS = 'HttpOnly; SameSite=Strict; Path=/';

/** What every answer through the public address carries: browsers keep to https for that name for a year. */
const HSTS = 'max-age=31536000';

/**
 * Whether a request came in through the public address (`trackerPublicUrl`). Tailscale
 * Funnel ends the https itself and hands the request to the tracker on
 * 127.0.0.1, saying so: `X-Forwarded-Proto: https`, a
 * `Tailscale-Funnel-Request` header, and the public name in `Host`. Any one
 * of them counts. Someone on the home network who sends one by hand only
 * gets the stricter answer (a `Secure` cookie their http page never sends
 * back), so a false "public" never weakens anything.
 */
export function viaPublicAddress(req, publicHost = null) {
  const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  if (req.headers['tailscale-funnel-request'] != null) return true;
  return publicHost != null && String(req.headers.host ?? '').trim().toLowerCase() === publicHost;
}

/** The session cookie's flags for this request: `Secure` added through the public address. */
function cookieFlags(isPublic) {
  return isPublic ? `${COOKIE_FLAGS}; Secure` : COOKIE_FLAGS;
}

/** Sign-in failures: this many for one email within the window refuse that email for LOCK_MS. */
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
/**
 * Sign-in failures at one door across every email: this many within the
 * window refuse every sign-in at that door for LOCK_MS. Trying a fresh email
 * each time never trips the per-email lock, and requests through the public
 * address all come from the Mini itself, so there is no address to count by.
 */
const MAX_DOOR_FAILURES = 30;
/** Password checks running at once at one door; one more is refused straight away. */
const MAX_SIGNIN_CHECKS = 4;

/**
 * Reset emails (`POST /account/forgot`), which need no token or session: one
 * account's email gets at most one every RESET_GAP_MS and RESET_PER_DAY a
 * day, and each door (the public address, the home network) sends at most
 * RESET_PER_HOUR in all. A refused one answers the same "on its way" and only
 * says so in the log, so the limit tells a caller nothing about an account.
 */
const RESET_GAP_MS = 15 * 60 * 1000;
const RESET_PER_DAY = 4;
const RESET_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** The one answer to a wrong password and to an unknown email, so neither says which. */
const NO_MATCH = 'That email and password do not match.';

/** The largest request body accepted, in bytes. A ticket description fits easily. */
const MAX_BODY = 1024 * 1024;

/** Store refusals that mean "no such thing", answered 404 rather than 400. */
const NOT_FOUND_CODES = new Set(['unknown-ticket', 'unknown-project', 'unknown-invite', 'unknown-attachment', 'unknown-topic', 'unknown-tag', 'unknown-usage']);
/** setRole's refusals that are not a bad field: a non-admin is forbidden, and the last admin's change conflicts with the tracker's state. */
const ROLE_REFUSALS = Object.freeze({ 'not-admin': 403, 'last-admin': 409 });
/** addMember's and removeMember's refusals that are not a bad field. */
/** The release writes' refusals that are not a bad field; `write-failed` is the store's read-back. */
const RELEASE_REFUSALS = Object.freeze({ 'own-project': 409, 'not-allowed': 403, 'nothing-to-roll-back-to': 409, 'write-failed': 500 });
const MEMBER_REFUSALS = Object.freeze({ 'not-admin': 403, 'already-member': 409, 'required-member': 409, 'not-member': 404, 'unknown-project': 404 });
/** moveTicket's refusals that are not a bad field; `write-failed` is the store's read-back. */
const MOVE_REFUSALS = Object.freeze({ 'cannot-edit': 403, 'same-project': 409, 'write-failed': 500 });

/** The HTTP status each refused invite answers with (tracker/account.mjs sendInvite); any other is 400. */
const INVITE_REFUSALS = Object.freeze({ 'duplicate-email': 409, 'duplicate-invite': 409, 'no-mail': 503, 'no-address': 503, 'not-sent': 502 });

/** The fields a new ticket may carry. */
const FILE_FIELDS = Object.freeze(['name', 'description', 'status', 'priority', 'tags', 'assignee', 'loopNote', 'type', 'startedBy', 'outcome']);
/** The fields an API usage row may carry; `session` only when it is recorded. */
const USAGE_FIELDS = Object.freeze(['at', 'action', 'model', 'ticket', 'input', 'output', 'cacheWrite', 'cacheRead', 'session', 'account']);

/** An API usage write's body: a JSON object, else refused (`bad-body`). */
function usageBody(body) {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad-body', 'send the API usage row as a JSON object; nothing was saved.');
  return body;
}

/**
 * API usage rows' totals per model, most tokens first: `{ model,
 * actions, input, output, cacheWrite, cacheRead, total }`, `actions` being
 * how many rows name it.
 */
export function usageByModel(rows) {
  const by = new Map();
  for (const r of rows) {
    const m = by.get(r.model) ?? { model: r.model, actions: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 };
    m.actions += 1;
    for (const k of ['input', 'output', 'cacheWrite', 'cacheRead', 'total']) m[k] += r[k];
    by.set(r.model, m);
  }
  return [...by.values()].sort((a, b) => b.total - a.total || a.model.localeCompare(b.model));
}

/**
 * When this week began, as milliseconds: Monday 00:00 in Mountain time
 * (the zone the weekly limit resets in), for the moment `at`.
 */
export function usageWeekStart(at) {
  const zone = { timeZone: 'America/Denver' };
  const day = new Date(at).toLocaleDateString('en-CA', zone).split('-').map(Number);
  const weekday = new Date(Date.UTC(day[0], day[1] - 1, day[2])).getUTCDay();
  const monday = Date.UTC(day[0], day[1] - 1, day[2] - ((weekday + 6) % 7));
  // Denver is 7 hours behind UTC in winter and 6 in summer; the one whose local hour is 0 is midnight.
  for (const hours of [7, 6]) {
    const t = monday + hours * 3600000;
    if (Number(new Date(t).toLocaleString('en-US', { ...zone, hour: 'numeric', hourCycle: 'h23' })) === 0) return t;
  }
  return monday + 7 * 3600000;
}

/**
 * This week's API usage totals per Claude account, most tokens first, from
 * the rows at or after Monday 00:00 Mountain: `{ account, actions, input,
 * output, cacheWrite, cacheRead, total }`. A row naming no account is
 * counted under `account: null` (the page says Unknown Account).
 */
export function usageByAccount(rows, at) {
  const from = usageWeekStart(at);
  const by = new Map();
  for (const r of rows) {
    if (!(Date.parse(r.at) >= from)) continue;
    const key = r.account || null;
    const m = by.get(key) ?? { account: key, actions: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 };
    m.actions += 1;
    for (const k of ['input', 'output', 'cacheWrite', 'cacheRead', 'total']) m[k] += r[k];
    by.set(key, m);
  }
  return [...by.values()].sort((a, b) => b.total - a.total || String(a.account ?? '~').localeCompare(String(b.account ?? '~')));
}

/** What the Add Task box's project check reads: the words about to be filed. */
const CHECK_FIELDS = Object.freeze(['name', 'description']);
/** What the Add Task box's Related Tasks column sends. */
const RELATED_FIELDS = Object.freeze(['project', 'name', 'description', 'ticket']);
/** What the title suggester reads: the description, and the title when one was typed. */
const SUGGEST_FIELDS = Object.freeze(['description', 'title']);
/** What the page shows for each refused suggestion: plain words, never the run's own output. */
const SUGGEST_MESSAGES = Object.freeze({
  'no-description': 'Write a description first: the titles are suggested from it.',
  'no-claude': 'Title suggestions are not available: Claude is not set up on the tracker\'s machine. Write your own title.',
  'too-slow': 'The title suggestions took too long and were stopped. Try again, or write your own.',
  'bad-answer': 'The title suggestions came back garbled. Try again, or write your own.',
  failed: 'No titles could be suggested this time. Try again, or write your own.',
  busy: 'The tracker is suggesting titles for others right now. Try again in a moment, or write your own.',
});
/** The answer each refused suggestion gets (tracker/titleSuggest.mjs); any other code is 502. */
const SUGGEST_REFUSALS = Object.freeze({ 'no-description': 400, 'no-claude': 503, 'too-slow': 504, 'bad-answer': 502, failed: 502, busy: 429 });
/** The busy answer to a person whose own title run is still going. */
const SUGGEST_BUSY_FOR_YOU = 'Titles are already being suggested for you. Wait for them, or try again in a moment.';
/**
 * How many title runs may go at once on the whole tracker. Each is a Claude
 * run on this machine, drawing on the quota and memory the lanes need; past
 * it a request is refused with 429 `busy`, never queued. Each person (and
 * each loop) may have one going at a time. A test sets its own with
 * `titleRunCap`.
 */
export const TITLE_RUN_CAP = 3;

/** The fields a new project may carry. */
const PROJECT_FIELDS = Object.freeze(['name', 'slug', 'prefix', 'url', 'logo', 'owner', 'repo', 'alertEmail', 'alertPhone']);

/** The fields a project change may carry. Its slug and prefix build every ticket's id, so they never change. */
const PROJECT_CHANGE_FIELDS = Object.freeze(['name', 'url', 'logo', 'owner', 'repo', 'alertEmail', 'alertPhone', 'overview', 'handOverEmail', 'supabaseUrl']);
const PROJECT_FIXED_FIELDS = Object.freeze(['slug', 'prefix']);

/**
 * A slug is the project's own part of every address (`/projects/<slug>`):
 * small letters, digits and single hyphens. `new` is the Create Project
 * form's own address, so no project may take it.
 */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_SLUGS = Object.freeze(['new']);

/** The fields a change may carry, besides its guards. */
// `topics` is the whole new list of the ticket's topic ids.
// `type`, `startedBy` and `outcome` are the ticket's class (lib/ticketClass.js).
const CHANGE_FIELDS = Object.freeze(['name', 'description', 'status', 'priority', 'tags', 'assignee', 'loopNote', 'topics', 'type', 'startedBy', 'outcome']);

/**
 * The statuses a person may move a ticket to from the ticket page, in the
 * contract's order. Not `Needs your input` or `Ready to launch`: only `ask`
 * sets those, with an operator card. Not `Building` or `In review`: a loop
 * claims and verifies those. The page offers only these; it does not decide them.
 */
const PERSON_STATUSES = Object.freeze(['requested', 'rework', 'queued', 'live']
  .map((s) => ({ value: s, label: loopStatuses.DISPLAY[s] })));

/**
 * The ticket page's three class pickers (lib/ticketClass.js): each field's
 * values with their labels, in the contract's order. The same in every
 * project: they are part of the contract, not a project's config.
 */
const CLASS_CHOICES = Object.freeze(Object.fromEntries(Object.entries(CLASS_FIELDS)
  .map(([field, spec]) => [field, spec.values.map((v) => ({ value: v, label: spec.labels[v] }))])));

/**
 * Dane's page (tracker/web/): the only files served without a token, and the
 * only ones served at all, by name. The page holds no data; everything it
 * shows comes through the API below with his token. `/`, `/t/<id>`, `/board` and
 * `/board/<project>` (retired: the page opens the List), `/list`, `/list/<project>`, `/console` (every
 * ticket in flight), `/new` (the New request
 * form), `/settings` (the stage colours) and `/set-password` (an emailed
 * link's page, `?link=<token>`, which the page reads and never sends back
 * in an address) all answer the page itself, so each address opens its own view;
 * `/projects`, `/projects/<project>`, `/projects/<project>/overview` and `/search` do too, for a browser opening them,
 * and `/projects/<project>/edit` (the Edit project form) and `/users` (the
 * Users page) always do. `/people`, the Users page's old address, sends a
 * browser on to `/users` (see pageRedirect); the page's own call to
 * `/people` still gets the data.
 */
const WEB_DIR = new URL('./web/', import.meta.url);
/** This repository's own documentation folder, which the Docs page lists. */
const DOCS_DIR = fileURLToPath(new URL('../docs/', import.meta.url));
const WEB_FILES = Object.freeze({
  'index.html': 'text/html; charset=utf-8',
  'app.css': 'text/css; charset=utf-8',
  'phone.css': 'text/css; charset=utf-8',
  'boot.js': 'text/javascript; charset=utf-8',
  ...Object.fromEntries(PAGE_SCRIPTS.map((name) => [name, 'text/javascript; charset=utf-8'])),
  ...Object.fromEntries(RENDER_SCRIPTS.map((name) => [name, 'text/javascript; charset=utf-8'])),
  'wordmark.png': 'image/png',
  'icon.png': 'image/png',
  'loop-queue-diagram.png': 'image/png',
  'title-star.png': 'image/png',
});

/**
 * The page may run only its own scripts and talk only to this server; it may
 * show images from elsewhere (a project's logo is an image's web address),
 * which cannot run anything, and sends them no referrer. With
 * every ticket's text escaped before it is drawn, this is the second lock: an
 * injected script would not run even if escaping ever missed one.
 */
const PAGE_HEADERS = Object.freeze({
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' http: https: data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-cache',
});

/**
 * Every address the server answers with the page, one entry per shape, so
 * tracker/web-phone-pages.test.mjs can hold each to the phone list in
 * tracker/phonePages.mjs. `PAGE_ADDRESSES` are whole addresses,
 * `PAGE_SHAPES` are addresses with a part that varies, each one shape with no
 * `|` in it, and `PAGE_HTML_ONLY_*` answer with the page only to a browser
 * (the same address is also a data call). A page is added here, never
 * inside pageFile.
 */
export const PAGE_ADDRESSES = ['/', '/tasks', '/board', '/list', '/lanes', '/console', '/new', '/settings', '/mlist', '/set-password', '/reporting', '/reporting/usage', '/users', '/docs', '/topics'];
export const PAGE_SHAPES = [/^\/t\/[^/]+$/, /^\/board\/[^/]+$/, /^\/list\/[^/]+$/, /^\/lanes\/[^/]+$/, /^\/projects\/[^/]+\/edit$/, /^\/docs\/[^/]+\/.+$/, /^\/setup\/[^/]+\/answers$/];
export const PAGE_HTML_ONLY_ADDRESSES = ['/projects', '/search'];
export const PAGE_HTML_ONLY_SHAPES = [/^\/projects\/[^/]+$/, /^\/projects\/[^/]+\/overview$/, /^\/setup\/(?!fields$)[^/]+$/];

/**
 * The page file a GET of `pathname` answers with, or null when it is not a
 * page address. `/projects` is both the Projects screen and the call that
 * lists them, and `/projects/<project>` both a project's details page and
 * the call that reads them (`/projects/new` is the Create Project form), and
 * `/projects/<project>/overview` both its Overview page and the call that
 * reads its figures, and
 * `/search?q=<term>` both the search results page and the search itself,
 * and `/setup/<slug>` (`/setup/new` the Set up a project form) both a
 * project's setup page and the call that reads it: a browser opening the address asks for HTML and
 * gets the page; the page's own call asks for anything and gets the data.
 */
function pageFile(pathname, accept = '') {
  if (PAGE_HTML_ONLY_ADDRESSES.includes(pathname) || PAGE_HTML_ONLY_SHAPES.some((re) => re.test(pathname))) return /\btext\/html\b/.test(accept) ? 'index.html' : null;
  // A page under the Docs page, such as one of the substrate's own
  // documentation files, and a project's setup answers: the page itself
  // draws what the rest names.
  if (PAGE_ADDRESSES.includes(pathname) || PAGE_SHAPES.some((re) => re.test(pathname))) return 'index.html';
  const m = /^\/web\/([^/]+)$/.exec(pathname);
  return m && Object.hasOwn(WEB_FILES, m[1]) ? m[1] : null;
}

/**
 * Where a GET of `pathname` sends a browser instead, or null. `/people` was
 * the Users page's address: a browser opening it (an old bookmark) is sent
 * on to `/users`, while the page's and the onboarding scripts' own call to
 * `/people` (which does not ask for HTML) still gets the data. The send-on
 * is temporary (302) and never cached, because a browser keys a cached
 * redirect by address alone: a cached one would send the page's own data
 * call to the page too.
 */
function pageRedirect(pathname, accept = '') {
  if (pathname === '/people' && /\btext\/html\b/.test(accept)) return '/users';
  return null;
}

/**
 * True for a browser read (GET or HEAD, asking for HTML, no Authorization
 * header) that failed with the sign-in refusal or with "no such call": those
 * go on to the front page. A bearer-token call, or one that does not ask for
 * HTML (every call the page and the loops make), keeps its JSON answer.
 */
function browserAsksForPage(req, err) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.headers.authorization != null) return false;
  if (!/\btext\/html\b/.test(req.headers.accept ?? '')) return false;
  return (err.status === 401 && err.code === 'unauthorized') || (err.status === 404 && err.code === 'no-such-call');
}

function sendPage(res, name) {
  const body = readFileSync(fileURLToPath(new URL(name, WEB_DIR)));
  res.writeHead(200, { ...PAGE_HEADERS, 'content-type': WEB_FILES[name], 'content-length': body.length });
  res.end(body);
}

/** A failure with the HTTP status it answers with. */
class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function send(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, { ...headers, 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

function bearerToken(req) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? '');
  return m ? m[1] : null;
}

/** The session cookie's value, or null when the request carries none. */
function sessionToken(req) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === SESSION_COOKIE) return part.slice(at + 1).trim() || null;
  }
  return null;
}

/** Whether the request is a file's upload (a ticket's attachment or a project's context document): the writes whose body is the file itself. */
function isUpload(req, pathname) {
  return req.method === 'POST' && /^\/(?:tickets\/[^/]+\/attachments|projects\/[^/]+\/docs)$/.test(pathname)
    && /^application\/octet-stream\s*(?:;|$)/i.test(req.headers['content-type'] ?? '');
}

/**
 * The upload's bytes. A body over MAX_ATTACHMENT is refused with 413: by
 * its stated length before a byte is read, or else once it passes the cap;
 * either way the rest is read and thrown away so the answer still reaches
 * the sender, and nothing is kept.
 */
async function readFile(req) {
  const tooLarge = () => new HttpError(413, 'too-large', `That file is over ${MAX_ATTACHMENT / (1024 * 1024)} MB. Attach a smaller one; nothing was saved.`);
  const stated = Number(req.headers['content-length']);
  let over = Number.isFinite(stated) && stated > MAX_ATTACHMENT;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if (over) continue;
    size += chunk.length;
    if (size > MAX_ATTACHMENT) {
      over = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(chunk);
  }
  if (over) throw tooLarge();
  return Buffer.concat(chunks);
}

/** A `content-disposition` that always saves: a plain-letters fallback name, and the real one encoded. */
function downloadDisposition(name) {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Whether the request says its body is JSON. */
function saysJson(req) {
  return /^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '');
}

/**
 * Sign-in failures per door and email, kept in memory (a restart forgets
 * them). The door is `public` (through the public address) or `home`, and
 * each is counted apart, so five wrong passwords from the internet lock only
 * the internet's door and the Mini's page keeps signing that person in.
 * `locked(door, email)` is whether that email is refused there for now;
 * `failed(door, email)` counts one more, and answers true when it is the one
 * that locks it; `cleared(email)` forgives both doors. Entries whose window
 * and lock have both passed are dropped (at most once a minute), so emails
 * tried at random never pile up; `size()` is how many are kept.
 *
 * Each door also counts its failures across every email:
 * `doorLocked(door)` is whether that door refuses every sign-in for now;
 * `failedAtDoor(door)` counts one more, and answers true when it is the one
 * that locks the door. A correct password never forgives the door's count.
 * A door's entry is dropped the same way once its window and lock have
 * passed; `doors()` is how many are kept.
 *
 * Checks still running count too. `reserve(door, email)` marks one attempt
 * as being checked, and answers the function that unmarks it; until then the
 * attempt counts against both limits as if it had failed, so several guesses
 * sent at once cannot all pass the lock before any of them is counted
 * (four wrong, then three wrong and the right one at once, would otherwise
 * sign in after seven wrong). A serial sign-in is never affected: nothing is
 * marked while its lock is checked.
 */
export function failureCounter(now) {
  const byKey = new Map();
  const byDoor = new Map();
  const pendingByKey = new Map();
  const pendingByDoor = new Map();
  let sweptAt = -Infinity;
  const key = (door, email) => `${door}\n${email}`;
  const live = (entry, t) => entry.lockedUntil > t || entry.times.some((at) => t - at < FAILURE_WINDOW_MS);
  /** Whether `k` in `map` is locked, or its recent failures plus the checks still running reach `limit`. */
  function full(map, pending, k, limit) {
    const t = now();
    const entry = map.get(k);
    if (entry && entry.lockedUntil > t) return true;
    const recent = entry ? entry.times.filter((at) => t - at < FAILURE_WINDOW_MS).length : 0;
    return recent + (pending.get(k) ?? 0) >= limit;
  }
  const bump = (pending, k, by) => {
    const n = (pending.get(k) ?? 0) + by;
    if (n > 0) pending.set(k, n);
    else pending.delete(k);
  };
  function sweep(t) {
    if (t - sweptAt < 60_000) return;
    sweptAt = t;
    for (const [k, entry] of byKey) if (!live(entry, t)) byKey.delete(k);
    for (const [k, entry] of byDoor) if (!live(entry, t)) byDoor.delete(k);
  }
  /** One more failure on `entry` (or a new one) in `map` at `k`; true when it is the one that locks. */
  function count(map, k, limit, t) {
    const entry = map.get(k) ?? { times: [], lockedUntil: 0 };
    entry.times = entry.times.filter((at) => t - at < FAILURE_WINDOW_MS);
    entry.times.push(t);
    const locks = entry.times.length >= limit;
    if (locks) {
      entry.lockedUntil = t + LOCK_MS;
      entry.times = [];
    }
    map.set(k, entry);
    return locks;
  }
  return {
    locked(door, email) {
      return full(byKey, pendingByKey, key(door, email), MAX_FAILURES);
    },
    failed(door, email) {
      const t = now();
      sweep(t);
      return count(byKey, key(door, email), MAX_FAILURES, t);
    },
    cleared(email) {
      for (const door of DOORS) byKey.delete(key(door, email));
    },
    size() {
      return byKey.size;
    },
    doorLocked(door) {
      return full(byDoor, pendingByDoor, door, MAX_DOOR_FAILURES);
    },
    reserve(door, email) {
      const k = key(door, email);
      bump(pendingByKey, k, 1);
      bump(pendingByDoor, door, 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        bump(pendingByKey, k, -1);
        bump(pendingByDoor, door, -1);
      };
    },
    pending() {
      return pendingByKey.size + pendingByDoor.size;
    },
    failedAtDoor(door) {
      const t = now();
      sweep(t);
      return count(byDoor, door, MAX_DOOR_FAILURES, t);
    },
    doors() {
      return byDoor.size;
    },
  };
}

/** The two ways in, counted apart by the sign-in lock and the reset limit. */
const DOORS = ['public', 'home'];

/**
 * The reset-email limit (RESET_GAP_MS, RESET_PER_DAY, RESET_PER_HOUR).
 * `take(door, email, hasAccount)` answers null when an email may go (and
 * counts it), or why not. An email with no account sends nothing and is never
 * counted, so made-up emails neither grow the map nor use up the hour.
 */
export function resetLimiter(now) {
  const byEmail = new Map();
  const sentByDoor = new Map(DOORS.map((door) => [door, []]));
  return {
    take(door, email, hasAccount) {
      if (!hasAccount) return null;
      const t = now();
      for (const [k, times] of byEmail) {
        const kept = times.filter((at) => t - at < DAY_MS);
        if (kept.length) byEmail.set(k, kept); else byEmail.delete(k);
      }
      const times = byEmail.get(email) ?? [];
      if (times.length && t - times[times.length - 1] < RESET_GAP_MS) return 'one was sent to that account less than 15 minutes ago';
      if (times.length >= RESET_PER_DAY) return `that account has had ${RESET_PER_DAY} in the last 24 hours`;
      const sent = sentByDoor.get(door).filter((at) => t - at < HOUR_MS);
      sentByDoor.set(door, sent);
      if (sent.length >= RESET_PER_HOUR) return `${RESET_PER_HOUR} went out through this door in the last hour`;
      times.push(t);
      byEmail.set(email, times);
      sent.push(t);
      return null;
    },
  };
}

/** The request body as a JSON object; an empty body is `{}`. */
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'too-large', `the body is over ${MAX_BODY} bytes.`);
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad-json', 'the body is not valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'bad-json', 'the body must be a JSON object.');
  }
  return body;
}

/** Refuse a body that names an author other than the caller, or any field not in `allowed`. */
function checkBody(body, me, allowed) {
  for (const key of ['author', 'actor']) {
    if (key in body && body[key] !== me.id) {
      throw new HttpError(400, 'not-your-name', `a write's ${key} is the token's own actor (${me.id}); a body may not name another.`);
    }
  }
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k) && k !== 'author' && k !== 'actor');
  if (unknown.length) {
    throw new HttpError(400, 'bad-field', `unknown field(s): ${unknown.join(', ')}; allowed: ${allowed.join(', ')}.`);
  }
}

/** Refuse any field not in `allowed`, for a call made without a token. */
function onlyFields(body, allowed) {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length) {
    throw new HttpError(400, 'bad-field', `unknown field(s): ${unknown.join(', ')}; allowed: ${allowed.join(', ')}.`);
  }
}

/** Pick the named fields that are present in `body`. */
function pick(body, fields) {
  return Object.fromEntries(fields.filter((f) => f in body).map((f) => [f, body[f]]));
}

/** `?open=` reads as true for "1", "true" or "yes", false for "", "0", "false", "no". */
function flag(value) {
  if (value == null) return false;
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(v)) return true;
  if (['', '0', 'false', 'no'].includes(v)) return false;
  throw new HttpError(400, 'bad-field', `open must be true or false, not "${value}".`);
}

/** An ISO date or date-time: what `from` and `to` on GET /reports accept. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The longest custom range GET /reports builds: two years, in days. The
 * answer holds one entry per day of the range, so an unbounded one (year 0
 * to 9999) blocked the server and ran it out of memory. The hour of slack
 * is the one a clock change adds: two years of whole local days, picked on
 * the Reporting page, can span 731 days and an hour.
 */
const REPORT_RANGE_MAX_DAYS = 731;
const REPORT_RANGE_MAX_MS = REPORT_RANGE_MAX_DAYS * 24 * 60 * 60 * 1000 + 60 * 60 * 1000;

/**
 * GET /reports' custom range as `{ from, to }` in ms, or null when
 * neither is given. One without the other, one that is not an ISO date-time,
 * `from` after `to`, or a range longer than REPORT_RANGE_MAX_DAYS is a 400
 * naming the problem. `range=all` asks for the same figures over all time,
 * `{ all: true }`: the two-year limit is for picked dates only, since all
 * time runs from the first task filed. It goes alone: with `from` or `to`,
 * or any other `range`, it is a 400 naming the clash.
 */
function readReportRange(fromText, toText, rangeText = null) {
  const given = (v) => v != null && v !== '';
  if (given(rangeText)) {
    if (rangeText !== 'all') throw new HttpError(400, 'bad-field', `range must be all, not "${rangeText}".`);
    if (given(fromText) || given(toText)) {
      throw new HttpError(400, 'bad-field', `range=all is every task, so it goes without from and to: drop ${given(fromText) && given(toText) ? 'from and to' : given(fromText) ? 'from' : 'to'}, or range.`);
    }
    return { all: true };
  }
  if (!given(fromText) && !given(toText)) return null;
  if (!given(fromText) || !given(toText)) {
    throw new HttpError(400, 'bad-field', `from and to go together: ${given(fromText) ? 'to' : 'from'} is missing.`);
  }
  const read = (name, text) => {
    const ms = ISO_DATE_TIME.test(text) ? Date.parse(text) : Number.NaN;
    if (Number.isNaN(ms)) throw new HttpError(400, 'bad-field', `${name} must be an ISO date-time, not "${text}".`);
    return ms;
  };
  const from = read('from', fromText);
  const to = read('to', toText);
  if (from > to) throw new HttpError(400, 'bad-field', `from (${fromText}) is after to (${toText}).`);
  if (to - from > REPORT_RANGE_MAX_MS) {
    throw new HttpError(400, 'bad-field', `The range from ${fromText} to ${toText} is longer than two years (${REPORT_RANGE_MAX_DAYS} days); pick a shorter one.`);
  }
  return { from, to };
}

/**
 * GET /reports' `type`: one of the Reporting page's types (REPORT_TYPES,
 * `none` for a ticket with no type yet), or null for every type when it is
 * missing or empty. Anything else is a 400 naming the choices, never an
 * answer counted as zero.
 */
function readReportType(text) {
  if (text == null || text === '') return null;
  const keys = REPORT_TYPES.map((k) => k.key);
  if (keys.includes(text)) return text;
  throw new HttpError(400, 'bad-field', `type must be one of ${keys.join(', ')}, not "${text}".`);
}

/**
 * Build the request handler around an open store. `log` gets one line per
 * request (method, path, status, actor id); it is never handed a token.
 * `notifier` (tracker/notify.mjs) hears about every write once its answer
 * has gone back, so a hand-over email can never slow or fail the write.
 * `defaultProject` is the slug the New request form starts on: the project
 * config's projectSlug, never a literal here. One the store does not hold
 * is answered as null, and the page falls back to the first project.
 * `mergePhrase` is the word the ticket page's Merge button posts: the first
 * of the project config's mergePhrases, never a literal here. Null means no
 * Merge button; the reply box still takes the word typed by hand.
 * `closePhrase` is the word the Close button posts (CLOSE_PHRASE below,
 * the relay's own close list). Null means no Close button.
 * `goPhrase` is the word the Go button posts on an intake card (GO_PHRASE
 * below). Null means no Go button.
 * `accountMail` sends the "Forgot password?" and invite emails: `{ send,
 * pageUrl, projectName }`, each link opening under `pageUrl`. With no
 * `send`, an invite is refused and nothing is made. Null (or no
 * `send`) means no reset email goes out; the page's answer is the same,
 * and the log says why. `now` is the clock the sign-in failure count reads.
 * `setup` is what the "Set up a project" calls read (tracker/setup.mjs):
 * `{ homeConfig, homeRoot, folder, trackerDb }`, the tracker home's checked
 * settings file, its main folder, the folder this server runs from and its
 * database. Null means those calls answer 503 and nothing is read or written.
 * `docsDir` is the folder the Docs page's documentation section
 * reads (tracker/docsFolder.mjs): this repository's own `docs/`, unless a
 * test names another. Only `.md` files inside it are ever read.
 * `commandsRoot` is the checkout the Commands section's list reads
 * (tracker/commands.mjs): this one, unless a test names another. Only a
 * `SKILL.md` inside its `commands/` and `.claude/skills/` folders is read.
 * `waker` (tracker/wakeLanes.mjs) hears every write after its answer has
 * gone back, like the notifier, and wakes the lane the ticket was handed
 * to; it is not waited on, and a wake that fails never fails the write.
 * Null means no lane is ever woken from here.
 * `claudeCommand` is the `claude` the title suggester runs:
 * TRACKER_CLAUDE when the server starts, else `claude` on the PATH; a test
 * names a stub. `suggestTimeoutMs` is how long one suggestion may take.
 * `titleRunCap` is how many title runs may go at once (TITLE_RUN_CAP).
 * `accountSwitch` (tracker/claudeAccountSwitch.mjs) reads the Claude account
 * the loops use and switches it from the Reporting page; null leaves the page
 * without the control.
 * `claudeToken` is the long-lived Claude sign-in (loadClaudeToken) the
 * title and next-task suggestions run with, and nothing else is given; null
 * runs them on the machine's own sign-in, as before. It is never logged.
 */
/**
 * The word the ticket page's Close button posts: the first of the relay's
 * close list (CLOSE_PHRASES in lib/busRelayPlan.js), so the button can only
 * ever say something the relay reads as "close it".
 */
export const CLOSE_PHRASE = busRelayPlan.CLOSE_PHRASES[0];
/** The word the Go button posts: the one an intake card asks for (GO_PHRASE in lib/busRelayPlan.js). */
export const GO_PHRASE = busRelayPlan.GO_PHRASE;

export function createHandler(store, { films = null, log = () => {}, notifier = null, defaultProject = null, mergePhrase = null, closePhrase = null, goPhrase = null, accountMail = null, setup = null, now = Date.now, publicUrl = null, pipeline = null, docsDir = DOCS_DIR, commandsRoot = REPO_ROOT, readPrState = null, readMainRuns = null, readCodeSize = null, readSqlFile = null, ownProject = null, newestRelease = null, waker = null, healthSources = null, suggest = {}, claudeCommand = 'claude', suggestTimeoutMs = SUGGEST_TIME_LIMIT_MS, claudeToken = null, projectCheck = false, projectCheckTimeoutMs = CHECK_TIME_LIMIT_MS, titleRunCap = TITLE_RUN_CAP, topFive = null, localModel = null, accountSwitch = null, aiAccounts = null, running = { commit: null, startedAt: null } } = {}) {
  /**
   * This machine's lanes as the page data reads them, `{ slug, stages }`
   * (pipelineOf), or null when this tracker reads no logs or they cannot be
   * read; `call` names the caller in the log line. Read per call, so a lane
   * that passes again shows at once (a held-up ticket, pageData.heldUpBy).
   */
  /**
   * The project's pipeline controls, so a stage paused on the Settings page
   * shows as paused; null, and nothing shown paused, when its
   * project is not in this tracker.
   */
  const controlsNow = () => {
    try {
      return store.getProject(pipeline.slug) ? store.pipelineSettings(pipeline.slug) : null;
    } catch {
      return null;
    }
  };
  /**
   * pipelineOf with the wake times set on the Settings page for the project
   * whose logs these are, and its pause switches.
   */
  const lanesOf = () => pipelineOf(pipeline, { wake: wakeTimesOf(store, pipeline.slug), controls: controlsNow() });
  /**
   * The lanes for `slug`'s Settings page, or null: only the project whose
   * logs this tracker reads has any, and a read that fails shows none.
   */
  const lanesFor = (slug) => {
    if (!pipeline || slug !== pipeline.slug) return null;
    return lanesNow('pipeline-controls')?.stages ?? null;
  };
  const lanesNow = (call) => {
    if (!pipeline) return null;
    try {
      return { slug: pipeline.slug, stages: lanesOf().stages };
    } catch (err) {
      log(`${call}: the loop logs could not be read, so no lane's times or health are shown (${err.message}).`);
      return null;
    }
  };
  // Next-task suggestions: at most one run per project at a time, each
  // reading a fresh copy of the project and its open tickets
  // (tracker/nextSuggest.mjs). `suggest` holds the run's settings
  // (claudeBin, source, timeLimitMs), or a whole `run` in a test.
  // The run's claude defaults to the handler's own claudeCommand, so a test
  // that gives a stub claudeCommand can never start the real claude here.
  const { run: suggestRun, ...suggestOptions } = suggest ?? {};
  // The long-lived Claude sign-in now: a value, or a function when it may be read after the start.
  const tokenNow = typeof claudeToken === 'function' ? claudeToken : () => claudeToken;
  // The title runs going now, by the actor who asked: one each, and at most
  // titleRunCap in all. Kept in memory; a restart starts with none.
  const titleRuns = new Set();
  const suggester = createSuggester({
    store,
    // Read at each run: the sign-in can arrive after the start (claudeToken as a function).
    options: { claudeBin: claudeCommand, local: localModel, log, ...suggestOptions, get claudeToken() { return tokenNow() ?? null; } },
    ...(suggestRun ? { run: suggestRun } : {}),
    // The open tickets with their tags and topics, and the project's own
    // topic and tag names: the only ones an answer may name. Its context
    // documents go in too, newest first, as its Docs page lists them, and the
    // tickets closed lately, so finished or turned-down work is not offered again.
    inputOf: (project, type, guidance, shape, leaveOutOperator) => {
      const open = store.listTickets(project.slug, { open: true });
      const topicsByTicket = store.ticketTopicsOf(project.slug);
      const topics = [...new Set(store.listTopics(project.slug).map((t) => t.name))].sort((a, b) => a.localeCompare(b));
      const all = store.listTickets(project.slug);
      const tags = [...new Set(all.flatMap((t) => t.tags ?? []))].sort((a, b) => a.localeCompare(b));
      const recentlyClosed = recentlyClosedOf(all, now());
      const docs = store.listProjectDocs(project.slug).map((d) => store.getProjectDoc(project.slug, d.id)).filter(Boolean);
      return {
        input: ticketsInput(open, (id) => store.listComments(id), { topicsOf: (id) => (topicsByTicket.get(id) ?? []).map((t) => t.name), topics, tags, type, guidance, docs, shape, recentlyClosed, leaveOutOperator }),
        known: suggestKnown(open, { topics, tags }),
      };
    },
    log,
  });
  const failures = failureCounter(now);
  // Sign-in password checks running now, per door, and whether a refusal
  // has been logged since the door was last busy or last locked, so a flood
  // writes one line, not one per try.
  const checking = { public: 0, home: 0 };
  const refusalLogged = { busy: new Set(), door: new Set() };
  // Each pull request's live state on GitHub, kept a minute. With no
  // reader (tests, the switch check) the page goes by status alone, as before.
  const prCache = readPrState ? prStateCache({ read: readPrState, now }) : null;
  // The runs on each repository's main, kept a minute; with no reader, Cannot Tell.
  const runsCache = readMainRuns ? mainRunsCache({ read: readMainRuns, now }) : null;
  /** Each visible project's runs on main: slug to runs, or null where they could not be read. */
  async function mainRunsOf(only) {
    if (!runsCache) return null;
    const projects = store.listProjects().filter((p) => p.repo && (only == null || only.has(p.slug)));
    return new Map(await Promise.all(projects.map(async (p) => [p.slug, await runsCache.runsOf(p.repo)])));
  }
  // Each repository's size on GitHub (tracker/codeSize.mjs), kept an hour.
  // With no reader (tests, the switch check) a project with a repository
  // reads as not read, never as a zero.
  const sizeCache = readCodeSize ? codeSizeCache({ read: readCodeSize, now }) : null;
  const codeSizeFor = (repo) => (sizeCache ? sizeCache.sizeOf(repo) : Promise.resolve(codeSizeOf(repo, null)));

  /**
   * The live state of each pull request in `prs` (prToCheck's shape), as the
   * Map pageData takes: ticket id to `{ number, state }`, state null when it
   * could not be read. Null with no reader. A PR in another repository than
   * its project's is never asked.
   */
  async function prStatesOf(prs) {
    if (!prCache) return null;
    const answers = await Promise.all(prs.map((pr) => (pr.repo ? prCache.stateOf(pr) : Promise.resolve(null))));
    return new Map(prs.map((pr, i) => [pr.ticket, { number: pr.number, state: answers[i] }]));
  }
  // The hang-up check (tracker/hangups.mjs): its newest answer, read by the Console and the boards.
  const hangups = createHangups({ store, stateOf: prCache ? (pr) => prCache.stateOf(pr) : null, now, log });
  const resets = resetLimiter(now);
  // The public address's host as a Host header names it (`name:8443`; no port for 443).
  const publicHost = publicUrl ? new URL(publicUrl).host.toLowerCase() : null;

  /**
   * The Users page's data: each person with their email, role, projects and
   * whether they see every project (an admin), their open ticket count
   * (in the projects the caller may see), last activity and joining date, the open
   * invites, the roles with their permissions, and whether the caller may
   * change roles (an admin).
   */
  function peopleOf(me) {
    // Each person's projects, narrowed to the ones the caller may see.
    const scope = scopeOf(me);
    const seen = (list) => (scope == null ? list : list.filter((x) => scope.has(x.slug)));
    const facts = store.peopleFacts();
    // Open tickets count only in the projects the caller may see, as the project lists do.
    const openFor = (id) => Object.entries(facts.get(id)?.open ?? {}).reduce((sum, [slug, n]) => sum + (scope == null || scope.has(slug) ? n : 0), 0);
    return {
      people: store.listPeople().map((p) => ({ ...p, email: store.emailOf(p.id), role: store.roleOf(p.id), seesEveryProject: store.seesEveryProject(p.id), projects: seen(store.projectsOf(p.id)), openTasks: openFor(p.id), lastActive: facts.get(p.id)?.lastActive ?? null, joined: facts.get(p.id)?.joined ?? null })),
      // Delegate sign-ins, each with the person it acts for; no token.
      delegates: store.listDelegates().map((d) => ({ id: d.id, name: d.name, actsFor: { id: d.actsFor, name: store.getActor(d.actsFor)?.name ?? `actor ${d.actsFor}` } })),
      invites: store.listInvites(),
      sites: store.listSites().map(({ id, name }) => ({ id, name })),
      roles: store.listRoles(),
      permissions: store.listPermissions(),
      canEditRoles: store.roleOf(me.id) === 'admin',
    };
  }

  /**
   * The projects the caller may see, as a Set of slugs, or null for every
   * one: a loop (any machine) and an admin see them all; any other person
   * only the ones they are a member of (store.projectsVisibleTo).
   */
  function scopeOf(me) {
    return store.seesEveryProject(me.id) ? null : new Set(store.projectsVisibleTo(me.id));
  }

  /**
   * The 404 for a project or ticket the caller cannot have. To a caller who
   * sees only their own projects, one that does not exist and one on a
   * project they are not on get the same answer, word for word, so the
   * answer never says whether it exists; `yourProjectsOnly` tells the page
   * to say "you are not on this project" rather than "there is none".
   */
  function notFound(code, what, scope) {
    return scope == null
      ? new HttpError(404, code, `no ${what}.`)
      : new HttpError(404, code, `no ${what} that you can see: there is none, or you are not on its project.`, { yourProjectsOnly: true });
  }

  /**
   * The newest release cut, `{ newest, problem }` (lib/releases.mjs
   * newestReleaseReader), or a problem when this tracker reads no tags.
   */
  async function newestNow(options) {
    if (!newestRelease) return { newest: null, problem: 'this tracker does not read the release tags.' };
    try {
      return await newestRelease(options);
    } catch (err) {
      return { newest: null, problem: err.message };
    }
  }

  /**
   * One project's release record: `{ slug, name, own,
   * release, history }`. `release` is the one it runs (null when none is
   * named); the tracker's home project has none, and `own` true.
   */
  function releasesOf(project, places = store.projectPlaces()) {
    const history = store.projectReleases(project.slug);
    const own = ownProject != null && project.slug === ownProject;
    // `place` is the project's number in the whole list, oldest first, whatever the caller may see (the monthly audit card's day comes from it).
    return { slug: project.slug, name: project.name, own, place: places.get(project.slug) ?? null, release: own ? null : history[0]?.release ?? null, history };
  }

  /** A project the caller may see, or 404 (notFound). */
  function requireProject(slug, me) {
    const scope = scopeOf(me);
    const project = store.getProject(slug);
    if (!project || (scope && !scope.has(project.slug))) throw notFound('unknown-project', `project "${slug}"`, scope);
    return project;
  }

  /**
   * A ticket on a project the caller may see, or 404 (notFound). An id the
   * ticket had before it moved to another project, and an id the tracker
   * never gave out but the importer mapped (an old ClickUp id on an
   * imported `Waits on:` line), answer the ticket it became; an id
   * in none of those places is still a 404.
   */
  function requireTicket(id, me) {
    const scope = scopeOf(me);
    const ticket = store.getTicket(id) ?? movedTicket(id) ?? importedTicket(id);
    if (!ticket || (scope && !scope.has(ticket.project))) throw notFound('unknown-ticket', `ticket ${id}`, scope);
    return ticket;
  }

  /**
   * One title run for `me`, under the shared limits (one per person,
   * titleRunCap in all; past either, 429 `busy`, never queued): the titles,
   * or the HttpError the run's failure code answers with.
   */
  async function runTitles(me, { description, title, count, current }) {
    if (titleRuns.has(me.id)) {
      log(`suggest-titles: busy (person) actor=${me.id}`);
      throw new HttpError(SUGGEST_REFUSALS.busy, 'busy', SUGGEST_BUSY_FOR_YOU);
    }
    if (titleRuns.size >= titleRunCap) {
      log(`suggest-titles: busy (tracker) actor=${me.id}`);
      throw new HttpError(SUGGEST_REFUSALS.busy, 'busy', SUGGEST_MESSAGES.busy);
    }
    titleRuns.add(me.id);
    try {
      return await suggestTitles({ description, title, examples: store.titleExamples({ only: scopeOf(me), limit: EXAMPLE_COUNT }) }, { command: claudeCommand, timeoutMs: suggestTimeoutMs, token: tokenNow(), local: localModel, log, ...(count ? { count, current } : {}) });
    } catch (err) {
      if (!(err instanceof TitleSuggestError)) throw err;
      log(`suggest-titles: no suggestions (${err.code}): ${err.message}`);
      throw new HttpError(SUGGEST_REFUSALS[err.code] ?? 502, err.code, SUGGEST_MESSAGES[err.code] ?? 'No titles could be suggested this time. Try again, or write your own.');
    } finally {
      // However the run ended, its place is free again.
      titleRuns.delete(me.id);
    }
  }

  /**
   * The one check every write that changes a ticket, or a project's
   * tickets, makes before it writes: ticket.edit on the project (a member,
   * or an admin), and a loop always may (`store.canChangeTickets`). A
   * refusal is the same 403 `cannot-edit` everywhere, naming the caller,
   * their role, the project and the ticket when there is one; nothing has
   * been written when it throws.
   */
  function requireCanChange(me, project, ticket = null) {
    if (store.canChangeTickets(me.id, project)) return;
    const role = store.roleOf(me.id);
    const what = ticket ? `${ticket} was left as it was` : 'nothing was changed';
    throw new HttpError(403, 'cannot-edit',
      `${me.name} (${role}) cannot change tickets in project "${project}", so ${what}; an admin, editor or contributor on the project can change it.`,
      { ...(ticket ? { ticket } : {}), project, role });
  }

  /**
   * The check a person's change to a ticket makes on its status, before
   * anything is written. Filing already lands a non-operator's ticket in
   * Requested; this holds a later change to the same rule. A status equal to
   * the ticket's own is not a move, so saving other fields still works. A
   * move to the operator's two statuses is `ask`'s alone (a loop's sign-in,
   * never a person's, the operator and admins included), so a mail or text
   * saying "your turn" always comes from a real hand-over: 403
   * `operator-status`. Any other move is the project's operator's or an
   * admin's: anyone else gets 403 `cannot-move`. A loop is never checked.
   */
  function requireCanMove(me, ticket, status) {
    if (me.kind !== 'human' || status == null) return;
    const wanted = loopStatuses.statusOf(String(status));
    if (wanted === ticket.status) return;
    const role = store.roleOf(me.id);
    if (loopStatuses.OPERATOR_HELD_STATUSES.includes(wanted)) {
      throw new HttpError(403, 'operator-status',
        `only ask, from a loop, puts a ticket in "${loopStatuses.DISPLAY[wanted]}", so ${ticket.id} was left as it was; a person cannot move it there.`,
        { ticket: ticket.id, status: wanted, role });
    }
    const operator = store.getProject(ticket.project)?.operator ?? null;
    if (me.id === operator || role === 'admin') return;
    throw new HttpError(403, 'cannot-move',
      `${me.name} (${role}) cannot move ${ticket.id} to "${loopStatuses.DISPLAY[wanted] ?? status}", so it was left as it was; the project's operator or an admin can move it.`,
      { ticket: ticket.id, status: wanted, role });
  }

  /**
   * The check filing a ticket makes before it writes: ticket.create on the
   * project (a member, or an admin), and a loop always may
   * (`store.canCreateTickets`). A reviewer or viewer is refused with 403
   * `cannot-file`, naming them, their role and the project; nothing is filed.
   */
  function requireCanFile(me, project) {
    if (store.canCreateTickets(me.id, project)) return;
    const role = store.roleOf(me.id);
    throw new HttpError(403, 'cannot-file',
      `${me.name} (${role}) cannot add tickets to project "${project}", so nothing was filed; an admin, editor or contributor on the project can add one.`,
      { project, role });
  }

  /**
   * The check a tracker-wide setting makes before it reads the body: the
   * caller (already known to be a person) is an admin. Changing or deleting
   * a project, adding one, sending or cancelling an invite, a project's
   * setup answers and the stage colours are an admin's alone; anyone else
   * gets the same 403 `admin-only`, naming them and their role, and nothing
   * has been written when it throws.
   */
  function requireAdmin(me, what) {
    const role = store.roleOf(me.id);
    if (role === 'admin') return;
    throw new HttpError(403, 'admin-only',
      `${me.name} (${role}) cannot ${what}, so nothing was changed; only an admin can.`,
      { role });
  }

  /**
   * The ticket an id that moved to another project is now, or null (never a
   * throw): `/t/<old id>`, and an alarm text or a `Waits on:` line naming
   * it, keep reaching it. The door upper-cases ids, and so does every prefix.
   */
  function movedTicket(id) {
    const given = String(id ?? '').trim();
    if (!given) return null;
    const mapped = store.movedId(given) ?? store.movedId(given.toUpperCase());
    return mapped == null ? null : store.getTicket(mapped);
  }

  /**
   * The ticket an old id became on import, or null (never a throw). The door
   * upper-cases every id it sends (`/tickets/86ABC123`) and ClickUp's ids are
   * lower case, so the id is tried as given and then in lower case.
   */
  function importedTicket(id) {
    const given = String(id ?? '').trim();
    if (!given) return null;
    for (const sourceId of new Set([given, given.toLowerCase()])) {
      const mapped = store.importedId({ source: IMPORT_SOURCE, kind: 'ticket', sourceId });
      if (mapped != null) return store.getTicket(mapped);
    }
    return null;
  }

  async function route(req, me, url) {
    let parts;
    try {
      parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, 'bad-path', 'the address is not validly encoded.');
    }
    const { method } = req;

    if (parts.length === 1 && parts[0] === 'me' && method === 'GET') {
      return [200, me];
    }

    // Dane's page: "Set up a project" (tracker/setup.mjs). An admin's only, or
    // a delegate sign-in allowed `setup` that acts for one. The server reads
    // the wizard's files, writes the answers file and, on POST
    // /setup/<slug>/start, starts the wizard in the background with
    // --no-prompt, which stops at every step that is the person's own.
    if (parts[0] === 'setup' && parts.length <= 3) {
      // A person, or a delegate acting for one; a loop is refused. A delegate's
      // action was checked against its allowed list before the route ran.
      const delegate = me.kind === 'human' ? null : store.delegateOf(me.id);
      if (me.kind !== 'human' && !delegate) {
        throw new HttpError(403, 'people-only', 'only a person signed in to the tracker, or a delegate sign-in allowed "setup", may read or change a project\'s setup; a loop may not.');
      }
      const principal = delegate ? store.getActor(delegate.actsFor) : me;
      if (!principal) throw new HttpError(403, 'people-only', 'the person this sign-in acts for is not known; nothing was read or changed.');
      requireAdmin(principal, 'read or change a project\'s setup');
      if (!setup) throw new HttpError(503, 'no-setup', 'this tracker cannot read setups: its settings file was not usable when it started (its log says why).');
      try {
        if (parts.length === 1 && method === 'GET') return [200, setupList(setup)];
        if (parts.length === 2 && parts[1] === 'fields' && method === 'GET') {
          // ?product= is the parameter's old name, still answered so an open page keeps working.
          return [200, { fields: setupFields(setup, url.searchParams.get('project') ?? url.searchParams.get('product') ?? '') }];
        }
        if (parts.length === 2 && parts[1] !== 'fields' && method === 'GET') return [200, setupOf(setup, parts[1])];
        if (parts.length === 2 && parts[1] !== 'fields' && method === 'PUT') {
          const body = await readJson(req);
          return [200, saveAnswers(setup, parts[1], body)];
        }
        if (parts.length === 3 && parts[2] === 'start' && method === 'POST') {
          const started = startSetup(setup, parts[1], { by: { id: me.id, name: me.name, actsFor: delegate ? delegate.actsFor : null }, ...(setup.spawn ? { spawn: setup.spawn } : {}), ...(setup.alive ? { alive: setup.alive } : {}) });
          log(`setup started for ${parts[1]} by ${me.name} actor=${me.id}${delegate ? ` acting for actor ${delegate.actsFor}` : ''}, process ${started.run.pid}`);
          return [202, { ...started, page: `${publicUrl ?? ''}/setup/${encodeURIComponent(parts[1])}` }];
        }
      } catch (err) {
        if (err instanceof SetupError) throw new HttpError(err.status, err.code, err.message, err.field ? { field: err.field } : {});
        throw err;
      }
    }

    // An actor's name, for a reader showing who wrote a comment. Never its token.
    if (parts.length === 2 && parts[0] === 'actors' && method === 'GET') {
      // A delegate reads as kind `delegate`, never `machine` (commentAuthorOf).
      const actor = /^[0-9]+$/.test(parts[1]) ? commentAuthorOf(store, Number(parts[1])) : null;
      if (!actor) throw new HttpError(404, 'unknown-actor', `no actor ${parts[1]}.`);
      return [200, actor];
    }

    // Which code this server loaded: the commit its checkout was on at the
    // start and the time it started, read once (readRunningCommit). A lane
    // asks this to learn whether a merge has reached the running tracker.
    if (parts.length === 1 && parts[0] === 'running' && method === 'GET') {
      return [200, { commit: running.commit, startedAt: running.startedAt }];
    }

    // Dane's page: what waits on the caller, across every project, by the
    // loop's own verdict (tracker/pageData.mjs).
    if (parts.length === 1 && parts[0] === 'waiting' && method === 'GET') {
      const only = scopeOf(me);
      return [200, waitingFor(store, me.id, { only, pipeline: lanesNow('waiting'), prStates: await prStatesOf(prsToCheck(store, { only })) })];
    }

    // The operator's newest renames, old title and new, on the projects the
    // caller may see: what the loops read before they name a ticket
    // (`npm run clickup -- title-examples`). Writes nothing.
    if (parts.length === 1 && parts[0] === 'title-examples' && method === 'GET') {
      return [200, { examples: store.titleExamples({ only: scopeOf(me), limit: EXAMPLE_COUNT }) }];
    }

    // Dane's page: the bus count in the header (Dane's choice D on the bus ticket), the posts on each
    // Team chat ticket the caller has not seen.
    if (parts.length === 1 && parts[0] === 'bus' && method === 'GET') {
      return [200, busUnseen(store, me.id, { only: scopeOf(me) })];
    }

    // Dane's page: the Docs page's Commands section, every slash
    // command in this checkout's commands/ and .claude/skills/ folders with
    // its description and steps (tracker/commands.mjs). No other file is read.
    if (parts.length === 1 && parts[0] === 'commands' && method === 'GET') {
      return [200, { commands: listCommands({ root: commandsRoot }) }];
    }

    // Dane's page: the Pipeline Status pod on the Tasks page, when
    // each loop stage on this machine runs next, read from the ends of the
    // runners' logs (tracker/pipeline.mjs). Times and flags only, never log text.
    if (parts.length === 1 && parts[0] === 'pipeline' && method === 'GET') {
      if (!pipeline) throw new HttpError(503, 'no-pipeline', 'this tracker cannot read the loop logs: the project config was not usable when it started (its log says why).');
      // The projects whose lanes are paused for quota, for the red strip (tracker/offline.mjs).
      const sources = healthSources ? healthSources() : { projects: [pipeline] };
      const visible = new Map(visibleProjects(store, scopeOf(me)).map((p) => [p.slug, p.name]));
      let offline = [];
      try {
        offline = offlineOf(sources, visible, { now: now() });
      } catch (err) {
        log(`pipeline: the quota pause files could not be read, so no offline strip is shown (${err.message}).`);
      }
      return [200, { ...lanesOf(), offline }];
    }

    // Dane's page: the Console view, every ticket in flight on every
    // project the caller may see, with when the lane that acts on it runs
    // next. A tracker that cannot read the loop logs still answers, with no
    // lane times (pageData.consoleOf says null, never a guess).
    if (parts.length === 1 && parts[0] === 'in-flight' && method === 'GET') {
      const only = scopeOf(me);
      return [200, consoleOf(store, { only, now: now(), hangups, pipeline: lanesNow('in-flight'), prStates: await prStatesOf(prsToCheck(store, { only })) })];
    }

    // Dane's page: the Projects screen, the project Tasks opens, and the New
    // request form's picker with the project it starts on.
    if (parts.length === 1 && parts[0] === 'projects' && method === 'GET') {
      const projects = projectsList(store, { only: scopeOf(me), withCompleted: url.searchParams.get('completed') === '1' });
      const fallback = projects.some((p) => p.slug === defaultProject) ? defaultProject : null;
      // Whether the caller may change members (the Projects and Users pages): an admin, signed in as a person.
      // yourProjectsOnly: the list is only the projects this caller is on, so an empty one means "you are on none", not "none exists".
      return [200, { projects, default: fallback, canEditMembers: me.kind === 'human' && store.roleOf(me.id) === 'admin', yourProjectsOnly: scopeOf(me) != null }];
    }

    // Dane's page: the Create Project form. Only an admin may add a project:
    // a loop's or a hand-run session's token is refused and nothing is written.
    if (parts.length === 1 && parts[0] === 'projects' && method === 'POST') {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', 'only a person signed in to the tracker may add a project; a machine may not.');
      }
      requireAdmin(me, 'add a project');
      const body = await readJson(req);
      checkBody(body, me, PROJECT_FIELDS);
      if (typeof body.slug === 'string' && body.slug.trim() && (!SLUG.test(body.slug) || RESERVED_SLUGS.includes(body.slug))) {
        throw new HttpError(400, 'bad-slug', RESERVED_SLUGS.includes(body.slug)
          ? `"${body.slug}" is the form's own address; choose another slug.`
          : `a slug is small letters, digits and single hyphens (like "my-project"), not "${body.slug}".`);
      }
      if (body.owner != null && !Number.isInteger(body.owner)) {
        throw new HttpError(400, 'bad-owner', `owner must be a person's actor id, not "${body.owner}".`);
      }
      const made = store.createProject({ ...pick(body, PROJECT_FIELDS), createdBy: me.id });
      return [201, projectDetailsOf(store, made.slug, { withAlerts: true })];
    }

    // Dane's page: the people in the tracker, for the Create Project form's
    // owner picker, and the Users page. A person also sees each one's email
    // and the open invites; a loop sees names and ids only. Never a machine,
    // never a token or a hash.
    if (parts.length === 1 && parts[0] === 'people' && method === 'GET') {
      return [200, me.kind === 'human' ? peopleOf(me) : { people: store.listPeople() }];
    }

    // Dane's page: the Users page's role picker. Only an admin, signed in as
    // a person, may change a role; a loop's token is refused before the body
    // is read, and the store refuses a non-admin and the last admin's change.
    if (parts.length === 3 && parts[0] === 'people' && parts[2] === 'role' && method === 'PUT') {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', 'only a person signed in to the tracker may change a role; a machine may not.');
      }
      const body = await readJson(req);
      checkBody(body, me, ['role']);
      const actor = /^[0-9]+$/.test(parts[1]) ? Number(parts[1]) : null;
      if (actor == null || store.getActor(actor)?.kind !== 'human') throw new HttpError(404, 'unknown-person', `no person ${parts[1]}.`);
      if (typeof body.role !== 'string') throw new HttpError(400, 'missing', 'say which role: role is one of the five role names.');
      try {
        const r = store.setRole({ actor, role: body.role, by: me.id });
        log(`role of actor ${actor} set to ${r.role} actor=${me.id}`);
        return [200, { id: actor, role: store.roleOf(actor) }];
      } catch (err) {
        if (err instanceof StoreError && ROLE_REFUSALS[err.code]) throw new HttpError(ROLE_REFUSALS[err.code], err.code, err.message);
        throw err;
      }
    }

    // Dane's page: the Users page's "Invite someone". Only an admin may
    // invite; the invite is made only if its email goes out.
    if (parts.length === 1 && parts[0] === 'invites' && method === 'POST') {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', 'only a person signed in to the tracker may invite someone; a machine may not.');
      }
      requireAdmin(me, 'invite someone');
      const body = await readJson(req);
      checkBody(body, me, ['email', 'site']);
      if (typeof body.email !== 'string' || !body.email.trim()) throw new HttpError(400, 'missing', 'type the email to invite.');
      // `site` sends the link to an outside site's page instead of the
      // tracker's (docs/OUTSIDE_SITE_API.md); anything but a site actor's id is refused.
      let siteUrl = null;
      if (body.site != null) {
        siteUrl = store.siteUrlOf(body.site);
        if (!siteUrl) throw new HttpError(400, 'not-a-site', `site is the id of an outside site the tracker knows, not ${typeof body.site === 'number' || typeof body.site === 'string' ? `"${body.site}"` : 'that value'}. Nothing was made or sent.`);
      }
      const result = await sendInvite({
        store, email: body.email, madeBy: me.id, send: accountMail?.send ?? null,
        trackerUrl: accountMail?.pageUrl ?? null, siteUrl, projectName: accountMail?.projectName ?? 'tracker',
      });
      const through = siteUrl ? ` through site ${body.site}` : '';
      log(result.ok ? `invite sent${through} actor=${me.id}` : `invite NOT sent (${result.code})${through} actor=${me.id}`);
      if (!result.ok) throw new HttpError(INVITE_REFUSALS[result.code] ?? 400, result.code, result.line);
      return [201, { sent: result.line, ...peopleOf(me) }];
    }

    // Dane's page: the Users page's Cancel button on an open invite.
    if (parts.length === 2 && parts[0] === 'invites' && method === 'DELETE') {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', 'only a person signed in to the tracker may cancel an invite; a machine may not.');
      }
      requireAdmin(me, 'cancel an invite');
      const r = store.cancelInvite(/^[0-9]+$/.test(parts[1]) ? Number(parts[1]) : parts[1]);
      log(`cancelled invite ${r.cancelled} actor=${me.id}`);
      return [200, r];
    }

    // Dane's page: the Settings page's stage colours. Anyone signed in reads
    // them; only an admin changes them, never a loop.
    if (parts.length === 1 && parts[0] === 'stage-colours') {
      if (method === 'GET') return [200, stageColoursOf(store)];
      if (method === 'PUT') {
        if (me.kind !== 'human') {
          throw new HttpError(403, 'people-only', 'only a person can change the stage colours; a loop sign-in may not.');
        }
        requireAdmin(me, 'change the stage colours');
        const body = await readJson(req);
        checkBody(body, me, ['colours']);
        store.setStageColours(body.colours);
        return [200, stageColoursOf(store)];
      }
    }

    // The Reporting page's Monthly Cost popup: what the system costs each
    // month. Anyone signed in reads them; only an admin sets one, never a loop.
    if (parts.length === 1 && parts[0] === 'monthly-costs') {
      if (method === 'GET') return [200, store.monthlyCosts()];
      if (method === 'PUT') {
        if (me.kind !== 'human') {
          throw new HttpError(403, 'people-only', 'only a person can set the monthly cost; a loop sign-in may not.');
        }
        requireAdmin(me, 'set the monthly cost');
        const body = await readJson(req);
        checkBody(body, me, ['month', 'amount']);
        return [200, store.setMonthlyCost(body.month, body.amount)];
      }
    }

    // The Reporting page's Tasks by Day annotations: what explains a day's
    // numbers. Anyone signed in reads those on the projects they may see
    // (`?project=<slug>` narrows to that project's and the all-projects ones;
    // `from` and `to`, YYYY-MM-DD, bound the dates). Only a person, never a
    // loop, with a role that may change tickets, writes one: on a project they
    // may change, or, with no project, on all projects when they see every
    // one. The author or an admin deletes one. Each write is read back.
    if (parts[0] === 'day-annotations' && parts.length === 1 && method === 'GET') {
      const scope = scopeOf(me);
      const slug = url.searchParams.get('project') || null;
      if (slug != null && (!store.getProject(slug) || (scope != null && !scope.has(slug)))) throw notFound('unknown-project', `project "${slug}"`, scope);
      const dateOf = (name) => {
        const given = url.searchParams.get(name);
        if (given == null || given === '') return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(given)) throw new HttpError(400, 'bad-date', `${name} must be YYYY-MM-DD, not "${given}".`);
        return given;
      };
      const names = new Map(store.listProjects().map((p) => [p.slug, p.name]));
      const rows = store.listDayAnnotations({ project: slug, only: scope, from: dateOf('from'), to: dateOf('to') });
      return [200, { canAnnotate: store.canAnnotate(me.id, slug), annotations: rows.map((r) => ({ ...r, projectName: r.project == null ? null : names.get(r.project) ?? r.project })) }];
    }
    if (parts[0] === 'day-annotations' && parts.length === 1 && method === 'POST') {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', 'only a person can write an annotation; a loop sign-in may not.');
      }
      const body = await readJson(req);
      checkBody(body, me, ['project', 'date', 'body']);
      const scope = scopeOf(me);
      const slug = body.project == null || body.project === '' ? null : body.project;
      if (slug != null && (typeof slug !== 'string' || !store.getProject(slug) || (scope != null && !scope.has(slug)))) throw notFound('unknown-project', `project "${slug}"`, scope);
      if (!store.canAnnotate(me.id, slug)) {
        const role = store.roleOf(me.id);
        throw new HttpError(403, 'cannot-annotate', slug == null
          ? `${me.name} (${role}) cannot write an all-projects annotation, so nothing was saved; an admin or an editor on every project can.`
          : `${me.name} (${role}) cannot write annotations on project "${slug}", so nothing was saved; an admin, editor or contributor on the project can.`, { role });
      }
      try {
        const saved = store.addDayAnnotation({ project: slug, date: body.date, body: body.body, author: me.id });
        const name = slug == null ? null : store.getProject(slug)?.name ?? slug;
        return [201, { annotation: { ...saved, projectName: name } }];
      } catch (err) {
        if (err instanceof StoreError && ['bad-date', 'empty-annotation', 'annotation-too-long'].includes(err.code)) throw new HttpError(400, err.code, err.message);
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
    }
    if (parts[0] === 'day-annotations' && parts.length === 2 && method === 'DELETE') {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', 'only a person can delete an annotation; a loop sign-in may not.');
      }
      const scope = scopeOf(me);
      const id = /^[0-9]+$/.test(parts[1]) ? Number(parts[1]) : null;
      const row = id == null ? null : store.getDayAnnotation(id);
      if (!row || (scope != null && (row.project == null || !scope.has(row.project)))) throw notFound('unknown-annotation', 'annotation', scope);
      if (row.author !== me.id && store.roleOf(me.id) !== 'admin') {
        throw new HttpError(403, 'not-author', `${me.name} did not write this annotation, so it was kept; only its author or an admin can delete it.`);
      }
      try {
        store.deleteDayAnnotation(id);
      } catch (err) {
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
      return [200, { deleted: id }];
    }

    // Dane's page: the Settings page's Pipeline Controls. Anyone
    // signed in reads them for the projects they may see, and a lane reads
    // its own project's (`npm run clickup -- settings`); only the project's
    // operator, signed in as a person, changes one, never a loop. The answer
    // to a change is the control as stored, read back, with the whole view.
    // Each project's view carries its release group, with the newest
    // release read from the tags (kept a few minutes).
    if (parts[0] === 'pipeline-controls' && parts.length === 1 && method === 'GET') {
      const scope = scopeOf(me);
      const newest = await newestNow();
      const projects = store.listProjects().filter((p) => scope == null || scope.has(p.slug))
        .map((p) => pipelineControlsOf(store, p.slug, { reader: me.id, lanes: lanesFor(p.slug), ownProject, newest }));
      return [200, { projects }];
    }
    // Dane's page: the Settings page's Database Setup tab. Anyone
    // signed in reads the SQL files the loops' cards handed over, for the
    // projects they may see; the second read serves the SQL text of one file
    // already on that list at the commit its card named, never any other path.
    if (parts[0] === 'sql-handoffs' && parts.length === 1 && method === 'GET') {
      return [200, sqlHandoffsOf(store, { only: scopeOf(me), now: now(), reader: me })];
    }
    // The record of which files he ran: only the project's operator,
    // signed in as a person, marks or unmarks one. Each answer is the list
    // read again from the store, so the page draws what was saved.
    if (parts[0] === 'sql-handoffs' && parts[1] === 'marks' && parts.length <= 3 && method === 'POST' && (parts.length === 2 || parts[2] === 'undo')) {
      const body = await readJson(req);
      checkBody(body, me, parts.length === 2 ? ['project', 'files', 'mark'] : ['project', 'path']);
      const project = requireProject(String(body.project ?? ''), me);
      if (me.kind !== 'human' || project.operator !== me.id) {
        throw new HttpError(403, 'not-operator', `only ${project.name}'s operator, signed in as a person, may mark its SQL files; ${me.kind === 'human' ? 'you are not its operator' : 'a loop sign-in may not'}. Nothing was saved.`);
      }
      requireCanChange(me, project.slug);
      const view = () => sqlHandoffsOf(store, { only: scopeOf(me), now: now(), reader: me });
      if (parts.length === 3) {
        const path = String(body.path ?? '');
        if (!store.sqlMarks(project.slug).some((m) => m.path === path)) throw new HttpError(404, 'not-marked', `${path} has no mark to undo.`);
        store.clearSqlMark({ project: project.slug, path });
        log(`sql mark undone ${project.slug} ${path} actor=${me.id}`);
        return [200, view()];
      }
      const asked = Array.isArray(body.files) ? body.files.map((f) => ({ path: String(f?.path ?? ''), card: Number(f?.card) })) : [];
      if (!asked.length || asked.length > 200) throw new HttpError(400, 'bad-files', 'name between 1 and 200 SQL files to mark.');
      if (!['run', 'not-needed'].includes(body.mark)) throw new HttpError(400, 'bad-mark', 'a mark is "run" or "not-needed".');
      const got = markable(view(), project.slug, asked);
      if (got.stale) throw new HttpError(409, 'list-changed', `${got.stale} is no longer outstanding as the page showed it; reload the list. Nothing was saved.`);
      store.setSqlMarks({ project: project.slug, files: got.files, mark: body.mark, actor: me.id });
      log(`sql marked ${project.slug} ${body.mark} ${got.files.length} file(s) actor=${me.id}`);
      return [200, view()];
    }
    if (parts[0] === 'sql-handoffs' && parts.length === 2 && parts[1] === 'file' && method === 'GET') {
      const project = requireProject(url.searchParams.get('project') ?? '', me);
      const file = listedFile(sqlHandoffsOf(store, { only: scopeOf(me), now: now() }), project.slug, url.searchParams.get('path') ?? '', url.searchParams.get('ref') ?? '');
      if (!file) throw new HttpError(404, 'not-listed', 'that file is not on the Database Setup list.');
      const text = readSqlFile ? await readSqlFile({ repo: file.repo, path: file.path, ref: file.ref }) : null;
      if (text == null) throw new HttpError(502, 'cannot-read', `the file could not be read from GitHub (${file.repo}, ${file.path}); nothing was copied.`);
      return [200, { path: file.path, ref: file.ref, text }];
    }
    // A project's own lanes (its config's `projectLanes`), which this
    // tracker cannot read for itself: the project's door sends them
    // (`npm run clickup -- project-lanes`), a loop sign-in or the project's
    // operator, and each one gets a pause switch of its own in the
    // project's controls. The answer is the list as stored, read back.
    // Sending them changes the project, so it needs edit permission on it
    // too (403 cannot-edit, nothing saved); a loop always has it.
    if (parts[0] === 'pipeline-controls' && parts.length === 3 && parts[2] === 'lanes') {
      const project = requireProject(parts[1], me);
      if (method === 'GET') return [200, { project: project.slug, lanes: store.projectLanes(project.slug) }];
      if (method === 'PUT') {
        const body = await readJson(req);
        checkBody(body, me, ['lanes']);
        requireCanChange(me, project.slug);
        let saved;
        try {
          saved = store.setProjectLanes({ project: project.slug, lanes: body.lanes, actor: me.id });
        } catch (err) {
          if (err instanceof StoreError && err.code === 'not-allowed') throw new HttpError(403, err.code, err.message);
          if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
          throw err;
        }
        log(`project lanes ${project.slug} ${saved.changed ? `now ${saved.lanes.join(',') || 'none'}` : 'unchanged'} actor=${me.id}`);
        return [200, saved];
      }
    }
    if (parts[0] === 'pipeline-controls' && parts.length === 2) {
      const project = requireProject(parts[1], me);
      if (method === 'GET') return [200, pipelineControlsOf(store, project.slug, { reader: me.id, lanes: lanesFor(project.slug), ownProject, newest: await newestNow() })];
      if (method === 'PUT') {
        if (me.kind !== 'human' || project.operator !== me.id) {
          throw new HttpError(403, 'not-operator', `only ${project.name}'s operator, signed in as a person, may change its pipeline controls; ${me.kind === 'human' ? 'you are not its operator' : 'a loop sign-in may not'}.`);
        }
        const body = await readJson(req);
        checkBody(body, me, ['setting', 'value']);
        // The operator also needs edit permission on the project: an
        // operator whose role is viewer or reviewer is refused, 403
        // cannot-edit, and nothing is saved.
        requireCanChange(me, project.slug);
        // The tracker's home project always runs main: no release setting there.
        const group = GROUPS.find((g) => g.key === controlOf(body.setting, store.projectLanes(project.slug))?.group);
        if (group?.notOnOwnProject && ownProject != null && project.slug === ownProject) {
          throw new HttpError(409, 'own-project', `${project.name} is the tracker's home project: its lanes always run main, so "${group.title}" is not set for it.`);
        }
        // The disk is watched once per machine, by the home project's relay; the paid key has one limit for every project.
        if (group?.onlyOnOwnProject && (ownProject == null || project.slug !== ownProject)) {
          throw new HttpError(409, 'not-own-project', `"${group.title}" is set on the tracker's home project only: ${group.ownOnlyWhy ?? 'one machine, one watch'}${ownProject == null ? ', and this tracker cannot tell which project is its home' : ''}.`);
        }
        let saved;
        try {
          saved = store.setPipelineSetting({ project: project.slug, setting: body.setting, value: body.value, actor: me.id });
        } catch (err) {
          if (err instanceof StoreError && err.code === 'not-operator') throw new HttpError(403, err.code, err.message);
          throw err;
        }
        const view = pipelineControlsOf(store, project.slug, { reader: me.id, lanes: lanesFor(project.slug), ownProject, newest: await newestNow() });
        const stored = view.controls.find((c) => c.key === saved.setting)?.value;
        if (stored !== saved.to) throw new HttpError(500, 'write-failed', `the ${saved.setting} setting read back as ${stored}, not ${saved.to}; treat it as not saved.`);
        log(`pipeline control ${project.slug} ${saved.setting} ${saved.changed ? `${saved.from} -> ${saved.to}` : `unchanged (${saved.to})`} actor=${me.id}`);
        return [200, { saved, ...view }];
      }
    }

    // Releases (docs/INTEGRATION.md, "How a change reaches the projects"): which release each
    // project runs, newest first, for `npm run clickup -- release ...`.
    // Anyone signed in reads them for the projects they may see; the
    // project's operator, as a person, with edit permission on it, or a
    // loop names one (PUT) or rolls it back (POST .../back). The tracker's
    // home project always runs main.
    // Every answer to a write is the record as stored, read back.
    if (parts[0] === 'releases' && parts.length === 1 && method === 'GET') {
      const scope = scopeOf(me);
      const places = store.projectPlaces();
      const projects = store.listProjects().filter((p) => scope == null || scope.has(p.slug)).map((p) => releasesOf(p, places));
      return [200, { ownProject, ownRelease: OWN_PROJECT_RELEASE, projects }];
    }
    // POST .../newest (the Settings page's Move to Newest) names the
    // newest release cut, read fresh from the tags at that moment, through
    // the same store call as PUT.
    if (parts[0] === 'releases' && (parts.length === 2 || (parts.length === 3 && (parts[2] === 'back' || parts[2] === 'newest')))) {
      const project = requireProject(parts[1], me);
      if (method === 'GET' && parts.length === 2) return [200, releasesOf(project)];
      const naming = method === 'PUT' && parts.length === 2;
      const rolling = method === 'POST' && parts.length === 3 && parts[2] === 'back';
      const newestly = method === 'POST' && parts.length === 3 && parts[2] === 'newest';
      if (naming || rolling || newestly) {
        if (!ownProject) throw new HttpError(503, 'no-own-project', 'this tracker cannot tell which project is its home (the project config was not usable when it started; its log says why), so no release can be named.');
        const body = await readJson(req);
        checkBody(body, me, naming ? ['release'] : []);
        // Which release a project's lanes run changes the project, so a
        // write needs edit permission on it too (403 cannot-edit, nothing
        // saved), as the rest of the pipeline controls do; a loop has it.
        requireCanChange(me, project.slug);
        let release = naming ? body.release : null;
        if (newestly) {
          if (project.slug === ownProject) throw new HttpError(409, 'own-project', `${project.name} is the tracker's home project: its lanes always run main, so no release is named for it.`);
          const read = await newestNow({ fresh: true });
          if (read.problem) throw new HttpError(503, 'no-release-tags', `the newest release could not be read, so nothing was named: ${read.problem}`);
          if (!read.newest) throw new HttpError(409, 'no-release', 'no release has been cut yet (npm run release -- cut), so there is nothing to move to.');
          release = read.newest.name;
        }
        let saved;
        try {
          saved = rolling
            ? store.rollBackRelease({ project: project.slug, actor: me.id, ownProject })
            : store.nameRelease({ project: project.slug, release, actor: me.id, ownProject });
        } catch (err) {
          if (err instanceof StoreError && RELEASE_REFUSALS[err.code]) throw new HttpError(RELEASE_REFUSALS[err.code], err.code, err.message);
          throw err;
        }
        const view = releasesOf(project);
        if (view.release !== saved.to) throw new HttpError(500, 'write-failed', `${project.name}'s release read back as ${view.release ?? 'none'}, not ${saved.to}; treat it as not saved.`);
        log(`release ${project.slug} ${saved.changed ? `${saved.from ?? 'none'} -> ${saved.to}` : `unchanged (${saved.to})`}${rolling ? ' (roll-back)' : newestly ? ' (move to newest)' : ''} actor=${me.id}`);
        return [200, { saved, ...view }];
      }
    }

    // Which files each open pull request changes (lib/prFiles.js): anyone
    // signed in reads a project's records (`npm run clickup -- pr-files`);
    // only a loop sign-in records one (PUT, the whole list, replaced) or
    // forgets one that merged or closed (DELETE). Each write is read back by
    // the store before it answers.
    if (parts[0] === 'pr-files' && parts.length === 2 && method === 'GET') {
      const project = requireProject(parts[1], me);
      return [200, { project: project.slug, pullRequests: store.prFiles(project.slug) }];
    }
    if (parts[0] === 'pr-files' && parts.length === 3 && (method === 'PUT' || method === 'DELETE')) {
      const body = method === 'PUT' ? await readJson(req) : null;
      if (body) checkBody(body, me, ['ticket', 'repo', 'head', 'files']);
      const project = requireProject(parts[1], me);
      if (!/^[0-9]+$/.test(parts[2])) throw new HttpError(404, 'no-such-call', `"${parts[2]}" is not a pull request number.`);
      if (me.kind !== 'machine') throw new HttpError(403, 'machines-only', 'only a loop sign-in records which files a pull request changes; a person may not.');
      try {
        if (body) {
          const saved = store.recordPrFiles({ project: project.slug, number: Number(parts[2]), ticket: body.ticket, repo: body.repo, head: body.head ?? null, files: body.files, actor: me.id });
          log(`pr files ${project.slug} #${saved.number} (${saved.ticket}): ${saved.files.length} file(s) actor=${me.id}`);
          return [200, saved];
        }
        const gone = store.forgetPrFiles({ project: project.slug, number: Number(parts[2]), actor: me.id });
        log(`pr files ${project.slug} #${gone.number} ${gone.forgotten ? 'forgotten' : 'had no record'} actor=${me.id}`);
        return [200, gone];
      } catch (err) {
        if (err instanceof StoreError && err.code === 'not-allowed') throw new HttpError(403, err.code, err.message);
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
    }

    // A project's own checks report their health here (`npm run clickup --
    // health-report`), shown under it on the Reporting page. Anyone signed in
    // reads a project's reports; only a loop sign-in writes one. A report
    // only ever changes its own check's row.
    if (parts[0] === 'health-reports' && parts.length === 2 && method === 'GET') {
      const project = requireProject(parts[1], me);
      return [200, { project: project.slug, reports: store.healthReports(project.slug) }];
    }
    if (parts[0] === 'health-reports' && parts.length === 2 && method === 'PUT') {
      const body = await readJson(req);
      checkBody(body, me, ['check', 'state', 'note', 'every']);
      const project = requireProject(parts[1], me);
      if (me.kind !== 'machine') throw new HttpError(403, 'machines-only', 'only a loop sign-in reports a check; a person may not.');
      try {
        const saved = store.recordHealthReport({ project: project.slug, check: body.check, state: body.state, note: body.note, every: body.every, actor: me.id });
        log(`health report ${project.slug} "${saved.check}": ${saved.state} actor=${me.id}`);
        return [200, saved];
      } catch (err) {
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
    }

    // Remove one check's report (`health-report --clear`), named in `?check=`.
    // A loop sign-in only; it touches that check in that project and nothing else.
    if (parts[0] === 'health-reports' && parts.length === 2 && method === 'DELETE') {
      const project = requireProject(parts[1], me);
      if (me.kind !== 'machine') throw new HttpError(403, 'machines-only', 'only a loop sign-in clears a check\'s report; a person may not.');
      try {
        const gone = store.forgetHealthReport({ project: project.slug, check: url.searchParams.get('check'), actor: me.id });
        log(`health report ${project.slug} "${gone.check}" ${gone.cleared ? 'cleared' : 'had no report'} actor=${me.id}`);
        return [200, gone];
      } catch (err) {
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
    }

    // Dane's page: the Reporting page's video button (tracker/films.mjs). An
    // admin's only, signed in as a person: every one of the four calls
    // refuses a member, a machine and anyone signed out with a 403.
    //   GET  /films               the film being made, a failure, and the kept films
    //   POST /films               start one: { project, type, from, to } or { all: true }
    //   GET  /films/<id>/play     the film, in parts when asked (Range)
    //   GET  /films/<id>/download the same, saved as a file
    if (parts[0] === 'films' && (parts.length === 1 || (parts.length === 3 && (parts[2] === 'play' || parts[2] === 'download')))) {
      if (me.kind !== 'human') throw new HttpError(403, 'admin-only', 'only an admin, signed in as a person, can make or watch pipeline videos.');
      requireAdmin(me, 'make or watch pipeline videos');
      if (!films) throw new HttpError(503, 'films-off', 'this tracker is not set up to make videos.');
      if (parts.length === 1 && method === 'GET') { noteEnded(films.dir, { log, now }); return [200, filmState(films.dir, { now })]; }
      if (parts.length === 1 && method === 'POST') {
        const body = await readJson(req);
        try {
          const started = startFilm(films.dir, {
            filters: { project: body.project || null, type: body.type || null, from: body.from || null, to: body.to || null, all: body.all === true },
            db: films.db, projects: store.listProjects(), now, log, script: films.script,
          });
          return [202, { started: true, ...started, ...filmState(films.dir, { now }) }];
        } catch (err) {
          if (err?.status === 409) throw new HttpError(409, 'film-running', err.message, { making: err.making });
          if (err?.status === 400) throw new HttpError(400, 'bad-field', err.message);
          if (err?.status === 500) throw new HttpError(500, 'film-not-started', err.message);
          throw err;
        }
      }
      if (parts.length === 3 && method === 'GET') {
        const film = findFilm(films.dir, parts[1]);
        if (!film) throw new HttpError(404, 'unknown-film', 'there is no kept film with that id.');
        return filmReply(film, { range: req.headers.range, download: parts[2] === 'download' });
      }
    }

    // Dane's page: the Reporting page's figures, for one project
    // (`?project=<slug>`) or, with none named, every project. Read-only.
    // `from` and `to` (ISO date-times, both or neither) add the Task
    // Productivity table's own range; one alone, an unreadable
    // one, or `from` after `to` is refused, never answered as zero.
    // `range=all` asks for the same figures over all time instead. `type`
    // narrows the figures to one type of ticket; an unknown one is refused.
    if (parts.length === 1 && parts[0] === 'reports' && method === 'GET') {
      const slug = url.searchParams.get('project');
      const scope = scopeOf(me);
      const custom = readReportRange(url.searchParams.get('from'), url.searchParams.get('to'), url.searchParams.get('range'));
      const type = readReportType(url.searchParams.get('type'));
      const reports = reportsOf(store, { project: slug == null || slug === '' ? null : slug, only: scope, custom, type });
      if (!reports) throw notFound('unknown-project', `project "${slug}"`, scope);
      // The Diagnostics section's alerts: every project the reader can see,
      // whichever one the page's pickers name, judged as the bell judges.
      const prStates = await (async () => prStatesOf(prsToCheck(store, { only: scope })))()
        .catch((err) => { log(`diagnostics: pull request states could not be read (${err.message}).`); return null; });
      const diagnostics = alertsOf(store, { viewerId: me.id, only: scope, pipeline: lanesNow('reports'), prStates, now: now(), log });
      // Overall Health, from this machine's own records and GitHub; with no list of lane projects, the one whose logs are read.
      const sources = healthSources ? healthSources() : pipeline && { projects: [pipeline], unread: [] };
      const mainRuns = await (async () => mainRunsOf(scope))()
        .catch((err) => { log(`diagnostics: the runs on main could not be read (${err.message}).`); return null; });
      const health = healthOf(store, { sources, only: scope, now: now(), mainRuns, prStates, log });
      return [200, { ...reports, diagnostics: { ...diagnostics, health } }];
    }

    // Dane's page: the Reporting page's Recent Tasks panel, the latest
    // finished tasks of one project (`?project=<slug>`) or, with none named,
    // every project the reader can see. `range` and `limit` are both needed;
    // a value that is none of the choices is refused. Read-only.
    if (parts.length === 2 && parts[0] === 'reports' && parts[1] === 'recent' && method === 'GET') {
      const slug = url.searchParams.get('project');
      const scope = scopeOf(me);
      const range = url.searchParams.get('range') ?? '';
      const limit = url.searchParams.get('limit') ?? '';
      if (!Object.hasOwn(RECENT_RANGES, range)) throw new HttpError(400, 'bad-field', `range must be one of ${Object.keys(RECENT_RANGES).join(', ')}, not "${range}".`);
      if (!RECENT_LIMITS.map(String).includes(limit)) throw new HttpError(400, 'bad-field', `limit must be one of ${RECENT_LIMITS.join(', ')}, not "${limit}".`);
      const tasks = recentTasksOf(store, { project: slug == null || slug === '' ? null : slug, range, limit: Number(limit), now: now(), only: scope });
      if (!tasks) throw notFound('unknown-project', `project "${slug}"`, scope);
      return [200, { tasks }];
    }

    // Dane's page: the Reporting page's Weekly Reports panel with All
    // Projects picked: the newest Dev Progress Report of each project the
    // reader can see, one row per project (a project with none is left
    // out). Like the Docs route, it first writes any report that is due
    // and missing, and says a write that failed in `problem`. Read-only.
    if (parts.length === 2 && parts[0] === 'reports' && parts[1] === 'weekly' && method === 'GET') {
      const scope = scopeOf(me);
      const projects = store.listProjects().filter((p) => !scope || scope.has(p.slug));
      const { written, failed } = writeDueReports(store, { now: new Date(now()), projects: projects.map((p) => p.slug) });
      for (const w of written) log(`wrote the progress report for ${w.project}, week of ${w.week}`);
      for (const f of failed) log(`progress report for ${f.project} not written: ${f.message}`);
      const reports = [];
      for (const p of projects) {
        const newest = store.progressReports(p.slug)[0];
        if (newest) reports.push({ slug: p.slug, projectName: p.name, id: newest.id, week: newest.week, title: newest.title });
      }
      return [200, { reports, problem: failed[0] ? `This week's report could not be written: ${failed[0].message}` : null }];
    }

    // Dane's page: the search results page's tickets, across every project,
    // best matches first (tracker/pageData.mjs searchTickets), narrowed by
    // its filters (`project`, `topic`, `status`, `priority`, `createdBy`,
    // `assignee`); a value that is none of the choices is refused, never an
    // empty list. `project` offers only the projects the reader may see, so
    // one they may not is refused the same as one that does not exist.
    // `tickets` are the ones the page's "Ticket number" field offers:
    // every ticket of the chosen project, or of every project the
    // reader may see, closed ones too, with or without a search word.
    // Read-only.
    if (parts.length === 1 && parts[0] === 'search' && method === 'GET') {
      const only = scopeOf(me);
      const { filters, problem } = readSearchFilters(store, (key) => url.searchParams.get(key), { only });
      if (problem) throw new HttpError(400, 'unknown-filter', problem);
      const project = filters.find((f) => f.key === 'project')?.value ?? null;
      return [200, { ...searchTickets(store, url.searchParams.get('q'), filters, { only }), tickets: lookupTickets(store, project, { only }) }];
    }

    // Dane's page: one project's details page. A person also sees its alert
    // email and phone (the Edit project form); a loop never does.
    if (parts.length === 2 && parts[0] === 'projects' && method === 'GET') {
      const details = projectDetailsOf(store, requireProject(parts[1], me).slug, { withAlerts: me.kind === 'human' });
      // Whether the caller may change its members: an admin, signed in as a person.
      return [200, { ...details, canEditMembers: me.kind === 'human' && store.roleOf(me.id) === 'admin' }];
    }

    // Dane's page: one project's Overview page, its key links and key
    // figures (pageData.mjs projectOverviewOf). Read-only; a project the
    // caller is not on is answered as none, the same as its details.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'overview' && method === 'GET') {
      const overview = projectOverviewOf(store, requireProject(parts[1], me).slug);
      // The codebase's size is GitHub's answer for the project's repository, kept an hour.
      return [200, { ...overview, metrics: { ...overview.metrics, codeSize: await codeSizeFor(overview.repo) } }];
    }

    // Dane's page: a project's Members list, its Add Member picker and each
    // row's Remove. Only an admin, signed in as a person, changes members; a
    // loop's token is refused before the body is read. The answer is the
    // members as read back after the change.
    if (parts[0] === 'projects' && parts[2] === 'members'
      && ((parts.length === 3 && method === 'POST') || (parts.length === 4 && method === 'DELETE'))) {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', `only a person signed in to the tracker may ${method === 'POST' ? 'add' : 'remove'} a project's members; a machine may not.`);
      }
      const project = requireProject(parts[1], me);
      let person;
      if (method === 'POST') {
        const body = await readJson(req);
        checkBody(body, me, ['person']);
        if (!Number.isInteger(body.person)) throw new HttpError(400, 'missing', 'say who to add: person is a person\'s actor id.');
        person = body.person;
      } else {
        person = /^[0-9]+$/.test(parts[3]) ? Number(parts[3]) : null;
      }
      if (person == null || store.getActor(person)?.kind !== 'human') throw new HttpError(404, 'unknown-person', `no person ${parts[3] ?? person}.`);
      try {
        if (method === 'POST') store.addMember({ project: project.slug, actor: person, by: me.id });
        else store.removeMember({ project: project.slug, actor: person, by: me.id });
      } catch (err) {
        if (err instanceof StoreError && MEMBER_REFUSALS[err.code]) throw new HttpError(MEMBER_REFUSALS[err.code], err.code, err.message);
        throw err;
      }
      log(`${method === 'POST' ? 'added' : 'removed'} member ${person} ${method === 'POST' ? 'to' : 'from'} ${project.slug} actor=${me.id}`);
      return [method === 'POST' ? 201 : 200, { project: project.slug, members: store.listMembers(project.slug) }];
    }

    // Dane's page: the Edit project form and the Delete icon. Only an admin
    // may change or delete a project; a machine's token is refused and
    // nothing is written. A project with tickets is never deleted.
    if (parts.length === 2 && parts[0] === 'projects' && (method === 'PATCH' || method === 'DELETE')) {
      if (me.kind !== 'human') {
        throw new HttpError(403, 'people-only', `only a person signed in to the tracker may ${method === 'PATCH' ? 'change' : 'delete'} a project; a machine may not.`);
      }
      requireAdmin(me, `${method === 'PATCH' ? 'change' : 'delete'} a project`);
      const project = requireProject(parts[1], me);
      if (method === 'PATCH') {
        const body = await readJson(req);
        const fixed = PROJECT_FIXED_FIELDS.filter((k) => k in body);
        if (fixed.length) {
          throw new HttpError(400, 'not-changeable', `a project's ${fixed.join(' and ')} cannot change: every ticket's id and its project link are built from them.`);
        }
        checkBody(body, me, PROJECT_CHANGE_FIELDS);
        if (body.owner != null && !Number.isInteger(body.owner)) {
          throw new HttpError(400, 'bad-owner', `owner must be a person's actor id, not "${body.owner}".`);
        }
        store.updateProject(project.slug, pick(body, PROJECT_CHANGE_FIELDS));
        return [200, projectDetailsOf(store, project.slug, { withAlerts: true })];
      }
      let gone;
      try {
        gone = store.deleteProject(project.slug);
      } catch (err) {
        if (err instanceof StoreError && err.code === 'has-tickets') {
          throw new HttpError(409, 'has-tickets', err.message, { project: project.slug, tickets: err.tickets });
        }
        if (err instanceof StoreError && err.code === 'has-docs') {
          throw new HttpError(409, 'has-docs', err.message, { project: project.slug, docs: err.docs });
        }
        throw err;
      }
      log(`deleted project ${gone.slug} (prefix ${gone.prefix}) actor=${me.id}`);
      return [200, { deleted: gone.slug }];
    }

    // Dane's page: one project's board, the eight statuses in the contract's
    // order, each column in `queue` order.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'board' && method === 'GET') {
      const slug = requireProject(parts[1], me).slug;
      const prStates = await prStatesOf(prsToCheck(store, { only: new Set([slug]) }));
      const board = boardOf(store, slug, { viewerId: me.id, prStates, hangups });
      return [200, board];
    }

    // Dane's page: All Projects on List and Lanes, every project's board at
    // once, narrowed to the projects the caller may see (an admin or a loop
    // sees all, anyone else only the projects they are on), each ticket
    // naming its project.
    if (parts.length === 2 && parts[0] === 'all-projects' && parts[1] === 'board' && method === 'GET') {
      const only = scopeOf(me);
      const prStates = await prStatesOf(prsToCheck(store, { only }));
      return [200, everyProjectBoardOf(store, { only, viewerId: me.id, prStates, hangups })];
    }

    // The Topics page's All Projects: every visible project's topics and
    // tags in one read, narrowed by the same scopeOf(me) check; each row
    // names its project. Changes still go to each row's own project route.
    if (parts.length === 2 && parts[0] === 'all-projects' && parts[1] === 'topics' && method === 'GET') {
      return [200, everyProjectTopicsOf(store, { only: scopeOf(me) })];
    }

    // The Docs page's Task Files table: every file on the project's
    // tickets, newest first, without the bytes. Downloads stay with
    // `GET /tickets/<id>/attachments/<n>`.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'attachments' && method === 'GET') {
      const project = requireProject(parts[1], me);
      return [200, { project: project.slug, attachments: store.listProjectAttachments(project.slug) }];
    }

    // A project's topics: key aspects of the project, mostly
    // features. The list, newest first, and one create (a name is
    // required), behind the same project check as the Docs page.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'topics' && (method === 'GET' || method === 'POST')) {
      const project = requireProject(parts[1], me);
      if (method === 'GET') return [200, { project: project.slug, topics: store.listTopics(project.slug) }];
      requireCanChange(me, project.slug);
      const body = await readJson(req);
      const made = store.addTopic({ project: project.slug, name: body?.name, description: body?.description ?? '', actor: me.id });
      log(`made topic ${made.id} on ${project.slug} actor=${me.id}`);
      return [201, made];
    }

    // A project's tags: every saved tag and every tag in use on its
    // tickets, each once with how many carry it, and one create of a saved
    // tag (a name is required; one already listed, in any case, is a 409),
    // behind the same project check as its topics.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'tags' && (method === 'GET' || method === 'POST')) {
      const project = requireProject(parts[1], me);
      if (method === 'GET') return [200, { project: project.slug, tags: store.listTags(project.slug) }];
      requireCanChange(me, project.slug);
      const body = await readJson(req);
      let made;
      try {
        made = store.addTag({ project: project.slug, name: body?.name, description: body?.description ?? '', actor: me.id });
      } catch (err) {
        if (err instanceof StoreError && err.code === 'tag-exists') throw new HttpError(409, err.code, err.message);
        throw err;
      }
      log(`made tag on ${project.slug} actor=${me.id}`);
      return [201, made];
    }

    // One tag renamed (and/or its description changed) or deleted, by its
    // exact name, behind the same project check. Every ticket of the project
    // carrying it changes with it, and the answer names them. A name the
    // project does not have is `unknown-tag` (404); a new name another tag
    // already has, in any case, is a 409 and nothing changes.
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'tags' && (method === 'PATCH' || method === 'DELETE')) {
      const project = requireProject(parts[1], me);
      requireCanChange(me, project.slug);
      if (method === 'DELETE') {
        const gone = store.removeTag({ project: project.slug, name: parts[3], actor: me.id });
        log(`deleted a tag on ${project.slug} from ${gone.tickets.length} ticket(s) actor=${me.id}`);
        return [200, gone];
      }
      const body = await readJson(req);
      let changed;
      try {
        changed = store.renameTag({ project: project.slug, name: parts[3], newName: body?.name, description: body?.description, actor: me.id });
      } catch (err) {
        if (err instanceof StoreError && err.code === 'tag-exists') throw new HttpError(409, err.code, err.message);
        throw err;
      }
      log(`changed a tag on ${project.slug} on ${changed.tickets.length} ticket(s) actor=${me.id}`);
      return [200, changed];
    }

    // The Claude account the loops use, and the switch to another:
    // on the tracker's home project only (its Doppler config is the lanes').
    // Anyone who may see the project reads it; only the project's operator,
    // signed in as a person, switches (403 not-operator, nothing changes),
    // and the answer is the account as read back from Doppler. No token value
    // is ever read or sent: key names and the account's own name only.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'claude-account' && (method === 'GET' || method === 'POST')) {
      const project = requireProject(parts[1], me);
      const isOperator = me.kind === 'human' && project.operator === me.id;
      const noSwitch = !accountSwitch || project.slug !== ownProject;
      if (noSwitch && method === 'POST') throw new HttpError(409, 'no-account-switch', `${project.name} has no Claude account switch set up on this tracker, so nothing changed.`);
      if (noSwitch) return [200, { available: false }];
      if (method === 'GET') {
        try {
          const view = await accountSwitch.state();
          // `why` can hold a file path under the home folder: only the operator sees it.
          const { why, paid, ...open } = view;
          // The paid key's figures and what the lanes use now: the same answer Settings gives.
          let inUse = open.inUse;
          if (aiAccounts) { try { inUse = (await aiAccounts.view({ weekStart: new Date(usageWeekStart(now())).toISOString() })).inUse ?? inUse; } catch { /* keep the switch's own line */ } }
          // Doppler's project and config are the operator's.
          const paidOpen = paid ? (isOperator ? paid : { stored: paid.stored, on: paid.on }) : paid;
          return [200, { ...open, inUse, paid: paidOpen, ...(isOperator ? { why } : {}), isOperator, canSwitch: isOperator && view.canSwitch }];
        } catch (err) {
          if (err instanceof SwitchError) return [200, { available: true, unreadable: err.message, isOperator, canSwitch: false, accounts: [], inUse: null }];
          throw err;
        }
      }
      if (!isOperator) {
        throw new HttpError(403, 'not-operator', `only ${project.name}'s operator, signed in as a person, may switch the Claude account; ${me.kind === 'human' ? 'you are not its operator' : 'a loop sign-in may not'}. Nothing changed.`);
      }
      const body = await readJson(req);
      checkBody(body, me, ['account']);
      requireCanChange(me, project.slug);
      try {
        const done = await accountSwitch.switchTo(body.account);
        log(`claude account switched to ${done.account} on ${project.slug} actor=${me.id}`);
        return [200, { ...done.state, isOperator, canSwitch: done.state.canSwitch, switched: done.account, woke: done.woke }];
      } catch (err) {
        if (err instanceof SwitchError) throw new HttpError(err.status, err.code, err.message);
        throw err;
      }
    }

    // The paid API key's switch, on the tracker's home project only: the
    // operator's press on its row of the AI Account table. Refused, with
    // nothing changed, while a plan account has quota or the daily limit is
    // reached; the answer is read back from Doppler. This is the only route
    // that switches the paid key on.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'paid-api' && method === 'POST') {
      const project = requireProject(parts[1], me);
      if (!aiAccounts || project.slug !== ownProject) throw new HttpError(409, 'no-account-switch', `${project.name} has no AI accounts set up on this tracker, so nothing changed.`);
      if (!(me.kind === 'human' && project.operator === me.id)) throw new HttpError(403, 'not-operator', `only ${project.name}'s operator, signed in as a person, may switch on the paid API key; ${me.kind === 'human' ? 'you are not its operator' : 'a loop sign-in may not'}. Nothing changed.`);
      checkBody(await readJson(req), me, []);
      requireCanChange(me, project.slug);
      try {
        const done = await aiAccounts.switchToPaid();
        log(`paid API key switched on on ${project.slug} actor=${me.id}`);
        return [200, done];
      } catch (err) {
        if (err instanceof SwitchError) throw new HttpError(err.status, err.code, err.message);
        throw err;
      }
    }

    // The AI Account table on Settings, on the tracker's home project
    // only. Anyone who may see the project reads the table; everything else is
    // the operator's, signed in as a person, because it changes what the loops
    // sign in with or spends an account's quota. No token is ever in an answer.
    //   GET    /projects/:slug/ai-accounts               the table
    //   PATCH  /projects/:slug/ai-accounts/:name         { label, note }
    //   DELETE /projects/:slug/ai-accounts/:name
    //   POST   /projects/:slug/ai-accounts/:name/usage   read its usage now
    //   POST   /projects/:slug/ai-sign-in                { provider, account, note, renew } -> { id, link }
    //   POST   /projects/:slug/ai-sign-in/:id            { code }
    //   DELETE /projects/:slug/ai-sign-in/:id
    if (parts[0] === 'projects' && (parts[2] === 'ai-accounts' || parts[2] === 'ai-sign-in')) {
      const project = requireProject(parts[1], me);
      const isOperator = me.kind === 'human' && project.operator === me.id;
      const here = aiAccounts && project.slug === ownProject;
      const what = `${method} ${[parts[2], parts.length > 3 ? ':id' : '', parts[4] ?? ''].filter(Boolean).join('/')}`;
      try {
        if (what === 'GET ai-accounts') {
          if (!here) return [200, { available: false }];
          try {
            const { why, ...open } = await aiAccounts.view({ weekStart: new Date(usageWeekStart(now())).toISOString() });
            const stopAt = Number(store.pipelineSettings(project.slug).find((c) => c.key === 'usage.stop-at')?.value) || null;
            // `why` can hold a file path under the home folder, and a note is the operator's own: only the operator sees them.
            const rows = isOperator ? open.rows : open.rows.map(({ note, ...r }) => r);
            // Doppler's project and config are named only to the operator, who is told where to save the paid key.
            const paid = open.paid ? (isOperator ? open.paid : { stored: open.paid.stored, on: open.paid.on }) : open.paid;
            return [200, { ...open, paid, rows, stopAt, ...(isOperator ? { why } : {}), isOperator, canSwitch: isOperator && open.canSwitch }];
          } catch (err) {
            if (err instanceof SwitchError) return [200, { available: true, unreadable: err.message, isOperator, canSwitch: false, rows: [] }];
            throw err;
          }
        }
        const known = ['PATCH ai-accounts/:id', 'DELETE ai-accounts/:id', 'POST ai-accounts/:id/usage', 'POST ai-sign-in', 'POST ai-sign-in/:id', 'DELETE ai-sign-in/:id'];
        if (known.includes(what) && parts.length <= 5) {
          if (!here) throw new HttpError(409, 'no-account-switch', `${project.name} has no AI accounts set up on this tracker, so nothing changed.`);
          if (!isOperator) throw new HttpError(403, 'not-operator', `only ${project.name}'s operator, signed in as a person, may change the AI accounts. Nothing changed.`);
          requireCanChange(me, project.slug);
          const read = async (fields) => { const b = await readJson(req); checkBody(b, me, fields); return b; };
          if (what === 'PATCH ai-accounts/:id') return [200, await aiAccounts.edit(parts[3], await read(['label', 'note']))];
          if (what === 'DELETE ai-accounts/:id') {
            const gone = await aiAccounts.remove(parts[3]);
            log(`ai account ${gone.account} deleted on ${project.slug} actor=${me.id}`);
            return [200, gone];
          }
          if (what === 'POST ai-accounts/:id/usage') return [200, await aiAccounts.readUsage(parts[3])];
          if (what === 'POST ai-sign-in') return [201, await aiAccounts.startSignIn(await read(['provider', 'account', 'note', 'renew']))];
          if (what === 'POST ai-sign-in/:id') {
            const done = await aiAccounts.finishSignIn(parts[3], (await read(['code'])).code);
            log(`ai account ${done.account} signed in on ${project.slug} actor=${me.id}`);
            return [200, done];
          }
          aiAccounts.cancelSignIn(parts[3]);
          return [200, { cancelled: true }];
        }
      } catch (err) {
        if (err instanceof SwitchError) throw new HttpError(err.status, err.code, err.message);
        throw err;
      }
    }

    // What the paid Claude API key has spent today and this month, over
    // every project, against the home project's daily limit, for
    // `npm run clickup -- paid-api-spend`. Any lane may ask, whichever
    // project it is on, because they share the key; a person needs to see
    // the home project. The answer is totals only.
    if (parts[0] === 'paid-api-spend' && parts.length === 1 && method === 'GET') {
      if (!ownProject || !store.getProject(ownProject)) throw new HttpError(503, 'no-own-project', 'this tracker cannot tell which project is its home, so it cannot read the daily API limit.');
      if (me.kind === 'human') requireProject(ownProject, me);
      return [200, paidApiSpendOf(store, { ownProject, at: now() })];
    }

    // A project's API usage rows (the API Usage report): what each action that used the
    // Claude plan's quota spent, per model. The list, newest first, with the
    // totals per model worked out here so the page only draws them; one
    // record (a lane pass, by `npm run clickup -- usage-record`, or a person
    // on the page); one change; one removal. Each write is read back by the
    // store before it answers.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'usage' && (method === 'GET' || method === 'POST')) {
      const project = requireProject(parts[1], me);
      if (method === 'GET') {
        const rows = store.listUsage(project.slug);
        return [200, { project: project.slug, projectName: project.name, rows, byModel: usageByModel(rows), byAccount: usageByAccount(rows, now()) }];
      }
      requireCanChange(me, project.slug);
      const body = usageBody(await readJson(req));
      checkBody(body, me, USAGE_FIELDS);
      let made;
      try {
        made = store.addUsage({ project: project.slug, ...body, actor: me.id });
      } catch (err) {
        if (err instanceof StoreError && err.code === 'usage-exists') throw new HttpError(409, err.code, err.message);
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
      log(`recorded usage ${made.id} on ${project.slug} (${made.model}, ${made.total} tokens) actor=${me.id}`);
      return [201, made];
    }
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'usage' && (method === 'PATCH' || method === 'DELETE')) {
      const project = requireProject(parts[1], me);
      requireCanChange(me, project.slug);
      const body = method === 'PATCH' ? usageBody(await readJson(req)) : null;
      if (body) checkBody(body, me, USAGE_FIELDS.filter((f) => f !== 'session'));
      try {
        if (method === 'DELETE') {
          const gone = store.removeUsage({ project: project.slug, id: parts[3], actor: me.id });
          log(`removed usage ${gone.id} on ${project.slug} actor=${me.id}`);
          return [200, gone];
        }
        const changed = store.changeUsage({ project: project.slug, id: parts[3], ...body, actor: me.id });
        log(`changed usage ${changed.id} on ${project.slug} actor=${me.id}`);
        return [200, changed];
      } catch (err) {
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
    }

    // One topic changed (a new name and/or description) or deleted
    // behind the same project check. A topic of another project is
    // `unknown-topic` (404) and nothing changes. A delete takes the topic off
    // every ticket carrying it and names them.
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'topics' && (method === 'PATCH' || method === 'DELETE')) {
      const project = requireProject(parts[1], me);
      requireCanChange(me, project.slug);
      if (method === 'DELETE') {
        const gone = store.removeTopic({ project: project.slug, id: parts[3], actor: me.id });
        log(`deleted topic ${gone.topic.id} on ${project.slug} from ${gone.tickets.length} ticket(s) actor=${me.id}`);
        return [200, gone];
      }
      const body = await readJson(req);
      const changed = store.changeTopic({ project: project.slug, id: parts[3], name: body?.name, description: body?.description, actor: me.id });
      log(`changed topic ${changed.id} on ${project.slug} actor=${me.id}`);
      return [200, changed];
    }

    // A project's context documents: files kept on the project,
    // not on one ticket. The list (no bytes), one upload (the raw file as
    // the body, as a ticket's attachment), one download (always saved) and
    // one removal, read back gone.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'docs') {
      const project = requireProject(parts[1], me);
      if (method === 'GET') return [200, { project: project.slug, docs: store.listProjectDocs(project.slug) }];
      if (method === 'POST') {
        requireCanChange(me, project.slug);
        if (!isUpload(req, url.pathname)) {
          throw new HttpError(415, 'file-only', 'a document is sent as the file itself (content-type: application/octet-stream); nothing was saved.');
        }
        let name;
        try {
          name = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
        } catch {
          throw new HttpError(400, 'bad-name', "the file's name (x-file-name) is not validly encoded; nothing was saved.");
        }
        if (!name.trim()) throw new HttpError(400, 'bad-name', "say the file's name in x-file-name; nothing was saved.");
        const bytes = await readFile(req);
        const made = store.addProjectDoc({ project: project.slug, name, type: req.headers['x-file-type'], bytes, actor: me.id });
        log(`added context document ${made.name} (${made.size} bytes) to ${project.slug} actor=${me.id}`);
        return [201, made];
      }
    }
    // A project's weekly Dev Progress Reports (tracker/progressReport.mjs):
    // the list, newest first and without their text, and one report. The
    // list first writes this week's report when it is due and missing, so
    // it is never a week behind; a report that could not be written is
    // said in `problem`, and the ones kept are still listed.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'progress-reports' && method === 'GET') {
      const project = requireProject(parts[1], me);
      const { written, failed } = writeDueReports(store, { now: new Date(now()), projects: [project.slug] });
      for (const w of written) log(`wrote the progress report for ${w.project}, week of ${w.week}`);
      for (const f of failed) log(`progress report for ${f.project} not written: ${f.message}`);
      return [200, { project: project.slug, reports: store.progressReports(project.slug), problem: failed[0] ? `This week's report could not be written: ${failed[0].message}` : null }];
    }
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'progress-reports' && method === 'GET') {
      const project = requireProject(parts[1], me);
      const report = /^[0-9]+$/.test(parts[3]) ? store.progressReport(project.slug, Number(parts[3])) : null;
      if (!report) throw new HttpError(404, 'unknown-report', `${project.name} has no progress report ${parts[3]}.`);
      // The report's Top Five Developments (tracker/topDevelopments.mjs):
      // `written` with its developments, `failed` with why the last try did
      // not write it (it is tried again within the hour), `none` for an older
      // report that has none, else `pending`.
      const kept = store.topDevelopmentsFor(project.slug, report.id);
      const problem = kept ? null : topFive?.problemFor(project.slug, report.id) ?? null;
      // Only a project's newest report is ever written, so an older one with
      // none kept is `none`, never "being written".
      const isNewest = store.progressReports(project.slug)[0]?.id === report.id;
      const topFiveState = kept
        ? { state: 'written', developments: kept.developments, summary: kept.summary }
        : { state: !isNewest ? 'none' : problem ? 'failed' : 'pending', developments: [], summary: '', problem };
      return [200, { ...report, projectName: project.name, topFive: topFiveState }];
    }
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'docs' && (method === 'GET' || method === 'DELETE')) {
      const project = requireProject(parts[1], me);
      const id = /^[0-9]+$/.test(parts[3]) ? Number(parts[3]) : null;
      const unknown = () => new HttpError(404, 'unknown-doc', `${project.name} has no context document ${parts[3]}.`);
      if (method === 'GET') {
        const file = id == null ? null : store.getProjectDoc(project.slug, id);
        if (!file) throw unknown();
        return [200, null, null, {
          'content-type': file.type,
          'content-length': file.bytes.length,
          'content-disposition': downloadDisposition(file.name),
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
          'cache-control': 'private, no-cache',
          body: file.bytes,
        }];
      }
      requireCanChange(me, project.slug);
      if (id == null) throw unknown();
      let gone;
      try {
        gone = store.removeProjectDoc({ project: project.slug, id, actor: me.id });
      } catch (err) {
        if (err instanceof StoreError && err.code === 'unknown-doc') throw unknown();
        throw err;
      }
      log(`removed context document ${gone.id} (${gone.name}) from ${project.slug} actor=${me.id}`);
      return [200, { removed: gone.id, name: gone.name, project: project.slug }];
    }

    // The Docs page's documentation section: every
    // Markdown file in this repository's docs/ folder by title, and one by
    // its path. Read only; a path outside the folder is "no such file" and
    // reads nothing (tracker/docsFolder.mjs).
    if (parts[0] === 'documentation' && method === 'GET') {
      if (parts.length === 1) return [200, { files: listDocs(docsDir) }];
      const doc = readDoc(docsDir, parts.slice(1).join('/'));
      if (!doc) throw new HttpError(404, 'unknown-doc', 'no documentation file at that path.');
      return [200, doc];
    }

    // A queue's order (docs/LOOP_CONTRACT.md, "The claim order"): `{ ids: [...] }` gives those tickets places
    // 1, 2, 3 ... in one write, all or none. Every id must be a ticket of
    // this project; any other is a 400 and nothing changes. Same sign-in and
    // project rules as changing a ticket's priority (PATCH /tickets/<id>).
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'tickets' && parts[3] === 'order' && method === 'POST') {
      const project = requireProject(parts[1], me);
      requireCanChange(me, project.slug);
      const body = await readJson(req);
      checkBody(body, me, ['ids']);
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.some((id) => typeof id !== 'string')) {
        throw new HttpError(400, 'bad-order', 'ids is a list of ticket ids, first place first; nothing was changed.');
      }
      let r;
      try {
        r = store.orderTickets(project.slug, { ids: body.ids, actor: me.id });
      } catch (err) {
        // A failed read-back is the tracker's fault, not the caller's: 500, not 400.
        if (err instanceof StoreError && err.code === 'write-failed') throw new HttpError(500, err.code, err.message);
        throw err;
      }
      log(`ordered ${r.tickets.length} ticket(s) in ${project.slug} (${r.changed.length} moved) actor=${me.id}`);
      return [200, r];
    }

    // The Add Task box's Related Tasks column (tracker/relatedTasks.mjs): the
    // tasks that relate to the words typed, or to the ticket being viewed.
    // Plain word matching; it writes nothing, and it reads only the projects
    // the caller may see, so a series never names a ticket they cannot.
    if (parts.length === 1 && parts[0] === 'related-tasks' && method === 'POST') {
      const body = await readJson(req);
      checkBody(body, me, RELATED_FIELDS);
      for (const key of RELATED_FIELDS) {
        if (body[key] != null && typeof body[key] !== 'string') throw new HttpError(400, 'bad-field', `${key} must be text.`);
      }
      if (body.project) requireProject(body.project, me);
      const visible = visibleProjects(store, scopeOf(me));
      const tickets = visible.flatMap((p) => store.listTickets(p.slug).map((t) => ({ ...t, projectName: p.name })));
      const topics = new Map(visible.flatMap((p) => [...store.ticketTopicsOf(p.slug)]));
      const prFiles = visible.flatMap((p) => store.prFiles(p.slug));
      return [200, relatedTasks({ tickets, topics, prFiles, project: body.project || null, name: body.name ?? '', description: body.description ?? '', ticket: body.ticket || null, now: now() })];
    }

    // Dane's page: the Add Task box asks, before it files, whether the words
    // fit another project better (tracker/projectGuess.mjs). Plain
    // word matching on the tickets already here; it writes nothing.
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'tickets' && parts[3] === 'check' && method === 'POST') {
      const project = requireProject(parts[1], me);
      const body = await readJson(req);
      checkBody(body, me, CHECK_FIELDS);
      for (const key of CHECK_FIELDS) {
        if (body[key] != null && typeof body[key] !== 'string') throw new HttpError(400, 'bad-field', `${key} must be text.`);
      }
      // Only the projects the caller may see: a guess never names one they are not on.
      const scope = scopeOf(me);
      const projects = store.listProjects().filter((p) => scope == null || scope.has(p.slug))
        .map((p) => ({ slug: p.slug, name: p.name, tickets: store.listTickets(p.slug) }));
      const words = { name: body.name ?? '', description: body.description ?? '' };
      // Claude first (tracker/projectCheck.mjs), which knows what each project
      // is from its recent titles; any failure falls back to the word check.
      if (projectCheck && words.name.trim() + words.description.trim() && projects.length > 1) {
        const asked = await askProject(words, project.slug, projects, { command: claudeCommand, timeoutMs: projectCheckTimeoutMs, token: tokenNow() ?? null });
        if (asked.slug) {
          log(`project check: Claude named ${asked.slug} for a task filed into ${project.slug}`);
          const named = projects.find((p) => p.slug === asked.slug);
          return [200, { suggest: { slug: named.slug, name: named.name } }];
        }
        if (asked.here) {
          log(`project check: Claude said ${project.slug} is right`);
          return [200, { suggest: null }];
        }
        log(`project check: Claude gave no answer (${asked.failed}); the word check decides`);
      }
      const guess = guessProject(words, project.slug, projects);
      if (projectCheck) log(`project check: words named ${guess ? guess.slug : 'none'}`);
      return [200, { suggest: guess }];
    }

    // Next-task suggestions (tracker/nextSuggest.mjs): POST starts a run and
    // answers at once, or answers the run already going; GET answers the
    // latest. Same sign-in and project rules as the check above; no
    // ticket is written.
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'suggest-next' && (method === 'POST' || method === 'GET')) {
      const project = requireProject(parts[1], me);
      if (method === 'POST') {
        const body = await readJson(req);
        checkBody(body, me, ['type', 'guidance', 'shape', 'leaveOutOperator']);
        // The answer asked for: tasks (as when left out) or one map, which has no type.
        const shape = body.shape ?? 'tasks';
        if (shape !== 'tasks' && shape !== 'map') throw new HttpError(400, 'bad-field', 'shape must be tasks or map, or left out.');
        // One of the ticket type names, or none (any type).
        const type = body.type ?? null;
        const names = Object.values(TYPE_LABELS);
        if (type !== null && !names.includes(type)) throw new HttpError(400, 'bad-field', `type must be one of ${names.join(', ')}, or left out.`);
        // The asker's own few lines: trimmed, and empty is the same as none.
        const given = body.guidance ?? '';
        if (typeof given !== 'string') throw new HttpError(400, 'bad-field', 'guidance must be text, or left out.');
        const guidance = given.trim();
        if (guidance.length > GUIDANCE_LIMIT) throw new HttpError(400, 'bad-field', `guidance must be at most ${GUIDANCE_LIMIT} characters; this is ${guidance.length}.`);
        // Whether the operator's own steps are left out of the run; a map has none to leave out.
        const leaveOut = body.leaveOutOperator ?? false;
        if (typeof leaveOut !== 'boolean') throw new HttpError(400, 'bad-field', 'leaveOutOperator must be true or false, or left out.');
        return [202, { run: suggester.start(project, shape === 'map' ? null : type, guidance, shape === 'map' ? shape : null, shape === 'map' ? false : leaveOut) }];
      }
      const latest = suggester.latest(project.slug);
      if (!latest) throw new HttpError(404, 'no-run', `nobody has asked for ${project.name}'s next tasks yet.`);
      // The project's repository, so the page links a suggestion's files on GitHub.
      return [200, { ...latest, repo: project.repo ?? null }];
    }

    // Every kept run, newest first, with the ticket each suggestion became.
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'suggest-next' && parts[3] === 'runs' && method === 'GET') {
      const project = requireProject(parts[1], me);
      return [200, { project: project.slug, runs: store.suggestRuns(project.slug) }];
    }

    // The Add Task box's title suggester: five titles from the
    // description, and the title typed when there is one, by a Claude run on
    // this machine (tracker/titleSuggest.mjs). It writes nothing. Only
    // someone who may file a ticket on the project may start one (a reviewer
    // or viewer is 403 `cannot-file` before the body is read), one run per
    // person and titleRunCap in all; past either, 429 `busy`, never queued.
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'tickets' && parts[3] === 'suggest-titles' && method === 'POST') {
      const project = requireProject(parts[1], me);
      requireCanFile(me, project.slug);
      const body = await readJson(req);
      checkBody(body, me, SUGGEST_FIELDS);
      for (const key of SUGGEST_FIELDS) {
        if (body[key] != null && typeof body[key] !== 'string') throw new HttpError(400, 'bad-field', `${key} must be text.`);
      }
      if (!body.description?.trim()) throw new HttpError(400, 'no-description', 'Write a description first: the titles are suggested from it.');
      return [200, { titles: await runTitles(me, { description: body.description, title: body.title ?? null }) }];
    }

    // The star beside a ticket's title: three alternative titles
    // from its title and description, none equal to the title it has. It
    // writes nothing (the rename is the existing PATCH), needs ticket.edit
    // on the ticket's project (403 `cannot-edit` before any run starts), and
    // shares the Add Task box's limits: one run per person, titleRunCap in all.
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'suggest-titles' && method === 'POST') {
      const ticket = requireTicket(parts[1], me);
      requireCanChange(me, ticket.project, ticket.id);
      const description = String(ticket.description ?? '').trim() ? ticket.description : ticket.name;
      return [200, { titles: await runTitles(me, { description, title: ticket.name, count: ALTERNATIVE_COUNT, current: ticket.name }) }];
    }

    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'tickets') {
      const project = requireProject(parts[1], me);
      if (method === 'GET') {
        const status = url.searchParams.get('status');
        const tickets = store.listTickets(project.slug, {
          status: status == null || status === '' ? undefined : status,
          open: flag(url.searchParams.get('open')),
        });
        return [200, { project: project.slug, tickets }];
      }
      if (method === 'POST') {
        const body = await readJson(req);
        checkBody(body, me, [...FILE_FIELDS, 'suggestion']);
        requireCanFile(me, project.slug);
        // The Suggest Next Tasks run a ticket is filed from may be another
        // project's (the project check moved it), so the caller must be able
        // to see that one too. A run that is not kept is left to the store.
        const from = store.suggestRunProject(body.suggestion?.run);
        if (from != null) requireProject(from, me);
        // Who started it, read from who filed it when the filing does not
        // say (lib/ticketClass.js filedClass), so a new ticket never arrives
        // blank: a loop as an agent session, the operator as operator, any
        // other person as a client with type Fix.
        const fields = pick(body, FILE_FIELDS);
        const isOperator = project.operator === me.id;
        // Only the operator and a loop choose a new ticket's status. Anyone
        // else's lands in Requested whatever it names, so no text reaches
        // the build lane without passing intake and the operator's "go".
        if ((me.kind === 'human' && !isOperator) || store.delegateOf(me.id)) fields.status = 'requested';
        const ticket = store.fileTicket({
          ...fields,
          ...filedClass({ actorKind: me.kind, isOperator, given: fields }),
          project: project.slug, actor: me.id, suggestion: body.suggestion ?? null,
        });
        return [201, ticket, { ticket, changed: ['status'] }];
      }
    }

    if (parts.length === 2 && parts[0] === 'tickets') {
      if (method === 'GET') {
        const ticket = requireTicket(parts[1], me);
        return [200, { ...ticket, comments: store.listComments(ticket.id) }];
      }
      if (method === 'PATCH') {
        const body = await readJson(req);
        checkBody(body, me, [...CHANGE_FIELDS, 'ifStatus', 'ifVersion']);
        const ticket = requireTicket(parts[1], me);
        // Editing needs ticket.edit and the project (a member, or an admin);
        // a loop always may. Checked before anything else is read from the
        // body, so a refused edit changes nothing and bumps no version.
        requireCanChange(me, ticket.project, ticket.id);
        requireCanMove(me, ticket, body.status);
        // The contract's hand-off signal: a ticket is assigned to its
        // project's operator or to nobody. A person's change is held to it
        // here; a loop's goes through the door, which already keeps it.
        if (me.kind === 'human' && body.assignee != null) {
          const operator = store.getProject(ticket.project)?.operator ?? null;
          if (body.assignee !== operator) {
            throw new HttpError(400, 'bad-assignee', `a ticket is assigned to its project's operator${operator == null ? '' : ` (actor ${operator})`} or to nobody, not to actor ${body.assignee}.`);
          }
        }
        const r = store.changeTicket(ticket.id, {
          ...pick(body, [...CHANGE_FIELDS, 'ifStatus', 'ifVersion']),
          actor: me.id,
        });
        if (!r.ok) {
          throw new HttpError(409, 'moved', `ticket ${r.ticket} has moved: it is "${r.status}" at version ${r.version}.`,
            { ticket: r.ticket, status: r.status, version: r.version });
        }
        return [200, { ticket: r.ticket, changed: r.changed }, { ticket: r.ticket, changed: r.changed }];
      }
      // Delete a ticket nobody has started; the store refuses any other.
      // The log line names the ticket and the actor, the deletion's record.
      if (method === 'DELETE') {
        const { id } = requireTicket(parts[1], me);
        if (!store.canDeleteTickets(me.id)) {
          const role = store.roleOf(me.id);
          throw new HttpError(403, 'cannot-delete',
            `your role (${role}) does not allow deleting tickets, so ${id} was left as it was; an admin or editor can delete it.`,
            { ticket: id, role });
        }
        let gone;
        try {
          gone = store.deleteTicket(id, { actor: me.id });
        } catch (err) {
          if (err instanceof StoreError && err.code === 'not-deletable') {
            throw new HttpError(409, 'not-deletable', err.message, { ticket: id, status: err.status });
          }
          throw err;
        }
        log(`deleted ticket ${gone.id} (was "${gone.status}") actor=${me.id}`);
        return [200, { deleted: gone.id, status: gone.status }];
      }
    }

    // A ticket's files (docs/TRACKER_MVP.md, "Attachments"): the list, one
    // upload (the raw file as the body), and one download, always saved.
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'attachments') {
      if (method === 'GET') {
        const ticket = requireTicket(parts[1], me);
        return [200, { ticket: ticket.id, attachments: store.listAttachments(ticket.id) }];
      }
      if (method === 'POST') {
        if (!isUpload(req, url.pathname)) {
          throw new HttpError(415, 'file-only', 'an attachment is sent as the file itself (content-type: application/octet-stream); nothing was saved.');
        }
        let name;
        try {
          name = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
        } catch {
          throw new HttpError(400, 'bad-name', "the file's name (x-file-name) is not validly encoded; nothing was saved.");
        }
        if (!name.trim()) throw new HttpError(400, 'bad-name', "say the file's name in x-file-name; nothing was saved.");
        const bytes = await readFile(req);
        const ticket = requireTicket(parts[1], me);
        requireCanChange(me, ticket.project, ticket.id);
        const made = store.addAttachment({ ticket: ticket.id, name, type: req.headers['x-file-type'], bytes, actor: me.id });
        log(`attached ${made.name} (${made.size} bytes) to ${ticket.id} actor=${me.id}`);
        return [201, made];
      }
    }
    // Rename one file (its name only, the upload's name rules) or remove it
    // (the Docs page). Each writes an `attachment` event naming the
    // caller, and the store reads it back before answering.
    if (parts.length === 4 && parts[0] === 'tickets' && parts[2] === 'attachments' && (method === 'PATCH' || method === 'DELETE')) {
      const body = method === 'PATCH' ? await readJson(req) : null;
      if (body) {
        checkBody(body, me, ['name']);
        if (typeof body.name !== 'string' || !body.name.trim()) {
          throw new HttpError(400, 'bad-name', "say the file's new name; nothing was changed.");
        }
      }
      const ticket = requireTicket(parts[1], me);
      requireCanChange(me, ticket.project, ticket.id);
      if (!/^[0-9]+$/.test(parts[3])) throw new HttpError(404, 'unknown-attachment', `ticket ${ticket.id} has no attachment ${parts[3]}.`);
      const id = Number(parts[3]);
      if (body) {
        const renamed = store.renameAttachment({ ticket: ticket.id, id, name: body.name, actor: me.id });
        if (renamed.changed) log(`renamed attachment ${id} on ${ticket.id} to ${renamed.name} actor=${me.id}`);
        return [200, renamed];
      }
      const gone = store.removeAttachment({ ticket: ticket.id, id, actor: me.id });
      log(`removed attachment ${id} (${gone.name}) from ${ticket.id} actor=${me.id}`);
      return [200, { removed: gone.id, ticket: ticket.id, name: gone.name }];
    }
    if (parts.length === 4 && parts[0] === 'tickets' && parts[2] === 'attachments' && method === 'GET') {
      const ticket = requireTicket(parts[1], me);
      const file = /^[0-9]+$/.test(parts[3]) ? store.getAttachment(ticket.id, Number(parts[3])) : null;
      if (!file) throw new HttpError(404, 'unknown-attachment', `ticket ${ticket.id} has no attachment ${parts[3]}.`);
      return [200, null, null, {
        'content-type': file.type,
        'content-length': file.bytes.length,
        'content-disposition': downloadDisposition(file.name),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, no-cache',
        body: file.bytes,
      }];
    }

    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'comments' && method === 'POST') {
      const body = await readJson(req);
      checkBody(body, me, ['body', 'parent']);
      const ticket = requireTicket(parts[1], me);
      requireCanChange(me, ticket.project, ticket.id);
      if (body.parent != null && !Number.isInteger(body.parent)) {
        throw new HttpError(400, 'bad-parent', `parent must be a comment id, not "${body.parent}".`);
      }
      const posted = store.postComment({ ticket: ticket.id, author: me.id, body: body.body, parent: body.parent ?? null });
      // The notifier hears the comment too: an ALARM: post on a Team chat ticket is texted (Dane's choice D on the bus ticket).
      return [201, posted, { ticket: null, changed: [], comment: posted, on: ticket }];
    }

    // Dane's page: opening a ticket marks its comments seen, for the caller
    // only (the bus count in the header). Read back by the store. Open to
    // anyone who can see the ticket, a viewer or reviewer too, on purpose:
    // it records only the caller's own reading, not a change to the
    // project, so it makes no edit-permission check.
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'seen' && method === 'POST') {
      const ticket = requireTicket(parts[1], me);
      return [200, store.markSeen({ actor: me.id, ticket: ticket.id })];
    }

    // Dane's page: copy a ticket into another project, filed under the
    // caller. The original is left exactly as it was.
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'clone' && method === 'POST') {
      const body = await readJson(req);
      checkBody(body, me, ['project']);
      const ticket = requireTicket(parts[1], me);
      if (typeof body.project !== 'string' || !body.project) {
        throw new HttpError(400, 'bad-field', 'project must name the project to copy into.');
      }
      // A copy goes only into a project the caller may see (else 404), and
      // only one whose tickets they may change (else 403 cannot-edit).
      const into = requireProject(body.project, me);
      requireCanChange(me, into.slug);
      const copy = store.cloneTicket(ticket.id, { project: body.project, actor: me.id });
      return [201, copy, { ticket: copy, changed: ['status'] }];
    }

    // The door's `move`: take a ticket, with every comment, file and event on
    // it, into another project under that project's next id. The caller must
    // be able to change tickets in both projects; the old id keeps finding it.
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'move' && method === 'POST') {
      const body = await readJson(req);
      checkBody(body, me, ['project']);
      const ticket = requireTicket(parts[1], me);
      if (typeof body.project !== 'string' || !body.project) {
        throw new HttpError(400, 'bad-field', 'project must name the project to move into.');
      }
      requireProject(body.project, me);
      let moved;
      try {
        moved = store.moveTicket(ticket.id, { project: body.project, actor: me.id });
      } catch (err) {
        if (err instanceof StoreError && MOVE_REFUSALS[err.code]) throw new HttpError(MOVE_REFUSALS[err.code], err.code, err.message);
        throw err;
      }
      log(`moved ${moved.from} to ${moved.ticket.id} actor=${me.id}`);
      return [200, { ...moved, comments: store.listComments(moved.ticket.id).length }];
    }

    // Dane's page: one ticket with each comment's author named and machine
    // comments marked.
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'thread' && method === 'GET') {
      const ticket = requireTicket(parts[1], me);
      const pr = prToCheck(store, ticket);
      const thread = threadOf(store, ticket.id, { pipeline: lanesNow('thread'), prStates: await prStatesOf(pr ? [pr] : []) });
      return [200, { ...thread, canEdit: store.canChangeTickets(me.id, ticket.project), attachments: store.listAttachments(thread.id), mergePhrase, closePhrase, goPhrase, choices: { priorities: PRIORITIES, statuses: PERSON_STATUSES, ...CLASS_CHOICES } }];
    }

    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'events' && method === 'GET') {
      const ticket = requireTicket(parts[1], me);
      // A delegate's event also names the person it acts for; every other event is as it was.
      const events = store.listEvents(ticket.id).map((e) => {
        const d = store.delegateOf(e.actor);
        return d ? { ...e, actsFor: { id: d.actsFor, name: store.getActor(d.actsFor)?.name ?? `actor ${d.actsFor}` } } : e;
      });
      return [200, { ticket: ticket.id, events }];
    }

    throw new HttpError(404, 'no-such-call', `no call ${method} ${url.pathname}.`);
  }

  /**
   * The calls made with no token: an emailed link's (the link is the
   * proof), signing in and out, and "Forgot password?". Each takes only a
   * JSON body, so a form on another site cannot make one. Answers
   * `[status, body, headers, after]`, or null for an address that is not
   * one of them; `after` runs once the answer has gone back.
   */
  async function accountRoute(req, url, isPublic) {
    if (req.method !== 'POST') return null;
    if (!['/account/link', '/account/set-password', '/account/forgot', '/signin', '/signout'].includes(url.pathname)) return null;
    if (!saysJson(req)) throw new HttpError(415, 'json-only', 'this call takes a JSON body (content-type: application/json).');
    const door = isPublic ? 'public' : 'home';
    if (url.pathname === '/signin') {
      const body = await readJson(req);
      onlyFields(body, ['email', 'password']);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!email || typeof body.password !== 'string' || !body.password) {
        throw new HttpError(400, 'missing', 'type your email and your password.');
      }
      if (failures.locked(door, email)) {
        log(`sign-in refused: that email is locked for 15 minutes after 5 failures (${door} door)`);
        throw new HttpError(429, 'locked', 'Too many tries for that email. Wait 15 minutes, then try again.');
      }
      if (failures.doorLocked(door)) {
        if (!refusalLogged.door.has(door)) {
          refusalLogged.door.add(door);
          log(`sign-in refused: the ${door} door is locked for 15 minutes after ${MAX_DOOR_FAILURES} failures across all emails`);
        }
        throw new HttpError(429, 'door-locked', 'Too many failed sign-ins here. Wait 15 minutes, then try again.');
      }
      if (checking[door] >= MAX_SIGNIN_CHECKS) {
        if (!refusalLogged.busy.has(door)) {
          refusalLogged.busy.add(door);
          log(`sign-in refused: ${MAX_SIGNIN_CHECKS} sign-in checks already running at the ${door} door`);
        }
        throw new HttpError(429, 'busy', 'The tracker is busy signing people in. Wait a moment, then try again.');
      }
      checking[door] += 1;
      // Counted against both limits until it is answered, so guesses sent
      // at once cannot all slip past the lock checks above.
      const release = failures.reserve(door, email);
      let person;
      try {
        person = await store.checkPasswordAsync({ email, password: body.password });
      } finally {
        release();
        checking[door] -= 1;
        if (checking[door] === 0) refusalLogged.busy.delete(door);
      }
      if (!person) {
        if (failures.failed(door, email)) log(`sign-in failed 5 times for one email in 15 minutes; it is locked for 15 minutes at the ${door} door`);
        if (failures.failedAtDoor(door)) {
          refusalLogged.door.delete(door);
          log(`sign-in failed ${MAX_DOOR_FAILURES} times across all emails in 15 minutes; the ${door} door is locked for 15 minutes`);
        }
        throw new HttpError(401, 'no-match', NO_MATCH);
      }
      failures.cleared(email);
      const session = store.startSession(person.id);
      log(`signed in actor=${person.id}`);
      return [200, person, { 'set-cookie': `${SESSION_COOKIE}=${session.token}; ${cookieFlags(isPublic)}; Max-Age=${SESSION_MAX_AGE}` }];
    }
    if (url.pathname === '/signout') {
      await readJson(req);
      const ended = store.endSession(sessionToken(req));
      return [200, { signedOut: ended }, { 'set-cookie': `${SESSION_COOKIE}=; ${cookieFlags(isPublic)}; Max-Age=0` }];
    }
    if (url.pathname === '/account/forgot') {
      const body = await readJson(req);
      onlyFields(body, ['email']);
      if (typeof body.email !== 'string' || !body.email.trim()) throw new HttpError(400, 'missing', 'type your email.');
      // Sent with an outside site's own token, the link opens on that
      // site's page (docs/OUTSIDE_SITE_API.md); with any other token, or
      // none, on the tracker's. The answer is the same either way.
      const caller = req.headers.authorization == null ? null : store.actorForToken(bearerToken(req));
      const siteUrl = caller ? store.siteUrlOf(caller.id) : null;
      // The email goes out after the answer, so the answer is the same,
      // and as quick, whether or not the email has an account.
      const email = body.email.trim().toLowerCase();
      const after = async () => {
        const person = store.actorForEmail(email);
        const refused = resets.take(door, email, Boolean(person));
        if (refused) {
          log(`reset NOT sent to actor ${person.id}: ${refused} (${door} door)`);
          return;
        }
        const { line } = await sendResetLink({
          store, email: body.email, send: accountMail?.send ?? null,
          trackerUrl: accountMail?.pageUrl ?? null, siteUrl, projectName: accountMail?.projectName ?? 'tracker',
        });
        log(line);
      };
      return [200, { sent: 'If that email has an account, a link to set a new password is on its way. It works for 1 hour.' }, {}, after];
    }
    if (url.pathname === '/account/link') {
      const body = await readJson(req);
      onlyFields(body, ['link']);
      return [200, store.linkInfo(body.link)];
    }
    if (url.pathname === '/account/set-password') {
      const body = await readJson(req);
      onlyFields(body, ['link', 'password', 'name']);
      const { purpose, actor } = store.useLink({ token: body.link, password: body.password, name: body.name });
      log(`password set through a ${purpose} link actor=${actor.id}`);
      // The link proved the email is theirs, so its failed sign-ins are forgiven.
      const email = store.emailOf(actor.id);
      failures.cleared(email);
      return [200, { purpose, name: actor.name, email }];
    }
    return null;
  }

  const handle = async function handle(req, res) {
    // The address is read inside the error handling below: one that cannot
    // be read (`//[`) used to throw before it, and the rejection stopped
    // the whole tracker. Until it is read, the log names the raw address.
    let url = null;
    const path = () => url?.pathname ?? pathOnly(req.url);
    let me = null;
    let status;
    let wrote = null;
    // The page and its redirects answer through the public address too
    // (Dane's choice of 2026-11-09): the team opens the whole page
    // from the internet, behind the same sign-in. Every address in it is
    // root-relative and the cookie names no Domain, so it also works under
    // another https name that forwards here. What stays stricter there:
    // the Secure cookie, Strict-Transport-Security and the per-door locks.
    const isPublic = viaPublicAddress(req, publicHost);
    if (isPublic) res.setHeader('strict-transport-security', HSTS);
    const asPage = req.method === 'GET' || req.method === 'HEAD';
    // A read that succeeded (or redirected) leaves no line: they were about
    // 99 of every 100 lines in the log, and nobody read them. Writes,
    // refusals and errors are still logged.
    const logRequest = (line) => { if (!asPage || status >= 400) log(line); };
    try {
      url = readAddress(req.url);
      const onward = asPage ? pageRedirect(url.pathname, req.headers.accept) : null;
      if (onward) {
        status = 302;
        res.writeHead(status, { location: onward + url.search, 'cache-control': 'no-store', vary: 'accept', 'content-length': 0 });
        res.end();
        logRequest(`${req.method} ${url.pathname} ${status} -> ${onward}`);
        return;
      }
      const page = asPage ? pageFile(url.pathname, req.headers.accept) : null;
      if (page) {
        status = 200;
        sendPage(res, page);
        logRequest(`${req.method} ${url.pathname} ${status} page`);
        return;
      }
      const account = await accountRoute(req, url, isPublic);
      if (account) {
        const [code, body, headers, after] = account;
        status = code;
        send(res, status, body, headers);
        logRequest(`${req.method} ${url.pathname} ${status} actor=-`);
        if (after) await after().catch((err) => log(`error after ${req.method} ${url.pathname}: ${err?.message ?? err}`));
        return;
      }
      // A bearer token when one is sent (every loop); otherwise a person's
      // session cookie, which never stands for a machine.
      const viaCookie = req.headers.authorization == null;
      me = viaCookie ? store.actorForSession(sessionToken(req)) : store.actorForToken(bearerToken(req));
      if (me && viaCookie && me.kind !== 'human') me = null;
      if (!me) throw new HttpError(401, 'unauthorized', 'sign in, or send a valid token.');
      // An outside site's token is made for one call, the Forgot Password
      // one, which accountRoute answered above. Every other call with it is
      // refused before anything is read or written, so a token leaked from
      // the site's server cannot act as a loop (docs/OUTSIDE_SITE_API.md).
      if (!viaCookie && store.siteUrlOf(me.id) != null) {
        throw new HttpError(403, 'site-only', "a site's token may only ask for a password-reset email (POST /account/forgot); nothing was read or written.");
      }
      // A delegate's token (a machine that acts for one person) may make only
      // the calls on its allowed list; any other is refused before anything
      // is read or written. An allow list: a call nobody named is refused.
      if (!viaCookie) {
        const delegate = store.delegateOf(me.id);
        if (delegate) {
          const action = delegateActionOf(req.method, url.pathname);
          if (!action || !delegate.allowed.includes(action)) {
            throw new HttpError(403, 'delegate-not-allowed', `this sign-in acts for a person and may not ${action ? `"${action}"` : 'make this call'} (${req.method} ${pathOnly(url.pathname)}); nothing was read or written.`, { action: action ?? null });
          }
        }
      }
      if (viaCookie && req.method !== 'GET' && req.method !== 'HEAD' && !saysJson(req) && !isUpload(req, url.pathname)) {
        throw new HttpError(415, 'json-only', 'a write from the page must say content-type: application/json; nothing was written.');
      }
      const [code, body, write, file] = await route(req, me, url);
      status = code;
      if (file?.stream) {
        pipeFilm(res, code, file);
      } else if (file) {
        const { body: bytes, ...headers } = file;
        res.writeHead(code, headers);
        res.end(bytes);
      } else {
        send(res, code, body);
      }
      wrote = write ?? null;
    } catch (err) {
      if (err instanceof HttpError && browserAsksForPage(req, err)) {
        // A person's browser opened an address that has no page and no call
        // (an old bookmark, a typo) or a data address while signed out: the
        // front page shows the sign-in screen or the home page, never the
        // loops' JSON error. Temporary and never cached, as for pageRedirect.
        status = 302;
        res.writeHead(status, { location: '/', 'cache-control': 'no-store', vary: 'accept', 'content-length': 0 });
        res.end();
      } else if (err instanceof HttpError) {
        status = err.status;
        send(res, status, { error: err.code, message: err.message, ...err.extra });
      } else if (err instanceof StoreError) {
        status = NOT_FOUND_CODES.has(err.code) ? 404 : 400;
        send(res, status, { error: err.code, message: err.message });
      } else {
        status = 500;
        send(res, status, { error: 'internal', message: 'the tracker failed; nothing was confirmed written.' });
        log(`error ${req.method} ${path()}: ${err?.message ?? err}`);
      }
    }
    logRequest(`${req.method} ${path()} ${status} actor=${me ? me.id : '-'}`);
    if (wrote && waker) waker.afterWrite(wrote, { actor: me });
    if (wrote && notifier) await notifier.afterWrite(wrote.ticket, wrote.changed, wrote.comment ? { comment: wrote.comment, on: wrote.on } : {});
  };
  // Startup starts its timer (startServer); a test's handler runs no check on its own.
  handle.hangups = hangups;
  return handle;
}

/**
 * Which delegate action a call is, or null when it is none of them:
 * `read` (the calls an outside site reads with), `file` (a request into a
 * project), `comment` or `setup` (a project's setup: read, save, start). Anything not named here is not an action a delegate
 * can be allowed.
 */
function delegateActionOf(method, pathname) {
  let parts;
  try {
    parts = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts[0] === 'setup') {
    if (method === 'GET' && parts.length <= 2) return 'setup';
    if (method === 'PUT' && parts.length === 2) return 'setup';
    if (method === 'POST' && parts.length === 3 && parts[2] === 'start') return 'setup';
    return null;
  }
  if (method === 'GET') {
    if (parts.length === 1 && (parts[0] === 'me' || parts[0] === 'projects')) return 'read';
    if (parts.length === 3 && parts[0] === 'projects' && (parts[2] === 'tickets' || parts[2] === 'board')) return 'read';
    if (parts.length === 2 && parts[0] === 'tickets') return 'read';
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'thread') return 'read';
    return null;
  }
  if (method === 'POST') {
    if (parts.length === 3 && parts[0] === 'projects' && parts[2] === 'tickets') return 'file';
    if (parts.length === 3 && parts[0] === 'tickets' && parts[2] === 'comments') return 'comment';
  }
  return null;
}

/**
 * The request's address, read against a placeholder origin. One that cannot
 * be read is the asker's mistake: a 400 in the shape every other 400 has.
 */
function readAddress(raw) {
  try {
    return new URL(raw, 'http://tracker.invalid');
  } catch {
    throw new HttpError(400, 'bad-address', 'the address could not be read; nothing was done.');
  }
}

/** The raw address without its query, for a log line: a query can carry a sign-in link's token. */
function pathOnly(raw) {
  return String(raw ?? '').split('?')[0];
}

/**
 * The handler as the server calls it: a rejection from it is logged and
 * answered, never left to stop the process. A 500 goes out only when
 * nothing has been sent yet; a reply already started is cut off instead,
 * so a half-written answer is never passed off as a whole one.
 */
export function keepServing(handle, log = () => {}) {
  return (req, res) => {
    Promise.resolve()
      .then(() => handle(req, res))
      .catch((err) => {
        log(`error ${req.method} ${pathOnly(req.url)} (outside the request's own error handling): ${err?.message ?? err}`);
        try {
          if (!res.headersSent) send(res, 500, { error: 'internal', message: 'the tracker failed; nothing was confirmed written.' });
          else if (!res.writableEnded) res.destroy();
        } catch (again) {
          log(`error answering ${req.method} ${pathOnly(req.url)}: ${again?.message ?? again}`);
        }
      });
  };
}

/**
 * The commit the checkout in `cwd` is on and the time this server started,
 * `{ commit, startedAt }`, read once at start. Where git cannot say (no git,
 * not a checkout) the commit is null, never a guess, and one line says so.
 */
export function readRunningCommit({ cwd, log = () => {}, now = Date.now, run = execFileSync } = {}) {
  const startedAt = new Date(now()).toISOString();
  try {
    const commit = String(run('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`git answered "${commit.slice(0, 60)}"`);
    return { commit, startedAt };
  } catch (err) {
    log(`running commit: could not be read in ${cwd} (${err.message}); GET /running answers commit null.`);
    return { commit: null, startedAt };
  }
}

/** Start a server on `port` (0 = any free port) against an open store. Resolves to the http.Server. */
export function startServer({ films, store, port, host = '127.0.0.1', log, notifier, defaultProject, mergePhrase, closePhrase, goPhrase, accountMail, setup, now, publicUrl, pipeline, docsDir, commandsRoot, readPrState, readMainRuns, readCodeSize, readSqlFile, ownProject, newestRelease, waker, healthSources, suggest, claudeCommand, suggestTimeoutMs, claudeToken, projectCheck, projectCheckTimeoutMs, titleRunCap, topFive, localModel, accountSwitch, aiAccounts, running, hangupsOn = false, runningFrom = REPO_ROOT }) {
  // The server's own start passes `running`, read before Doppler is asked; this read is the fallback for tests and tools.
  const loaded = running ?? readRunningCommit({ cwd: runningFrom, log, now });
  const handle = createHandler(store, { films, running: loaded, log, notifier, defaultProject, mergePhrase, closePhrase, goPhrase, accountMail, setup, now, publicUrl, pipeline, docsDir, commandsRoot, readPrState, readMainRuns, readCodeSize, readSqlFile, ownProject, newestRelease, waker, healthSources, suggest, claudeCommand, suggestTimeoutMs, claudeToken, projectCheck, projectCheckTimeoutMs, titleRunCap, topFive, localModel, accountSwitch, aiAccounts });
  if (hangupsOn) handle.hangups.start();
  const server = createServer(keepServing(handle, log));
  // A film made by a run that outlived an earlier server still gets its end in this server's log.
  if (films) { const watching = watchFilms(films.dir, { log, now }); server.once('close', () => watching.stop()); }
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

/** The settings a server run needs, read from the environment; a missing one is an error. */
export function settingsFromEnv(env = process.env) {
  const missing = ['TRACKER_DB', 'TRACKER_PORT'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`set ${missing.join(' and ')} to run the tracker server.`);
  const port = Number(env.TRACKER_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`TRACKER_PORT must be a port number, not "${env.TRACKER_PORT}".`);
  }
  const host = env.TRACKER_HOST || '127.0.0.1';
  return { db: env.TRACKER_DB, port, host };
}

/**
 * The tracker's address as Dane opens it, for the link in an email: the
 * project config's trackerUrl, or else this machine by name on the
 * configured port (a server listening on every address is reached by the
 * machine's name, not 0.0.0.0).
 */
export function pageUrlOf({ trackerUrl, host, port }) {
  if (trackerUrl) return trackerUrl;
  const name = host === '0.0.0.0' || host === '::' ? hostname() : host;
  return `http://${name}:${port}`;
}

/**
 * The tracker's address everyone opens, for an emailed reset link: the
 * project config FILE's trackerUrl, never Doppler's same-machine TRACKER_URL
 * override (127.0.0.1 on the Mini), which would not open from anyone else's
 * computer; or else this machine by name.
 */
function sharedPageUrl({ host, port }) {
  let trackerUrl = null;
  try { trackerUrl = loadProjectConfig({ env: { ...process.env, TRACKER_URL: '' } }).trackerUrl; } catch { /* by name below */ }
  return pageUrlOf({ trackerUrl, host, port });
}

/**
 * The address an invite or reset email links to: the page's https
 * name for people outside the home network (`trackerPageUrl`) when the
 * project config sets one, else the shared address (`sharedPageUrl`).
 */
export function outsidePageUrl({ trackerPageUrl = null, shared }) {
  return trackerPageUrl || shared;
}

function accountPageUrl({ host, port }) {
  let trackerPageUrl = null;
  try { trackerPageUrl = loadProjectConfig({ env: process.env }).trackerPageUrl; } catch { /* the shared address below */ }
  return outsidePageUrl({ trackerPageUrl, shared: sharedPageUrl({ host, port }) });
}

/** The reset email's sender: Resend with the key alone (it goes to the person who asked, not to TRACKER_NOTIFY_TO). */
function accountMailOf(env, pageUrl) {
  return { send: env[MAIL_KEY] ? resendSender({ apiKey: env[MAIL_KEY], from: env[MAIL_FROM] || DEFAULT_FROM }) : null, pageUrl };
}

/**
 * The hand-over email's settings, and the reset email's as `account`.
 * launchd starts the server without Doppler, so the mail names are read
 * from the project's Doppler config here; any failure leaves the email
 * off, said in the log, and never stops the server.
 */
export async function loadMailSettings({ host, port, log = () => {}, run = promisify(execFile) }) {
  if (process.env[MAIL_KEY]) {
    return { ...mailSettingsFromEnv(process.env, { pageUrl: pageUrlOf({ host, port }) }), account: accountMailOf(process.env, accountPageUrl({ host, port })) };
  }
  let config;
  try {
    config = loadProjectConfig();
  } catch (err) {
    return { send: null, why: `the project config is not usable (${err.message}), so the hand-over email is off.`, account: null };
  }
  const { env, error } = await mailEnvFromDoppler({
    project: config.dopplerProject, config: config.dopplerConfig, run,
  });
  // Doppler could not be read (no network yet, say): `retry` asks the caller to try again.
  if (error) return { send: null, why: `${error}, so the hand-over email is off.`, account: null, retry: true };
  const pageUrl = pageUrlOf({ trackerUrl: config.trackerUrl, host, port });
  const mail = mailSettingsFromEnv(env, { pageUrl });
  return { ...mail, account: accountMailOf(env, accountPageUrl({ host, port })) };
}

/** Where the lanes keep this project's account record, or null when the config cannot say. */
function recordFileOf(config) {
  try { return claudeAccountRecordFile(config); } catch { return null; }
}

/** Where the lanes write `<lane>-paid-pause` when the paid key has no credit, hit its spend limit or was refused, or null when the config cannot say. */
function paidPauseFileOf(config) {
  try { return laneFile(config, 'paid-pause'); } catch { return null; }
}

/** Every project's account record in the shared log folder (`<slug>-claude-accounts`), so Delete can see whose loops use an account. */
function allRecordFilesOf(config) {
  const dir = dirname(claudeAccountRecordFile(config));
  return readdirSync(dir).filter((n) => n.endsWith(`-${CLAUDE_ACCOUNT_RECORD}`)).map((n) => ({ project: n.slice(0, -(CLAUDE_ACCOUNT_RECORD.length + 1)), file: join(dir, n) }));
}

/**
 * The long-lived Claude sign-in for the title and next-task suggestions
 * (CLAUDE_TOKEN_VAR, made by `claude setup-token`): read from the project's
 * Doppler, as the lanes read it, because launchd starts the server without
 * Doppler and the machine's browser sign-in ends on a fixed date. Answers
 * `{ token, line }`: the token or null, and the one log line saying where
 * the suggestions' sign-in comes from (never the value). Any failure leaves
 * them on the machine's own sign-in and never stops the server. `env` is
 * the server's own; a token already in it reaches the runs as it always did.
 */
export async function loadClaudeToken({ env = process.env, loadConfig = loadProjectConfig, run = promisify(execFile) } = {}) {
  const fallback = "they use this machine's own Claude sign-in";
  if (env[CLAUDE_TOKEN_VAR]) return { token: null, line: `title and next-task suggestions: signed in with ${CLAUDE_TOKEN_VAR} from the server's own environment.` };
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    return { token: null, line: `title and next-task suggestions: the project config is not usable (${err.message}), so no ${CLAUDE_TOKEN_VAR} was read; ${fallback}.` };
  }
  const { token, why, unreadable, key, account, note } = await claudeTokenFromDoppler({ project: config.dopplerProject, config: config.dopplerConfig, run, recordFile: recordFileOf(config) });
  const lead = note ? `${note}; ` : '';
  // `retry`: Doppler could not be read (no network yet, say), so it is worth asking again.
  if (!token) return { token: null, line: `title and next-task suggestions: ${lead}${why}; ${fallback}.`, retry: Boolean(unreadable), unreadable: Boolean(unreadable) };
  const which = account ? `${key} (account ${account})` : key;
  return { token, line: `title and next-task suggestions: ${lead}signed in with the long-lived ${which} from Doppler ${config.dopplerProject}/${config.dopplerConfig} (the value is not shown).` };
}

/**
 * What the "Set up a project" calls read: the settings file in the folder
 * this server runs from (it must be the tracker home's, the one that sets
 * trackerPort), that folder, and the database it opened. The answers file's
 * default checkout folder sits beside `homeRoot`, the tracker home's folder,
 * which is this one. Null, with why, when the settings file does not do.
 */
export function setupSettingsOf({ db, folder = fileURLToPath(new URL('..', import.meta.url)) }) {
  const root = folder.replace(/\/+$/, '');
  const file = findConfigFile(root);
  if (!file) return { setup: null, why: `no settings file in ${root}` };
  let homeConfig;
  try { homeConfig = loadProjectConfig({ file, env: {} }); } catch (err) {
    return { setup: null, why: err.message };
  }
  if (homeConfig.trackerPort == null) return { setup: null, why: `${file} does not set "trackerPort", so it is not the tracker home's` };
  return { setup: { homeConfig, homeRoot: root, folder: root, trackerDb: db }, why: null };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
    // The very first thing: the modules are loaded, so the commit on disk now is the code this process runs. Doppler and the sign-in check below take seconds, and a pull landing in them must not change the answer.
    const running = readRunningCommit({ cwd: REPO_ROOT, log });
    const { db, port, host } = settingsFromEnv();
    const store = openStore(db);
    // How Doppler is reached: the lanes' scoped token when there is one, so a
    // server started at boot with nobody logged in still reads its keys.
    const doppler = dopplerAccess();
    log(doppler.line);
    const mail = await loadMailSettings({ host, port, log, run: doppler.run });
    log(handOverEmailLine(mail, store.listProjects()));
    // The text's link opens on his phone, off the home network: the public page address the account emails use, never this machine's own 127.0.0.1 or its .local name.
    const sharedUrl = sharedPageUrl({ host, port });
    const textPageUrl = accountPageUrl({ host, port });
    // Every text passes the phone-page-only check inside this sender.
    const text = textSettings({ run: promisify(execFile), pageUrl: textPageUrl, log });
    log(text.sendText
      ? `hand-over text: on, through Messages on this Mac, to each project's alert phone, linking to ${textPageUrl}; an ALARM: post on a Team chat ticket is texted the same way.`
      : `hand-over text: off, and so is the bus alarm text. ${text.why}`);
    // Made when the email may yet come on (mail.retry), so the keys can reach it late.
    const notifier = mail.send || text.sendText || mail.retry
      ? createNotifier({ store, send: mail.send, to: mail.to, pageUrl: mail.pageUrl ?? sharedUrl, sendText: text.sendText, textPageUrl, log })
      : null;
    log(mail.account?.send ? `reset email: on, through Resend, linking to ${mail.account.pageUrl}.` : `reset email: off. ${MAIL_KEY} could not be read, so "Forgot password?" sends nothing.`);
    let defaultProject = null;
    let mergePhrase = null;
    let publicUrl = null;
    let pipeline = null;
    let ownProject = null;
    let healthSources = null;
    try {
      const config = loadProjectConfig();
      defaultProject = config.projectSlug;
      // The tracker's home project is the one it runs from: the one whose
      // lanes always run main, and no release is named for.
      ownProject = config.projectSlug;
      mergePhrase = config.mergePhrases[0] ?? null;
      publicUrl = config.trackerPublicUrl;
      // The Pipeline Status pod reads this project's loop logs, named as the installer names them.
      // `slug` is the tracker project; `lane` names the files (laneName, else the slug).
      pipeline = { logDir: config.logDir, slug: config.projectSlug, lane: config.laneName ?? config.projectSlug };
      // Overall Health shows every project whose lanes run on this machine.
      const home = { ...pipeline, launchdPrefix: config.launchdPrefix, projectLanes: config.projectLanes ?? [] };
      healthSources = () => laneProjectsOf(home);
    } catch (err) {
      log(`the New request form starts on the first project, the ticket page has no Merge button and no release can be named: the project config is not usable (${err.message}).`);
    }
    // Always an object, so keys read after the start can fill it in.
    const accountMail = { send: null, pageUrl: null, ...mail.account, projectName: store.getProject(defaultProject)?.name ?? 'tracker' };
    const { setup, why: noSetup } = setupSettingsOf({ db: resolve(db) });
    log(setup ? `set up a project: on, reading ${setup.homeConfig.logDir}/onboard.` : `set up a project: off. ${noSetup}.`);
    // A ticket handed to a lane wakes it at once; the timers stay as the fallback.
    const waker = ownProject ? createLaneWaker({ project: ownProject, log }) : null;
    log(waker ? `wake lanes: on, for ${ownProject}'s tickets; a ticket handed to a lane starts its next pass, the timers stay as the fallback.` : 'wake lanes: off, because the project config is not usable; the lanes wake on their timers alone.');
    log(publicUrl ? `public address: ${publicUrl} serves the page and the API, with a Secure cookie.` : 'public address: none set (trackerPublicUrl).');
    // The bell, Waiting on You and the Merge button check each pull request on GitHub.
    // The Add Task box's title suggester and the next-task suggestions run this claude.
    const claudeCommand = claudeCommandOf();
    log(`title and next-task suggestions: through "${claudeCommand}" on this machine${process.env[CLAUDE_COMMAND_VAR] ? ` (${CLAUDE_COMMAND_VAR})` : `; set ${CLAUDE_COMMAND_VAR} to name another`}.`);
    // Read again every few minutes, so the account switch in Doppler reaches the suggestions with no restart.
    const claudeSignIn = createClaudeSignIn({ load: () => loadClaudeToken({ run: doppler.run }), log });
    const firstSignIn = await claudeSignIn.refresh();
    setInterval(() => { claudeSignIn.refresh(); }, SIGN_IN_CACHE_MS).unref();
    // Started at boot as a system service, the server can ask Doppler before
    // the network is up. It starts anyway, and asks again in the background
    // for a bounded time, filling the keys in the moment Doppler answers.
    if (mail.retry) {
      retryInBackground({ what: 'email keys from Doppler', log, attempt: async () => {
        const again = await loadMailSettings({ host, port, log, run: doppler.run });
        if (again.retry) return false;
        if (again.send) notifier?.setMail({ send: again.send, to: again.to, pageUrl: again.pageUrl });
        if (again.account) Object.assign(accountMail, again.account);
        log(handOverEmailLine(again, store.listProjects()));
        log(accountMail.send ? `reset email: on, through Resend, linking to ${accountMail.pageUrl}.` : `reset email: off. ${MAIL_KEY} could not be read, so "Forgot password?" sends nothing.`);
        return true;
      } });
    }
    if (firstSignIn.retry) {
      retryInBackground({ what: 'the Claude sign-in from Doppler', log, attempt: async () => !(await claudeSignIn.refresh()).retry });
    }
    // The Top Five Developments of each project's newest weekly report, written by that same claude.
    const localModel = localModelConfig();
    log(localModel ? `local model: titles, next tasks and Top Five ask ${localModel.model} at ${localModel.url} first (limit ${Math.round(localModel.timeoutMs / 1000)} seconds), then Claude.` : `local model: off (${LOCAL_URL_VAR} not set); titles, next tasks and Top Five run Claude.`);
    const topFive = createTopFive({ store, log, local: localModel, claude: () => ({ command: claudeCommand, token: claudeSignIn.token() ?? null }) });
    // The Reporting page's Switch Account control writes through its own Doppler token, never the lanes' read-only one.
    const writeAccess = dopplerWriteAccess();
    log(writeAccess.line);
    let accountSwitch = null;
    try {
      const cfg = loadProjectConfig();
      accountSwitch = createAccountSwitch({ project: cfg.dopplerProject, config: cfg.dopplerConfig, read: doppler.run, write: () => dopplerWriteAccess(), wake: (lane) => runWakeCommand(lane), log, recordFile: recordFileOf(cfg), paidPauseFile: paidPauseFileOf(cfg), recordFiles: () => allRecordFilesOf(cfg) });
    } catch { /* no usable project config: the page shows no account */ }
    const aiAccounts = accountSwitch && createAiAccounts({ accountSwitch, store, command: claudeCommand, log, paidSpend: () => paidApiSpendOf(store, { ownProject, at: Date.now() }), stopPct: () => Number(store.pipelineSettings(ownProject).find((c) => c.key === 'usage.stop-at')?.value) || null });
    // While the paid key is on, a plan account that has come back switches it off again.
    if (aiAccounts) {
      const returnCheck = () => aiAccounts.returnFromPaid().catch((err) => log(`paid API key: the return check failed (${err.message})`));
      setInterval(returnCheck, PAID_RETURN_EVERY_MS).unref();
      // A restart (every pull of main) must not start the 15 minutes again: one check soon after startup.
      setTimeout(returnCheck, PAID_RETURN_FIRST_MS).unref();
    }
    const server = await startServer({ store, port, host, log, topFive, localModel, claudeCommand, projectCheck: true, films: { dir: filmDirOf({ db: resolve(db) }), db: resolve(db) }, accountSwitch, aiAccounts, claudeToken: () => claudeSignIn.token(), hangupsOn: true, notifier, defaultProject, mergePhrase, closePhrase: CLOSE_PHRASE, goPhrase: GO_PHRASE, accountMail, setup, publicUrl, pipeline, readPrState: ghPrState(), readCodeSize: ghLanguages(), readSqlFile: ghFileText(), ownProject, running,
      // The Settings page's Move to Newest reads the release tags from this checkout's remote.
      healthSources,
      readMainRuns: ghMainRuns(),
      newestRelease: newestReleaseReader({ run: promisify(execFile), cwd: REPO_ROOT, remote: releaseRemote() }),
      waker,
      // Next-task suggestions run the same `claude` (TRACKER_CLAUDE, else the one on the PATH).
      suggest: { claudeBin: claudeCommand } });
    // The weekly Dev Progress Reports: written at start and checked every
    // hour, so each Monday's lands that day whether or not anyone opens Docs.
    const writeReports = () => {
      const { written, failed } = writeDueReports(store);
      for (const w of written) log(`wrote the progress report for ${w.project}, week of ${w.week}`);
      for (const f of failed) log(`progress report for ${f.project} not written: ${f.message}`);
    };
    // Then each project's newest report gets its Top Five if it has none: a
    // run that fails is said in the log and tried again at the next check.
    const writeTopFives = () => { topFive.writeMissing().catch((err) => log(`Top Five Developments check failed: ${err.message}`)); };
    writeReports();
    writeTopFives();
    setInterval(() => { writeReports(); writeTopFives(); }, 60 * 60 * 1000).unref();
    // The weekly digest of outliers (tracker/weeklyDigest.mjs): posted on each
    // project's bus the same Mondays, retried every hour until it lands.
    const postDigests = () => {
      const { posted, failed } = postDueDigests(store, { ownProject, reportingUrlOf: () => `${sharedUrl.replace(/\/$/, '')}/reporting` });
      for (const p of posted) log(`posted the weekly digest for ${p.project}, week of ${p.week}`);
      for (const f of failed) log(`weekly digest for ${f.project} not posted: ${f.message}`);
    };
    postDigests();
    setInterval(postDigests, 60 * 60 * 1000).unref();
    // The morning text while production SQL waits (tracker/productionSqlText.mjs): the same hourly check, sent once a morning from 8 AM Mountain.
    if (text.sendText) {
      const toldNoPhone = new Set();
      const morningTexts = () => { sendProductionSqlTexts(store, { sendText: text.sendText, pageUrl: textPageUrl, log, told: toldNoPhone }).catch((err) => log(`production SQL morning text: NOT sent, ${err.message}`)); };
      morningTexts();
      setInterval(morningTexts, 60 * 60 * 1000).unref();
    }
    console.log(`tracker listening on http://${host}:${server.address().port}/`);
  } catch (err) {
    console.error(`tracker server did not start: ${err.message}`);
    process.exit(1);
  }
}
