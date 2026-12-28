/**
 * The morning text while production SQL waits (the second of three slices
 * that keep waiting database changes in front of Dane until they run).
 *
 * One text a morning, per project, to that project's alert phone, for as long
 * as the project's "Production SQL" health report (lib/healthReport.mjs) says
 * files wait: `alarm`, a `warn` ("could not read production"), or a report
 * gone stale after either. Only a fresh `ok` stops it, the same rule the red
 * banner uses (`productionSqlWaiting`). A single text sinks among the
 * hundred others the phone gets; this one comes back every morning, first
 * line `🔴 PRODUCTION`.
 *
 * The pure half (`morningTextsDue`, `productionSqlText`) takes everything as
 * arguments. `sendDueTexts` is the one function that reads and writes the
 * store, run at start-up and every hour (the weekly digest's pattern), so a
 * Mini that slept through 8 AM sends it when it wakes. The day a text last
 * went is kept in the store, so a restart never sends a second one.
 */
import { productionSqlWaiting } from '../lib/healthReport.mjs';
import { mountainDate } from './progressReport.mjs';

/** The Mountain-time hour from which the morning text may go. */
export const MORNING_HOUR = 8;
const ZONE = 'America/Denver';

/** The hour of day (0 to 23) in Mountain time at `at`. */
export function mountainHour(at) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at));
  return Number(parts.find((p) => p.type === 'hour').value);
}

/**
 * The projects due a text now. `projects` is
 * `[{ slug, name, alertPhone, reports, lastDay }]` (`reports` the project's
 * health reports, `lastDay` the 'YYYY-MM-DD' of its last morning text or
 * null). Returns `[{ project, waiting }]`: nothing before 8 AM Mountain,
 * nothing for a project already texted today or with no waiting SQL.
 */
export function morningTextsDue({ projects, now }) {
  if (mountainHour(now) < MORNING_HOUR) return [];
  const today = mountainDate(now);
  const due = [];
  for (const project of projects) {
    if (project.lastDay === today) continue;
    const waiting = productionSqlWaiting(project.reports, now);
    if (waiting) due.push({ project, waiting });
  }
  return due;
}

/** One line, so a note can never add a line to the text. */
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The text: `🔴 PRODUCTION`, the project and what waits, then the phone page link. */
export function productionSqlText({ project, waiting, pageUrl }) {
  const said = waiting.stale ? ' (the check has stopped reporting)' : '';
  return [
    '🔴 PRODUCTION',
    `${oneLine(project.name || project.slug)}: ${oneLine(waiting.note) || 'database changes are waiting to run'}${said}`,
    `${String(pageUrl).replace(/\/+$/, '')}/mlist`,
  ].join('\n');
}

/**
 * Text every project that is due, once. A failed send is logged `NOT sent`
 * and left for the next tick; a project with no alert phone is told once in
 * the log (`told`, kept by the caller) and sent nothing. Never throws.
 * Returns `{ sent, failed }` (project slugs).
 */
export async function sendDueTexts(store, { sendText, pageUrl, now = Date.now(), log = () => {}, told = new Set() }) {
  const sent = [];
  const failed = [];
  let projects;
  try {
    projects = store.listProjects().map((p) => ({
      slug: p.slug, name: p.name, alertPhone: p.alertPhone, reports: store.healthReports(p.slug), lastDay: store.productionSqlTextDay(p.slug),
    }));
  } catch (err) {
    log(`production SQL morning text: NOT sent, could not read the projects: ${err.message}`);
    return { sent, failed };
  }
  for (const { project, waiting } of morningTextsDue({ projects, now })) {
    if (!project.alertPhone) {
      if (!told.has(project.slug)) {
        told.add(project.slug);
        log(`production SQL morning text: none for project "${project.slug}", which has no alert phone (its Edit project page sets one).`);
      }
      continue;
    }
    told.delete(project.slug);
    try {
      await sendText({ to: project.alertPhone, text: productionSqlText({ project, waiting, pageUrl }) });
    } catch (err) {
      log(`production SQL morning text for project "${project.slug}": NOT sent, ${err.message}; tried again at the next check.`);
      failed.push(project.slug);
      continue;
    }
    try {
      store.recordProductionSqlText(project.slug, mountainDate(now));
    } catch (err) {
      log(`production SQL morning text for project "${project.slug}" was sent but its day could not be kept (${err.message}); it may go again at the next check.`);
      failed.push(project.slug);
      continue;
    }
    log(`production SQL morning text for project "${project.slug}": sent to the project's alert phone.`);
    sent.push(project.slug);
  }
  return { sent, failed };
}
