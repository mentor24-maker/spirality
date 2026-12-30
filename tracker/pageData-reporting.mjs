/**
 * The Reporting page's figures (SP-364 split them out of pageData.mjs,
 * which re-exports them): the time ranges, growth, the time split and
 * reportsOf.
 */
import loopStatuses from '../lib/loopStatuses.js';
import mergeOnComment from '../lib/mergeOnComment.js';
import humanHours from '../lib/humanHours.js';
import ticketClass from '../lib/ticketClass.js';
import loopNoticeboards from '../lib/loopNoticeboards.js';
import { conflictReportOf } from './conflictReport.mjs';
import { visibleProjects, trailComments, readingOnce } from './pageData-common.mjs';
import { REPORT_ZONE, mountainDate, addDays } from './progressReport.mjs';

const { STAGE_ORDER, LIVE, QUEUED, BUILDING, REWORK, IN_REVIEW, NEEDS_YOUR_INPUT, OPERATOR_HELD_STATUSES, TERMINAL_STATUSES, statusOf } = loopStatuses;
const { isMergeCommand, isReviewVerdict, isReviewPassed } = mergeOnComment;
const { findHumanHours } = humanHours;
const { workTickets } = loopNoticeboards;
const { TYPES, TYPE_LABELS, STARTERS, STARTER_LABELS, NOT_FINISHED_OUTCOMES, OUTCOME_LABELS, countsAsFinished } = ticketClass;

/**
 * The types the Reporting page splits by (SP-347): lib/ticketClass.js's five,
 * in its order, then `none`, a ticket not given one yet, counted as such and
 * never guessed.
 */
export const REPORT_TYPES = Object.freeze([
  ...TYPES.map((key) => Object.freeze({ key, label: TYPE_LABELS[key] })),
  Object.freeze({ key: 'none', label: 'No Type Yet' }),
]);

/** Who started a ticket, the same way: the three starters, then `none`. */
export const REPORT_STARTERS = Object.freeze([
  ...STARTERS.map((key) => Object.freeze({ key, label: STARTER_LABELS[key] })),
  Object.freeze({ key: 'none', label: 'Not Recorded' }),
]);

/** The endings that close a ticket without finishing it, as the page lists them. */
export const REPORT_NOT_FINISHED = Object.freeze(NOT_FINISHED_OUTCOMES.map((key) => Object.freeze({ key, label: OUTCOME_LABELS[key] })));

/** How a filed suggestion's ticket ended, as the Suggestions section lists them (store.suggestUse). */
export const SUGGEST_ENDINGS = Object.freeze([
  Object.freeze({ key: 'open', label: 'Still Open' }),
  Object.freeze({ key: 'done', label: OUTCOME_LABELS.done }),
  Object.freeze({ key: 'duplicate', label: OUTCOME_LABELS.duplicate }),
  Object.freeze({ key: 'wont-do', label: OUTCOME_LABELS['wont-do'] }),
  Object.freeze({ key: 'other', label: 'Other' }),
]);

/**
 * One set of kept runs added up: `{ runs, shown, filed, share, endings }`,
 * `share` the filed part of those shown (null when none was shown) and
 * `endings` one count per SUGGEST_ENDINGS key, adding up to `filed`.
 */
function suggestTally(runs) {
  const shown = runs.reduce((n, r) => n + r.shown, 0);
  const filed = runs.flatMap((r) => r.filed);
  return {
    runs: runs.length,
    shown,
    filed: filed.length,
    share: shown ? filed.length / shown : null,
    endings: Object.fromEntries(SUGGEST_ENDINGS.map(({ key }) => [key, filed.filter((e) => e === key).length])),
  };
}

/**
 * The Suggestions section's figures: the kept Suggest Next Tasks runs in the
 * range, added up (`total`) and split `byType` (the type a run was asked for)
 * and `byGuidance`. Only rows with a run are listed, so each split adds up to
 * the total.
 */
function suggestionFigures(runs) {
  const split = (rows) => rows.map(([label, test]) => ({ label, ...suggestTally(runs.filter(test)) })).filter((row) => row.runs > 0);
  return {
    total: suggestTally(runs),
    endings: SUGGEST_ENDINGS.map(({ key, label }) => ({ key, label })),
    byType: split([
      ...Object.values(TYPE_LABELS).map((label) => [label, (r) => r.type === label]),
      ['Any Type', (r) => r.type == null],
    ]),
    byGuidance: split([['With Guidance', (r) => r.guided], ['Without Guidance', (r) => !r.guided]]),
  };
}

/** A ticket's type as REPORT_TYPES keys it: its type, or `none`. */
function typeKey(ticket) {
  return TYPES.includes(ticket.type) ? ticket.type : 'none';
}

/** Who started it, as REPORT_STARTERS keys it. */
function starterKey(ticket) {
  return STARTERS.includes(ticket.startedBy) ? ticket.startedBy : 'none';
}

/**
 * A project's tickets the Reporting page counts: every one but its
 * noticeboards (the Team chat and anything tagged `noticeboard`), which sit
 * in Live as standing boards and would read as finished work, and every post
 * to them as time spent. lib/loopNoticeboards.js alone decides which they
 * are.
 */
function reportedTickets(store, slug) {
  return workTickets(store.listTickets(slug));
}

/** The Reporting page's time ranges, newest first; `days: null` is all time. */
export const REPORT_RANGES = Object.freeze([
  Object.freeze({ key: 'week', label: 'Last 7 Days', days: 7 }),
  Object.freeze({ key: 'month', label: 'Last 30 Days', days: 30 }),
  Object.freeze({ key: 'all', label: 'All Time', days: null }),
]);

const DAY_MS = 24 * 60 * 60 * 1000;

/** The Sent Back table's rows (SP-828): how many times review sent a finished task back; the last row is that many or more. */
export const SENT_BACK_ROWS = Object.freeze(['Never', 'Once', 'Twice', '3 Times', '4 or More'].map((label, times) => Object.freeze({ key: String(times), label, times })));

/** The Recent Tasks panel's timeframes (the page's own presets, no custom range); `days: null` is all time. */
export const RECENT_RANGES = Object.freeze({ week: 7, month: 30, quarter: 90, all: null });
/** How many tasks the Recent Tasks panel can ask for. */
export const RECENT_LIMITS = Object.freeze([10, 25, 50]);

/**
 * The Reporting page's Recent Tasks panel: the latest `limit` tasks that
 * finished (finishedAt, as every other figure on the page counts it) in the
 * `range` (a RECENT_RANGES key), newest first, each `{ id, name,
 * projectName, at }`. `project` narrows to one slug; null is every project in
 * `only`. Null when the project is not one the reader may see.
 */
export function recentTasksOf(store, { project = null, range, limit, now = Date.now(), only = null }) {
  let projects = visibleProjects(store, only);
  if (project != null) {
    projects = projects.filter((p) => p.slug === project);
    if (!projects.length) return null;
  }
  const days = RECENT_RANGES[range];
  const rows = [];
  for (const p of projects) {
    for (const ticket of reportedTickets(store, p.slug)) {
      const at = finishedAt(store, ticket);
      const when = at == null ? Number.NaN : Date.parse(at);
      if (Number.isNaN(when)) continue;
      if (days != null && !(when > now - days * DAY_MS && when <= now)) continue;
      rows.push({ id: ticket.id, name: ticket.name, projectName: p.name, at, when });
    }
  }
  rows.sort((a, b) => b.when - a.when);
  return rows.slice(0, limit).map(({ when, ...row }) => row);
}

/**
 * The custom range's days (SP-368), oldest first, each `{ day, started:
 * 0, finished: 0 }` with `day` the ISO time it starts. A day is 24 hours
 * from the range's start forward; the range from the start of one date to
 * the end of another is a whole number of them, give or take the hour a
 * clock change adds or takes away, which the last day absorbs. So every
 * moment in the range falls in exactly one day, and the days add up to the
 * range's totals. At least one day.
 */
export function customDaysOf({ from, to }) {
  const count = Math.max(1, Math.round((to - from + 1) / DAY_MS));
  return Array.from({ length: count }, (_, i) => ({ day: new Date(from + i * DAY_MS).toISOString(), started: 0, finished: 0 }));
}

/**
 * The instant a Mountain-time calendar date ('YYYY-MM-DD') begins, in ms.
 * Midnight UTC of that date, moved by the zone's offset there; the offset
 * is read again at the moved instant, so a clock change that day is met.
 */
export function mountainMidnight(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d);
  const offsetAt = (at) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: REPORT_ZONE, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(new Date(at)).map((p) => [p.type, Number(p.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - at;
  };
  const guess = utc - offsetAt(utc);
  return utc - offsetAt(guess);
}

/**
 * All Time's days (SP-495): one per Mountain-time calendar date from the
 * day `firstFiled` falls on through the day `now` falls on, oldest first,
 * each `{ day, started: 0, finished: 0 }` with `day` the ISO time that
 * date's midnight falls at, and `dateOf`, the index of the day a moment
 * falls on. So a ticket counts on the date the Tasks by Day chart names,
 * whatever the time of day it was filed or finished.
 */
export function allTimeDaysOf(firstFiled, now) {
  const first = mountainDate(firstFiled);
  const last = mountainDate(now);
  const dates = [];
  for (let date = first; date <= last; date = addDays(date, 1)) dates.push(date);
  const index = new Map(dates.map((date, i) => [date, i]));
  return {
    days: dates.map((date) => ({ day: new Date(mountainMidnight(date)).toISOString(), started: 0, finished: 0 })),
    dateOf: (when) => index.get(mountainDate(when)),
  };
}

/**
 * The Task Productivity table's Growth Rate timeframes (SP-241): each
 * compares the last `days` days before now with the `days` days before
 * those.
 */
export const GROWTH_PERIODS = Object.freeze([
  Object.freeze({ key: 'week', label: 'Weekly', days: 7 }),
  Object.freeze({ key: 'month', label: 'Monthly', days: 30 }),
  Object.freeze({ key: 'year', label: 'Annual', days: 365 }),
]);

/**
 * One growth figure: `current` and `previous` counts, and `change`, the
 * percentage change from previous to current rounded to a whole number, or
 * null with `reason`: 'too-young' when the first ticket in scope was filed
 * after the earlier period began (not a whole period to compare), else
 * 'none-before' when the earlier period had no tasks. `reason` is null
 * whenever `change` is a number.
 */
export function growthFigure(current, previous, { firstFiled, start }) {
  if (firstFiled == null || firstFiled > start) return { current, previous, change: null, reason: 'too-young' };
  if (previous === 0) return { current, previous, change: null, reason: 'none-before' };
  return { current, previous, change: Math.round(((current - previous) / previous) * 100), reason: null };
}

/**
 * When a ticket last entered Live, from its history: the newest event that
 * moved its status to Live (or filed it there). Null when it is not Live
 * now, so a ticket moved to Live and back out counts nowhere, and one moved
 * there twice counts once, at its latest move. A ticket that arrived already
 * Live (an import from ClickUp) has only its filing event, at its original
 * time, to go by.
 */
function closedLiveAt(store, ticket) {
  if (ticket.status !== LIVE) return null;
  let at = null;
  for (const e of store.listEvents(ticket.id)) {
    if ((e.field === 'status' || e.field === 'created') && e.to === LIVE) at = e.at;
  }
  return at;
}

/**
 * When a ticket finished: when it last entered Live (closedLiveAt), unless
 * it ended Won't do, Duplicate or Test (lib/ticketClass.js
 * `countsAsFinished`), which closes it without finishing anything.
 */
function finishedAt(store, ticket) {
  return countsAsFinished(ticket.outcome) ? closedLiveAt(store, ticket) : null;
}

/**
 * How many of a project's tickets are finished, All Time: the Reporting
 * page's own rule (reportedTickets, finishedAt) without the rest of its
 * answer, so the Projects table is cheap and equals the Overview page's
 * Tasks Completed.
 */
export function completedCountOf(store, slug) {
  let n = 0;
  for (const ticket of reportedTickets(store, slug)) {
    const at = finishedAt(store, ticket);
    if (at != null && !Number.isNaN(Date.parse(at))) n += 1;
  }
  return n;
}

/**
 * Whether one ticket is one of the finished tasks completedCountOf counts: a
 * work ticket (never a noticeboard) that finished, by the same rule. The
 * board marks each Live ticket with it, so the Tasks page's Completed filter
 * and the Projects table's count cannot disagree (SP-804).
 */
export function isFinishedTicket(store, ticket) {
  if (workTickets([ticket]).length === 0) return false;
  const at = finishedAt(store, ticket);
  return at != null && !Number.isNaN(Date.parse(at));
}

/**
 * A ticket's status history as [time in ms, status] steps, oldest first: its
 * filing, then every status change. Steps whose time cannot be read are
 * left out.
 */
function statusSteps(store, ticket) {
  return stepsOfEvents(store.listEvents(ticket.id));
}

/** statusSteps from a ticket's events already read (the pure half, so a caller with no store can use it). */
export function stepsOfEvents(events) {
  const steps = [];
  for (const e of events) {
    if (e.field !== 'status' && e.field !== 'created') continue;
    const at = Date.parse(e.at);
    if (!Number.isNaN(at)) steps.push([at, e.to]);
  }
  return steps;
}

/**
 * Every stretch a ticket spent in one stage, from its status steps:
 * `[{ stage, start, end }]` in ms, `end` null for the stage it is in now
 * (measured to `now` by the caller). Live ends the last stretch and has
 * none of its own.
 */
export function stageStretches(steps) {
  const out = [];
  steps.forEach(([start, status], i) => {
    if (statusOf(status) === LIVE) return;
    out.push({ stage: statusOf(status), start, end: i + 1 < steps.length ? steps[i + 1][0] : null });
  });
  return out;
}

/**
 * The median time, in ms, of the finished stretches in each stage:
 * `Map(stage -> { median, count })`. `stretchLists` is one stageStretches
 * answer per ticket. A stretch still open is not finished and is left out.
 */
export function stageMedians(stretchLists) {
  const byStage = new Map();
  for (const list of stretchLists) {
    for (const s of list) {
      if (s.end == null) continue;
      if (!byStage.has(s.stage)) byStage.set(s.stage, []);
      byStage.get(s.stage).push(Math.max(0, s.end - s.start));
    }
  }
  return new Map([...byStage].map(([stage, ms]) => [stage, { median: median(ms), count: ms.length }]));
}

/**
 * How a finished ticket's work flowed, from its status steps up to `doneAt`
 * (ms, when it last entered Live):
 *  - toFinish: ms from first entering Queued to doneAt, or null when it
 *    never entered Queued (an import, or a ticket filed straight past it);
 *  - sentBack: whether it ever entered Rework, from any status (the project
 *    page's and the digest's meaning);
 *  - reviewRounds: how many times review sent it back, the moves from In
 *    review straight to Rework (SP-828); a move to Rework from Needs your
 *    input or Building is not one;
 *  - needed: whether it ever entered Needs your input before doneAt;
 *  - waited: ms spent in the operator's two stages (Needs your input,
 *    Ready to launch) before doneAt.
 */
function flowOf(steps, doneAt) {
  const queued = steps.find(([, status]) => status === QUEUED);
  let waited = 0;
  steps.forEach(([at, status], i) => {
    if (at >= doneAt || !OPERATOR_HELD_STATUSES.includes(status)) return;
    const until = i + 1 < steps.length ? Math.min(steps[i + 1][0], doneAt) : doneAt;
    waited += Math.max(0, until - at);
  });
  return {
    toFinish: queued && queued[0] <= doneAt ? doneAt - queued[0] : null,
    sentBack: steps.some(([at, status]) => status === REWORK && at <= doneAt),
    reviewRounds: steps.filter(([at, status], i) => status === REWORK && at <= doneAt && i > 0 && steps[i - 1][1] === IN_REVIEW).length,
    needed: steps.some(([at, status]) => status === NEEDS_YOUR_INPUT && at < doneAt),
    waited,
  };
}

/**
 * The four buckets a ticket's time goes into (SP-220), in the order the
 * Reporting page lists them: a loop working on it (Building), waiting for
 * the next lane to wake, waiting on the operator, and broken (a lane's
 * failure note sits on it).
 */
export const TIME_BUCKETS = Object.freeze(['working', 'lane', 'operator', 'broken']);

/**
 * A lane's failure note: a line that starts `FAILED:`, `<lane> FAILED:` or
 * `<lane> GAVE UP:` (an optional `**` in front, for one written in bold).
 * Line-anchored on purpose: a note that mentions "FAILED:" mid-sentence is
 * talking about a failure, not reporting one.
 */
const FAILURE_NOTE = /^[ \t]*(?:\*\*)?(?:FAILED:|[a-z][\w-]* (?:FAILED|GAVE UP):)/m;

/** Does this text carry a lane's failure note? */
export function isFailureNote(text) {
  return FAILURE_NOTE.test(String(text ?? ''));
}

/**
 * Cut one ticket's life into stretches and put each in exactly one of the
 * TIME_BUCKETS, by these rules, in order:
 *  1. broken: from a machine comment carrying a failure note until the next
 *     status change or the next comment from the operator, whichever first;
 *  2. operator: in Needs your input or Ready to launch while the newest
 *     comment is not the operator's own (the contract's "Is this waiting on
 *     Dane?" rule, operatorSpokeLast), and, in Ready to launch, his merge
 *     word does not still stand (SP-285: said since the newest review PASS;
 *     the relay holds it while a conflict is worked, standingMergeWord);
 *  3. working: in Building;
 *  4. lane: every other stage but Live (Requested, Queued, Rework, In
 *     review, and the operator's two once his reply is the newest word).
 * Live time is not counted; an open ticket counts up to `now`.
 *
 * `steps` are the ticket's [ms, status] steps oldest first (statusSteps);
 * `comments` are `{ at, byMachine, byOperator }`, `at` in ms, and
 * `failure` when it is a machine's failure note, `verdict` ('pass' or
 * 'fail') when it is a review verdict, `mergeWord` when it is his merge
 * phrase. Answers the stretches as
 * `{ from, to, bucket }`, oldest first, touching end to end; none before the
 * ticket's first step.
 */
export function timeSplitOf(steps, comments, { now }) {
  if (!steps.length) return [];
  const events = [
    ...steps.map(([at, status]) => ({ at, status })),
    ...comments.filter((c) => Number.isFinite(c.at)).map((c) => ({ at: c.at, comment: c })),
  ].filter((e) => e.at <= now);
  // Same moment: the status change first, so a failure note written with a move counts from it.
  const rank = (e) => (e.status !== undefined ? 0 : 1);
  events.sort((a, b) => a.at - b.at || rank(a) - rank(b));
  const stretches = [];
  let status = null;
  let broken = false;
  let operatorLast = false;
  let passed = false;
  let mergeStanding = false;
  const bucketNow = () => {
    if (status == null || status === LIVE) return null;
    if (broken) return 'broken';
    const merging = status === 'ready to launch' && mergeStanding;
    if (OPERATOR_HELD_STATUSES.includes(status) && !operatorLast && !merging) return 'operator';
    if (status === BUILDING) return 'working';
    return 'lane';
  };
  let from = null;
  let bucket = null;
  const close = (at) => {
    if (bucket != null && at > from) {
      const last = stretches[stretches.length - 1];
      if (last && last.bucket === bucket && last.to === from) last.to = at;
      else stretches.push({ from, to: at, bucket });
    }
    from = at;
    bucket = bucketNow();
  };
  for (const e of events) {
    close(e.at);
    if (e.status !== undefined) {
      status = e.status;
      broken = false;
    } else {
      const c = e.comment;
      operatorLast = Boolean(c.byOperator);
      if (c.verdict) {
        passed = c.verdict === 'pass';
        mergeStanding = false;
      }
      if (c.byOperator && c.mergeWord && passed) mergeStanding = true;
      if (c.byOperator) broken = false;
      else if (c.byMachine && c.failure) broken = true;
    }
    bucket = bucketNow();
  }
  close(now);
  return stretches;
}

/** How many ms of `stretches` fall in each bucket between `start` (or the beginning, null) and `end`. */
function bucketTotals(stretches, start, end) {
  const totals = Object.fromEntries(TIME_BUCKETS.map((b) => [b, 0]));
  for (const s of stretches) {
    const from = start == null ? s.from : Math.max(s.from, start);
    const to = Math.min(s.to, end);
    if (to > from) totals[s.bucket] += to - from;
  }
  return totals;
}

/** How many tickets the Where the Time Goes section lists per range, most time first. */
export const TIME_SPLIT_TICKETS = 10;

/** The most tasks the picked timeframe's outcomes table lists (SP-502); its totals count every one. */
export const OUTCOME_TASKS = 200;

/** The middle of a list of numbers (the mean of the middle two when even); null when empty. */
export function median(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * One range's flow figures from the flows of the tickets finished in it.
 * Durations are in ms; a figure with nothing to count is null, never 0.
 */
function flowFigures(flows) {
  const timed = flows.map((f) => f.toFinish).filter((ms) => ms != null);
  const waits = flows.map((f) => f.waited);
  const sentBack = flows.filter((f) => f.sentBack).length;
  return {
    finished: flows.length,
    timeToFinish: {
      counted: timed.length,
      leftOut: flows.length - timed.length,
      median: median(timed),
      longest: timed.length ? Math.max(...timed) : null,
    },
    sentBack: { count: sentBack, share: flows.length ? sentBack / flows.length : null },
    waiting: { total: flows.length ? waits.reduce((a, b) => a + b, 0) : null, median: median(waits) },
  };
}

/**
 * One range's human-hours figures from the estimates (null where a finished
 * ticket has none) of the tickets finished in it, over `days` days. With no
 * estimate in the range the hours and the per-day figure are null, never 0:
 * "no estimates yet" is not "no work". Per day is rounded to one decimal.
 */
function humanHoursFigures(estimates, days) {
  const known = estimates.filter((h) => h != null);
  const hours = known.length ? known.reduce((a, b) => a + b, 0) : null;
  return {
    finished: estimates.length,
    estimated: known.length,
    notEstimated: estimates.length - known.length,
    hours,
    days,
    perDay: hours == null ? null : Math.round((hours / days) * 10) / 10,
  };
}

/**
 * Merge Conflicts (SP-295): every merge conflict in these projects, with the
 * pipeline settings in force at the time, and conflicts per merged pull
 * request by those settings. conflictReport.mjs works it out from plain
 * rows; this reads them: each ticket's status steps and comments, and each
 * project's settings changes and current values. All time, not by range:
 * the comparison is between settings, and each setting has its own dates.
 */
function conflictsOf(store, projects) {
  const tickets = [];
  const settings = {};
  for (const p of projects) {
    settings[p.slug] = {
      changes: store.pipelineSettingChanges(p.slug, { limit: 100000 }),
      current: Object.fromEntries(store.pipelineSettings(p.slug).map((c) => [c.key, c.value])),
    };
    for (const ticket of reportedTickets(store, p.slug)) {
      tickets.push({
        id: ticket.id,
        name: ticket.name,
        project: p.slug,
        description: ticket.description ?? '',
        steps: statusSteps(store, ticket),
        comments: store.listComments(ticket.id)
          .map((c) => ({ at: Date.parse(c.createdAt), body: c.body }))
          .filter((c) => !Number.isNaN(c.at)),
      });
    }
  }
  return conflictReportOf({ tickets, settings });
}

/**
 * The Reporting page's figures for one project (`project`, a slug) or, with
 * none, every project:
 *  - finished: how many tickets entered Live in each REPORT_RANGES range,
 *    by their latest move there (finishedAt);
 *  - started: how many tickets were filed in each range;
 *  - open: a count for every stage that is not terminal (not Live), in the
 *    contract's STAGE_ORDER, with the colour chosen for it in Settings (or
 *    null);
 *  - flow: per range, for the tickets finished in it (flowOf, flowFigures):
 *    time from first Queued to Live (median and longest, leaving out and
 *    counting those never Queued), how many went to Rework at least once
 *    and their share, and total and median time in the operator's stages;
 *  - humanHours: per range (humanHoursFigures), the build loop's
 *    human-hours estimates (lib/humanHours.js, the newest `PR opened:`
 *    comment's) of the tickets finished in it added up, how many had one
 *    and how many did not, and the total per day of the range; all time
 *    runs from the first ticket filed in scope, at least one day;
 *  - waitingNow: how many tickets sit in the operator's stages now;
 *  - timeSplit: per range, where every ticket's time in it went (open ones
 *    too, timeSplitOf), as `total` ms and, per TIME_BUCKETS bucket, its `ms`
 *    and `share` of the total (null when the total is 0), and `tickets`: the
 *    TIME_SPLIT_TICKETS with the most time in the range, each with its id,
 *    exact name, project, `total` and its ms per bucket. A stretch that
 *    starts before the range counts only its part inside it.
 * A range counts what happened in the last `days` days before `now`.
 * Noticeboards are left out of every figure (reportedTickets).
 * Null when `project` names no project. `only` narrows "every project" to
 * the ones the reader may see (visibleProjects), and a `project` outside it
 * is answered as no project, the same as one that does not exist.
 *
 * `custom` (SP-240), `{ from, to }` in ms, is the Task Productivity table's
 * own date range: the answer then carries `custom: { from, to, started,
 * finished }` (times as ISO strings), counted the same way as the fixed
 * ranges, with both ends included. Without it the answer has no `custom`.
 * `custom.days` (SP-368) splits those two counts by day for the Task
 * Productivity chart (customDaysOf), so the days add up to the totals.
 * Each day also carries `tasks` (SP-784), `{ started, finished }`, the tasks
 * behind its two bars, each `{ id, name, type, status, project }`, put there
 * by the pass that counts them.
 * Beside them `custom` carries every other per-range figure for that one
 * range, counted exactly as a fixed range of the same span is: `flow`,
 * `humanHours` (over the range's days), `timeSplit`, `byType` (per type,
 * `{ started, finished }`), `efficiency`, `startedBy` and `notFinished` (one
 * count per row), so the page can show one timeframe at a time. And
 * `custom.growth`, `{ started, finished }`, each a growthFigure comparing the
 * range with the stretch of the same length just before it.
 * `custom.lists` (SP-518) is the tasks behind the Key Performance
 * Indicators, newest first, each `{ id, name, type, at, hours }` (`hours`
 * null with no estimate): `tasks` is the tasks counted as `finished` (and
 * the ones with hours are the human hours added up), `features` the Feature
 * ones counted in `byType.feature.finished`, so each list adds up to its figure.
 * `custom.suggestions` (SP-568) is how the Suggest Next Tasks runs finished
 * in the range were used (suggestionFigures), over every type of ticket.
 * `custom` may instead be `{ all: true }`: the same figures over all time,
 * equal to the fixed `all` range's, with `from` the Mountain-time midnight
 * of the day the first ticket in scope was filed (today, when there is none)
 * and `to` now; its days are calendar days (allTimeDaysOf), so each ticket
 * counts on the date it was filed or finished. All time has no stretch
 * before it, so its growth carries the real counts with 'too-young'.
 *
 * `growth` (SP-241): per GROWTH_PERIODS key, `{ started, finished }`, each a
 * growthFigure comparing the last `days` days before `now` with the `days`
 * before those, counted the same way as the fixed ranges; `growthPeriods`
 * names them for the page's picker, Weekly first.
 *
 * By type (SP-347). A ticket finished only when it entered Live and did not
 * end Won't do, Duplicate or Test (finishedAt); those three are counted
 * apart, per range, by when they last entered Live, in `notFinished` (keyed
 * by ending, `endings` names them). `type`, a REPORT_TYPES key ('none' for a
 * ticket with no type yet), narrows every figure above to that type's
 * tickets, all but `conflicts`, which stays every conflict; null is every
 * type. Whatever `type` is, the answer also carries, over every type:
 *  - types: REPORT_TYPES, for the page's picker and rows;
 *  - byType: per type, `{ started, finished }` per range, counted as above;
 *  - efficiency (SP-828): per range, over every type, `tasksFinished` and
 *    three figures, each `{ count, of, share, previous }`: `liveWithinDay`
 *    (of those ever Queued, Live within 24 hours of first entering it),
 *    `noAnswer` (never entered Needs your input) and `sentBack` (at least
 *    one move from In review to Rework). `share` is null with nothing to
 *    count; `previous` is the same share for the stretch of the same length
 *    just before the range, null when there is none (all time, a range that
 *    began before the first task was filed, or no task to count). And
 *    `sentBackTimes`, one `{ key, label, tasks, share }` row per
 *    SENT_BACK_ROWS entry, the tasks finished split by review send-backs.
 * And, for the tickets `type` picks: `startedBy`, per REPORT_STARTERS key
 * (`starters` names them), how many of those finished in each range were
 * started by each.
 */
export function reportsOf(source, { project = null, now = Date.now(), only = null, custom = null, type = null } = {}) {
  const store = readingOnce(source);
  let projects = visibleProjects(store, only);
  if (project != null) {
    projects = projects.filter((p) => p.slug === project);
    if (!projects.length) return null;
  }
  const allTime = custom != null && custom.all === true;
  // Every stretch a per-range figure is counted over, as (start, end] in ms,
  // null for no bound: the fixed ranges, then the picked one under `custom`.
  // A picked range includes both its ends, so it starts a millisecond before
  // `from`; all time is unbounded, the same as the fixed `all`.
  const windows = REPORT_RANGES.map((r) => ({ key: r.key, start: r.days == null ? null : now - r.days * DAY_MS, end: r.days == null ? null : now }));
  if (custom) windows.push({ key: 'custom', start: allTime ? null : custom.from - 1, end: allTime ? null : custom.to });
  const within = (w, when) => (w.start == null || when > w.start) && (w.end == null || when <= w.end);
  const zero = () => Object.fromEntries(windows.map((w) => [w.key, 0]));
  const perWindow = (make) => Object.fromEntries(windows.map((w) => [w.key, make()]));
  const finished = zero();
  const started = zero();
  // The picked range's own moments, split by day once its days are known.
  const customTimes = { started: [], finished: [] };
  const growthCounts = Object.fromEntries(GROWTH_PERIODS.map((g) => [g.key, {
    started: { current: 0, previous: 0 }, finished: { current: 0, previous: 0 },
  }]));
  // The same comparison for the picked range: the stretch of its length just before it.
  const customLength = custom && !allTime ? custom.to - custom.from + 1 : null;
  const customGrowth = { started: { current: 0, previous: 0 }, finished: { current: 0, previous: 0 } };
  const tally = (counts, at, kind, row) => {
    const when = Date.parse(at);
    if (Number.isNaN(when)) return;
    for (const w of windows) {
      if (within(w, when)) counts[w.key] += 1;
    }
    if (custom && within(windows[windows.length - 1], when)) customTimes[kind].push({ when, row });
    for (const g of GROWTH_PERIODS) {
      const span = g.days * DAY_MS;
      if (when > now - span && when <= now) growthCounts[g.key][kind].current += 1;
      else if (when > now - 2 * span && when <= now - span) growthCounts[g.key][kind].previous += 1;
    }
    if (customLength != null) {
      if (when >= custom.from && when <= custom.to) customGrowth[kind].current += 1;
      else if (when >= custom.from - customLength && when < custom.from) customGrowth[kind].previous += 1;
    }
  };
  const flows = perWindow(() => []);
  const estimates = perWindow(() => []);
  let firstFiled = null;
  let waitingNow = 0;
  const colours = store.stageColours();
  const openStages = STAGE_ORDER.filter((name) => !TERMINAL_STATUSES.includes(statusOf(name)));
  const open = new Map(openStages.map((name) => [statusOf(name), 0]));
  const split = perWindow(() => []);
  const byType = Object.fromEntries(REPORT_TYPES.map((k) => [k.key, { started: zero(), finished: zero() }]));
  const startedBy = Object.fromEntries(REPORT_STARTERS.map((k) => [k.key, zero()]));
  const notFinished = Object.fromEntries(REPORT_NOT_FINISHED.map((k) => [k.key, zero()]));
  // Every type, whatever Type is picked, for Efficiency (SP-828): per range, and per earlier stretch of the same length for the fixed ranges and a picked one.
  const newEfficiency = () => ({ finished: 0, queued: 0, quick: 0, answered: 0, sent: 0, times: SENT_BACK_ROWS.map(() => 0) });
  const effWindows = windows.filter((w) => w.start != null).map((w) => ({
    key: w.key, start: w.start - (w.end - w.start), end: w.start, tally: newEfficiency(),
  }));
  const efficiency = perWindow(newEfficiency);
  const addEfficiency = (e, flow) => {
    e.finished += 1;
    if (flow.toFinish != null) {
      e.queued += 1;
      if (flow.toFinish <= DAY_MS) e.quick += 1;
    }
    if (!flow.needed) e.answered += 1;
    if (flow.reviewRounds > 0) e.sent += 1;
    e.times[Math.min(flow.reviewRounds, SENT_BACK_ROWS.length - 1)] += 1;
  };
  let firstFiledAny = null;
  /** Add one to `counts` for every window `at` (ISO) falls in. */
  const inRanges = (counts, at) => {
    const when = Date.parse(at);
    if (Number.isNaN(when)) return;
    for (const w of windows) if (within(w, when)) counts[w.key] += 1;
  };
  // The picked timeframe's one row per task that finished or was closed without finishing in it (SP-502).
  const customWindow = custom ? windows[windows.length - 1] : null;
  const outcomeRows = [];
  // The popups behind the Key Performance Indicators (SP-518): the tasks each figure counts, one list per figure, from the same tickets.
  const doneRows = [];
  const featureRows = [];
  const machineActor = new Map();
  const isMachineActor = (id) => {
    if (!machineActor.has(id)) machineActor.set(id, store.getActor(id)?.kind === 'machine' && !store.delegateOf(id));
    return machineActor.get(id);
  };
  for (const p of projects) {
    for (const ticket of reportedTickets(store, p.slug)) {
      const comments = store.listComments(ticket.id).map((c) => {
        const byMachine = isMachineActor(c.author);
        const byOperator = p.operator != null && c.author === p.operator && !byMachine;
        return {
          at: Date.parse(c.createdAt),
          byMachine,
          byOperator,
          failure: byMachine && isFailureNote(c.body),
          verdict: isReviewVerdict(c.body) ? (isReviewPassed(c.body) ? 'pass' : 'fail') : null,
          mergeWord: byOperator && isMergeCommand(c.body),
        };
      });
      const ofType = typeKey(ticket);
      const picked = type == null || ofType === type;
      const stretches = timeSplitOf(statusSteps(store, ticket), comments, { now });
      const filedAny = Date.parse(ticket.createdAt);
      if (!Number.isNaN(filedAny) && (firstFiledAny == null || filedAny < firstFiledAny)) firstFiledAny = filedAny;
      for (const w of windows) {
        const totals = bucketTotals(stretches, w.start, w.end ?? now);
        const total = TIME_BUCKETS.reduce((n, b) => n + totals[b], 0);
        if (total > 0 && picked) split[w.key].push({ id: ticket.id, name: ticket.name, project: p.slug, total, ...totals });
      }
      const done = finishedAt(store, ticket);
      inRanges(byType[ofType].started, ticket.createdAt);
      if (done) inRanges(byType[ofType].finished, done);
      if (done && customWindow && ofType === 'feature' && within(customWindow, Date.parse(done))) {
        featureRows.push({ id: ticket.id, name: ticket.name, type: ofType, at: Date.parse(done), hours: null });
      }
      if (done) {
        const doneAll = Date.parse(done);
        if (!Number.isNaN(doneAll)) {
          const flowAll = flowOf(statusSteps(store, ticket), doneAll);
          for (const w of windows) {
            if (!within(w, doneAll)) continue;
            addEfficiency(efficiency[w.key], flowAll);
          }
          for (const w of effWindows) if (within(w, doneAll)) addEfficiency(w.tally, flowAll);
        }
      }
      if (!picked) continue;
      if (!done && ticket.status === LIVE) {
        const closed = closedLiveAt(store, ticket);
        if (closed && notFinished[ticket.outcome]) {
          inRanges(notFinished[ticket.outcome], closed);
          if (customWindow && within(customWindow, Date.parse(closed))) {
            outcomeRows.push({ id: ticket.id, name: ticket.name, project: p.slug, at: Date.parse(closed), sentBack: null, waited: null, closed: ticket.outcome, toFinish: null });
          }
        }
      }
      const dayRow = { id: ticket.id, name: ticket.name, type: ofType, status: ticket.status, project: p.slug };
      tally(started, ticket.createdAt, 'started', dayRow);
      const filed = Date.parse(ticket.createdAt);
      if (!Number.isNaN(filed) && (firstFiled == null || filed < firstFiled)) firstFiled = filed;
      if (done) {
        tally(finished, done, 'finished', dayRow);
        inRanges(startedBy[starterKey(ticket)], done);
        const doneAt = Date.parse(done);
        if (!Number.isNaN(doneAt)) {
          const flow = flowOf(statusSteps(store, ticket), doneAt);
          const hours = findHumanHours(trailComments(store, ticket.id));
          for (const w of windows) {
            if (!within(w, doneAt)) continue;
            flows[w.key].push(flow);
            estimates[w.key].push(hours);
          }
          if (customWindow && within(customWindow, doneAt)) {
            doneRows.push({ id: ticket.id, name: ticket.name, type: ofType, at: doneAt, hours });
            outcomeRows.push({ id: ticket.id, name: ticket.name, project: p.slug, at: doneAt, sentBack: flow.reviewRounds, waited: flow.waited, closed: null, toFinish: flow.toFinish });
          }
        }
      }
      if (open.has(ticket.status)) open.set(ticket.status, open.get(ticket.status) + 1);
      if (OPERATOR_HELD_STATUSES.includes(ticket.status)) waitingNow += 1;
    }
  }
  const allTimeDays = firstFiled == null ? 1 : Math.max(1, Math.ceil((now - firstFiled) / DAY_MS));
  // All time runs from the Mountain-time midnight of the day the first
  // ticket in scope was filed (today, with none) to now, one calendar day
  // per entry; a picked range is split into 24-hour days from its start.
  const allDays = allTime ? allTimeDaysOf(firstFiled ?? now, now) : null;
  const range = custom ? (allTime ? { from: Date.parse(allDays.days[0].day), to: now } : { from: custom.from, to: custom.to }) : null;
  const customDays = allTime ? allDays.days : range ? customDaysOf(range) : [];
  const dayIndexOf = (when) => (allTime ? allDays.dateOf(when) ?? 0 : Math.floor((when - range.from) / DAY_MS));
  // Each day also lists the tasks behind its two bars, put there by the same pass that counts them, so a bar's number is its list's length.
  for (const day of customDays) day.tasks = { started: [], finished: [] };
  for (const kind of ['started', 'finished']) {
    for (const { when, row } of customTimes[kind]) {
      const day = customDays[Math.max(0, Math.min(dayIndexOf(when), customDays.length - 1))];
      day[kind] += 1;
      day.tasks[kind].push(row);
    }
  }
  for (const day of customDays) {
    for (const kind of ['started', 'finished']) day.tasks[kind].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }
  const humanHoursOf = (key, days) => humanHoursFigures(estimates[key], days);
  const efficiencyOf = (key) => {
    const b = efficiency[key];
    const earlier = effWindows.find((w) => w.key === key);
    // No earlier stretch to compare with: all time, or one that began before the first task (every type) was filed.
    const before = earlier && firstFiledAny != null && firstFiledAny <= earlier.start ? earlier.tally : null;
    const figure = (count, of, previousCount, previousOf) => ({
      count,
      of,
      share: of ? count / of : null,
      previous: before && previousOf ? previousCount / previousOf : null,
    });
    return {
      tasksFinished: b.finished,
      liveWithinDay: figure(b.quick, b.queued, before?.quick, before?.queued),
      noAnswer: figure(b.answered, b.finished, before?.answered, before?.finished),
      sentBack: figure(b.sent, b.finished, before?.sent, before?.finished),
      sentBackTimes: SENT_BACK_ROWS.map((row) => ({ key: row.key, label: row.label, tasks: b.times[row.times], share: b.finished ? b.times[row.times] / b.finished : null })),
    };
  };
  const timeSplitFor = (key) => {
    const rows = split[key];
    const total = rows.reduce((n, t) => n + t.total, 0);
    const buckets = Object.fromEntries(TIME_BUCKETS.map((b) => {
      const ms = rows.reduce((n, t) => n + t[b], 0);
      return [b, { ms, share: total > 0 ? ms / total : null }];
    }));
    const tickets = rows.slice()
      .sort((a, b) => b.total - a.total || a.id.localeCompare(b.id, undefined, { numeric: true }))
      .slice(0, TIME_SPLIT_TICKETS);
    return { total, buckets, tickets };
  };
  /** One window's counts out of a per-window table, keyed the same: `{ [row]: { [window]: n } }` to `{ [row]: n }`. */
  const columnOf = (table, key) => Object.fromEntries(Object.entries(table).map(([row, counts]) => [row, counts[key]]));
  /** The fixed ranges only, out of a per-window table, so the picked range never shows among them. */
  const fixed = (counts) => Object.fromEntries(REPORT_RANGES.map((r) => [r.key, counts[r.key]]));
  const customAnswer = () => {
    const newest = outcomeRows.slice().sort((a, b) => b.at - a.at || a.id.localeCompare(b.id, undefined, { numeric: true }));
    const finishedRows = newest.filter((x) => x.closed == null);
    const outcomes = {
      sentBack: finishedRows.reduce((n, x) => n + x.sentBack, 0),
      waitingMedian: median(finishedRows.map((x) => x.waited)),
      closed: newest.length - finishedRows.length,
      toFinishMedian: median(finishedRows.map((x) => x.toFinish).filter((ms) => ms != null)),
      finished: finishedRows.length,
      total: newest.length,
      listed: Math.min(newest.length, OUTCOME_TASKS),
      tasks: newest.slice(0, OUTCOME_TASKS).map((x) => ({ ...x, at: new Date(x.at).toISOString() })),
    };
    const listOf = (rows) => rows.slice()
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id, undefined, { numeric: true }))
      .map((x) => ({ ...x, at: new Date(x.at).toISOString() }));
    const growthOfCustom = (kind) => (allTime
      ? growthFigure(kind === 'started' ? started.custom : finished.custom, 0, { firstFiled: null, start: null })
      : growthFigure(customGrowth[kind].current, customGrowth[kind].previous, { firstFiled, start: custom.from - 1 - customLength }));
    return {
      from: new Date(range.from).toISOString(),
      to: new Date(range.to).toISOString(),
      started: started.custom,
      finished: finished.custom,
      days: customDays,
      flow: flowFigures(flows.custom),
      humanHours: humanHoursOf('custom', allTime ? allTimeDays : customDays.length),
      timeSplit: timeSplitFor('custom'),
      byType: Object.fromEntries(REPORT_TYPES.map((k) => [k.key, { started: byType[k.key].started.custom, finished: byType[k.key].finished.custom }])),
      efficiency: efficiencyOf('custom'),
      startedBy: columnOf(startedBy, 'custom'),
      notFinished: columnOf(notFinished, 'custom'),
      growth: { started: growthOfCustom('started'), finished: growthOfCustom('finished') },
      outcomes,
      // By when the run finished; the Type picker is about tickets, so it does not narrow these.
      suggestions: suggestionFigures(projects.flatMap((p) => store.suggestUse(p.slug)).filter((r) => within(customWindow, Date.parse(r.at)))),
      lists: { tasks: listOf(doneRows), features: listOf(featureRows) },
    };
  };
  return {
    project: project == null ? null : projects[0].slug,
    projectName: project == null ? null : projects[0].name,
    ranges: REPORT_RANGES.map(({ key, label }) => ({ key, label })),
    finished: fixed(finished),
    started: fixed(started),
    open: openStages.map((name) => ({ status: name, count: open.get(statusOf(name)), colour: colours[statusOf(name)] ?? null })),
    flow: Object.fromEntries(REPORT_RANGES.map((r) => [r.key, flowFigures(flows[r.key])])),
    humanHours: Object.fromEntries(REPORT_RANGES.map((r) => [r.key, humanHoursOf(r.key, r.days ?? allTimeDays)])),
    waitingNow,
    type,
    types: REPORT_TYPES.map(({ key, label }) => ({ key, label })),
    byType: Object.fromEntries(REPORT_TYPES.map((k) => [k.key, { started: fixed(byType[k.key].started), finished: fixed(byType[k.key].finished) }])),
    efficiency: Object.fromEntries(REPORT_RANGES.map((r) => [r.key, efficiencyOf(r.key)])),
    starters: REPORT_STARTERS.map(({ key, label }) => ({ key, label })),
    startedBy: Object.fromEntries(Object.entries(startedBy).map(([k, counts]) => [k, fixed(counts)])),
    endings: REPORT_NOT_FINISHED.map(({ key, label }) => ({ key, label })),
    notFinished: Object.fromEntries(Object.entries(notFinished).map(([k, counts]) => [k, fixed(counts)])),
    conflicts: conflictsOf(store, projects),
    ...(custom ? { custom: customAnswer() } : {}),
    growthPeriods: GROWTH_PERIODS.map(({ key, label }) => ({ key, label })),
    growth: Object.fromEntries(GROWTH_PERIODS.map((g) => {
      const start = now - 2 * g.days * DAY_MS;
      const figure = (kind) => growthFigure(growthCounts[g.key][kind].current, growthCounts[g.key][kind].previous, { firstFiled, start });
      return [g.key, { started: figure('started'), finished: figure('finished') }];
    })),
    timeSplit: Object.fromEntries(REPORT_RANGES.map((r) => [r.key, timeSplitFor(r.key)])),
  };
}
