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

/** With a changes-only audit and no earlier one, how many days of changes are read. */
const CHANGES_ONLY_DAYS = 30;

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
/** What a description's first line starts with once the run failed or was stopped. */
const FAILED_PREFIX = 'AUDIT FAILED:';
/** What a finished report's first line (the scope line) starts with. */
const SCOPE_PREFIX = 'Scope:';

/** The first non-blank line of a description, trimmed. */
function firstLine(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split('\n').find((l) => l.trim() !== '')?.trim() || '';
}

/**
 * Is this report ticket's audit unfinished: still running, or failed? The next
 * audit must never take such a report as the last finished one (it names no
 * commit), `lib/hangup.js` gives a running one its level's time limit, and the
 * empty-queue work check ignores a running one.
 */
function isUnfinished(text) {
  const first = firstLine(text);
  return first.startsWith(RUNNING_PREFIX) || first.startsWith(FAILED_PREFIX);
}

/** The tag a monthly audit card carries (the cards step files it; the loops leave such a ticket alone). */
const CARD_TAG = 'audit-card';

/** Does this list of tags (names, or { name } objects) hold the audit card's tag? */
function hasCardTag(tags) {
  return (tags || []).some((x) => String(x && typeof x === 'object' ? x.name : x).toLowerCase() === CARD_TAG);
}

/** Is this report ticket's audit still running (its first line says so)? */
function isRunning(text) {
  return firstLine(text).startsWith(RUNNING_PREFIX);
}

/** The level a running report's first line names ("a deep audit started ..."), or null. */
function runningLevel(text) {
  const m = /^AUDIT RUNNING: an? (\w+) audit started/.exec(firstLine(text));
  return m && Object.prototype.hasOwnProperty.call(LEVELS, m[1]) ? m[1] : null;
}

/** How long a running report's audit may take, in milliseconds, or null when it names no level. */
function runningLimitMs(text) {
  const level = runningLevel(text);
  return level ? LEVELS[level].timeLimitHours * 3600000 : null;
}

/** A length of time in words: "2 hours 5 minutes", "40 minutes", "under a minute". */
function tookText(seconds) {
  const m = Math.max(0, Math.round(Number(seconds) / 60));
  if (!(m >= 1)) return 'under a minute';
  const h = Math.floor(m / 60);
  const r = m % 60;
  const part = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [h ? part(h, 'hour') : '', r ? part(r, 'minute') : ''].filter(Boolean).join(' ');
}

/**
 * The description a failed, stopped or cut-off run leaves: the first line says
 * so with the reason, then the two marker lines, so the ticket is still a
 * report ticket no lane claims and no later reader takes for a finished one.
 */
function failedDescription({ level, reason, startedText, took, keep = '' }) {
  const kept = String(keep || '').replace(/\r\n?/g, '\n').trim();
  return [
    `${FAILED_PREFIX} the ${level} audit ${startedText ? `started ${startedText} ` : ''}did not finish: ${String(reason).replace(/\s+/g, ' ').trim()}. It ran for ${took}.`,
    '',
    HAND_RUN_LINE,
    FILED_BY_LINE,
    '',
    ...(kept ? ['The text the run left on this ticket, kept so the hours it took are not lost:', '', kept, ''] : []),
  ].join('\n');
}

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
  const walked = walkFences(text);
  return { lines: walked.entries.filter((e) => !e.fenced).map((e) => e.line), unclosedFence: walked.unclosedFence };
}

/**
 * The same walk with every line kept: { entries: [{ line, fenced }], unclosedFence }.
 * A fence's own opening and closing lines count as fenced. `findingBlocks`
 * needs the lines inside fences (a finding's evidence), `outsideFences` does not.
 */
function walkFences(text) {
  const entries = [];
  let open = null; // { ch, len }
  for (const line of plain(text).split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open) {
      if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === '') open = null;
      entries.push({ line, fenced: true });
      continue;
    }
    if (m && !(m[1][0] === '`' && m[2].includes('`'))) { open = { ch: m[1][0], len: m[1].length }; entries.push({ line, fenced: true }); continue; }
    entries.push({ line, fenced: false });
  }
  return { entries, unclosedFence: open !== null };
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

/**
 * Each finding with its whole section, for the step that files the findings
 * Dane picks (SP-855): [{ number, title, body }], `body` being the finding's
 * heading line and every line under it (fenced evidence included) up to the
 * next `###` heading (a finding's or any other) or the next `#` or `##` heading outside a fence, with
 * trailing blank lines dropped. The section rule is `findingsSection`'s.
 */
function findingBlocks(text) {
  const blocks = [];
  let current = null;
  let inside = false;
  const re = /^###[ \t]+(\d+)\.[ \t]+(\S.*?)[ \t]*$/;
  for (const { line, fenced } of walkFences(text).entries) {
    if (!fenced && inside && /^#{1,2}[ \t]/.test(line)) break;
    if (!fenced && !inside && GOOD_HEADING.test(line)) inside = true;
    if (!inside) continue;
    const m = !fenced && re.exec(line);
    if (m) { current = { number: Number(m[1]), title: m[2], lines: [line] }; blocks.push(current); } else if (!fenced && /^###(?!#)[ \t]/.test(line)) current = null; else if (current) current.lines.push(line);
  }
  return blocks.map((b) => ({ number: b.number, title: b.title, body: b.lines.join('\n').replace(/\s+$/, '') }));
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
    if (!/;\s*\d{4}-\d{2}-\d{2}\s*(?:;\s*took\b|\.?\s*$)/.test(first)) problems.push('the scope line does not give the date as YYYY-MM-DD (such as 2026-12-28) at its end or just before "took"');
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

/**
 * A finished report with the run's real length put in its scope line. The pass
 * cannot know how long it took, so the script that ran it writes the figure
 * (the level's time limits are estimates, and each report corrects them).
 */
function withTook(text, took) {
  const lines = plain(text).split('\n');
  const at = lines.findIndex((l) => l.startsWith(SCOPE_PREFIX));
  if (at < 0) return plain(text);
  lines[at] = /;\s*took [^;]*$/.test(lines[at])
    ? lines[at].replace(/;\s*took [^;]*$/, `; took ${took}.`)
    : `${lines[at].replace(/\.$/, '')}; took ${took}.`;
  return lines.join('\n');
}

/**
 * The prompt for the headless pass. It names the project, level, the report
 * ticket already filed and the limits, and points at the command's file in the
 * release. It never repeats the command's steps: there is one copy of those.
 */
function auditPrompt({ commandFile, folder, slug, level, ticket, tmp, changesOnly = false }) {
  const spec = LEVELS[level];
  return [
    `Run an audit with nobody to ask. Read ${commandFile} and follow it exactly, as its "Run with nobody to ask" rule says, for project "${slug}" (checkout ${folder}) at level ${level}.`,
    '',
    `- The report ticket is ${ticket}, already filed by \`npm run audit\`. Fill in ITS description with the finished report (the shape its step 8 and "The report's exact shape" give). File no second ticket, no finding ticket, and do not change its status or hand it to Dane: the script that started you checks the report and does that.`,
    `- Use the door in ${folder}: \`cd ${folder} && npm run clickup -- <command>\`. You have no Edit tool; write the report text to a file in ${tmp} and give it to \`describe --body-file\`.`,
    `- Make your worktree inside ${tmp} (not under /tmp) and remove it at the end. Put every scratch file there too.`,
    `- Level ${level}: up to ${spec.cap} findings. You are stopped after ${spec.timeLimitHours} hour${spec.timeLimitHours === 1 ? '' : 's'}; a report not in by then counts as a failed run, so write it before that.`,
    ...(changesOnly ? [`- Read ONLY what changed since the last audit (step 2 finds it), the way a light audit does, whatever the level's table says about the always-risky parts and the most-changed files. With no earlier finished audit, read only the changes of the last ${CHANGES_ONLY_DAYS} days (\`git log --since="${CHANGES_ONLY_DAYS} days ago"\`), never the whole project. Say under Not covered, and nowhere else, that the run was limited to changes: the scope line keeps its fixed format, exactly as the command gives it.`] : []),
    '- Read and report only: no code change, pull request, merge, restart, or database access. Open only pages that need no sign-in; list anything you could not open under Not covered.',
    '',
  ].join('\n');
}

/** The ticket's Your-move line, shared by the cards. */
const ASKED_WORDS = 'What I expect would be to have routine one run once a month, and a more intense one that I run ad hoc after a period of intense development.';

/**
 * The card that hands a finished report to Dane (SP-855 acts on his reply).
 * With findings: file the recommended ones, all, or none (numbers may be
 * typed too). With none: a Close card.
 */
function reportCard({ level, project, findings, link }) {
  const context = `The ${level} audit of ${project} finished and its report is on the ticket at ${link}. It holds ${findings} finding${findings === 1 ? '' : 's'}, each checked by a second look that tried to prove it wrong, and ranked by how soon and how badly it bites. Nothing has been filed from it: no code was changed and no finding ticket exists yet. Which findings become tickets is your choice, and the report names the set the audit recommends.`;
  if (findings === 0) {
    return [
      '@@ASKED', ASKED_WORDS, '',
      '@@CONTEXT', `The ${level} audit of ${project} finished and found nothing worth a ticket after checking. Its report is on the ticket at ${link}, with what was read, what was checked and found sound, and what could not be covered, so the next audit starts from the commit it names. No code was changed and nothing is waiting to be filed. Closing the ticket keeps the report as the record of this audit; nothing else needs doing now, and the next audit begins from where this one stopped.`, '',
      '@@NEEDED', 'The audit found no problems to file. Read the report if you want to see what was covered.', '',
      'Your move: Close, the audit found nothing to file.', '',
    ].join('\n');
  }
  return [
    '@@ASKED', ASKED_WORDS, '',
    '@@CONTEXT', context, '',
    '@@NEEDED',
    'A) **File the recommended findings.** Each becomes its own ticket in Requested, tagged audit, for intake to write up. (Recommended) ④',
    `B) **File all ${findings} findings.** Every finding in the report becomes a ticket, including the low ones.`,
    'C) **File none of them.** The report stays as the record and no ticket is made.',
    '',
    'Reason for Recommendation: the audit already ranked and checked every finding, so its recommended set is the ones worth a build pass now, while the rest stay on the report for a later look without crowding the queue.',
    '',
    'Trade-offs: A files fewer tickets and spends less quota but leaves lower findings unfiled. B misses nothing but queues work of little value. C spends nothing now but the problems stay until the next audit finds them again.',
    '',
    'Your move: Reply A, B or C.', '',
  ].join('\n');
}

/** Most words of the reason a failure card carries. */
const CARD_REASON_WORDS = 22;

/** The card for a run that did not finish. His move is Close; the ticket's first line says why. */
function failureCard({ level, project, reason, link }) {
  // The card's context may hold 100 words; a long reason (four shape problems) is cut here, and the ticket's first line has it in full.
  const words = String(reason).replace(/\s+/g, ' ').trim().split(' ');
  const short = words.length > CARD_REASON_WORDS ? `${words.slice(0, CARD_REASON_WORDS).join(' ')} ...` : words.join(' ');
  return [
    '@@ASKED', ASKED_WORDS, '',
    '@@CONTEXT', `The ${level} audit of ${project} did not finish: ${short}. The ticket at ${link} says so in its first line, in full, with how long the run lasted. No report was filed, no code was changed and no finding ticket exists. Run npm run audit again when you are ready, naming the project and the level, and a new report ticket is made. This ticket can be closed.`, '',
    '@@NEEDED', 'The run did not finish. Close this ticket and run the audit again when you want one.', '',
    'Your move: Close, the audit did not finish and can be run again.', '',
  ].join('\n');
}

module.exports = {
  CHANGES_ONLY_DAYS, CARD_TAG, hasCardTag,
  DEFAULT_LEVEL, LEVELS, REPORT_TAG, REPORT_TYPE, REPORT_STATUS, HAND_RUN_LINE, FILED_BY_LINE,
  RUNNING_PREFIX, FAILED_PREFIX, SCOPE_PREFIX,
  withTook, auditPrompt, reportCard, failureCard,
  firstLine, isUnfinished, isRunning, runningLevel, runningLimitMs, tookText, failedDescription, mountainParts,
  parseLevel, timeLimitSeconds, reportName, runningDescription, scopeLine, reportDescription,
  scopeCommit, outsideFences, walkFences, findingBlocks, ASKED_WORDS, findingsSection, wrongShapeHeadings, readFindings, checkReport,
};
