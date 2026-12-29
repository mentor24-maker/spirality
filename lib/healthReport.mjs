/**
 * A health report: one project's own check saying how it is, shown under
 * that project on the Reporting page's Overall Health. The door
 * (`npm run clickup -- health-report`) and the tracker's store check a
 * report with this one rule, so neither takes what the other refuses.
 */

/** What a check may say: fine, needs a look, or broken. */
export const HEALTH_STATES = Object.freeze(['ok', 'warn', 'alarm']);

export const MAX_CHECK_NAME = 80;
export const MAX_NOTE = 300;
/** The longest gap between reports a check may promise, in minutes: 31 days. */
export const MAX_EVERY = 31 * 24 * 60;

const oneLine = (text) => !/[\u0000-\u001f\u007f\u2028\u2029]/.test(text);

/**
 * `{ report }` (`{ check, state, note, every }`, the words trimmed), or
 * `{ problem }` saying what is wrong with it.
 */
export function readHealthReport({ check, state, note = '', every } = {}) {
  const name = typeof check === 'string' ? check.trim() : '';
  if (!name || name.length > MAX_CHECK_NAME || !oneLine(name)) return { problem: `the check needs a name, one line of at most ${MAX_CHECK_NAME} characters.` };
  if (!HEALTH_STATES.includes(state)) return { problem: `the state must be one of ${HEALTH_STATES.join(', ')}, not ${JSON.stringify(state ?? null)}.` };
  if (!Number.isInteger(every) || every < 1 || every > MAX_EVERY) return { problem: `"every" is how often this check reports, a whole number of minutes from 1 to ${MAX_EVERY}.` };
  const words = typeof note === 'string' ? note.trim() : null;
  if (words == null || words.length > MAX_NOTE || !oneLine(words)) return { problem: `the note is one line of at most ${MAX_NOTE} characters.` };
  return { report: { check: name, state, note: words, every } };
}

/** Has a report gone unrenewed for more than twice its own `every`? An unreadable time has. */
export function reportIsStale({ at, every }, now) {
  return !(now - Date.parse(at) <= 2 * every * 60_000);
}

/**
 * The one reserved check name a project reports under when database changes
 * that reached main have not run on production (docs/LOOP_CONTRACT.md, "A
 * check's health report"). Defined here once; nothing else spells it.
 */
export const PRODUCTION_SQL_CHECK = 'Production SQL';

/**
 * Does a project's newest "Production SQL" report say files wait? `reports`
 * is the project's healthReports. Returns `{ stale, note, at }` while the
 * report is anything but `ok` (`alarm`, or a `warn` such as "could not read production"), fresh or gone stale (a check that stopped reporting
 * keeps the alarm it last gave); null when there is no report, or it is `ok`. Only a fresh `ok` report, or the report's removal by a check that ran and found no
 * database folder (production_sql_report.mjs), clears it, since a stale `ok` was never
 * an alarm and a stale `alarm` is never cleared by time.
 */
export function productionSqlWaiting(reports, now) {
  const r = reports.find((x) => x.check === PRODUCTION_SQL_CHECK);
  if (!r || r.state === 'ok') return null;
  return { stale: reportIsStale(r, now), note: r.note, at: r.at };
}
