/**
 * The Top Five Developments of a weekly Dev Progress Report (SP-623): a
 * short narrative of the week's most significant developments, each one
 * perhaps several tickets that together made one feature, and why it
 * matters.
 *
 * Claude writes it: `claude -p` with the `top-developments` skill
 * (.claude/skills/top-developments/SKILL.md) as the prompt, on the Mini's
 * own sign-in, in restricted mode with no tools at all. What it reads (the
 * project, the week and each ticket that went Live in it) travels on
 * standard input only, never on the command line.
 *
 * It is kept with the report in the store (store.saveTopDevelopments),
 * written once and never rewritten. A week where nothing went Live is kept
 * as one line saying so and never runs Claude. A run that fails or answers
 * badly saves nothing: it is said in the log, remembered for the page, and
 * tried again on the next hourly check. Only each project's newest report
 * is written, one run at a time per project.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import {
  claudeEnv, hideToken, skillPrompt, TitleSuggestError, CLAUDE_COMMAND_VAR,
} from './titleSuggest.mjs';
import { fileURLToPath } from 'node:url';
import { localFirst, answeredLine } from './localModel.mjs';
import { addDays, wentLiveIn } from './progressReport.mjs';
import loopStatuses from '../lib/loopStatuses.js';
import { TYPE_LABELS } from '../lib/ticketClass.js';

const { LIVE } = loopStatuses;

export const SKILL_FILE = fileURLToPath(new URL('../.claude/skills/top-developments/SKILL.md', import.meta.url));
/** How many developments a Top Five holds at most. */
export const MAX_DEVELOPMENTS = 5;
/** How long one run may take before it is stopped. */
export const TIME_LIMIT_MS = 5 * 60_000;
/** A development's longest headline and paragraph, in characters; more is a bad answer. */
export const MAX_HEADLINE = 120;
export const MAX_PARAGRAPH = 1500;
/** How much of one ticket's description goes to Claude, and how much of all of them. */
export const TICKET_TEXT_LIMIT = 1200;
export const INPUT_LIMIT = 60_000;
/** What a week with nothing Live says. */
export const NOTHING_LIVE = 'Nothing went Live this week, so there are no developments to tell.';

const MAX_OUTPUT = 256 * 1024;

/** `text` cut to `limit` characters, with an ellipsis when cut. */
const cut = (text, limit) => {
  const s = String(text ?? '').trim();
  return s.length > limit ? `${s.slice(0, limit - 1).trimEnd()}…` : s;
};

/** The text under a ticket's `## <name>` heading, up to the next heading, or ''. */
export function sectionOf(description, name) {
  const lines = String(description ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => new RegExp(`^##\\s+${name}\\s*$`, 'i').test(l));
  if (at < 0) return '';
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

/** A ticket's words for the run: its Brief and Goal, or the start of its description when it has neither, cut short. */
export function ticketText(ticket) {
  const brief = sectionOf(ticket.description, 'Brief');
  const goal = sectionOf(ticket.description, 'Goal');
  const text = [brief, goal].filter(Boolean).join('\n\n') || String(ticket.description ?? '').trim();
  return cut(text, TICKET_TEXT_LIMIT);
}

/** What the run reads on standard input: the project, the week and each ticket that went Live in it. */
export function topInput({ projectName, from, to, tickets }) {
  return topInputCounted({ projectName, from, to, tickets }).text;
}

/** Like topInput, but also says which ticket ids were actually sent (the rest were left out for size). */
export function topInputCounted({ projectName, from, to, tickets }) {
  let out = `Project: ${projectName}\nWeek: ${from} to ${to}\n`;
  const sent = [];
  for (const t of tickets) {
    const type = TYPE_LABELS[t.type] ?? (t.type || 'none');
    const block = `\nTicket: ${t.id}\nName: ${String(t.name).replace(/\s+/g, ' ').trim()}\nType: ${type}\n${ticketText(t)}\n`;
    if (out.length + block.length > INPUT_LIMIT) break;
    out += block;
    sent.push(t.id);
  }
  return { text: out, sent };
}

/** A bad answer, said plainly. */
const bad = (message) => new TitleSuggestError('bad-answer', message);

/**
 * The developments in a run's answer: a JSON array (a code fence around it,
 * or words before or after, are allowed), one to five of `{ headline,
 * paragraph, tickets }`. Ids not among `known` are dropped. Anything else is
 * a `bad-answer` error, never half a Top Five.
 */
export function readDevelopments(text, known) {
  const raw = String(text ?? '');
  const open = raw.indexOf('[');
  const close = raw.lastIndexOf(']');
  let list;
  try {
    list = open >= 0 && close > open ? JSON.parse(raw.slice(open, close + 1)) : null;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) throw bad('the answer was not a list of developments.');
  if (!list.length) throw bad('the answer held no developments.');
  if (list.length > MAX_DEVELOPMENTS) throw bad(`the answer held ${list.length} developments; at most ${MAX_DEVELOPMENTS}.`);
  const ids = new Set(known);
  const seen = new Set();
  return list.map((d, i) => {
    const headline = typeof d?.headline === 'string' ? d.headline.trim() : '';
    const paragraph = typeof d?.paragraph === 'string' ? d.paragraph.trim() : '';
    if (!headline || !paragraph) throw bad(`development ${i + 1} had no headline or no paragraph.`);
    if (headline.length > MAX_HEADLINE) throw bad(`development ${i + 1}'s headline is over ${MAX_HEADLINE} characters.`);
    if (paragraph.length > MAX_PARAGRAPH) throw bad(`development ${i + 1}'s paragraph is over ${MAX_PARAGRAPH} characters.`);
    const tickets = [...new Set((Array.isArray(d.tickets) ? d.tickets : []).map(String).filter((id) => ids.has(id)))];
    if (!tickets.length) throw bad(`development ${i + 1} named no ticket from the week.`);
    for (const id of tickets) {
      if (seen.has(id)) throw bad(`ticket ${id} is in more than one development.`);
      seen.add(id);
    }
    return { headline, paragraph, tickets };
  });
}

/** The run's arguments: the skill's steps as the prompt, confined and with no tools, nothing saved. */
export function claudeArgs(prompt) {
  return ['-p', prompt, '--tools', '', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'text'];
}

/**
 * Run `claude -p` with the skill on `input` and answer its text. `command`
 * is the `claude` to run, `token` the long-lived sign-in or null, `run` the
 * spawn. Rejects with a TitleSuggestError (`no-claude`, `too-slow`, `failed`).
 */
export function runClaude(input, { command = 'claude', timeoutMs = TIME_LIMIT_MS, skillFile = SKILL_FILE, run = spawn, token = null } = {}) {
  let prompt;
  try {
    prompt = skillPrompt(skillFile);
  } catch (err) {
    return Promise.reject(new TitleSuggestError('failed', `the top-developments skill could not be read (${err.message}).`));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let out = '';
    let err = '';
    let child;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const startError = (e) => (e && (e.code === 'ENOENT' || e.code === 'EACCES')
      ? new TitleSuggestError('no-claude', `there is no "${command}" command on this machine; set ${CLAUDE_COMMAND_VAR} to its path.`)
      : new TitleSuggestError('failed', `the writer could not start (${e?.message ?? e}).`));
    try {
      child = run(command, claudeArgs(prompt), { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], ...(token ? { env: claudeEnv(token) } : {}) });
    } catch (e) {
      finish(reject, startError(e));
      return;
    }
    timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      finish(reject, new TitleSuggestError('too-slow', `the writer took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`));
    }, timeoutMs);
    child.on('error', (e) => finish(reject, startError(e)));
    child.stdout.on('data', (chunk) => { if (out.length < MAX_OUTPUT) out += chunk; });
    child.stderr.on('data', (chunk) => { if (err.length < MAX_OUTPUT) err += chunk; });
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const why = hideToken(err, token).trim().split(/\r?\n/).filter(Boolean).pop();
        finish(reject, new TitleSuggestError('failed', `the writer stopped with ${code == null ? `signal ${signal}` : `exit ${code}`}${why ? ` (${why.slice(0, 200)})` : ''}.`));
        return;
      }
      finish(resolve, hideToken(out, token));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/**
 * The writer of Top Fives. `claude()` answers `{ command, token }` fresh at
 * each run (the sign-in can arrive after the start); `run` and `timeoutMs`
 * are for tests. `writeMissing()` writes the Top Five of each project's
 * newest report that lacks one and answers `{ written, failed }`; one
 * project failing never stops another, and one project never has two runs
 * at once. `problemFor(project, report)` is the last failure's plain words
 * for that report, or null.
 */
export function createTopFive({ store, log = () => {}, claude = () => ({}), local = null, fetchImpl, run = spawn, timeoutMs = TIME_LIMIT_MS, skillFile = SKILL_FILE }) {
  const running = new Set();
  const problems = new Map();

  async function writeOne(slug) {
    const newest = store.progressReports(slug)[0];
    if (!newest || store.topDevelopmentsFor(slug, newest.id)) return null;
    const report = store.progressReport(slug, newest.id);
    const project = store.getProject(slug);
    const to = addDays(report.week, -1);
    const from = addDays(report.week, -7);
    const { shipped } = wentLiveIn({ tickets: store.listTickets(slug), liveMoves: store.statusMoves(slug, LIVE), from, to });
    if (!shipped.length) {
      store.saveTopDevelopments({ project: slug, report: report.id, developments: [], summary: NOTHING_LIVE });
      return { project: slug, week: report.week, developments: 0 };
    }
    const { text: input, sent } = topInputCounted({ projectName: project.name, from, to, tickets: shipped });
    // The local model first, when one is set up (SP-646); any failure runs Claude.
    let developments = null;
    if (local) {
      let system = null;
      try { system = skillPrompt(skillFile); } catch { /* runClaude says it */ }
      const attempt = system ? await localFirst({ system, input, read: (t) => readDevelopments(t, sent) }, { config: local, fetchImpl }) : { reason: 'bad-answer' };
      log(answeredLine(`top-developments ${slug}`, attempt));
      developments = attempt.value ?? null;
    } else {
      log(answeredLine(`top-developments ${slug}`, { reason: 'not-configured' }));
    }
    if (!developments) developments = readDevelopments(await runClaude(input, { ...claude(), timeoutMs, run, skillFile }), sent);
    const left = shipped.length - sent.length;
    store.saveTopDevelopments({ project: slug, report: report.id, developments, summary: `${developments.length} development${developments.length === 1 ? '' : 's'} from ${sent.length} ticket${sent.length === 1 ? '' : 's'} that went Live${left ? ` (${left} more were left out for size)` : ''}.` });
    return { project: slug, week: report.week, developments: developments.length };
  }

  return {
    async writeMissing({ projects = store.listProjects().map((p) => p.slug) } = {}) {
      const written = [];
      const failed = [];
      for (const slug of projects) {
        if (running.has(slug)) continue;
        running.add(slug);
        let report = null;
        try {
          report = store.progressReports(slug)[0]?.id ?? null;
          const done = await writeOne(slug);
          if (done) {
            written.push(done);
            problems.delete(slug);
            log(`wrote the Top Five Developments for ${slug}, week of ${done.week}`);
          }
        } catch (err) {
          failed.push({ project: slug, message: err.message });
          if (report != null) problems.set(slug, { report, message: err.message });
          log(`Top Five Developments for ${slug} not written, to be tried again within the hour: ${err.message}`);
        } finally {
          running.delete(slug);
        }
      }
      return { written, failed };
    },
    problemFor(project, report) {
      const p = problems.get(project);
      return p && p.report === Number(report) ? p.message : null;
    },
  };
}
