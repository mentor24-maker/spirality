/**
 * Watches the page start. app.mjs and the files it imports draw everything,
 * errors included, so when one of them does not load (the tracker restarts
 * after every merge) nothing was left to replace "Loading…". This file is a
 * plain script of its own, so it still runs then (`async`, so the page never
 * waits for it): it waits for
 * the tracker to answer and reloads the page once by itself. If the tracker
 * does not come back, or the reload does not help, it says so. It never
 * reloads while the tracker is down: the browser would then show its own
 * error page in place of this one.
 */
(() => {
  /** How long the page's files may take to load. */
  const START_WITHIN_MS = 30_000;
  /** The wait before each try, how long a try may take, and how many: about a minute at most. */
  const TRY_EVERY_MS = 3_000;
  const TRY_TIMEOUT_MS = 2_000;
  const TRIES = 12;
  /** A second failure this soon after a first is told, not reloaded again. */
  const RELOAD_AGAIN_AFTER_MS = 120_000;
  const KEY = 'tracker-start-reloaded';
  let failed = false;

  const started = () => document.documentElement.dataset.started === 'yes';

  /** Note that the page reloads itself; false when it just did, or when that cannot be kept (it could then reload for ever). */
  const mayReload = () => {
    try {
      const last = Number(sessionStorage.getItem(KEY) ?? 0);
      if (Date.now() - last < RELOAD_AGAIN_AFTER_MS) return false;
      sessionStorage.setItem(KEY, String(Date.now()));
      return true;
    } catch { return false; }
  };

  /** Does the tracker answer now? Asked of this small file. */
  const answers = async () => {
    try {
      return (await fetch('/web/boot.js', { cache: 'no-store', signal: AbortSignal.timeout(TRY_TIMEOUT_MS) })).ok;
    } catch { return false; }
  };

  const tell = () => {
    const line = document.createElement('p');
    line.className = 'error';
    line.setAttribute('role', 'alert');
    line.textContent = 'The page did not finish loading. Reload it to try again.';
    document.getElementById('main')?.replaceChildren(line);
  };

  const fail = async () => {
    if (failed || started()) return;
    failed = true;
    if (!mayReload()) { tell(); return; }
    for (let tries = 0; tries < TRIES; tries += 1) {
      await new Promise((resolve) => { setTimeout(resolve, TRY_EVERY_MS); });
      const up = await answers();
      // Started late, while this waited: leave it, and whatever is typed on it, alone.
      if (started()) return;
      if (up) { location.reload(); return; }
    }
    tell();
  };

  /** Did a page script fail before this file ran? A browser that does not say (no `responseStatus`) leaves it to the timer below. */
  const failedAlready = () => performance.getEntriesByType('resource')
    .some((r) => r.name.startsWith(`${location.origin}/web/`) && r.name.endsWith('.mjs') && (r.responseStatus === 0 || r.responseStatus >= 400));

  // A script's load error does not bubble, so it is caught on the way down.
  window.addEventListener('error', (e) => { if (e.target instanceof HTMLScriptElement) fail(); }, true);
  setTimeout(fail, START_WITHIN_MS);
  if (failedAlready()) fail();
})();
