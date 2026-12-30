/**
 * The hang-up check (the tracker's own, every five minutes).
 *
 * lib/hangup.js decides, from facts, whether one open ticket is hung up. This
 * module gathers the facts for every project from the store and the server's
 * cached pull request reader, keeps the newest answer in memory, and answers
 * the pages from it. It only reads: no ticket is moved, commented on or
 * changed, and a page read runs no check of its own.
 *
 * - A check that throws is logged and leaves the last good answer (and its
 *   time) in place; the server keeps serving.
 * - A pull request state that could not be read raises no flag and is counted
 *   in the log line; "cannot tell" is never "fine".
 * - A ticket whose status changed, or that got a comment, after the check
 *   answers null at once (hangupFor), without waiting for the next check.
 */
import hangup from '../lib/hangup.js';
import quietTicket from '../lib/quietTicket.js';
import waitsOnLine from '../lib/waitsOn.js';
import loopStatuses from '../lib/loopStatuses.js';
import mergeOnComment from '../lib/mergeOnComment.js';
import waitingOnOperator from '../lib/waitingOnOperator.js';
import busRelayPlan from '../lib/busRelayPlan.js';
import fileHold from '../lib/fileHold.js';
import { commentsOf, whoseMove, stageSinceOf } from './pageData.mjs';
import { trailComments } from './pageData-common.mjs';
import { SOURCE as IMPORT_SOURCE } from './import.mjs';

const { TERMINAL_STATUSES, statusOf } = loopStatuses;

/** How often the check runs. */
export const HANGUP_EVERY_MS = 5 * 60 * 1000;

/** The lane that acts on a ticket in each working status, for the Settings page's pause switches. */
const LANE_OF = new Map([['building', 'loop-build'], ['rework', 'loop-build'], ['in review', 'loop-review']]);

function pausedLane(controls, lane) {
  const on = (key) => controls.some((c) => c.key === key && c.value === 'on');
  return on('paused') || on(`paused.${lane}`);
}

function resumedAt(changes, lane) {
  // Newest first: the newest change that switched the whole pipeline or this lane off.
  const c = changes.find((x) => (x.setting === 'paused' || x.setting === `paused.${lane}`) && x.to === 'off');
  return c ? c.at : null;
}

/**
 * @param store    the tracker store
 * @param stateOf  the server's cached pull request reader, `({ repo, number })` to
 *                 a promise of OPEN / MERGED / CLOSED / null; null when none
 * @param now      the clock, in milliseconds
 * @param log      one-line logger
 */
export function createHangups({ store, stateOf = null, now = Date.now, log = () => {} } = {}) {
  let answer = null; // { checkedAt (ISO), byTicket: Map(id -> entry) }
  const finishedSeen = new Map(); // `${id}#${pr}` -> ISO the check first saw it merged or closed

  function prOf(ticket, trail) {
    const found = mergeOnComment.findPullRequest(trail);
    if (!found) return null;
    const own = `${found.owner}/${found.repo}`;
    const projectRepo = store.getProject(ticket.project)?.repo ?? null;
    const same = !projectRepo || projectRepo.toLowerCase() === own.toLowerCase();
    const opened = trail.find((c) => String(c.id) === String(found.commentId));
    return { number: found.number, repo: same ? own : null, openedAt: opened ? new Date(Number(opened.date)).toISOString() : null };
  }

  async function check() {
    const at = now();
    const projects = store.listProjects();
    const open = [];
    for (const p of projects) {
      for (const t of store.listTickets(p.slug)) if (hangup.OPEN_STATUSES.includes(t.status)) open.push({ p, t });
    }
    const info = new Map(open.map(({ t }) => [t.id.toLowerCase(), t]));
    // The ticket an id names now: itself, or where it moved to, or what an old id became on import.
    const current = (id) => {
      const given = String(id ?? '').trim();
      if (!given) return null;
      const own = info.get(given.toLowerCase()) ?? store.getTicket(given.toUpperCase());
      if (own) return own;
      const moved = store.movedId(given) ?? store.movedId(given.toUpperCase());
      if (moved != null) return store.getTicket(moved) ?? null;
      for (const sourceId of new Set([given, given.toLowerCase()])) {
        const mapped = store.importedId({ source: IMPORT_SOURCE, kind: 'ticket', sourceId });
        if (mapped != null) return store.getTicket(mapped) ?? null;
      }
      return null;
    };
    const waiters = quietTicket.countWaiters(open.map(({ t }) => ({
      id: t.id,
      waitsOn: waitsOnLine.waitsOn(waitsOnLine.waitsOnText(t)).map((w) => current(w)?.id ?? w),
    })));
    const perProject = new Map();
    const projectFacts = (p) => {
      if (!perProject.has(p.slug)) {
        const controls = store.pipelineSettings(p.slug);
        const hours = Number(controls.find((c) => c.key === quietTicket.HOURS_KEY)?.value);
        perProject.set(p.slug, { controls, hours: Number.isFinite(hours) && hours > 0 ? hours : quietTicket.QUIET_AFTER_HOURS, changes: store.pipelineSettingChanges(p.slug) });
      }
      return perProject.get(p.slug);
    };
    // One state read per pull request; the reader's own one-minute cache bounds GitHub calls.
    const prs = open.map(({ t }) => ({ t, trail: trailComments(store, t.id) })).map(({ t, trail }) => ({ t, trail, pr: prOf(t, trail) }));
    const states = await Promise.all(prs.map(({ pr }) => (pr && pr.repo && stateOf ? Promise.resolve().then(() => stateOf({ repo: pr.repo, number: pr.number })).catch(() => null) : null)));
    const byTicket = new Map();
    const seenKeys = new Set();
    let hungUp = 0;
    let cannotTell = 0;
    const lookup = (id) => {
      const t = current(id);
      if (!t) return { state: 'missing' };
      if (!TERMINAL_STATUSES.includes(t.status)) return { state: 'open' };
      return { state: 'closed', closedAt: stageSinceOf(store, t) };
    };
    // Held for shared files: the store's record of each open pull request's files, and the
    // `Likely files:` lines of tickets being built. No GitHub call; a pull request the store has no
    // files for is not seen, so a hold by one is missed rather than invented.
    const prFilesOf = new Map();
    const openOf = new Map();
    const fileHeldOf = (p, t) => {
      if (!prFilesOf.has(p.slug)) { prFilesOf.set(p.slug, store.prFiles(p.slug)); openOf.set(p.slug, open.filter((o) => o.p.slug === p.slug).map((o) => o.t)); }
      try {
        const r = fileHold.fileHolds({ ticket: t, tickets: openOf.get(p.slug), records: prFilesOf.get(p.slug), repo: p.repo ?? null });
        return r.holders.length > 0;
      } catch { return false; }
    };
    for (let i = 0; i < open.length; i += 1) {
      const { p, t } = open[i];
      const { pr } = prs[i];
      const state = states[i];
      const comments = commentsOf(store, t.id);
      const events = store.listEvents(t.id);
      const entered = (status) => events.filter((e) => (e.field === 'status' || e.field === 'created') && e.to === status).map((e) => e.at).pop() ?? null;
      let prFacts = null;
      if (pr && pr.openedAt) {
        const key = `${t.id}#${pr.number}`;
        seenKeys.add(key);
        if (state === 'MERGED' || state === 'CLOSED') { if (!finishedSeen.has(key)) finishedSeen.set(key, new Date(at).toISOString()); } else if (state === 'OPEN') finishedSeen.delete(key);
        prFacts = { state: stateOf ? state : null, openedAt: pr.openedAt, finishedSeenAt: finishedSeen.get(key) ?? null };
      }
      const f = projectFacts(p);
      const lane = LANE_OF.get(t.status);
      const prStates = prFacts && pr ? new Map([[t.id, { number: pr.number, state: prFacts.state }]]) : null;
      const move = whoseMove(t, comments, { operatorId: p.operator, prStates });
      // His own answer (the newest comment, when it is his) or the merge word that still stands: the time rule 3 counts from.
      const clickupComments = comments.slice().reverse().map((c) => ({
        id: c.id, parent: c.parent ?? null, user: { id: c.author, kind: c.authorKind ?? null }, comment_text: c.body, date: String(Date.parse(c.createdAt)),
      }));
      let wordAt = null;
      if (move.mergeStands) {
        const word = waitingOnOperator.standingMergeWord(clickupComments, { operatorId: p.operator });
        if (word && word.date) wordAt = new Date(word.date).toISOString();
      } else if (move.answerIn && comments.length) wordAt = comments[comments.length - 1].createdAt;
      const heldByHand = busRelayPlan.answerAwaitingHandback({
        comments: clickupComments, operatorId: p.operator, isMachine: (c) => c.user.kind === 'machine', teammates: true,
      }).state === 'hand-held';
      const facts = {
        wordAt, heldByHand, fileHeld: t.status === 'queued' && fileHeldOf(p, t),
        id: t.id, status: t.status, tags: t.tags, description: waitsOnLine.waitsOnText(t),
        statusSince: stageSinceOf(store, t), queuedSince: entered(statusOf('Queued')),
        comments: comments.map((c) => ({ at: c.createdAt, authorKind: c.authorKind, author: { name: store.getActor(c.author)?.name ?? '', kind: c.authorKind }, body: c.body })),
        move, pr: prFacts, quietHours: f.hours,
        lane: lane ? { paused: pausedLane(f.controls, lane), resumedAt: resumedAt(f.changes, lane) } : {},
      };
      const out = hangup.decide(facts, { now: at, lookup, waiters });
      if (out.cannotTell) cannotTell += 1;
      const h = out.hangup;
      if (h) hungUp += 1;
      byTicket.set(t.id, {
        hangup: h ? { rule: h.rule, reason: h.reason, move: h.move, since: h.since, holdsUp: h.holdsUp } : null,
        status: t.status, commentCount: comments.length, lastCommentId: comments.length ? comments[comments.length - 1].id : null,
      });
    }
    for (const key of finishedSeen.keys()) if (!seenKeys.has(key)) finishedSeen.delete(key);
    answer = { checkedAt: new Date(at).toISOString(), byTicket };
    log(`hangups: checked ${open.length} ticket(s), ${hungUp} hung up, ${cannotTell} could not be told`);
    return { checked: open.length, hungUp, cannotTell };
  }

  /** Run one check; a failure is logged and the last good answer stays. */
  async function safeCheck() {
    try { return await check(); } catch (err) { log(`hangups: check failed, keeping the last answer: ${err.message}`); return null; }
  }

  return {
    check: safeCheck,
    /** Start now and every `everyMs`; returns the timer. */
    start(everyMs = HANGUP_EVERY_MS) {
      safeCheck();
      return setInterval(safeCheck, everyMs).unref();
    },
    checkedAt: () => answer?.checkedAt ?? null,
    /** A ticket's hang-up, null when none, or when it has changed since the check. `comments` is commentsOf's answer. */
    hangupFor(ticket, comments) {
      const e = answer?.byTicket.get(ticket.id);
      if (!e || !e.hangup) return null;
      const last = comments.length ? comments[comments.length - 1].id : null;
      if (e.status !== ticket.status || e.commentCount !== comments.length || e.lastCommentId !== last) return null;
      return e.hangup;
    },
  };
}
