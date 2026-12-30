/**
 * The pipeline video's timeline (SP-877): the filters it obeys, the day
 * edges, the stage every ticket starts in, the length, the caption, and the
 * list of moves the drawing replays. Pure: it reads a store and answers a
 * plain object, so tests need neither Chrome nor ffmpeg.
 *
 * It follows the Reporting page: the day edges are Reporting's
 * (`mountainMidnight`), "finished" is Reporting's (`recentTasksOf` with range
 * `all` gives every finished task and the moment), and the closing count
 * must equal Reporting's Tasks Completed for the same filters
 * (`reportsOf`, checked by film/check.mjs).
 */
import loopNoticeboards from '../../lib/loopNoticeboards.js';
import { REPORT_TYPES, mountainMidnight, recentTasksOf } from '../pageData-reporting.mjs';
import { addDays, mountainDate } from '../progressReport.mjs';

/** A refusal with a plain sentence: the command prints it and stops. */
export class FilmError extends Error {
  /** `code` is the exit code the command ends with: 2 for a refused choice, 3 for another film being made, 4 for a full disk. */
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest range, the same as GET /reports: two years and the hour a clock change adds. */
export const MAX_RANGE_MS = 731 * DAY_MS + 60 * 60 * 1000;
/** The seconds of history at 7 days or less, and at 90 days or more. */
export const MIN_SECONDS = 60;
export const MAX_SECONDS = 240;
/** The short holds the drawing adds at each end (film.html's HOLD0 and HOLD1). */
export const HOLD_START = 1.5;
export const HOLD_END = 5;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TYPE_WORDS = { feature: 'Features', fix: 'Fixes', operational: 'Operational', documentation: 'Documentation', ux: 'UX', none: 'No Type Yet' };

const DATE_TEXT = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date written YYYY-MM-DD, or null. */
function realDate(text) {
  const m = DATE_TEXT.exec(String(text ?? ''));
  if (!m) return null;
  const at = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return at.toISOString().slice(0, 10) === text ? text : null;
}

/**
 * The filters as the command was given them, checked: `{ project, type,
 * all, from, to }` (project and type null for every one; from and to
 * 'YYYY-MM-DD' Mountain dates, null with `all`). A wrong one throws a
 * FilmError that says what is wrong and what is allowed. `projects` is the
 * store's project list, `now` ms.
 */
export function readFilters({ project = null, type = null, from = null, to = null, all = false }, { projects, now }) {
  if (project != null && !projects.some((p) => p.slug === project)) {
    throw new FilmError(`There is no project "${project}". The projects are: ${projects.map((p) => p.slug).join(', ')}.`);
  }
  const types = REPORT_TYPES.map((t) => t.key);
  if (type != null && !types.includes(type)) {
    throw new FilmError(`There is no type "${type}". The types are: ${types.join(', ')}.`);
  }
  if (all) {
    if (from != null || to != null) throw new FilmError('--all is every task, so it goes without --from and --to.');
    return { project, type, all: true, from: null, to: null };
  }
  if (from == null || to == null) {
    throw new FilmError(`Give the dates as --from YYYY-MM-DD --to YYYY-MM-DD, or --all for every task${from != null ? ' (--to is missing)' : to != null ? ' (--from is missing)' : ''}.`);
  }
  if (!realDate(from)) throw new FilmError(`--from must be a date like 2026-12-01, not "${from}".`);
  if (!realDate(to)) throw new FilmError(`--to must be a date like 2026-12-14, not "${to}".`);
  if (from > to) throw new FilmError(`The start date (${from}) is after the end date (${to}).`);
  if (to > mountainDate(now)) throw new FilmError(`The end date (${to}) has not happened yet; today is ${mountainDate(now)}.`);
  const range = edgesOf({ from, to }, now);
  if (range.to - range.from > MAX_RANGE_MS) {
    throw new FilmError(`The range from ${from} to ${to} is longer than two years (731 days); pick a shorter one.`);
  }
  return { project, type, all: false, from, to };
}

/**
 * A range's edges in ms, Reporting's: Mountain-time midnight at the start
 * of the Start Date to the last moment of the End Date, or now when the End
 * Date is today.
 */
export function edgesOf({ from, to }, now) {
  const end = to >= mountainDate(now) ? now : mountainMidnight(addDays(to, 1)) - 1;
  return { from: mountainMidnight(from), to: end };
}

/** Seconds of history for a range of `days`: 60 up to 7 days, rising evenly to 240 at 90 days or more. */
export function historySeconds(days) {
  if (days <= 7) return MIN_SECONDS;
  if (days >= 90) return MAX_SECONDS;
  return Math.round(MIN_SECONDS + ((days - 7) / (90 - 7)) * (MAX_SECONDS - MIN_SECONDS));
}

/** "Dec 1" or, when the year differs from `yearOf`'s or with `withYear`, "Dec 1, 2026". */
function dateWords(date, withYear) {
  const [y, m, d] = date.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}${withYear ? `, ${y}` : ''}`;
}

/** The dates in words, in Mountain time: "Dec 1 to Dec 14, 2026", or "Dec 20, 2025 to Jan 3, 2026" across a year. */
export function datesInWords(fromDate, toDate) {
  if (fromDate.slice(0, 4) === toDate.slice(0, 4)) return `${dateWords(fromDate, false)} to ${dateWords(toDate, true)}`;
  return `${dateWords(fromDate, true)} to ${dateWords(toDate, true)}`;
}

/** The caption: project, type and dates in words, and a note when the early moves are guessed. */
export function captionOf({ projectName, type, fromMs, toMs, all, approximate }) {
  const dates = datesInWords(mountainDate(fromMs), mountainDate(toMs));
  const parts = [projectName ?? 'All Projects', type == null ? 'All Types' : TYPE_WORDS[type], all ? `All Time (${dates})` : dates];
  return `${parts.join(', ')}${approximate ? ', early moves are approximate' : ''}`;
}

/** The loops' comments that stand in for a move the tracker did not record (before its exact history). */
const COMMENT_MOVES = [
  [/(🔖 )?Loop note:.*🔨/, 'building'], [/(🔖 )?Loop note:.*🔀/, 'in review'], [/(🔖 )?Loop note:.*🔍/, 'in review'],
  [/(🔖 )?Loop note:.*👀/, 'ready to launch'], [/(🔖 )?Loop note:.*🙋/, 'needs your input'],
  [/(PR opened:|Built( —|:| and handed to review| in PR)|Build loop → PR opened)/, 'in review'],
  [/Rework (done|round \d+:? ?(is )?fixed)/, 'in review'],
  [/REVIEW( CLAIM)/, 'in review'], [/REVIEW:? ?.{0,4}sent back to Queued/, 'queued'],
  [/REVIEW:? ?.{0,4}(sent back|SENT BACK)/, 'rework'], [/REVIEW:? ?PASS/, 'ready to launch'],
  [/(Returned|Handed back) to Rework/, 'rework'], [/(Returned to Queued|Handed back|Dane answered|Your answer was read)/, 'queued'],
  [/(Merged: PR|MERGED:|Closed to Live|Closed as)/, 'live'],
];

/**
 * The moves of a ticket imported from ClickUp, before the tracker recorded
 * its own: rebuilt from the loops' comments up to the first recorded move,
 * `[status, ms]` oldest first. Approximate by nature.
 */
function importedMoves(ticket, comments, recorded) {
  const created = Date.parse(ticket.createdAt);
  const first = recorded.length ? recorded[0][1] : Infinity;
  const moves = [['queued', created]];
  for (const c of comments) {
    const at = Date.parse(c.createdAt);
    if (at >= first) break;
    const body = String(c.body ?? '').slice(0, 160).trim().replaceAll('**', '');
    const status = COMMENT_MOVES.find(([pattern]) => pattern.test(body))?.[1];
    const last = moves[moves.length - 1];
    if (!status || at < last[1] || status === last[0]) continue;
    if ((status === 'in review' || status === 'ready to launch') && (last[0] === 'queued' || last[0] === 'rework')) {
      moves.push(['building', Math.max(last[1] + 1, at - 30 * 60000)]);
      if (status === 'ready to launch') moves.push(['in review', at - 1]);
    }
    moves.push([status, at]);
    if (status === 'live') break;
  }
  return [...moves, ...recorded];
}

/**
 * A ticket's recorded moves as `[status, ms]`, from its filing and status
 * events. An imported ticket's filing event already names the status it ended
 * in (881 of 981 say "live" at their filing time), so for those only the
 * status events count and the comments rebuild the rest.
 */
function recordedMoves(events, imported) {
  return events
    .filter((e) => (e.field === 'status' || (e.field === 'created' && !imported)) && e.to)
    .map((e) => [String(e.to).toLowerCase(), Date.parse(e.at)])
    .filter(([, at]) => !Number.isNaN(at));
}

/** Moves in time order, each no earlier than the one before, one status in a row once. */
function tidy(moves) {
  const out = [];
  for (const [status, at] of moves) {
    const last = out[out.length - 1];
    const when = last ? Math.max(at, last[1]) : at;
    if (last && last[0] === status) continue;
    out.push([status, when]);
  }
  return out;
}

/**
 * Everything the drawing needs. `store` is a store opened on a COPY of the
 * tracker's database; `importedIds` the ids of tickets imported from
 * ClickUp (their early moves are rebuilt from comments); `filters` as
 * readFilters answered; `now` ms.
 *
 * Answers `{ fromMs, toMs, days, seconds, caption, approximate, exactFrom,
 * colours, projects, tickets, expected }`. Each ticket is `{ id, p, c, d, s,
 * tags }`: `s` its moves `[Status, ms]` inside the range (the first at the
 * range's start for a ticket already open then), `c` when it was filed
 * (null before the range), `d` the index of the move that finishes it (null
 * when it does not count as finished in the range). `expected` is what the
 * drawing must end on, worked out from the same tickets.
 */
export function buildTimeline({ store, importedIds = new Set(), filters, now }) {
  const projects = store.listProjects();
  const picked = projects.filter((p) => filters.project == null || p.slug === filters.project);
  const finishedRows = recentTasksOf(store, { project: filters.project, range: 'all', limit: undefined, now }) ?? [];
  const finishedAt = new Map(finishedRows.map((r) => [r.id, Date.parse(r.at)]));
  const rows = [];
  for (const p of picked) {
    for (const ticket of loopNoticeboards.workTickets(store.listTickets(p.slug))) {
      const events = store.listEvents(ticket.id);
      const imported = importedIds.has(ticket.id);
      const recorded = recordedMoves(events, imported);
      const comments = imported ? store.listComments(ticket.id) : [];
      const moves = imported ? importedMoves(ticket, comments, recorded) : recorded;
      const want = String(ticket.status).toLowerCase();
      if (!moves.length) moves.push([want, Date.parse(ticket.createdAt)]);
      if (moves[moves.length - 1][0] !== want) moves.push([want, moves[moves.length - 1][1] + 1]);
      rows.push({ p, ticket, events, imported, moves: tidy(moves) });
    }
  }
  // The earliest recorded status move of a project is where its exact history begins.
  const exactFrom = {};
  for (const { p, events } of rows) {
    for (const e of events) {
      if (e.field !== 'status') continue;
      const at = Date.parse(e.at);
      if (!Number.isNaN(at) && (exactFrom[p.slug] == null || at < exactFrom[p.slug])) exactFrom[p.slug] = at;
    }
  }
  // A ticket's type as Reporting keys it: its type, or `none` when it has none (or one Reporting does not know).
  const typeOf = (ticket) => (REPORT_TYPES.some((t) => t.key === ticket.type) ? ticket.type : 'none');
  const ofType = rows.filter(({ ticket }) => filters.type == null || typeOf(ticket) === filters.type);
  const edges = filters.all
    ? { from: mountainMidnight(mountainDate(Math.min(...ofType.map(({ ticket }) => Date.parse(ticket.createdAt)), now))), to: now }
    : edgesOf(filters, now);
  const tickets = [];
  const expected = { finished: 0, started: 0, byProject: {} };
  for (const { p, ticket, moves } of ofType) {
    const created = Date.parse(ticket.createdAt);
    const done = finishedAt.get(ticket.id) ?? null;
    const doneIn = done != null && done >= edges.from && done <= edges.to;
    if (created >= edges.from && created <= edges.to) expected.started += 1;
    // The stage it was in when the range began, if it existed then.
    let s = moves.filter(([, at]) => at > edges.from && at <= edges.to);
    const before = moves.filter(([, at]) => at <= edges.from).at(-1);
    if (before) s = [[before[0], edges.from], ...s];
    if (!s.length) continue;
    // Live before the range and not finished in it: out, unless it was reopened and moved inside the range.
    if (before && before[0] === 'live' && !doneIn && s.length === 1) continue;
    let d = null;
    if (doneIn) {
      d = s.findLastIndex(([status]) => status === 'live');
      if (d === -1) { s.push(['live', done]); d = s.length - 1; }
      s[d] = ['live', Math.min(edges.to, Math.max(done, s[d - 1]?.[1] ?? 0))];
      s = s.slice(0, d + 1);
      expected.finished += 1;
      expected.byProject[p.slug] = (expected.byProject[p.slug] ?? 0) + 1;
    }
    tickets.push({
      id: ticket.id, p: p.slug, tags: ticket.tags ?? [], c: created >= edges.from && created <= edges.to ? created : null,
      done: doneIn ? done : null, d, s: s.map(([status, at]) => [status, Math.min(Math.max(at, edges.from), edges.to)]),
    });
  }
  const days = Math.max(1, Math.round((edges.to - edges.from + 1) / DAY_MS));
  const used = new Set(tickets.map((t) => t.p));
  const shown = picked.filter((p) => used.has(p.slug));
  // Only a project with imported tickets has guessed moves; the others are exact from their first ticket.
  const guessed = picked.filter((p) => ofType.some((r) => r.p.slug === p.slug && r.imported));
  const approximate = guessed.some((p) => exactFrom[p.slug] == null || edges.from < exactFrom[p.slug]);
  const named = filters.project == null ? null : projects.find((p) => p.slug === filters.project).name;
  return {
    fromMs: edges.from,
    toMs: edges.to,
    days,
    seconds: historySeconds(days),
    caption: captionOf({ projectName: named, type: filters.type, fromMs: edges.from, toMs: edges.to, all: filters.all, approximate }),
    approximate,
    approxUntil: approximate ? Math.max(...guessed.map((p) => exactFrom[p.slug] ?? 0)) : null,
    exactFrom,
    colours: store.stageColours(),
    projects: shown.map((p) => ({ slug: p.slug, name: p.name, logo: p.logo })),
    tickets,
    expected,
  };
}
