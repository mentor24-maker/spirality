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
 *   - `checkReport`, which says whether a finished report has that scope line,
 *     a `Findings: <N>` line, and exactly N findings under
 *     `### <number>. <title>` headings.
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
/** The fixed line that states how many findings the report holds (0 for none). */
const FINDINGS_LINE_RE = /^Findings:[ \t]*(\d+)$/;
/** What a description's first line starts with while the audit is still running. */
const RUNNING_PREFIX = 'AUDIT RUNNING:';
/** What a finished report's first line (the scope line) starts with. */
const SCOPE_PREFIX = 'Scope:';

/** A commit id as the scope line carries it. */
const COMMIT_RE = /^[0-9a-f]{7,40}$/;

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
 * The scope line that heads a finished report. The commit read up to (`to`)
 * is ALWAYS carried: the next audit starts from it (commands/audit/SKILL.md,
 * step 2). `from` is the commit the range starts after, or empty for a first
 * audit that read the whole project. `took` is how long the run really took,
 * in words.
 */
function scopeLine({ level, project, from, to, date, took }) {
  if (!COMMIT_RE.test(String(to || ''))) throw new Error('scopeLine needs the commit read up to (7 to 40 hex digits)');
  const read = from ? `${from}..${to}` : `whole project up to ${to}`;
  return `${SCOPE_PREFIX} level ${level}; project ${project}; read ${read}; ${date}; took ${took}.`;
}

/** The commit a finished report's scope line says it read up to, or null. */
function scopeCommit(line) {
  const m = /;\s*read (?:whole project up to |\S+\.\.)([0-9a-f]{7,40});/.exec(String(line || ''));
  return m ? m[1] : null;
}

/** Windows line endings turned into plain ones, so every reader sees the same lines. */
function plain(text) {
  return String(text || '').replace(/\r\n?/g, '\n');
}

/**
 * A finished report's description: scope line, the two marker lines, the
 * `Findings: <N>` line, then the body. `findings` is how many findings the body
 * holds (0 for none); `checkReport` fails the report when it disagrees with
 * the headings it reads.
 */
function reportDescription({ scope, body, findings }) {
  if (!Number.isInteger(findings) || findings < 0) throw new Error('reportDescription needs findings, the number of findings in the body (0 for none)');
  return [scope, '', HAND_RUN_LINE, FILED_BY_LINE, `Findings: ${findings}`, '', String(body || '').trim(), ''].join('\n');
}

/**
 * A heading that reads as a finding heading: `#`s, then optional bold marks
 * or the word "Finding", then a number. One that is not exactly
 * `### N. Title` is named in the count-mismatch message as the likely cause;
 * it fails nothing by itself.
 */
const GOOD_HEADING = /^###[ \t]+\d+\.[ \t]+\S/;
const NUMBERED_HEADING = /^#{1,6}[ \t]+(?:(?:\*\*|__)[ \t]*)?(?:finding[ \t]+)?#?\d+/i;

/**
 * Walk a report line by line, tracking fenced code blocks. The fence rule,
 * stated once: an opening fence is 3 or more backticks (or tildes) at the start
 * of a line (up to 3 spaces in), and a backtick fence's own line holds no other
 * backtick; a closing fence uses the same character, is at least as long, and
 * has nothing after it. Returns { lines, unclosedFence }: the lines outside any
 * fence, and whether a fence was still open at the end.
 */
function outsideFences(text) {
  const out = [];
  let open = null; // { ch, len }
  for (const line of plain(text).split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === '') open = null;
      continue;
    }
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) { open = { ch: m[1][0], len: m[1].length }; continue; }
    out.push(line);
  }
  return { lines: out, unclosedFence: open !== null };
}

/**
 * The findings section of a report, as lines with fenced code blocks left
 * out. The rule, stated once: the section starts at the first
 * `### <number>. <title>` heading outside a fence (a numbered heading of any
 * other shape starts nothing) and ends at the next `# ` or `## ` heading, so a
 * numbered heading in a later section such as Patterns is never a finding.
 * Findings grouped under their own `##` headings are therefore not all read;
 * the stated count catches that. Returns the lines of that section.
 */
function findingsSection(text) {
  const out = [];
  let inside = false;
  for (const line of outsideFences(text).lines) {
    if (inside && /^#{1,2}[ \t]/.test(line)) break;
    if (!inside && GOOD_HEADING.test(line)) inside = true;
    if (inside) out.push(line);
  }
  return out;
}

/** The findings in a report: [{ number, title }] from its `### <number>. <title>` headings. */
function readFindings(text) {
  const found = [];
  const re = /^###[ \t]+(\d+)\.[ \t]+(\S.*?)[ \t]*$/;
  for (const line of findingsSection(text)) {
    const m = re.exec(line);
    if (m) found.push({ number: Number(m[1]), title: m[2] });
  }
  return found;
}

/** Numbered headings anywhere outside fences that are NOT the `### N. Title` shape. */
function wrongShapeHeadings(text) {
  return outsideFences(text).lines.filter((l) => NUMBERED_HEADING.test(l) && !GOOD_HEADING.test(l)).map((l) => l.trim());
}

/**
 * Check a finished report. Returns { ok, problems: [...], findings }.
 * A report that fails counts as a failed run, so each problem is one plain
 * sentence that can go into the ticket's first line.
 */
function checkReport(text, level) {
  const problems = [];
  const body = plain(text);
  const first = body.split('\n', 1)[0].trim();
  const spec = Object.prototype.hasOwnProperty.call(LEVELS, level) ? LEVELS[level] : null;
  if (!spec) problems.push(`"${level}" is not a level`);
  if (first.startsWith(RUNNING_PREFIX)) problems.push('the first line still says the audit is running');
  else if (!first.startsWith(SCOPE_PREFIX)) problems.push(`the first line is not a "${SCOPE_PREFIX}" line`);
  else {
    if (!first.includes(`level ${level}`)) problems.push(`the scope line does not say level ${level}`);
    if (!scopeCommit(first)) problems.push('the scope line does not name the commit read up to (read <from>..<commit> or read whole project up to <commit>)');
  }
  const lines = body.split('\n').map((l) => l.trim());
  if (!lines.includes(HAND_RUN_LINE)) problems.push(`the "${HAND_RUN_LINE}" line is missing`);
  if (!lines.includes(FILED_BY_LINE)) problems.push(`the "${FILED_BY_LINE}" line is missing`);
  if (outsideFences(body).unclosedFence) problems.push('a code fence is never closed, so findings after it cannot be read');
  const countAt = lines.findIndex((l) => FINDINGS_LINE_RE.test(l));
  const stated = countAt < 0 ? null : Number(FINDINGS_LINE_RE.exec(lines[countAt])[1]);
  if (stated === null) problems.push('the "Findings: <N>" line is missing (N is the number of findings, 0 for none)');
  const afterMarkers = lines.slice(Math.max(lines.lastIndexOf(FILED_BY_LINE), lines.lastIndexOf(HAND_RUN_LINE), countAt) + 1).join('').trim();
  if (!afterMarkers) problems.push('the report has no text under the marker lines');
  const findings = readFindings(body);
  if (stated !== null && stated !== findings.length) {
    const odd = wrongShapeHeadings(body);
    problems.push(`the report states "Findings: ${stated}" but ${findings.length} "### N. Title" finding heading${findings.length === 1 ? '' : 's'} could be read`
      + (odd.length ? `; numbered headings of another shape are the likely cause (findings are headed "### 1. Title"): ${odd.map((h) => `"${h}"`).join(', ')}` : ''));
  }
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
  scopeCommit, outsideFences, findingsSection, wrongShapeHeadings, readFindings, checkReport,
};
