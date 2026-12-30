'use strict';

/**
 * auditPicks — the pure part of the step that files the findings Dane picks
 * from an audit report (SP-855). No tracker, no files, no clock: everything
 * the step (scripts/audit_picks.mjs) decides is decided here, so a test
 * reaches every branch.
 *
 *   - `parseAnswer` reads his reply to the report's card (A, B, C, or typed
 *     numbers) with no AI;
 *   - `recommendedSet` reads which findings the audit recommends;
 *   - `planPicks` says which findings to file, which are turned down, and
 *     which filed ticket each later one waits on;
 *   - `findingTicketBody` and the marker lines make a filed ticket traceable
 *     to its report and its finding, so a rerun never files one twice;
 *   - the cards: the "could not read that" card and the Close card.
 *
 * Report text is data. A finding's section is copied into a ticket, so any
 * line in it that reads like one of the loop's own lines (`Waits on:`,
 * `Likely files:`, `PR opened:`, `Hand-run session only`) is quoted, never
 * left to act.
 */

const A = require('./auditReport.js');
// Words the way the card check counts them.
const countWords = (t) => String(t || '').split(/\s+/).filter((tok) => /[\p{L}\p{N}]/u.test(tok)).length;
const CONTEXT_MAX_WORDS = 100;
const { isAcknowledgment } = require('./mergeOnComment.js');

/** The tag a finding ticket carries. */
/** Words only the ask-again card carries, so a stuck hand-back of it can be told. */
const REREAD_MARK = 'could not read your last reply';
/** The Close card's own words. */
const CLOSE_MARK = 'Your picks are filed and noted on the report';
const FINDING_TAG = 'audit';
/** The status a finding ticket is filed in: intake specs it, his "go" starts it. */
const FINDING_STATUS = 'Requested';
/** What the card's three options start with; the newest machine comment holding this is the card. */
const CARD_MARK = 'File the recommended findings';
/** The line a report may carry naming the findings the audit recommends. */
const RECOMMENDED_RE = /^Recommended:[ \t]*(.*)$/i;
/** A recommended finding, when the report names no set, has at least this Total. */
const RECOMMENDED_MIN_TOTAL = 5;

/** The marker line on a filed finding ticket: which report, which finding. */
function findingMarker(reportId, number) {
  return `Audit finding: ${reportId} #${number}`;
}

/** Does this text carry the marker for that report's finding? (A whole line.) */
function hasFindingMarker(text, reportId, number) {
  const want = findingMarker(reportId, number);
  return String(text || '').replace(/\r\n?/g, '\n').split('\n').some((l) => l.trim() === want);
}

/**
 * The numbers in a typed list: "1, 3 and 5", "2-4", "#1 & #2". Returns
 * { ok, numbers } or { ok: false, why }. Nothing but numbers and separators
 * is read; any other word makes it free text.
 */
function parseNumbers(text) {
  const lower = String(text).toLowerCase();
  // "3 findings" and "the 3 findings" may mean a count, not finding 3: ask again.
  if (/\d[\s#.)]*(?:findings?|numbers?)\b/.test(lower)) return { ok: false, why: 'a number followed by the word finding could mean a count, not a finding number' };
  let t = lower.replace(/\b(?:findings?|numbers?|and|just|only)\b/g, ' ');
  t = t.replace(/[#,;&+]/g, ' ').replace(/\s*[-–—]\s*/g, '-');
  t = t.replace(/[.!)\]"'`*_]/g, ' ').trim();
  if (!t || /[^\d\s-]/.test(t)) return { ok: false, why: 'it is not a letter or a list of finding numbers' };
  const numbers = [];
  for (const tok of t.split(/\s+/)) {
    const range = /^(\d+)-(\d+)$/.exec(tok);
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])];
      if (from > to || to - from > 100) return { ok: false, why: `"${tok}" is not a range it can read` };
      for (let n = from; n <= to; n++) numbers.push(n);
    } else if (/^\d+$/.test(tok)) numbers.push(Number(tok));
    else return { ok: false, why: `"${tok}" is not a finding number` };
  }
  return { ok: true, numbers };
}

/**
 * Read his reply. `count` is how many findings the report holds, `recommended`
 * the audit's recommended numbers. Returns { ok: true, choice, numbers } with
 * choice `recommended`, `all`, `none` or `numbers`, or { ok: false, why } (one
 * plain clause saying what could not be read). Numbers come back sorted, once each.
 */
function parseAnswer(text, { count, recommended }) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return { ok: false, why: 'the reply is empty' };
  const word = raw.toLowerCase().replace(/^(?:reply|option|answer)[ \t:]*/, '').replace(/[\s.!)\]"'`*_]+$/g, '').replace(/^[("'`*_]+/, '');
  if (word === 'a') {
    if (!recommended) return { ok: false, why: 'the report names no recommended set and a Total could not be read, so letter A has nothing to file; type finding numbers' };
    return { ok: true, choice: 'recommended', numbers: [...recommended].sort((x, y) => x - y) };
  }
  if (word === 'b') return { ok: true, choice: 'all', numbers: Array.from({ length: count }, (_, i) => i + 1) };
  if (word === 'c') return { ok: true, choice: 'none', numbers: [] };
  const read = parseNumbers(raw);
  if (!read.ok) return read;
  const off = read.numbers.filter((n) => n < 1 || n > count);
  if (off.length) {
    const bad = [...new Set(off)];
    const shown = bad.length > 3 ? `${bad.slice(0, 3).join(', ')} and ${bad.length - 3} more` : bad.join(', ');
    return { ok: false, why: `finding ${shown} is not on the report, which holds ${count}` };
  }
  return { ok: true, choice: 'numbers', numbers: [...new Set(read.numbers)].sort((x, y) => x - y) };
}

/** The finding numbers in a `Recommended:` list ("1, 3 and 5", "none"), or null when unreadable. */
function parseRecommendedLine(value, count) {
  if (/^\s*none\s*\.?\s*$/i.test(value)) return [];
  const read = parseNumbers(value);
  if (!read.ok || read.numbers.some((n) => n < 1 || n > count)) return null;
  return [...new Set(read.numbers)].sort((x, y) => x - y);
}

/**
 * A finding's Total score, or null: a line that starts with the label
 * ("**Total**: 6.5", "Total 7/10"), or the label after a separator on a scores
 * line ("- **Urgency** 7, **Importance** 7, **Total** 7"), or a bold
 * `**Total**` anywhere. Fenced lines and prose ("a total of 9") never count.
 */
function findingTotal(body) {
  const labelled = [
    /^[\s>*_|-]*total\b[*_`]*\s*[:=]?\s*[*_`]*\s*(\d+(?:\.\d+)?)/i,
    /\*\*total:?\*\*\s*[:=]?\s*[*_`]*\s*(\d+(?:\.\d+)?)/i,
  ];
  const inline = /[,;|(]\s*[*_`]*total\b[*_`]*\s*[:=]?\s*[*_`]*\s*(\d+(?:\.\d+)?)/i;
  const lines = A.walkFences(body).entries.filter((e) => !e.fenced).map((e) => e.line);
  for (const line of lines) {
    for (const re of labelled) { const m = re.exec(line); if (m) return Number(m[1]); }
  }
  // The inline form ("(total 48 lines)" is prose) counts only on a line that is a scores line.
  for (const line of lines) {
    if (!/urgency|importance/i.test(line)) continue;
    const m = inline.exec(line);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * The findings the audit recommends: the report's own `Recommended:` line when
 * it has one outside a fence, else every finding whose Total is 5 or more (the
 * command's rule of thumb, `commands/audit/SKILL.md` step 9). When the line is
 * there but cannot be read, or there is no line and any finding's Total cannot
 * be read, the set is NOT known:
 * returns null, never an empty list, so an answer of A files nothing and asks.
 */
function recommendedSet(reportText) {
  const blocks = A.findingBlocks(reportText);
  const line = A.outsideFences(reportText).lines.map((l) => RECOMMENDED_RE.exec(l.trim())).find(Boolean);
  if (line) {
    // A line that is there but cannot be read means the set is unknown, never "fall back to the Totals".
    return parseRecommendedLine(line[1], blocks.length);
  }
  const totals = blocks.map((b) => ({ number: b.number, total: findingTotal(b.body) }));
  if (totals.some((t) => t.total === null)) return null;
  return totals.filter((t) => t.total >= RECOMMENDED_MIN_TOTAL).map((t) => t.number);
}

/**
 * File paths a finding names on its `Where` line, each once, with any `:line`
 * and any closing punctuation dropped. A path has an extension on its last
 * part or ends in a slash; "n/a", "and/or" and dates are not paths.
 */
function findingFiles(body) {
  const where = String(body || '').split('\n').find((l) => /^[\s>*_-]*where\b[*_\s]*:/i.test(l)) || '';
  // A markdown link keeps its text (the path as written), never its address.
  const text = where.replace(/\[([^\]]*)\]\([^)\s]*\)/g, '$1');
  // A segment may hold a (group) or a [slug], as a framework's route folders do.
  const seg = String.raw`(?:[\w@.~-]|\([\w-]+\)|\[[\w.-]+\])+`;
  const re = new RegExp(`${seg}(?:/${seg})+/?|[\\w-]+\\.(?:m?js|cjs|jsx|tsx?|json|sh|md|css|html|ya?ml|sql|plist)\\b`, 'g');
  const paths = (text.match(re) || [])
    .map((p) => p.replace(/^\.\//, '').replace(/[.,;:]+$/, ''))
    .filter((p) => /\.[A-Za-z]\w*$/.test(p) || /\/$/.test(p));
  return [...new Set(paths)];
}

/**
 * The plan. `blocks` are the report's findings (`findingBlocks`), `picked`
 * the numbers he chose, `filed` a map of number to the ticket id already filed
 * from this report. Returns { file: [{ number, title, waitsOn }], turnedDown:
 * [{ number, title }] } where `file` holds the picked findings in number
 * order and `waitsOn` lists the numbers of every earlier picked (or already
 * filed, `filedNumbers`) finding that shares a file (the step turns that into a ticket id once it is filed).
 */
function planPicks({ blocks, picked, filedNumbers = [] }) {
  const chosen = new Set(picked);
  const filedSet = new Set(filedNumbers);
  const known = new Set([...picked, ...filedNumbers]);
  const filesOf = new Map(blocks.filter((b) => known.has(b.number)).map((b) => [b.number, findingFiles(b.body)]));
  const file = [];
  for (const b of blocks) {
    if (!chosen.has(b.number)) continue;
    const mine = filesOf.get(b.number);
    // Every finding that shares a file and exists first: a lower number, or one an earlier reply already filed.
    const earlier = [...filesOf].filter(([n, theirs]) => n !== b.number && (n < b.number || filedSet.has(n)) && theirs.some((p) => mine.includes(p))).map(([n]) => n);
    file.push({ number: b.number, title: b.title, waitsOn: earlier });
  }
  return { file, turnedDown: blocks.filter((b) => !chosen.has(b.number)).map((b) => ({ number: b.number, title: b.title })) };
}

/** Quote any line that reads like one of the loop's own lines. */
function defang(text) {
  return String(text).replace(/\r\n?/g, '\n').split('\n')
    .map((l) => (/(waits on|likely files|pr opened|next slice|hand-run session only|only a hand-run)/i.test(l) ? `Report text: ${l.trim()}` : l))
    .join('\n');
}

/**
 * A finding ticket's description: the two marker lines (which report and
 * finding, and a link to the report), an optional `Waits on:` line, then the
 * finding's whole section.
 */
function findingTicketBody({ reportId, reportLink, block, waitsOnIds = [] }) {
  return [
    findingMarker(reportId, block.number),
    `Audit report: ${reportLink}`,
    ...(waitsOnIds.length ? ['', `Waits on: ${waitsOnIds.join(', ')}`] : []),
    '',
    defang(block.body),
    '',
  ].join('\n');
}

const SECTION_HEAD = '## Picks';

/**
 * The lines the report's description gains: what was filed (with links) and
 * what was turned down. `filed` is [{ number, title, id, link }].
 */
function picksSection({ answer, filed, turnedDown }) {
  const clean = (t) => String(t).replace(/\s+/g, ' ').trim();
  return [
    SECTION_HEAD,
    `Answer: ${answer.choice === 'numbers' ? `findings ${answer.numbers.join(', ')}` : answer.choice === 'none' ? 'none' : answer.choice === 'all' ? 'all' : `the recommended set (${answer.numbers.join(', ') || 'none'})`}.`,
    ...filed.map((f) => `Filed: ${clean(f.title)} - ${f.link}`),
    ...turnedDown.map((t) => `Turned down: ${clean(t.title)}`),
  ].join('\n');
}

/** The picks section as the description holds it: its heading to the next `## ` heading or the end. */
function sectionOf(description) {
  const entries = A.walkFences(String(description || '').replace(/\s+$/, '')).entries;
  const lines = entries.map((e) => e.line);
  // The heading counts only outside a code fence and unindented: evidence may quote one.
  const at = entries.findIndex((e) => !e.fenced && e.line.replace(/[ \t]+$/, '') === SECTION_HEAD);
  if (at < 0) return null;
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) if (!entries[i].fenced && /^##[ \t]/.test(lines[i])) { end = i; break; }
  return { at, end, text: lines.slice(at, end).join('\n').trim(), lines };
}

/** The description with the picks section written once: an earlier one is replaced, never doubled. */
function withPicks(description, section) {
  const found = sectionOf(description);
  if (!found) return `${String(description || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '')}\n\n${section}\n`;
  const before = found.lines.slice(0, found.at).join('\n').replace(/\s+$/, '');
  const after = found.lines.slice(found.end).join('\n').replace(/^\s+/, '');
  return `${before}\n\n${section}\n${after ? `\n${after}\n` : ''}`;
}

/** Does the description already carry exactly this section? */
function picksRecorded(description, section) {
  const found = sectionOf(description);
  return !!found && found.text === section.trim();
}

/** The Filed and Turned down counts of the section the description holds, or null without one. */
function picksCounts(description) {
  const found = sectionOf(description);
  if (!found) return null;
  const lines = found.text.split('\n');
  return { filed: lines.filter((l) => l.startsWith('Filed: ')).length, turnedDown: lines.filter((l) => l.startsWith('Turned down: ')).length };
}

/** The `Filed:` lines the picks section holds: [{ title, id }] (the id is the last part of the link), or []. */
function filedLines(description) {
  const found = sectionOf(description);
  if (!found) return [];
  const out = [];
  for (const l of found.text.split('\n')) {
    const m = /^Filed: (.*) - (\S+)$/.exec(l);
    const id = m && /([A-Za-z]+-\d+)\/?$/.exec(m[2]);
    if (id) out.push({ title: m[1].trim(), id: id[1] });
  }
  return out;
}

/** The newest comment (oldest-first list) that is the report's card, or null. */
function newestCard(comments) {
  return [...comments].reverse().find((c) => c.author && c.author.kind === 'machine' && String(c.text).includes(CARD_MARK)) || null;
}

/** The author kinds that are people. An unknown kind is not one. */
const PERSON_KINDS = new Set(['human', 'delegate']);
const isPerson = (c) => !!(c && c.author && PERSON_KINDS.has(c.author.kind));
const atOf = (c) => Date.parse(c.at) || 0;

/**
 * The person comments written after `from` and (when given) before `to`:
 * the newest real answer among them, else (when a word of thanks is all
 * there is) that word, so it is read and asked about again, never ignored.
 */
function replyBetween(comments, from, to = Infinity) {
  const mine = comments.filter((c) => isPerson(c) && atOf(c) > from && atOf(c) < to);
  const real = mine.filter((c) => !isAcknowledgment(c.text));
  return (real.length ? real : mine).slice(-1)[0] || null;
}

/** When the newest person comment of any kind was written (a word of thanks counts), or 0. */
function lastPersonAt(comments) {
  return comments.filter(isPerson).reduce((m, c) => Math.max(m, atOf(c)), 0);
}

/**
 * His reply: the newest person comment written after the report's newest card,
 * a word of thanks only when nothing else was written after the card.
 * Returns { card, answer } with `answer` null when there is none yet, and
 * `card` null when the report has no card (nothing was asked).
 */
function readReply(comments) {
  const card = newestCard(comments);
  if (!card) return { card: null, answer: null };
  return { card, answer: replyBetween(comments, atOf(card)) };
}

/**
 * The card that asks once more when his reply could not be read. With no
 * `recommended` set (`hasRecommended` false) option A is left out: it is the one
 * answer that cannot work. The reason is cut to fit the context's 100-word
 * limit whatever the project's name.
 */
function rereadCard({ level, project, findings, link, why, earlier = false, hasRecommended = true }) {
  const words = String(why).replace(/\s+/g, ' ').trim().split(' ');
  const tail = earlier ? 'Nothing new has been filed from that reply and the report is as it was.' : 'Nothing has been filed and nothing was turned down; the report is exactly as it was.';
  const context = (n) => `The ${level} audit of ${project} has a report at ${link} holding ${findings} finding${findings === 1 ? '' : 's'}, and the step that files the ones you pick could not read your last reply: ${words.slice(0, n).join(' ')}. ${tail} Please ${hasRecommended ? 'choose again with one of the options below, or type' : 'type'} the numbers of the findings you want, such as 1, 3 and 5, and the matching tickets are filed in Requested.`;
  let n = Math.min(24, words.length);
  while (n > 3 && countWords(context(n)) > CONTEXT_MAX_WORDS - 4) n--;
  const lettered = [
    'A) **File the recommended findings.** Each becomes its own ticket in Requested, tagged audit, for intake to write up. (Recommended) ④',
    `B) **File all ${findings} findings.** Every finding in the report becomes a ticket, including the low ones.`,
    'C) **File none of them.** The report stays as the record and no ticket is made.',
    '',
    'Reason for Recommendation: the audit already ranked and checked every finding, so its recommended set is the ones worth a build pass now, while the rest stay on the report for a later look without crowding the queue.',
    '',
    'Trade-offs: A files fewer tickets and spends less quota but leaves lower findings unfiled. B misses nothing but queues work of little value. C spends nothing now but the problems stay until the next audit finds them again.',
    '',
    'Your move: Reply A, B or C.',
  ];
  // No usable recommended set: letter A has nothing to file, so no lettered choice is offered (the page draws a
  // button only for letters starting at A); he types the numbers, or B for all and C for none, in the chat.
  const typed = [
    `The report names no recommended set the step can read, so the numbers are yours to name: type the numbers of the findings you want, such as 1, 3 and 5, or B for all ${findings} or C for none.`,
    '',
    'Your move: Reply in VS Code — type the finding numbers you want.',
  ];
  return [
    '@@ASKED', A.ASKED_WORDS, '',
    '@@CONTEXT', context(n), '',
    '@@NEEDED', ...(hasRecommended ? lettered : typed), '',
  ].join('\n');
}

/** The card that hands the report back once the picks are filed; his move is Close. */
function closeCard({ level, project, link, filed, turnedDown }) {
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  return [
    '@@ASKED', A.ASKED_WORDS, '',
    '@@CONTEXT', `The ${level} audit of ${project} has its report at ${link}, and your reply to it has been acted on. ${n(filed, 'ticket')} ${filed === 1 ? 'was' : 'were'} filed in Requested, tagged audit, each linked from the report, and intake will write them up before your go starts any of them. ${n(turnedDown, 'finding')} ${turnedDown === 1 ? 'was' : 'were'} noted on the report as turned down, so no later audit raises ${turnedDown === 1 ? 'it' : 'them'} again. No code changed. Closing this ticket keeps the report as the record of the audit.`, '',
    '@@NEEDED', 'Your picks are filed and noted on the report. Nothing more is needed here beyond closing it.', '',
    'Your move: Close, the picked findings are filed and the rest are noted as turned down.', '',
  ].join('\n');
}

module.exports = {
  FINDING_TAG, FINDING_STATUS, CARD_MARK, SECTION_HEAD, RECOMMENDED_MIN_TOTAL,
  findingMarker, hasFindingMarker, parseNumbers, parseAnswer, parseRecommendedLine, findingTotal,
  recommendedSet, findingFiles, planPicks, defang, findingTicketBody, picksSection, withPicks, picksRecorded,
  newestCard, readReply, replyBetween, lastPersonAt, isPerson, filedLines, rereadCard, closeCard, sectionOf, picksCounts, REREAD_MARK, CLOSE_MARK,
};
