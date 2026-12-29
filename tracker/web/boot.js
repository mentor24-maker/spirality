/**
 * Watches the page start. app.mjs and the files it imports draw everything,
 * errors included, so when one of them does not load (the tracker restarts
 * after every merge) nothing was left to replace "Loading…". This file is a
 * plain script of its own, loaded first, so it still runs then: it reloads
 * the page once by itself, and if that does not help says so.
 */
(() => {
  /** How long the page's files may take to load. */
  const START_WITHIN_MS = 30_000;
  /** Long enough for a restarting tracker to be back. */
  const RELOAD_AFTER_MS = 3_000;
  /** A second failure this soon after a reload is told, not reloaded again. */
  const RELOAD_AGAIN_AFTER_MS = 120_000;
  const KEY = 'tracker-start-reloaded';
  let failed = false;

  const started = () => document.documentElement.dataset.started === 'yes';

  /** Note that the page reloads itself now; false when it just did, or when that cannot be kept (it could then reload for ever). */
  const mayReload = () => {
    try {
      const last = Number(sessionStorage.getItem(KEY) ?? 0);
      if (Date.now() - last < RELOAD_AGAIN_AFTER_MS) return false;
      sessionStorage.setItem(KEY, String(Date.now()));
      return true;
    } catch { return false; }
  };

  const fail = () => {
    if (failed || started()) return;
    failed = true;
    if (mayReload()) {
      setTimeout(() => location.reload(), RELOAD_AFTER_MS);
      return;
    }
    const line = document.createElement('p');
    line.className = 'error';
    line.setAttribute('role', 'alert');
    line.textContent = 'The page did not finish loading. Reload it to try again.';
    document.getElementById('main')?.replaceChildren(line);
  };

  // A script's load error does not bubble, so it is caught on the way down.
  window.addEventListener('error', (e) => { if (e.target instanceof HTMLScriptElement) fail(); }, true);
  setTimeout(fail, START_WITHIN_MS);
})();
