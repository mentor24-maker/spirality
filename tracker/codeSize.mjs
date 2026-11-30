/**
 * How big a project's codebase is, for its Overview page (SP-441).
 *
 * The figure is GitHub's own count of the bytes of code per language on the
 * repository's default branch, `gh api repos/<owner>/<name>/languages`,
 * read through the same `gh` command the tracker already uses for pull
 * requests (tracker/prState.mjs). Another project is judged from its remote
 * main, never from a local checkout (DOCTRINE 6.26).
 *
 * Three parts, so tests and the demo never call GitHub:
 *
 *   - ghLanguages(): the real read. It answers `{ <language>: <bytes> }`, or
 *     null when the read failed. A failed read is null, never a zero.
 *   - codeSizeOf(): one answer as the page shows it: `{ state: 'read',
 *     bytes, languages }` with the top three languages and their share,
 *     `{ state: 'unread' }` for a failed read, `{ state: 'none' }` for a
 *     project with no repository.
 *   - codeSizeCache(): keeps each repository's answer for an hour, failures
 *     included, so the page does not ask GitHub on every load, and two loads
 *     at once share a single call.
 */
import { execFile } from 'node:child_process';

/** How long one answer is kept: an hour (SP-441). */
export const CODE_SIZE_KEEP_MS = 60 * 60_000;

/** How long one `gh` call may take before it counts as a failed read. */
const GH_TIMEOUT_MS = 5_000;

/** How many languages the page names. */
export const TOP_LANGUAGES = 3;

/** A GitHub repository as the store keeps it: `owner/name`, each GitHub's own characters. */
const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/**
 * A languages answer as this module keeps it: an object of language name to
 * a whole number of bytes, at least 0. Anything else is null.
 */
export function normalLanguages(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [name, bytes] of Object.entries(value)) {
    if (!name || !Number.isSafeInteger(bytes) || bytes < 0) return null;
    out[name] = bytes;
  }
  return out;
}

/**
 * The real read, through the `gh` command. `run` stands in for execFile in
 * tests. Resolves to `{ <language>: <bytes> }`, or null on any failure (gh
 * missing or signed out, GitHub unreachable, a timeout, an answer that does
 * not parse). It never rejects.
 */
export function ghLanguages({ run = execFile, timeoutMs = GH_TIMEOUT_MS } = {}) {
  return ({ repo }) => new Promise((resolve) => {
    if (!REPO.test(String(repo ?? ''))) { resolve(null); return; }
    try {
      run('gh', ['api', `repos/${repo}/languages`], { timeout: timeoutMs, encoding: 'utf8' }, (err, stdout) => {
        if (err) { resolve(null); return; }
        try { resolve(normalLanguages(JSON.parse(String(stdout)))); } catch { resolve(null); }
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * One answer as the Overview page shows it. `repo` is the project's
 * repository (null for none); `languages` is the read's answer (null when it
 * failed). The top languages are the largest first, a tie by name; each
 * share is its bytes over the total, 0 to 1.
 */
export function codeSizeOf(repo, languages) {
  if (!repo) return { state: 'none' };
  const kept = normalLanguages(languages);
  if (!kept) return { state: 'unread' };
  const all = Object.entries(kept).map(([name, bytes]) => ({ name, bytes }));
  const bytes = all.reduce((sum, l) => sum + l.bytes, 0);
  const top = all
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
    .slice(0, TOP_LANGUAGES)
    .map((l) => ({ ...l, share: bytes > 0 ? l.bytes / bytes : 0 }));
  return { state: 'read', bytes, languages: top };
}

/**
 * Keep each repository's answer for `keepMs`. `read({ repo })` resolves to a
 * languages answer or null; a read that throws or rejects counts as null.
 * `sizeOf(repo)` resolves to codeSizeOf's answer; a project with no
 * repository is never asked.
 */
export function codeSizeCache({ read, now = Date.now, keepMs = CODE_SIZE_KEEP_MS } = {}) {
  if (typeof read !== 'function') throw new TypeError('codeSizeCache needs a read function.');
  const kept = new Map();
  return {
    sizeOf(repo) {
      if (!repo) return Promise.resolve(codeSizeOf(null, null));
      const key = String(repo).toLowerCase();
      const at = now();
      const hit = kept.get(key);
      if (hit && at - hit.at < keepMs) return hit.answer;
      const answer = Promise.resolve()
        .then(() => read({ repo }))
        .then((languages) => codeSizeOf(repo, languages), () => codeSizeOf(repo, null));
      kept.set(key, { at, answer });
      return answer;
    },
  };
}
