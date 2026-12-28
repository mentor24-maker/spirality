/**
 * worktreeFacts.mjs — what `stale-worktrees` reads about one worktree before it
 * may go (SP-662). lib/staleWorktrees.js decides; this only reads: git, lsof,
 * ps and du. It removes nothing. A reading that could not be taken comes back
 * null, and the decision keeps the folder on a null.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, realpathSync, statSync, lstatSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

const MAX = 256 * 1024 * 1024;
const run = (cmd, args, cwd, timeout) => spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: MAX, ...(timeout ? { timeout, killSignal: 'SIGKILL' } : {}) });
const git = (cwd, ...args) => run('git', args, cwd);
const out = (r) => (r.status === 0 ? String(r.stdout).trim() : null);

/** Ignored names any project can rebuild, so they never hold a folder. */
export const REBUILDABLE = Object.freeze(['node_modules', '.DS_Store', 'coverage']);

/**
 * `{ changed, ignored }` for one worktree: the uncommitted or untracked paths,
 * and the paths git ignores (a wholly ignored folder is one entry, ending in
 * "/"). `codes` is git's two-letter state for each `changed` path, in the same
 * order ("??" untracked, " M" edited). Null when git could not say.
 */
export function readFiles(path) {
  const r = run('git', ['-C', path, 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all']);
  if (r.status !== 0) return null;
  const changed = [];
  const codes = [];
  const ignored = [];
  const fields = String(r.stdout).split('\0');
  for (let i = 0; i < fields.length; i += 1) {
    const f = fields[i];
    if (!f) continue;
    const code = f.slice(0, 2);
    if (code === '!!') ignored.push(f.slice(3));
    else { changed.push(f.slice(3)); codes.push(code); }
    // A rename or copy is followed by the path it came from.
    if (/[RC]/.test(code)) i += 1;
  }
  return { changed, codes, ignored };
}

const segment = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/**
 * The ignored paths that are on neither REBUILDABLE nor `list`. An entry with
 * no "/" matches a file or folder of that name at any depth; one with a "/"
 * matches from the checkout's top, and everything under it. "*" stands for any
 * part of one name.
 */
export function offList(paths, list = []) {
  const rules = listRules([...REBUILDABLE, ...list]);
  return paths.filter((p) => !onRules(p, rules));
}

function listRules(list) {
  return list.map((entry) => {
    const parts = String(entry).replace(/\/+$/, '').replace(/^\//, '').split('/').map(segment);
    return { parts, anywhere: !String(entry).replace(/\/+$/, '').includes('/') };
  });
}

function onRules(p, rules) {
  const names = p.replace(/\/+$/, '').split('/');
  return rules.some((r) => (r.anywhere
    ? names.some((n) => r.parts[0].test(n))
    : r.parts.length <= names.length && r.parts.every((re, i) => re.test(names[i]))));
}

/**
 * The folders idle-worktree slimming may delete (SP-812): installed packages
 * and the build output of the common tools, named by tool and never by
 * project. A project adds its own with the manifest's `slimmableFolders`.
 * This is narrower than the clean-up's rebuildable list on purpose: a folder
 * that is only "ignored and rebuildable" (a link to a hosting project, say)
 * is not packages or build output, and `npm ci` does not bring it back.
 */
export const SLIMMABLE = Object.freeze(['node_modules', '.next', '.nuxt', '.turbo', '.svelte-kit']);

/** Whether the ignored path `p` is on SLIMMABLE or the project's own `list`. */
export function onSlimList(p, list = []) {
  return onRules(String(p), listRules([...SLIMMABLE, ...(Array.isArray(list) ? list : [])]));
}

/**
 * The commit under any clean merges of main on top of `head`: while the commit
 * is a merge of two parents, the second already on origin/main, and git makes
 * the same files from those two parents, step to the first parent. A merge
 * holding hand edits, or one that conflicted, stops the walk. Anything that
 * cannot be read stops it too, so the answer is then the commit itself. The
 * walk also stops at a commit `isPrHead` names: a pull request that itself
 * ends on a merge of main is matched there, not walked past.
 */
export function baseUnderCleanMerges(cwd, head, isPrHead = () => false) {
  let at = head;
  for (let i = 0; at && i < 10; i += 1) {
    if (isPrHead(at)) return at;
    const line = out(git(cwd, 'rev-list', '--parents', '-n', '1', at));
    const [, first, second, third] = line ? line.split(' ') : [];
    if (!second || third) return at;
    if (git(cwd, 'merge-base', '--is-ancestor', second, 'origin/main').status !== 0) return at;
    // Main's own merge commits are on main already: nothing to step under.
    if (git(cwd, 'merge-base', '--is-ancestor', at, 'origin/main').status === 0) return at;
    const made = out(git(cwd, 'merge-tree', '--write-tree', first, second));
    const kept = out(git(cwd, 'rev-parse', `${at}^{tree}`));
    if (!made || !kept || made !== kept) return at;
    at = first;
  }
  return at;
}

/**
 * How many commits under `base` are nowhere on GitHub: not in the pull
 * request's head, not on origin/main. (Other origin/* refs are not trusted:
 * they stay here after GitHub deletes the branch.) The pull request's head is fetched
 * when this checkout does not hold it (GitHub moved the branch). Null when it
 * could not be counted.
 */
export function missingFromGitHub(cwd, base, pr) {
  const tip = pr?.headRefOid;
  if (!base || !tip) return null;
  if (git(cwd, 'cat-file', '-e', `${tip}^{commit}`).status !== 0) git(cwd, 'fetch', '--quiet', 'origin', `refs/pull/${Number(pr.number)}/head`);
  const n = out(git(cwd, 'rev-list', '--count', base, `^${tip}`, '^origin/main'));
  return n !== null && /^\d+$/.test(n) ? Number(n) : null;
}

/** `lsof -F pcn` as `[{ pid, name, path }]`. */
export function parseLsof(text) {
  const files = [];
  let pid = 0;
  let name = '';
  for (const line of String(text).split('\n')) {
    if (line[0] === 'p') { pid = Number(line.slice(1)); name = ''; }
    else if (line[0] === 'c') name = line.slice(1);
    else if (line[0] === 'n') files.push({ pid, name, path: line.slice(1) });
  }
  return files;
}

/**
 * Every file a running program has open or is standing in (lsof), and every
 * program's command line (ps). Null when either could not be read, or lsof did
 * not list this very process, which means it did not really look.
 */
export function readPrograms() {
  const l = run('lsof', ['-n', '-P', '-w', '-F', 'pcn']);
  const p = run('ps', ['-axww', '-o', 'pid=,command=']);
  if (l.error || !l.stdout || p.status !== 0) return null;
  const files = parseLsof(l.stdout);
  if (!files.some((f) => f.pid === process.pid)) return null;
  const commands = String(p.stdout).split('\n').map((line) => /^\s*(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), command: m[2] }));
  return { files, commands };
}

/**
 * The first program using the folder `root`, as `name (process N)`; '' for
 * none; null when not read. A program whose name `skip` accepts is passed over.
 */
export function programUsing(programs, root, self = process.pid, skip = () => false) {
  if (!programs) return null;
  const under = `${root}/`;
  const open = programs.files.find((f) => f.pid !== self && !skip(f.name) && (f.path === root || f.path.startsWith(under)));
  if (open) return `${open.name || 'a program'} (process ${open.pid})`;
  const named = programs.commands.find((c) => c.pid !== self && !skip(c.command.split(' ')[0].split('/').pop()) && (c.command.includes(under) || `${c.command} `.includes(`${root} `)));
  if (named) return `${named.command.split(' ')[0].split('/').pop()} (process ${named.pid})`;
  return '';
}

/** Apple's virtual-machine host (what Colima runs under); lsof cuts its name short. */
export const isVirtualMachine = (name) => /^com\.apple\.Virtualization\./.test(String(name || ''));

/**
 * The host folders every container, running or stopped, mounts, from Docker.
 * Null when Docker could not be read (not installed, not running, odd answer).
 */
export const DOCKER_WAIT_MS = 10000;
export function readDockerMounts(waitMs = DOCKER_WAIT_MS) {
  // A silent Docker must not stall the clean-up: running out of time is "could not be read".
  const ids = run('docker', ['ps', '-aq'], undefined, waitMs);
  if (ids.error || ids.status !== 0) return null;
  const list = String(ids.stdout).split('\n').map((l) => l.trim()).filter(Boolean);
  if (list.length === 0) return [];
  const r = run('docker', ['inspect', ...list], undefined, waitMs);
  if (r.error || r.status !== 0) return null;
  try {
    const found = JSON.parse(r.stdout);
    if (!Array.isArray(found)) return null;
    return found.flatMap((c) => (Array.isArray(c?.Mounts) ? c.Mounts : []).map((m) => m?.Source).filter((x) => typeof x === 'string' && x));
  } catch { return null; }
}

const sameOrUnder = (path, root) => path === root || path.startsWith(`${root}/`);
const realOr = (p) => { try { return realpathSync(p); } catch { return p; } };

/**
 * The program that keeps `root` in use, or '' for none, or null when not read.
 * The virtual machine Colima runs holds a folder open whether or not a
 * container mounts it, so it counts only when Docker shows a container
 * (running or stopped) mounting a path in the folder, or Docker cannot be read.
 * `readMounts` is readDockerMounts, or a stand-in in tests.
 */
export function programBlocking(programs, root, readMounts = readDockerMounts, self = process.pid) {
  const any = programUsing(programs, root, self);
  if (!any) return any;
  const other = programUsing(programs, root, self, isVirtualMachine);
  if (other) return other;
  const mounts = readMounts();
  if (!Array.isArray(mounts)) return `${any}, and Docker could not be read to tell whether a container mounts it`;
  const mine = new Set([root, realOr(root)]);
  if (mounts.some((m) => [...mine].some((r) => sameOrUnder(m, r) || sameOrUnder(r, m) || sameOrUnder(realOr(m), r) || sameOrUnder(r, realOr(m))))) return `${any}, and a container mounts it`;
  return '';
}

const NEXT_BLOCKS = [
  ['<!-- BEGIN:nextjs-agent-rules -->', '<!-- END:nextjs-agent-rules -->'],
  ['<!-- BEGIN:nextjs-agent-feedback -->', '<!-- END:nextjs-agent-feedback -->'],
  ['<!-- BEGIN:nextjs-agent-upgrade -->', '<!-- END:nextjs-agent-upgrade -->'],
  ['<!-- NEXT-AGENTS-MD-START -->', '<!-- NEXT-AGENTS-MD-END -->'],
];

/**
 * True when `text` is nothing but Next.js's own marked blocks (`next dev`
 * writes them into AGENTS.md): cut every complete block out and only white
 * space may remain. One line added by hand outside a block, or a block with
 * no end marker, is not generated.
 */
export function onlyNextBlocks(text) {
  let rest = String(text);
  for (const [start, end] of NEXT_BLOCKS) {
    for (;;) {
      const a = rest.indexOf(start);
      if (a === -1) break;
      const b = rest.indexOf(end, a);
      if (b === -1) return false;
      rest = rest.slice(0, a) + rest.slice(b + end.length);
    }
  }
  return rest.trim() === '' && String(text).trim() !== '';
}

const GENERATED_LINE = /^\s*(import\s+["'](?:\.\/|(?:\.\.\/)+)?(?:\.next\/types\/|\.next\/dev\/types\/)[^"']*["'];?|\/\/\/\s*<reference\s+types=["']next(?:\/[^"']*)?["']\s*\/>)\s*$/;
const withoutGenerated = (text) => String(text).split(/\r?\n/).filter((l) => !GENERATED_LINE.test(l)).join('\n').trim();

/** True when two `next-env.d.ts` texts differ only in Next.js's generated import and reference lines. */
export function sameButGeneratedLines(committed, current) {
  return withoutGenerated(committed) === withoutGenerated(current);
}

/**
 * Splits one worktree's uncommitted files into the ones a tool wrote and
 * proven so by content (`tool`: `{ path, how }`, how being 'delete' or
 * 'restore') and everything else (`rest`). An AGENTS.md counts only when
 * untracked and all Next.js blocks; a next-env.d.ts only when edited and the
 * committed copy differs in generated lines alone. A file that cannot be read,
 * or git cannot show, is in `rest`.
 */
export function splitToolFiles(root, files) {
  const tool = [];
  const rest = [];
  (files?.changed || []).forEach((path, i) => {
    const code = files.codes?.[i] || '';
    const name = path.split('/').pop();
    let how = '';
    try {
      if (name === 'AGENTS.md' && code === '??' && onlyNextBlocks(readFileSync(join(root, path), 'utf8'))) how = 'delete';
      else if (name === 'next-env.d.ts' && code.trim() === 'M') {
        const committed = out(git(root, 'show', `HEAD:${path}`));
        if (committed !== null && sameButGeneratedLines(committed, readFileSync(join(root, path), 'utf8'))) how = 'restore';
      }
    } catch { how = ''; }
    if (how) tool.push({ path, how }); else rest.push(path);
  });
  return { tool, rest };
}

/**
 * Deletes or restores the tool-written files, so the ordinary `git worktree
 * remove` can run. Each file's content is proven again just before it is
 * touched (the program and Docker readings run in between). A restore reads
 * from HEAD, so a staged copy is put back too. Returns the first error text, or ''.
 */
export function setAside(root, tool) {
  const now = splitToolFiles(root, { changed: tool.map((t) => t.path), codes: tool.map((t) => (t.how === 'delete' ? '??' : ' M')) });
  const again = new Set(now.tool.map((t) => `${t.how}:${t.path}`));
  for (const { path, how } of tool) {
    if (!again.has(`${how}:${path}`)) return `${path} changed since it was checked, so it was not touched`;
  }
  for (const { path, how } of tool) {
    if (how === 'delete') {
      try { rmSync(join(root, path)); } catch (err) { return `${path} could not be deleted: ${err.message}`; }
    } else {
      const r = git(root, 'checkout', 'HEAD', '--', path);
      if (r.status !== 0) return `${path} could not be restored: ${String(r.stderr).trim().split('\n')[0]}`;
    }
  }
  return '';
}

/** The space a folder takes, in KB, or null when du could not say. */
export function folderKb(path) {
  const r = run('du', ['-sk', path]);
  const m = /^(\d+)\s/.exec(String(r.stdout || ''));
  return r.status === 0 && m ? Number(m[1]) : null;
}

/**
 * When the newest of these uncommitted paths (relative to `root`) was written,
 * ms since 1970: 0 for none, NaN when one could not be read (a deleted file
 * has no time, and counts as changed just now, which keeps the folder).
 */
export function newestEditMs(root, paths) {
  let newest = 0;
  for (const p of paths || []) {
    try { newest = Math.max(newest, statSync(join(root, p)).mtimeMs); } catch { return NaN; }
  }
  return newest;
}

/**
 * Whether anything inside `dir` is named `.env*` or `supabase` (a link is not
 * followed). true also when it could not be walked: the folder is then left.
 * Installed packages are not walked (they hold thousands of folders and
 * `npm ci` makes them); only the other listed folders are.
 */
export function holdsProtectedName(dir) {
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (/^\.env/.test(e.name) || e.name === 'supabase') return true;
      if (e.isDirectory() && !e.isSymbolicLink() && holdsProtectedName(join(dir, e.name))) return true;
    }
    return false;
  } catch { return true; }
}

/**
 * When a folder to be slimmed was last written, ms: the newer of the folder's
 * own time and its install record (`.package-lock.json`, which `npm ci` writes
 * last). NaN when it could not be read.
 */
export function folderWrittenMs(root, rel) {
  try {
    const dir = join(root, rel);
    let m = statSync(dir).mtimeMs;
    try { m = Math.max(m, statSync(join(dir, '.package-lock.json')).mtimeMs); } catch { /* none */ }
    return m;
  } catch { return NaN; }
}

/**
 * Deletes the rebuildable folders `folders` (relative, no trailing "/") of the
 * worktree `root`, and nothing else. Each is proven just before it goes: inside
 * `root`, not a link, not under a `.env*` or `supabase` name, a folder, and
 * ignored by git with no tracked file under it. A folder that fails any of
 * those is left, and the first reason is returned with how many KB did go:
 * `{ ok, kb, error }` (kb is null when nothing could be measured).
 */
export function slimFolders(root, folders) {
  let kb = 0;
  let measured = false;
  const top = resolve(root);
  for (const rel of folders) {
    const full = resolve(top, rel);
    if (!full.startsWith(top + sep) || rel.split('/').some((part) => /^\.env/.test(part) || part === 'supabase' || part === '..')) return { ok: false, kb: measured ? kb : null, error: `${rel} is not a folder slimming may clear` };
    let st;
    try { st = lstatSync(full, { throwIfNoEntry: false }); } catch (e) { return { ok: false, kb: measured ? kb : null, error: `${rel} could not be read: ${e.code || e.message}` }; }
    if (!st) continue; // already gone
    if (!st.isDirectory()) return { ok: false, kb: measured ? kb : null, error: `${rel} is not a folder` };
    const ignored = run('git', ['-C', top, 'check-ignore', '-q', '--', `${rel}/`]);
    if (ignored.status !== 0) return { ok: false, kb: measured ? kb : null, error: `${rel} is not ignored by git, so it was left` };
    const tracked = out(git(top, 'ls-files', '--', rel));
    if (tracked === null || tracked !== '') return { ok: false, kb: measured ? kb : null, error: `${rel} holds a tracked file, or git could not say, so it was left` };
    if (rel.split('/').pop() !== 'node_modules' && holdsProtectedName(full)) return { ok: false, kb: measured ? kb : null, error: `${rel} holds a .env or supabase file, so it was left` };
    const size = folderKb(full);
    try { rmSync(full, { recursive: true, force: true }); } catch (e) { return { ok: false, kb: measured ? kb : null, error: `${rel} could not be deleted: ${e.message}` }; }
    if (size !== null) { kb += size; measured = true; }
  }
  return { ok: true, kb: measured ? kb : null, error: '' };
}
