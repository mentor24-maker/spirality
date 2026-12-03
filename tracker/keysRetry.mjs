/**
 * Asking again, in the background, for keys the server could not read at
 * its start (SP-491).
 *
 * Run as a system service, the tracker starts at boot, and can ask Doppler
 * before Wi-Fi or DNS is up. It never waits for the network to start
 * serving: it starts with the email or the Claude sign-in off, and asks
 * again here, at growing gaps, for a bounded time (about a quarter hour in
 * all). `attempt` answers true once it has what it needs (or learned that
 * there is nothing to wait for), false to be asked again; a throw counts as
 * false. Every try that fails, and the giving up, is one log line.
 */

/** The gaps before each try: 15s, 30s, 1m, 2m, 4m, 8m. */
export const KEY_RETRY_DELAYS_MS = Object.freeze([15_000, 30_000, 60_000, 120_000, 240_000, 480_000]);

const unrefWait = (ms) => new Promise((done) => { setTimeout(done, ms).unref?.(); });

/** Resolves true once an attempt succeeded, false after the last one failed. Never rejects. */
export async function retryInBackground({ what, attempt, log = () => {}, delaysMs = KEY_RETRY_DELAYS_MS, wait = unrefWait }) {
  for (let i = 0; i < delaysMs.length; i += 1) {
    await wait(delaysMs[i]);
    let done = false;
    try { done = await attempt(); } catch (err) { log(`${what}: try ${i + 1} of ${delaysMs.length} failed (${err?.message ?? err}).`); continue; }
    if (done) return true;
    log(`${what}: try ${i + 1} of ${delaysMs.length}, Doppler still could not be read.`);
  }
  log(`${what}: gave up after ${delaysMs.length} tries; it stays off until the tracker restarts.`);
  return false;
}
