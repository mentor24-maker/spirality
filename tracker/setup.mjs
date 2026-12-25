/**
 * setup.mjs — what the tracker's server tells the "Set up a project" page,
 * and the one file it writes for it (the routes are in tracker/server.mjs).
 *
 * Dane can paste the setup's command on the Mini, or press Start Setup (or
 * Phoebe's card can): `startSetup` below runs the wizard in the background
 * with --no-prompt. Apart from that this module reads files and writes three:
 * a project's answers file, `<logDir>/onboard/<slug>.answers.json`, and a run's
 * record and log (`<slug>.run.json`, `<slug>.run.log`). The wizard (scripts/onboard/onboard.mjs) owns everything else, including
 * the state file it leaves beside the answers file,
 * `<logDir>/onboard/<slug>.state.json`, which this module only reads.
 *
 * Nothing about any one project is typed in here (CLAUDE.md engineering
 * rule 2): the fields and their questions are the wizard's own list
 * (DANE_FIELDS), the defaults come from the tracker home's settings file,
 * the answers are checked by the wizard's own checker (resolveAnswers), and
 * the command the page shows is built from the server's own folder and
 * database.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AnswersError, answersFile, expandHome, onboardDir, resolveAnswers, slugFromName } from '../lib/onboardAnswers.mjs';
import { lockHolder, wizardAlive } from '../lib/onboardLock.mjs';
import { ProjectConfigError, withProjectNames } from '../lib/projectConfig.mjs';
import { ALL_STEPS, answerValue, DANE_FIELDS, fieldNamed, mountainStamp, shellQuote, waitingIndex } from '../scripts/onboard/onboard.mjs';
import { asksClickup, CLICKUP_FIELDS } from '../scripts/onboard/fromClickup.mjs';

/** A setup refusal: the HTTP status it answers with, a code, and a message. */
export class SetupError extends Error {
  constructor(status, code, message, field = null) {
    super(message);
    this.name = 'SetupError';
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

/** The outcomes a state file's step may have. */
export const OUTCOMES = Object.freeze(['done', 'skip', 'failed', 'stopped', 'running', 'pending']);

/** Outcomes that mean a step is behind the setup. */
const FINISHED_OUTCOMES = new Set(['done', 'skip']);

/** The step after which the page may no longer change the answers: the sign-ins are made from them. */
export const ANSWERS_LOCK_STEP = 'signins';

/** Where a project's state file is kept: beside its answers file. */
export function stateFile(homeConfig, slug) {
  return join(onboardDir(homeConfig), `${slug}.state.json`);
}

/** Refuse a project name in an address that is not a slug. */
export function checkSlug(slug) {
  if (typeof slug !== 'string' || !slug || slugFromName(slug) !== slug) {
    throw new SetupError(400, 'bad-slug', `"${slug}" is not a project slug (small letters, digits and single dashes).`);
  }
  return slug;
}

/** A file's text, or null when it is not there. */
function readOrNull(path) {
  try { return readFileSync(path, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}

/** A JSON file as `{ value }`, `{ value: null }` when it is not there, or `{ error }` when it does not parse. */
function readJsonFile(path) {
  const text = readOrNull(path);
  if (text == null) return { value: null };
  try { return { value: JSON.parse(text) }; } catch (err) {
    return { value: null, error: `${path} is not valid JSON (${err.message})` };
  }
}

/**
 * The fields the answers form asks for `slug`: Dane's own (DANE_FIELDS),
 * then, for a project already running a loop of its own, the
 * ClickUp questions the wizard stops for under --no-prompt (CLICKUP_FIELDS),
 * by the wizard's own rule (asksClickup): once the answers file has
 * `clickupListId`, or when the checkout the saved answers name holds an
 * old loop's installer and no settings file of ours. A new project's
 * form is unchanged.
 */
export function formFields(setup, slug = '') {
  if (!slug || slugFromName(slug) !== slug) return DANE_FIELDS;
  const { homeConfig, homeRoot } = setup;
  const read = readJsonFile(answersFile(homeConfig, slug));
  const raw = read.value && typeof read.value === 'object' && !Array.isArray(read.value) ? read.value : null;
  if (!raw) return DANE_FIELDS;
  let checkout = null;
  try {
    checkout = expandHome(resolveAnswers({ ...raw, projectSlug: slug }, { homeConfig, homeRoot, file: 'the answers' }).checkoutDir);
  } catch (err) {
    if (!(err instanceof AnswersError) && !(err instanceof ProjectConfigError)) throw err;
  }
  return asksClickup(raw, checkout, existsSync) ? [...DANE_FIELDS, ...CLICKUP_FIELDS] : DANE_FIELDS;
}

/**
 * The answer fields the form asks (formFields), in the wizard's order, each
 * with its label (Title Case, for the form), its question and the default the wizard would show in brackets
 * (null: no default). `slug` fills the defaults made from a project's slug;
 * without one those are null. A ClickUp id needed once the list is named
 * (`requiredWith`) is not required by the form itself: the wizard's checker
 * says so, by name, when it is missing.
 */
export function setupFields(setup, slug = '') {
  const { homeConfig } = setup;
  return formFields(setup, slug).map((f) => ({
    key: f.key,
    label: f.label ?? f.question,
    question: f.question,
    required: Boolean(f.required),
    list: Boolean(f.list),
    default: f.fallback ? (f.fallback({ slug, homeConfig }) ?? null) : null,
  }));
}

/**
 * A state file read and checked against the contract. Answers
 * `{ state, error }`: state null with no error when the wizard has not
 * written one yet; null with an error naming what is wrong when it does
 * not read.
 */
export function readState(homeConfig, slug) {
  const path = stateFile(homeConfig, slug);
  const { value, error } = readJsonFile(path);
  if (error) return { state: null, error };
  if (value == null) return { state: null, error: null };
  const bad = (why) => ({ state: null, error: `${path} ${why}` });
  if (typeof value !== 'object' || Array.isArray(value)) return bad('does not hold one JSON object');
  if (!Array.isArray(value.steps)) return bad('has no "steps" list');
  for (const s of value.steps) {
    if (!s || !ALL_STEPS.includes(s.step)) return bad(`names a step the wizard does not have: ${JSON.stringify(s?.step ?? s)}`);
    if (!OUTCOMES.includes(s.outcome)) return bad(`gives step "${s.step}" an outcome the contract does not have: ${JSON.stringify(s.outcome)}`);
  }
  return { state: value, error: null };
}

/** The step a setup is at: the stop's, else the first step not behind it; null once every step is. */
export function currentStep(state) {
  if (!state) return null;
  if (state.stop && state.stop.step) return state.stop.step;
  const open = state.steps.find((s) => !FINISHED_OUTCOMES.has(s.outcome));
  return open ? open.step : null;
}

/** Whether the state file shows the answers' lock step behind the setup (or the setup finished). */
export function answersLocked(state) {
  if (!state) return false;
  if (state.finished === true) return true;
  return state.steps.some((s) => s.step === ANSWERS_LOCK_STEP && FINISHED_OUTCOMES.has(s.outcome));
}

/**
 * The command the page shows to start or resume a project's setup: from the
 * server's own folder, against its own database. The wizard skips every
 * step already done, so starting and resuming are the same line.
 */
export function setupCommand({ folder, trackerDb }, slug) {
  return `cd ${shellQuote(folder)} && TRACKER_DB=${shellQuote(trackerDb)} npm run onboard -- --project ${shellQuote(slug)} --no-prompt`;
}

/** Words that are routes, not projects: a start for one is refused before anything runs. */
export const RESERVED_SLUGS = Object.freeze(['fields', 'new', 'start', 'answers']);

/** Where the record of a project's last started run is kept: beside its answers file. */
export function runFile(homeConfig, slug) {
  return join(onboardDir(homeConfig), `${slug}.run.json`);
}

/** Where the output of the last run the tracker started is kept: beside its answers file. */
export function runLogFile(homeConfig, slug) {
  return join(onboardDir(homeConfig), `${slug}.run.log`);
}

/** A file's last-written time in milliseconds, or 0 when it is not there. */
function mtimeOf(path) {
  try { return statSync(path).mtimeMs; } catch { return 0; }
}

/** The record of the last run the tracker started for `slug`, or null (an unreadable one counts as none). */
export function readRun(homeConfig, slug) {
  const { value } = readJsonFile(runFile(homeConfig, slug));
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** The last `count` lines of a run's log, or '' when there is none. Only its tail is read. */
export function logTail(homeConfig, slug, count = 15) {
  try {
    const fd = openSync(runLogFile(homeConfig, slug), 'r');
    let text;
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(size, 8192);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
    return text.split('\n').filter((l) => l.trim()).slice(-count).join('\n').slice(-4000);
  } catch { return ''; }
}

/**
 * The run going now for `slug`, or null: the one the tracker started (its
 * record has no end and its process is still the wizard), else one a Terminal
 * started (the wizard's own lock, lib/onboardLock.mjs). Both ways of starting
 * take that lock, so this is the one guard.
 */
export function runningNow(homeConfig, slug, alive = (pid) => wizardAlive(pid, undefined, slug)) {
  const run = readRun(homeConfig, slug);
  if (run && !run.endedAt && alive(run.pid)) return run;
  const held = lockHolder(homeConfig, slug, { alive });
  return held ? { pid: held.pid, startedAt: held.startedAt, by: null, byActor: null, actsFor: null, terminal: true } : null;
}

/** Write the record of how a run ended into its file, when the file is still that run's. Never throws. */
function recordEnd(homeConfig, slug, pid, code, signal, now) {
  try {
    const run = readRun(homeConfig, slug);
    if (!run || run.pid !== pid || run.endedAt) return;
    writeFileSync(runFile(homeConfig, slug), `${JSON.stringify({ ...run, endedAt: new Date(now()).toISOString(), exitCode: code ?? null, signal: signal ?? null }, null, 2)}\n`);
  } catch { /* the page then shows the run as ended without a code */ }
}

/**
 * Start `slug`'s setup run in the background: the wizard with --no-prompt,
 * from the tracker's own folder, against its own database. Refuses a bad or
 * reserved slug, a project with no saved answers, an unreadable state file
 * and a run already going (naming the step it is at). The slug reaches the
 * command line only as one argument, after checkSlug, never through a shell.
 * The wizard's output goes to `<slug>.run.log`, and how it ended (exit code,
 * time) into `<slug>.run.json`, so a run that dies at once is shown with its
 * reason. `by` is who asked: `{ id, name, actsFor }` (actsFor null for a
 * person), kept in the run's record. `spawn` and `alive` are for tests.
 * Answers the setup as setupOf does, with `run` the record.
 */
export function startSetup(setup, slug, { by, spawn = nodeSpawn, alive = (pid) => wizardAlive(pid, undefined, slug), now = Date.now } = {}) {
  const { homeConfig, folder, trackerDb } = setup;
  checkSlug(slug);
  if (RESERVED_SLUGS.includes(slug)) throw new SetupError(400, 'bad-slug', `"${slug}" is a reserved word, not a project slug.`);
  const aPath = answersFile(homeConfig, slug);
  const answers = readJsonFile(aPath);
  if (answers.error) throw new SetupError(409, 'answers-unreadable', `${answers.error}; nothing was started.`);
  if (answers.value == null) throw new SetupError(409, 'no-answers', `${slug} has no saved answers yet; save them first. Nothing was started.`);
  // An unreadable state file does not refuse a start: the wizard writes it afresh.
  const { state } = readState(homeConfig, slug);
  // A finished setup is never run again: every run begins from a fresh state, which would unfinish it.
  if (state?.finished === true) throw new SetupError(409, 'already-finished', `${slug}'s setup is already finished; nothing was started.`);
  const last = runningNow(homeConfig, slug, alive);
  if (last) {
    const at = state == null ? 'an unknown step' : (currentStep(state) ?? 'between steps');
    throw new SetupError(409, 'already-running', `${slug}'s setup is already running (process ${last.pid}, started ${last.startedAt ? mountainStamp(new Date(last.startedAt)) : 'at an unknown time'}${last.terminal ? ', from a Terminal' : ''}), at ${at}; nothing was started.`);
  }
  const wizard = join(folder, 'scripts', 'onboard', 'onboard.mjs');
  if (!existsSync(wizard)) throw new SetupError(500, 'wizard-missing', `the setup wizard is not at ${wizard}; nothing was started.`);
  // The folder and the log must be writable before anything starts, so a run never goes unrecorded.
  let log;
  try {
    mkdirSync(onboardDir(homeConfig), { recursive: true });
    log = openSync(runLogFile(homeConfig, slug), 'w');
  } catch (err) {
    throw new SetupError(500, 'not-written', `the setup was not started: ${onboardDir(homeConfig)} cannot be written (${err.code || err.message}).`);
  }
  let child;
  try {
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', wizard, '--project', slug, '--no-prompt'], {
      cwd: folder,
      env: { ...process.env, TRACKER_DB: trackerDb },
      detached: true,
      stdio: ['ignore', log, log],
    });
  } catch (err) {
    throw new SetupError(500, 'not-started', `the setup could not be started: ${err.code || err.message}.`);
  } finally {
    closeSync(log);
  }
  // First of all, an error listener: a program that cannot be launched sends an 'error' event
  // a moment after spawn returns, and with no listener it would take the whole tracker down.
  let pid = null;
  child?.on?.('error', (err) => { if (pid != null) recordEnd(homeConfig, slug, pid, 127, `could not run: ${err.code || err.message}`, now); });
  if (!child || !Number.isInteger(child.pid)) throw new SetupError(500, 'not-started', 'the setup could not be started: no process was made.');
  pid = child.pid;
  child.on?.('exit', (code, signal) => recordEnd(homeConfig, slug, pid, code, signal, now));
  child.unref?.();
  const run = { pid, startedAt: new Date(now()).toISOString(), by: by?.name ?? null, byActor: by?.id ?? null, actsFor: by?.actsFor ?? null };
  const written = `${JSON.stringify(run, null, 2)}\n`;
  const stopChild = () => { try { child.kill?.('SIGTERM'); } catch { /* already gone */ } };
  try {
    writeFileSync(runFile(homeConfig, slug), written);
  } catch (err) {
    stopChild();
    throw new SetupError(500, 'not-written', `the setup was stopped again, because its record could not be written: ${err.code || err.message}.`);
  }
  if (readOrNull(runFile(homeConfig, slug)) !== written) {
    stopChild();
    throw new SetupError(500, 'not-read-back', `${runFile(homeConfig, slug)} did not read back as written; the setup was stopped again.`);
  }
  return { ...setupOf(setup, slug), run };
}

/** The states a row of "Your Steps" is in. */
export const YOUR_STEP_STATES = Object.freeze(['done', 'waiting', 'ahead']);

const text = (v) => (typeof v === 'string' ? v : '');

/**
 * "Your Steps" for the setup page:the list the wizard wrote into the
 * state file, each row with where it stands. The row the stop is at is
 * `waiting`; rows before it are `done`, rows after it `ahead`. With no stop
 * that matches a row, a row is `done` once its wizard step is done or skipped,
 * and every row is once the setup has finished. A state file written before the
 * list, or a list that is not one, gives null: the page shows no list.
 * Everything is returned as plain text; the page escapes it.
 */
export function yourStepsOf(state) {
  if (!state || !Array.isArray(state.yourSteps) || !state.yourSteps.length) return null;
  const rows = state.yourSteps
    .filter((r) => r && typeof r === 'object' && text(r.id) && text(r.title))
    .map((r) => ({
      id: text(r.id),
      title: text(r.title),
      handoff: text(r.handoff),
      what: text(r.what),
      step: text(r.step),
      stop: text(r.stop),
      link: /^https?:\/\//i.test(text(r.link)) ? r.link : null,
      commands: Array.isArray(r.commands) ? r.commands.filter((c) => typeof c === 'string') : [],
    }));
  if (!rows.length) return null;
  const waitingAt = state.finished === true || !state.stop ? -1 : waitingIndex(rows, state.stop);
  const behind = (r) => state.finished === true || state.steps.some((s) => s.step === r.step && FINISHED_OUTCOMES.has(s.outcome));
  return rows.map((r, i) => {
    let status;
    if (waitingAt >= 0) status = i < waitingAt ? 'done' : i === waitingAt ? 'waiting' : 'ahead';
    else status = behind(r) ? 'done' : 'ahead';
    return { ...r, status };
  });
}

/** One project's setup: its answers as written, as checked, its state file, and the command. */
export function setupOf(setup, slug) {
  const { homeConfig, homeRoot } = setup;
  checkSlug(slug);
  const aPath = answersFile(homeConfig, slug);
  const read = readJsonFile(aPath);
  let resolved = null;
  let answersError = read.error ?? null;
  if (read.value != null && !answersError) {
    try {
      resolved = resolveAnswers(read.value, { homeConfig, homeRoot, file: aPath });
    } catch (err) {
      if (!(err instanceof AnswersError)) throw err;
      answersError = err.message;
    }
  }
  const { state, error: stateError } = readState(homeConfig, slug);
  const command = setupCommand(setup, slug);
  const running = runningNow(homeConfig, slug, setup.alive ?? wizardAlive);
  // A run that ended badly (an exit code other than 0, finished, or 3, stopped for him) with the log's end, so it is never silent.
  // A record with no end whose process is gone ended without the wizard writing it (killed): shown with an unknown code.
  const last = running ? null : readRun(homeConfig, slug);
  const badEnd = last && (last.endedAt ? (last.signal || (last.exitCode != null && last.exitCode !== 0 && last.exitCode !== 3)) : true);
  // Gone once the state file is newer than the run's end (or its last output): a later run got on from it.
  const endedMs = last ? (last.endedAt ? Date.parse(last.endedAt) : mtimeOf(runLogFile(homeConfig, slug))) : null;
  const superseded = endedMs != null && mtimeOf(stateFile(homeConfig, slug)) > endedMs;
  const lastRun = badEnd && !superseded
    ? { startedAt: last.startedAt, endedAt: last.endedAt ?? null, exitCode: last.exitCode ?? null, signal: last.signal ?? null, by: last.by ?? null, log: logTail(homeConfig, slug) }
    : null;
  // The page reads the answers by their new names, also from a file written
  // before the rename (resolveAnswers has already refused one that gives a
  // field under both names with different values).
  let answers = read.value;
  try { answers = withProjectNames(answers, { file: aPath }); } catch (err) {
    if (!(err instanceof ProjectConfigError)) throw err;
  }
  return {
    project: slug,
    answers,
    resolved,
    answersError,
    state,
    stateError,
    step: currentStep(state),
    yourSteps: yourStepsOf(state),
    finished: state?.finished === true,
    locked: answersLocked(state),
    running,
    lastRun,
    commands: { start: command, resume: command },
  };
}

/** Every project with an answers file, by slug, each with its current step and whether it finished. */
export function setupList(setup) {
  const dir = onboardDir(setup.homeConfig);
  let names = [];
  try { names = readdirSync(dir); } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const suffix = '.answers.json';
  return {
    setups: names
      .filter((n) => n.endsWith(suffix) && slugFromName(n.slice(0, -suffix.length)) === n.slice(0, -suffix.length))
      .map((n) => n.slice(0, -suffix.length))
      .sort()
      .map((slug) => {
        const { state, error } = readState(setup.homeConfig, slug);
        return { project: slug, step: currentStep(state), finished: state?.finished === true, started: state != null, stateError: error };
      }),
  };
}

/**
 * A form value as the answers file holds it: text as the wizard reads a
 * typed answer (blank is the default, a list split on commas, "none" an
 * empty list); a list or null as it is.
 */
function formValue(field, value) {
  if (value === null) return null;
  if (typeof value === 'string') return answerValue(field, value);
  if (field.list && Array.isArray(value)) return value;
  if (field.yesNo && typeof value === 'boolean') return value;
  throw new SetupError(400, 'bad-field', `"${field.key}" must be ${field.list ? 'text or a list of text' : field.yesNo ? 'yes or no' : 'text'}, not ${JSON.stringify(value)}.`);
}

/**
 * Save the answers form for `slug`: every field the body names must be one
 * the form asks for it (formFields: Dane's, and the ClickUp ones for a
 * project already running a loop), the result is checked by the wizard's own checker
 * (a bad field is a 400 naming it), written beside and renamed into place,
 * and read back. Refused (409) once the state file shows the sign-ins step
 * done: after that the answers change only in the file.
 */
export function saveAnswers(setup, slug, body) {
  const { homeConfig, homeRoot } = setup;
  checkSlug(slug);
  const known = new Map(formFields(setup, slug).map((f) => [f.key, f]));
  const unknown = Object.keys(body).filter((k) => !known.has(k));
  if (unknown.length) {
    throw new SetupError(400, 'bad-field', `unknown field(s): ${unknown.join(', ')}; the form's fields are: ${[...known.keys()].join(', ')}.`);
  }
  const { state, error: stateError } = readState(homeConfig, slug);
  if (stateError) throw new SetupError(409, 'state-unreadable', `${stateError}; nothing was written, because it cannot tell how far the setup is.`);
  if (answersLocked(state)) {
    throw new SetupError(409, 'setup-under-way', `${slug}'s setup is past its ${ANSWERS_LOCK_STEP} step, which were made from these answers; change them in ${answersFile(homeConfig, slug)} by hand. Nothing was written.`);
  }
  const aPath = answersFile(homeConfig, slug);
  const existing = readJsonFile(aPath);
  if (existing.error) throw new SetupError(409, 'answers-unreadable', `${existing.error}; fix or remove it. Nothing was written.`);
  const raw = existing.value ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new SetupError(409, 'answers-unreadable', `${aPath} does not hold one JSON object; fix or remove it. Nothing was written.`);
  let named;
  try { named = withProjectNames(raw, { file: aPath }); } catch (err) {
    if (!(err instanceof ProjectConfigError)) throw err;
    throw new SetupError(409, 'answers-unreadable', `${err.message}. Nothing was written.`);
  }
  if (Object.hasOwn(named, 'projectSlug') && named.projectSlug !== slug) {
    throw new SetupError(409, 'answers-other-project', `${aPath} is for "${named.projectSlug}", not ${slug}. Nothing was written.`);
  }
  const typed = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, formValue(known.get(k), v)]));
  const next = { ...named, projectSlug: slug, ...typed };
  try {
    resolveAnswers(next, { homeConfig, homeRoot, file: 'the answers' });
  } catch (err) {
    if (!(err instanceof AnswersError)) throw err;
    throw new SetupError(400, 'bad-answer', err.message, fieldNamed(err.message));
  }
  const written = `${JSON.stringify(next, null, 2)}\n`;
  const beside = `${aPath}.${process.pid}.tmp`;
  try {
    mkdirSync(onboardDir(homeConfig), { recursive: true });
    writeFileSync(beside, written);
    renameSync(beside, aPath);
  } catch (err) {
    if (existsSync(beside)) rmSync(beside, { force: true });
    throw new SetupError(500, 'not-written', `could not write ${aPath}: ${err.code || err.message}.`);
  }
  if (readOrNull(aPath) !== written) {
    throw new SetupError(500, 'not-read-back', `${aPath} did not read back as written.`);
  }
  return setupOf(setup, slug);
}
