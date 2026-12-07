/**
 * The weekly digest of outliers, posted on each project's bus (SP-524).
 *
 * Dane used to find a slow stage or a ticket sent back twice by noticing it.
 * Every Monday (Mountain time) the tracker now posts one comment on the
 * project's "Team chat" ticket naming, for the week just ended:
 *
 *  - every ticket that spent more than 3 times the project's median in one
 *    machine stage (Requested, Rework, Queued, Building, In review), by id,
 *    exact title, stage and how long, a ticket still sitting in the stage
 *    included, so one stuck in Building or In review shows up here;
 *  - the send-back rate (tickets review sent to Rework, out of the tickets
 *    review finished with) and every ticket sent back more than once;
 *  - per lane, the failed passes and time-limit stops the tracker holds a
 *    record of (SP-526): lane failure notes and "Time limit" notes on
 *    tickets, and failed-pass ALARMs on the bus. These are floors, and the
 *    digest says so; a count with no record is never printed as 0;
 *  - the tickets that used the most Claude tokens, with their models, from
 *    the API usage rows. Tokens only: the record holds no dollars.
 *
 * A quiet week is one line, so silence always means the digest itself broke.
 * It is a plain post, never an `ALARM:`, and costs no Claude quota: it reads
 * what the tracker already holds.
 *
 * Dane's two stages (Needs Your Input, Ready to Launch) are left out: the
 * `stale-answer` and `stale-ready` alarms already watch them, and how long
 * he took is his to know, not an outlier of the loop.
 *
 * The pure half (buildDigest) takes everything as arguments, with no clock
 * and no network; postDueDigests is the one function that reads and writes
 * the store, in the Dev Progress Reports' pattern (tracker/progressReport.mjs):
 * the same Monday-to-Sunday week, run at start-up and every hour after.
 */
import loopStatuses from '../lib/loopStatuses.js';
import loopNoticeboards from '../lib/loopNoticeboards.js';
import trackerBus from '../lib/trackerBus.js';
import { dueWeek, mountainDate, reportTitle, dayLabel, addDays } from './progressReport.mjs';
import passTimeout from '../lib/passTimeout.js';
import { stepsOfEvents, stageStretches, stageMedians, mountainMidnight, isFailureNote } from './pageData-reporting.mjs';

const { REQUESTED, REWORK, QUEUED, BUILDING, IN_REVIEW, DISPLAY } = loopStatuses;
const { workTickets } = loopNoticeboards;

/** A stretch counts when it ran past this many times its stage's median. */
export const OVER_MEDIAN = 3;
/** A stage's median is trusted only from this many finished stretches. */
export const MIN_SAMPLE = 3;
/** A stretch shorter than this is never named, however small the median is. */
export const MIN_STRETCH_MS = 60 * 60 * 1000;
/** The most slow stretches listed; the rest are counted. */
export const MAX_LISTED = 10;

/** The most tickets the quota section names. */
export const MAX_COSTLY = 5;

/** The lane a failure note names (`<lane> FAILED:`); a bare `FAILED:` names none. */
const NOTE_LANE = /^[ \t]*(?:\*\*)?(?:([a-z][\w-]*) (?:FAILED|GAVE UP):|FAILED:)/m;
/** The lane and time of a time-limit note (lib/passTimeout.js timeoutNote). */
const STOP_NOTE = new RegExp(`^\\s*${passTimeout.TIMEOUT_MARK} a /([\\w-]+) pass was stopped`);
/**
 * A failed-pass ALARM (lib/watchdogPosts.js renderFailurePost). One carrying
 * another project's label before the siren (SP-514) does not match.
 */
const FAILED_ALARM = /^ALARM: 🚨 \*\*([\w-]+) FAILED on [^*\n]+\*\*, exit status (\d+|\?)/m;
/** The exit a pass stopped at the time limit ends with. */
const TIME_LIMIT_EXIT = '124';

const PASS_CAVEAT = 'These are minimums, not totals: a failed pass does not always leave a note on a ticket, '
  + 'a time limit is noted on a ticket only when the pass held one, and the bus alarm is said at most once every 6 hours per lane. '
  + 'The same failure can appear in more than one of these counts.';

/** The stages the digest watches: the machine's, in the order a ticket meets them. */
export const WATCHED_STAGES = Object.freeze([REQUESTED, QUEUED, BUILDING, IN_REVIEW, REWORK]);

const HOUR_MS = 60 * 60 * 1000;

/** A length of time as people say it: "5 hours", "3.5 days". */
export function lengthOf(ms) {
  const hours = ms / HOUR_MS;
  if (hours < 2) {
    const n = Math.max(1, Math.round(ms / 60000));
    return `${n} minute${n === 1 ? '' : 's'}`;
  }
  if (hours < 48) {
    const n = Math.max(1, Math.round(hours));
    return `${n} hour${n === 1 ? '' : 's'}`;
  }
  const days = Math.round((hours / 24) * 10) / 10;
  return `${days} days`;
}

/** A ticket as a list line: id and exact name, the name's line breaks flattened. */
const nameOf = (t) => `${t.id} ${String(t.name).replace(/\s+/g, ' ').trim()}`;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What the week's records say about passes: one line per lane, naming only
 * the counts that have a record. `notes` are machine comments on work
 * tickets, `alarms` machine comments on the bus, each `{ body, at }`.
 */
function passLines(notes, alarms, inWeek) {
  const lanes = new Map();
  const add = (lane, key) => {
    const row = lanes.get(lane) ?? { failed: 0, stopped: 0, alarmed: 0, alarmedStops: 0 };
    row[key] += 1;
    lanes.set(lane, row);
  };
  for (const c of notes) {
    if (!inWeek(c.at)) continue;
    const stop = STOP_NOTE.exec(c.body);
    if (stop) add(stop[1], 'stopped');
    else if (isFailureNote(c.body)) add(NOTE_LANE.exec(c.body)?.[1] ?? 'lane not named', 'failed');
  }
  for (const c of alarms) {
    const m = inWeek(c.at) && FAILED_ALARM.exec(c.body);
    if (m) add(m[1], m[2] === TIME_LIMIT_EXIT ? 'alarmedStops' : 'alarmed');
  }
  return [...lanes].sort(([a], [b]) => a.localeCompare(b)).map(([lane, n]) => `- ${lane}: ${[
    n.failed && `${plural(n.failed, 'failure note')} on tickets`,
    n.stopped && `${plural(n.stopped, 'time-limit stop')} noted on tickets`,
    n.alarmed && `${plural(n.alarmed, 'failed-pass alarm')} on the bus`,
    n.alarmedStops && `${plural(n.alarmedStops, 'time-limit alarm')} on the bus`,
  ].filter(Boolean).join(', ')}`);
}

/**
 * The week's Claude tokens per ticket, most first, each with its models
 * (most used first); `noTicket` sums the rows naming none. `far` is whether
 * any ticket used over OVER_MEDIAN times the median ticket, or null when
 * there are too few tickets to have a typical one.
 */
function quotaOf(usage, inWeek) {
  const byTicket = new Map();
  let noTicket = 0;
  let rows = 0;
  for (const u of usage) {
    if (!inWeek(u.at)) continue;
    rows += 1;
    if (!u.ticket) { noTicket += u.total; continue; }
    const id = u.ticket.toUpperCase();
    const t = byTicket.get(id) ?? { id, total: 0, models: new Map() };
    t.total += u.total;
    t.models.set(u.model, (t.models.get(u.model) ?? 0) + u.total);
    byTicket.set(id, t);
  }
  const tickets = [...byTicket.values()]
    .sort((a, b) => b.total - a.total || a.id.localeCompare(b.id))
    .map((t) => ({ ...t, models: [...t.models].sort((a, b) => b[1] - a[1]).map(([model]) => model) }));
  let far = null;
  if (tickets.length >= MIN_SAMPLE) {
    const mid = (tickets.length - 1) / 2;
    const median = (tickets[Math.floor(mid)].total + tickets[Math.ceil(mid)].total) / 2;
    far = tickets[0].total > OVER_MEDIAN * median;
  }
  return { rows, tickets, noTicket, far };
}

const tokens = (n) => `${n.toLocaleString('en-US')} tokens`;

/**
 * The digest, as `{ week, title, quiet, body }`. `tickets` is the project's
 * tickets now (noticeboards are left out here); `histories` maps a ticket id
 * to its events, oldest first; `at` is when it is written (ISO), the moment
 * a still-open stretch is measured to; `reportingUrl` is the Reporting page.
 * `notes` and `alarms` are what passLines reads, `usage` the project's API
 * usage rows, and `names` maps a ticket id that is not in `tickets` (moved
 * away, say) to its name.
 */
export function buildDigest({ project, week, from, to, tickets, histories, at, reportingUrl, notes = [], alarms = [], usage = [], names = new Map() }) {
  const startMs = mountainMidnight(from);
  const endMs = mountainMidnight(addDays(to, 1));
  // An open stretch is measured only to the end of the week, so a digest that
  // posts late still describes its own week.
  const measureTo = Math.min(Date.parse(at), endMs);
  const work = workTickets(tickets);

  const steps = new Map(work.map((t) => [t.id, stepsOfEvents(histories.get(t.id) ?? [])]));
  const stretches = new Map(work.map((t) => [t.id, stageStretches(steps.get(t.id))]));
  const medians = stageMedians([...stretches.values()]);

  // Slow stretches: closed in the week, or still open now.
  const slow = [];
  for (const t of work) {
    for (const s of stretches.get(t.id)) {
      if (!WATCHED_STAGES.includes(s.stage)) continue;
      const m = medians.get(s.stage);
      if (!m || m.count < MIN_SAMPLE || !m.median) continue;
      if (s.start >= endMs) continue;
      if (s.end != null && s.end < startMs) continue;
      // A stretch that closed after the week ended was still open at its end.
      const open = s.end == null || s.end >= endMs;
      const length = (open ? Math.min(s.end ?? measureTo, endMs) : s.end) - s.start;
      if (length < MIN_STRETCH_MS || length <= OVER_MEDIAN * m.median) continue;
      slow.push({ ticket: t, stage: s.stage, length, median: m.median, open });
    }
  }
  slow.sort((a, b) => b.length / b.median - a.length / a.median);

  // Send-backs: a move from In review into Rework; "reviewed" is any move out of In review.
  let reviewed = 0;
  let sentBack = 0;
  const repeats = [];
  for (const t of work) {
    const list = steps.get(t.id);
    let total = 0;
    let inWeek = 0;
    list.forEach(([when, status], i) => {
      if (i === 0 || when >= endMs || loopStatuses.statusOf(list[i - 1][1]) !== IN_REVIEW) return;
      const back = loopStatuses.statusOf(status) === REWORK;
      if (back) total += 1;
      if (when >= startMs && when < endMs) {
        reviewed += 1;
        if (back) { sentBack += 1; inWeek += 1; }
      }
    });
    if (inWeek > 0 && total > 1) repeats.push({ ticket: t, count: total });
  }
  repeats.sort((a, b) => b.count - a.count || a.ticket.number - b.ticket.number);

  const inWeek = (when) => Date.parse(when) >= startMs && Date.parse(when) < endMs;
  const passes = passLines(notes, alarms, inWeek);
  const quota = quotaOf(usage, inWeek);

  const title = reportTitle({ from, to });
  const rate = reviewed ? `${sentBack} of ${reviewed} reviews sent back` : 'no reviews finished';
  const link = `Detail: ${reportingUrl}`;
  const head = `# Weekly Digest, ${title}`;
  if (!slow.length && !repeats.length && !passes.length && !quota.far) {
    const quotaSaid = !quota.rows
      ? 'No Claude usage was recorded, so quota could not be checked.'
      : quota.far === null
        ? `Under ${MIN_SAMPLE} tickets recorded Claude usage, so none could be compared.`
        : `No ticket used over ${OVER_MEDIAN} times the week's median Claude tokens.`;
    return {
      week, title, quiet: true,
      body: `Weekly Digest, ${title}: nothing unusual in ${project.name}. No stage ran over ${OVER_MEDIAN} times its median, no ticket was sent back more than once (${rate}) and no failed or stopped pass was recorded. ${quotaSaid}\n\n${link}\n`,
    };
  }
  const parts = [head, `${project.name}, ${title}.`];
  parts.push(`## Slow Stages (${slow.length})`);
  parts.push(slow.length
    ? [
      ...slow.slice(0, MAX_LISTED).map((x) => `- ${nameOf(x.ticket)}: ${DISPLAY[x.stage]} for ${lengthOf(x.length)}${x.open ? ', still there at the week\'s end' : ''} (median ${lengthOf(x.median)})`),
      ...(slow.length > MAX_LISTED ? [`- and ${slow.length - MAX_LISTED} more`] : []),
    ].join('\n')
    : `No stage ran over ${OVER_MEDIAN} times its median.`);
  parts.push(`## Send-Backs (${rate})`);
  parts.push(repeats.length
    ? repeats.map((r) => `- ${nameOf(r.ticket)}: sent back ${r.count} times`).join('\n')
    : 'No ticket was sent back more than once.');
  parts.push('## Failed and Stopped Passes');
  parts.push(passes.length ? passes.join('\n') : 'No failed or stopped pass was recorded.');
  parts.push(PASS_CAVEAT);
  parts.push('## Claude Quota by Ticket');
  if (!quota.rows) {
    parts.push('No Claude usage was recorded for this week, so quota could not be counted.');
  } else {
    const known = new Map(tickets.map((t) => [t.id, t.name]));
    const named = (id) => nameOf({ id, name: known.get(id) ?? names.get(id) ?? '(title not found)' });
    parts.push([
      ...quota.tickets.slice(0, MAX_COSTLY).map((t) => `- ${named(t.id)}: ${tokens(t.total)} (${t.models.join(', ')})`),
      ...(quota.noTicket ? [`- No ticket named: ${tokens(quota.noTicket)}`] : []),
    ].join('\n'));
  }
  parts.push(link);
  return { week, title, quiet: false, body: `${parts.join('\n\n')}\n` };
}

/**
 * The bus a project's digest goes to: its own "Team chat" ticket, picked by
 * the rule the loops use (lib/trackerBus.js pickTeamChat: the oldest by
 * creation date); null when it has none.
 */
export function teamChatOf(store, slug) {
  const tasks = store.listTickets(slug).map((t) => ({ ...t, date_created: String(Date.parse(t.createdAt)) }));
  return trackerBus.pickTeamChat(tasks);
}

/**
 * The sign-in a project's digest is posted as: that project's own relay seat
 * (tracker/signins.mjs seatsForConfig): `relay` for the tracker's home
 * project, `<slug> relay` for any other. Never a delegate (an outside site's
 * sign-in) and never another project's seat. Null when it has none.
 */
export function authorFor(store, slug, ownProject) {
  const name = slug === ownProject ? 'relay' : `${slug} relay`;
  return store.listActors().find((a) => a.kind === 'machine' && a.name === name && !store.delegateOf(a.id)) ?? null;
}

/**
 * Post each project's due digest on its bus when none went out for that
 * week. A project with no "Team chat" ticket has no bus and gets none. The
 * week is recorded only after the comment is read back, so a post that did
 * not land is tried again at the next hourly run, and says it is late.
 * Answers `{ posted: [{ project, week }], failed: [{ project, message }] }`;
 * one project failing never stops the others.
 */
export function postDueDigests(store, { now = new Date(), projects = store.listProjects().map((p) => p.slug), reportingUrlOf, ownProject = null } = {}) {
  const due = dueWeek(now);
  const at = new Date(now).toISOString();
  const posted = [];
  const failed = [];
  for (const slug of projects) {
    try {
      const bus = teamChatOf(store, slug);
      if (!bus || store.digestSentFor(slug, due.week)) continue;
      const author = authorFor(store, slug, ownProject);
      if (!author) throw new Error(`${slug === ownProject ? 'relay' : `${slug} relay`} has no sign-in on this tracker to post as.`);
      const project = store.getProject(slug);
      if (!project) throw new Error(`no project "${slug}".`);
      const tickets = store.listTickets(slug);
      const histories = new Map(workTickets(tickets).map((t) => [t.id, store.listEvents(t.id)]));
      // Only the loops' own comments count: not a person's, and not an outside site's.
      const machines = new Set(store.listActors().filter((a) => a.kind === 'machine' && !store.delegateOf(a.id)).map((a) => a.id));
      const machineComments = (id) => store.listComments(id).filter((c) => machines.has(c.author)).map((c) => ({ body: c.body, at: c.createdAt }));
      const notes = workTickets(tickets).flatMap((t) => machineComments(t.id));
      const alarms = machineComments(bus.id);
      const usage = store.listUsage(slug);
      const here = new Set(tickets.map((t) => t.id));
      const names = new Map();
      for (const id of new Set(usage.map((u) => u.ticket?.toUpperCase()).filter((x) => x && !here.has(x)))) {
        // A ticket moved since keeps its spend under its old id, so follow the move; one that cannot be read is named as not found.
        try { const t = store.getTicket(store.movedId(id) ?? id); if (t) names.set(id, t.name); } catch { /* said as "(title not found)" */ }
      }
      const digest = buildDigest({ project, ...due, tickets, histories, at, reportingUrl: reportingUrlOf(slug), notes, alarms, usage, names });
      const today = mountainDate(now);
      const late = today > due.week ? `\nPosted late: due Monday ${dayLabel(due.week)}.\n` : '';
      const written = `${digest.body}${late}`;
      const comment = store.postComment({ ticket: bus.id, author: author.id, body: written });
      const back = store.listComments(bus.id).find((c) => c.id === comment.id);
      if (!back || back.body !== written) throw new Error(`the digest on ${bus.id} did not read back.`);
      store.recordDigestSent({ project: slug, week: due.week, at });
      posted.push({ project: slug, week: due.week });
    } catch (err) {
      failed.push({ project: slug, message: err.message });
    }
  }
  return { posted, failed };
}
