'use strict';

/**
 * quietTicket — a ticket in a working status that has gone quiet (SP-631).
 *
 * On 2026-12-17 a hand-run session moved RS-14 to Building and the ticket then
 * sat 4.5 hours with no comment and no status change; 18 tickets in another
 * project waited on it through `Waits on:` lines, and nothing said so until
 * Dane noticed. No existing check could: `pass-reconcile` only hands back a
 * ticket a runner pass claimed, the heartbeat and throughput watch lanes and
 * the queue as a whole, and the weekly digest only speaks on Mondays.
 *
 * This module decides, from tickets already read, which ones have gone quiet,
 * who holds each, which hallmarks each shows, and what to say. PURE: no
 * network, no clock, no filesystem (the lib/staleReady.js split). The reading,
 * the bus post and the record file live in `scripts/quiet_ticket.mjs`.
 *
 * Hallmarks (Dane: "Gradually we'll identify the hallmarks"; add more here):
 *   quiet       quiet in a working status past the threshold
 *   hand-run    held by a hand-run session, so no lane will ever hand it back
 *   holds-chain other open tickets wait on it, so it holds a queue
 *
 * The record is a list of stalls, one per ticket quiet spell; it is also what
 * says a spell was already announced.
 */

const { STAGE_THRESHOLDS } = require('./pulse.js');
const { REPOST_EVERY_MS, MS_PER_HOUR } = require('./staleReady.js');

/** The statuses a ticket is being worked in; the others have their own checks. */
const WORKING_STATUSES = Object.freeze(['building', 'in review', 'rework']);

/** One number, one owner: Building's threshold in the pulse's table. It is the Settings page's default for `quiet.hours`. */
const QUIET_AFTER_HOURS = STAGE_THRESHOLDS.building.hours;

/** The Settings page's control for it (tracker/pipelineControls.mjs, the Quiet Ticket Alarm group, SP-632). */
const HOURS_KEY = 'quiet.hours';
const HOURS_RANGE = Object.freeze({ min: 1, max: 48 });

/**
 * The line in force, from the result of `npm run clickup -- settings`
 * (`name=value` lines). A failed read, a missing line or an out-of-range value
 * gives the default and a `note` saying so in one line; it never silences the
 * check.
 * @param settings  { ok, text, why }
 * @returns { hours, note } — note is '' when the page's own value is used
 */
function hoursFromSettings(settings) {
  if (!settings || !settings.ok) {
    const why = String((settings && settings.why) || 'no answer').split('\n')[0].slice(0, 120);
    return { hours: QUIET_AFTER_HOURS, note: `could not read the Settings page (${why}), using the default of ${QUIET_AFTER_HOURS} hours` };
  }
  const line = String(settings.text || '').split('\n').map((l) => l.trim()).find((l) => l.startsWith(`${HOURS_KEY}=`));
  const raw = line ? line.slice(HOURS_KEY.length + 1).trim() : '';
  if (/^[0-9]+$/.test(raw) && Number(raw) >= HOURS_RANGE.min && Number(raw) <= HOURS_RANGE.max) return { hours: Number(raw), note: '' };
  return { hours: QUIET_AFTER_HOURS, note: `the Settings page gave no usable ${HOURS_KEY} ("${raw || 'missing'}"), using the default of ${QUIET_AFTER_HOURS} hours` };
}

const HALLMARKS = Object.freeze({
  QUIET: 'quiet',
  HAND_RUN: 'hand-run',
  HOLDS_CHAIN: 'holds-chain',
});

const HAND_RUN_SEAT = 'hand-run';

const HALLMARK_TEXT = Object.freeze({
  [HALLMARKS.QUIET]: 'quiet in a working status past the threshold',
  [HALLMARKS.HAND_RUN]: 'held by a hand-run session, so no lane will ever hand it back',
  [HALLMARKS.HOLDS_CHAIN]: 'other tickets wait on it',
});

function ms(iso) {
  const t = Date.parse(String(iso || ''));
  return Number.isFinite(t) ? t : NaN;
}

/** `4.4 hours`, or days past two. */
function durationText(hours) {
  const h = Number(hours) || 0;
  if (h < 48) return `${Math.round(h * 10) / 10} hours`;
  return `${Math.round((h / 24) * 10) / 10} days`;
}

/** An ISO time in Mountain time, never UTC (CLAUDE.md). */
function mountainTime(iso) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return 'an unknown time';
  const text = new Date(t).toLocaleString('en-US', {
    timeZone: 'America/Denver', month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  return `${text.replace(',', '')} MT`;
}

/**
 * How many open tickets wait on each ticket, across every project read:
 * `Map<lowercased id, count>`. A ticket waits on another directly (it names it
 * on its `Waits on:` line) or through a chain (it names a ticket that waits on
 * it, and so on): RS-14 held 18 StarCaster tickets, only one of which named it.
 * Each waiter is counted once however many paths reach it; a ticket's own id
 * on its own line, and a loop of tickets, never count a ticket as its own waiter.
 * @param tickets  every open ticket, each `{ id, waitsOn: [ids] }`
 */
function countWaiters(tickets) {
  const dependents = new Map(); // id -> ids of the tickets that name it directly
  for (const t of tickets || []) {
    const self = String(t?.id || '').toLowerCase();
    for (const raw of t?.waitsOn || []) {
      const id = String(raw).toLowerCase();
      if (id === self) continue;
      if (!dependents.has(id)) dependents.set(id, new Set());
      dependents.get(id).add(self);
    }
  }
  const waiters = new Map();
  for (const root of dependents.keys()) {
    const seen = new Set([root]);
    const queue = [root];
    while (queue.length) {
      for (const d of dependents.get(queue.shift()) || []) {
        if (seen.has(d)) continue;
        seen.add(d);
        queue.push(d);
      }
    }
    waiters.set(root, seen.size - 1);
  }
  return waiters;
}

/**
 * Who holds a ticket: the author of its newest non-human comment (the lane or
 * seat that last spoke on it), else 'cannot tell'.
 */
function holderOf(comments) {
  let best = null;
  for (const c of comments || []) {
    if (c?.author?.kind === 'human') continue;
    const at = ms(c?.at);
    if (!Number.isFinite(at) || !c?.author?.name) continue;
    if (!best || at >= best.at) best = { at, name: String(c.author.name) };
  }
  return best ? best.name : 'cannot tell';
}

/**
 * Every ticket in Building, In review or Rework whose newest comment and
 * status change are both older than the threshold.
 *
 * @param tickets  the home project's tickets with comments (`tickets --json --comments`)
 * @param waiters  countWaiters(...) over every project
 * @returns { findings, cannotTell } — a ticket with no readable time at all is
 *          cannotTell, never "quiet" and never "fine"
 */
function findQuiet({ tickets, waiters = new Map(), now, thresholdHours = QUIET_AFTER_HOURS }) {
  const findings = [];
  const cannotTell = [];
  for (const t of tickets || []) {
    const status = String(t?.status || '').toLowerCase();
    if (!WORKING_STATUSES.includes(status)) continue;
    const times = [ms(t.statusSince), ...(t.comments || []).map((c) => ms(c?.at))].filter(Number.isFinite);
    if (!times.length) { cannotTell.push({ id: String(t.id), name: t.name, status }); continue; }
    const lastAt = Math.max(...times);
    const hours = (now - lastAt) / MS_PER_HOUR;
    if (hours <= thresholdHours) continue;
    const holder = holderOf(t.comments);
    const waiting = waiters.get(String(t.id).toLowerCase()) || 0;
    const hallmarks = [HALLMARKS.QUIET];
    if (holder === HAND_RUN_SEAT || String(holder).endsWith(' ' + HAND_RUN_SEAT)) hallmarks.push(HALLMARKS.HAND_RUN);
    if (waiting > 0) hallmarks.push(HALLMARKS.HOLDS_CHAIN);
    findings.push({
      id: String(t.id), name: t.name, status, holder, waiting, hallmarks, hours,
      quietSince: new Date(lastAt).toISOString(),
    });
  }
  findings.sort((a, b) => b.hours - a.hours);
  return { findings, cannotTell };
}

/** A chain makes it an ALARM (texted); the other hallmarks alone are a plain post. */
function isAlarm(finding) {
  return finding.hallmarks.includes(HALLMARKS.HOLDS_CHAIN);
}

/** The bus post for one quiet ticket. `url` is the ticket's page, when known. */
function renderQuietPost(finding, { url = '' } = {}) {
  const f = finding;
  const waiting = f.waiting > 0
    ? `${f.waiting} ticket${f.waiting === 1 ? '' : 's'} wait${f.waiting === 1 ? 's' : ''} on it`
    : 'nothing waits on it';
  const lines = [
    `${isAlarm(f) ? 'ALARM: ' : ''}${f.id} "${f.name}" has been quiet for ${durationText(f.hours)} in ${statusLabel(f.status)}.`,
    `Held by: ${f.holder}${f.hallmarks.includes(HALLMARKS.HAND_RUN) ? ' (no lane will ever hand it back)' : ''}. ${waiting.charAt(0).toUpperCase()}${waiting.slice(1)}. Last word on it: ${mountainTime(f.quietSince)}.`,
  ];
  if (url) lines.push(url);
  lines.push(`Next step: run the why-stuck skill on ${f.id}.`);
  return lines.join('\n');
}

function statusLabel(status) {
  return { building: 'Building', 'in review': 'In review', rework: 'Rework' }[status] || status;
}

/** The one closing line when a ticket moves again. */
function renderMovedPost(entry, { now }) {
  const quiet = durationText((now - ms(entry.quietSince)) / MS_PER_HOUR);
  return `${entry.ticket} "${entry.name}" is moving again (or has left ${statusLabel(entry.status)}) after about ${quiet} quiet.`;
}

/**
 * What to do, given this pass's findings and the record.
 *
 * @param record  every stall on record: `{ ticket, name, status, holder, hallmarks, quietSince,
 *                foundAt, lastPostedAt, movedAt, cause }`
 * @returns { posts, closings, record } — `posts` and `closings` each carry the
 *          text and the record entry to commit when the post lands; `record`
 *          is the record with this pass's quiet notes already folded in
 *          (nothing here is stamped as posted until the caller confirms)
 */
function planPosts({ findings, record, now, everyMs = REPOST_EVERY_MS, urlOf = () => '' }) {
  const nowIso = new Date(now).toISOString();
  const next = (record || []).map((e) => ({ ...e }));
  const openOf = (id) => next.find((e) => e.ticket === id && !e.movedAt);
  const posts = [];
  const closings = [];
  const stillQuiet = new Set();
  for (const f of findings || []) {
    stillQuiet.add(f.id);
    let entry = openOf(f.id);
    if (!entry) {
      entry = {
        ticket: f.id, name: f.name, status: f.status, holder: f.holder, hallmarks: f.hallmarks,
        quietSince: f.quietSince, foundAt: nowIso, lastPostedAt: null, movedAt: null, cause: '',
      };
      next.push(entry);
    } else {
      // What is known about the stall can change while it lasts; the record keeps the latest.
      Object.assign(entry, { name: f.name, status: f.status, holder: f.holder, hallmarks: f.hallmarks });
    }
    const last = ms(entry.lastPostedAt);
    if (!Number.isFinite(last) || (now - last) >= everyMs) {
      posts.push({ entry, text: renderQuietPost(f, { url: urlOf(f.id) }), alarm: isAlarm(f) });
    }
  }
  for (const entry of next) {
    if (entry.movedAt || stillQuiet.has(entry.ticket)) continue;
    // A stall that was never announced has nothing to close; it is recorded as moved all the same.
    closings.push({ entry, text: entry.lastPostedAt ? renderMovedPost(entry, { now }) : null });
  }
  return { posts, closings, record: next };
}

/** The console report: printed on every run, so all-clear and a failed read never look alike. */
function renderReport({ findings, cannotTell, workingCount, thresholdHours = QUIET_AFTER_HOURS }) {
  const lines = [];
  if (!findings.length) {
    lines.push(`quiet-ticket: no ticket has gone quiet (${workingCount} in Building, In review or Rework; the line is ${thresholdHours} hours).`);
  } else {
    lines.push(`quiet-ticket: ${findings.length} of ${workingCount} working ticket(s) quiet past ${thresholdHours} hours:`);
    for (const f of findings) {
      lines.push(`  ${f.id}  ${durationText(f.hours)} in ${statusLabel(f.status)}, held by ${f.holder}, ${f.waiting} waiting; hallmarks: ${f.hallmarks.join(', ')}  "${f.name}"`);
    }
  }
  for (const c of cannotTell) lines.push(`  CANNOT TELL: ${c.id} "${c.name}" has no comment time or status time to measure from.`);
  return lines.join('\n');
}

/** Parse a record file: one JSON object per line; a line that is not one is skipped, never fatal. */
function parseRecord(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === 'object' && o.ticket) out.push(o);
    } catch { /* a torn line costs one stall's history, never the check */ }
  }
  return out;
}

function serializeRecord(record) {
  return (record || []).map((e) => JSON.stringify(e)).join('\n') + (record && record.length ? '\n' : '');
}

module.exports = {
  WORKING_STATUSES, QUIET_AFTER_HOURS, HOURS_KEY, HOURS_RANGE, hoursFromSettings, HALLMARKS, HALLMARK_TEXT, HAND_RUN_SEAT,
  countWaiters, holderOf, findQuiet, isAlarm, renderQuietPost, renderMovedPost,
  planPosts, renderReport, parseRecord, serializeRecord, durationText, mountainTime,
};
