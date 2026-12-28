/**
 * The Database Setup tab on the Settings page (SP-824): every SQL file a
 * loop's card handed to Dane to run, grouped by project.
 *
 * The files are read out of the cards themselves, never kept anywhere else:
 * a loop-written comment (a machine author, never a delegate or a person) that
 * holds the card's "NEEDED FROM DANE:" banner. Only that part is read, so his
 * own words, a card's fenced or quoted words and a plain loop comment never
 * add a row. A file in a run block (DOCTRINE 6.5) has a link to its commit; a
 * file only named in a card's words has none and says so. Nothing here says a
 * file has run: nothing records that (SP-825 adds the record).
 *
 * Three parts, so tests and the demo never call GitHub:
 *
 *   - handoffsFromCard(): one comment's files, `{ blocks, named }`.
 *   - sqlHandoffsOf(): the list the tab draws, for the projects a reader may see.
 *   - ghFileText(): the real read of one listed file's SQL, through `gh`
 *     (some projects' repositories are private), the way tracker/codeSize.mjs
 *     reads GitHub. A failed read is null, never an empty file.
 */
import { execFile } from 'node:child_process';
import { fenceLines, findSqlFiles, sqlBlocks } from '../scripts/lib/operatorCard.mjs';
import { PRODUCTION_SQL_CHECK, reportIsStale } from '../lib/healthReport.mjs';
import { commentAuthorOf } from './pageData.mjs';

/** The banner line a card's ask part starts on. */
const BANNER = /^NEEDED FROM [^:\n]+:/;

/** How long one `gh` call may take before it counts as a failed read. */
const GH_TIMEOUT_MS = 15_000;
/** The largest SQL file the tab will copy: 5 MB. */
const MAX_SQL_BYTES = 5 * 1024 * 1024;

const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const COMMIT = /^[0-9a-f]{7,40}$/i;

const decode = (path) => {
  try { return decodeURIComponent(path); } catch { return path; }
};

/**
 * A stored card has every banner line wrapped in `**`: strip a wrapping pair
 * from each line so the run blocks read as they were written.
 */
function unwrapLines(body) {
  return String(body || '').split('\n').map((line) => {
    const t = line.trim();
    return /^\*\*[\s\S]+\*\*$/.test(t) ? t.slice(2, -2).trim() : line;
  });
}

/**
 * The files one comment hands over: `{ blocks, named }`. `blocks` are the run
 * blocks (`{ file, link, repo, ref }`, the file decoded); `named` are the
 * files only named in the words, with no block. Both empty for a comment with
 * no card banner outside a fence.
 */
export function handoffsFromCard(body) {
  const lines = unwrapLines(body);
  const at = fenceLines(lines.join('\n')).findIndex(({ line, role }) => role === 'prose' && BANNER.test(line.trim()));
  if (at < 0) return { blocks: [], named: [] };
  // A quoted line (`> ...`) is somebody else's words.
  const needed = lines.slice(at).filter((line) => !/^\s*>/.test(line)).join('\n');
  const blocks = sqlBlocks(needed).map((b) => ({ ...b, file: decode(b.file) }));
  const covered = blocks.map((b) => b.file);
  const named = findSqlFiles(needed).map(decode).filter((f) => !covered.some((c) => c === f || c.endsWith(`/${f}`)));
  return { blocks, named };
}

/** A file's name without its folder. */
const baseName = (path) => path.split('/').pop();

/**
 * The address the Open Supabase link goes to: the project's own address, and
 * for one that names only the project, its SQL editor.
 */
export function supabaseOpenUrl(address) {
  if (!address) return null;
  try {
    const u = new URL(address);
    if (/^\/dashboard\/project\/[^/]+\/?$/.test(u.pathname)) u.pathname = `${u.pathname.replace(/\/$/, '')}/sql/new`;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * One project's production line from its "Production SQL" health report: its
 * state, note and time, `stale` when the check has stopped reporting, or null
 * when the project has no such report.
 */
function productionLine(reports, now) {
  const r = reports.find((x) => x.check === PRODUCTION_SQL_CHECK);
  if (!r) return null;
  return { state: r.state, note: r.note, at: r.at, stale: reportIsStale(r, now) };
}

/**
 * The tab's list: `{ projects: [{ slug, name, supabaseUrl, openUrl, production,
 * files }] }` for each project in `only` (a Set of slugs, or null for all)
 * that has at least one file. A file is `{ path, name, linked, link, repo,
 * ref, ticket, ticketName, at }`, newest first; a file asked for twice is one
 * row with the newest card's link and ticket. A file only named in words has
 * `linked: false` and no link.
 */
export function sqlHandoffsOf(store, { only = null, now = Date.now() } = {}) {
  const visible = store.listProjects().filter((p) => only == null || only.has(p.slug));
  const slugs = new Set(visible.map((p) => p.slug));
  const kinds = new Map();
  const isLoop = (id) => {
    if (!kinds.has(id)) kinds.set(id, commentAuthorOf(store, id)?.kind === 'machine');
    return kinds.get(id);
  };
  const linked = new Map();
  const named = new Map();
  for (const c of store.sqlCardRows()) {
    if (!slugs.has(c.project) || !isLoop(c.author)) continue;
    const { blocks, named: words } = handoffsFromCard(c.body);
    const base = { ticket: c.ticket, ticketName: c.ticketName, at: c.createdAt, commentId: c.id };
    for (const b of blocks) {
      const key = `${c.project}\n${b.file}`;
      const had = linked.get(key);
      if (!had || c.id > had.commentId) linked.set(key, { project: c.project, path: b.file, linked: true, link: b.link, repo: b.repo, ref: b.ref, ...base });
    }
    for (const f of words) {
      const key = `${c.project}\n${f}`;
      const had = named.get(key);
      if (!had || c.id > had.commentId) named.set(key, { project: c.project, path: f, linked: false, link: null, repo: null, ref: null, ...base });
    }
  }
  const listed = (project) => [...linked.values()].filter((r) => r.project === project).map((r) => r.path);
  const rows = new Map(visible.map((p) => [p.slug, []]));
  for (const r of linked.values()) rows.get(r.project).push(r);
  for (const r of named.values()) {
    // A bare file name that matches a listed path is not a second row.
    if (listed(r.project).some((p) => p === r.path || p.endsWith(`/${r.path}`))) continue;
    rows.get(r.project).push(r);
  }
  const projects = [];
  for (const p of visible) {
    const files = rows.get(p.slug).sort((a, b) => b.commentId - a.commentId)
      .map(({ project: _project, commentId: _id, ...r }) => ({ ...r, name: baseName(r.path) }));
    if (!files.length) continue;
    projects.push({
      slug: p.slug, name: p.name,
      supabaseUrl: p.supabaseUrl ?? null, openUrl: supabaseOpenUrl(p.supabaseUrl),
      production: productionLine(store.healthReports(p.slug), now),
      files,
    });
  }
  return { projects };
}

/**
 * The one listed file a request names, or null: the project's list holds a
 * linked file with exactly this path and commit. Nothing off the list is ever
 * read, so a request cannot name another path, repository or commit.
 */
export function listedFile(list, slug, path, ref) {
  const project = list.projects.find((p) => p.slug === slug);
  return project?.files.find((f) => f.linked && f.path === path && f.ref === ref) ?? null;
}

/**
 * The real read of a listed file's SQL, through the `gh` command, at the
 * exact commit (or `main`) the card named. `run` stands in for execFile in
 * tests. Resolves to the file's text, or null on any failure (gh missing or
 * signed out, a private repository it cannot reach, a missing file, a
 * timeout, a file too big). It never rejects.
 */
export function ghFileText({ run = execFile, timeoutMs = GH_TIMEOUT_MS } = {}) {
  return ({ repo, path, ref }) => new Promise((resolve) => {
    const safePath = String(path ?? '');
    if (!REPO.test(String(repo ?? '')) || !(ref === 'main' || COMMIT.test(String(ref ?? '')))
      || !safePath || safePath.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      resolve(null);
      return;
    }
    const endpoint = `repos/${repo}/contents/${safePath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`;
    try {
      run('gh', ['api', '-H', 'Accept: application/vnd.github.raw', endpoint], { timeout: timeoutMs, encoding: 'utf8', maxBuffer: MAX_SQL_BYTES }, (err, stdout) => {
        const text = err ? null : String(stdout ?? '');
        resolve(text ? text : null);
      });
    } catch {
      resolve(null);
    }
  });
}
