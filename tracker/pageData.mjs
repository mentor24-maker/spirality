/**
 * The data behind Dane's page (docs/TRACKER_MVP.md, "Dane's page"): what
 * waits on him, one ticket's thread with each comment's author named, the
 * projects, one project's details, one project's board, the Reporting
 * page's figures, and a search across every ticket.
 *
 * The page never decides anything itself. "Is this waiting on him?" is the
 * loop's own verdict, lib/waitingOnOperator.js, the same module `npm run
 * clickup -- waiting` reads, fed the tracker's rows in the ClickUp shape it
 * expects. "Did a machine write this?" is lib/machineComment.js, the same
 * check the relay makes. Two answers from two definitions would drift, and
 * a page that says "waiting on you" when `waiting` says otherwise is the
 * failure that module exists to remove.
 */
import waitingOnOperator from '../lib/waitingOnOperator.js';
import machineComment from '../lib/machineComment.js';
import loopStatuses from '../lib/loopStatuses.js';
import mergeOnComment from '../lib/mergeOnComment.js';
import humanHours from '../lib/humanHours.js';
import busFallback from '../lib/busFallback.js';
import pipelinePause from '../lib/pipelinePause.js';
import prFiles from '../lib/prFiles.js';
import hangupRules from '../lib/hangup.js';
import waitsOnLine from '../lib/waitsOn.js';
import paidApi from '../lib/paidApiSpend.js';
import { compareWithinStatus } from '../scripts/lib/loopStatuses.mjs';
import { GROUPS, MODELS, DEFAULT_MODEL, BY_TICKET, RELEASE_GROUP } from './pipelineControls.mjs';
import { OWN_RELEASE_LINE, rollBackTarget } from '../lib/releases.mjs';
import { STAGES } from './pipeline.mjs';
import { CLASS_FIELDS } from '../lib/ticketClass.js';
import { trailComments, visibleProjects } from './pageData-common.mjs';
import { reportsOf, completedCountOf, isFinishedTicket } from './pageData-reporting.mjs';
import { waitsForOf } from './consoleLinks.mjs';
import { productionSqlWaiting } from '../lib/healthReport.mjs';

// The Reporting page's figures and the search live in files of their own
// (SP-364), so a ticket for one page does not edit another's file; every
// importer still names pageData.mjs.
export * from './pageData-reporting.mjs';
export * from './pageData-search.mjs';

/**
 * The Tasks page's class filters (SP-345, lib/ticketClass.js): each field's
 * key, label and choices, `{ value, label }`, in the contract's order.
 */
const CLASS_FILTERS = Object.freeze(Object.entries(CLASS_FIELDS).map(([key, spec]) => Object.freeze({
  key, label: spec.label, options: spec.values.map((v) => ({ value: v, label: spec.labels[v] })),
})));

const { OPERATOR_LANE, WAITING, CANNOT_TELL, waitingVerdict, answeredLast, standingMergeWord } = waitingOnOperator;
const { isMachineComment, stripMachineMarker } = machineComment;
const { STAGE_ORDER, LIVE, QUEUED, BUILDING, REWORK, OPERATOR_HELD_STATUSES, TERMINAL_STATUSES, DISPLAY, PRIORITY_RANK, statusOf } = loopStatuses;
const { findPullRequest, isMergeCommand, isReviewVerdict, isReviewPassed } = mergeOnComment;
const { findHumanHours } = humanHours;
const { isTeamChatTask } = busFallback;
const { MOVES } = hangupRules;

/**
 * Each actor's kind ('human' or 'machine'), read once per store: an actor is
 * created with its kind and it never changes.
 */
/**
 * An actor as a comment's author. A delegate sign-in (a machine that acts for
 * a person) reads as kind `delegate`, never `machine`: the relay trusts a
 * "PR opened:" or "REVIEW: PASSED" line only from a loop (a machine author),
 * and a delegate's token lives outside this repository, so its words must
 * never carry a loop's authority.
 */
export function commentAuthorOf(store, id) {
  const actor = store.getActor(id);
  if (!actor) return null;
  const delegate = actor.kind === 'machine' ? store.delegateOf(actor.id) : null;
  return delegate ? { ...actor, kind: 'delegate', actsFor: delegate.actsFor } : actor;
}

const actorKinds = new WeakMap();
function kindOfActor(store, id) {
  if (!actorKinds.has(store)) actorKinds.set(store, new Map());
  const kinds = actorKinds.get(store);
  if (!kinds.has(id)) kinds.set(id, commentAuthorOf(store, id)?.kind ?? null);
  return kinds.get(id);
}

/**
 * A ticket's comments, each with its author's kind as `authorKind` (SP-26).
 * "Machine or Dane" is read off the author, never off a stamp, so every
 * comment the waiting verdict reads comes through here.
 */
export function commentsOf(store, ticketId) {
  return store.listComments(ticketId).map((c) => ({ ...c, authorKind: kindOfActor(store, c.author) }));
}

/**
 * A ticket and its comments in the shape waitingVerdict reads. Comments go
 * newest first: the verdict sorts by date, and two comments in the same
 * millisecond must resolve to the later one, not the earlier. `prStates`
 * (a Map, ticket id to `{ number, state }`, from the server's GitHub read,
 * SP-226) adds the ticket's pull request as the verdict's fourth fact; a
 * ticket it does not hold is judged exactly as before.
 */
function verdictInput(ticket, comments, prStates = null) {
  const pr = prStates?.get(ticket.id);
  return {
    ...(pr ? { pr } : {}),
    task: {
      status: { status: ticket.status },
      assignees: ticket.assignee == null ? [] : [{ id: ticket.assignee }],
    },
    comments: comments.slice().reverse().map((c) => ({
      id: c.id,
      // A reply's thread, so a spent answer (the relay's done reply under
      // it) is read here the way the relay reads it (SP-302).
      parent: c.parent ?? null,
      user: { id: c.author, kind: c.authorKind ?? null },
      comment_text: c.body,
      date: String(Date.parse(c.createdAt)),
    })),
  };
}

/**
 * The pull request the page asks GitHub about for one ticket (SP-226), or
 * null: only a ticket in the operator's two statuses, and only the PR its
 * trail records (findPullRequest, the one a merge would act on). `repo` is
 * the repository to ask, `owner/name`: the PR address's own, when it is the
 * project's repository or the project names none. A PR in another
 * repository than the project's gets `repo: null`, which is never asked and
 * reads as "could not check", the door's rule (scripts/clickup.mjs,
 * livePrState).
 */
export function prToCheck(store, ticket) {
  if (!ticket || !OPERATOR_LANE.includes(ticket.status)) return null;
  const found = findPullRequest(trailComments(store, ticket.id));
  if (!found) return null;
  const own = `${found.owner}/${found.repo}`;
  const projectRepo = store.getProject(ticket.project)?.repo ?? null;
  const same = !projectRepo || projectRepo.toLowerCase() === own.toLowerCase();
  return { ticket: ticket.id, number: found.number, repo: same ? own : null };
}

/** Every pull request prToCheck names, across every project `only` lets through. */
export function prsToCheck(store, { only = null } = {}) {
  const out = [];
  for (const project of visibleProjects(store, only)) {
    for (const status of OPERATOR_LANE) {
      for (const ticket of store.listTickets(project.slug, { status })) {
        const pr = prToCheck(store, ticket);
        if (pr) out.push(pr);
      }
    }
  }
  return out;
}

/**
 * Is this ticket held up by a lane that keeps failing (SP-228)? On 11/11
 * SP-207 showed "Your move: Merge" for 12.5 hours after Dane had said
 * "merge", because the relay could not reach GitHub.
 *
 * `lanes` maps a job (`relay`, `loop-build`, ...) to its stage in GET
 * /pipeline's answer (tracker/pipeline.mjs, SP-218), for the ticket's own
 * project; null when this tracker reads no logs for it, and then never.
 *
 * - One of his two statuses: held up only when the loop's own verdict
 *   (waitingVerdict) says it is NOT waiting on him and his comment is the
 *   newest word (answeredLast: a teammate's, too, in Needs your input,
 *   SP-302), so the relay owes the next move. A
 *   ticket that truly waits on him is never held up, whatever is failing:
 *   hiding a real wait would be worse than today.
 * - Requested, Queued, Rework, In review: held up when the lane that acts
 *   next (NEXT_LANE, the Console view's table) is failing. Building is not
 *   one: a pass is on it, and one that died is handed back by the next.
 *
 * Answers `{ stage, job, reason, since }` (the stage's name, its job, one
 * of pipeline.mjs's FAILING_REASONS, and when its first failed pass began,
 * as given), or null. `prStates` is the same live pull-request map the
 * verdict takes elsewhere (SP-226), so both read one answer.
 */
export function heldUpBy(ticket, comments, operatorId, lanes, prStates = null) {
  if (!lanes || !ticket) return null;
  return whoseMove(ticket, comments, { operatorId, prStates, lanes }).heldUp;
}

/**
 * Whose move a ticket is, worked out once (SP-419): every page that asks
 * "is it Dane's move?" (the Console, the bell and Waiting on You through
 * waitingFor, the mlist page, the ticket page, the Tasks page) takes its
 * answer from here, so no two of them can build the verdict's input
 * differently. `comments` is commentsOf's answer for the ticket.
 *
 * `operatorId` is the project's operator; `viewerId` (default
 * `operatorId`) is the person the verdict is asked for, the signed-in
 * reader on the Tasks page and Waiting on You. `prStates` is the server's
 * GitHub read (SP-226); `lanes` is the ticket's project's lanes
 * (lanesOf), or null.
 *
 * - `verdict`, `why`: the loop's own verdict (waitingVerdict) for the
 *   viewer, WAITING, NOT_WAITING or CANNOT_TELL; null (and `why` null) for
 *   a ticket in none of the operator's two statuses, or with no viewer.
 * - `waiting`: `verdict === WAITING`.
 * - `answerIn`: his answer is in. The ticket sits in one of his two
 *   statuses and his own comment is the newest word on it, so the relay
 *   owes the next move (SP-93); in Needs your input a teammate's reply
 *   counts too (SP-302). Rules 1 and 1b of waitingVerdict (answeredLast).
 * - `mergeStands`: his merge word still stands (SP-285). A Ready to launch
 *   ticket on which he has said a merge phrase since the newest review
 *   PASS: the relay keeps re-trying that merge, so the page shows no Merge
 *   button and no "Your move" for it, even after a machine note has become
 *   the newest comment. Rule 3b of waitingVerdict (standingMergeWord).
 * - `heldUp`: heldUpBy's answer (SP-228); null with no `lanes`.
 */
export function whoseMove(ticket, comments, { operatorId = null, viewerId = operatorId, prStates = null, lanes = null } = {}) {
  const inLane = OPERATOR_LANE.includes(ticket.status);
  const input = verdictInput(ticket, comments, prStates);
  const judged = new Map();
  const judge = (id) => {
    if (!judged.has(id)) judged.set(id, waitingVerdict(input, { operatorId: id }));
    return judged.get(id);
  };
  const result = viewerId != null && inLane ? judge(viewerId) : null;
  const answerIn = operatorId != null && inLane
    && answeredLast(input.comments, { operatorId, status: ticket.status });
  const mergeStands = operatorId != null && ticket.status === 'ready to launch'
    && Boolean(standingMergeWord(input.comments, { operatorId }));
  let heldUp = null;
  if (lanes) {
    let job = null;
    if (inLane) {
      if (operatorId != null && judge(operatorId).verdict !== WAITING && (answerIn || mergeStands)) job = 'relay';
    } else if (NEXT_LANE.has(ticket.status)) {
      job = laneOf(NEXT_LANE.get(ticket.status)).job;
    }
    const stage = job ? lanes.get(job) : null;
    if (stage && stage.failing === true) {
      heldUp = { stage: stage.name, job, reason: stage.failingReason ?? 'keeps failing', since: stage.failingSince ?? null };
    }
  }
  return {
    verdict: result?.verdict ?? null,
    why: result?.why ?? null,
    waiting: result?.verdict === WAITING,
    answerIn: Boolean(answerIn),
    mergeStands,
    heldUp,
  };
}

/** `pipeline` (`{ slug, stages }`) as heldUpBy's lanes for `slug`; null for another project or none. */
function lanesOf(pipeline, slug) {
  if (!pipeline?.stages || pipeline.slug !== slug) return null;
  return new Map(pipeline.stages.map((s) => [s.job, s]));
}

/**
 * The bus count in the page's header (Dane's choice D on the bus ticket): every
 * "Team chat" ticket (lib/busFallback.js, by its name) on a project `only`
 * lets through, with how many of its comments `actorId` has not seen
 * (store.unseenCount: newer than their seen mark, never their own). Only
 * tickets with something unseen are listed, most unseen first; `total` adds
 * them up.
 */
export function busUnseen(store, actorId, { only = null } = {}) {
  const unseen = [];
  for (const project of visibleProjects(store, only)) {
    for (const ticket of store.listTickets(project.slug)) {
      if (!isTeamChatTask(ticket)) continue;
      const count = store.unseenCount({ actor: actorId, ticket: ticket.id });
      if (count > 0) unseen.push({ id: ticket.id, name: ticket.name, project: project.slug, projectName: project.name, count });
    }
  }
  unseen.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return { total: unseen.reduce((n, t) => n + t.count, 0), unseen };
}

/**
 * Every ticket in the operator's two statuses, across every project `only`
 * lets through (visibleProjects), with the loop's verdict for `operatorId`.
 * `prStates` is the server's read of each one's pull request (SP-226,
 * verdictInput), so a ticket whose PR is merged or closed drops off.
 * `waiting` holds the WAITING ones;
 * `unsure` holds the ones the verdict cannot decide (his status, but not
 * assigned to him), so a half-finished hand-off is shown, never dropped.
 * Both newest first, by the ticket's last change.
 *
 * `pipeline` (`{ slug, stages }`, GET /pipeline's answer and the project
 * whose logs it read) leaves out a ticket held up by a failing lane
 * (heldUpBy, SP-228), so the bell does not count it while the lane fails.
 *
 * `productionSql` is one row per project whose "Production SQL" health report
 * is an alarm (lib/healthReport.mjs productionSqlWaiting), fresh or stale. It
 * counts as waiting on the person but is no ticket, so no status changes; the
 * page adds its length to the count. `now` is the clock, for the stale rule.
 */
export function waitingFor(store, operatorId, { only = null, pipeline = null, prStates = null, now = Date.now() } = {}) {
  const waiting = [];
  const unsure = [];
  const productionSql = [];
  for (const project of visibleProjects(store, only)) {
    const sql = productionSqlWaiting(store.healthReports(project.slug), now);
    if (sql) productionSql.push({ project: project.slug, projectName: project.name, projectLogo: project.logo ?? null, ...sql });
    const lanes = lanesOf(pipeline, project.slug);
    for (const status of OPERATOR_LANE) {
      for (const ticket of store.listTickets(project.slug, { status })) {
        const result = whoseMove(ticket, commentsOf(store, ticket.id), { operatorId: project.operator, viewerId: operatorId, prStates, lanes });
        if (result.heldUp) continue;
        const row = {
          id: ticket.id,
          project: project.slug,
          projectName: project.name,
          // The project's logo address, or null; the page draws it only through logoOf, which takes http(s) alone.
          projectLogo: project.logo ?? null,
          status: ticket.status,
          name: ticket.name,
          updatedAt: ticket.updatedAt,
          why: result.why,
        };
        if (result.verdict === WAITING) waiting.push(row);
        else if (result.verdict === CANNOT_TELL) unsure.push(row);
      }
    }
  }
  const newestFirst = (a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);
  return { waiting: waiting.sort(newestFirst), unsure: unsure.sort(newestFirst), productionSql };
}

/**
 * One ticket with its comments oldest first, each carrying its author's name
 * and kind, and `machine`: true when a machine actor wrote it, or when it
 * carries the machine stamp (a loop posting under Dane's own token). The
 * stamp line itself is taken off the shown text; `machine` says it instead.
 * `answerIn` says his answer is in (whoseMove). `heldUp` says a failing
 * lane owes the next move (heldUpBy, SP-228), from `pipeline` (`{ slug,
 * stages }`), or null. `pullRequestState`, there only when `prStates` holds
 * the ticket (SP-226), is `{ number, state }`, state OPEN, MERGED, CLOSED or
 * null for could not check. `waitingOnOperator` is whoseMove's verdict for the
 * project's operator, which the page does not draw. Null when there is no such ticket.
 */
export function threadOf(store, ticketId, { pipeline = null, prStates = null } = {}) {
  const ticket = store.getTicket(ticketId);
  if (!ticket) return null;
  const project = store.getProject(ticket.project);
  const actors = new Map();
  const actor = (id) => {
    if (!actors.has(id)) actors.set(id, commentAuthorOf(store, id) ?? { id, kind: 'unknown', name: `actor ${id}` });
    return actors.get(id);
  };
  // A delegate's author also names the person it acts for (SP-522); any other author is left exactly as it was.
  const delegateNamed = (a) => (a.kind === 'delegate' ? { ...a, actsFor: { id: a.actsFor, name: store.getActor(a.actsFor)?.name ?? `actor ${a.actsFor}` } } : a);
  const comments = store.listComments(ticket.id).map((c) => {
    const author = delegateNamed(actor(c.author));
    // Machine or not is the author's kind (SP-26). A stamp line on a comment
    // imported from ClickUp is history, and is only taken off for display.
    return {
      id: c.id,
      parent: c.parent,
      author,
      machine: author.kind === 'machine',
      body: isMachineComment(c.body) ? stripMachineMarker(c.body) : c.body,
      createdAt: c.createdAt,
    };
  });
  const move = whoseMove(ticket, commentsOf(store, ticket.id), { operatorId: project?.operator ?? null, prStates, lanes: lanesOf(pipeline, ticket.project) });
  return {
    ...ticket,
    projectName: project?.name ?? ticket.project,
    assignee: ticket.assignee == null ? null : actor(ticket.assignee),
    // The one person the ticket may be assigned to, for the ticket page's picker.
    operator: namedActor(store, project?.operator),
    comments,
    answerIn: move.answerIn,
    mergeStands: move.mergeStands,
    heldUp: move.heldUp,
    // SP-419: the same verdict the Console and Waiting on You read, for the parity test; the page does not draw it.
    waitingOnOperator: move.waiting,
    pullRequest: findPullRequest(trailComments(store, ticket.id))?.url ?? null,
    // SP-226: its live state on GitHub, for the Merge button. Absent when it was not asked.
    ...(prStates?.has(ticket.id) ? { pullRequestState: prStates.get(ticket.id) } : {}),
    sharedFiles: sharedFilesOf(store, ticket),
    // The ticket's topics, `{ id, name }`, alphabetical, and the project's to
    // pick from, the same shapes as boardOf's rows and its `topics`, for the
    // Change panel's Topics row.
    topics: store.ticketTopicsOf(ticket.project).get(ticket.id) ?? [],
    projectTopics: projectTopicsOf(store, ticket.project),
  };
}

/** A project's topics as `{ id, name }`, alphabetical (case aside), then by id. */
function projectTopicsOf(store, project) {
  return store.listTopics(project)
    .map((t) => ({ id: t.id, name: t.name }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id);
}

/**
 * The other open pull requests on the ticket's project that change any of
 * the files its own open pull request changes (lib/prFiles.js), as
 * `[{ ticket, ticketName, number, url, files }]`, files being the shared
 * ones; empty when it has no record or shares nothing.
 */
export function sharedFilesOf(store, ticket) {
  const records = store.prFiles(ticket.project);
  const seen = new Map();
  for (const own of records.filter((r) => r.ticket === ticket.id)) {
    for (const s of prFiles.sharedWith(records, own.files, { ticket: ticket.id })) {
      const had = seen.get(s.number);
      if (had) { had.files = [...new Set([...had.files, ...s.files])].sort(); continue; }
      const other = records.find((r) => r.number === s.number);
      seen.set(s.number, {
        ticket: s.ticket,
        ticketName: store.getTicket(s.ticket)?.name ?? null,
        number: s.number,
        url: `https://github.com/${other.repo}/pull/${s.number}`,
        files: s.files,
      });
    }
  }
  return [...seen.values()].sort((a, b) => a.number - b.number);
}

/** An actor by id and name, or null for none; one that is gone is named by its id. */
function namedActor(store, id) {
  if (id == null) return null;
  return { id, name: store.getActor(id)?.name ?? `actor ${id}` };
}

/**
 * Every project, for the Projects screen: slug, name, ticket-id prefix, web
 * address, logo, owner by name and GitHub repository (each null when it has none), and how many
 * of its tickets are open (any status but Live), how many are completed (the Overview page's Tasks Completed, All Time; only with `withCompleted`), its operator by name
 * (null when it has none) and its members `{ id, name }`, in the store's order.
 * `only` narrows it to the projects the reader may see (visibleProjects).
 */
export function projectsList(store, { only = null, withCompleted = false } = {}) {
  return visibleProjects(store, only).map((p) => ({
    slug: p.slug,
    name: p.name,
    prefix: p.prefix,
    url: p.url,
    logo: p.logo,
    owner: namedActor(store, p.owner),
    repo: p.repo,
    open: store.listTickets(p.slug, { open: true }).length,
    // Only when asked for: the count reads every finished ticket's history, and every page reads this list.
    ...(withCompleted ? { completed: completedCountOf(store, p.slug) } : {}),
    // The Projects page's Members column: who is on it, and who may not be taken off.
    operator: namedActor(store, p.operator),
    members: (store.listMembers(p.slug) ?? []).map(({ id, name }) => ({ id, name })),
  }));
}

/**
 * One project's details page: its slug, name, ticket-id prefix, its
 * operator by name (null when it has none), its web address, logo, owner
 * by name, GitHub repository and overview, its own Markdown words for its
 * Overview page (each null when it has none), how many tickets are open, and
 * a count for each of the eight statuses in the contract's STAGE_ORDER, the
 * board's own column order. Null when there is no such project.
 *
 * `withAlerts` adds its alert email and phone (each null when it has none)
 * and its Hand-Over Email switch, for a person's Edit project form; a loop's
 * answer never carries them.
 */
export function projectDetailsOf(store, slug, { withAlerts = false } = {}) {
  const project = store.getProject(slug);
  if (!project) return null;
  const counts = new Map(STAGE_ORDER.map((name) => [statusOf(name), 0]));
  for (const ticket of store.listTickets(project.slug)) {
    if (counts.has(ticket.status)) counts.set(ticket.status, counts.get(ticket.status) + 1);
  }
  return {
    slug: project.slug,
    name: project.name,
    prefix: project.prefix,
    operator: namedActor(store, project.operator),
    url: project.url,
    logo: project.logo,
    owner: namedActor(store, project.owner),
    repo: project.repo,
    overview: project.overview,
    open: store.listTickets(project.slug, { open: true }).length,
    statuses: STAGE_ORDER.map((name) => ({ status: name, count: counts.get(statusOf(name)) })),
    members: store.listMembers(project.slug),
    ...(withAlerts ? { alertEmail: project.alertEmail, alertPhone: project.alertPhone, handOverEmail: project.handOverEmail, supabaseUrl: project.supabaseUrl } : {}),
  };
}

/**
 * One project's Overview page: what its Details page says (projectDetailsOf,
 * without the alerts and members, its `overview` text included), and `metrics`, its key figures, each read
 * from the Reporting page's own answer for the project (reportsOf), never
 * counted a second way, so the two pages cannot disagree:
 *  - completed: tickets finished (entered Live and still there, not closed
 *    as Won't Do, Duplicate or Test), `{ all, month }`;
 *  - waitingNow: tickets in Needs your input or Ready to launch now;
 *  - month: the Last 30 Days flow, `{ finished, medianToLive, counted,
 *    sentBack, sentBackShare }`: the median ms from first Queued to Live
 *    (null when none counted), how many of the finished were counted in it,
 *    and how many went to Rework at least once, with their share (null when
 *    none finished).
 * Stage counts are the Details page's `statuses` and `open`. Null when there
 * is no such project.
 */
export function projectOverviewOf(store, slug, { now = Date.now() } = {}) {
  const details = projectDetailsOf(store, slug);
  if (!details) return null;
  const reports = reportsOf(store, { project: details.slug, now });
  const flow = reports.flow.month;
  const shown = { ...details };
  delete shown.members;
  return {
    ...shown,
    metrics: {
      completed: { all: reports.finished.all, month: reports.finished.month },
      waitingNow: reports.waitingNow,
      month: {
        finished: flow.finished,
        medianToLive: flow.timeToFinish.median,
        counted: flow.timeToFinish.counted,
        sentBack: flow.sentBack.count,
        sentBackShare: flow.sentBack.share,
      },
    },
  };
}

/** A stored ticket in the ClickUp shape the door's comparator (compareWithinStatus) reads. */
const queueShapeOf = (t) => ({
  priority: t.priority ? { priority: t.priority } : null,
  date_created: String(Date.parse(t.createdAt)),
  place: t.place ?? null,
});

/**
 * One project's board: the eight statuses as columns, left to right in the
 * contract's STAGE_ORDER, each holding its tickets in the order `npm run
 * clickup -- queue --status <S>` prints them. The order is the door's own
 * comparator (compareWithinStatus: priority, then place, then oldest), fed each ticket
 * in the ClickUp shape it reads, so the board and `queue` cannot disagree.
 * The list view draws the same object as rows, so each ticket also carries
 * its assignee's name, its last change, and its pull request's address (or
 * null). The pull request is the merge step's own answer, findPullRequest
 * over the ticket's comments, so the list's link and the PR a "merge" would
 * act on cannot differ. `answerIn` says his answer is in (whoseMove, the
 * same as the ticket page). `waiting` says the ticket waits on `viewerId`,
 * the person signed in: the same verdict, for the same person, that puts it
 * on their Waiting on You page (waitingFor), so the list's clock and that
 * page cannot disagree (SP-201); `prStates` is the same GitHub read that page
 * gets (SP-226). With no `viewerId`, never. Null when there is no such project.
 */
export function boardOf(store, slug, { viewerId = null, prStates = null, liveCountOnly = false, hangups = null } = {}) {
  const project = store.getProject(slug);
  if (!project) return null;
  const byStatus = new Map(STAGE_ORDER.map((name) => [statusOf(name), []]));
  // With `liveCountOnly` (All Projects), the Live column is its count and no
  // tickets: Live is most of every project's tickets, and drawing them all
  // froze the page once. Its tickets are counted, never read further.
  let liveCount = 0;
  for (const ticket of store.listTickets(project.slug)) {
    if (liveCountOnly && ticket.status === LIVE) liveCount += 1;
    else byStatus.get(ticket.status)?.push(ticket);
  }
  const inQueueOrder = (a, b) => compareWithinStatus(queueShapeOf(a), queueShapeOf(b));
  const pullRequestOf = (id) => findPullRequest(trailComments(store, id))?.url ?? null;
  const names = new Map();
  const nameOf = (id) => {
    if (id == null) return null;
    if (!names.has(id)) names.set(id, store.getActor(id)?.name ?? `actor ${id}`);
    return names.get(id);
  };
  // SP-247: each ticket's topics, and the project's own to pick from.
  const topicsOf = store.ticketTopicsOf(project.slug);
  return {
    project: project.slug,
    projectName: project.name,
    hangupsCheckedAt: hangups ? hangups.checkedAt() : null,
    columns: STAGE_ORDER.map((name) => ({
      status: name,
      ...(liveCountOnly && statusOf(name) === LIVE ? { count: liveCount } : {}),
      tickets: byStatus.get(statusOf(name)).slice().sort(inQueueOrder).map((t) => { const comments = commentsOf(store, t.id); return { t, hangup: hangups ? hangups.hangupFor(t, comments) : null, move: whoseMove(t, comments, { operatorId: project.operator, viewerId, prStates }) }; }).map(({ t, hangup, move }) => ({
        id: t.id,
        // The hang-up check's answer for the ticket, or null (tracker/hangups.mjs).
        hangup,
        // SP-884: what a green dot's dialog says the task is; only a ticket a hand-run session moves has one.
        ...(hangup?.move === MOVES.HAND_RUN ? { summary: summaryOf(t.description) } : {}),
        name: t.name,
        priority: t.priority,
        tags: t.tags,
        assignee: nameOf(t.assignee),
        updatedAt: t.updatedAt,
        pullRequest: pullRequestOf(t.id),
        answerIn: move.answerIn,
        mergeStands: move.mergeStands,
        waiting: move.waiting,
        // SP-208: the List view's priority dropdown saves with it (ifVersion).
        version: t.version,
        // SP-244: the List view's Assigned To dropdown selects by id; `assignee` stays a name.
        assigneeId: t.assignee ?? null,
        // SP-247: the ticket's topics, `{ id, name }`, alphabetical.
        topics: topicsOf.get(t.id) ?? [],
        // The ticket's class (lib/ticketClass.js), each a value or null: the Tasks page filters on them.
        type: t.type ?? null,
        startedBy: t.startedBy ?? null,
        outcome: t.outcome ?? null,
        // SP-804: a Live ticket says whether it counts as a completed task (the Projects table's rule), for the Tasks page's Show filter.
        ...(t.status === LIVE ? { finished: isFinishedTicket(store, t) } : {}),
      })),
    })),
    // SP-244: the one person a ticket may be assigned to, for the List view's dropdown.
    operator: project.operator == null ? null : { id: project.operator, name: nameOf(project.operator) },
    // SP-247: the project's topics, `{ id, name }`, alphabetical, for the List view's Add Topic dropdown.
    topics: projectTopicsOf(store, project.slug),
    // SP-309: the project's tags, saved or in use, by name, for the List view's Add Tag dropdown.
    tags: store.listTags(project.slug).map((t) => t.name),
    // SP-345: the Tasks page's Type, Started By and How It Ended filters, each with its choices.
    classes: CLASS_FILTERS,
  };
}

/** What the Tasks page calls the board of every project at once. */
export const ALL_PROJECTS_NAME = 'All Projects';

/**
 * Every project's board at once (Dane's All Projects on List and Lanes):
 * boardOf for each project `only` lets through (visibleProjects; null is
 * every one), merged column by column. The Live column is only its `count`
 * across those projects, with no tickets: drawing every Live ticket of every
 * project is what froze the page (SP-404); a single project's board still
 * lists its Live tickets. Each ticket carries its project's
 * slug and name. Inside a column the tickets keep boardOf's own order, the
 * door's comparator over every project's tickets together, so the order
 * cannot drift from one project's board; a tie keeps the projects' order.
 * `projects` holds what each List row's dropdowns offer, by slug: the
 * project's operator, topics and saved tags. `topics` is every project's
 * topics, each with its project's slug and name, for the Topic picker.
 */
export function everyProjectBoardOf(store, { only = null, viewerId = null, prStates = null, hangups = null } = {}) {
  const boards = visibleProjects(store, only).map((p) => boardOf(store, p.slug, { viewerId, prStates, liveCountOnly: true, hangups }));
  const raw = new Map(boards.flatMap((b) => store.listTickets(b.project)).filter((t) => t.status !== LIVE).map((t) => [t.id, t]));
  const inOrder = (a, b) => compareWithinStatus(queueShapeOf(raw.get(a.id)), queueShapeOf(raw.get(b.id)));
  const own = (b) => (x) => ({ ...x, project: b.project, projectName: b.projectName });
  return {
    project: null,
    projectName: ALL_PROJECTS_NAME,
    all: true,
    hangupsCheckedAt: hangups ? hangups.checkedAt() : null,
    projects: boards.map((b) => ({ slug: b.project, name: b.projectName, operator: b.operator, topics: b.topics, tags: b.tags })),
    columns: STAGE_ORDER.map((name, i) => ({
      status: name,
      ...(statusOf(name) === LIVE ? { count: boards.reduce((n, b) => n + b.columns[i].count, 0) } : {}),
      tickets: boards.flatMap((b) => b.columns[i].tickets.map(own(b))).sort(inOrder),
    })),
    operator: null,
    topics: boards.flatMap((b) => b.topics.map(own(b))),
    tags: [],
    classes: CLASS_FILTERS,
  };
}

/**
 * The Topics page's All Projects read: the topics and the tags of every
 * project `only` lets through (visibleProjects; null is every one), each row
 * naming its `project` slug and `projectName`. Topics stay newest first
 * across projects; tags stay alphabetical, a tag used in two projects being
 * two rows (tags belong to a project), the project's name breaking a tie.
 */
export function everyProjectTopicsOf(store, { only = null } = {}) {
  const projects = visibleProjects(store, only);
  const own = (p) => (x) => ({ ...x, project: p.slug, projectName: p.name });
  const topics = projects.flatMap((p) => store.listTopics(p.slug).map(own(p)))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id - a.id));
  const tags = projects.flatMap((p) => store.listTags(p.slug).map(own(p)))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || a.projectName.localeCompare(b.projectName));
  return { topics, tags };
}

/**
 * Which loop lane acts next on a ticket in each in-flight status, by its
 * name in tracker/pipeline.mjs's STAGES. A status not named
 * here is either Building (a build pass has it now) or one of the
 * operator's two (OPERATOR_LANE: it waits on him, no lane is due).
 */
const NEXT_LANE = new Map([
  [statusOf('Requested'), 'Intake'],
  [statusOf('Queued'), 'Build'],
  [statusOf('Rework'), 'Build'],
  [statusOf('In review'), 'Review'],
]);
const BUILDING_LANE = 'Build';
/** The lane that moves a ticket in one of his statuses once it no longer waits on him: the relay merges, sends back or goes Live. */
const OPERATOR_NEXT_LANE = 'Relay';

/** A lane by its name in STAGES: `{ lane, job }`. */
function laneOf(name) {
  const stage = STAGES.find((s) => s.name === name);
  return { lane: stage.name, job: stage.job };
}

/**
 * When a ticket entered its present status: the newest event in its
 * history that set its status (or filed it) to that status. Its last change
 * (`updatedAt`) when the history records no such step.
 */
export function stageSinceOf(store, ticket) {
  let at = null;
  for (const e of store.listEvents(ticket.id)) {
    if ((e.field === 'status' || e.field === 'created') && e.to === ticket.status) at = e.at;
  }
  return at ?? ticket.updatedAt;
}

/** How many times a ticket's status changed to Rework, from its own history (the count Reporting calls `rounds`). */
function sentBackOf(store, ticket) {
  return store.listEvents(ticket.id).filter((e) => (e.field === 'status' || e.field === 'created') && e.to === REWORK).length;
}

/**
 * A ticket's next change, from the Pipeline Status answer for the project
 * whose loop logs this tracker reads (`lanes`, keyed by job, or null for
 * any other project or when the logs cannot be read):
 *  - Building: `{ kind: 'running', lane, job }`, a build pass has it now;
 *  - the operator's two statuses: `{ kind: 'operator' }` only when the
 *    loop's own verdict (`verdict`, waitingVerdict, the rule Waiting on You
 *    lists by) is WAITING; on any other answer (his word is in, his merge
 *    word stands, the pull request merged or closed) the relay moves it
 *    next, so it gets the Relay's pass as below; CANNOT_TELL, or no verdict,
 *    gets null, never a ring and never a guessed time;
 *  - Requested, Queued, Rework, In review: `{ kind: 'lane', lane, job,
 *    running, due }`, the lane that acts on it, whether a pass of it runs
 *    now, and when its next pass is due (ISO, null while one runs);
 *  - null when that lane's time cannot be read (no logs for this project,
 *    a lane with no pass logged, or one idle with no next time), never a guess.
 */
function nextChangeOf(status, lanes, verdict = null) {
  if (OPERATOR_LANE.includes(status)) {
    if (verdict === WAITING) return { kind: 'operator' };
    if (verdict == null || verdict === CANNOT_TELL) return null;
  }
  if (status === BUILDING) return { kind: 'running', ...laneOf(BUILDING_LANE) };
  const next = OPERATOR_LANE.includes(status) ? OPERATOR_NEXT_LANE : NEXT_LANE.get(status);
  if (!next || !lanes) return null;
  const { lane, job } = laneOf(next);
  const stage = lanes.get(job);
  if (!stage || !stage.logged) return null;
  if (stage.running) return { kind: 'lane', lane, job, running: true, due: null };
  if (!stage.nextDue) return null;
  return { kind: 'lane', lane, job, running: false, due: stage.nextDue };
}

/** How long a launched ticket stays on the Console's map, fading (render.mjs LIVE_SHOWN_MS). */
export const CONSOLE_LIVE_MS = 24 * 3_600_000;

/** How long a Console tile's short description may be, in characters. */
export const CONSOLE_SUMMARY_MAX = 300;

/**
 * A ticket's short description for the Console popup: its `## Brief` text, or
 * else the first paragraph of plain text (headings and fenced blocks
 * skipped), cut at a word with an ellipsis; '' when it has none.
 */
export function summaryOf(description) {
  const lines = String(description ?? '').split(/\r?\n/);
  const brief = lines.findIndex((l) => /^##\s+Brief\s*$/i.test(l));
  let text = '';
  if (brief >= 0) {
    const rest = lines.slice(brief + 1);
    const end = rest.findIndex((l) => /^#{1,6}\s/.test(l));
    text = (end < 0 ? rest : rest.slice(0, end)).join(' ');
  } else {
    let fenced = false;
    const para = [];
    for (const l of lines) {
      if (/^\s*(```|~~~)/.test(l)) { fenced = !fenced; if (para.length) break; continue; }
      if (fenced || /^#{1,6}\s/.test(l)) { if (para.length) break; continue; }
      if (!l.trim()) { if (para.length) break; continue; }
      para.push(l.trim());
    }
    text = para.join(' ');
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length <= CONSOLE_SUMMARY_MAX) return text;
  const room = text.slice(0, CONSOLE_SUMMARY_MAX);
  const at = room.lastIndexOf(' ');
  return `${(at > CONSOLE_SUMMARY_MAX / 2 ? room.slice(0, at) : room).trimEnd()}…`;
}

/**
 * The Console view's answer (SP-221): every ticket in flight on every project `only` lets through (visibleProjects), with the
 * facts a Console tile shows, so the page works nothing out itself. Since
 * SP-333 it carries the tickets that went Live in the last CONSOLE_LIVE_MS
 * too (`now`, milliseconds, given so a test can fix the clock), for the
 * map's Live area.
 *
 * `{ projects: [{ slug, name, prefix, logo }], tickets: [{ id, project,
 * name, status, tags, priority, assignee, updatedAt, stageSince,
 * waitingOnOperator, answerIn, pullRequest, nextChange, hold, waitsFor }] }`. Tickets go
 * in the contract's STAGE_ORDER, then `queue` order within a status (as
 * boardOf). `status` is the contract's own spelling; `assignee` is by name;
 * `waitingOnOperator` is the loop's own verdict (waitingVerdict) for the
 * ticket's project operator, the same rule his Waiting on You page lists by;
 * `answerIn` says his answer is in (whoseMove); `pullRequest` is the merge
 * step's own answer (findPullRequest), or null; `hold` is what keeps a
 * Queued ticket from the build loop (holdOf), or null; `waitsFor` is a Queued
 * ticket's unfinished links `[{ id, name, status, why }]` (consoleLinks.mjs),
 * empty for every other ticket.
 *
 * `pipeline` is `{ slug, stages }`: GET /pipeline's answer (pipelineOf) and
 * the project whose logs it read. Only that project's tickets get a lane's
 * time (nextChangeOf); null, or another project, gets none. `prStates` is
 * the server's GitHub read (SP-226), as waitingFor takes it.
 */
/**
 * What holds a Queued ticket back from the build loop (SP-377): its Waits on:
 * line and its hand-run-only line (SP-704), read by lib/waitsOn.js holdReasons with each named ticket looked up
 * in this store, `closed` when it is in a TERMINAL_STATUSES status, `open` in
 * any other, `unreadable` when the store has no such ticket. The same three
 * answers `claim` and `queue --claimable` give, so the Console and the build
 * loop agree. `{ reasons }` when anything holds it, else null; null for every
 * ticket not in Queued.
 */
function holdOf(store, ticket) {
  if (ticket.status !== QUEUED) return null;
  const { reasons } = waitsOnLine.holdReasons(ticket, (id) => {
    const pre = store.getTicket(String(id).toUpperCase());
    if (!pre) return 'unreadable';
    return TERMINAL_STATUSES.includes(pre.status) ? 'closed' : 'open';
  });
  return reasons.length ? { reasons } : null;
}

export function consoleOf(store, { only = null, pipeline = null, prStates = null, now = Date.now(), hangups = null } = {}) {
  const projects = visibleProjects(store, only);
  const lanes = pipeline?.stages ? new Map(pipeline.stages.map((s) => [s.job, s])) : null;
  const rank = new Map(STAGE_ORDER.map((name, i) => [statusOf(name), i]));
  const spelled = new Map(STAGE_ORDER.map((name) => [statusOf(name), name]));
  const queueShape = (t) => ({
    priority: t.priority ? { priority: t.priority } : null,
    date_created: String(Date.parse(t.createdAt)),
    place: t.place ?? null,
  });
  const names = new Map();
  const nameOf = (id) => {
    if (id == null) return null;
    if (!names.has(id)) names.set(id, store.getActor(id)?.name ?? `actor ${id}`);
    return names.get(id);
  };
  // SP-780: each Queued ticket's unfinished links (consoleLinks.mjs), a ticket in a project this reader may not see by id alone.
  const linkReaders = {
    lookup: (id) => {
      const ticket = store.getTicket(String(id).toUpperCase());
      return ticket ? { ticket, visible: only == null || only.has(ticket.project) } : null;
    },
    stageOf: (status) => spelled.get(status) ?? status,
    closed: (status) => TERMINAL_STATUSES.includes(status),
  };
  const rows = [];
  for (const project of projects) {
    const projectLanes = pipeline && project.slug === pipeline.slug ? lanes : null;
    for (const t of store.listTickets(project.slug)) {
      if (!rank.has(t.status)) continue;
      const done = TERMINAL_STATUSES.includes(t.status);
      // A ticket last edited before the window cannot have gone Live inside it: skip it before reading its events.
      if (done && (t.status !== LIVE || now - Date.parse(t.updatedAt) > CONSOLE_LIVE_MS)) continue;
      const stageSince = stageSinceOf(store, t);
      // The map's Live area shows the last day's launches only (SP-333).
      if (done && !(now - Date.parse(stageSince) <= CONSOLE_LIVE_MS)) continue;
      // One verdict for the ring and the next change, so a tile says "You" exactly when Waiting on You lists it.
      const comments = commentsOf(store, t.id);
      const move = whoseMove(t, comments, { operatorId: project.operator, prStates });
      rows.push({
        ticket: t,
        out: {
          id: t.id,
          project: project.slug,
          name: t.name,
          status: spelled.get(t.status),
          tags: t.tags,
          priority: t.priority,
          assignee: nameOf(t.assignee),
          updatedAt: t.updatedAt,
          stageSince,
          // The hang-up check's answer for the ticket, or null (tracker/hangups.mjs).
          hangup: hangups ? hangups.hangupFor(t, comments) : null,
          // How many times the ticket's status changed to Rework: the Console shades its tile by it.
          sentBack: sentBackOf(store, t),
          waitingOnOperator: move.waiting,
          answerIn: move.answerIn,
          mergeStands: move.mergeStands,
          pullRequest: findPullRequest(trailComments(store, t.id))?.url ?? null,
          nextChange: nextChangeOf(t.status, projectLanes, move.verdict),
          hold: holdOf(store, t),
          waitsFor: t.status === QUEUED ? waitsForOf(t, linkReaders) : [],
          summary: summaryOf(t.description),
          // SP-668: the Type, Started By and How It Ended the Console's filters read, as on List and Lanes.
          type: t.type ?? null,
          startedBy: t.startedBy ?? null,
          outcome: t.outcome ?? null,
        },
      });
    }
  }
  rows.sort((a, b) => (rank.get(a.ticket.status) - rank.get(b.ticket.status))
    || compareWithinStatus(queueShape(a.ticket), queueShape(b.ticket)));
  return {
    projects: projects.map((p) => ({ slug: p.slug, name: p.name, prefix: p.prefix, logo: p.logo ?? null })),
    tickets: rows.map((r) => r.out),
    hangupsCheckedAt: hangups ? hangups.checkedAt() : null,
    // SP-668: the filter bar's Topic picker and class filters, the same choices List and Lanes offer.
    topics: projects.flatMap((p) => projectTopicsOf(store, p.slug).map((x) => ({ ...x, project: p.slug, projectName: p.name }))),
    classes: CLASS_FILTERS,
  };
}

/**
 * The Settings page's stage colours: the eight statuses in the contract's
 * STAGE_ORDER, each with its `#rrggbb` colour, or null when it has none.
 * The page lists exactly these, so it never types the stages out itself.
 */
export function stageColoursOf(store) {
  const colours = store.stageColours();
  return { stages: STAGE_ORDER.map((name) => ({ status: name, colour: colours[statusOf(name)] ?? null })) };
}

/**
 * The Settings page's Pipeline Controls for one project (SP-224): every
 * control with its value and whether that is its default, the groups they
 * fall in (each naming the ticket that makes the lanes use it), the models
 * a lane may choose, the change log newest first with each changer's name,
 * and `canChange`: whether this reader may change them (the project's
 * operator, signed in as a person, with edit permission on the project:
 * `store.canChangeTickets`, the server's same two checks), `own`, true
 * for the tracker's home project (`ownProject`), whose page leaves out
 * the groups marked
 * `notOnOwnProject`, `release`, its release group
 * (releaseGroupOf; `ownProject` and `newest` come from the server), and
 * `inFlight`: the tickets a lane is working on now,
 * `[{ id, name, status, kind }]` (in Building, or in review under a review
 * pass's claim note: lib/pipelinePause.js classifyTicket), which a pause
 * waits on to drain (SP-237), and `capInFlight`, `{ count, ids }`: the
 * tickets in Building or In review, which the cap row shows beside the cap
 * (SP-238; loop-build's `wip-check` counts the same tickets, by their open
 * pull requests). Null for a project that does not exist.
 *
 * `lanes` is this machine's Pipeline Status stages for the project
 * (pipelineOf), or null when it reads no logs of it. With them, each wake
 * time carries `used`, the seconds its job last actually woke on (null when
 * its log does not say yet), and `inEffect`, whether that is the set value;
 * without them both are null, never a guess (SP-236). Each model carries
 * `lastModel`, the model its lane's last pass ran on (the lane's START line:
 * an id or `default`), null when the log does not say (SP-239).
 */
export function pipelineControlsOf(store, slug, { reader = null, lanes = null, ownProject = null, newest = null } = {}) {
  const project = store.getProject(slug);
  if (!project) return null;
  const nameOf = (id) => store.getActor(id)?.name ?? `actor ${id}`;
  const who = reader == null ? null : store.getActor(reader);
  const canChange = who != null && who.kind === 'human' && who.id === project.operator
    && store.canChangeTickets(who.id, project.slug);
  return {
    project: { slug: project.slug, name: project.name },
    operator: project.operator == null ? null : { id: project.operator, name: nameOf(project.operator) },
    canChange,
    own: ownProject != null && project.slug === ownProject,
    release: releaseGroupOf(store, project, { canChange, ownProject, newest, nameOf }),
    groups: GROUPS.map((g) => ({ ...g })),
    models: [{ id: DEFAULT_MODEL, label: "Claude's default" }, ...MODELS.map((m) => ({ ...m })), { id: BY_TICKET, label: 'By Ticket' }],
    controls: store.pipelineSettings(project.slug).map((c) => {
      if (c.group === 'model') return { ...c, lastModel: lanes?.find((l) => `model.${l.job}` === c.key)?.model ?? null };
      if (c.group !== 'wake') return { ...c };
      const used = lanes?.find((l) => `wake.${l.job}` === c.key)?.used ?? null;
      return { ...c, used, inEffect: used == null ? null : String(used) === c.value };
    }),
    changes: store.pipelineSettingChanges(project.slug).map((c) => ({ ...c, actorName: nameOf(c.actor) })),
    inFlight: store.listTickets(project.slug)
      .map((t) => pipelinePause.classifyTicket(t))
      .filter(Boolean)
      .map(({ id, name, status, kind }) => ({ id, name, status, kind })),
    capInFlight: capInFlightOf(store.listTickets(project.slug)),
  };
}

/**
 * What the paid API key has spent today and this month over every project,
 * and whether more is allowed (SP-890, lib/paidApiSpend.js spendVerdict),
 * with the day the prices were read. The limit is the home project's
 * (`ownProject`). Totals only: no project's rows, and none named.
 */
export function paidApiSpendOf(store, { ownProject, at }) {
  const { dayStart, monthStart } = paidApi.windowsAt(at);
  const rowsSince = (from) => store.usageTokensByModel({ account: paidApi.PAID_API_ACCOUNT, from: new Date(from).toISOString() });
  const limit = Number(store.pipelineSettings(ownProject).find((c) => c.key === paidApi.LIMIT_KEY)?.value);
  return { ...paidApi.spendVerdict({ todayRows: rowsSince(dayStart), monthRows: rowsSince(monthStart), limit, at }), pricesReadOn: paidApi.PRICES_READ_ON };
}

/** The tickets the work-in-progress cap counts (SP-238): in Building or In review, `{ count, ids }`. */
function capInFlightOf(tickets) {
  const counted = [loopStatuses.BUILDING, loopStatuses.IN_REVIEW];
  const ids = tickets
    .filter((t) => counted.includes(String(t.status?.status ?? t.status ?? '').trim().toLowerCase()))
    .map((t) => String(t.id));
  return { count: ids.length, ids };
}

/**
 * The Settings page's release group (SP-275) for one project:
 * the release it runs (`current`, with when and who named it), the one
 * named before it (`previous`), the release Roll Back would name
 * (`rollBackTo`, lib/releases.mjs rollBackTarget) and the newest release
 * cut (`newest`, from `newest`: the server's newestRelease answer, or null
 * when it reads none, with `newestProblem` saying why). `own` is true for
 * the tracker's home project, which always runs main and has no buttons;
 * `known` is false when the tracker cannot tell which project that is, and
 * then nothing can be named. `canChange` is the operator, signed in as a
 * person, on a project a release can be named for.
 */
function releaseGroupOf(store, project, { canChange, ownProject, newest, nameOf }) {
  const known = typeof ownProject === 'string' && ownProject !== '';
  const own = known && project.slug === ownProject;
  const history = own ? [] : store.projectReleases(project.slug);
  const entry = (h) => (h ? { release: h.release, at: h.at, actor: h.actor, actorName: nameOf(h.actor) } : null);
  return {
    ...RELEASE_GROUP,
    known,
    own,
    ownLine: OWN_RELEASE_LINE,
    current: entry(history[0]),
    previous: entry(history[1]),
    rollBackTo: rollBackTarget(history),
    newest: newest?.newest?.name ?? null,
    newestProblem: newest == null ? 'this tracker does not read the release tags.' : newest.problem ?? null,
    canChange: canChange && known && !own,
  };
}
