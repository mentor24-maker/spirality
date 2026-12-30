'use strict';

/**
 * hangup — which open tickets are hung up, and why (SP-815).
 *
 * On 2026-12-26 PIC-60 sat in Building with its pull request open for hours;
 * on 2026-12-27 PIC-13, PIC-55 and PIC-65 sat in Queued with nothing holding
 * them but "hand-run session only". Dane had to ask. This module decides, from
 * facts it is given, whether one ticket is hung up. PURE: no network, no
 * clock, no files (the lib/quietTicket.js split). `tracker/hangups.mjs`
 * gathers the facts and keeps the answer.
 *
 * The first rule that fits gives the reason (HANGUP_RULES order):
 *   1 pr-finished      pull request merged or closed, ticket not moved
 *   2 pr-open-building pull request open, ticket still Building
 *   3 word-not-acted   his word is in and nothing acted on it
 *   4 bad-waits-on     Waits on: names something that cannot finish
 *   5 hand-run-free    free, but only a hand-run session may build it
 *   6 quiet            no comment and no status change for a long time
 *
 * The limits are named constants here and nowhere else.
 */

const quietTicket = require('./quietTicket.js');
const waitsOn = require('./waitsOn.js');
const auditReport = require('./auditReport.js');

const MS_PER_MINUTE = 60000;
const MS_PER_HOUR = 3600000;

/** Rule 1 and 2: minutes a finished or open pull request may sit with its ticket unmoved. */
const PR_GRACE_MS = 20 * MS_PER_MINUTE;
/** Rule 3: minutes his word may sit unacted on. */
const WORD_GRACE_MS = 30 * MS_PER_MINUTE;
/** Rule 5: hours a ticket may sit free for a hand-run session only. */
const HAND_RUN_GRACE_MS = 2 * MS_PER_HOUR;
/** Rule 5, a running audit's report ticket: its level's time limit (lib/auditReport.js) plus this much to end the run (SP-862). */
const AUDIT_END_GRACE_MS = 20 * MS_PER_MINUTE;
/** Rule 6: hours past the project's `quiet.hours` before a quiet ticket counts as hung up. */
const QUIET_EXTRA_HOURS = 1;

const MOVES = Object.freeze({
  YOURS: 'Yours',
  HAND_RUN: 'A hand-run session',
  BUILD: 'The build loop',
  REVIEW: 'The review loop',
  RELAY: 'The relay',
});

/** The tag he parks a ticket with on purpose. */
const DEFERRED_TAG = 'deferred';

const OPEN_STATUSES = Object.freeze(['queued', 'building', 'in review', 'rework', 'needs your input', 'ready to launch']);

function ms(v) {
  const t = typeof v === 'number' ? v : Date.parse(String(v || ''));
  return Number.isFinite(t) ? t : NaN;
}
const iso = (t) => new Date(t).toISOString();

function minutes(span) {
  const m = Math.max(0, Math.round(span / MS_PER_MINUTE));
  if (m < 120) return `${m} minute${m === 1 ? '' : 's'}`;
  return `${Math.round(m / 6) / 10} hours`;
}

/** The newest time among the ones given that are real, else NaN. */
function latest(...times) {
  const real = times.map(ms).filter(Number.isFinite);
  return real.length ? Math.max(...real) : NaN;
}

/** The relay's own seat: `relay`, or a project's `<project> relay`. */
const isRelay = (c) => {
  const name = String((c.author && c.author.name) || '').toLowerCase();
  return name === 'relay' || name.endsWith(' relay');
};

/**
 * Decide one ticket.
 *
 * @param t  the facts about it:
 *   id, status (lowercase contract spelling), tags [names], description,
 *   statusSince (ISO), queuedSince (ISO or null: when it last entered Queued),
 *   comments [{ at, authorKind, author:{name,kind}, body }] (oldest first),
 *   move { waiting, answerIn, mergeStands },
 *   wordAt (ISO or null: his own answer, or the merge word that still stands),
 *   fileHeld (bool: held for shared files, so waiting its turn, never free),
 *   heldByHand (bool: a HELD BY HAND note stands, so the relay leaves it alone on purpose),
 *   pr { state: 'OPEN'|'MERGED'|'CLOSED'|null, openedAt (ISO), finishedSeenAt (ISO|null) } or null,
 *   lane { paused (bool), resumedAt (ISO|null) } for the lane that acts on it,
 *   quietHours (the project's `quiet.hours`)
 * @param ctx  { now, lookup(id) -> { state: 'open'|'closed'|'missing', closedAt }, waiters: Map }
 * @returns { hangup: null | { rule, reason, move, since, holdsUp }, cannotTell: boolean }
 */
function decide(t, ctx) {
  const now = ctx.now;
  const status = String(t.status || '').toLowerCase();
  const none = { hangup: null, cannotTell: false };
  if (!OPEN_STATUSES.includes(status)) return none;
  if ((t.tags || []).some((x) => String(x).toLowerCase() === DEFERRED_TAG)) return none;
  if (t.move && t.move.waiting) return none;
  const holdsUp = (ctx.waiters && ctx.waiters.get(String(t.id).toLowerCase())) || 0;
  let cannotTell = false;
  const flag = (rule, reason, move, since) => ({ hangup: { rule, reason, move, since: iso(since), holdsUp }, cannotTell });

  const queuedSince = ms(t.queuedSince);
  const pr = t.pr || null;
  const prCounts = pr && (!Number.isFinite(queuedSince) || ms(pr.openedAt) >= queuedSince);

  // Who holds it, worked out once for rules 1, 2 and 6: a hand-run session's ticket is never the loops' move.
  // The relay's own notes (MAIN MOVED and the like) never make it the holder; in In Review a hand-run
  // session holds it only if it spoke after the ticket entered that status.
  const enteredAt = ms(t.statusSince);
  const holder = quietTicket.holderOf((t.comments || [])
    .filter((c) => !isRelay(c) && (status !== 'in review' || !Number.isFinite(enteredAt) || ms(c.at) >= enteredAt))
    .map((c) => ({ at: c.at, author: c.author })));
  const handRun = holder === quietTicket.HAND_RUN_SEAT || String(holder).endsWith(' ' + quietTicket.HAND_RUN_SEAT);
  const buildMove = handRun ? MOVES.HAND_RUN : MOVES.BUILD;
  const reviewMove = handRun ? MOVES.HAND_RUN : MOVES.REVIEW;

  // His word is in and the relay owes the next move: rule 3 owns that ticket, with its own 30 minutes.
  // A HELD BY HAND note means the relay leaves it alone on purpose, so rule 3 does not apply.
  const wordIn = Boolean(t.move && (t.move.answerIn || t.move.mergeStands)) && !t.heldByHand;
  const wordAt = ms(t.wordAt);
  // A merge word on a pull request that did merge is rule 1's to answer; an answer to a card keeps its 30 minutes.
  const mergedByWord = Boolean(t.move && t.move.mergeStands) && !t.heldByHand && pr && pr.state === 'MERGED';
  // While a HELD BY HAND note stands in his statuses, the relay leaves the ticket alone on purpose.
  const handHold = Boolean(t.heldByHand) && (status === 'needs your input' || status === 'ready to launch');

  // 1. Finished pull request, open ticket.
  if (prCounts) {
    if (pr.state === 'MERGED' || pr.state === 'CLOSED') {
      const seen = ms(pr.finishedSeenAt);
      if (Number.isFinite(seen) && (!wordIn || mergedByWord) && !handHold) {
        const from = latest(seen, t.statusSince, mergedByWord ? wordAt : NaN);
        if (now - from >= PR_GRACE_MS) {
          return flag('pr-finished',
            `Its pull request is ${pr.state.toLowerCase()}, but the ticket is still in ${label(status)} ${minutes(now - from)} later.`,
            status === 'building' || status === 'rework' ? buildMove : (status === 'in review' ? reviewMove : MOVES.RELAY), from);
        }
      }
    } else if (pr.state == null) cannotTell = true;
  }

  // 2. Pull request open, still Building.
  if (prCounts && status === 'building' && pr.state === 'OPEN') {
    const opened = ms(pr.openedAt);
    const building = ms(t.statusSince);
    if ((!Number.isFinite(building) || opened > building) && now - opened >= PR_GRACE_MS) {
      return flag('pr-open-building', `Its pull request has been open ${minutes(now - opened)}, but the ticket is still in Building.`, buildMove, opened);
    }
  }

  // 3. His word not acted on.
  if (wordIn && !mergedByWord) {
    const comments = t.comments || [];
    let at = wordAt;
    if (!Number.isFinite(at)) {
      // No word time given: fall back to his newest comment.
      let his = null;
      for (const c of comments) if (c.authorKind === 'human' && (!his || ms(c.at) >= ms(his.at))) his = c;
      at = his ? ms(his.at) : NaN;
    }
    if (Number.isFinite(at) && now - at >= WORD_GRACE_MS) {
      let why = '';
      let newest = null;
      for (const c of comments) {
        if (c.authorKind === 'human' || !isRelay(c) || ms(c.at) <= at) continue;
        if (!newest || ms(c.at) >= ms(newest.at)) newest = c;
      }
      if (newest) why = String(newest.body || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
      const base = `His word has been on it ${minutes(now - at)} and nothing has acted on it.`;
      return flag('word-not-acted', why ? `${base} The relay said: ${why.slice(0, 200)}` : base, MOVES.RELAY, at);
    }
  }

  if (status === 'queued') {
    const lookup = (id) => {
      const s = ctx.lookup(id);
      if (!s || s.state === 'missing') return 'unreadable';
      return s.state;
    };
    // 4. Waits on something that cannot finish.
    const bad = waitsOn.holdReasons(t, lookup, { handRun: false });
    const unfinishable = bad.reasons.filter((r) => /not a ticket id or link|could not be read/.test(r));
    if (unfinishable.length) {
      return flag('bad-waits-on', `It can never start: ${unfinishable[0]}.`, MOVES.YOURS, latest(t.queuedSince, t.statusSince));
    }
    // 5. Free, but for a hand-run session only. A ticket held for shared files is not free.
    if (t.fileHeld) return { hangup: null, cannotTell };
    const all = waitsOn.holdReasons(t, lookup, { handRun: true });
    // A monthly audit card left in Queued after a refused start is the relay's to retry, not a hand-run session's (SP-851).
    if (all.reasons.length === 1 && all.reasons[0] === 'hand-run session only' && !auditReport.hasCardTag(t.tags)) {
      const { ids } = waitsOn.readWaitsOn(waitsOn.waitsOnText(t));
      const free = latest(t.queuedSince, t.statusSince, ...ids.map((id) => (ctx.lookup(id) || {}).closedAt));
      if (Number.isFinite(free) && now - free >= handRunGrace(t)) {
        return flag('hand-run-free', `Nothing holds it back, but only a hand-run session may build it, and it has been free ${minutes(now - free)}.`, MOVES.HAND_RUN, free);
      }
    }
    return { hangup: null, cannotTell };
  }

  // 6. Quiet.
  if (['building', 'in review', 'rework'].includes(status)) {
    const lane = t.lane || {};
    if (lane.paused && !handRun) return { hangup: null, cannotTell };
    const since = handRun ? t.statusSince : iso(latest(t.statusSince, lane.resumedAt));
    const hours = (Number(t.quietHours) || quietTicket.QUIET_AFTER_HOURS) + QUIET_EXTRA_HOURS;
    const { findings, cannotTell: unknown } = quietTicket.findQuiet({
      tickets: [{ id: t.id, name: '', status, statusSince: since, comments: t.comments || [] }],
      now, thresholdHours: hours,
    });
    if (unknown.length) cannotTell = true;
    if (findings.length) {
      const f = findings[0];
      const move = status === 'in review' ? reviewMove : buildMove;
      return flag('quiet', `Nothing has been said or changed on it for ${quietTicket.durationText(f.hours)} in ${label(status)}.`, move, ms(f.quietSince));
    }
  }
  return { hangup: null, cannotTell };
}

/**
 * How long a ticket may sit free for a hand-run session before rule 5 flags it.
 * A report ticket whose audit is still running waits for its own level's time
 * limit (4 hours for standard, 6 for deep), not the usual 2: the run is
 * working on it, and its script ends it at that limit (SP-862).
 */
function handRunGrace(t) {
  if (!auditReport.isRunning(t.description)) return HAND_RUN_GRACE_MS;
  const own = auditReport.runningLimitMs(t.description);
  const longest = Math.max(...Object.values(auditReport.LEVELS).map((l) => l.timeLimitHours)) * MS_PER_HOUR;
  return Math.max(HAND_RUN_GRACE_MS, (own === null ? longest : own) + AUDIT_END_GRACE_MS);
}

function label(status) {
  return { building: 'Building', 'in review': 'In Review', rework: 'Rework', queued: 'Queued', 'needs your input': 'Needs Your Input', 'ready to launch': 'Ready to Launch' }[status] || status;
}

module.exports = {
  PR_GRACE_MS, WORD_GRACE_MS, HAND_RUN_GRACE_MS, AUDIT_END_GRACE_MS, QUIET_EXTRA_HOURS, handRunGrace, MOVES, DEFERRED_TAG, OPEN_STATUSES, decide,
};
