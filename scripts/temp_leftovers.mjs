#!/usr/bin/env node
/**
 * temp_leftovers.mjs — the daily sweep of the Mini's temporary folder (SP-664).
 *
 *   node scripts/temp_leftovers.mjs [--dry-run] [--dir <folder>] [--limit-seconds N]
 *                                   [--project <checkout>]... [--agents <LaunchAgents folder> --repo <Spirality folder>]
 *
 * Tests and a few scripts leave folders in the per-user temporary folder
 * (266,841 entries on 2026-12-21). This removes the loops' own leftovers and
 * nothing else. Which entries may go is lib/tempLeftovers.js's decision alone:
 * a listed name start plus the six-character random ending, directly in the
 * folder, this user's, not a link, untouched for 24 hours, not in use. The
 * start list is Spirality's own plus each project's `tempLeftoverPrefixes`
 * (docs/PROJECT_MANIFEST.md) from the checkouts named with --project, and,
 * with --agents and --repo, from every project the machine's relay plists name.
 * A project with no list is simply not swept.
 *
 * It prints, per name start, how many went and were kept, then one count line
 * the relay reads (the same words as the worktree clean-up's):
 *
 *   123 removed, 4 kept, 0 failed, 1.2 GB recovered
 *
 * A dry run prints the same lines with "would be" and removes nothing. Every
 * removal is read back; one that did not go is a FAILED line naming the entry.
 * Exit 0 all done, 1 something failed or a manifest list was unusable (said),
 * 124 stopped at its own time limit (the rest carries on at the next run).
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { wizardRelays } from './lib/wizardRelays.mjs';

const require = createRequire(import.meta.url);
const { SPIRALITY_PREFIXES, manifestPrefixesProblem, matchStart, decide, DAY_MS } = require('../lib/tempLeftovers.js');
const { removalCountLine } = require('../lib/staleWorktrees.js');

/** A manifest's own list: { starts, problem }. A missing key is no list, not a problem. */
export function readManifestStarts(checkout) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(checkout, 'spirality.project.json'), 'utf8'));
  } catch (err) {
    return { starts: [], problem: `${checkout}: its manifest could not be read (${err.code || err.message})` };
  }
  if (raw.tempLeftoverPrefixes === undefined || raw.tempLeftoverPrefixes === null) return { starts: [], problem: null };
  const why = manifestPrefixesProblem(raw.tempLeftoverPrefixes);
  if (why) return { starts: [], problem: `${checkout}: tempLeftoverPrefixes is not used: ${why}` };
  return { starts: [...raw.tempLeftoverPrefixes], problem: null };
}

/** Every path under `entry` newer than `cutoff`, size in KB: { newestMs, kb } (null newestMs: unreadable). Stops at the first young file. */
export function walkEntry(entry, cutoff) {
  let kb = 0;
  let newest = 0;
  const stack = [entry];
  while (stack.length) {
    const p = stack.pop();
    let st;
    try { st = fs.lstatSync(p); } catch { return { newestMs: null, kb: 0 }; }
    kb += (st.blocks ?? Math.ceil(st.size / 512)) * 512 / 1024;
    newest = Math.max(newest, st.mtimeMs);
    if (newest >= cutoff) return { newestMs: newest, kb };
    if (st.isDirectory()) {
      let names;
      try { names = fs.readdirSync(p); } catch { return { newestMs: null, kb: 0 }; }
      for (const n of names) stack.push(path.join(p, n));
    }
  }
  return { newestMs: newest, kb };
}

/**
 * The top-level entries of `dir` that a running program has open, from one
 * `lsof` over this user's processes: a Set, or null when lsof could not answer
 * (the sweep then removes nothing, because "in use" is unknown).
 */
export function entriesInUse(dir, { uid = process.getuid(), run = spawnSync } = {}) {
  const r = run('lsof', ['-n', '-w', '-a', '-u', String(uid), '-F', 'n'], { encoding: 'utf8', maxBuffer: 1 << 30, timeout: 120000 });
  if (r.error || (r.status !== 0 && r.status !== 1) || typeof r.stdout !== 'string') return null;
  const used = new Set();
  const prefix = dir.endsWith('/') ? dir : `${dir}/`;
  for (const line of r.stdout.split('\n')) {
    if (line[0] !== 'n' || !line.startsWith(`n${prefix}`)) continue;
    used.add(line.slice(1 + prefix.length).split('/')[0]);
  }
  return used;
}

/** Run the sweep. `io` is { out(line), err(line) }. Returns the exit code. */
export function sweep({ dir, starts, dryRun = false, limitSeconds = 600, inUse, now = Date.now(), uid = process.getuid(), io, problems = [] }) {
  const deadline = Date.now() + limitSeconds * 1000;
  const cutoff = now - DAY_MS;
  let names;
  try { names = fs.readdirSync(dir); } catch (err) {
    io.out(`temp leftovers: could not read ${dir} (${err.code || err.message})`);
    return 1;
  }
  const per = new Map();
  const tally = (start) => per.get(start) ?? per.set(start, { removed: 0, kept: 0, failed: 0, reasons: new Map() }).get(start);
  let removed = 0, kept = 0, failed = 0, kb = 0, unmeasured = 0, stopped = false, looked = 0;
  for (const name of names) {
    if (!matchStart(name, starts)) continue; // not ours: never read, counted or named
    if (Date.now() > deadline) { stopped = true; break; }
    looked += 1;
    const full = path.join(dir, name);
    let st = null;
    try { st = fs.lstatSync(full); } catch { /* unreadable: kept below */ }
    const { newestMs, kb: size } = st && !st.isSymbolicLink() ? walkEntry(full, cutoff) : { newestMs: st ? st.mtimeMs : null, kb: 0 };
    const verdict = decide(
      { name, isLink: st ? st.isSymbolicLink() : null, uid: st ? st.uid : null, newestMs, inUse: inUse ? inUse.has(name) : null },
      { starts, now, uid },
    );
    const t = tally(verdict.start);
    if (verdict.action === 'keep') {
      kept += 1; t.kept += 1;
      t.reasons.set(verdict.reason, (t.reasons.get(verdict.reason) ?? 0) + 1);
      continue;
    }
    if (dryRun) { removed += 1; t.removed += 1; kb += size; continue; }
    try {
      fs.rmSync(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (err) {
      failed += 1; t.failed += 1;
      io.out(`FAILED ${full}: ${err.message}`);
      continue;
    }
    let still = true;
    try { fs.lstatSync(full); } catch (err) { still = err.code !== 'ENOENT'; }
    if (still) { failed += 1; t.failed += 1; io.out(`FAILED ${full}: it is still there after the removal`); continue; }
    removed += 1; t.removed += 1; kb += size;
  }
  for (const [start, t] of [...per].sort((a, b) => a[0].localeCompare(b[0]))) {
    const why = [...t.reasons].map(([r, n]) => `${n} ${r}`).join('; ');
    io.out(`${start}: ${t.removed} ${dryRun ? 'would be removed' : 'removed'}, ${t.kept} kept${t.failed ? `, ${t.failed} failed` : ''}${why ? ` (${why})` : ''}`);
  }
  for (const p of problems) io.out(`PROBLEM ${p}`);
  if (inUse === null) io.out('temp leftovers: what is in use could not be read (lsof failed), so nothing was removed: every listed entry is kept');
  if (stopped) io.out(`temp leftovers: stopped at its ${limitSeconds}s limit after looking at ${looked} listed entries; the rest carries on at the next run`);
  io.out(removalCountLine({ removed, kept, failed, kb, unmeasured }, dryRun));
  if (stopped) return 124;
  return failed || problems.length || inUse === null ? 1 : 0;
}

function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1]; };
  const all = (name) => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));
  const dryRun = argv.includes('--dry-run');
  const dir = fs.realpathSync(arg('--dir') ?? os.tmpdir());
  const limit = Number(arg('--limit-seconds') ?? 600);
  if (!Number.isFinite(limit) || limit <= 0) { console.error('--limit-seconds must be a number above 0'); return 2; }
  const projects = all('--project').filter(Boolean);
  const agents = arg('--agents'); const repo = arg('--repo');
  if (agents && repo) {
    for (const own of [false, true]) for (const r of wizardRelays({ agentsDir: agents, repo, own })) if (r.project) projects.push(r.project.checkout);
  }
  const starts = new Set(SPIRALITY_PREFIXES);
  const problems = [];
  for (const checkout of [...new Set(projects)]) {
    const { starts: more, problem } = readManifestStarts(checkout);
    if (problem) problems.push(problem);
    for (const s of more) starts.add(s);
  }
  const inUse = entriesInUse(dir);
  return sweep({ dir, starts: [...starts], dryRun, limitSeconds: limit, inUse, io: { out: (l) => console.log(l), err: (l) => console.error(l) }, problems });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
