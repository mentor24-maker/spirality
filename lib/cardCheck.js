'use strict';

/**
 * A card that names a check a machine can run (SP-627).
 *
 * `@@NEEDED` may carry one line above `Your move:`:
 *
 *   Check: secret NAME[, NAME ...]   every name is saved in the project's own Doppler project and config
 *   Check: none <reason>             the card links the Doppler dashboard, but no check applies
 *
 * Two readers use this file and nothing else decides:
 *   - `ask` (scripts/clickup.mjs) refuses a card whose line it cannot read, or whose
 *     check already passes (nothing to ask), or that carries one where a check is
 *     never allowed (a decision, a merge, money);
 *   - the relay's `Needs your input` step runs the check on every pass and, when it
 *     passes, hands the ticket back with one `CHECK PASSED:` note naming the card.
 *
 * Only NAMES are ever looked at, never a value (the way `npm run doctor` reads them).
 * Nothing on a card is ever run as a command: `secret` is the only kind.
 */

/** The note the relay writes once a check moves a ticket. Starts the comment. */
const CHECK_PASSED_MARKER = 'CHECK PASSED:';

const CHECK_LINE = /^\**\s*Check:\s*(.*?)\s*\**\s*$/i;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DASHBOARD_LINK = /https?:\/\/dashboard\.doppler\.com\b/i;

function unfenced(text) {
  let fence = null;
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (mark) { fence = mark[1]; continue; }
      out.push(line);
    } else if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length) fence = null;
  }
  return out;
}

/**
 * The check a card's `@@NEEDED` names.
 * @returns {{ found: false }
 *   | { found: true, kind: 'none', reason: string }
 *   | { found: true, kind: 'secret', names: string[] }
 *   | { found: true, kind: 'error', why: string }}
 */
function readCheck(needed) {
  const lines = unfenced(needed).map((l) => CHECK_LINE.exec(l.trim())).filter(Boolean);
  if (!lines.length) return { found: false };
  if (lines.length > 1) return { found: true, kind: 'error', why: 'the card has more than one "Check:" line; it may carry one' };
  const body = lines[0][1];
  const none = /^none\b[\s:\u2014\u2013-]*(.*)$/i.exec(body);
  if (none) {
    const reason = none[1].trim();
    return reason
      ? { found: true, kind: 'none', reason }
      : { found: true, kind: 'error', why: '"Check: none" needs a short reason after it (a key being replaced, say, whose name is there already)' };
  }
  const secret = /^secret\s+(.+)$/i.exec(body);
  if (!secret) {
    return { found: true, kind: 'error', why: `"Check: ${body}" is not a check this system knows; the only kinds are "Check: secret NAME[, NAME]" and "Check: none <reason>"` };
  }
  const names = secret[1].split(/[\s,]+/).filter(Boolean);
  const bad = names.filter((n) => !NAME.test(n));
  if (!names.length || bad.length) {
    return { found: true, kind: 'error', why: `"Check: secret" takes secret names only (letters, digits, underscores), not "${bad[0] || ''}"` };
  }
  return { found: true, kind: 'secret', names: [...new Set(names)] };
}

/** Does the text link a Doppler dashboard page? */
function linksDopplerDashboard(...texts) {
  return texts.some((t) => DASHBOARD_LINK.test(String(t ?? '')));
}

/**
 * What the check says, from the names Doppler listed.
 * @param names   the check's names
 * @param listed  a Set/array of the names in the project's config, or null when it could not be read
 * @param why     the reason it could not be read
 * @returns {{ state: 'passed' | 'not-yet' | 'unreadable', present: string[], missing: string[], why?: string }}
 */
function evaluateSecretCheck({ names, listed, why = '' }) {
  if (!listed) return { state: 'unreadable', present: [], missing: [], why: why || 'Doppler did not answer' };
  const have = new Set([...listed]);
  const present = names.filter((n) => have.has(n));
  const missing = names.filter((n) => !have.has(n));
  return { state: missing.length ? 'not-yet' : 'passed', present, missing };
}

/**
 * Problems `ask` finds in a card's check, before anything is posted.
 * `result` is evaluateSecretCheck's answer, or null when the check was not run.
 * Pure: the card-shape rules (choices, merge, move, evidence) are in
 * scripts/lib/operatorCard.mjs, which has the readers for them.
 */
function checkResultProblems(check, result) {
  if (!check.found || check.kind !== 'secret') return [];
  if (!result) return [];
  if (result.state === 'unreadable') {
    return [`The card's check could not be run (${result.why}), so nothing was posted. Try again; a card is never posted on a check nobody could read.`];
  }
  if (result.state === 'passed') {
    return [`The card's check already passes: ${check.names.join(', ')} ${check.names.length === 1 ? 'is' : 'are'} in Doppler now, so there is nothing to ask him. Carry on. (A name that was there before proves nothing; to ask him to replace a key, write "Check: none <why>".)`];
  }
  return [];
}

/** The `CHECK PASSED:` note: says what was seen and which card it answers. */
function checkPassedText({ cardId, names, target, at }) {
  return `${CHECK_PASSED_MARKER} card ${cardId} asked for ${names.join(', ')} in Doppler; every name is there now, so `
    + `this ticket goes back to "${target}" without a reply. (Automatic \u2014 bus-relay, ${at}.)`;
}

/** The card id a `CHECK PASSED:` note answers, or null when the text is not one. */
function checkPassedCard(text) {
  const m = new RegExp(`^\\s*${CHECK_PASSED_MARKER}\\s*card\\s+(\\S+)\\s+asked\\b`).exec(String(text ?? ''));
  return m ? m[1] : null;
}

/**
 * What the relay does about a parked ticket's check, before any answer is read.
 *
 * @param verdict      handbackAnswer()'s verdict; his word comes first
 * @param card         { id, text } of the newest machine question card, or null
 * @param comments     the ticket's comments (a `CHECK PASSED:` for this card makes it spent)
 * @param pr           null for no PR, else { number, state }; state '' when unreadable
 * @returns {{ act: 'none' | 'run' | 'skip', why: string, check?: object, target?: string }}
 *   'none'  nothing to do and nothing worth saying (no check on the card)
 *   'skip'  there is a check but this pass must not use it (said once in the pass log)
 *   'run'   run the check; on a pass move the ticket to `target`
 */
function checkPlan({ verdict, card, comments, pr }) {
  const state = verdict && verdict.state;
  if (state === 'hand-held') return { act: 'skip', why: 'a "HELD BY HAND" note is newer than the card, so the check is left alone' };
  if (state === 'answered') return { act: 'skip', why: 'he answered the card, so his answer is handled and the check is not used' };
  if (state === 'handled') return { act: 'skip', why: 'an answer to the card was already acted on, so the check is not used' };
  if (state !== 'none' || !card) return { act: 'none', why: 'no question card to check' };
  const check = readCheck(card.text);
  if (!check.found || check.kind === 'none') return { act: 'none', why: 'the card names no check' };
  if (check.kind === 'error') return { act: 'skip', why: `the card's check line cannot be read (${check.why})` };
  const spent = (Array.isArray(comments) ? comments : []).some((c) => checkPassedCard(c && c.comment_text) === String(card.id));
  if (spent) return { act: 'skip', why: `the check on card ${card.id} already moved this ticket once; a ticket parked here again by hand waits on his word` };
  if (pr) {
    const s = String(pr.state || '').trim().toUpperCase();
    if (!s) return { act: 'skip', why: `PR #${pr.number || '?'} could not be read (${pr.why || 'reason unknown'}), so the check moves nothing` };
    if (s !== 'OPEN') return { act: 'skip', why: `PR #${pr.number || '?'} is ${s.toLowerCase()}, and a check never takes a ticket to Live` };
  }
  return { act: 'run', why: 'the card names a check and nothing has answered it', check, target: pr ? 'Rework' : 'Queued' };
}

module.exports = {
  CHECK_PASSED_MARKER,
  readCheck,
  linksDopplerDashboard,
  evaluateSecretCheck,
  checkResultProblems,
  checkPassedText,
  checkPassedCard,
  checkPlan,
};
