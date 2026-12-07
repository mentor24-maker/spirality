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
 *    review finished with) and every ticket sent back more than once.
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
import { stepsOfEvents, stageStretches, stageMedians, mountainMidnight } from './pageData-reporting.mjs';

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

/**
 * The digest, as `{ week, title, quiet, body }`. `tickets` is the project's
 * tickets now (noticeboards are left out here); `histories` maps a ticket id
 * to its events, oldest first; `at` is when it is written (ISO), the moment
 * a still-open stretch is measured to; `reportingUrl` is the Reporting page.
 */
export function buildDigest({ project, week, from, to, tickets, histories, at, reportingUrl }) {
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

  const title = reportTitle({ from, to });
  const rate = reviewed ? `${sentBack} of ${reviewed} reviews sent back` : 'no reviews finished';
  const link = `Detail: ${reportingUrl}`;
  const head = `# Weekly Digest, ${title}`;
  if (!slow.length && !repeats.length) {
    return {
      week, title, quiet: true,
      body: `Weekly Digest, ${title}: nothing unusual in ${project.name}. No stage ran over ${OVER_MEDIAN} times its median and no ticket was sent back more than once (${rate}).\n\n${link}\n`,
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
      const digest = buildDigest({ project, ...due, tickets, histories, at, reportingUrl: reportingUrlOf(slug) });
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
