'use strict';

/**
 * CLAIM CHURN: ONE TICKET CLAIMED OVER AND OVER (SP-705).
 *
 * Upwork Blaster's UB-36 was claimed by the build lane and handed back about
 * 60 times in 11 hours, and nothing told Dane; he found it by reading 64
 * comments (SP-704 stopped that cause). Whatever the cause next time, a ticket
 * that keeps moving into `Building` raises an alarm within the day.
 *
 * Pure: no network, no clock of its own, no files. `scripts/loop_throughput.mjs`
 * reads the moves through the door (`status-moves`) and posts.
 */

const HOUR_MS = 60 * 60 * 1000;

/** The look-back window: a day. */
const CHURN_WINDOW_MS = 24 * HOUR_MS;

/** More claims than this inside the window is an alarm: six trips it, five do not. */
const CLAIM_THRESHOLD = 5;

const BUILDING = 'building';

function msOf(value) {
  const n = Number(value);
  if (Number.isFinite(n)) return n;
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/** How many of a ticket's moves went into Building inside the window ending `now`. */
function countClaims(moves, { now, windowMs = CHURN_WINDOW_MS } = {}) {
  let n = 0;
  for (const m of Array.isArray(moves) ? moves : []) {
    if (String(m?.to ?? '').toLowerCase() !== BUILDING) continue;
    const at = msOf(m.at);
    if (at !== null && at > now - windowMs && at <= now) n += 1;
  }
  return n;
}

/**
 * The tickets claimed more than `threshold` times inside the window, as
 * `{ id, name, status, claims }`, most claims first. `tickets` is what the
 * door's `status-moves` prints: `{ id, name, status, moves: [{ at, to }] }`.
 * A ticket whose moves are not a list is a bad reading and throws: it must
 * never be counted as zero claims.
 */
function findChurn(tickets, { now, threshold = CLAIM_THRESHOLD, windowMs = CHURN_WINDOW_MS } = {}) {
  if (!Array.isArray(tickets)) throw new Error('the tickets are not a list');
  const found = [];
  for (const t of tickets) {
    if (!t || !Array.isArray(t.moves)) throw new Error(`no status moves were given for ${t && t.id}`);
    const claims = countClaims(t.moves, { now, windowMs });
    if (claims > threshold) found.push({ id: String(t.id), name: String(t.name ?? ''), status: String(t.status ?? ''), claims });
  }
  return found.sort((a, b) => b.claims - a.claims || a.id.localeCompare(b.id));
}

/** The bus post for one ticket. Starts `ALARM:` so the tracker texts it. */
function renderChurnPost({ finding, node, windowMs = CHURN_WINDOW_MS, repostHours = 6 }) {
  const hours = Math.round(windowMs / HOUR_MS);
  return [
    `ALARM: 🚨 **${finding.id} "${finding.name}" was claimed ${finding.claims} times in ${hours} hours** (noticed by ${node}).`,
    '',
    `It is in ${finding.status || 'an unknown status'} now. A build lane is taking it and handing it back over and over; nothing here moved or commented on it.`,
    '',
    `_Repeated at most once every ${repostHours} hours per ticket until it is claimed no more than ${CLAIM_THRESHOLD} times in a day._`,
  ].join('\n');
}

module.exports = { CHURN_WINDOW_MS, CLAIM_THRESHOLD, countClaims, findChurn, renderChurnPost };
