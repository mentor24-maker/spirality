/**
 * The Claude sign-in the tracker's own runs (title and next-task
 * suggestions) use, kept in step with the account switch in Doppler.
 *
 * The lanes read the switch on every pass; this does the same for the
 * tracker, at most once every few minutes, so a switch changed in Doppler
 * reaches the suggestions with no restart. `load` is loadClaudeToken (it
 * answers `{ token, line, unreadable }`). Never holds anything but the
 * token in memory and never logs it.
 */

/** How long a read is trusted before the next one. */
export const SIGN_IN_CACHE_MS = 3 * 60 * 1000;

export function createClaudeSignIn({ load, log = () => {}, now = Date.now, ttlMs = SIGN_IN_CACHE_MS }) {
  let current = null;
  let readAt = null;
  let lastLine = null;
  let inflight = null;

  // A line is written only when it differs from the last one.
  const say = (line) => { if (line !== lastLine) { lastLine = line; log(line); } };

  async function read() {
    let got;
    try { got = await load(); } catch (err) { got = { token: null, unreadable: true, line: `title and next-task suggestions: the sign-in read failed (${err?.message ?? err})` }; }
    readAt = now();
    if (got.unreadable && current) {
      // Doppler could not be asked: keep the last good token, and say so once.
      say('title and next-task suggestions: Doppler could not be read just now; the last good sign-in is kept until it can.');
      return { ...got, token: current, retry: false };
    }
    current = got.token ?? null;
    say(got.line);
    return got;
  }

  /** Reads now (or joins the read going on). Never rejects. */
  function refresh() {
    inflight ??= read().finally(() => { inflight = null; });
    return inflight;
  }

  return {
    refresh,
    /**
     * The token for a run starting now: what was last read, and a new read
     * started in the background when it is older than the cache time, so the
     * run after it follows the switch.
     */
    token() {
      if (readAt === null || now() - readAt >= ttlMs) refresh();
      return current;
    },
  };
}
