/**
 * The two traces a ticket must carry, and the readers that check them.
 *
 *   PR opened: <url>              written by loop-build (`pr-opened`)
 *   Human-hours estimate: <N>     its optional second line (`--human-hours`, SP-78)
 *   REVIEW: PASSED — <why>        written by loop-review (`verdict --pass`)
 *   REVIEW: sent back to Rework — <why>              (`verdict --fail`)
 *
 * One writer and one reader per shape, in this file, so the text a command
 * writes and the text the gate reads can never drift apart. Adapted from
 * StarCaster's loopTrail.js and mergeOnComment.js.
 */

import { isOperatorAuthored, isMachineAuthored } from './machineComment.mjs';
import { findPullRequest as findLoopPullRequest } from '../../lib/mergeOnComment.js';
import { bodyNamesTicket as namesTicket } from '../../lib/clickupTicketLink.js';
import { humanHoursLine } from '../../lib/humanHours.js';

export const ESCALATE_AT_ROUND = 4;

const VERDICT_LINE = /^\s*REVIEW:\s*(PASSED|sent back to Rework)\b/i;

export function prOpenedComment(prUrl, extra, { humanHours } = {}) {
  const tail = String(extra || '').trim();
  const hours = humanHours == null ? '' : `\n${humanHoursLine(humanHours)}`;
  return `PR opened: ${prUrl}${hours}${tail ? `\n\n${tail}` : ''}`;
}

/**
 * The verdict comment. A PASS that names `commit` carries it on the line
 * straight after the heading line, `Reviewed commit: <sha>` (SP-470), where
 * `mergeOnComment.reviewedCommitOf` reads it: the relay merges that commit
 * and nothing pushed after it.
 */
export function verdictComment(passed, note, { commit = '' } = {}) {
  const tail = String(note || '').trim();
  const head = passed ? 'REVIEW: PASSED' : 'REVIEW: sent back to Rework';
  const [first, ...rest] = tail ? tail.split('\n') : [''];
  const pin = passed && commit ? `\nReviewed commit: ${String(commit).trim().toLowerCase()}` : '';
  const more = rest.join('\n');
  return `${head}${first ? ` — ${first}` : ''}${pin}${more ? `\n${more}` : ''}`;
}

export function commentsReadable(json) {
  return Array.isArray(json && json.comments);
}

/** Newest first, by ClickUp's millisecond date. */
export function newestFirst(comments) {
  return (comments || []).slice().sort((a, b) => (Number(b && b.date) || 0) - (Number(a && a.date) || 0));
}

/**
 * The newest "PR opened:" line on a ticket, parsed: the one rule in
 * lib/mergeOnComment.js, so the door and the relay's merge never name
 * different pull requests (SP-480). Only a line the loop wrote counts
 * (author kind `machine`, SP-454), and only at the start of a line: a
 * person's comment quoting another ticket's "PR opened: <url>" used to win
 * here, and the relay's "merged elsewhere" step then moved a Ready-to-launch
 * ticket to Live on someone else's merged pull request.
 */
export function findPullRequest(comments) {
  return findLoopPullRequest(comments);
}

export function prTrailLanded(comments, prNumber) {
  const found = findPullRequest(comments);
  if (!found) return { ok: false, why: 'no "PR opened: <url>" line is readable on the ticket' };
  if (Number(found.number) !== Number(prNumber)) {
    return { ok: false, why: `the newest "PR opened:" line on the ticket points at PR #${found.number}, not #${prNumber}` };
  }
  return { ok: true, why: '', pr: found };
}

/**
 * Does a PR body link back to its ticket? The ClickUp link (/t/<id> and
 * /t/<workspace>/<id>) or the tracker's own <trackerUrl>/tickets/<id>. One
 * definition, lib/clickupTicketLink.js, which the review gate reads too, so
 * the command that records a PR and the gate that judges it cannot disagree
 * (SP-32). `opts` is `{ tracker, trackerPrefix, trackerUrl }`; omitted, the
 * project config's.
 */
export function bodyNamesTicket(body, taskId, opts) {
  return namesTicket(body, taskId, '', opts);
}

export function isReviewVerdict(text) {
  return VERDICT_LINE.test(String(text || ''));
}

/**
 * A review verdict the loop itself wrote (SP-480): the verdict line, by a
 * machine author. A person typing "REVIEW: PASSED" is not a review, so the
 * gate, the round count and the escalation read only these, the rule
 * `isLoopVerdict` in lib/mergeOnComment.js already keeps (SP-454).
 */
function isLoopVerdictComment(comment) {
  return Boolean(comment) && isMachineAuthored(comment) && isReviewVerdict(comment.comment_text);
}

export function isReviewPassed(text) {
  const m = VERDICT_LINE.exec(String(text || ''));
  return Boolean(m && /^passed$/i.test(m[1]));
}

/** Ready to launch is refused unless the NEWEST verdict on the ticket is a PASS. */
export function readyToLaunchGate(comments) {
  const verdict = newestFirst(comments).find(isLoopVerdictComment);
  if (!verdict) {
    return { ok: false, why: 'no review verdict has been recorded on this ticket — loop-review has not passed it' };
  }
  if (!isReviewPassed(verdict.comment_text)) {
    return { ok: false, why: 'the most recent review verdict on this ticket is not a PASS' };
  }
  return { ok: true, why: '', verdictId: String(verdict.id) };
}

/** How many send-backs the ticket already carries. */
export function sendBackRounds(comments) {
  return (comments || []).filter((c) => isLoopVerdictComment(c) && !isReviewPassed(c.comment_text)).length;
}

/** The round number the NEXT send-back would be. */
export function nextRound(comments) {
  return sendBackRounds(comments) + 1;
}

/** Three send-backs mean the spec is wrong, not the build: a fourth goes to Dane. */
export function wouldEscalate(comments) {
  return nextRound(comments) >= ESCALATE_AT_ROUND;
}

/** One line per earlier send-back, for the escalation card. */
export function roundSummaryLines(comments) {
  const sent = newestFirst(comments).filter((c) => isLoopVerdictComment(c) && !isReviewPassed(c.comment_text)).reverse();
  return sent.map((c, i) => {
    const text = String(c.comment_text || '').replace(/^\s*REVIEW:\s*sent back to Rework\s*(—|-)?\s*/i, '').split('\n')[0].trim();
    return `round ${i + 1}: ${text || '(no reason recorded)'}`;
  });
}

/**
 * Is the newest comment on the ticket Dane's own word? His actor, and not a
 * machine's (SP-26): every loop posts as its own machine actor, so the author
 * answers it, with no stamp involved.
 */
export function operatorSpokeLast(comments, operatorId) {
  const newest = newestFirst(comments)[0];
  if (!newest) return false;
  return isOperatorAuthored(newest, operatorId);
}
