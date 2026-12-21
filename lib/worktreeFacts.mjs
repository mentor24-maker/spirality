/**
 * worktreeFacts.mjs — what `stale-worktrees` reads about one worktree before it
 * may go (SP-662). lib/staleWorktrees.js decides; this only reads: git, lsof,
 * ps and du. It removes nothing. A reading that could not be taken comes back
 * null, and the decision keeps the folder on a null.
 */
import { spawnSync } from 'node:child_process';

const MAX = 256 * 1024 * 1024;
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: MAX });
const git = (cwd, ...args) => run('git', args, cwd);
const out = (r) => (r.status === 0 ? String(r.stdout).trim() : null);

/** Ignored names any project can rebuild, so they never hold a folder. */
export const REBUILDABLE = Object.freeze(['node_modules', '.DS_Store', 'coverage']);

/**
 * `{ changed, ignored }` for one worktree: the uncommitted or untracked paths,
 * and the paths git ignores (a wholly ignored folder is one entry, ending in
 * "/"). Null when git could not say.
 */
export function readFiles(path) {
  const r = run('git', ['-C', path, 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all']);
  if (r.status !== 0) return null;
  const changed = [];
  const ignored = [];
  const fields = String(r.stdout).split('\0');
  for (let i = 0; i < fields.length; i += 1) {
    const f = fields[i];
    if (!f) continue;
    const code = f.slice(0, 2);
    if (code === '!!') ignored.push(f.slice(3));
    else changed.push(f.slice(3));
    // A rename or copy is followed by the path it came from.
    if (/[RC]/.test(code)) i += 1;
  }
  return { changed, ignored };
}

const segment = (pattern) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

/**
 * The ignored paths that are on neither REBUILDABLE nor `list`. An entry with
 * no "/" matches a file or folder of that name at any depth; one with a "/"
 * matches from the checkout's top, and everything under it. "*" stands for any
 * part of one name.
 */
export function offList(paths, list = []) {
  const rules = [...REBUILDABLE, ...list].map((entry) => {
    const parts = String(entry).replace(/\/+$/, '').replace(/^\//, '').split('/').map(segment);
    return { parts, anywhere: !String(entry).replace(/\/+$/, '').includes('/') };
  });
  return paths.filter((p) => {
    const names = p.replace(/\/+$/, '').split('/');
    return !rules.some((r) => (r.anywhere
      ? names.some((n) => r.parts[0].test(n))
      : r.parts.length <= names.length && r.parts.every((re, i) => re.test(names[i]))));
  });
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

/** The first program using the folder `root`, as `name (process N)`; '' for none; null when not read. */
export function programUsing(programs, root, self = process.pid) {
  if (!programs) return null;
  const under = `${root}/`;
  const open = programs.files.find((f) => f.pid !== self && (f.path === root || f.path.startsWith(under)));
  if (open) return `${open.name || 'a program'} (process ${open.pid})`;
  const named = programs.commands.find((c) => c.pid !== self && (c.command.includes(under) || `${c.command} `.includes(`${root} `)));
  if (named) return `${named.command.split(' ')[0].split('/').pop()} (process ${named.pid})`;
  return '';
}

/** The space a folder takes, in KB, or null when du could not say. */
export function folderKb(path) {
  const r = run('du', ['-sk', path]);
  const m = /^(\d+)\s/.exec(String(r.stdout || ''));
  return r.status === 0 && m ? Number(m[1]) : null;
}
