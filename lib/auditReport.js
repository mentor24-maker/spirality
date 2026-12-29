'use strict';

/**
 * auditReport — what an audit's report ticket looks like, written once and
 * read once (SP-858, the second slice of SP-850).
 *
 * WHY THIS EXISTS. An audit (`commands/audit/SKILL.md`) ends with one report
 * ticket in the project's queue. The command that files it (`npm run audit`),
 * the pass that fills it in, and the later step that files the findings Dane
 * picks (SP-855) must all agree on its shape, or a report written one way is
 * unreadable the next. So the shape lives here:
 *
 *   - the three levels, what each may hold and how long a run may take;
 *   - the ticket's name, tag, type and the two fixed marker lines;
 *   - the description while the audit runs, and the scope line that heads a
 *     finished report;
 *   - `checkReport`, which says whether a finished report has that scope line
 *     and its findings under `### <number>. <title>` headings.
 *
 * It holds no project's name, id or path: everything project-specific is
 * handed in. The steps of an audit are NOT here; they stay in the command's
 * own file, so there is no second copy to drift.
 */

/** The level used when none is given. */
const DEFAULT_LEVEL = 'standard';

/**
 * The levels, in one place so they are easy to change. `cap` is how many
 * findings the report may hold (the command's table). `timeLimitHours` is how
 * long one run may take before it is stopped; these are ESTIMATES, not
 * measurements (PP-117's run was broken by a long pause and gives no clean
 * figure), so each run records how long it really took on its report.
 */
const LEVELS = Object.freeze({
  light: Object.freeze({ cap: 5, timeLimitHours: 1 }),
  standard: Object.freeze({ cap: 10, timeLimitHours: 4 }),
  deep: Object.freeze({ cap: 20, timeLimitHours: 6 }),
});

/** The tag that marks a report ticket; the next audit finds the last one by it. */
const REPORT_TAG = 'audit-report';
/** The ticket type of a report ticket. */
const REPORT_TYPE = 'operational';
/** The status a report ticket is filed in; a lane never claims it (see HAND_RUN_LINE). */
const REPORT_STATUS = 'Queued';
/** The line that keeps every build lane from claiming the report ticket. */
const HAND_RUN_LINE = 'Hand-run session only';
/** The fixed line that marks a ticket as filed by `npm run audit`, which SP-855 looks for. */
const FILED_BY_LINE = 'Filed by: npm run audit';
/** What a description's first line starts with while the audit is still running. */
const RUNNING_PREFIX = 'AUDIT RUNNING:';
/** What a finished report's first line (the scope line) starts with. */
const SCOPE_PREFIX = 'Scope:';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

/** Check a `--level` value. Returns { ok, level } or { ok: false, why }. */
function parseLevel(raw) {
  if (raw == null || raw === '' || raw === true) return { ok: true, level: DEFAULT_LEVEL };
  const level = String(raw).trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(LEVELS, level)) {
    return { ok: false, why: `"${String(raw).trim()}" is not a level; use one of: ${Object.keys(LEVELS).join(', ')}` };
  }
  return { ok: true, level };
}

/** The time limit of a level, in seconds (for `run_with_time_limit.sh`). */
function timeLimitSeconds(level) {
  return LEVELS[level].timeLimitHours * 3600;
}

/** The parts of a moment in Mountain time (never UTC, CLAUDE.md). */
function mountainParts(when) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short',
  }).formatToParts(when);
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || '';
  return {
    year: get('year'), month: Number(get('month')), day: get('day'),
    time: `${get('hour')}:${get('minute')} ${get('dayPeriod')}`, zone: get('timeZoneName'),
  };
}

/**
 * The report ticket's name: "Read the <Month Year> <level> audit report for
 * <Project>" (the command's step 9). `project` is the project's display name.
 */
function reportName({ level, project, when }) {
  const p = mountainParts(when);
  return `Read the ${MONTHS[p.month - 1]} ${p.year} ${level} audit report for ${project}`;
}

/**
 * The description the ticket is filed with: the first line says the audit is
 * running, its level and when it started (Mountain time); then the two fixed
 * marker lines. The pass replaces all of it with the finished report.
 */
function runningDescription({ level, when }) {
  const p = mountainParts(when);
  return [
    `${RUNNING_PREFIX} a ${level} audit started ${p.year}-${String(p.month).padStart(2, '0')}-${p.day} at ${p.time} ${p.zone}. The report will replace this text.`,
    '',
    HAND_RUN_LINE,
    FILED_BY_LINE,
    '',
  ].join('\n');
}

/**
 * The scope line that heads a finished report. `range` is the commit range
 * read ("<from>..<to>", or "whole project" for a first audit); the commit
 * read up to is what the next audit starts from. `took` is how long the run
 * really took, in words.
 */
function scopeLine({ level, project, range, date, took }) {
  return `${SCOPE_PREFIX} level ${level}; project ${project}; read ${range}; ${date}; took ${took}.`;
}

/** A finished report's description: scope line, the two marker lines, then the body. */
function reportDescription({ scope, body }) {
  return [scope, '', HAND_RUN_LINE, FILED_BY_LINE, '', String(body || '').trim(), ''].join('\n');
}

/** The findings in a report: [{ number, title }] from its `### <number>. <title>` headings. */
function readFindings(text) {
  const found = [];
  const re = /^###[ \t]+(\d+)\.[ \t]+(\S.*?)[ \t]*$/gm;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) found.push({ number: Number(m[1]), title: m[2] });
  return found;
}

/**
 * Check a finished report. Returns { ok, problems: [...], findings }.
 * A report that fails counts as a failed run, so each problem is one plain
 * sentence that can go into the ticket's first line.
 */
function checkReport(text, level) {
  const problems = [];
  const body = String(text || '');
  const first = body.split('\n', 1)[0].trim();
  const spec = Object.prototype.hasOwnProperty.call(LEVELS, level) ? LEVELS[level] : null;
  if (!spec) problems.push(`"${level}" is not a level`);
  if (first.startsWith(RUNNING_PREFIX)) problems.push('the first line still says the audit is running');
  else if (!first.startsWith(SCOPE_PREFIX)) problems.push(`the first line is not a "${SCOPE_PREFIX}" line`);
  else if (!first.includes(`level ${level}`)) problems.push(`the scope line does not say level ${level}`);
  const lines = body.split('\n').map((l) => l.trim());
  if (!lines.includes(HAND_RUN_LINE)) problems.push(`the "${HAND_RUN_LINE}" line is missing`);
  if (!lines.includes(FILED_BY_LINE)) problems.push(`the "${FILED_BY_LINE}" line is missing`);
  const findings = readFindings(body);
  findings.forEach((f, i) => {
    if (f.number !== i + 1) problems.push(`finding headings are not numbered 1, 2, 3 in order (saw ${f.number} in place ${i + 1})`);
  });
  if (spec && findings.length > spec.cap) problems.push(`${findings.length} findings is more than the ${level} cap of ${spec.cap}`);
  return { ok: problems.length === 0, problems: [...new Set(problems)], findings };
}

module.exports = {
  DEFAULT_LEVEL, LEVELS, REPORT_TAG, REPORT_TYPE, REPORT_STATUS, HAND_RUN_LINE, FILED_BY_LINE,
  RUNNING_PREFIX, SCOPE_PREFIX,
  parseLevel, timeLimitSeconds, reportName, runningDescription, scopeLine, reportDescription,
  readFindings, checkReport,
};
