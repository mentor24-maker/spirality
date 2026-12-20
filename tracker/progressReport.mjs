/**
 * The weekly Dev Progress Reports on the Docs page.
 *
 * Every Monday the tracker writes one report per project and keeps it
 * (store.saveProgressReport): what went Live in the week before, what is
 * waiting on Dane right now, and how many tickets sit in each status. The
 * Docs page lists the newest ten, and the rest behind View More Reports.
 *
 * A week runs Monday to Sunday by Mountain time (Dane's rule: times in
 * Mountain time). The report dated Monday M covers the seven days before
 * it, M-7 to M-1. A report is written once and never rewritten: its
 * counts are the tracker as it stood when it was written, which the report
 * says. The server writes the due report when it starts, every hour after,
 * and before it answers the list, so a Monday the server was down still
 * gets its report the next time it runs (late, and saying when).
 *
 * The pure half (the dates and the text) takes everything as arguments;
 * writeDueReports is the one function that reads and writes the store.
 */
import loopStatuses from '../lib/loopStatuses.js';
import ticketClass from '../lib/ticketClass.js';

const { DISPLAY, STAGE_ORDER, OPERATOR_HELD_STATUSES, LIVE, statusOf } = loopStatuses;
const { countsAsFinished } = ticketClass;

/** The zone every report's dates are in. */
export const REPORT_ZONE = 'America/Denver';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The Mountain-time calendar date of an instant, 'YYYY-MM-DD'. */
export function mountainDate(at) {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) throw new Error(`not a time: "${at}".`);
  // en-CA writes a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: REPORT_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** A 'YYYY-MM-DD' date moved by `days` whole days (calendar arithmetic, no zone). */
export function addDays(date, days) {
  const [y, m, d] = String(date).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The weekday of a 'YYYY-MM-DD' date, 0 Sunday to 6 Saturday. */
const weekday = (date) => {
  const [y, m, d] = String(date).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/**
 * The report due at `now`: the newest Monday on or before today (Mountain
 * time), `{ week, from, to }`, all 'YYYY-MM-DD'. `week` is that Monday, the
 * report's date; `from` and `to` are the first and last days it covers
 * (the Monday and Sunday before).
 */
export function dueWeek(now) {
  const today = mountainDate(now);
  const week = addDays(today, -((weekday(today) + 6) % 7));
  return { week, from: addDays(week, -7), to: addDays(week, -1) };
}

/** "Nov 23, 2026" for a 'YYYY-MM-DD' date. */
export function dayLabel(date) {
  const [y, m, d] = String(date).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}

/** A report's title: the week it covers, "Nov 23 to Nov 29, 2026" (the first year only when the week spans two). */
export function reportTitle({ from, to }) {
  const first = from.slice(0, 4) === to.slice(0, 4) ? dayLabel(from).replace(/, \d{4}$/, '') : dayLabel(from);
  return `${first} to ${dayLabel(to)}`;
}

/** "Dec 1, 2026, 9:05 AM MST": when a report was written, in Mountain time. */
const writtenAt = (at) => new Date(at).toLocaleString('en-US', {
  timeZone: REPORT_ZONE, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

/** A ticket's name on one line, safe inside a link label in a table cell: a `|` is escaped and brackets become parentheses so neither can break the row. */
const cellName = (t) => String(t.name).replace(/\s+/g, ' ').trim().replace(/\[/g, '(').replace(/\]/g, ')').replace(/\|/g, '\\|');

/** A ticket's day in a table cell: "Dec 8, 2026" in Mountain time, "—" when there is none or it cannot be read. */
const dayCell = (at) => {
  if (!at) return '—';
  try { return dayLabel(mountainDate(at)); } catch { return '—'; }
};

/**
 * Tickets as a Markdown table: Ticket ID and Title both link to the
 * ticket's own page (site-relative), then the day it was created and the
 * day it went Live (`endOf(ticket)`; "—" for none).
 */
const table = (items, endOf) => [
  '| Ticket ID | Title | Start Date | End Date |',
  '| --- | --- | --- | --- |',
  ...items.map((t) => `| [${t.id}](/tickets/${t.id}) | [${cellName(t)}](/tickets/${t.id}) | ${dayCell(t.createdAt)} | ${endOf ? dayCell(endOf(t)) : '—'} |`),
].join('\n');

/**
 * The tickets that went Live from `from` to `to` (Mountain-time dates), as
 * `{ shipped, closed }`, each by ticket number: a ticket moved to Live in
 * the span counts once, as shipped when its ending counts as finished and as
 * closed without shipping otherwise (lib/ticketClass.js), and only when it
 * is still Live now. The report's own lists and the Top Five read this.
 */
export function wentLiveIn({ tickets, liveMoves, from, to }) {
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const moved = new Set();
  for (const m of liveMoves) {
    const day = mountainDate(m.at);
    if (day >= from && day <= to) moved.add(m.ticket);
  }
  const ended = [...moved].map((id) => byId.get(id)).filter((t) => t && statusOf(t.status) === LIVE)
    .sort((a, b) => a.number - b.number);
  return { shipped: ended.filter((t) => countsAsFinished(t.outcome)), closed: ended.filter((t) => !countsAsFinished(t.outcome)) };
}

/**
 * The report's text, as Markdown. `tickets` is every ticket on the project
 * now; `liveMoves` is every move into Live on it, `[{ ticket, at }]`. A
 * ticket moved to Live in the week counts once, as shipped when its ending
 * counts as finished and as closed without shipping otherwise
 * (lib/ticketClass.js), and only when it is still Live now.
 */
export function buildReport({ project, week, from, to, tickets, liveMoves, at }) {
  const { shipped, closed } = wentLiveIn({ tickets, liveMoves, from, to });
  const ended = [...shipped, ...closed];
  const waiting = tickets.filter((t) => OPERATOR_HELD_STATUSES.includes(statusOf(t.status)));
  const counts = new Map(STAGE_ORDER.map((label) => [label, 0]));
  for (const t of tickets) {
    const label = DISPLAY[statusOf(t.status)];
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const endedAt = new Map();
  for (const m of liveMoves) {
    const day = mountainDate(m.at);
    if (day >= from && day <= to && (!endedAt.has(m.ticket) || m.at > endedAt.get(m.ticket))) endedAt.set(m.ticket, m.at);
  }
  const wentLive = (t) => endedAt.get(t.id);
  const list = (items, none) => (items.length ? table(items, wentLive) : none);
  const parts = [
    `# Dev Progress Report, ${reportTitle({ from, to })}`,
    `${project.name}, ${reportTitle({ from, to })}. Written ${writtenAt(at)}; the waiting list and the counts are the tracker as it stood then.`,
    `## Went Live (${shipped.length})`,
    list(shipped, 'Nothing went Live this week.'),
  ];
  if (closed.length) parts.push(`## Closed Without Shipping (${closed.length})`, list(closed, ''));
  parts.push(
    `## Waiting on You (${waiting.length})`,
    ...(waiting.length
      ? OPERATOR_HELD_STATUSES.flatMap((s) => {
        const here = waiting.filter((t) => statusOf(t.status) === s);
        return here.length ? [`### ${DISPLAY[s]} (${here.length})`, table(here, null)] : [];
      })
      : ['Nothing was waiting on you.']),
    '## Tickets by Status',
    [...counts].map(([label, n]) => `- ${label}: ${n}`).join('\n'),
  );
  return { week, title: reportTitle({ from, to }), body: `${parts.join('\n\n')}\n` };
}

/**
 * Write each project's due report if it has none for that week yet, read
 * back by the store. Answers `{ written: [{ project, week }], failed:
 * [{ project, message }] }`: one project failing never stops the others,
 * and is said, never passed over.
 */
export function writeDueReports(store, { now = new Date(), projects = store.listProjects().map((p) => p.slug) } = {}) {
  const due = dueWeek(now);
  const at = new Date(now).toISOString();
  const written = [];
  const failed = [];
  for (const slug of projects) {
    try {
      if (store.progressReportFor(slug, due.week)) continue;
      const project = store.getProject(slug);
      if (!project) throw new Error(`no project "${slug}".`);
      const report = buildReport({ project, ...due, tickets: store.listTickets(slug), liveMoves: store.statusMoves(slug, LIVE), at });
      store.saveProgressReport({ project: slug, ...report, at });
      written.push({ project: slug, week: due.week });
    } catch (err) {
      failed.push({ project: slug, message: err.message });
    }
  }
  return { written, failed };
}
