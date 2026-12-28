/**
 * Suggest five titles for a task (SP-245): the Add Task box sends a
 * description, and optionally the title the person typed, and gets back five
 * titles to choose from.
 *
 * The suggestions come from a Claude run on this machine, `claude -p` with
 * the `suggest-titles` skill (.claude/skills/suggest-titles/SKILL.md) as its
 * prompt. It uses the Claude sign-in the loops already use: no API key, no
 * new secret. The run gets no tools at all, a time limit (60 seconds unless
 * the caller says otherwise), and starts in the system's temporary folder so
 * no project's rules or files reach it. The person's words travel on
 * standard input, never on the command line, so they never show in a
 * process list.
 *
 * `readTitles` is the pure reader for the answer: five to eight non-empty
 * lines once numbering, bullets and quotes are stripped and repeats dropped,
 * each under MAX_TITLE_LENGTH characters. Anything else is a `bad-answer`
 * error, never a short list.
 *
 * Every failure is a TitleSuggestError with a code the server turns into an
 * answer: `no-claude` (no such command), `too-slow` (over the time limit),
 * `bad-answer` (not five usable titles) and `failed` (the run exited with an
 * error). Nothing is written anywhere.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseSkill } from './commands.mjs';
import { localFirst, answeredLine } from './localModel.mjs';
import { claudeAccountChoice, claudeAccountsOutNow, claudeInstantText } from '../scripts/lib/claudeAccount.mjs';

/** How many titles a good answer holds. */
export const SUGGESTION_COUNT = 5;
/** How many titles the run is asked for: more than are kept, so five can pass the word limit (SP-651). */
export const ASKED_COUNT = 8;
/** The word limits of the task-title rule: a kept title has this many words, at least and at most. */
export const MIN_TITLE_WORDS = 5;
export const MAX_TITLE_WORDS = 10;
/** Eleven words is allowed only when cutting one loses meaning (SP-775): kept after every 5 to 10 word title. */
export const OUTER_TITLE_WORDS = 11;
/** How many alternatives the star beside a ticket's title offers (SP-775). */
export const ALTERNATIVE_COUNT = 3;
/** A suggested title this long or longer makes the answer a bad one. */
export const MAX_TITLE_LENGTH = 120;
/** How long one run may take before it is stopped. */
export const TIME_LIMIT_MS = 60_000;
/** The environment variable that names the `claude` command; `claude` on the PATH without it. */
export const CLAUDE_COMMAND_VAR = 'TRACKER_CLAUDE';
/**
 * The long-lived Claude sign-in made for unattended jobs (`claude setup-token`),
 * the one the lanes read from Doppler (scripts/loop_runner.sh). The tracker
 * reads it from its own project's Doppler, by the account switch, and hands it
 * to the suggestion runs only, so they outlive the machine's browser sign-in.
 */
export const CLAUDE_TOKEN_VAR = 'CLAUDE_CODE_OAUTH_TOKEN';
/** The skill whose steps are the run's prompt. */
export const SKILL_FILE = fileURLToPath(new URL('../.claude/skills/suggest-titles/SKILL.md', import.meta.url));

/** The one title rule (SP-651): every title-writing skill follows it, and this run is sent it. */
export const TITLE_RULE_FILE = fileURLToPath(new URL('../.claude/skills/task-title/SKILL.md', import.meta.url));

/** How much of the run's output is kept: far more than five titles need. */
const MAX_OUTPUT = 64 * 1024;

/** A suggestion that did not come back, with a code the server answers by. */
export class TitleSuggestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TitleSuggestError';
    this.code = code;
  }
}

/** The `claude` command the server runs: TRACKER_CLAUDE when set, else `claude` on the PATH. */
export function claudeCommandOf(env = process.env) {
  const named = env[CLAUDE_COMMAND_VAR];
  return named && named.trim() ? named.trim() : 'claude';
}

/**
 * The environment a suggestion's `claude` runs with: `env` with the token
 * added when there is one, else `env` itself, exactly as before.
 */
export function claudeEnv(token, env = process.env) {
  return token ? { ...env, [CLAUDE_TOKEN_VAR]: token } : env;
}

/** `text` with every copy of `token` cut out, so a run's own output can never put it in a log or a page. */
export function hideToken(text, token) {
  const s = String(text ?? '');
  return token ? s.split(token).join('[token]') : s;
}

/** The Doppler key naming the account the lanes (and these runs) use; the lanes' switch, scripts/lib/claude_account.sh. */
export const CLAUDE_ACCOUNT_SWITCH_VAR = 'CLAUDE_ACCOUNT';
/** An account's token key is this plus the account name upper-cased (scripts/lib/claude_account.sh). */
export const CLAUDE_TOKEN_PREFIX = 'CLAUDE_CODE_OAUTH_TOKEN_';

/**
 * One Doppler value: `{ value }`, `{ missing, why }` for no such secret, or
 * `{ unreadable, why }` when Doppler could not be asked (worth asking again).
 */
async function readSecret({ key, project, config, run }) {
  let out;
  try {
    ({ stdout: out } = await run('doppler', [
      'secrets', 'get', key, '--plain',
      '--project', project, '--config', config, '--no-check-version',
    ], { timeout: 20_000, maxBuffer: 64 * 1024 }));
  } catch (err) {
    if (/could not find requested secret/i.test(String(err?.stderr ?? ''))) return { missing: true, why: `no ${key} in Doppler ${project}/${config}` };
    return { unreadable: true, why: `Doppler ${project}/${config} could not be read for ${key} (${err?.code ?? 'failed'})` };
  }
  return { value: String(out ?? '').replace(/\r?\n$/, '') };
}

/** `{ token }` for a usable token value, else `{ why }` saying what is wrong with it. */
function usableToken(key, value, project, config) {
  if (!value) return { why: `${key} in Doppler ${project}/${config} is empty` };
  if (/\s/.test(value)) return { why: `${key} in Doppler ${project}/${config} has a space or line break in it, so it is not used` };
  return { token: value };
}

/**
 * The token from Doppler `project`/`config`, by the lanes' own order
 * (scripts/loop_runner.sh): the account the switch (CLAUDE_ACCOUNT) names and
 * that account's CLAUDE_CODE_OAUTH_TOKEN_<ACCOUNT>, else the plain
 * CLAUDE_CODE_OAUTH_TOKEN. Answers `{ token, key, account, note }`, or
 * `{ token: null, why, note }` saying in plain words why there is none (never
 * the value). `note` says why the switch was not used, when it was not.
 * `unreadable` marks Doppler that could not be asked (the caller keeps what
 * it had). `run` is execFile, promised. A value with a space in it is a paste
 * gone wrong and is not used, as on the lanes.
 */
export async function claudeTokenFromDoppler({ project, config, run, recordFile = null, readRecord = readRecordFile, now = Date.now }) {
  if (!project || !config) return { token: null, why: `the project config names no Doppler project and config to read ${CLAUDE_TOKEN_VAR} from` };
  const where = `Doppler ${project}/${config}`;
  let note = '';
  const sw = await readSecret({ key: CLAUDE_ACCOUNT_SWITCH_VAR, project, config, run });
  if (sw.unreadable) return { token: null, why: sw.why, unreadable: true };
  if (sw.missing) note = `no account switch (${CLAUDE_ACCOUNT_SWITCH_VAR}) in ${where}, so the plain key is used`;
  else if (!sw.value.trim()) note = `the account switch in ${where} is empty, so the plain key is used`;
  else if (!/^[A-Za-z0-9][A-Za-z0-9_]*$/.test(sw.value.trim())) note = `the account switch in ${where} is not a plain account name (letters, digits and _), so the plain key is used`;
  else {
    const account = sw.value.trim();
    const moved = await accountsWithQuota({ account, recordFile, readRecord, now, project, config, run });
    if (moved.unreadable) return { token: null, why: moved.why, unreadable: true };
    if (moved.note) note = moved.note;
    // The switch's own account is out: try the accounts with quota, in order.
    const elsewhere = moved.order && moved.order[0].toLowerCase() !== account.toLowerCase();
    for (const candidate of elsewhere ? moved.order : []) {
      const k = `${CLAUDE_TOKEN_PREFIX}${candidate.toUpperCase()}`;
      const g = await readSecret({ key: k, project, config, run });
      if (g.unreadable) return { token: null, why: g.why, unreadable: true };
      const u = g.missing ? { why: g.why } : usableToken(k, g.value, project, config);
      if (u.token) return { token: u.token, key: k, account: candidate, note: moved.note };
      note = `${note}; account ${candidate}: ${u.why}`;
    }
    if (elsewhere) {
      // None of the others had a usable token, so the plain key is next.
      note = `${note}, so the plain key is used`;
      return plainToken({ project, config, run, note });
    }
    const key = `${CLAUDE_TOKEN_PREFIX}${account.toUpperCase()}`;
    const got = await readSecret({ key, project, config, run });
    if (got.unreadable) return { token: null, why: got.why, unreadable: true };
    if (got.missing) note = `account ${account}: ${got.why}, so the plain key is used`;
    else {
      const t = usableToken(key, got.value, project, config);
      if (t.token) return moved.note ? { token: t.token, key, account, note: moved.note } : { token: t.token, key, account };
      note = `account ${account}: ${t.why}, so the plain key is used`;
    }
  }
  return plainToken({ project, config, run, note });
}

async function plainToken({ project, config, run, note }) {
  const got = await readSecret({ key: CLAUDE_TOKEN_VAR, project, config, run });
  if (got.unreadable) return { token: null, why: got.why, unreadable: true, note };
  if (got.missing) return { token: null, why: got.why, note };
  const t = usableToken(CLAUDE_TOKEN_VAR, got.value, project, config);
  return t.token ? { token: t.token, key: CLAUDE_TOKEN_VAR, note } : { token: null, why: t.why, note };
}

/** The account record's text, or null when it is missing or cannot be read (nothing is out then). */
function readRecordFile(file) {
  try { return readFileSync(file, 'utf8'); } catch { return null; }
}

/**
 * Which accounts the lanes found out of quota (SP-645). Reads the project's
 * account record first; Doppler's key names are listed only when the record
 * marks an account out until a time still to come, so with nothing out the
 * runs behave exactly as before. Answers `{ order, note }` (`order`: the
 * accounts to try, the ones with quota; absent when nothing changes),
 * or `{ unreadable, why }` when Doppler could not list the names.
 */
async function accountsWithQuota({ account, recordFile, readRecord, now, project, config, run }) {
  if (!recordFile) return {};
  const recordText = readRecord(recordFile);
  if (recordText == null) return {};
  if (!claudeAccountsOutNow(recordText, now()).length) return {};
  let names;
  try {
    const { stdout } = await run('doppler', ['secrets', '--only-names', '--json', '--project', project, '--config', config, '--no-check-version'], { timeout: 20_000, maxBuffer: 256 * 1024 });
    const parsed = JSON.parse(String(stdout ?? ''));
    names = Array.isArray(parsed) ? parsed.map(String) : Object.keys(parsed ?? {});
  } catch (err) {
    return { unreadable: true, why: `Doppler ${project}/${config} could not list its keys to tell which Claude account is out (${err?.code ?? 'failed'})` };
  }
  const choice = claudeAccountChoice({ keys: names, switchValue: account, recordText, nowMs: now() });
  const said = (s) => `account ${s.account} is out until ${claudeInstantText(s.untilMs)}`;
  if (choice.kind === 'use') return { order: choice.order, note: `${choice.skipped.map(said).join('; ')}, so account ${choice.inUse} is used` };
  if (choice.kind === 'all-out') return { note: `every Claude account is out; the first, ${choice.first.account}, resets ${claudeInstantText(choice.first.untilMs)}, so the switch's account is used as before` };
  return {};
}

/**
 * The run's arguments: the skill's steps as the prompt, no tools, nothing
 * saved. The person's words are never among them.
 */
export function claudeArgs(prompt) {
  return ['-p', prompt, '--tools', '', '--no-session-persistence', '--output-format', 'text'];
}

/** How many of the operator's renames a title run is sent, and `title-examples` prints (SP-827). */
export const EXAMPLE_COUNT = 20;

/** A title on one line, however it was stored. */
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** The operator's renames as lines, newest first: `- <old title> => <the title he chose>`. */
export function exampleLines(examples = []) {
  return examples.map((e) => `- ${oneLine(e.from)} => ${oneLine(e.to)}`);
}

/**
 * What the run reads on standard input: the operator's renames when there are
 * any (SP-827), the description, and the title when one was typed.
 */
export function suggestInput({ description, title, examples = [] }) {
  const lines = examples.length ? ['Titles the operator changed (old => new):', ...exampleLines(examples), ''] : [];
  lines.push(`Description: ${String(description).trim()}`);
  if (title != null && String(title).trim()) lines.push(`Title: ${String(title).trim()}`);
  return `${lines.join('\n')}\n`;
}

/** One answer line without its numbering, bullet, wrapping quotes or bold marks. */
function cleanLine(line) {
  let text = line.trim()
    .replace(/^(?:\d+[.):]|[-*•–])\s+/, '')
    .replace(/^\*\*(.*)\*\*$/, '$1')
    .trim();
  const pair = /^(["'`“‘])(.*)(["'`”’])$/.exec(text);
  if (pair) text = pair[2].trim();
  return text;
}

/** How many words a title has. */
export function wordCount(title) {
  return title.split(/\s+/).filter(Boolean).length;
}

/**
 * `count` of the titles, in the order given: the first that run 5 to 10
 * words (the task-title rule), then those of 11 words, then, when still
 * short, the rest closest to the limits first, so the answer is never short;
 * the box keeps the rule as far as the model let it.
 */
function keepSome(titles, count) {
  const fits = (t) => { const n = wordCount(t); return n >= MIN_TITLE_WORDS && n <= MAX_TITLE_WORDS; };
  const outer = (t) => wordCount(t) === OUTER_TITLE_WORDS;
  const kept = titles.filter(fits).slice(0, count);
  for (const t of titles.filter(outer)) if (kept.length < count) kept.push(t);
  if (kept.length < count) {
    const miss = (t) => { const n = wordCount(t); return n < MIN_TITLE_WORDS ? MIN_TITLE_WORDS - n : n - MAX_TITLE_WORDS; };
    const rest = titles.filter((t) => !kept.includes(t)).sort((a, b) => miss(a) - miss(b));
    kept.push(...rest.slice(0, count - kept.length));
  }
  return titles.filter((t) => kept.includes(t));
}

/**
 * The titles in a run's answer, or a `bad-answer` error saying what was
 * wrong: `count` of them (five unless the caller says three, SP-775). Blank
 * lines are skipped; a repeat (ignoring case), and a title equal to `current`
 * when one is given, is dropped before counting, so five lines with one
 * repeat is four titles, a bad answer.
 */
export function readTitles(text, { count = SUGGESTION_COUNT, current = null } = {}) {
  const seen = new Set();
  if (current != null) seen.add(String(current).trim().toLowerCase());
  let titles = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const title = cleanLine(line);
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    titles.push(title);
  }
  if (titles.length < count || titles.length > ASKED_COUNT) {
    throw new TitleSuggestError('bad-answer', `the suggester gave ${titles.length} different title${titles.length === 1 ? '' : 's'}, not ${count} to ${ASKED_COUNT}.`);
  }
  titles = keepSome(titles, count);
  const long = titles.find((t) => t.length >= MAX_TITLE_LENGTH);
  if (long) {
    throw new TitleSuggestError('bad-answer', `a suggested title is ${long.length} characters long; each must be under ${MAX_TITLE_LENGTH}.`);
  }
  return titles;
}

/** The skill's steps (the text below its front matter): the run's prompt. */
export function skillPrompt(file = SKILL_FILE, read = (p) => readFileSync(p, 'utf8')) {
  const text = read(file);
  const skill = parseSkill(text);
  return (skill ? skill.steps : text).trim();
}

/**
 * The prompt a title run is sent: the suggest-titles steps, then the
 * task-title skill's rule read in from its own file, so the rule is written
 * once. Claude and the local model get the same text.
 */
export function titlesPrompt(file = SKILL_FILE, read = (p) => readFileSync(p, 'utf8')) {
  const rule = parseSkill(read(TITLE_RULE_FILE));
  return `${skillPrompt(file, read)}\n\n${(rule ? rule.steps : read(TITLE_RULE_FILE)).trim()}`;
}

/**
 * Run `claude -p` with the skill and answer the titles (five; `count` and
 * `current` make it the star's three, none equal to the ticket's title). `command` is
 * the `claude` to run (claudeCommandOf), `timeoutMs` the limit, `run` the
 * spawn to use (a test may watch it), `token` the long-lived sign-in
 * (CLAUDE_TOKEN_VAR) for the run's environment, or null to run on the
 * machine's own sign-in as before. Rejects with a TitleSuggestError.
 */
export async function suggestTitles({ description, title = null, examples = [] }, { local = null, fetchImpl, log = () => {}, count = SUGGESTION_COUNT, current = null, ...claudeOptions } = {}) {
  if (typeof description !== 'string' || !description.trim()) {
    throw new TitleSuggestError('no-description', 'a description is needed to suggest titles from.');
  }
  // The local model first, when one is set up (SP-646); any failure runs Claude.
  if (local) {
    let prompt;
    try {
      prompt = titlesPrompt(claudeOptions.skillFile ?? SKILL_FILE);
    } catch (err) {
      throw new TitleSuggestError('failed', `the suggest-titles skill could not be read (${err.message}).`);
    }
    const attempt = await localFirst({ system: prompt, input: suggestInput({ description, title, examples }), read: (text) => readTitles(text, { count, current }) }, { config: local, fetchImpl });
    log(answeredLine('suggest-titles', attempt));
    if (attempt.value) return attempt.value;
  } else {
    log(answeredLine('suggest-titles', { reason: 'not-configured' }));
  }
  return suggestTitlesWithClaude({ description, title, examples }, { ...claudeOptions, count, current });
}

function suggestTitlesWithClaude({ description, title = null, examples = [] }, { count = SUGGESTION_COUNT, current = null, command = 'claude', timeoutMs = TIME_LIMIT_MS, skillFile = SKILL_FILE, run = spawn, token = null } = {}) {
  let prompt;
  try {
    prompt = titlesPrompt(skillFile);
  } catch (err) {
    return Promise.reject(new TitleSuggestError('failed', `the suggest-titles skill could not be read (${err.message}).`));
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
    try {
      child = run(command, claudeArgs(prompt), { cwd: tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], ...(token ? { env: claudeEnv(token) } : {}) });
    } catch (e) {
      finish(reject, startError(command, e));
      return;
    }
    timer = setTimeout(() => {
      child.kill('SIGTERM');
      // One that ignores the polite stop is stopped for good.
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      finish(reject, new TitleSuggestError('too-slow', `the suggester took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped.`));
    }, timeoutMs);
    child.on('error', (e) => finish(reject, startError(command, e)));
    child.stdout.on('data', (chunk) => { if (out.length < MAX_OUTPUT) out += chunk; });
    child.stderr.on('data', (chunk) => { if (err.length < MAX_OUTPUT) err += chunk; });
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const why = hideToken(err, token).trim().split(/\r?\n/).filter(Boolean).pop();
        finish(reject, new TitleSuggestError('failed', `the suggester stopped with ${code == null ? `signal ${signal}` : `exit ${code}`}${why ? ` (${why.slice(0, 200)})` : ''}.`));
        return;
      }
      try {
        finish(resolve, readTitles(hideToken(out, token), { count, current }));
      } catch (e) {
        finish(reject, e);
      }
    });
    // A run that exits without reading its input is not an error of ours.
    child.stdin.on('error', () => {});
    child.stdin.end(suggestInput({ description, title, examples }));
  });
}

/** A run that could not start: no such command is `no-claude`, anything else `failed`. */
function startError(command, e) {
  if (e && (e.code === 'ENOENT' || e.code === 'EACCES')) {
    return new TitleSuggestError('no-claude', `there is no "${command}" command on this machine to suggest titles with; set ${CLAUDE_COMMAND_VAR} to its path.`);
  }
  return new TitleSuggestError('failed', `the suggester could not start (${e?.message ?? e}).`);
}
