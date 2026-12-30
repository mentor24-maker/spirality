'use strict';

/**
 * auditCards — the pure part of the monthly audit card (SP-851). No tracker,
 * no GitHub, no files, no clock of its own: everything scripts/audit_cards.mjs
 * decides is decided here, so a test reaches every branch.
 *
 * Once a month each project's relay files ONE ticket in that project's queue
 * asking Dane whether to audit it, with the facts needed to decide and a
 * recommended level. His answer starts `npm run audit` (SP-850) or closes the
 * card until next month. This file holds:
 *
 *   - which day of the month a project is asked (from its place in the
 *     tracker's project list), and whether a card is due now;
 *   - the recommendation, which follows "When to audit" in
 *     commands/audit/SKILL.md; THE FIGURES LIVE ONLY HERE (LEVEL_FIGURES), and
 *     a test fails when that command's text stops quoting them;
 *   - the card, the ask-again card and the notes written on the ticket;
 *   - reading his answer with no AI.
 *
 * It holds no project's name, id or path: everything project-specific is
 * handed in.
 */

const A = require('./auditReport.js');
const { isCloseCommand } = require('./busRelayPlan.js');

/** The tag a monthly card carries. */
const CARD_TAG = A.CARD_TAG;
/** The ticket type of a card. */
const CARD_TYPE = 'operational';
/** The status a card is filed in; it is handed over with `ask` straight after. */
const CARD_STATUS = 'Queued';
/** Words only the card's own comment carries, so the card can be found on its ticket. */
const CARD_MARK = 'Run this month\'s audit';
/** Words only the ask-again card carries. */
const REREAD_MARK = 'could not read your last answer';
/** Words only the "audit did not start" note carries. */
const WAITING_MARK = 'The audit has not started yet:';
/** The line on the ticket naming the audit it started, so a rerun never starts a second. */
const STARTED_MARK = 'Audit started:';
/** The line on the ticket naming the month the card is for. */
const MONTH_MARK = 'Audit card for:';

/**
 * "When to audit" (commands/audit/SKILL.md), the starting figures. Pull requests
 * merged since the last audit: this many or more asks for that level; fewer than
 * `light` is skipped. A project never audited gets `firstAudit` whatever the count.
 */
const LEVEL_FIGURES = Object.freeze({ deep: 100, standard: 15, light: 1, firstAudit: 'standard' });
/** A card is filed no sooner than this many days after the last finished audit, or after the last card. */
const DAYS_AFTER_AUDIT = 28;
const DAYS_AFTER_CARD = 21;
/** Projects are two days apart, wrapping round after day 28. */
const DAY_STEP = 2;
const LAST_DAY = 28;
/** The pass files a card on or after this hour (Mountain time) of its day. */
const DUE_HOUR = 12;
const ZONE = 'America/Denver';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_MS = 24 * 3600 * 1000;

/** The day of the month (1 to 28) a project is asked: places 1, 2, 3 ... land on days 1, 3, 5 ..., wrapping round after 28. */
function dueDay(place) {
  const n = Number(place);
  if (!Number.isInteger(n) || n < 1) throw new Error(`a project's place in the list is a whole number from 1, got ${JSON.stringify(place)}`);
  return ((n - 1) * DAY_STEP) % LAST_DAY + 1;
}

/** Year, month (1 to 12), day and hour of an instant on the Mountain-time clock. */
function parts(when) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const o = {};
  for (const p of f.formatToParts(when)) o[p.type] = p.value;
  return { y: Number(o.year), m: Number(o.month), d: Number(o.day), h: Number(o.hour) };
}

/** The instant of DUE_HOUR on a Mountain-time calendar date (month and day may overflow; the calendar carries them). */
function dueInstant(y, m, d) {
  const base = Date.UTC(y, m - 1, d, DUE_HOUR, 0, 0);
  let guess = base;
  for (let i = 0; i < 3; i += 1) {
    const g = parts(new Date(guess));
    guess += base - Date.UTC(g.y, g.m - 1, g.d, g.h, 0, 0);
  }
  return new Date(guess);
}

/** This month's due instant: the project's day, at noon Mountain time. A month missed is not made up. */
function thisMonthDue(now, day) {
  const p = parts(now);
  return dueInstant(p.y, p.m, day);
}

/** The first due instant after `now`. */
function nextDue(now, day) {
  const p = parts(now);
  const here = dueInstant(p.y, p.m, day);
  return here.getTime() > now.getTime() ? here : dueInstant(p.y, p.m + 1, day);
}

/** A `YYYY-MM-DD` date plus whole days, as the due instant of the day it lands on; null when the text is not a date. */
function dueAfter(date, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return null;
  return dueInstant(Number(m[1]), Number(m[2]), Number(m[3]) + days);
}

/** A month's key (`2027-01`) on the Mountain-time calendar, to tell whether two instants share a month. */
function monthKey(when) {
  const p = parts(when);
  return `${p.y}-${String(p.m).padStart(2, '0')}`;
}

/** "January 25, 2027", Mountain time. */
function dateWords(when) {
  const p = parts(when);
  return `${MONTHS[p.m - 1]} ${p.d}, ${p.y}`;
}

/** "January 2027", Mountain time. */
function monthWords(when) {
  const p = parts(when);
  return `${MONTHS[p.m - 1]} ${p.y}`;
}

/** `YYYY-MM-DD` of an instant on the Mountain-time calendar. */
function isoDate(when) {
  const p = parts(when);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/**
 * What a finished report's scope line says: { level, date }, or null when it is not one.
 * (`Scope: level standard; project X; read a..b; 2026-12-28; took 3 hours.`)
 */
function parseScope(line) {
  const text = String(line || '').trim();
  const m = /^Scope:\s*level (light|standard|deep);.*;\s*(\d{4}-\d{2}-\d{2});\s*took\b/.exec(text);
  if (m) return { level: m[1], date: m[2] };
  // The older wording, still on reports filed before the fixed shape:
  // `Scope: standard audit of X, whole project (its first audit), read up to commit abc1234, 28 December 2026.`
  const old = /^Scope:\s*(light|standard|deep) audit\b.*?(\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December),? (\d{4})\.?$/.exec(text);
  if (!old) return null;
  return { level: old[1], date: `${old[4]}-${String(MONTHS.indexOf(old[3]) + 1).padStart(2, '0')}-${old[2].padStart(2, '0')}` };
}

/**
 * The instant a card counts for: when it was filed, or for a closed one when it was
 * answered (`answered`, read from its comments), else when it closed. An answer given
 * late on the last day of a month counts for that month, though the relay closes the
 * card after midnight.
 */
function countedAt(c) {
  const live = String(c.status).toLowerCase() === 'live';
  const end = live ? (Date.parse(c.answered) || Date.parse(c.closed) || 0) : 0;
  return Math.max(Date.parse(c.created) || 0, end);
}

/**
 * Is a card due now, and if not, why not?
 *
 *   now        the instant (a Date)
 *   place      the project's place in the tracker's project list, from 1
 *   cards      this project's card tickets: [{ id, status, created }] (any status)
 *   lastAudit  { date: 'YYYY-MM-DD', level } of the newest FINISHED audit, or null
 *   paused     a sentence when the project or pipeline is paused, else falsy
 *
 * Returns { due: true, day, dueAt } or { due: false, why, day, dueAt }. `dueAt` is the earliest
 * instant a card may be filed. One card a month, from the project's day at noon: a Mini that was
 * off on that day files the card at the next pass, once; a whole month missed is not made up.
 */
function dueNow({ now, place, cards = [], lastAudit = null, paused = null }) {
  const day = dueDay(place);
  const here = thisMonthDue(now, day);
  const open = cards.find((c) => String(c.status).toLowerCase() !== 'live');
  const times = cards.map((c) => Date.parse(c.created)).filter(Number.isFinite);
  const lastCard = times.length ? Math.max(...times) : null;
  // A card answered later than the month it was filed in counts for the month it was answered in.
  const counted = cards.map((c) => countedAt(c)).filter((t) => t > 0);
  const lastCounted = counted.length ? Math.max(...counted) : null;
  const afterAudit = lastAudit ? dueAfter(lastAudit.date, DAYS_AFTER_AUDIT) : null;
  const afterCard = lastCard == null ? null : new Date(lastCard + DAYS_AFTER_CARD * DAY_MS);
  const gapEnd = Math.max(afterAudit ? afterAudit.getTime() : 0, afterCard ? afterCard.getTime() : 0);
  // A card the 28-day or 21-day gap held past its day last month is owed as soon as the gap ends, not a month later.
  const p = parts(now);
  const before = dueInstant(p.y, p.m - 1, day);
  const owedFromBefore = lastCard != null && before.getTime() < gapEnd && gapEnd >= dueInstant(p.y, p.m, 1).getTime() && monthKey(before) !== (lastCounted == null ? '' : monthKey(new Date(lastCounted))) && here.getTime() > gapEnd;
  const cycle = owedFromBefore ? before : here;
  const dueAt = new Date(Math.max(cycle.getTime(), gapEnd));
  const no = (why) => ({ due: false, why, day, dueAt });
  if (paused) return no(`the project is paused (${paused}); it is asked at the first pass after the pause ends, if this month's card is still due (a project's first card waits for its own day next month instead)`);
  if (open) return no(`an earlier card, ${open.id}, is still open`);
  if (lastCard == null && !(afterAudit && afterAudit.getTime() > cycle.getTime()) && now.getTime() >= dueInstant(p.y, p.m, day + 1).getTime()) {
    return { due: false, why: `its first card waits for its own day, so the projects are spread over the month: ${dateWords(nextDue(now, day))}`, day, dueAt: nextDue(now, day) };
  }
  if (lastCounted != null && (lastCounted >= cycle.getTime() || monthKey(new Date(lastCounted)) === monthKey(now))) {
    const id = (cards.find((c) => countedAt(c) === lastCounted) || {}).id;
    return no(`this month's card was already filed or answered (${id})`);
  }
  if (now.getTime() < dueAt.getTime()) {
    if (afterAudit && dueAt.getTime() === afterAudit.getTime() && dueAt.getTime() > cycle.getTime()) return no(`the last audit finished ${lastAudit.date}, and a card waits ${DAYS_AFTER_AUDIT} days after that: the earliest is ${dateWords(dueAt)}`);
    if (afterCard && dueAt.getTime() === afterCard.getTime() && dueAt.getTime() > cycle.getTime()) return no(`the last card was filed less than ${DAYS_AFTER_CARD} days ago: the earliest is ${dateWords(dueAt)}`);
    return no('it is not yet its day');
  }
  return { due: true, day, dueAt };
}

/**
 * The recommended level from the figures. `merged` is the pull requests merged since the
 * last audit, `never` whether there has been none, `changesOnly` the project's setting
 * (it never recommends deep). Returns { level: 'skip'|'light'|'standard'|'deep', why }.
 */
function recommend({ merged, never = false, changesOnly = false }) {
  if (never) return { level: LEVEL_FIGURES.firstAudit, why: `it has never been audited, so the first audit ${changesOnly ? `reads the last ${A.CHANGES_ONLY_DAYS} days of changes` : 'reads the whole project'}; that is a ${LEVEL_FIGURES.firstAudit} one, whatever the count` };
  const n = Number(merged);
  if (!Number.isInteger(n) || n < 0) throw new Error(`the merged count is a whole number, got ${JSON.stringify(merged)}`);
  if (n >= LEVEL_FIGURES.deep && !changesOnly) return { level: 'deep', why: `${n} pull requests merged since the last audit, ${LEVEL_FIGURES.deep} or more` };
  if (n >= LEVEL_FIGURES.standard) {
    const extra = n >= LEVEL_FIGURES.deep ? `; deep is not recommended here, though you may choose it` : '';
    return { level: 'standard', why: `${n} pull requests merged since the last audit, ${LEVEL_FIGURES.standard} or more${extra}` };
  }
  if (n >= LEVEL_FIGURES.light) return { level: 'light', why: `${n} pull request${n === 1 ? '' : 's'} merged since the last audit, fewer than ${LEVEL_FIGURES.standard}` };
  return { level: 'skip', why: 'no pull requests have merged since the last audit' };
}

/**
 * The three options for a recommendation: A runs light or standard (whichever fits the
 * count), B runs deep, C skips. `recommended` is the letter that carries (Recommended).
 */
function optionsFor(rec) {
  const aLevel = rec.level === 'light' ? 'light' : rec.level === 'skip' ? 'light' : 'standard';
  const recommended = rec.level === 'deep' ? 'B' : rec.level === 'skip' ? 'C' : 'A';
  return { aLevel, recommended };
}

const sentence = (text) => String(text).replace(/\s+/g, ' ').trim();

/** The card ticket's name (title shape: action first, under 12 words). */
function cardName({ now, project }) {
  return `Decide on the ${monthWords(now)} audit of ${project}`;
}

/** The facts a card reports, written once. */
function facts({ project, lastAudit, merged, rec, changesOnly = false, capped = false }) {
  const n = `${merged}${capped ? ' or more' : ''}`;
  return {
    last: lastAudit ? `The last audit of ${project} finished ${lastAudit.date} at ${lastAudit.level} level; ${n} pull request${merged === 1 && !capped ? ' has' : 's have'} merged since.` : `${project} has never been audited, so the first audit ${changesOnly ? `reads only the last ${A.CHANGES_ONLY_DAYS} days of changes` : 'reads the whole project'}; ${n} pull request${merged === 1 && !capped ? ' has' : 's have'} merged so far.`,
    rec: `Recommended: ${rec.level === 'skip' ? 'skip this month' : `a ${rec.level} audit`}, because ${rec.why}.`,
  };
}

/**
 * The ticket's description when filed. It carries the two marker lines every
 * audit ticket carries (Hand-run session only, so no build lane takes it) and the month
 * it is for, then the facts, so the ticket reads on its own before the card lands.
 */
function ticketBody({ now, project, lastAudit, merged, rec, changesOnly, capped = false }) {
  const f = facts({ project, lastAudit, merged, rec, changesOnly, capped });
  return [
    `Once a month ${project} gets one card asking whether to run its audit. Answer it on the card; nothing starts without your answer.`,
    '',
    f.last,
    f.rec,
    '',
    A.HAND_RUN_LINE,
    `${MONTH_MARK} ${monthWords(now)}`,
    '',
  ].join('\n');
}

/** The month a card ticket says it is for, or ''. */
function cardMonth(text) {
  return (new RegExp(`^${MONTH_MARK}[ \\t]*(.+)$`, 'm').exec(String(text || '').replace(/\r\n?/g, '\n')) || [])[1]?.trim() || '';
}

/**
 * The operator card handing the ticket to Dane. Three options, one recommended, and the
 * Reply line his answer is read from (`parseAnswer`).
 */
function card({ project, lastAudit, merged, rec, changesOnly = false, capped = false, link }) {
  const { aLevel, recommended } = optionsFor(rec);
  const f = facts({ project, lastAudit, merged, rec, changesOnly, capped });
  const mark = (letter, digit) => (recommended === letter ? ` (Recommended) ${digit}` : '');
  const context = sentence(`${CARD_MARK}, or leave it until next month? ${f.last} ${f.rec} An audit gives you one ranked report and changes nothing; no ticket is made until you pick findings. It uses part of the week's Claude quota, so the choice is yours. Card: ${link}`);
  const levelA = changesOnly ? `A ${aLevel} audit reads only what changed since the last audit` : aLevel === 'light' ? 'A light audit looks only at what changed' : 'A standard audit looks at what changed and the risky parts';
  const trade = `A fits the count at modest use of quota. B reads everything and finds the most, but takes the longest and uses the most quota. C uses none now, but a problem stays hidden another month. ${levelA}.`;
  const reasons = {
    A: `${sentence(rec.why)}, and a ${aLevel} audit is sized for that amount of change, so it finds the likely problems without reading code nobody touched.`,
    B: `${sentence(rec.why)}, which is enough change that reading the whole project is worth the extra quota.`,
    C: `${sentence(rec.why)}, so there is little new to check and the quota is better kept for the projects that moved.`,
  };
  const digit = { A: '④', B: '③', C: '③' }[recommended];
  return [
    '@@ASKED', A.ASKED_WORDS, '',
    '@@CONTEXT', context, '',
    '@@NEEDED',
    `A) **Run a ${aLevel} audit.** ${aLevel === 'light' || changesOnly ? 'A quick look at what changed.' : 'What changed, plus the risky parts.'}${mark('A', digit)}`,
    `B) **Run a deep audit.** The whole project, checked hardest.${mark('B', digit)}`,
    `C) **Skip this month.** Nothing starts; you are asked again next month.${mark('C', digit)}`,
    '',
    `Reason for Recommendation: ${reasons[recommended]}`,
    '',
    `Trade-offs: ${trade}`,
    '',
    'Your move: Reply A, B or C.',
    '',
  ].join('\n');
}

/** The card that asks once more when his answer could not be read. */
/** The words of his answer a card may quote: none of the words `ask` takes for a cost, a deletion or a file to run. */
const UNQUOTABLE = /\.sql\b|\b(?:delete|drop|undone|spent|spend|billing|cost|truncate|destroy|remove)\b/i;
function quotable(text) {
  return UNQUOTABLE.test(text) ? 'your last answer is not one of the options' : text;
}

function rereadCard({ project, why, link, recommendedLetter = 'A', aLevel = 'standard' }) {
  const words = sentence(quotable(sentence(why))).split(' ');
  const ctx = (n) => sentence(`The monthly audit card for ${project} at ${link} ${REREAD_MARK}: ${words.slice(0, n).join(' ')}. Nothing was started and nothing was closed, so the card is exactly as it was. Please answer with one of the three options below (a letter, or one of the words go, light, standard, deep or skip) and the audit starts or the card closes, at the next relay pass.`);
  let n = Math.min(20, words.length);
  const count = (t) => t.split(/\s+/).filter((tok) => /[\p{L}\p{N}]/u.test(tok)).length;
  while (n > 3 && count(ctx(n)) > 96) n -= 1;
  return [
    '@@ASKED', A.ASKED_WORDS, '',
    '@@CONTEXT', ctx(n), '',
    '@@NEEDED',
    `A) **Run a ${aLevel} audit.** It starts at the level option A named on the first card.${recommendedLetter === 'A' ? ' (Recommended) ③' : ''}`,
    `B) **Run a deep audit.** The whole project, checked hardest.${recommendedLetter === 'B' ? ' (Recommended) ③' : ''}`,
    `C) **Skip this month.** Nothing starts; you are asked again next month.${recommendedLetter === 'C' ? ' (Recommended) ③' : ''}`,
    '',
    'Reason for Recommendation: the first card already weighed how much has changed against the quota an audit uses, so its recommendation is still the best guess; only the way you answered could not be read.',
    '',
    'Trade-offs: A follows the first card and is the quickest way to move on. B reads the most and uses the most quota. C starts nothing and closes the card until next month.',
    '',
    'Your move: Reply A, B or C.',
    '',
  ].join('\n');
}

/**
 * Read his answer with no AI. `aLevel` is the level option A runs, `recommended` the
 * letter marked recommended. Returns { ok: true, action: 'run', level } or
 * { ok: true, action: 'skip' } or { ok: false, why }.
 */
function parseAnswer(text, { aLevel, recommended }) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return { ok: false, why: 'the answer is empty' };
  const word = raw.toLowerCase().replace(/^(?:reply|option|answer)[ \t:]*/, '').replace(/[\s.!)\]"'`*_]+$/g, '').replace(/^[("'`*_]+/, '');
  const byLetter = (letter) => (letter === 'A' ? { ok: true, action: 'run', level: aLevel } : letter === 'B' ? { ok: true, action: 'run', level: 'deep' } : { ok: true, action: 'skip' });
  if (/^[abc]$/.test(word)) return byLetter(word.toUpperCase());
  if (word === 'go') return byLetter(recommended);
  if (word === 'light' || word === 'standard' || word === 'deep') return { ok: true, action: 'run', level: word };
  if (word === 'skip') return { ok: true, action: 'skip' };
  if (isCloseCommand(raw)) return { ok: true, action: 'skip' };
  const shown = raw.length > 40 ? `${raw.slice(0, 40).trim()}...` : raw;
  return { ok: false, why: `"${shown.replace(/\s+/g, ' ')}" is not A, B, C, go, light, standard, deep or skip` };
}

/** The words a skip note starts with, so a rerun can tell it was written. */
const SKIP_MARK = 'You skipped the audit this month';

/** What a card comment's options say: { aLevel, recommended: 'A'|'B'|'C' }, or null when it is not a readable card. */
function readCardOptions(text) {
  // `ask` stores each option line wrapped in bold, the first one after "NEEDED FROM <NAME>: ",
  // so an option is found anywhere in its line, not only at the start of it.
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let aLevel = null;
  let recommended = null;
  for (const line of lines) {
    const opt = /(?:^|[\s*:])([ABC])\) \*\*/.exec(line);
    if (!opt) continue;
    if (opt[1] === 'A') { const a = /\bA\) \*\*Run an? (light|standard) audit\./.exec(line); if (a) aLevel = a[1]; }
    if (/\(Recommended\)/.test(line) && !recommended) recommended = opt[1];
  }
  return aLevel && recommended ? { aLevel, recommended } : null;
}

/** The note a skip leaves on the card: when the next one is due. */
function skipNote({ answeredAt, nextAt }) {
  return `${SKIP_MARK} (${isoDate(answeredAt)}). The next card is due no earlier than ${dateWords(nextAt)}. Closed as won't do.`;
}

/** The note written when the audit command refused to start; written once per reason. */
function waitingNote({ why }) {
  return `${WAITING_MARK} ${sentence(why).replace(/\.$/, '')}. This card stays open and each relay pass tries again; nothing else is needed from you.`;
}

/** The note naming the audit that started, with the report ticket's link. */
function startedNote({ level, id, link, changesOnly }) {
  return `${STARTED_MARK} a ${level} audit${changesOnly ? ' of what changed' : ''} is running; its report ticket is ${id} at ${link}. This card is closed as done.`;
}

/**
 * When the next card is due after an answer: the project's day in the month after the
 * one the answer was given in, never sooner than DAYS_AFTER_CARD days after the card was
 * filed. This is the rule `dueNow` applies, so the note and the next card agree.
 */
function nextCardAfter({ answeredAt, cardCreated, place }) {
  const p = parts(answeredAt);
  const next = dueInstant(p.y, p.m + 1, dueDay(place));
  const created = Date.parse(cardCreated);
  return new Date(Math.max(next.getTime(), Number.isFinite(created) ? created + DAYS_AFTER_CARD * DAY_MS : 0));
}

/** The words only the "audit did not run" note carries. */
const FAILED_MARK = 'The audit did not start:';

/** The note written when the audit command filed its report ticket and then could not run it. */
function failedNote({ why, id, link, nextAt }) {
  return `${FAILED_MARK} ${sentence(why).replace(/\.$/, '')}. Its report ticket is ${id} at ${link}, which says what happened. This card is closed as won't do; the next card is due no earlier than ${dateWords(nextAt)}.`;
}

module.exports = {
  SKIP_MARK, readCardOptions,
  CARD_TAG, CARD_TYPE, CARD_STATUS, CARD_MARK, REREAD_MARK, WAITING_MARK, STARTED_MARK, MONTH_MARK,
  LEVEL_FIGURES, DAYS_AFTER_AUDIT, DAYS_AFTER_CARD, DUE_HOUR,
  dueDay, thisMonthDue, nextDue, dueAfter, dateWords, monthWords, isoDate, parseScope,
  dueNow, recommend, optionsFor, cardName, ticketBody, cardMonth, card, rereadCard, parseAnswer,
  skipNote, waitingNote, startedNote, nextCardAfter, failedNote, FAILED_MARK, monthKey,
};
