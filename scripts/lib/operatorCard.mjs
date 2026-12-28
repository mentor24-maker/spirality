/**
 * The operator card — the fixed shape of every message a loop puts in front
 * of Dane on a ClickUp ticket. Adapted from StarCaster's operatorCard.js.
 *
 * Detail goes LEFT (the task description, which has room). The right-hand
 * comment column carries a short card with exactly three parts: Dane's own
 * words that caused the ticket, the problem and the fix in 50-100 plain
 * words, and the specific ask under a banner he can spot without reading.
 *
 * Authored as plain text with `@@SECTION` markers on their own lines:
 *
 *   @@ASKED
 *   build the to-do list
 *   @@WHEN
 *   2026-10-11 9:40am, in the planning session
 *   @@CONTEXT
 *   ...50-100 words...
 *   @@NEEDED
 *   ...the ask...
 *   @@EVIDENCE            (only when the ask costs money or cannot be undone)
 *   @@MEASURED 8:04pm
 *   ```
 *   the command and what it printed
 *   ```
 *
 * ClickUp DELETES `> ` blockquote lines from comments and descriptions — not
 * unformatted, gone, with a clean 200. So a card is refused if it carries one,
 * and Dane's words go in a fence, the one form ClickUp keeps verbatim.
 */

import sharedCard from '../../lib/operatorCard.js';
import busRelayPlan from '../../lib/busRelayPlan.js';
import mergeOnComment from '../../lib/mergeOnComment.js';
import cardCheck from '../../lib/cardCheck.js';
import { cardAsk } from '../../tracker/web/render-common.mjs';
import { answerControl, cardMove, reasonBlocks, replyAnswers, replyLetters, replyUnbuttoned, splitStrength } from '../../tracker/web/render-ticket.mjs';

// The one-line move ("Your move: Close — …") is the shared module's rule, read
// from there so the card `ask` posts and the card the page reads agree (SP-68).
export const { YOUR_MOVES, readYourMove, yourMoveProblems } = sharedCard;
// No Doppler write command on a card (DOCTRINE 4.1): the shared module's rule,
// read from there so `ask` refuses what the shared validateCard refuses.
export const { dopplerWriteProblems } = sharedCard;
// A card offering a merge as a lettered choice names the letter (SP-506).
export const { mergeChoiceProblems, readMergeChoice, mergeChoiceOutsideNeededProblems } = sharedCard;

export const MARKERS = ['ASKED', 'WHEN', 'CONTEXT', 'NEEDED', 'EVIDENCE'];
export const CONTEXT_MIN_WORDS = 50;
export const CONTEXT_MAX_WORDS = 100;

const BANNER_RULE = '#'.repeat(29);
const BANNER_LABEL = 'NEEDED FROM DANE: ';
export const BANNER_COLOR = '#CC0000';

/** Words the way a person counts them: a token has to carry a letter or digit. */
export function countWords(text) {
  return String(text || '').split(/\s+/).filter((tok) => /[\p{L}\p{N}]/u.test(tok)).length;
}

export function parseCard(text) {
  const lines = String(text || '').split(/\r?\n/);
  const sections = {};
  let current = null;
  const preamble = [];
  for (const line of lines) {
    const match = /^@@([A-Z]+)\s*$/.exec(line.trim());
    if (match) {
      const name = match[1];
      if (name === 'MEASURED') {
        throw new Error('@@MEASURED takes the time on the SAME line — "@@MEASURED 8:04pm" — and it belongs inside @@EVIDENCE.');
      }
      if (!MARKERS.includes(name)) {
        throw new Error(`"@@${name}" is not a card section. Use ${MARKERS.map((m) => `@@${m}`).join(', ')}.`);
      }
      if (sections[name] !== undefined) throw new Error(`@@${name} appears twice — each section may only be given once.`);
      sections[name] = [];
      current = name;
      continue;
    }
    if (current === null) preamble.push(line);
    else sections[current].push(line);
  }
  if (preamble.some((l) => l.trim())) {
    throw new Error('There is text before the first @@ section. Start the card with @@ASKED so nothing is dropped.');
  }
  const trim = (name) => (sections[name] || []).join('\n').trim();
  return { asked: trim('ASKED'), when: trim('WHEN'), context: trim('CONTEXT'), needed: trim('NEEDED'), evidence: trim('EVIDENCE') };
}

/** 1-based lines that start a markdown blockquote, outside fences. */
export function findBlockquoteLines(text) {
  const found = [];
  fenceLines(text).forEach(({ line, role }, i) => {
    if (role === 'prose' && /^\s*>/.test(line)) found.push(i + 1);
  });
  return found;
}

const GITHUB_FILE_LINK = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/(?:blob|tree)\/([^\s/)\]>"'`<]+)[^\s)\]>"'`<]*/g;

/**
 * GitHub file links, outside fences, that name a branch: every
 * `https://github.com/<owner>/<repo>/(blob|tree)/<ref>/...` whose `<ref>` is
 * neither a commit id (7 to 40 hex characters) nor `main`. The relay merges
 * with --delete-branch, so a branch link 404s the moment Dane merges (SP-178).
 */
export function findBranchLinks(text) {
  const found = [];
  for (const { line, role } of fenceLines(text)) {
    if (role !== 'prose') continue;
    for (const m of line.matchAll(GITHUB_FILE_LINK)) {
      const ref = m[1];
      if (ref === 'main' || /^[0-9a-f]{7,40}$/i.test(ref)) continue;
      found.push(m[0]);
    }
  }
  return found;
}

/** The refusal for a body holding branch links: each link, and what to use instead. */
export function branchLinkRefusal(links, nothing) {
  return [
    `The body links GitHub files by branch, and the branch is deleted when Dane merges, so these go dead (a 404). ${nothing}`,
    ...links.map((l) => `  ${l}`),
    'Link by commit instead: https://github.com/<owner>/<repo>/blob/<commit>/<path>, where <commit> is `git rev-parse HEAD` on the pushed branch;',
    'or `main` for a file already on main; or the pull request\'s files tab, https://github.com/<owner>/<repo>/pull/<n>/files.',
  ].join('\n');
}

/** The run block's first line, exactly as DOCTRINE 6.5 gives it. */
export const SQL_BLOCK_HEAD = '#################### RUN SQL IN SUPABASE ####################';
const SQL_BLOCK_FOOT = '#'.repeat(58);
// More than six #, so the page cannot read the row as a heading (DOCTRINE 6.5).
const SQL_BLOCK_ROW = /^#{7,}$/;
const GITHUB_SQL_LINK = /https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/(?:blob|tree|raw)\/([^\s/)\]>"'`<*]+)\/([^\s)\]>"'`<*]+\.sql)\b/gi;
const SQL_PATH = /(?:[\w.-]+\/)*[\w.-]+\.sql\b/gi;
const isCommitOrMain = (ref) => ref === 'main' || /^[0-9a-f]{7,40}$/i.test(ref);

/**
 * Every `.sql` file `text` names outside a fence, as the repository path it
 * names (a GitHub file link counts by the path after its ref), in the order
 * first named. A fenced mention is quoting, not a handoff, so it is left out.
 */
export function findSqlFiles(text) {
  const found = [];
  const add = (p) => { if (!found.includes(p)) found.push(p); };
  for (const { line, role } of fenceLines(text)) {
    if (role !== 'prose') continue;
    for (const m of line.matchAll(GITHUB_SQL_LINK)) add(m[2]);
    for (const m of line.replace(GITHUB_SQL_LINK, ' ').replace(/https?:\/\/\S+/g, ' ').matchAll(SQL_PATH)) add(m[0]);
  }
  return found;
}

/**
 * Every correct run block in `text` (DOCTRINE 6.5): the head line, a blank
 * line, a GitHub link to the file by commit or by `main` and nothing else, a
 * blank line, a row of `#`, all outside a fence. Each is `{ file, link, repo,
 * ref }`: the repository path, the link as written, `owner/name`, and the
 * commit or `main` it names. One parser, so the tracker's Database Setup list
 * (SP-824) reads blocks exactly as the card check does.
 */
export function sqlBlocks(text) {
  const lines = fenceLines(text);
  const found = [];
  const prose = (i) => (lines[i] && lines[i].role === 'prose' ? lines[i].line.trim() : null);
  for (let i = 0; i < lines.length; i += 1) {
    if (prose(i) !== SQL_BLOCK_HEAD) continue;
    if (prose(i + 1) !== '' || prose(i + 3) !== '' || !SQL_BLOCK_ROW.test(prose(i + 4) ?? '')) continue;
    const link = prose(i + 2) ?? '';
    const m = new RegExp(`^${GITHUB_SQL_LINK.source}$`, 'i').exec(link);
    if (m && isCommitOrMain(m[1])) found.push({ file: m[2], link, repo: /^https:\/\/github\.com\/([^/]+\/[^/]+)\//i.exec(link)?.[1] ?? null, ref: m[1] });
  }
  return found;
}

/** The repository paths that carry a correct run block in `text` (sqlBlocks). */
export function sqlBlockFiles(text) {
  return sqlBlocks(text).map((b) => b.file);
}

/**
 * The `.sql` files `text` names that have no run block of their own: a bare
 * path, a bold numbered list, a fenced block, a branch link or one block for
 * two files all leave a file here. A bare file name counts as covered by a
 * block for a path ending in it.
 */
export function sqlFilesWithoutBlock(text) {
  const covered = sqlBlockFiles(text);
  return findSqlFiles(text).filter((file) => !covered.some((c) => c === file || c.endsWith(`/${file}`)));
}

/** A repository path as it goes in an address: a space or bracket would end the link. */
export function urlPath(file) {
  return String(file).split('/')
    .map((part) => encodeURIComponent(part).replace(/[()'*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

/** The run block for one file, ready to paste, with `<commit>` for what cannot be known. */
export function sqlBlockFor(file, repo, commit = '<commit>') {
  const slug = repo && /^[^\s/]+\/[^\s/]+$/.test(repo) ? repo : '<owner>/<repo>';
  return [SQL_BLOCK_HEAD, '', `https://github.com/${slug}/blob/${commit}/${urlPath(file)}`, '', SQL_BLOCK_FOOT].join('\n');
}

/**
 * The database files among a pull request's files, as GitHub lists them
 * (`{ filename, status, changes }`): every `.sql` file added or changed. With
 * `sqlPaths` (the project's folders for SQL run by hand) only those inside one
 * count. A removed file, or one only renamed, has nothing new to run.
 */
export function databaseFiles(files, sqlPaths = []) {
  const folders = (sqlPaths || []).map((p) => `${p.replace(/^(\.?\/)+/, '').replace(/\/+$/, '')}/`);
  return (files || []).filter((f) => /\.sql$/i.test(f?.filename || '')
    && f.status !== 'removed' && !(f.status === 'renamed' && !f.changes)
    && (!folders.length || folders.some((dir) => f.filename.startsWith(dir))));
}

export const NO_SQL_DESCRIPTION = 'No description in the file';

/**
 * A database file's `-- FEATURE:` and `-- RUN AFTER` header lines as one plain
 * sentence. Another file is named without its folder or `.sql`, so the
 * sentence is never read as a second file handed over to run.
 */
export function sqlHeaderSentence(text) {
  const lines = String(text || '').split(/\r?\n/);
  const plain = (s) => s.replace(/(?:[\w.-]+\/)*([\w.-]+)\.sql\b/gi, '$1').trim().replace(/[\s.;,]+$/, '');
  const header = (re) => lines.map((l) => re.exec(l)?.[1]).filter(Boolean);
  const feature = plain(header(/^\s*--\s*FEATURE\s*:\s*(.+)$/i)[0] || '');
  const after = header(/^\s*--\s*RUN AFTER\b\s*:?\s*(.+)$/i)
    .map((l) => plain(l.split(/\s+(?:—|–|--)\s+|\s+\(/)[0])).filter(Boolean);
  const what = feature ? feature[0].toUpperCase() + feature.slice(1) : NO_SQL_DESCRIPTION;
  return `${what}${after.length ? `; run after ${after.join(' and ')}` : ''}.`;
}

/**
 * Which of `paths` have no run block in a card's `@@NEEDED`. Read as the card
 * will show it: the banner's label joins the first line, so a block that opens
 * `@@NEEDED` is broken on the page and does not count.
 */
export function sqlFilesMissingFromNeeded(paths, needed) {
  const covered = sqlBlockFiles(`${BANNER_LABEL}${needed || ''}`).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  return paths.filter((p) => !covered.includes(p));
}

/**
 * The refusal for a Ready to launch card whose pull request has database files
 * and no run block for them. `missing` is `[{ path, commit, sentence }]`.
 */
export function launchSqlRefusal(missing, nothing, repo) {
  const blocks = missing.map((m) => `${m.path.split('/').pop().replace(/\.sql$/i, '')}: ${m.sentence}\n\n\n${sqlBlockFor(m.path, repo, m.commit)}\n\n`).join('\n');
  return [
    `This pull request adds or changes a database file, and the card does not hand it to Dane to run (DOCTRINE 6.5). ${nothing}`,
    ...missing.map((m) => `  no block for: ${m.path}`),
    'Put this at the TOP of @@NEEDED, above the merge instructions, one block per file in the order they run:',
    '',
    'Run this before you test.',
    '',
    blocks,
  ].join('\n');
}

/** The refusal for a body handing over SQL files without their run blocks. */
export function sqlHandoffRefusal(files, nothing, repo) {
  const blocks = files.map((f) => `\n\n${sqlBlockFor(f, repo)}\n\n`).join('');
  return [
    `The body hands over SQL to run without the run block DOCTRINE 6.5 asks for, so there is no link to click. ${nothing}`,
    ...files.map((f) => `  no block for: ${f}`),
    'Put one block per file in the body, in the order they run, outside any fence, with two blank lines above and below each.',
    'Replace <commit> with `git rev-parse HEAD` on the pushed branch, or with `main` for a file already on main:',
    blocks,
    'Add one line outside each block saying what the file changes and whether it touches anything that exists.',
  ].join('\n');
}

/**
 * A backtick fence that `text` cannot close: one longer than its longest
 * backtick run, and never shorter than three. Dane's words may carry their
 * own ``` lines; a plain ``` round them would end at his first one.
 */
export function fenceFor(text) {
  const longest = Math.max(0, ...(String(text || '').match(/`+/g) || []).map((r) => r.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** Words in an ask that mean it spends money or cannot be undone. */
const COSTLY = /\b(spend|spending|buy|pay|paying|purchase|subscribe|subscription|upgrade|plan change|rotate|rotation|delete|deletes|deleting|drop|drops|cannot be undone|irreversible|wipe|wipes)\b/i;

export function costlyTriggers(needed) {
  const found = new Set();
  const re = new RegExp(COSTLY.source, 'gi');
  let m;
  while ((m = re.exec(String(needed || ''))) !== null) found.add(m[1].toLowerCase());
  return [...found];
}

const CLOCK = /^((?:\d{4}-\d{2}-\d{2}\s+|\d{1,2}\/\d{1,2}\s+)?\d{1,2}:\d{2}\s*(?:am|pm))$/i;
const MEASURED_LINE = /^[ \t]*@@MEASURED\b[ \t]*(.*?)[ \t]*$/i;

const FENCE_MARK = /^\s*(`{3,}|~{3,})/;

/**
 * Every line of `text` with its place in the fences: 'open', 'close', 'body'
 * (inside a fence) or 'prose'. The ONE scanner the card check and the card
 * builders share, so they cannot disagree on where a fence ends. A fence opens
 * on ``` or ~~~ and closes only on the same character, at least as long,
 * with nothing after it: a ``` inside a ```` block is literal text. The
 * tracker page's renderer (tracker/web/render.mjs) follows the same rule.
 */
export function fenceLines(text) {
  let fence = null;
  return String(text || '').split('\n').map((line) => {
    const mark = FENCE_MARK.exec(line);
    if (fence === null) {
      if (!mark) return { line, role: 'prose' };
      fence = mark[1];
      return { line, role: 'open' };
    }
    if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !line.trim().slice(mark[1].length).trim()) {
      fence = null;
      return { line, role: 'close' };
    }
    return { line, role: 'body' };
  });
}

export function splitFences(text) {
  const prose = [];
  const blocks = [];
  let open = null;
  for (const { line, role } of fenceLines(text)) {
    if (role === 'open') open = [];
    else if (role === 'close') { blocks.push(open); open = null; } else if (role === 'body') open.push(line);
    else prose.push(line);
  }
  if (open !== null && open.length) blocks.push(open);
  return { prose: prose.join('\n'), blocks };
}

export function evidenceTimestamp(text) {
  const { prose } = splitFences(text);
  const declared = prose.split('\n').map((l) => MEASURED_LINE.exec(l)).filter(Boolean).map((m) => m[1].trim());
  if (declared.length !== 1) return null;
  const m = CLOCK.exec(declared[0]);
  return m ? m[1] : null;
}

function evidenceProblems(card) {
  const problems = [];
  const triggers = costlyTriggers(card.needed);
  const evidence = String(card.evidence || '').trim();
  if (!triggers.length && !evidence) return problems;
  if (triggers.length && !evidence) {
    problems.push(
      `@@EVIDENCE is missing, and this ask is a costly one (${triggers.join(', ')}). An ask that spends money\n` +
      '  or cannot be undone has to carry the check that proves it: the command in runnable form, its ACTUAL\n' +
      '  output in a ``` fence, and when you ran it on a line of its own ("@@MEASURED 8:04pm").',
    );
    return problems;
  }
  const { blocks } = splitFences(evidence);
  const filled = blocks.filter((lines) => lines.some((l) => l.trim()));
  const pasted = filled.reduce((n, lines) => n + lines.filter((l) => l.trim()).length, 0);
  if (!filled.length) problems.push('@@EVIDENCE has no fenced block. Put the command and its output inside ``` fences.');
  else if (pasted < 2) problems.push('@@EVIDENCE shows a command with no output under it. Paste what it actually printed.');
  if (!evidenceTimestamp(evidence)) {
    problems.push('@@EVIDENCE needs exactly one "@@MEASURED 8:04pm" line in its prose (outside the fence), in Mountain time, dated if not today.');
  }
  return problems;
}

export const CHOICE_HEADLINE_MAX_WORDS = 10;
export const CHOICE_DESCRIPTION_MAX_WORDS = 50;

/**
 * The lettered (`A) …`) or numbered (`1) …`, `1. …`) choice lines of a card's
 * `@@NEEDED`, outside fences, as `[{ label, text }]`. Only a run in order
 * counts (A, B, C… or 1, 2, 3…), of at least two; a numbered run only when the
 * `Your move:` line names two of its numbers, so a numbered checking list is
 * never taken for a choice. Choices written inline in a sentence are not read.
 */
export function choiceLines(needed) {
  const prose = fenceLines(needed).filter(({ role }) => role === 'prose').map(({ line }) => line.trim());
  const lettered = [];
  const numbered = [];
  let move = '';
  for (const line of prose) {
    if (/^Your move:/i.test(line)) { move = line; continue; }
    const l = /^([A-Z])\)\s+(.*)$/.exec(line);
    if (l) {
      if (l[1] === String.fromCharCode(65 + lettered.length)) lettered.push({ label: l[1], text: l[2] });
      else if (l[1] === 'A') lettered.splice(0, lettered.length, { label: 'A', text: l[2] });
      continue;
    }
    const n = /^(\d+)[.)]\s+(.*)$/.exec(line);
    if (n) {
      if (Number(n[1]) === numbered.length + 1) numbered.push({ label: n[1], text: n[2] });
      else if (n[1] === '1') numbered.splice(0, numbered.length, { label: '1', text: n[2] });
    }
  }
  if (lettered.length > 1) return lettered;
  const named = new Set(move.match(/\d+/g) ?? []);
  return numbered.length > 1 && numbered.filter((o) => named.has(o.label)).length > 1 ? numbered : [];
}

/**
 * Problems with the written form of the choices in `@@NEEDED` (SP-588):
 * `A) **Headline under 10 words.** Fuller description, under 50 words.` A card
 * with no choices has none.
 */
export function choiceFormProblems(needed) {
  const problems = [];
  for (const { label, text } of choiceLines(needed)) {
    const form = `Write option ${label} as: ${label}) **Headline under ${CHOICE_HEADLINE_MAX_WORDS} words.** Fuller description, under ${CHOICE_DESCRIPTION_MAX_WORDS} words.`;
    const m = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text);
    if (!m) { problems.push(`@@NEEDED option ${label} has no bold headline. ${form}`); continue; }
    const headline = countWords(m[1]);
    const description = countWords(m[2]);
    if (headline >= CHOICE_HEADLINE_MAX_WORDS) problems.push(`@@NEEDED option ${label}'s headline is ${headline} words; it must be under ${CHOICE_HEADLINE_MAX_WORDS}. ${form}`);
    if (description >= CHOICE_DESCRIPTION_MAX_WORDS) problems.push(`@@NEEDED option ${label}'s description is ${description} words; it must be under ${CHOICE_DESCRIPTION_MAX_WORDS}. ${form}`);
  }
  return problems;
}

/** The sanctioned way to ask something no button can answer: the ticket page opens a chat for it. */
const CHAT_MOVE = /^\**\s*Your move:\s*\**\s*Reply in VS Code\b/i;
/** A second question on the move line: `"A" or "B", and whether …`, `(and when)`. */
const SECOND_QUESTION = /\band\s+(?:(?:say|tell me)\b|whether\b|when\s*\)|["\u201c][^"\u201d]+["\u201d]\s*,?\s*or\b)/i;

const READY_REPLY_REFUSED = 'In Ready to launch nothing acts on a reply except Merge, Close or a "Merge choice:" letter, so a Reply card there would be a button that does nothing. Use `Your move: Merge` or `Your move: Close`, or ask in Needs your input.';

/**
 * A Reply card must give Dane an answer to CLICK (SP-626). The card is
 * rendered and put through the ticket page's own rule, answerControl, so the
 * door and the page cannot disagree: whatever the page would draw no button
 * for is refused here, however it is worded. Measured 2026-12-17: 89 of the
 * 118 cards since Dec 1 that asked for anything but merge, close or go had
 * no button, each one a wording the page had not been taught.
 */
export function answerProblems(card, status = 'needs your input') {
  if (readYourMove(card.needed) !== 'Reply') return [];
  const move = String(card.needed).split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
  const real = String(status || 'needs your input').trim().toLowerCase();
  if (CHAT_MOVE.test(move)) {
    // Nothing acts on a reply in Ready to launch, so a chat there ends with no way to hand the answer back.
    return real === 'ready to launch' ? [READY_REPLY_REFUSED] : [];
  }
  const body = renderCard(card);
  if (cardMove(body) !== 'Reply') {
    return ['The ticket page cannot read "Your move" off this card as posted, so it would draw no button. Remove any line of # marks from @@NEEDED; the card draws its own.'];
  }
  if (SECOND_QUESTION.test(move)) {
    return [`"${move}" asks two things, and one click answers one. Ask one question, or make each combination its own lettered option.`];
  }
  const loose = replyUnbuttoned(move);
  if (loose) {
    return [`"${move}" quotes "${loose}", which would get no button. Quote only the answers he can click, and say what to look for without quotes, or after "see" (once you see "Connected").`];
  }
  const named = replyAnswers(move), letters = replyLetters(move);
  if (named.length && letters.length && !named.every((a) => letters.includes(a))) {
    return [`"${move}" names both quoted words and letters, and the page draws only one kind, so some answer would have no button. Name letters only, or one quoted word only.`];
  }
  const control = answerControl({ status: real, goPhrase: busRelayPlan.GO_PHRASE, comments: [{ body }] });
  if (control?.kind === 'words') {
    // A merge or close word in quotes would post with none of the "are you sure" questions the real buttons ask.
    const risky = control.options.find((o) => mergeOnComment.isMergeCommand(o.letter) || busRelayPlan.isCloseCommand(o.letter));
    if (risky) return [`"${risky.letter}" is a merge or close word. Posting it would act with no "are you sure" question. Use \`Your move: Merge\` or \`Your move: Close\` instead, which draw the buttons that ask first.`];
  }
  if (real === 'ready to launch') {
    // The relay's hand-back skips Ready to launch (HANDBACK_WATCH), so only a merge choice's letter is acted on there.
    if (control?.kind === 'pick' && readMergeChoice(card.needed)) return [];
    return [READY_REPLY_REFUSED];
  }
  if (control && control.kind !== 'other') return [];
  return [
    'This card gives Dane no answer to click; he does not type replies (SP-626). Do one of these:\n' +
    '  - one thing to report: name it in quotes, `Your move: Reply "restarted" once the command has run.`\n' +
    '    First ask whether you can check it yourself; if you can, do not ask him.\n' +
    '  - a choice: `A) **Headline.** Description` lines, your best guesses included, then `Your move: Reply A or B.`\n' +
    '  - a question only a conversation can settle: `Your move: Reply in VS Code \u2014 a short reason.`',
  ];
}

const RECOMMENDATION_FORM = 'Write it like this, the digit ending the option you back (\u2464 clear winner, \u2460 close to a coin flip):\n'
  + '  A) **Keep it on the Mini.** It stays where it runs today; nothing to set up. (Recommended) \u2463\n'
  + '  B) **Move it to a hosted server.** It costs money each month.\n'
  + '\n'
  + '  Reason for Recommendation: 20 to 50 words on why.\n'
  + '\n'
  + '  Trade-offs: what each option gains and loses against the others.\n'
  + '\n'
  + '  Your move: Reply A or B.';

/**
 * A card that offers choices recommends one (SP-742; Dane's rule of
 * 2026-12-22): exactly one option carries a strength digit, and the card says
 * why and what each option costs. The card is rendered and read with the ticket
 * page's own functions, so what passes here is what the page draws. A card the
 * page draws no choices for has no problems.
 */
export function recommendationProblems(card, status = 'needs your input') {
  const body = renderCard(card);
  const real = String(status || 'needs your input').trim().toLowerCase();
  const control = answerControl({ status: real, goPhrase: busRelayPlan.GO_PHRASE, comments: [{ body }] });
  if (control?.kind !== 'pick') return [];
  const missing = [];
  const backed = control.options.filter((o) => splitStrength(o.words).strength !== null);
  if (!backed.length) missing.push('no option carries a strength digit (\u2460 to \u2464)');
  if (backed.length > 1) missing.push(`options ${backed.map((o) => o.letter).join(' and ')} each carry a strength digit, and only one can be recommended`);
  const said = new Set(reasonBlocks(cardAsk(body)).blocks.filter((b) => b.lines.some((l) => l.trim())).map((b) => b.label));
  for (const label of ['Reason for Recommendation', 'Trade-offs']) {
    if (!said.has(label)) missing.push(`there is no "${label}:" paragraph, starting its own line`);
  }
  return missing.length ? [`@@NEEDED offers choices without a full recommendation: ${missing.join('; ')}. ${RECOMMENDATION_FORM}`] : [];
}

/**
 * The card's "Check:" line (SP-627): what is allowed, and what a card that links
 * the Doppler dashboard must carry. A card that names a check is a plain
 * report-back ask a machine can settle; it never carries a decision, a merge or
 * money, so each of those is refused with the check on it. Whether the check
 * already passes, or can be read, is `ask`'s own step (it needs Doppler).
 */
export function checkLineProblems(card) {
  const problems = [];
  const check = cardCheck.readCheck(card.needed);
  const links = cardCheck.linksDopplerDashboard(card.context, card.needed, card.evidence);
  if (!check.found) {
    if (links) problems.push('The card links the Doppler dashboard, so it asks him to save a key, and a machine can see when it is saved. Add a "Check: secret NAME[, NAME]" line above "Your move:" (the ticket then moves on by itself), or "Check: none <short reason>" when no check applies (a key being replaced, whose name is there already).');
    return problems;
  }
  if (check.kind === 'error') { problems.push(`The card's check line is not usable: ${check.why}.`); return problems; }
  if (check.kind !== 'secret' && check.kind !== 'project') return problems;
  const why = (what) => `A "Check:" line is never allowed on a card with ${what}: a check moves a ticket without his word, and those stay his click. Drop the line.`;
  if (choiceLines(card.needed).length) problems.push(why('lettered or numbered choices'));
  if (readMergeChoice(card.needed)) problems.push(why('a "Merge choice:" line'));
  const move = readYourMove(card.needed);
  if (move && move !== 'Reply') problems.push(why(`a "Your move: ${move}"`));
  const last = String(card.needed).split('\n').map((l) => l.trim()).filter(Boolean).at(-1) || '';
  if (replyAnswers(last).length + replyLetters(last).length > 1) problems.push(why('more than one answer on its "Your move:" line'));
  if (costlyTriggers(card.needed).length || String(card.evidence || '').trim()) problems.push(why('money or something that cannot be undone (@@EVIDENCE)'));
  return problems;
}

/** Every problem with a card, as plain sentences. Empty when the card is good. */
export function validateCard(card, status) {
  const problems = [];
  const words = countWords(card.context);
  if (!card.asked) {
    problems.push("@@ASKED is empty. It must carry Dane's own words that caused this ticket, verbatim. If there is no instruction, say so and name the standing decision it descends from — never invent a quote.");
  }
  if (!card.context) problems.push('@@CONTEXT is empty. It must explain the problem and the fix in plain English.');
  else if (words < CONTEXT_MIN_WORDS) problems.push(`@@CONTEXT is ${words} words; the floor is ${CONTEXT_MIN_WORDS}. Under that it stops carrying enough to act on.`);
  else if (words > CONTEXT_MAX_WORDS) problems.push(`@@CONTEXT is ${words} words; the ceiling is ${CONTEXT_MAX_WORDS}. The long version belongs in the description (use describe).`);
  if (!card.needed) problems.push('@@NEEDED is empty. State the specific ask. "Nothing right now" is a fine answer, but write it down.');
  problems.push(...yourMoveProblems(card.needed));
  problems.push(...choiceFormProblems(card.needed));
  problems.push(...answerProblems(card, status));
  if (card.needed) problems.push(...recommendationProblems(card, status));
  problems.push(...mergeChoiceProblems(card.needed));
  problems.push(...mergeChoiceOutsideNeededProblems(card));
  problems.push(...dopplerWriteProblems(card));
  problems.push(...evidenceProblems(card));
  problems.push(...checkLineProblems(card));
  // @@ASKED is exempt: the card puts his words in a fence of its own, where a
  // "> " line of his is literal text and survives.
  for (const name of ['context', 'needed', 'evidence']) {
    const offending = findBlockquoteLines(card[name]);
    if (offending.length) {
      problems.push(`@@${name.toUpperCase()} uses a "> " blockquote (line ${offending.join(', ')}). ClickUp DELETES those lines. Use plain text, **bold** or a fenced block.`);
    }
  }
  return problems;
}

function bannerLines(needed) {
  const askLines = String(needed || '').trim().split('\n');
  return [BANNER_RULE, `${BANNER_LABEL}${askLines[0]}`, ...askLines.slice(1), BANNER_RULE];
}

function evidenceBody(text) {
  return fenceLines(text)
    .filter(({ line, role }) => role !== 'prose' || !MEASURED_LINE.test(line))
    .map(({ line }) => line).join('\n').trim();
}

/** The card as blocks — the one description both renderers read. Banner LAST. */
export function cardBlocks(card) {
  const blocks = [
    { kind: 'heading', text: "DANE'S WORDS — the instruction behind this ticket" },
    { kind: 'fence', text: card.asked },
  ];
  if (card.when) blocks.push({ kind: 'note', text: `(${card.when})` });
  blocks.push({ kind: 'heading', text: "WHAT'S GOING ON" }, { kind: 'prose', text: card.context });
  if (card.evidence) {
    const when = evidenceTimestamp(card.evidence);
    blocks.push(
      { kind: 'heading', text: `THE CHECK BEHIND THIS ASK${when ? ` — measured at ${when}` : ''}` },
      { kind: 'prose', text: evidenceBody(card.evidence) },
    );
  }
  blocks.push({ kind: 'banner', lines: bannerLines(card.needed) });
  return blocks;
}

function inlineRuns(text) {
  const runs = [];
  const pattern = /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
  let last = 0;
  let m;
  while ((m = pattern.exec(text)) !== null) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index) });
    if (m[1] !== undefined) runs.push({ text: m[1], attributes: { bold: true } });
    else runs.push({ text: m[2], attributes: { code: true } });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

function proseRuns(text) {
  const runs = [];
  const { blocks: fences } = splitFences(text);
  let fenceIndex = 0;
  let open = false;
  let paragraph = [];
  const flush = () => {
    if (!paragraph.length) return;
    runs.push(...inlineRuns(paragraph.join('\n') + '\n'));
    paragraph = [];
  };
  for (const { line, role } of fenceLines(text)) {
    if (role === 'open') { flush(); open = true; } else if (role === 'close') {
      open = false;
      runs.push({ text: `${(fences[fenceIndex++] || []).join('\n')}\n`, attributes: { 'code-block': 'plain' } });
    } else if (role === 'prose') paragraph.push(line);
  }
  if (open) runs.push({ text: `${(fences[fenceIndex] || []).join('\n')}\n`, attributes: { 'code-block': 'plain' } });
  flush();
  return runs;
}

/** ClickUp's structured comment body: the banner is bold and red. */
export function renderCardComment(card) {
  const runs = [];
  for (const block of cardBlocks(card)) {
    switch (block.kind) {
      case 'heading': runs.push({ text: block.text, attributes: { bold: true } }, { text: '\n\n' }); break;
      case 'note': runs.push({ text: block.text, attributes: { italic: true } }, { text: '\n\n' }); break;
      case 'fence': runs.push({ text: `${block.text}\n`, attributes: { 'code-block': 'plain' } }, { text: '\n' }); break;
      case 'prose': runs.push(...proseRuns(block.text), { text: '\n' }); break;
      case 'banner':
        for (const line of block.lines) runs.push({ text: line, attributes: { bold: true, color: BANNER_COLOR } }, { text: '\n' });
        break;
      default: throw new Error(`unknown card block "${block.kind}"`);
    }
  }
  return runs;
}

/** The same card as markdown text — for the transcript and the read-back check. */
export function renderCard(card) {
  const parts = [];
  for (const block of cardBlocks(card)) {
    switch (block.kind) {
      case 'heading': parts.push(`**${block.text}**`, ''); break;
      case 'note': parts.push(`*${block.text}*`, ''); break;
      case 'fence': { const fence = fenceFor(block.text); parts.push(fence, block.text, fence, ''); break; }
      case 'prose': parts.push(block.text, ''); break;
      case 'banner': parts.push(...block.lines); break;
      default: throw new Error(`unknown card block "${block.kind}"`);
    }
  }
  return parts.join('\n');
}

/** Did Dane's words survive the trip? A problem sentence, or null. */
export function cardSurvived(card, savedText) {
  const flatten = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const asked = flatten(card.asked);
  if (!asked) return null;
  if (flatten(savedText).includes(asked)) return null;
  return "The card posted, but Dane's own words did NOT survive it. ClickUp read back a comment that does not contain @@ASKED. Fix the formatting and post it again.";
}

/** Parse + validate + render. Throws with every problem listed. */
export function buildCard(text, status) {
  const card = parseCard(text);
  const problems = validateCard(card, status);
  if (problems.length) {
    throw new Error(`The card is not in the required shape:\n\n- ${problems.join('\n- ')}\n\nNothing was posted and no status was moved.`);
  }
  return { card, rendered: renderCard(card), comment: renderCardComment(card) };
}
