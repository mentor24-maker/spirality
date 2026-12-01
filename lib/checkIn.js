'use strict';

/**
 * The outside check-in: a watcher that does not run on the machine it watches
 * (SP-450).
 *
 * WHY THIS EXISTS. Every alarm the loop raises, the heartbeat's and the text
 * messages both, is sent by the tracker on the one machine the loop runs on.
 * If that machine loses power, its network or its disk, or the tracker stops,
 * nothing is sent at all, and silence looks like "all quiet". So on every
 * relay wake the heartbeat also pings an outside check-in service (a
 * "dead-man's switch"): a service that expects a ping every so often and
 * texts or emails Dane when the pings stop. Silence then raises the alarm
 * from outside, where the machine's troubles cannot reach.
 *
 * WHEN IT PINGS. Only with --check (a read-only run pings nothing); only from
 * the tracker's home project (one machine, one check-in, the same rule the
 * disk check uses); and only when the tracker answered this wake (its
 * Settings page read back). A stopped tracker therefore stops the pings too,
 * and the outside service says so: the one failure every other alarm here
 * would have to report through the thing that failed.
 *
 * THE ADDRESS IS A SECRET. Anyone holding it can ping in Dane's name and hide
 * an outage, so it lives in Doppler under the key the project config names
 * (`checkInUrlKey`), and nothing here, in the heartbeat or in a test ever
 * prints it. Lines name the key, never the value.
 *
 * Pure: nothing here touches the network, Doppler or the clock. The caller
 * passes in what it found, and prints the lines this returns.
 */

/** The longest the ping may take, in milliseconds, before it counts as failed. */
const PING_TIMEOUT_MS = 10_000;

/** The key in Doppler when the project config names none (lib/projectConfig.mjs `checkInUrlKey`). */
const DEFAULT_KEY = 'CHECKIN_URL';

/**
 * Whether this run should ping: `{ ping: true }`, or `{ ping: false, line }`
 * with the one line saying why not.
 *
 *   own          true when this project is the tracker's home, false when
 *                not, or `{ problem }` when that could not be told
 *   homeSlug     the home project's slug, for the line saying who pings
 *   check        true for --check
 *   settingsOk   whether the tracker's Settings page read back this wake
 *   settingsWhy  why it did not, in words
 */
function checkInPlan({ own, homeSlug = null, check = false, settingsOk = false, settingsWhy = null } = {}) {
  if (own && own.problem) return { ping: false, line: `check-in: not sent (cannot tell which project is the tracker's home: ${own.problem})` };
  if (!own) return { ping: false, line: `check-in: sent by ${homeSlug || 'the tracker\'s home project'}'s relay, not this project's (one machine, one check-in)` };
  if (!check) return { ping: false, line: 'check-in: not sent (only a --check run pings)' };
  if (!settingsOk) {
    return { ping: false, line: `check-in: not sent (the tracker did not answer this wake${settingsWhy ? `: ${settingsWhy}` : ''}), so the outside service will raise its alarm if this lasts` };
  }
  return { ping: true };
}

/**
 * The line for a ping's result: `{ ok: true }`, `{ missing: true }` (no
 * address under the key), or `{ ok: false, why }`. `why` must already be
 * free of the address; this adds nothing from the result but `why`.
 */
function checkInLine(result, { key = DEFAULT_KEY } = {}) {
  if (result && result.ok) return 'check-in: pinged';
  if (result && result.missing) return `check-in: not set up (no ${key} in Doppler)`;
  return `check-in: FAILED (${(result && result.why) || 'no reason given'})`;
}

/**
 * Why a fetch failed, in words that can never hold the address: the
 * timeout, an HTTP status, or the error's code. A fetch error's message can
 * name the host, so only codes and statuses are read from it.
 */
function pingFailureWhy({ status = null, error = null, timeoutMs = PING_TIMEOUT_MS } = {}) {
  if (status != null) return `the service answered HTTP ${status}`;
  if (!error) return 'no answer';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return `no answer within ${timeoutMs / 1000} seconds`;
  const code = (error.cause && error.cause.code) || error.code;
  return code ? `the request failed: ${code}` : 'the request failed';
}

/**
 * Whether `value` is an address the ping may use: https only, so the secret
 * never crosses the network in the clear. Answers `{ ok }` or `{ ok: false,
 * why }`, the why never holding the value.
 */
function checkAddress(value) {
  let url;
  try { url = new URL(String(value)); } catch { return { ok: false, why: 'the address in Doppler is not a web address' }; }
  if (url.protocol !== 'https:') return { ok: false, why: 'the address in Doppler is not an https:// address' };
  return { ok: true };
}

module.exports = { PING_TIMEOUT_MS, DEFAULT_KEY, checkInPlan, checkInLine, pingFailureWhy, checkAddress };
