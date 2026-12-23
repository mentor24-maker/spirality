'use strict';

/**
 * relayLane — the pure decisions of Spirality's relay pass that are NOT
 * already in mergeOnComment.
 *
 * WHY THIS EXISTS (2026-10-13, task 86bchpkxz). Dane wrote "merge PR #4" on
 * a Ready to launch ticket at 9:23 AM and nothing read it for four hours:
 * Spirality ran only loop-build and loop-review, and neither one merges.
 * `mergeOnComment` already decides WHETHER his word authorizes a merge
 * (mergeDecision) and whether GitHub will allow it (githubGate). What was
 * missing is the hands: a pass that reads the queue, carries those decisions
 * out, and writes the record back. That pass is the `relay` command in
 * scripts/clickup.mjs; the parts of it that can be decided without a network
 * live here, so each is tested without ClickUp or GitHub.
 *
 * Four small questions:
 *
 *   1. What do the threaded replies under one of his comments say about an
 *      earlier pass's answer?            → markerBookkeeping
 *   2. After the merge, Live or Queued?  → mergeDestination
 *   3. What does `gh pr view` need to be asked for, so githubGate can read
 *      every field it looks at?          → PR_VIEW_FIELDS
 *   4. His reply on a `Needs your input` ticket: move it, and where?
 *                                        → handbackAnswer, handbackPlan
 *   5. A PR his word cannot merge because it conflicts: file a catch-up
 *      ticket, or is one already on file? → conflictFilingPlan
 *   6. His close word on a `Ready to launch` ticket: is its work merged
 *      (or, with no PR at all, did a Close card ask for it), so it goes to
 *      Live, or does the relay say why not? → closePlan, questionCardMove
 *   7. The project's own pre-merge step: run it, then merge pinned to the
 *      commit it saw, or merge nothing?  → mergeWithPreMergeStep
 *   8. What the project's bus hears about a merge or a first refusal, and
 *      what a bus post that did not land becomes → mergedBusLine,
 *      conflictBusLine, tellBus, busAnnouncer
 *   9. A conflict hand-off already said: still quiet, or a day old and
 *      news again?                        → stalledHandOffPlan
 *
 * Nothing here merges, posts, or reads a config (the merge step below is handed
 * the commands that do, so its order can be tested). Every project-specific value
 * (the operator's id, the merge phrases, the repository) reaches the relay
 * through the project config at the door, never through this file.
 */

const { latestMergeMarker, countMergeRefusals, isMergeCommand, isMergeChoiceAnswer, isAcknowledgment } = require('./mergeOnComment');
const { REFUSAL_CODES } = require('./refusalClass.js');
const { labelPost } = require('./trackerBus.js');
const {
  answerAwaitingHandback, operatorComments, commentAt, handbackDestination, isCloseCommand, latestCloseRefusal,
  repliesShowHandbackDone, repliesShowHandbackFailure, isEscalationCard, repliesShowNoMergeOffered,
} = require('./busRelayPlan.js');
const { readYourMove, bannerLabel, BANNER_RULE, readPostedMergeChoice } = require('./operatorCard.js');
const { NEXT_SLICE_RE, mergeDestination } = require('./nextSlice.js');
const {
  findConflictTicket, shouldFileConflictTicket, handOffStalled, stalledHandOffLine, stalledHandOffHeadline, conflictVerdictKind,
} = require('./conflictWork.js');
const { REWORK, QUEUED, IN_PROGRESS_STATUSES, DISPLAY, statusOf } = require('./loopStatuses.js');

/**
 * The statuses in which a filed catch-up ticket is still work a loop will do
 * (SP-100): Rework and Queued the build loop claims, Building and In review a
 * pass is moving. Anywhere else (Ready to launch, Needs your input, Live) the
 * catch-up already landed or is parked on Dane, and no loop will touch it
 * again, so a conflict that persists is a NEW conflict and needs new work.
 */
const CATCH_UP_WORKED_STATUSES = Object.freeze([REWORK, QUEUED, ...IN_PROGRESS_STATUSES]);

/**
 * Every field githubGate reads, plus the ones the relay itself needs (url,
 * headRefOid, mergedAt, headRefName, and baseRefName for the pre-merge
 * step). Asking for fewer would make the gate answer "cannot tell" for a
 * field it was never given; asking here, in one list, is what
 * keeps the dry run and the real pass reading the same pull request.
 */
const PR_VIEW_FIELDS = Object.freeze([
  'state', 'isDraft', 'mergeable', 'mergeStateStatus', 'reviewDecision',
  'statusCheckRollup', 'url', 'headRefOid', 'mergedAt', 'number', 'headRefName',
  'baseRefName',
]);

/**
 * Read one operator comment's reply thread into the bookkeeping mergeDecision
 * wants: is this authorization spent (a terminal marker), or was it refused,
 * and if so for what reason, when, and how many times for that reason?
 *
 * Copied from the loop body of StarCaster's bus-relay (scripts/
 * clickup_direct.mjs), where it was inline and untested; the rules are
 * mergeOnComment's, read through its own parser so the writer and the reader
 * cannot drift.
 */
function markerBookkeeping(replies) {
  const marker = latestMergeMarker(replies);
  if (!marker) return { marker: null, handled: false, refused: null, refusedAt: '', refusedCount: 0 };
  if (marker.kind === 'refused') {
    return {
      marker,
      handled: false,
      refused: marker.reason,
      refusedAt: marker.at || '',
      refusedCount: countMergeRefusals(replies, marker.reason),
    };
  }
  return { marker, handled: true, refused: null, refusedAt: '', refusedCount: 0 };
}

/**
 * Fold one comment's bookkeeping into the maps mergeDecision takes. Returns
 * the same object it was given, mutated, so a caller can build the maps in a
 * loop with no second copy of the key-stringing rule.
 */
function recordBookkeeping(books, commentId, keeping) {
  const id = String(commentId);
  if (keeping.handled) books.handled.add(id);
  if (keeping.refused != null) {
    books.refused.set(id, keeping.refused);
    books.refusedAt.set(id, keeping.refusedAt);
    books.refusedCount.set(id, keeping.refusedCount);
  }
  return books;
}

function emptyBooks() {
  return { handled: new Set(), refused: new Map(), refusedAt: new Map(), refusedCount: new Map() };
}

/**
 * THE HAND-BACK: where an answered `Needs your input` ticket goes
 * (task 86bchpkxz, slice 2).
 *
 * The rules are busRelayPlan's, unchanged: the newest machine-written
 * question card is the question, his newest comment after it is the answer,
 * a hold-by-hand marker newer than the card withholds the move, an answer
 * already carrying the `[bus-relay-handback-done]` reply is spent, and
 * `handbackDestination` reads the answer ("close it") and then the ticket's
 * PR to pick `Queued`, `Rework` or `Live`. Two questions, because the second
 * needs a read the first decides whether to spend:
 *
 *   handbackAnswer(...)  which of his comments, if any, answers the card?
 *   handbackPlan(...)    given that answer's reply thread and the PR's
 *                        state, what does this pass do?
 *
 * WHERE THIS DIFFERS FROM STARCASTER, on purpose. StarCaster's bus-relay
 * relays his words to a party line and moves the ticket only on an answer
 * that was DELIVERED there (or receipted). Spirality has no party line: the
 * ticket is the only place his answer goes, and the loops read it there, so
 * an answer on the ticket is delivered by being written. The other half of
 * StarCaster's rule does not carry over: on a ticket with NO card it moves on
 * any comment relayed for the first time, and "first time" is a relay marker
 * Spirality never writes. Without it an old comment and a new one look the
 * same, so a ticket with no card is reported and left where it is — the
 * narrow mistake (a session moves it by hand) instead of the generous one
 * (a loop takes a ticket out of his status on something he said last week).
 * Spirality's `ask` always writes a card, so this is the hand-parked case.
 *
 * `teammates` (SP-302, Dane's choice A, 2026-11-14): on `Needs your input`
 * the relay passes true, so another person's reply to the card is the answer
 * and hands the ticket back, the same as his. The close word on `Ready to
 * launch` (closePlan) is read with it false: that status waits on him.
 */
const HANDBACK_WATCH = { label: 'Loop Queue', handback: { 'needs your input': 'Queued' } };

function handbackAnswer({ comments, operatorId, isMachine, teammates = false, spent = [] }) {
  const spentIds = new Set((spent || []).map(String));
  const handled = spentIds.size ? (c) => spentIds.has(String(c && c.id)) : undefined;
  return answerAwaitingHandback({ comments, operatorId, isMachine, teammates, handled, delivered: () => true });
}

/**
 * Which earlier answers must the relay read before it acts on a TEAMMATE's
 * (SP-302 round 2)? The ids of every other person's comment after the newest
 * card, older than the answer, newest first. If one of them carries the
 * `[bus-relay-handback-done]` reply, the hand-back already happened and the
 * ticket was parked here again by hand: pass those ids back to
 * handbackAnswer as `spent` and only his own word moves it.
 *
 * Empty when the answer is his own (his word moves a re-parked ticket as it
 * always has, and handbackPlan reads its own replies), or when nothing is
 * answered.
 */
function earlierAnswerIds({ comments, verdict, operatorId, isMachine }) {
  if (!verdict || verdict.state !== 'answered' || !verdict.answer) return [];
  if (Number(verdict.answer?.user?.id) === Number(operatorId)) return [];
  const all = Array.isArray(comments) ? comments : [];
  return operatorComments(all, { operatorId, isMachine, teammates: true })
    .filter((c) => commentAt(c) > verdict.questionAt && commentAt(c) <= verdict.answerAt
      && String(c.id) !== String(verdict.answer.id))
    .sort((a, b) => commentAt(b) - commentAt(a))
    .map((c) => c.id);
}

/**
 * @param status        the ticket's status now
 * @param verdict       handbackAnswer()'s result
 * @param answerReplies the reply thread under verdict.answer (read only when
 *                      verdict.state is 'answered'; otherwise ignored)
 * @param pr            null for no `PR opened:` line, else { number, state }
 *                      with state '' and a `why` when it could not be read
 * @param description   the ticket's description; its "Next slice:" line
 *                      decides Live or Queued when the PR is already merged
 * @param noticeboard   true when the ticket is a noticeboard
 *                      (lib/loopNoticeboards.js isNoticeboard): a steward's
 *                      question in the project's own queue (SP-356). It is
 *                      not work, so an answer sends it back to Live, where no
 *                      loop claims, never to Queued or Rework
 * @returns { act, target, why, failureNoted }
 *          act: 'move' | 'waiting' | 'held' | 'no-card' | 'handled' | 'skip' | 'cannot-tell'
 */
function handbackPlan({ status, verdict, answerReplies, pr, description, noticeboard = false, operatorId = null }) {
  const quiet = (act, why) => ({ act, target: null, why, failureNoted: false });
  const state = verdict && verdict.state;
  if (state === 'hand-held') return quiet('held', 'a "HELD BY HAND" note is newer than the question card — the session driving it moves it');
  if (state === 'no-question') {
    return quiet('no-card', 'there is no machine-written question card on this ticket, so no reply can be told apart from an older one — a session must move it');
  }
  if (state === 'none') return quiet('waiting', 'no reply of his is newer than the question card');
  if (state === 'handled') {
    return quiet('handled', 'an answer to the card was already acted on and the ticket was parked here again by hand, so it waits on his own word');
  }
  if (state !== 'answered') return quiet('cannot-tell', `the answer could not be read (${state || 'no verdict'})`);
  if (repliesShowHandbackDone(answerReplies)) {
    return quiet('handled', 'his newest answer was already acted on — the ticket was parked here again by hand, so it stays');
  }
  if (noticeboard) {
    // Before the bus moved into the project's own queue (SP-356) the
    // steward's questions sat in a project no lane read; now Queued there is
    // claimable, so a noticeboard goes back to Live, readable as the bus.
    if (!handbackDestination(HANDBACK_WATCH, status, true, null, '', '').target) return quiet('skip', '');
    return {
      act: 'move', target: 'Live', failureNoted: repliesShowHandbackFailure(answerReplies),
      why: 'it is a noticeboard, not work, so it goes back to Live, where no loop claims it; the answer stays on it for the bus to read',
    };
  }
  // A MERGE ANSWER (SP-506). On an open PR, his own whole-comment answer is a
  // merge when the card named a merge choice and he wrote its letter or a
  // merge phrase; the merge step then decides, with every gate. A merge phrase
  // on a card that named none is not a merge and not an answer for the builder.
  const prOpen = Boolean(pr) && String(pr.state || '').trim().toUpperCase() === 'OPEN';
  const hisOwn = operatorId != null && Number(verdict.answer?.user?.id) === Number(operatorId);
  const said = verdict.answer && verdict.answer.comment_text;
  if (prOpen && operatorId != null) {
    const letter = readPostedMergeChoice(verdict.questionText);
    // His newest REAL answer decides: "A" then "thanks" is still "A", but "A"
    // then "B" (or "close it") is a "B". 
    const hisAnswers = (Array.isArray(verdict.answers) && verdict.answers.length ? verdict.answers : [verdict.answer])
      .filter((c) => c && Number(c.user && c.user.id) === Number(operatorId));
    const decisive = [...hisAnswers].sort((a, b) => commentAt(b) - commentAt(a)).find((c) => !isAcknowledgment(c.comment_text));
    if (letter && decisive && isMergeChoiceAnswer(decisive.comment_text, letter)) {
      return {
        act: 'merge', target: null, letter, cardAt: verdict.questionAt, failureNoted: false,
        why: `his answer is the card's merge choice (${letter}), so the merge step decides, with every gate`,
      };
    }
    if (!letter && hisOwn && isMergeCommand(said)) {
      if (repliesShowNoMergeOffered(answerReplies)) {
        return quiet('handled', 'his merge word was already answered: the card offered no merge, so the ticket stays');
      }
      return { act: 'no-merge-offered', target: null, failureNoted: false, why: 'the card he answered offered no merge, so his merge word is not one' };
    }
  }
  const plan = handbackDestination(
    HANDBACK_WATCH, status, true, pr || null, verdict.answer && verdict.answer.comment_text, description,
  );
  return { ...plan, failureNoted: repliesShowHandbackFailure(answerReplies) };
}

/**
 * THE CLOSE WORD ON A `Ready to launch` TICKET (2026-10-31, SP-68).
 *
 * The hand-back above reads answers only on `Needs your input`. SP-64, a
 * catch-up ticket with no PR of its own, sat in Ready to launch after the PR
 * it unstuck merged, and its card could only tell Dane to move it to Live
 * himself, which the page cannot do. So his close word there is read too,
 * on the hand-back's own rules: the newest machine card is the question, a
 * "HELD BY HAND" note newer than it withholds the move, and an answer that
 * already carries the done marker is spent.
 *
 * One rule more, because Ready to launch is a status that waits on a merge:
 * the ticket goes to Live only when its work IS merged. That is its own PR,
 * or, with none of its own, the PR it was filed to unstick (the `- PR:` line
 * of a catch-up ticket's description). Anything else is said once, as a
 * reply under his word, and the word stays good for the pass after the merge.
 *
 * NO PULL REQUEST ANYWHERE, AND A CLOSE CARD (2026-11-17, SP-375). SP-370
 * was an operational step with no pull request. loop-review passed it and
 * parked it here with "Your move: Close"; Dane wrote close three times and
 * the relay refused each one, because nothing showed its work merged. With
 * no PR there is nothing to merge: the review card asking for Close is the
 * loop's word that the work is done and read back. So with no PR of its own,
 * none it was filed to unstick, and a question card whose move is Close, his
 * close word moves it to Live. A Reply or Merge card (or one naming no move)
 * still refuses, and every case with a PR keeps the rule above.
 *
 * @param verdict       handbackAnswer()'s result for the ticket
 * @param answerReplies the reply thread under verdict.answer
 * @param ownPr         null for no `PR opened:` line, else { number, state }
 *                      (state '' with a `why` when it could not be read)
 * @param unstuckPr     the same shape for the PR it was filed to unstick, or
 *                      null; read only when there is no PR of its own
 * @param questionMove  the move the question card he answered ends with
 *                      ('Merge' | 'Close' | 'Reply' | null), from
 *                      questionCardMove. Read only when there is no PR at all.
 * @returns { act, target, why, pending }
 *          act: 'not-close' (no close word to act on: the merge step decides)
 *             | 'move' | 'refuse' | 'refused-quiet' | 'cannot-tell'
 *          pending (on a refusal): true only while the PR is still open, the
 *          one case where a later merge can still close it
 */
function closePlan({ verdict, answerReplies, ownPr, unstuckPr, questionMove = null }) {
  const pass = (why) => ({ act: 'not-close', target: null, why });
  const state = verdict && verdict.state;
  if (state === 'hand-held') return pass('a "HELD BY HAND" note is newer than the question card');
  if (state !== 'answered') return pass('no answer of his is newer than the question card');
  if (!isCloseCommand(verdict.answer && verdict.answer.comment_text)) return pass('his newest answer is not a close word');
  if (repliesShowHandbackDone(answerReplies)) return pass('his close word was already acted on');

  const pr = ownPr || unstuckPr || null;
  const which = pr ? `PR #${pr.number || '?'}` : '';
  const whose = ownPr ? `its own ${which}` : `${which}, the pull request this ticket was filed to unstick,`;
  let refusal;
  let pending = false;
  if (!pr && questionMove === 'Close') {
    return {
      act: 'move', target: 'Live',
      why: 'your answer says to close it, the review card that asked for Close passed it, and no pull request goes with it',
    };
  }
  if (!pr) {
    refusal = 'this ticket has no pull request of its own and names none it was filed to unstick, so nothing shows its work is merged';
  } else {
    const prState = String(pr.state || '').trim().toUpperCase();
    if (prState === 'MERGED') {
      return { act: 'move', target: 'Live', why: `your answer says to close it, and ${whose} is merged` };
    }
    if (!prState) {
      return {
        act: 'cannot-tell', target: null,
        why: `${which} could not be read (${pr.why || 'reason unknown'}), so whether its work is merged is unknown — left in Ready to launch`,
      };
    }
    pending = prState === 'OPEN';
    refusal = pending
      ? `${whose} is still open, so its work is not live yet`
      : `${whose} was closed without merging, so its work never landed`;
  }
  const said = latestCloseRefusal(answerReplies);
  if (said === refusal) return { act: 'refused-quiet', target: null, why: `${refusal} (already said)`, pending };
  return { act: 'refuse', target: null, why: refusal, pending };
}

/**
 * The move a POSTED card's ask ends with ('Merge' | 'Close' | 'Reply'), or
 * null (SP-375). `readYourMove` reads the @@NEEDED text `ask` was given; a
 * posted card carries that text inside its banner, between the `NEEDED FROM
 * …:` label and the closing rule, each line possibly wrapped in `**`. So the
 * ask is lifted out of the banner first, the way the ticket page's
 * `cardMove` reads it, then read by the same rule.
 */
function postedCardMove(text) {
  const unbold = (l) => String(l).trim().replace(/^\*\*\s*/, '').replace(/\s*\*\*$/, '').trim();
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const label = bannerLabel().trim();
  const at = lines.findIndex((l) => unbold(l).startsWith(label));
  if (at === -1) return null;
  const ask = [unbold(lines[at]).slice(label.length).trim()];
  for (const line of lines.slice(at + 1)) {
    if (unbold(line) === BANNER_RULE) break;
    ask.push(unbold(line));
  }
  return readYourMove(ask.join('\n'));
}

/** The newest machine-written question card, as { id, text, at }, or null (SP-627). */
function newestQuestionCard({ comments, isMachine }) {
  const machine = typeof isMachine === 'function' ? isMachine : () => false;
  const cards = (Array.isArray(comments) ? comments : [])
    .filter((c) => isEscalationCard(c && c.comment_text) && machine(c));
  if (!cards.length) return null;
  const newest = cards.reduce((a, c) => (commentAt(c) > commentAt(a) ? c : a));
  return { id: newest.id, text: newest.comment_text, at: commentAt(newest) };
}

/**
 * The move the newest machine-written question card on a ticket ends with,
 * or null when there is no card or it names no move. The card is found the
 * way handbackAnswer finds the question (a machine comment carrying the
 * banner, newest by time), so the card read here is the one his answer
 * answers.
 */
function questionCardMove({ comments, isMachine }) {
  const machine = typeof isMachine === 'function' ? isMachine : () => false;
  const cards = (Array.isArray(comments) ? comments : [])
    .filter((c) => isEscalationCard(c && c.comment_text) && machine(c));
  if (!cards.length) return null;
  const newest = cards.reduce((a, c) => (commentAt(c) > commentAt(a) ? c : a));
  return postedCardMove(newest.comment_text);
}

/**
 * THE CONFLICT HAND-OFF: file a catch-up ticket, or is one already on file?
 * (task 86bctbev9).
 *
 * Dane wrote "merge" on PR #12 and PR #13 on 2026-10-27; both conflicted with
 * `main`, and the relay posted a hand-off saying filing the resolution "did
 * not succeed" — when no filing had been attempted at all. Nothing picked
 * either up. The contract says a conflict files a `Queued` ticket for the
 * build loop; this is the decision half of that, conflictWork's rules
 * unchanged.
 *
 * The relay runs every ten minutes and a conflict can last a day, so the one
 * thing this must never do is file twice for one conflict. Two places can
 * show a filing, read in this order:
 *
 *   1. the newest `CONFLICT TICKET FILED: PR #<n>` trail on the waiting
 *      ticket (findConflictTicket) — the record the relay writes after filing;
 *   2. an open ticket in the queue with exactly the name a filing would use —
 *      the case where the ticket was created but the trail comment did not
 *      post, so the next pass records it instead of filing a second one.
 *
 * A filing counts only while a loop still works it (SP-100). On 2026-11-02
 * PR #64's first catch-up ticket SP-90 was built, reviewed and parked in
 * Ready to launch; six minutes later PR #66 merged and #64 conflicted again.
 * The trail was read by PR number alone, so every pass for five hours said
 * "SP-90 already on file" while nothing could ever build it. So the trail's
 * ticket status is an input: in a worked status it is on file; in any other
 * status a new ticket is filed (`refiledFrom` names the old one); and when
 * its status could not be read the answer is `cannot-tell`, never "on file".
 *
 * @param comments    the waiting ticket's comments, newest first
 * @param prNumber    the conflicting PR
 * @param queueTasks  the open tickets in the Loop Queue (the pass's list read)
 * @param ticketName  conflictTicketName(...) for this PR
 * @param localVerdict the local conflict check, or null when none ran
 * @param filedStatus the status of the ticket the newest trail names, or
 *                    null/'' when it could not be read
 * @returns { act: 'none' | 'already-filed' | 'file' | 'cannot-tell', filed, recorded, refiledFrom }
 *          `filed` is { id, url } when one is on file (or, on cannot-tell,
 *          the one that could not be read); `recorded` says whether the
 *          trail comment already names it; `refiledFrom` is { id, url,
 *          status } when an earlier catch-up left the loop's statuses.
 */
function conflictFilingPlan({ comments, prNumber, queueTasks, ticketName, localVerdict, filedStatus }) {
  if (!shouldFileConflictTicket(localVerdict)) return { act: 'none', filed: null, recorded: false, refiledFrom: null };
  const trail = findConflictTicket(comments, prNumber);
  let refiledFrom = null;
  if (trail) {
    const filed = { id: trail.id, url: trail.url };
    const status = statusOf(String(filedStatus || ''));
    if (!status) return { act: 'cannot-tell', filed, recorded: true, refiledFrom: null };
    if (CATCH_UP_WORKED_STATUSES.includes(status)) return { act: 'already-filed', filed, recorded: true, refiledFrom: null };
    refiledFrom = { ...filed, status: DISPLAY[status] || status };
  }
  const twin = (queueTasks || []).find((t) => t && t.name === ticketName
    && CATCH_UP_WORKED_STATUSES.includes(statusOf(t))
    && !(refiledFrom && String(t.id).toLowerCase() === String(refiledFrom.id).toLowerCase()));
  if (twin) return { act: 'already-filed', filed: { id: String(twin.id), url: twin.url }, recorded: false, refiledFrom };
  return { act: 'file', filed: null, recorded: false, refiledFrom };
}

/**
 * One line per ticket, the shape the dry run and the real pass both print,
 * so a reader comparing the two logs sees the same words. `outcome` is the
 * relay's own vocabulary; `detail` is the reason in plain words.
 */
function relayLine({ task, status, outcome, detail }) {
  const name = task && task.name ? ` "${task.name}"` : '';
  const id = task && task.id ? task.id : '?';
  return `${id}\t${status || '?'}\t${outcome}\t${detail}${name}`;
}

// ------------------------------------------------ the project's pre-merge step

/**
 * A project's own step in the merge (SP-185): `preMergeCommand` in its
 * `spirality.project.json`, run by the relay once every gate says "merge" and
 * before `gh pr merge`. WaveCenter's is what applies a pull request's
 * database change to its live database on Dane's word; before it moved onto
 * this loop its own merge lane did that from the exact commit about to merge
 * and merged nothing when the apply failed. This keeps both halves of that:
 *
 *   - The step is told the head commit it is running for, and `gh pr merge`
 *     is passed `--match-head-commit` with that same commit, so a push that
 *     lands between the step and the merge makes GitHub refuse the merge
 *     instead of merging work the step never saw.
 *   - Any exit but 0, a time-out, or a step that could not start merges
 *     nothing. It is refused through the relay's ordinary refusal path, so
 *     his word stays unspent: each later pass runs the step again and merges
 *     when it passes, and says nothing new while it fails the same way.
 *
 * No key, no step. Nothing here knows what a project's step does.
 *
 * EVERY MERGE IS PINNED, STEP OR NO STEP (SP-470). The review PASS names the
 * commit it reviewed, and before anything runs `reviewedCoversHead` proves the
 * branch's head is that commit, or that commit plus clean catch-ups of main
 * and nothing else. `gh pr merge` then always carries `--match-head-commit`
 * with the head it just checked, so a push landing between the check and the
 * merge makes GitHub refuse the merge instead of merging work nobody
 * reviewed. Before this, a project with no step merged whatever the branch
 * held when `gh` ran.
 */
const PRE_MERGE_TIMEOUT_MS = 10 * 60 * 1000;

/*
 * THE STEP ENDS INSIDE THE RELAY'S OWN PASS (SP-483). `scripts/run_relay.sh`
 * stops the whole relay part of a pass after its budget (480 seconds, less
 * with application checks), well under the step's 10 minutes. A slow step
 * used to be killed together with the relay: its own time-out never fired,
 * nothing was written on the ticket, and every later ticket in that pass was
 * skipped, every pass. So the runner tells the relay its budget
 * (RELAY_TIME_LIMIT_SECONDS), and the step gets 10 minutes or what is left
 * of the budget after a reserve, whichever is shorter. The reserve is the
 * time the refusal note and the rest of the pass need. When less than the
 * minimum is left, the step is not started at all this pass: nothing is
 * written, his word stays unspent, and the next pass runs it.
 */
const PRE_MERGE_RESERVE_MS = 60 * 1000;
const PRE_MERGE_MIN_MS = 30 * 1000;

/** A limit in plain words: "10 minutes", "90 seconds". */
function limitWords(ms) {
  const s = Math.round(ms / 1000);
  if (s >= 60 && s % 60 === 0) return `${s / 60} minute${s === 60 ? '' : 's'}`;
  return `${s} second${s === 1 ? '' : 's'}`;
}

/**
 * How long the step may run now. `timeLeftMs` is what is left of the relay's
 * budget (null or undefined: no budget given, a run by hand or an older
 * runner, so today's 10 minutes).
 *
 * @returns {{ run: true, timeoutMs: number } | { run: false, why: string }}
 */
function preMergeStepLimit({ timeLeftMs, maxMs = PRE_MERGE_TIMEOUT_MS, reserveMs = PRE_MERGE_RESERVE_MS, minMs = PRE_MERGE_MIN_MS } = {}) {
  if (timeLeftMs === null || timeLeftMs === undefined || !Number.isFinite(Number(timeLeftMs))) return { run: true, timeoutMs: maxMs };
  const usable = Math.floor(Number(timeLeftMs) - reserveMs);
  if (usable < minMs) {
    return { run: false, why: `not enough of the pass left for the pre-merge step (${Math.max(0, Math.round(Number(timeLeftMs) / 1000))} seconds left, it needs ${Math.round((minMs + reserveMs) / 1000)}); next pass` };
  }
  return { run: true, timeoutMs: Math.min(maxMs, usable) };
}

/**
 * The relay's budget from the runner's environment: a function giving the
 * milliseconds left, measured from `startedAtMs`, or null with no budget.
 */
function relayTimeLeft({ limitSeconds, startedAtMs, now = Date.now }) {
  const secs = Number(limitSeconds);
  if (limitSeconds === undefined || limitSeconds === null || String(limitSeconds).trim() === '' || !Number.isFinite(secs) || secs <= 0) return null;
  return () => secs * 1000 - (now() - startedAtMs);
}

/** SP-655: leads the refusal note when the pull request has database files and the step failed. */
const DATABASE_HELD_OPENER = 'This pull request changes the database, and Spirality\'s check could not confirm the change is on the live database, so it has not merged. Run the file below; it merges by itself on a later pass, no second merge needed.';

/** The run blocks for a pull request's database files: two blank lines between them (DOCTRINE 6.5). */
function databaseBlocksText(files, blockFor, commit) {
  return files.map((f) => blockFor(f, commit)).join('\n\n\n');
}

/**
 * SP-681: what Spirality's reader said about a pull request's database files,
 * as a refusal, or null when production has them all. `answer` is
 * `checkProductionSql`'s ({ state, files?, reason?, noSettings? }); anything
 * else, including none at all, holds. `why` names the files or the reason and
 * nothing that changes pass to pass, so a repeat is not posted again.
 */
function databaseHold({ answer, pr, head, base, blockOf }) {
  const a = answer && typeof answer === 'object' ? answer : null;
  if (a && (a.state === 'ok' || a.state === 'none')) return null;
  if (a && a.state === 'missing' && Array.isArray(a.files) && a.files.length) {
    const blocks = a.files.map((f) => blockOf(f, a.onMain && a.onMain.includes(f) ? base : head)).join('\n\n\n');
    const earlier = (a.onMain || []).filter((f) => a.files.includes(f));
    return {
      refusalCode: REFUSAL_CODES.databaseNotOnProduction,
      why: `Spirality's reader found ${a.files.length} database file${a.files.length === 1 ? '' : 's'} not on production: ${a.files.join(', ')}`,
      plainEnglish: `${DATABASE_HELD_OPENER}\n\n\n${blocks}\n\n\n${earlier.length ? `${earlier.length === 1 ? 'This file is' : 'These files are'} already on main (${earlier.join(', ')}) and ${earlier.length === 1 ? 'has' : 'have'} not run either, so ${earlier.length === 1 ? 'it' : 'they'} hold${earlier.length === 1 ? 's' : ''} this merge too. ` : ''}Spirality read production's own record of what has run, and nothing was merged.`,
    };
  }
  if (a && a.state === 'cannot-tell' && a.noSettings) {
    return {
      refusalCode: REFUSAL_CODES.databaseSettingsMissing,
      why: `PR #${pr.number} changes the database and the project has no reader settings (productionSql) for Spirality to check it`,
      plainEnglish: 'This pull request changes the database, and the project has a database folder but no `productionSql` settings in its `spirality.project.json`, so Spirality cannot read its production database and nothing was merged. A pull request that changes the database is held until the settings are added.',
    };
  }
  const reason = a && a.state === 'cannot-tell' && a.reason ? a.reason : 'no reading of production was made';
  return {
    refusalCode: REFUSAL_CODES.databaseCheckCannotTell,
    why: `Spirality could not read production to check PR #${pr.number}'s database files (${reason})`,
    plainEnglish: `This pull request changes the database, and Spirality could not read the production database to see whether the change has run (${reason}), so nothing was merged. It never merges on a reading it could not make; the next pass tries again.`,
  };
}

/** SP-655: the Merged: note's words when a database pull request merged with no step to check it. */
function databaseUncheckedLines(database) {
  if (!database) return [];
  const files = database.files || [];
  if (database.unread) {
    return [
      'The relay could not read which files this pull request changes, and this project has no check step, so nothing confirmed whether the database change was run before it merged. If this pull request changes the database, make sure its file has been run.',
      '',
    ];
  }
  if (!files.length) return [];
  return [
    `This pull request changes the database, and this project has no check step, so nothing confirmed the change was run before it merged. Make sure ${files.length === 1 ? 'this file has' : 'these files have'} been run:`,
    '',
    '',
    database.blocks,
    '',
    '',
  ];
}

const PRE_MERGE_TAIL_LINES = 10;
const PRE_MERGE_TAIL_CHARS = 1500;

/** What the step is told, in its environment. */
function preMergeEnv({ pr, headSha, baseBranch, ticketId, databaseFiles = [] }) {
  return {
    // SP-655: the pull request's database files, one path per line, empty for
    // none. A check step only reads the live database and compares; it never
    // runs SQL.
    LOOP_DATABASE_FILES: (databaseFiles || []).join('\n'),
    LOOP_PR_NUMBER: String(pr.number),
    LOOP_PR_URL: String(pr.url || ''),
    LOOP_HEAD_SHA: String(headSha || ''),
    LOOP_BASE_BRANCH: String(baseBranch || ''),
    LOOP_TICKET_ID: String(ticketId || ''),
  };
}

/** The last `lines` non-blank lines of a step's output, at most `chars` long. */
function outputTail(text, lines = PRE_MERGE_TAIL_LINES, chars = PRE_MERGE_TAIL_CHARS) {
  const kept = String(text || '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  const tail = kept.slice(-lines).join('\n');
  return tail.length > chars ? `…${tail.slice(-chars)}` : tail;
}

/** The command as one readable line, for logs and notes. */
function commandLine(command) {
  return command.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : JSON.stringify(a))).join(' ');
}

/**
 * The `gh pr merge` arguments, always pinned to `headSha` (SP-470): the head
 * `reviewedCoversHead` checked. Throws with no commit, so an unpinned merge
 * cannot be built by mistake.
 */
function mergeArgs({ number, repo, headSha }) {
  if (!headSha) throw new Error('mergeArgs needs the head commit to pin the merge to (SP-470)');
  return ['pr', 'merge', String(number), '--repo', repo, '--squash', '--delete-branch', '--match-head-commit', headSha];
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;
/** How many catch-up merges on top of the reviewed commit are walked before giving up. */
const MAX_CATCH_UPS = 50;

/**
 * Is everything on the branch at `headSha` something review passed (SP-470)?
 *
 * The review PASS names `reviewedSha`. After it, the relay catches every
 * Ready to launch branch up with main (SP-294, `gh pr update-branch`), which
 * adds a merge commit on top, so the head is often not the reviewed commit
 * itself. This walks from the head back to the reviewed commit along first
 * parents. Each commit on the way must be:
 *
 *   - a merge with exactly two parents,
 *   - whose second parent is already on `baseRef` (it merged main in, not
 *     some other branch), and
 *   - whose contents are exactly what git's own merge of its two parents
 *     makes (`git merge-tree --write-tree`, exit 0, same tree): no conflict
 *     resolved by hand, no change slipped into the merge.
 *
 * `alsoReviewed` lists other commits a loop PASS named for this same branch
 * (a catch-up ticket's, after it resolved a conflict on it); reaching any of
 * them counts the same as reaching `reviewedSha`.
 *
 * Anything else is work review never saw. `git(args)` is injected and
 * returns `{ status, stdout, stderr }`; the caller has already fetched the
 * base branch and the PR's head. A git read that fails is `cannotTell`,
 * never a pass.
 *
 * @returns {{ ok: true, catchUps: number }
 *         | { ok: false, cannotTell: boolean, why: string }}
 */
function reviewedCoversHead({ reviewedSha, alsoReviewed = [], headSha, baseRef, git }) {
  const reviewed = String(reviewedSha || '').toLowerCase();
  const head = String(headSha || '').toLowerCase();
  if (!FULL_SHA_RE.test(reviewed)) return { ok: false, cannotTell: false, why: 'the review PASS names no reviewed commit' };
  if (!FULL_SHA_RE.test(head)) return { ok: false, cannotTell: true, why: 'GitHub did not say which commit the pull request\'s branch is at' };
  // Every commit a loop PASS names for this branch: the ticket's own, and a
  // catch-up ticket's (it reviewed the branch after resolving a conflict).
  const anchors = new Set([reviewed, ...(alsoReviewed || []).map((x) => String(x || '').toLowerCase()).filter((x) => FULL_SHA_RE.test(x))]);
  if (anchors.has(head)) return { ok: true, catchUps: 0 };
  if (typeof git !== 'function') return { ok: false, cannotTell: true, why: 'no git runner was given to check the commits after the reviewed one' };
  const short = (sha) => sha.slice(0, 12);
  const read = (args) => {
    const r = git(args) || {};
    return { ok: r.status === 0 && !r.error, status: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim().split('\n')[0] };
  };
  let cur = head;
  for (let i = 0; i < MAX_CATCH_UPS; i++) {
    const parents = read(['rev-list', '--parents', '-n', '1', cur]);
    if (!parents.ok) return { ok: false, cannotTell: true, why: `git could not read commit ${short(cur)} (${parents.err || `exit ${parents.status}`})` };
    const ps = parents.out.split(/\s+/).filter(Boolean).slice(1);
    if (ps.length !== 2) {
      return { ok: false, cannotTell: false, why: `commit ${short(cur)} was added after the reviewed commit ${short(reviewed)} and is not a catch-up merge of main` };
    }
    const [first, second] = ps;
    const onBase = read(['merge-base', '--is-ancestor', second, baseRef]);
    if (onBase.status === 1 && !onBase.err) {
      return { ok: false, cannotTell: false, why: `merge commit ${short(cur)}, added after the reviewed commit ${short(reviewed)}, brings in ${short(second)}, which is not on ${baseRef}` };
    }
    if (!onBase.ok) return { ok: false, cannotTell: true, why: `git could not tell whether ${short(second)} is on ${baseRef} (${onBase.err || `exit ${onBase.status}`})` };
    const made = read(['merge-tree', '--write-tree', first, second]);
    if (made.status === 1) {
      return { ok: false, cannotTell: false, why: `merge commit ${short(cur)}, added after the reviewed commit ${short(reviewed)}, resolved a conflict with ${baseRef} by hand` };
    }
    if (!made.ok) return { ok: false, cannotTell: true, why: `git could not redo merge commit ${short(cur)} (${made.err || `exit ${made.status}`})` };
    const tree = read(['rev-parse', `${cur}^{tree}`]);
    if (!tree.ok) return { ok: false, cannotTell: true, why: `git could not read the contents of commit ${short(cur)} (${tree.err || `exit ${tree.status}`})` };
    if (made.out.split('\n')[0].trim() !== tree.out) {
      return { ok: false, cannotTell: false, why: `merge commit ${short(cur)}, added after the reviewed commit ${short(reviewed)}, changes more than a clean merge of ${baseRef} would` };
    }
    cur = String(first).toLowerCase();
    if (anchors.has(cur)) return { ok: true, catchUps: i + 1 };
  }
  return { ok: false, cannotTell: false, why: `the reviewed commit ${short(reviewed)} is not within ${MAX_CATCH_UPS} catch-up merges of the branch's head ${short(head)}` };
}

/**
 * Read what the step did. `result` is the shape `spawnSync` returns
 * ({ status, signal, error, stdout, stderr }). Passes only on a clean exit 0;
 * a time-out, a signal or a start failure is a failure, never a pass.
 * The refusal's `why` is one line naming the command and how it failed, never
 * its output (it is also the dedup marker the next pass compares, so the same
 * failure stays quiet); the output tail goes in the note.
 */
function preMergeOutcome({ command, result, timeoutMs = PRE_MERGE_TIMEOUT_MS, databaseBlocks = '' }) {
  const r = result || {};
  const tail = outputTail([r.stdout, r.stderr].filter(Boolean).join('\n'));
  if (r.status === 0 && !r.error && !r.signal) return { ok: true, tail };
  const code = r.error && r.error.code;
  // Which failures mean the step ran: everything except "could not start".
  // ENOBUFS is spawnSync's "more output than maxBuffer": the step ran, and
  // may have changed something, so it must never read as "could not start".
  const ran = !r.error || code === 'ETIMEDOUT' || code === 'ENOBUFS';
  // The limit itself is named in the note, not here: with the relay's budget
  // (SP-483) it differs from pass to pass, and a `why` that changed every
  // pass would post the same refusal again every pass.
  const timedOut = code === 'ETIMEDOUT';
  const how = timedOut ? 'ran past its time limit and was stopped'
    : code === 'ENOBUFS' ? 'printed more output than the relay keeps (ENOBUFS); it did run'
      : r.error ? `could not be started (${code || r.error.message})`
        : r.signal ? `was stopped by ${r.signal}`
          : `exited ${r.status}`;
  // `why` is also the "refused:" marker the next pass compares against, so it
  // names only the command and how it failed, never its output: a step whose
  // last line carries a timestamp or a temp path would otherwise look new
  // every pass and post a fresh refusal every ten minutes. The output goes in
  // `plainEnglish`, which is not compared.
  const ranNote = ran
    ? '\n\nThe step itself did run, so it may have made changes of its own before it failed: the note below that nothing was changed means GitHub and this ticket only.'
    : '';
  return {
    ok: false,
    tail,
    refusalCode: databaseBlocks ? REFUSAL_CODES.preMergeDatabaseHeld : REFUSAL_CODES.preMergeStepFailed,
    why: `the project's pre-merge step (\`${commandLine(command)}\`) ${how}`,
    plainEnglish: `${databaseBlocks ? `${DATABASE_HELD_OPENER}\n\n\n${databaseBlocks}\n\n\n` : ''}This project runs its own step before every merge, and it did not pass, so nothing was merged.${timedOut ? ` It was stopped after ${limitWords(timeoutMs)}: a step gets 10 minutes or what is left of the relay's pass, whichever is shorter.` : ''}${ranNote}${tail ? `\n\nIts last lines of output:\n\n\`\`\`\n${tail}\n\`\`\`` : '\n\nIt printed nothing.'}`,
  };
}

/**
 * The merge itself, with the project's step in front of it when it has one.
 * `timeLeftMs` (a number, or a function read just before the step starts) is
 * what is left of the relay's pass; the step's limit is `preMergeStepLimit`'s.
 * `runStep(command, env, timeoutMs)`, `runGh(args)` and `runGit(args)` are injected so
 * the order is testable: the reviewed-commit check runs first, then the step,
 * and `runGh` is never called when either fails.
 *
 * `reviewedSha` is the commit the review PASS names (SP-470); `alsoReviewed`
 * any commit a catch-up ticket's PASS names for the same branch. The merge is
 * refused when it is missing, when the head is not that commit plus clean
 * catch-ups of main (`reviewedCoversHead`), or when git could not tell; and
 * every merge is pinned to the head that was checked.
 *
 * When the head is not the reviewed commit itself, the base branch and the
 * PR's head (refs/pull/<n>/head) are fetched first, so git on the relay
 * machine has both to compare.
 *
 * Returns one of:
 *   { stage: 'pre-merge', refusal }   refused before the merge; nothing merged
 *   { stage: 'deferred', why }        too little of the relay's pass left to run the
 *                                     step (`timeLeftMs`, SP-483): nothing run, nothing
 *                                     merged, nothing to write; the next pass tries
 *   { stage: 'merge', merged, step }  `gh pr merge` was run; `merged` is its result,
 *                                     `step` is { tail } when a step ran, else null
 */
function mergeWithPreMergeStep({ command, pr, repo, headSha, reviewedSha, alsoReviewed = [], baseBranch, ticketId, runStep, runGh, runGit, timeoutMs = PRE_MERGE_TIMEOUT_MS, timeLeftMs = null, readDatabaseFiles = null, blockFor = null, databaseAnswer = null }) {
  const refused = (refusalCode, why, plainEnglish) => ({ stage: 'pre-merge', refusal: { refusalCode, why, plainEnglish, tail: '' } });
  if (!reviewedSha) {
    return refused(REFUSAL_CODES.reviewedCommitMissing,
      'the review PASS does not name the commit it reviewed — this ticket needs a fresh review',
      'Every merge is pinned to the commit review passed, and this review does not say which commit that was, so nothing was merged.');
  }
  const base = String(baseBranch || '') || 'main';
  const head = String(headSha || '').toLowerCase();
  const reviewed = String(reviewedSha).toLowerCase();
  if (head && head !== reviewed && !(alsoReviewed || []).map((x) => String(x || '').toLowerCase()).includes(head)) {
    const fetched = typeof runGit === 'function'
      ? runGit(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`, `refs/pull/${pr.number}/head`])
      : null;
    if (!fetched || fetched.status !== 0 || fetched.error) {
      const err = String((fetched && fetched.stderr) || 'no git runner').trim().split('\n')[0];
      return refused(REFUSAL_CODES.reviewedCommitCannotCheck,
        `could not fetch PR #${pr.number}'s branch to check it against the reviewed commit (${err})`,
        'The branch has moved since review passed, and git on the relay machine could not fetch it to check what changed, so nothing was merged. The next pass checks again.');
    }
  }
  const covered = reviewedCoversHead({ reviewedSha: reviewed, alsoReviewed, headSha: head, baseRef: `origin/${base}`, git: runGit });
  if (!covered.ok) {
    return covered.cannotTell
      ? refused(REFUSAL_CODES.reviewedCommitCannotCheck,
        `could not check PR #${pr.number}'s branch against the reviewed commit: ${covered.why}`,
        'The relay could not tell whether the branch holds only what review passed, so nothing was merged. The next pass checks again.')
      : refused(REFUSAL_CODES.reviewedCommitNotHead,
        `PR #${pr.number} holds work review did not pass: ${covered.why}`,
        'The branch holds work added after review passed it, so nothing was merged: merging now would merge code nobody reviewed.');
  }
  // SP-655: the pull request's database files, read before anything runs.
  // `readDatabaseFiles()` gives { ok: true, files: [path] } or { ok: false, why };
  // none given means a caller that does not look (no files, as before).
  const read = typeof readDatabaseFiles === 'function' ? readDatabaseFiles() : { ok: true, files: [] };
  const dbFiles = read && read.ok ? read.files || [] : [];
  const blockOf = typeof blockFor === 'function' ? blockFor : (f) => f;
  // SP-681: files that cannot be read never merge, with a step or without.
  if (typeof readDatabaseFiles === 'function' && !(read && read.ok)) {
    return refused(REFUSAL_CODES.databaseFilesCannotRead,
      `could not read PR #${pr.number}'s files to tell whether it changes the database (${(read && read.why) || 'no reason given'})`,
      'The relay could not read which files this pull request changes, so it could not tell whether the change is on the live database, and nothing was merged. The next pass tries again.');
  }
  // SP-681: Spirality's own reader judges every database pull request, and
  // fails closed: files missing, a reading that failed, no settings, or no
  // answer handed in all hold the merge (never a merge).
  if (dbFiles.length) {
    const held = databaseHold({ answer: databaseAnswer, pr, head, base, blockOf });
    if (held) return refused(held.refusalCode, held.why, held.plainEnglish);
  }
  if (!command || !command.length) {
    return { stage: 'merge', merged: runGh(mergeArgs({ number: pr.number, repo, headSha: head })), step: null, database: { files: dbFiles, blocks: databaseBlocksText(dbFiles, blockOf, head), unread: false, checked: dbFiles.length > 0 && !!databaseAnswer && databaseAnswer.state === 'ok' } };
  }
  // Read the budget now, after the commit check's fetch, so the limit is
  // what is really left when the step starts (SP-483).
  const limit = preMergeStepLimit({ timeLeftMs: typeof timeLeftMs === 'function' ? timeLeftMs() : timeLeftMs, maxMs: timeoutMs });
  if (!limit.run) return { stage: 'deferred', why: limit.why };
  const result = runStep(command, preMergeEnv({ pr, headSha: head, baseBranch, ticketId, databaseFiles: dbFiles }), limit.timeoutMs);
  const outcome = preMergeOutcome({ command, result, timeoutMs: limit.timeoutMs, databaseBlocks: dbFiles.length ? databaseBlocksText(dbFiles, blockOf, head) : '' });
  if (!outcome.ok) return { stage: 'pre-merge', refusal: outcome };
  return { stage: 'merge', merged: runGh(mergeArgs({ number: pr.number, repo, headSha: head })), step: { tail: outcome.tail }, database: { files: dbFiles, blocks: '', unread: false, checked: dbFiles.length > 0 && !!databaseAnswer && databaseAnswer.state === 'ok' } };
}

// ------------------------------------------------ the bus (SP-207)

/**
 * StarCaster's relay tells its bus what it did around a merge (docs/TRACKER_MVP.md,
 * "The bus"): merged, merge refused, conflict handed off. Spirality's relay wrote
 * only on the ticket, so after StarCaster's switch its bus would have gone quiet
 * about merges, and a production deploy would happen with nothing there saying so.
 *
 * The sentences are StarCaster's (scripts/clickup_direct.mjs), with its name and
 * Dane's taken out: the tag comes from the door, which builds it from the project
 * config. A refusal's line is mergeOnComment's `refusalBusLine`, already moved.
 * Each is posted only where the ticket note beside it is written for the first
 * time, so the bus keeps the ticket's once-only rule and hears nothing new on a
 * quiet pass.
 */
const busLabel = (task) => `"${task.name}" (${task.id})`;

/** A merge the relay made. `dest` is mergeDestination's answer. */
function mergedBusLine({ tag, task, url, pr, dest, already = false, held = false }) {
  // `held` (SP-617): the merge touched files the tracker loads, so the ticket
  // stays where it is until the tracker on the Mini runs it; never say Live.
  const where = held
    ? 'ticket held until the tracker on the Mini is running it, then Live'
    : String(dest.status).toLowerCase() === 'live'
      ? 'ticket set to Live'
      : `ticket back to ${dest.status} for its next slice`;
  // `already` (SP-216): the PR was merged before this pass came to it (an
  // earlier pass whose read-back failed, or by hand), so this pass did not
  // squash-merge anything and must not say it did.
  const how = already ? 'was already merged into main; recorded now' : 'squash-merged into main';
  return `${tag} MERGED: ${busLabel(task)} (${url}) — PR #${pr.number} ${how}, ${where}.\n\n${pr.url}`;
}

/**
 * A conflict hand-off, said for the first time. This relay makes no local
 * check, so it may only say that GitHub called it a conflict, never that the
 * branches overlap: StarCaster's middle sentence, the one for a look not taken.
 * `filed` is the catch-up ticket ({ id, url }) or null when filing it failed,
 * and then the bus is the only thing that knows nothing is working on it.
 */
function conflictBusLine({ tag, task, url, pr, filed, branch, operatorName }) {
  const why = `GitHub called PR #${pr.number} a conflict and this machine could not check whether that is true — no local check was attempted`;
  return filed
    ? `${tag} MERGE BLOCKED — ${busLabel(task)} (${url}): ${why}. Picking it up is filed as ${filed.id} (${filed.url}), which the build loop drains — no session needs to claim this from here. ${operatorName}'s approval still stands: once the branch is clean and CI is green, a later pass merges it with no second word from ${operatorName}. Ticket left in Ready to launch.\n\n${pr.url}`
    : `${tag} MERGE BLOCKED AND UNFILED — ${busLabel(task)} (${url}): ${why}, and the catch-up ticket could NOT be filed. Nothing is going to pick this up on its own. An agent session must be pointed at branch ${branch || '(unknown)'}. Ticket left in Ready to launch.\n\n${pr.url}`;
}

/**
 * Post one line to the bus, or say why not. `postBus(text)` is the door's
 * read-back post, returning { ok, id } or { ok: false, why }. With no
 * `busProject` of its own, a project's notice goes to `homeBus` (the tracker
 * home project's, SP-514), starting with `<projectSlug>:`. Returns:
 *
 *   { act: 'none' }                    nowhere to post: nothing is written
 *   { act: 'would-post', line }        a dry run
 *   { act: 'posted', line }            it landed and read back
 *   { act: 'failed', line, unchecked } it did not; `unchecked` goes in the pass's
 *                                      UNCHECKED list, so the pass exits 1
 *
 * A failed post is never retried here and never undoes what it was about: the
 * merge or the ticket note already happened, and saying so is all that is left.
 */
async function tellBus({ busProject, homeBus, projectSlug, text, about, dryRun, postBus }) {
  const viaHome = !busProject && Boolean(homeBus);
  const bus = busProject || homeBus;
  if (!bus) return { act: 'none' };
  const said = viaHome ? labelPost(`${projectSlug || 'a project'}:`, text) : text;
  if (dryRun) return { act: 'would-post', line: `would post to the bus (${bus}): ${about}` };
  let out;
  try { out = await postBus(said, bus); } catch (err) { out = { ok: false, why: err.message }; }
  if (out && out.ok) return { act: 'posted', line: `bus (${bus}): ${about}, comment ${out.id} read back` };
  const why = (out && out.why) || 'no reason given';
  return {
    act: 'failed',
    line: `bus (${bus}): ${about}, but the post FAILED (${why})`,
    unchecked: `${about}, but the bus post to ${bus} FAILED (${why}) — the bus has not been told; nothing was undone or retried`,
  };
}

/**
 * A conflict hand-off this relay has already said, met again: stay quiet, or
 * say it is stuck (SP-207, Dane's word: "carry over the stuck merge conflict").
 *
 * StarCaster's rule, moved (conflictWork.js `handOffStalled`): quiet while a
 * filed catch-up ticket is younger than a day; news once it is older, or at
 * once when nothing is filed. `priorRefusalAt` is the time on the newest
 * hand-off marker, and an announced stall writes a fresh one, so the reminder
 * comes at most once a day.
 *
 * ONE RULE LEFT BEHIND ON PURPOSE: StarCaster's "failed N times" alarm. Its
 * relay retries the merge on every pass and writes a marker each time, so the
 * markers count attempts. This relay writes one only when it SAYS something,
 * so here they count reminders: fed in, the count would pass three on the
 * third day and turn a daily reminder into one every ten minutes. Attempts go
 * in as 0 and the clock alone decides.
 *
 * Returns { act: 'quiet' } or { act: 'stalled', why, line, kind, busText }.
 */
function stalledHandOffPlan({ priorRefusalAt, now, filed, localVerdict, tag, task, pr }) {
  const stalled = handOffStalled({ at: priorRefusalAt, now, filed, localVerdict, attempts: 0 });
  if (!stalled.stalled) return { act: 'quiet' };
  const line = stalledHandOffLine({ task, pr, filed, stalled, localVerdict });
  return {
    act: 'stalled',
    why: stalled.why,
    line,
    kind: conflictVerdictKind(localVerdict),
    busText: `${tag} ${stalledHandOffHeadline({ localVerdict })} — ${line}\n\n${pr.url}`,
  };
}

/**
 * The relay's one way to tell the bus (SP-207). Wraps `tellBus` with the
 * pass's own `say` line and UNCHECKED list, and ALWAYS returns tellBus's
 * answer, `{ act: 'none' }` included: a caller that reads `told.act` must
 * work on a project with no bus (the SP-207 send-back: it returned nothing
 * there, and the stuck hand-off step crashed on `told.act`).
 */
function busAnnouncer({ busProject, homeBus, projectSlug, dryRun, postBus, say, unchecked }) {
  return async (task, text, about) => {
    const told = await tellBus({ busProject, homeBus, projectSlug, text, about: `${task.id}: ${about}`, dryRun, postBus });
    if (told.act === 'none') return told;
    say(task, told.act === 'failed' ? 'unchecked' : told.act === 'posted' ? 'bus' : 'would-post-bus', told.line);
    if (told.unchecked) unchecked.push(told.unchecked);
    return told;
  };
}

/**
 * A stuck hand-off met again: tell the bus, and restamp the marker only when
 * the reminder landed. That stamp is the once-a-day clock, so a post nobody
 * saw (failed, dry run, or no bus at all) must not buy a quiet day. With no
 * bus nothing is written; the end-of-pass list is where it is said.
 * Returns true when it restamped.
 */
async function remindStalledHandOff({ announce, task, stall, prNumber, restamp }) {
  const told = await announce(task, stall.busText, `PR #${prNumber} conflict hand-off still stuck`);
  if (told && told.act === 'posted') { await restamp(); return true; }
  return false;
}

module.exports = {
  PR_VIEW_FIELDS,
  NEXT_SLICE_RE,
  markerBookkeeping,
  recordBookkeeping,
  emptyBooks,
  mergeDestination,
  handbackAnswer,
  earlierAnswerIds,
  handbackPlan,
  closePlan,
  postedCardMove,
  questionCardMove,
  newestQuestionCard,
  CATCH_UP_WORKED_STATUSES,
  conflictFilingPlan,
  relayLine,
  PRE_MERGE_TIMEOUT_MS,
  PRE_MERGE_RESERVE_MS,
  PRE_MERGE_MIN_MS,
  preMergeStepLimit,
  relayTimeLeft,
  preMergeEnv,
  outputTail,
  commandLine,
  mergeArgs,
  reviewedCoversHead,
  preMergeOutcome,
  databaseBlocksText,
  databaseHold,
  databaseUncheckedLines,
  DATABASE_HELD_OPENER,
  mergeWithPreMergeStep,
  mergedBusLine,
  conflictBusLine,
  tellBus,
  busAnnouncer,
  stalledHandOffPlan,
  remindStalledHandOff,
};
