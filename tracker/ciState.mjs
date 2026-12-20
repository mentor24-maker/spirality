/**
 * The newest check runs on a repository's `main`, from GitHub, for the
 * Reporting page's Main's Build row (tracker/diagnostics.mjs).
 *
 * Built like tracker/prState.mjs, in two parts, so tests and the demo never
 * call GitHub: ghMainRuns() is the real read through the `gh` command, and
 * mainRunsCache() keeps each answer for a minute, failures included, so a
 * page refresh calls GitHub at most once a minute per repository. A failed
 * read is null, never a guess.
 */
import { execFile } from 'node:child_process';

/** How long one answer is kept. */
export const CI_STATE_KEEP_MS = 60_000;

/** How long one `gh` call may take before it counts as a failed read. */
const GH_TIMEOUT_MS = 5_000;

/**
 * The real read. `run` stands in for execFile in tests. `readRuns({ repo })`
 * resolves to `[{ status, conclusion, createdAt, url }]`, or null on any
 * failure. It never rejects.
 */
export function ghMainRuns({ run = execFile, timeoutMs = GH_TIMEOUT_MS } = {}) {
  return ({ repo }) => new Promise((resolve) => {
    if (!repo) { resolve(null); return; }
    const args = ['run', 'list', '--repo', String(repo), '--branch', 'main', '--limit', '5', '--json', 'status,conclusion,createdAt,url'];
    try {
      run('gh', args, { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout) => {
        if (err) { resolve(null); return; }
        try {
          const runs = JSON.parse(String(stdout));
          resolve(Array.isArray(runs) ? runs : null);
        } catch { resolve(null); }
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Keep each repository's answer for `keepMs`; two reads of one at once share
 * a single call. `runsOf(repo)` resolves to the runs, or null.
 */
export function mainRunsCache({ read, now = Date.now, keepMs = CI_STATE_KEEP_MS } = {}) {
  if (typeof read !== 'function') throw new TypeError('mainRunsCache needs a read function.');
  const kept = new Map();
  return {
    runsOf(repo) {
      const key = String(repo).toLowerCase();
      const at = now();
      const hit = kept.get(key);
      if (hit && at - hit.at < keepMs) return hit.answer;
      const answer = Promise.resolve()
        .then(() => read({ repo }))
        .then((runs) => (Array.isArray(runs) ? runs : null), () => null);
      kept.set(key, { at, answer });
      return answer;
    },
  };
}
