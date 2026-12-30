#!/usr/bin/env node
/**
 * `npm run audit:picks` — file the findings Dane picks from an audit report
 * (SP-855), run by the relay on every pass.
 *
 *   npm run audit:picks                 act on any answered audit report
 *   npm run audit:picks -- --dry-run    say what would be filed, write nothing
 *
 * `npm run audit` (scripts/audit.mjs) ends with a report ticket and a card:
 * file the recommended findings, file all, or file none. Dane answers once;
 * the relay's hand-back moves the report back to `Queued`. This step finds a
 * report ticket that is
 *
 *   - tagged `audit-report`, carrying the `Filed by: npm run audit` line,
 *     with a finished report holding at least one finding,
 *   - in `Queued`, with a person's reply newer than the report's card,
 *
 * reads the reply without AI (lib/auditPicks.js), and then:
 *
 *   1. files one ticket per picked finding in `Requested`, tagged `audit`,
 *      started by `agent`, holding the finding's whole section and a link to
 *      the report (two picks naming one file are chained with `Waits on:`);
 *   2. adds the links and a `Turned down: <title>` line per finding not
 *      picked to the report's description, read back;
 *   3. hands the report to him with a card whose move is Close.
 *
 * A reply it cannot read files nothing and asks once more. A rerun, or a
 * rerun after a pass that stopped halfway, files nothing twice: each filed
 * ticket carries `Audit finding: <report> #<number>`, and the step looks for
 * it before filing. A report filed by hand (no `Filed by` line) is left alone.
 *
 * Security details stay in the tracker: this step's log lines name ticket ids
 * and finding numbers, never a finding's text, and a failure note on the
 * report says what failed, never what a finding says.
 *
 * EXIT CODES. 0 the step ran (or nothing was waiting, or a dry run). 1 a read
 * or write failed: the line says `FAILED`, the report ticket says so too, and
 * the next relay pass tries again. 2 asked wrongly.
 *
 * Run by scripts/lib/relay_audit_picks.sh; a failure there raises the
 * existing failed-job alarm and never changes the relay's own result.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runDoor as realDoor } from './lib/watchdogDoorCalls.mjs';
import { loadProjectConfig, namedProjectFolder } from '../lib/projectConfig.mjs';

const require = createRequire(import.meta.url);
const A = require('../lib/auditReport.js');
const P = require('../lib/auditPicks.js');

/** A report ticket's name (the command's step 9). */
const REPORT_NAME_RE = /^Read the .+ audit report for .+$/;
const { CLOSE_MARK, REREAD_MARK } = P;

/** After two cards of one kind sat unmoved, a third is tried once this long after the newest. */
const CARD_RETRY_MS = 60 * 60 * 1000;

const reason = (r) => `exit ${r && r.status != null ? r.status : '?'}`;

/** The description part of `get`'s output: everything after the header's `---` line. */
function descriptionOf(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const at = t.indexOf('\n---\n');
  return at < 0 ? '' : t.slice(at + 5).replace(/\s+$/, '');
}

const header = (text, key) => (new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(String(text || '')) || [])[1]?.trim() || '';

/** Run one pass. Everything outside the process comes in through `deps`. */
export function run({ dryRun = false, door = realDoor, trackerUrl, say = console.log, complain = console.error, now = () => Date.now() }) {
  const failures = [];
  const link = (id) => `${trackerUrl}/t/${id}`;
  const parseJson = (r) => { try { return r.status === 0 ? JSON.parse(String(r.stdout || '').trim() || 'null') : null; } catch { return null; } };

  // 1. The queued tickets that look like a report, by name (one cheap read).
  const queued = door(['queue', '--status', 'Queued']);
  if (queued.status !== 0) { complain(`audit-picks FAILED: the queue could not be read (${reason(queued)}). Nothing was done.`); return { code: 1, failures: ['queue'] }; }
  const names = String(queued.stdout || '').split('\n').map((l) => l.split('\t')).filter((f) => f.length >= 5 && /^[A-Za-z]+-\d+$/.test(f[0]) && REPORT_NAME_RE.test(f.slice(4).join('\t').trim()));
  if (!names.length) { say('audit-picks: no queued audit report to look at.'); return { code: 0, failures }; }

  let all = null;
  for (const [id] of names) {
    const got = door(['get', '--task', id]);
    if (got.status !== 0) { complain(`audit-picks FAILED: ${id} could not be read (${reason(got)}).`); failures.push(id); continue; }
    if (!/^tags:.*\baudit-report\b/m.test(got.stdout)) continue;
    const text = descriptionOf(got.stdout);
    const lines = text.split('\n').map((l) => l.trim());
    if (!lines.includes(A.FILED_BY_LINE)) { say(`audit-picks: ${id} was not filed by npm run audit; left alone.`); continue; }
    if (A.isUnfinished(text)) { say(`audit-picks: ${id}: its audit has not finished (or failed); nothing to file.`); continue; }
    const level = (/^Scope:.*?\blevel (\w+);/.exec(text.split('\n')[0]) || [])[1] || '';
    const checked = A.checkReport(text, level);
    const blocks = A.findingBlocks(text);
    if (!blocks.length) { say(`audit-picks: ${id}: the report holds no findings; nothing to file.`); continue; }
    const project = (/;\s*project ([^;]+);/.exec(text.split('\n')[0]) || [])[1] || 'the project';

    const read = door(['comments', '--task', id, '--json']);
    const comments = parseJson(read);
    if (!Array.isArray(comments)) { complain(`audit-picks FAILED: the comments on ${id} could not be read (${reason(read)}).`); failures.push(id); continue; }
    const { card, answer } = P.readReply(comments);
    if (!card) { say(`audit-picks: ${id} has no findings card yet; left alone.`); continue; }

    // The failure note is written once per reply: an identical one anywhere after his answer (or the card, before one) is enough.
    const since = P.lastPersonAt(comments) || Date.parse(card.at) || 0;
    const fail = (what) => {
      failures.push(`${id}: ${what}`);
      complain(`audit-picks FAILED: ${id}: ${what}`);
      if (dryRun) return;
      const note = `Audit picks FAILED: ${what}. Nothing further was changed this pass; the next relay pass tries again.`;
      if (comments.some((c) => c.author?.kind === 'machine' && String(c.text).trim() === note && (Date.parse(c.at) || 0) >= since)) return;
      const c = door(['comment', '--task', id, '--body-file', '-'], { input: note });
      if (c.status !== 0) complain(`audit-picks: the failure note on ${id} did not land (${reason(c)}).`);
    };

    // A reply he wrote while this pass ran is read again before every write that would bury it; the next pass acts on it.
    const stale = () => {
      const again = door(['comments', '--task', id, '--json']);
      const now = parseJson(again);
      if (!Array.isArray(now)) { fail(`the comments could not be read again before acting (${reason(again)})`); return true; }
      const newest = P.readReply(now).answer;
      if ((newest ? newest.id : null) === (answer ? answer.id : null)) return false;
      say(`audit-picks: ${id}: a newer reply (comment ${newest ? newest.id : '?'}) arrived while this pass ran; left for the next pass.`);
      return true;
    };
    // Cards of one kind posted after a time (his newest comment of any kind). Two unmoved cards stop more for an hour,
    // then one more is tried, so a tracker that works again finishes the move instead of waiting for ever.
    const cardsOf = (mark, at) => comments.filter((c) => c.author?.kind === 'machine' && String(c.text).includes(mark) && (Date.parse(c.at) || 0) > at);
    const tooMany = (mark, at) => {
      const posted = cardsOf(mark, at);
      return posted.length >= 2 && now() - Math.max(...posted.map((c) => Date.parse(c.at) || 0)) < CARD_RETRY_MS;
    };
    // After a card lands, a reply written in the gap before it is older than the card, so nothing would read it: say so.
    const lateReply = () => {
      const again = parseJson(door(['comments', '--task', id, '--json']));
      const newest = Array.isArray(again) ? P.readReply(again).answer : null;
      if (!newest || (answer && newest.id === answer.id)) return;
      say(`audit-picks: ${id}: a reply (comment ${newest.id}) was written while this pass ran and was not acted on; said on the report.`);
      door(['comment', '--task', id, '--body-file', '-'], { input: `A reply written while the picks were being filed (comment ${newest.id}) came after they were read, so it was not acted on. Reply to the card above again, and the step reads the newest reply.` });
    };
    const handBack = (cardText, what, mark) => {
      if (dryRun) { say(`audit-picks: ${id}: would finish handing it back (${what}).`); return; }
      if (tooMany(mark, P.lastPersonAt(comments))) { fail(`the ${what} is already posted twice and the ticket still did not move, so no more are posted for an hour`); return; }
      if (stale()) return;
      const asked = door(['ask', '--task', id, '--status', 'Needs your input', '--after-his-answer', '--body-file', '-'], { input: cardText });
      if (asked.status !== 0) fail(`the ${what} was refused or failed (${reason(asked)})`);
      else { say(`audit-picks: ${id}: finished handing it back (${what}).`); lateReply(); }
    };
    const earlierPicks = P.picksCounts(text);
    const closeCardNow = (counts) => P.closeCard({ level, project, link: link(id), filed: counts.filed, turnedDown: counts.turnedDown });
    const closeAfter = (at) => [...comments].reverse().find((c) => c.author?.kind === 'machine' && String(c.text).includes(CLOSE_MARK) && Date.parse(c.at) > at);

    if (!answer) {
      // The ticket is in Queued with no reply after the newest card. An ask-again card that
      // landed while its status move failed is finished here; the audit's own card is waited on.
      if (card.text.includes(REREAD_MARK)) {
        const rec = P.recommendedSet(text);
        const before = P.replyBetween(comments, 0, Date.parse(card.at) || 0);
        const why = before ? P.parseAnswer(before.text, { count: blocks.length, recommended: rec }) : null;
        if (why && !why.ok) { handBack(P.rereadCard({ level, project, findings: blocks.length, link: link(id), why: why.why, earlier: !!earlierPicks, hasRecommended: rec !== null }), 'ask-again card', REREAD_MARK); continue; }
      }
      say(`audit-picks: ${id} is in Queued but no reply to its card has been written; left alone.`);
      continue;
    }
    if (earlierPicks && closeAfter(Date.parse(answer.at))) {
      // The picks are filed and the Close card is posted, yet the ticket is still in Queued: the move failed.
      handBack(closeCardNow(earlierPicks), 'Close card', CLOSE_MARK);
      continue;
    }
    if (!checked.ok) {
      fail(`its report no longer passes the report check (${checked.problems.length} problem${checked.problems.length === 1 ? '' : 's'}), so his reply was not acted on`);
      continue;
    }

    // 2. His reply.
    const recommended = P.recommendedSet(text);
    const parsed = P.parseAnswer(answer.text, { count: blocks.length, recommended });
    if (!parsed.ok) {
      say(`audit-picks: ${id}: his reply (comment ${answer.id}) could not be read: ${parsed.why}. ${dryRun ? 'Would ask once more.' : 'Asking once more.'}`);
      if (dryRun) continue;
      if (tooMany(REREAD_MARK, P.lastPersonAt(comments))) { fail('the ask-again card is already posted twice and the ticket still did not move, so no more are posted for an hour'); continue; }
      if (stale()) continue;
      const asked = door(['ask', '--task', id, '--status', 'Needs your input', '--after-his-answer', '--body-file', '-'], { input: P.rereadCard({ level, project, findings: blocks.length, link: link(id), why: parsed.why, earlier: !!earlierPicks, hasRecommended: recommended !== null }) });
      if (asked.status !== 0) fail(`the card asking again was refused or failed (${reason(asked)})`);
      else { say(`audit-picks: ${id}: asked once more.`); lateReply(); }
      continue;
    }
    const plan = P.planPicks({ blocks, picked: parsed.numbers });
    // (planned again below, once the findings an earlier pass filed are known, so a new pick waits on them too)
    say(`audit-picks: ${id}: answer ${parsed.choice}; ${plan.file.length} to file (findings ${plan.file.map((f) => f.number).join(', ') || 'none'}), ${plan.turnedDown.length} turned down.`);
    if (dryRun) { say(`audit-picks: ${id}: dry run, nothing written.`); continue; }

    // 3. Findings already filed from this report (an earlier pass may have stopped halfway).
    const filed = new Map();
    {
      if (!all) {
        const listed = door(['tickets', '--json', '--include-closed']);
        all = parseJson(listed);
        if (!Array.isArray(all)) { all = null; fail(`the tracker's tickets could not be read (${reason(listed)}); nothing was filed`); continue; }
      }
      const made = Date.parse((all.find((t) => t.id === id) || {}).created) || 0;
      let unreadable = null;
      for (const t of all.filter((x) => (x.tags || []).includes(P.FINDING_TAG) && (Date.parse(x.created) || 0) >= made && x.id !== id)) {
        const g = door(['get', '--task', t.id]);
        if (g.status !== 0) { unreadable = t.id; break; }
        for (const b of blocks) if (P.hasFindingMarker(g.stdout, id, b.number)) filed.set(b.number, t.id);
      }
      if (unreadable) { fail(`ticket ${unreadable} could not be read, so it is not known whether a finding was filed; nothing was filed`); continue; }
      // Trust the Filed lines already on the report too: a ticket moved to another project or stripped of its tag is still filed.
      const seen = new Set(filed.values());
      for (const line of P.filedLines(text)) {
        if (seen.has(line.id)) continue;
        const g = door(['get', '--task', line.id]);
        if (g.status !== 0) { unreadable = line.id; break; }
        const byMarker = blocks.find((b) => P.hasFindingMarker(g.stdout, id, b.number));
        const byTitle = blocks.filter((b) => b.title.replace(/\s+/g, ' ').trim() === line.title);
        const hit = byMarker || (byTitle.length === 1 ? byTitle[0] : null);
        if (hit && !filed.has(hit.number)) filed.set(hit.number, line.id);
      }
      if (unreadable) { fail(`ticket ${unreadable}, noted as filed on the report, could not be read; nothing was filed`); continue; }
    }
    if (stale()) continue;

    // 4. File the rest, in order, each read back. A finding an earlier reply filed is a file-mate too.
    const planned = P.planPicks({ blocks, picked: parsed.numbers, filedNumbers: [...filed.keys()] });
    let stopped = false;
    for (const f of planned.file) {
      let tid = filed.get(f.number);
      if (!tid) {
        const block = blocks.find((b) => b.number === f.number);
        const body = P.findingTicketBody({ reportId: id, reportLink: link(id), block, waitsOnIds: f.waitsOn.map((n) => filed.get(n)).filter(Boolean) });
        const made = door(['task', '--name', f.title, '--body-file', '-', '--status', P.FINDING_STATUS, '--tags', P.FINDING_TAG, '--started-by', 'agent'], { input: body });
        tid = /Created task (\S+)/.exec(String(made.stdout || ''))?.[1];
        if (made.status !== 0 || !tid) { fail(`finding ${f.number} was not filed cleanly (${reason(made)}); the next pass finds or files it`); stopped = true; break; }
        const back = door(['get', '--task', tid]);
        const okBack = back.status === 0 && /^status:\s*requested\b/mi.test(back.stdout) && /^tags:.*\baudit\b/m.test(back.stdout) && P.hasFindingMarker(back.stdout, id, f.number);
        if (!okBack) { fail(`finding ${f.number} was filed as ${tid} but did not read back whole; the next pass finds it`); stopped = true; break; }
        filed.set(f.number, tid);
        say(`audit-picks: ${id}: finding ${f.number} filed as ${tid} (read back).`);
      } else say(`audit-picks: ${id}: finding ${f.number} is already ${tid}; not filed again.`);
    }
    if (stopped) continue;
    // Everything the report has filed so far, this reply's picks and any earlier one's, in number order.
    const recorded = blocks.filter((b) => filed.has(b.number)).map((b) => ({ number: b.number, title: b.title, id: filed.get(b.number), link: link(filed.get(b.number)) }));
    const turnedDown = blocks.filter((b) => !filed.has(b.number)).map((b) => ({ number: b.number, title: b.title }));

    // 5. The links and the turned-down lines on the report, read back.
    const section = P.picksSection({ answer: parsed, filed: recorded, turnedDown });
    const fresh = door(['get', '--task', id]);
    if (fresh.status !== 0) { fail(`the report could not be read again before noting the picks (${reason(fresh)})`); continue; }
    const current = descriptionOf(fresh.stdout);
    if (!P.picksRecorded(current, section)) {
      const next = P.withPicks(current, section);
      const wrote = door(['describe', '--task', id, '--body-file', '-'], { input: next });
      const back = door(['get', '--task', id]);
      if (wrote.status !== 0 || back.status !== 0 || !P.picksRecorded(descriptionOf(back.stdout), section)) { fail(`the picks did not read back from the report's description (${reason(wrote)})`); continue; }
      say(`audit-picks: ${id}: the report now lists ${recorded.length} filed and ${turnedDown.length} turned down (read back).`);
    }

    // 6. Hand the report back to him, his move Close.
    if (stale()) continue;
    const asked = door(['ask', '--task', id, '--status', 'Needs your input', '--after-his-answer', '--body-file', '-'], { input: P.closeCard({ level, project, link: link(id), filed: recorded.length, turnedDown: turnedDown.length }) });
    if (asked.status !== 0) { fail(`the Close card was refused or failed (${reason(asked)})`); continue; }
    say(`audit-picks: ${id}: handed back to him with a Close card.`);
    lateReply();
  }
  if (failures.length) { complain(`audit-picks FAILED: ${failures.length} step(s) did not complete; the next relay pass tries again.`); return { code: 1, failures }; }
  return { code: 0, failures };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const odd = argv.filter((a) => a !== '--dry-run');
  if (odd.length) { console.error(`audit-picks: unknown option ${odd.join(' ')}. Use --dry-run. Nothing was done.`); process.exit(2); }
  let trackerUrl;
  try { trackerUrl = String(loadProjectConfig({ project: namedProjectFolder(process.env), env: process.env }).trackerUrl || '').replace(/\/+$/, ''); } catch (err) {
    console.error(`audit-picks FAILED: the project config could not be read (${String(err?.message || err)}). Nothing was done.`);
    process.exit(1);
  }
  if (!trackerUrl) { console.error('audit-picks FAILED: the project config names no trackerUrl. Nothing was done.'); process.exit(1); }
  process.exit(run({ dryRun: argv.includes('--dry-run'), trackerUrl }).code);
}
