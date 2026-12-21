#!/usr/bin/env node
/**
 * wizardRelays.mjs — which projects' relays still run their own copy of the
 * loop (SP-500), so Spirality's relay can clear their finished worktrees.
 *
 *   node scripts/lib/wizardRelays.mjs --agents <LaunchAgents folder> --repo <Spirality's folder>
 *
 * The hourly worktree clean-up (relay_worktree_cleanup.sh) runs from
 * Spirality's own run_relay.sh, so a relay whose launch agent runs another
 * program (a project's wizard copy, gap 1 in docs/ONBOARDING_A_PROJECT.md)
 * never gets it. This reads every `*.relay.plist` in the folder and prints
 * one line each for the ones that are not Spirality's `scripts/run_relay.sh`:
 *
 *   project<TAB><slug><TAB><checkout><TAB><lane>   a checkout with a spirality.project.json
 *                                          (<lane> is its laneName, or the slug when it writes none)
 *   skipped<TAB><plist><TAB><reason>       one that cannot be swept, and why
 *
 * A project whose manifest sets `ownLanes` is skipped too (SP-662).
 * Relays that run Spirality's own script are left out: they clean their own
 * worktrees. With `--own` it is the other way round: only the projects whose
 * relay runs Spirality's script (Spirality's own relay excluded). Nothing here names a project: everything comes from the plists
 * and each checkout's own manifest.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The first <string> after <key>name</key>, as the installer writes it (one element a line). */
export function plistString(text, name) {
  const lines = String(text).split('\n');
  const at = lines.findIndex((l) => l.includes(`<key>${name}</key>`));
  if (at === -1) return '';
  for (const l of lines.slice(at + 1)) {
    const m = /<string>(.*?)<\/string>/.exec(l);
    if (m) return m[1];
  }
  return '';
}

const real = (p) => { try { return realpathSync(p); } catch { return p; } };

const SLUG = /^[a-z0-9][a-z0-9-]*$/i;

/**
 * The project's names from its manifest: its tracker slug (`projectSlug`, or
 * the older `productSlug`) and its lane name (`laneName`, else the slug), the
 * name its files in the shared log folder carry. `slug` is '' when unusable.
 */
function namesOf(checkout) {
  try {
    const m = JSON.parse(readFileSync(join(checkout, 'spirality.project.json'), 'utf8'));
    const slug = m.projectSlug ?? m.productSlug;
    if (typeof slug !== 'string' || !SLUG.test(slug)) return { slug: '', lane: '' };
    const lane = typeof m.laneName === 'string' && SLUG.test(m.laneName) ? m.laneName : slug;
    const ownLanes = typeof m.ownLanes === 'string' ? m.ownLanes.trim() : '';
    return { slug, lane, ownLanes };
  } catch {
    return { slug: '', lane: '' };
  }
}

/**
 * Every relay plist in `agentsDir` that does not run `<repo>/scripts/run_relay.sh`:
 * `{ plist, project: {slug, checkout} }` or `{ plist, skipped: reason }`.
 */
export function wizardRelays({ agentsDir, repo, own: wantOwn = false }) {
  const own = real(join(repo, 'scripts', 'run_relay.sh'));
  let names = [];
  try { names = readdirSync(agentsDir).filter((n) => /\.relay\.plist$/.test(n)).sort(); } catch { return []; }
  const out = [];
  for (const name of names) {
    const plist = join(agentsDir, name);
    let text;
    try { text = readFileSync(plist, 'utf8'); } catch (err) { out.push({ plist, skipped: `could not be read (${err.code || err.message})` }); continue; }
    const program = plistString(text, 'ProgramArguments');
    const runsOwn = Boolean(program) && real(program) === own;
    if (wantOwn !== runsOwn) continue;
    const checkout = plistString(text, 'WorkingDirectory');
    if (wantOwn && real(checkout) === real(repo)) continue; // Spirality's own relay
    if (!checkout || !existsSync(checkout)) { out.push({ plist, skipped: `its WorkingDirectory (${checkout || 'none'}) is not a folder on this machine` }); continue; }
    if (!existsSync(join(checkout, 'spirality.project.json'))) { out.push({ plist, skipped: `${checkout} holds no spirality.project.json` }); continue; }
    const { slug, lane, ownLanes } = namesOf(checkout);
    // A project whose manifest says it runs its own lanes is left to them.
    if (!wantOwn && ownLanes) { out.push({ plist, skipped: `${checkout} runs its own lanes (ownLanes: ${ownLanes})` }); continue; }
    if (!slug) { out.push({ plist, skipped: `${checkout}/spirality.project.json has no usable projectSlug` }); continue; }
    out.push({ plist, project: { slug, checkout, lane } });
  }
  return out;
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i === -1 ? undefined : process.argv[i + 1]; };
  const agentsDir = arg('--agents'); const repo = arg('--repo');
  if (!agentsDir || !repo) { console.error('usage: wizardRelays.mjs --agents <LaunchAgents folder> --repo <Spirality folder>'); process.exit(2); }
  // --own lists the projects whose relay runs Spirality's script instead (the daily plist-drift check, SP-499).
  for (const r of wizardRelays({ agentsDir, repo, own: process.argv.includes('--own') })) {
    console.log(r.project ? `project\t${r.project.slug}\t${r.project.checkout}\t${r.project.lane}` : `skipped\t${r.plist}\t${r.skipped}`);
  }
}
