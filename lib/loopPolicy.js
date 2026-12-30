'use strict';

/**
 * ONE CLAUDE LIMIT, FIVE USERS: may a loop start a pass right now?
 *
 * WHY THIS EXISTS (2026-10-11, task 86bcgjbfk). Dane, the two StarCaster loops
 * and the two WaveCenter loops on the Mac Mini all draw on ONE Claude account
 * with ONE usage limit, first come first served. Nothing gave Dane's own
 * session priority, and nothing passed news of a hit limit between lanes: the
 * StarCaster runner learned it only by dying on it (loopRunnerGuard.js), and
 * WaveCenter's runner retried into the closed window every 30 minutes. Four
 * runners knocking on the same closed door, each finding out for itself.
 *
 * Two rules, both read from files every lane on the machine can see — both
 * repos' runners keep their logs in ~/loop-logs, so that folder is the shared
 * place, not either repo:
 *
 *   QUIET WINDOW   ~/loop-logs/loops.policy (JSON). Hours, in Mountain time,
 *                  during which no loop STARTS a pass — Dane's share. A pass
 *                  already running finishes; this is read only before a start.
 *   STAND-DOWN     ~/loop-logs/loops.standdown (JSON). When any lane reads a
 *                  usage-limit reset time, it writes it here, and every other
 *                  lane sleeps until then instead of discovering it.
 *
 * FAILURE-OPEN, AND IT SAYS SO. A bug here silences every lane in two repos,
 * which is worse than the problem it solves. So an unreadable policy file or
 * marker means "run as today" — and the verdict carries a note saying what
 * could not be read, which the runner writes to its log. A stand-down marker
 * whose time has passed is STALE and ignored: the limit it recorded is over.
 *
 * IN SPIRALITY (SP-396) the two files are named for the project, in its log
 * folder (`<logDir>/<projectSlug>-loops.policy`, `<projectSlug>-standdown`), as
 * every lane file is (scripts/lib/laneFiles.mjs): the lanes of one project share
 * them, and no project's file is read by another's. This module never names a
 * path; scripts/loop_policy.mjs does.
 *
 * This module is pure — file text and a clock in, a verdict out — so every
 * branch is testable without a runner. The IO is scripts/loop_policy.mjs.
 */

const DEFAULT_ZONE = 'America/Denver';

/**
 * THE QUIET WINDOW IN FORCE WHEN NO POLICY FILE SAYS OTHERWISE.
 *
 * null = no window: the loops run around the clock, exactly as before this
 * module existed. This is Dane's answer, not a placeholder: asked on task
 * 86bcgjbfk (2026-10-11) to pick A (8am-6pm MT weekdays), B (no quiet hours,
 * keep only the shared stand-down) or C (other hours), he replied "B". If he
 * names hours later, they go HERE (and a policy file still overrides it).
 *
 * Shape: { days: 'weekdays' | 'all', start: 'HH:MM', end: 'HH:MM', zone }
 */
const DEFAULT_QUIET_WINDOW = null;

/**
 * How long a lane sleeps before re-reading the rule. A window can be hours
 * long and a stand-down up to eight, and sleeping the whole stretch in one go
 * would mean an edit to the policy file (Dane wants the deck back early, or
 * the marker was written by mistake) waits for the end of it. Fifteen minutes
 * is the build loop's own fallback interval.
 */
const RECHECK_SECONDS = 15 * 60;

/** A marker further out than this is a mis-read, not a limit (same cap the
 *  guard uses for a single lane). Obeying it would silence four lanes for a
 *  day on a guess, so it is ignored and the note says why. */
const MAX_STAND_DOWN_SECONDS = 8 * 60 * 60;

const DAY_SETS = {
  all: [0, 1, 2, 3, 4, 5, 6],
  weekdays: [1, 2, 3, 4, 5],
};

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Minutes past midnight for 'HH:MM' (24h), or null. */
function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}

/** Day of week and minute of day of `nowMs` in `zone`, or null. */
function zonedClock(nowMs, zone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
    }).formatToParts(new Date(nowMs));
    const get = (type) => parts.find((p) => p.type === type)?.value;
    const day = WEEKDAY_INDEX[get('weekday')];
    const h = Number(get('hour'));
    const m = Number(get('minute'));
    if (day === undefined || !Number.isFinite(h) || !Number.isFinite(m)) return null;
    return { day, minute: h * 60 + m };
  } catch {
    return null;
  }
}

/** '6:00pm' from minutes past midnight — the way Dane reads a clock. */
function clockText(minute) {
  const h24 = Math.floor(minute / 60) % 24;
  const m = minute % 60;
  const half = h24 < 12 ? 'am' : 'pm';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return m ? `${h12}:${String(m).padStart(2, '0')}${half}` : `${h12}${half}`;
}

/** 'Oct 11 2:50am MT' for an instant — how a stand-down's end is shown. */
function instantText(ms, zone = DEFAULT_ZONE) {
  try {
    const s = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
    }).format(new Date(ms));
    return `${s.replace(/\s?([AP])M$/, (_, x) => `${x.toLowerCase()}m`).replace(',', '')} MT`;
  } catch {
    return new Date(ms).toISOString();
  }
}

/**
 * Turn a window description into a checked one, or say why it is not one.
 * Returns { window } or { window: null, note } — never throws.
 */
function normalizeWindow(raw) {
  if (raw === null || raw === undefined) return { window: null, note: '' };
  if (typeof raw !== 'object') return { window: null, note: `the quiet window is not an object (${JSON.stringify(raw)}) — ignoring it` };
  const days = String(raw.days || 'all');
  const start = minutesOf(raw.start);
  const end = minutesOf(raw.end);
  const zone = String(raw.zone || DEFAULT_ZONE);
  if (!DAY_SETS[days]) return { window: null, note: `the quiet window's days "${days}" is not "weekdays" or "all" — ignoring it` };
  if (start === null || end === null) {
    return { window: null, note: `the quiet window's hours ("${raw.start}"–"${raw.end}") are not HH:MM — ignoring it` };
  }
  if (start === end) return { window: null, note: 'the quiet window starts and ends at the same minute — ignoring it' };
  if (!zonedClock(Date.now(), zone)) return { window: null, note: `the quiet window names a zone this machine cannot resolve ("${zone}") — ignoring it` };
  return { window: { days, start, end, zone }, note: '' };
}

/**
 * Read the policy file's text. Absent → the committed default. Unreadable →
 * the committed default too, with a note: failure-open.
 *
 * @param {string|null} text  the file's contents, or null when it does not exist
 */
function readPolicy(text) {
  if (text === null || text === undefined) {
    return { ...normalizeWindow(DEFAULT_QUIET_WINDOW), source: 'default' };
  }
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (err) {
    return { window: null, source: 'file', note: `the policy file is not valid JSON (${err.message}) — running as if it had no quiet window` };
  }
  if (!parsed || typeof parsed !== 'object' || !('quietWindow' in parsed)) {
    return { window: null, source: 'file', note: 'the policy file has no "quietWindow" key — running as if it had no quiet window' };
  }
  return { ...normalizeWindow(parsed.quietWindow), source: 'file' };
}

/**
 * Is `nowMs` inside the window, and if so how long until it ends?
 * Returns { inside: false } or { inside: true, secondsLeft, endText }.
 * A window may cross midnight (start 22:00, end 06:00).
 */
function windowState(window, nowMs) {
  if (!window) return { inside: false };
  const now = zonedClock(nowMs, window.zone);
  if (!now) return { inside: false };
  const days = DAY_SETS[window.days];
  const crosses = window.end < window.start;
  let inside;
  if (!crosses) {
    inside = days.includes(now.day) && now.minute >= window.start && now.minute < window.end;
  } else if (now.minute >= window.start) {
    inside = days.includes(now.day); // the evening half belongs to today
  } else {
    inside = now.minute < window.end && days.includes((now.day + 6) % 7); // the morning half belongs to yesterday
  }
  if (!inside) return { inside: false };
  let left = window.end - now.minute;
  if (left <= 0) left += 24 * 60;
  return { inside: true, secondsLeft: left * 60, endText: `${clockText(window.end)} MT` };
}

/**
 * Read the stand-down marker's text.
 * Returns { marker: { untilMs, setBy, reason } } or { marker: null, note }.
 */
function readMarker(text) {
  if (text === null || text === undefined) return { marker: null, note: '' };
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (err) {
    return { marker: null, note: `the stand-down marker is not valid JSON (${err.message}) — ignoring it` };
  }
  const untilMs = Date.parse(String(parsed?.until || ''));
  if (!Number.isFinite(untilMs)) {
    return { marker: null, note: `the stand-down marker's "until" (${JSON.stringify(parsed?.until)}) is not a time — ignoring it` };
  }
  return {
    marker: {
      untilMs,
      setBy: String(parsed.setBy || 'an unnamed lane'),
      reason: String(parsed.reason || ''),
      account: typeof parsed.account === 'string' ? parsed.account.trim() : '',
      allOut: parsed.allOut === true,
    },
    note: '',
  };
}

/**
 * THE VERDICT: may this lane start a pass now?
 *
 *   run         yes. `notes` lists anything that could not be read.
 *   stand-down  a lane recorded a usage limit that has not reset yet.
 *   quiet       inside Dane's quiet window.
 *
 * A stand-down outranks the window: it is the harder fact (the door is shut
 * for everybody, Dane included), and it names a time the window does not.
 *
 * `sleepSeconds` is how long to wait before asking again — the time left,
 * capped at RECHECK_SECONDS so an edited file is noticed.
 *
 * @param {object} opts
 * @param {string|null} opts.policyText  loops.policy contents, null if absent
 * @param {string|null} opts.markerText  loops.standdown contents, null if absent
 * @param {string} [opts.account]  the account the Claude switch names now ('' = unknown)
 * @param {boolean} [opts.paid]  the paid API key may be used (SP-891): a stand-down written because every plan account is out does not hold this pass
 * @param {number} opts.nowMs
 *
 * A usage-limit pause records the account the pass signed in with. When the
 * switch now names a different one, the limit that closed the door is not the
 * limit this account faces: the verdict is `run` with `lift: true`, and the
 * caller removes the file (SP-640). A pause with no account, a matching
 * account, or an unreadable switch is held as before.
 */
function policyVerdict({ policyText = null, markerText = null, nowMs, account = '', paid = false } = {}) {
  const notes = [];
  const policy = readPolicy(policyText);
  if (policy.note) notes.push(policy.note);
  const { marker, note: markerNote } = readMarker(markerText);
  if (markerNote) notes.push(markerNote);
  let lift = {};

  if (marker) {
    const left = Math.ceil((marker.untilMs - nowMs) / 1000);
    if (left > MAX_STAND_DOWN_SECONDS) {
      notes.push(`the stand-down marker (set by ${marker.setBy}) runs to ${instantText(marker.untilMs)}, past the `
        + `${MAX_STAND_DOWN_SECONDS / 3600}h sanity cap — ignoring it rather than silencing every lane on a guess`);
    } else if (left > 0) {
      const now = String(account || '').trim();
      if (paid && marker.allOut) {
        // Every plan account is out, and the caller has found the paid key
        // usable (SP-891): this marker does not hold a pass on the key. The
        // file stays, so switching the key off brings the pause back.
        notes.push(`every plan account is out until ${instantText(marker.untilMs)}, but the paid API key may be used, so this pass is not held`);
      } else if (marker.account && now && marker.account !== now) {
        lift = {
          lift: true,
          liftLine: `lifted the usage-limit stand-down set on account ${marker.account} (until ${instantText(marker.untilMs)}): the switch now names account ${now}`,
        };
      } else return {
        action: 'stand-down',
        sleepSeconds: Math.min(left, RECHECK_SECONDS),
        line: `standing down until ${instantText(marker.untilMs)} (set by ${marker.setBy}) — not starting a pass`,
        notes,
      };
    }
    // left <= 0: stale — the limit it recorded is over. Ignored silently,
    // because a stale marker is the normal state the morning after.
  }

  const w = windowState(policy.window, nowMs);
  if (w.inside) {
    return {
      action: 'quiet',
      sleepSeconds: Math.min(w.secondsLeft, RECHECK_SECONDS),
      line: `quiet window until ${w.endText} — not starting a pass (Dane's share of the Claude limit)`,
      ...lift,
      notes,
    };
  }
  return { action: 'run', sleepSeconds: 0, line: '', ...lift, notes };
}

/** One line describing the rule, for `--status`. */
function describePolicy({ policyText = null, markerText = null, nowMs } = {}) {
  const policy = readPolicy(policyText);
  const w = policy.window;
  const where = policy.source === 'file' ? 'from the project loops.policy file' : 'the committed default';
  const windowText = w
    ? `quiet ${clockText(w.start)}–${clockText(w.end)} MT ${w.days === 'weekdays' ? 'weekdays' : 'every day'} (${where})`
    : `no quiet window (${where})`;
  const v = policyVerdict({ policyText, markerText, nowMs });
  const nowText = v.action === 'run' ? 'may start a pass now' : v.line.replace(/ — not starting a pass.*$/, '');
  const extra = v.notes.length ? ` — NOTE: ${v.notes.join('; ')}` : '';
  return `policy:   ${windowText}; ${nowText}${extra}`;
}

/**
 * The marker a lane writes when a usage limit stops it. Returns the JSON text
 * to write, or null when an existing marker already runs as late or later —
 * a lane must never SHORTEN another lane's stand-down.
 *
 * @param {object} opts
 * @param {string} opts.lane          e.g. 'starcaster/loop-build'
 * @param {number} opts.sleepSeconds  what the guard said to sleep
 * @param {string} [opts.reason]
 * @param {string|null} [opts.existingText]
 * @param {string} [opts.account]     the Claude account the pass signed in with; none = no key written
 * @param {number} opts.nowMs
 */
function standDownText({ lane, sleepSeconds, reason = '', existingText = null, nowMs, account = '', allOut = false } = {}) {
  const secs = Number(sleepSeconds);
  if (!Number.isFinite(secs) || secs <= 0) return null;
  const untilMs = nowMs + Math.min(secs, MAX_STAND_DOWN_SECONDS) * 1000;
  const { marker } = readMarker(existingText);
  let writeUntilMs = untilMs;
  const believable = marker != null && marker.untilMs - nowMs <= MAX_STAND_DOWN_SECONDS * 1000;
  // Every plan account is still out while a stand-down that says so is in
  // force, so one that replaces it keeps the mark; without it the paid key
  // would be blocked (SP-891).
  const everyOut = allOut || (believable && marker.allOut && marker.untilMs > nowMs);
  if (believable && marker.untilMs >= untilMs) {
    // A later stand-down is already on file. Nothing to write, unless this one
    // carries the every-plan-account-out mark (SP-891) the later one lacks:
    // then the later time stays and the mark is added.
    if (!allOut || marker.allOut) return null;
    writeUntilMs = marker.untilMs;
  }
  const body = {
    until: new Date(writeUntilMs).toISOString(),
    setBy: String(lane || 'an unnamed lane'),
    reason: String(reason || '').replace(/\s+/g, ' ').trim(),
    writtenAt: new Date(nowMs).toISOString(),
  };
  const acct = String(account || '').trim();
  if (acct) body.account = acct;
  if (everyOut) body.allOut = true;
  return `${JSON.stringify(body, null, 2)}\n`;
}

// ---------------------------------------------------------------------------
// Which Claude account a pass signs in with (SP-641). One record per project
// remembers which accounts a usage limit closed and until when, so a lane
// moves to the next account with quota and pauses only when every account is
// out. Account names are matched without regard to case (a token's key is
// upper-cased). The record holds names and times, never a token.
// ---------------------------------------------------------------------------

/** Account names from the Doppler key names, deduplicated, lower-cased. */
function accountsFromKeys(keys, prefix = 'CLAUDE_CODE_OAUTH_TOKEN_') {
  const seen = new Set();
  for (const k of keys || []) {
    const key = String(k || '').trim();
    if (!key.startsWith(prefix) || key.length === prefix.length) continue;
    seen.add(key.slice(prefix.length).toLowerCase());
  }
  return [...seen].sort();
}

/** The record's text as { record } or { record: null, note } (absent = empty record). */
function readAccountRecord(text) {
  if (text === null || text === undefined) return { record: { out: {}, models: {}, resets: {}, inUse: '', switchSeen: '' }, note: '' };
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch (err) {
    return { record: null, note: `the account record is not valid JSON (${err.message}) — using the switch's account as before` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { record: null, note: "the account record is not an object — using the switch's account as before" };
  }
  const out = {};
  for (const [name, until] of Object.entries(parsed.out && typeof parsed.out === 'object' ? parsed.out : {})) {
    if (Number.isFinite(Date.parse(String(until)))) out[String(name).toLowerCase()] = String(until);
  }
  // Model marks (SP-762): { account: { family: until } }, apart from `out`. A
  // record written before them has none; code that does not know them simply
  // never reads or keeps them.
  const models = {};
  for (const [name, marks] of Object.entries(parsed.models && typeof parsed.models === 'object' ? parsed.models : {})) {
    if (!marks || typeof marks !== 'object') continue;
    for (const [family, until] of Object.entries(marks)) {
      if (!Number.isFinite(Date.parse(String(until)))) continue;
      const who = String(name).toLowerCase();
      models[who] = { ...(models[who] || {}), [String(family).toLowerCase()]: String(until) };
    }
  }
  // The real reset of a model mark held back by the 8-hour ceiling: what the
  // sentence says, while `models` holds when the lane tries again.
  const resets = {};
  for (const [name, marks] of Object.entries(parsed.resets && typeof parsed.resets === 'object' ? parsed.resets : {})) {
    if (!marks || typeof marks !== 'object') continue;
    for (const [family, until] of Object.entries(marks)) {
      if (!Number.isFinite(Date.parse(String(until)))) continue;
      const who = String(name).toLowerCase();
      resets[who] = { ...(resets[who] || {}), [String(family).toLowerCase()]: String(until) };
    }
  }
  return {
    record: {
      out,
      models,
      resets,
      inUse: typeof parsed.inUse === 'string' ? parsed.inUse : '',
      switchSeen: typeof parsed.switchSeen === 'string' ? parsed.switchSeen : '',
    },
    note: '',
  };
}

function accountRecordText(record) {
  // `models` is written only while a mark is held, so a record that never saw
  // a model limit is byte for byte what it was before SP-762.
  const body = { out: record.out, inUse: record.inUse, switchSeen: record.switchSeen };
  if (record.models && Object.keys(record.models).length) body.models = record.models;
  if (record.resets && Object.keys(record.resets).length) body.resets = record.resets;
  return `${JSON.stringify(body, null, 2)}\n`;
}

/** The model marks whose reset has not passed. */
function stillMarked(record, nowMs) {
  const models = {};
  for (const [name, marks] of Object.entries(record.models || {})) {
    for (const [family, until] of Object.entries(marks)) {
      if (Date.parse(until) > nowMs) models[name] = { ...(models[name] || {}), [family]: until };
    }
  }
  return models;
}

/** The real resets of the marks still held (a reset passed with its mark). */
function stillReset(record, nowMs) {
  const resets = {};
  for (const [name, marks] of Object.entries(record.resets || {})) {
    for (const [family, until] of Object.entries(marks)) {
      if (Date.parse(until) > nowMs && markedUntil(record, name, family) > nowMs) resets[name] = { ...(resets[name] || {}), [family]: until };
    }
  }
  return resets;
}

/**
 * What a lane waiting on `family` is told: when an account has it back. Where
 * the 8-hour ceiling held the retry short of the real reset, both are said, so
 * the reset is never misstated.
 */
function noModelSentence(record, first, family, accounts = [first.account]) {
  // The earliest real reset over all accounts, apart from the earliest next try.
  let real = Infinity;
  for (const a of accounts) {
    const t = Math.max(Date.parse(record.out[a]) || 0, Date.parse(record.resets?.[a]?.[family] || '') || 0, markedUntil(record, a, family));
    if (t < real) real = t;
  }
  if (Number.isFinite(real) && real > first.untilMs + 60 * 1000) {
    return `no Claude account has ${family} until ${instantText(real)}; the next try is ${instantText(first.untilMs)}`;
  }
  return `no Claude account has ${family} until ${instantText(first.untilMs)}`;
}

/** When `family` is held off `account` until, in ms, or 0 for not at all. */
function markedUntil(record, account, family) {
  const t = Date.parse(record.models?.[account]?.[family] || '');
  return Number.isFinite(t) ? t : 0;
}

/** The earliest instant any of `accounts` can run `family`: out and marks both ended. */
function firstUsable(record, accounts, family) {
  let best = null;
  for (const a of accounts) {
    const t = Math.max(Date.parse(record.out[a]) || 0, markedUntil(record, a, family));
    if (!best || t < best.untilMs) best = { account: a, untilMs: t };
  }
  return best;
}

/** The out marks whose reset has not passed. */
function stillOut(record, nowMs) {
  const out = {};
  for (const [name, until] of Object.entries(record.out)) if (Date.parse(until) > nowMs) out[name] = until;
  return out;
}

/** The preferred account (the switch's) first, the others in order of name. */
function accountOrder(accounts, switchAccount) {
  const sw = String(switchAccount || '').trim().toLowerCase();
  return [...accounts].sort((a, b) => (a === sw ? -1 : b === sw ? 1 : a < b ? -1 : a > b ? 1 : 0));
}

function earliestOut(out, accounts) {
  let best = null;
  for (const a of accounts) {
    const t = Date.parse(out[a]);
    if (!best || t < best.untilMs) best = { account: a, untilMs: t };
  }
  return best;
}

/**
 * Which account does the next pass use?
 *   kind 'use'      `account`, and `sentence` (empty unless it is not the preferred one)
 *   kind 'all-out'  every account is out: `account` resets first, at `untilMs`
 *   kind 'none'     no answer: use the switch's account as before (`note` says why)
 * `recordText` is the new record to write, or null when nothing changed.
 * A hand switch (the switch differs from the one last seen) clears that
 * account's out mark, so a switch always takes effect.
 */
function accountPick({ keys = [], switchAccount = '', recordText = null, nowMs, model = '' } = {}) {
  const accounts = accountsFromKeys(keys);
  const sw = String(switchAccount || '').trim();
  if (!sw || !accounts.includes(sw.toLowerCase())) return { kind: 'none', note: '', recordText: null };
  const { record, note } = readAccountRecord(recordText);
  if (!record) return { kind: 'none', note, recordText: null };
  // An empty switchSeen is "not seen yet" (account-out may have written the
  // record first), never a hand switch.
  if (record.switchSeen && record.switchSeen.toLowerCase() !== sw.toLowerCase()) {
    delete record.out[sw.toLowerCase()];
    // The model marks too (SP-762): a hand switch always wins.
    delete record.models[sw.toLowerCase()];
    delete record.resets[sw.toLowerCase()];
  }
  record.out = stillOut(record, nowMs);
  record.models = stillMarked(record, nowMs);
  record.resets = stillReset(record, nowMs);
  record.switchSeen = sw;
  const order = accountOrder(accounts, sw);
  const show = (a) => (a === sw.toLowerCase() ? sw : a);
  // With a model (SP-762) an account holding a mark for it is skipped too, and
  // only for a caller that names one; the mark never puts it in `out`.
  const family = String(model || '').trim().toLowerCase();
  const lacks = (a) => Boolean(family) && markedUntil(record, a, family) > nowMs;
  const free = order.find((a) => !record.out[a] && !lacks(a));
  if (!free && order.some((a) => !record.out[a])) {
    // Some account has quota, but none has this model.
    const first = firstUsable(record, order, family);
    record.inUse = show(order.find((a) => !record.out[a]));
    return {
      kind: 'no-model',
      model: family,
      untilMs: first.untilMs,
      seconds: Math.max(1, Math.ceil((first.untilMs - nowMs) / 1000)),
      sentence: noModelSentence(record, first, family, order),
      recordText: accountRecordText(record),
    };
  }
  if (!free) {
    const first = earliestOut(record.out, order);
    record.inUse = show(first.account);
    return {
      kind: 'all-out',
      account: show(first.account),
      untilMs: first.untilMs,
      sentence: `every Claude account is out; the lanes pause until ${instantText(first.untilMs)}, when account ${show(first.account)} resets`,
      recordText: accountRecordText(record),
    };
  }
  record.inUse = show(free);
  const out = order.find((a) => record.out[a]);
  const noModel = order.find((a) => !record.out[a] && lacks(a));
  let sentence = free !== sw.toLowerCase() && out ? `account ${show(out)} is out until ${instantText(Date.parse(record.out[out]))}` : '';
  if (!sentence && noModel) sentence = `account ${show(noModel)} has no ${family} until ${instantText(markedUntil(record, noModel, family))}`;
  return { kind: 'use', account: show(free), sentence, recordText: accountRecordText(record) };
}

/**
 * A usage limit closed a pass on `account` for `seconds`: mark it out, then say
 * whether another account is still in.
 *   kind 'rolled'   another account has quota: write no stand-down
 *   kind 'all-out'  every account is out: stand down `seconds` (to the earliest reset)
 *   kind 'unknown'  no account list or an unreadable record: stand down as before
 */
function accountOut({ keys = [], account = '', seconds = 0, recordText = null, nowMs } = {}) {
  const name = String(account || '').trim().toLowerCase();
  const secs = Number(seconds);
  if (!name || !Number.isFinite(secs) || secs <= 0) return { kind: 'unknown', recordText: null, note: '' };
  const { record, note } = readAccountRecord(recordText);
  if (!record) return { kind: 'unknown', recordText: null, note };
  record.out = stillOut(record, nowMs);
  const until = nowMs + Math.min(secs, MAX_STAND_DOWN_SECONDS) * 1000;
  if (!record.out[name] || Date.parse(record.out[name]) < until) record.out[name] = new Date(until).toISOString();
  const accounts = accountsFromKeys(keys);
  const text = accountRecordText(record);
  if (!accounts.includes(name)) return { kind: 'unknown', recordText: text, note: '' };
  const free = accounts.find((a) => !record.out[a]);
  if (free) {
    return { kind: 'rolled', recordText: text, sentence: `account ${name} is out until ${instantText(until)}; the next pass uses another account`, note: '' };
  }
  const first = earliestOut(record.out, accounts);
  return {
    kind: 'all-out',
    recordText: text,
    seconds: Math.max(1, Math.ceil((first.untilMs - nowMs) / 1000)),
    sentence: `every Claude account is out; the lanes pause until ${instantText(first.untilMs)}, when account ${first.account} resets`,
    note: '',
  };
}

/**
 * A usage limit named ONE model (SP-762) and closed a pass on `account`: hold
 * that model off that account until it resets, and nothing else. The account is
 * not marked out, so the lanes on other models, and the tracker's own Claude
 * runs, go on using it. The same 8-hour ceiling as an account's applies.
 *   kind 'rolled'    another account still has the model: the next pass uses it
 *   kind 'no-model'  none has: `seconds` until the first one will
 *   kind 'unknown'   no account to mark, or an unreadable record: the caller
 *                    sleeps this lane alone until the reset
 */
function modelOut({ keys = [], account = '', model = '', seconds = 0, recordText = null, nowMs } = {}) {
  const name = String(account || '').trim().toLowerCase();
  const family = String(model || '').trim().toLowerCase();
  const secs = Number(seconds);
  if (!name || !family || !Number.isFinite(secs) || secs <= 0) return { kind: 'unknown', recordText: null, note: '' };
  const { record, note } = readAccountRecord(recordText);
  if (!record) return { kind: 'unknown', recordText: null, note };
  record.out = stillOut(record, nowMs);
  record.models = stillMarked(record, nowMs);
  record.resets = stillReset(record, nowMs);
  const accounts = accountsFromKeys(keys);
  if (!accounts.includes(name)) return { kind: 'unknown', recordText: null, note: '' };
  const until = nowMs + Math.min(secs, MAX_STAND_DOWN_SECONDS) * 1000;
  const reset = nowMs + secs * 1000;
  if (markedUntil(record, name, family) < until) {
    record.models[name] = { ...(record.models[name] || {}), [family]: new Date(until).toISOString() };
    // The retry may come before the reset (the ceiling): keep the reset to say.
    if (reset > until + 60 * 1000) record.resets[name] = { ...(record.resets[name] || {}), [family]: new Date(reset).toISOString() };
    else if (record.resets[name]) delete record.resets[name][family];
  }
  const text = accountRecordText(record);
  const has = accounts.find((a) => !record.out[a] && markedUntil(record, a, family) <= nowMs);
  if (has) {
    return { kind: 'rolled', recordText: text, sentence: `account ${name} has no ${family} until ${instantText(Math.max(until, reset))}; the next pass uses another account`, note: '' };
  }
  const first = firstUsable(record, accounts, family);
  return {
    kind: 'no-model',
    recordText: text,
    seconds: Math.max(1, Math.ceil((first.untilMs - nowMs) / 1000)),
    sentence: noModelSentence(record, first, family, accounts),
    note: '',
  };
}

module.exports = {
  accountsFromKeys,
  readAccountRecord,
  accountPick,
  accountOut,
  modelOut,
  DEFAULT_ZONE,
  DEFAULT_QUIET_WINDOW,
  RECHECK_SECONDS,
  MAX_STAND_DOWN_SECONDS,
  readPolicy,
  readMarker,
  windowState,
  policyVerdict,
  describePolicy,
  standDownText,
  instantText,
};
