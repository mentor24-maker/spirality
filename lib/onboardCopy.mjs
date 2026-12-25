/**
 * onboardCopy — the pure parts of the setup wizard's copy step (SP-110,
 * scripts/onboard/copy.mjs): what a project gets from Spirality in its ONE
 * setup pull request, rendered from scripts/onboard/manifest.json and the
 * answers, and compared with what the project already has.
 *
 * WHY ONE PULL REQUEST (SETUP_REVIEW.md hold-up 3). Normie's setup copied
 * Spirality's files in three pull requests (NO-3, NO-4, NO-5), each with its
 * own "go", review and "merge", plus NO-6's runners. A copy checked by
 * machine needs one: every "copy as is" file is compared byte for byte with
 * the Spirality commit it came from, and every adapted one is made by named
 * edits that must each match exactly once.
 *
 * WHAT IS IN IT (SP-273). Only the project's manifest and its gate (the
 * `verify` script and CI check), plus the `.gitignore` line and CLAUDE.md
 * sections its lanes need. The loop's code is never copied: the lanes run
 * from Spirality's folder and each pass gets Spirality's skills and hooks
 * (docs/INTEGRATION.md, move 2).
 *
 * Nothing here names a project: every project value comes from the answers
 * (lib/onboardAnswers.mjs) and the tracker home's settings file.
 */
import { dirname, join, normalize } from 'node:path';

/** The branch the setup pull request is made on, in the project's repository. */
export const SETUP_BRANCH = 'spirality-setup';

export class CopyError extends Error {
  constructor(message) { super(message); this.name = 'CopyError'; }
}

const PLACEHOLDER = /\{\{([a-zA-Z]+)\}\}/g;

/** `{{name}}` filled from `vars`; an unknown name is an error, never left in. */
export function render(template, vars, where = 'a template') {
  return String(template).replace(PLACEHOLDER, (_, name) => {
    if (!Object.hasOwn(vars, name) || vars[name] == null) throw new CopyError(`${where}: no value for {{${name}}}`);
    return String(vars[name]);
  });
}

/**
 * Spirality's text with the manifest's edits made. Each `find` must appear
 * exactly once: zero means Spirality's wording changed and the edit no longer
 * applies, two means it would change the wrong place. Either stops the copy.
 */
export function applyEdits(text, edits, vars, where) {
  let out = String(text);
  for (const { find, replace } of edits) {
    const count = out.split(find).length - 1;
    if (count !== 1) {
      const first = find.split('\n')[0].slice(0, 80);
      throw new CopyError(`${where}: an edit expects "${first}" exactly once and found it ${count} times; Spirality's file changed, so update scripts/onboard/manifest.json`);
    }
    out = out.replace(find, () => render(replace, vars, where));
  }
  return out;
}

/**
 * The values the templates and edits use. `visibility` is GitHub's word for
 * the repository ("PUBLIC" or "PRIVATE"); `spiralityCommit` the commit every
 * file is copied from. `ownVerify` is the project's own `verify` script when it
 * has one (null when the setup adds it, see verifyScriptFor).
 */
export function templateVars(answers, homeConfig, { spiralityCommit, visibility, ownVerify = null }) {
  const [firstMergePhrase, ...others] = answers.mergePhrases;
  const quoted = answers.mergePhrases.map((p) => `\`${p}\``);
  const mergePhrasesText = quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}` : quoted[0];
  const name = answers.projectName;
  const reviewSurface = answers.hosting
    ? `${name} is a website, so the surface is usually a page: give the PR's\npreview link (${answers.hosting}; it is on the PR's checks), the exact\npage on it and the clicks. For tooling with no page (CI, the loop's own\nfiles), give the exact command to paste and the output it prints.`
    : `${name}'s surface is usually a command: give the exact command to paste\nand the output it prints. If there is a page, give its URL.`;
  return {
    projectName: name,
    projectSlug: answers.projectSlug,
    trackerPrefix: answers.trackerPrefix,
    dopplerProject: answers.dopplerProject,
    launchdPrefix: answers.launchdPrefix,
    checkoutDir: answers.checkoutDir,
    checkCommand: answers.checkCommand,
    logDir: homeConfig.logDir,
    trackerUrl: homeConfig.trackerUrl,
    spiralityRepo: homeConfig.githubRepo,
    spiralityCommit,
    mergePhrasesText,
    firstMergePhrase,
    otherMergePhrases: others.length ? `or ${others.map((p) => `\`${p}\``).join(', ')}` : 'the whole comment',
    visibilityLine: String(visibility).toUpperCase() === 'PUBLIC'
      ? 'This repository is public.'
      : 'This repository is private, but Spirality\'s pages are public: never copy its code or keys into a Spirality ticket, page or pull request.',
    reviewSurface,
    verifyMeaning: ownVerify
      ? `It is ${name}'s own \`verify\` script (\`${ownVerify}\`). CI's \`verify\` check runs \`${answers.checkCommand}\``
      : `It runs \`${answers.checkCommand}\`, the same thing CI's \`verify\` check runs`,
  };
}

const IMPORT_RE = /(?:\bfrom\s+|\brequire\(\s*|\bimport\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const SOURCE_RE = /^\s*(?:source|\.)\s+"\$REPO\/([^"]+)"/gm;
const RUN_RE = /"\$REPO\/(scripts\/[^"\s]+\.(?:sh|mjs|cjs|js))"/g;

/**
 * Every Spirality file the given files need, following relative imports and
 * requires (an extensionless require is `.js`, as Node reads it) and the
 * runners' `source "$REPO/…"` and `"$REPO/scripts/…"` lines. `read(path)`
 * returns a file's text or null when it does not exist.
 */
export function needs(paths, read) {
  const seen = new Set();
  const missing = [];
  const queue = [...paths];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    const text = read(file);
    if (text == null) { missing.push(file); continue; }
    seen.add(file);
    if (/\.(?:m|c)?js$/.test(file)) {
      for (const m of text.matchAll(IMPORT_RE)) {
        let target = normalize(join(dirname(file), m[1]));
        if (!/\.[a-z]+$/.test(target)) target += '.js';
        queue.push(target);
      }
    }
    if (/\.sh$/.test(file)) {
      for (const m of text.matchAll(SOURCE_RE)) queue.push(m[1]);
      for (const m of text.matchAll(RUN_RE)) queue.push(m[1]);
    }
  }
  return { files: [...seen].sort(), missing: missing.sort() };
}

/**
 * The `verify` npm script the setup adds (SP-121), so "run `npm run verify`"
 * in every loop skill is true: the project's check, the same as CI. A project with its own `verify` keeps it, untouched.
 * Returns { add: the command to add or null, own: the project's or null }.
 */
export function verifyScriptFor(pkgText, template, vars) {
  let pkg;
  try { pkg = JSON.parse(pkgText); } catch (e) { throw new CopyError(`the project's package.json does not parse: ${e.message}`); }
  const own = pkg.scripts && typeof pkg.scripts === 'object' && Object.hasOwn(pkg.scripts, 'verify') ? String(pkg.scripts.verify) : null;
  const ours = render(template, vars, 'manifest.json verifyIfAbsent');
  // Exactly the one the setup writes (an earlier run, or added by hand): it is the setup's, so a rerun says the same.
  if (own === ours) return { add: ours, own: null };
  if (own != null) return { add: null, own };
  if (/^npm run verify(?:\s|$)/.test(String(vars.checkCommand).trim())) {
    throw new CopyError(`the check command is "${vars.checkCommand}", but package.json has no verify script for it to run`);
  }
  return { add: ours, own: null };
}

/**
 * The workflow a project without a `verify` check gets: one job, named
 * verify. With `verifyAdded` (the setup gave it its `verify` script) the job
 * runs that one script, so CI and a pass run the same command; otherwise the
 * answers' check. No loop tests: the loop's code, and its tests, live only in
 * Spirality (SP-273).
 */
export function verifyWorkflow({ nodeVersion, checkCommand }, { verifyAdded = false, hasNvmrc = false } = {}) {
  const nodeLine = hasNvmrc
    ? 'node-version-file: .nvmrc'
    : `node-version: ${JSON.stringify(String(nodeVersion || '22'))}`;
  const steps = verifyAdded
    ? `      - name: The project's check
        run: npm run verify
`
    : `      - name: The project's check
        run: ${checkCommand}
`;
  return `name: verify

# Written by Spirality's setup wizard (scripts/onboard/copy.mjs). One job,
# named verify: the check main is protected by, and the one the loops run.

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          ${nodeLine}
          cache: npm
      - run: npm ci
${steps}`;
}

/** Does any of these workflow texts already have a job named `verify`? */
export function hasVerifyJob(workflowTexts) {
  return workflowTexts.some((t) => /^jobs:\s*$[\s\S]*?^ {2}verify:\s*$/m.test(String(t)));
}

/**
 * The project's package.json with `scripts` added. A script it already has
 * with the same command is kept; with a different command it is a conflict,
 * reported, never overwritten, unless `replace` (the copy step's
 * --allow-replace, SP-172): then the loop's command is written and the
 * project's old one is returned under `replaced`. A project that ran its own
 * copy of the loop on ClickUp always has `clickup` and `doctor`. Its own
 * `verify` is never replaced, even with `replace` (SP-121). Nothing of its own
 * is removed.
 */
export function mergeNpmScripts(pkgText, scripts, { replace = false } = {}) {
  let pkg;
  try { pkg = JSON.parse(pkgText); } catch (e) { throw new CopyError(`the project's package.json does not parse: ${e.message}`); }
  const have = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const added = [], kept = [], conflicts = [], replaced = [];
  const next = { ...have };
  for (const [name, command] of Object.entries(scripts)) {
    if (!Object.hasOwn(have, name)) { next[name] = command; added.push(name); }
    else if (have[name] === command) kept.push(name);
    else if (replace && replaceableScript(name)) { next[name] = command; replaced.push({ name, theirs: have[name], ours: command }); }
    else conflicts.push({ name, theirs: have[name], ours: command });
  }
  const indent = /^(\s+)"/m.exec(pkgText)?.[1] || '  ';
  const text = `${JSON.stringify({ ...pkg, scripts: next }, null, indent)}\n`;
  return { text, added, kept, conflicts, replaced };
}

/** May --allow-replace write the loop's command over the project's? Never its verify (SP-121). */
export const replaceableScript = (name) => name !== 'verify';

/**
 * Why the copy step stops on npm commands the project already has, ending in
 * the --allow-replace hint only when the flag would clear every one of them.
 */
export function npmConflictMessage(conflicts) {
  const what = conflicts.map((c) => `"${c.name}" as "${c.theirs}" (the loop needs "${c.ours}")`).join('; ');
  const hint = conflicts.every((c) => replaceableScript(c.name))
    ? '. Check them, then rerun with --allow-replace to replace them with the loop\'s commands'
    : `. --allow-replace cannot clear ${conflicts.filter((c) => !replaceableScript(c.name)).map((c) => `"${c.name}"`).join(', ')}: the project's own verify is always kept`;
  return `package.json already has ${what}${hint}`;
}

/** One line per npm command --allow-replace replaced: what it was, what it is now. */
export function replacedScriptLines(replaced) {
  return replaced.map((r) => `\`${r.name}\` was \`${r.theirs}\`, now \`${r.ours}\``);
}

/** The project's CLAUDE.md with the loop's sections appended, unless they are there. */
export function withClaudeSections(existing, sections) {
  const text = existing == null ? '' : String(existing);
  if (/^## Where the work is tracked\s*$/m.test(text)) return { text, added: false };
  const head = text.trim() ? `${text.replace(/\s+$/, '')}\n\n` : '';
  return { text: `${head}${sections.replace(/\s+$/, '')}\n`, added: true };
}

/**
 * The project's .gitignore with `lines` appended where it lacks them (SP-120:
 * PressPlay's did not ignore .claude/worktrees/, so its main checkout always
 * looked changed and its lanes never pulled merged work). The project's own
 * lines are kept, in order; a line it already has, with or without a leading
 * or trailing slash, is not added again. `existing` null means no file yet.
 */
export function withIgnoreLines(existing, lines) {
  const text = existing == null ? '' : String(existing);
  const bare = (l) => l.trim().replace(/^\/+/, '').replace(/\/+$/, '');
  const have = new Set(text.split('\n').map(bare).filter(Boolean));
  const added = [];
  for (const line of lines) {
    if (have.has(bare(line))) continue;
    have.add(bare(line));
    added.push(line);
  }
  if (!added.length) return { text, added };
  const head = text && !text.endsWith('\n') ? `${text}\n` : text;
  return { text: `${head}${added.join('\n')}\n`, added };
}

// ── .claude/settings.json (SP-254) ─────────────────────────────────────────
// A project's own settings register its own hooks and allow its own
// commands; the loop's add the hook that keeps edits off main. The setup
// merges the two, never replacing the project's: a copy dropped six of a
// project's seven hooks and its allowed commands.

const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const parseSettings = (text, whose) => {
  let v;
  try { v = JSON.parse(text); } catch (e) { throw new CopyError(`${whose} .claude/settings.json does not parse: ${e.message}`); }
  if (!isObject(v)) throw new CopyError(`${whose} .claude/settings.json is not a JSON object`);
  for (const [event, groups] of Object.entries(isObject(v.hooks) ? v.hooks : {})) {
    if (!Array.isArray(groups) || !groups.every((g) => isObject(g) && (g.hooks == null || Array.isArray(g.hooks)))) {
      throw new CopyError(`${whose} .claude/settings.json: hooks.${event} is not a list of { matcher, hooks: [...] }`);
    }
  }
  if (v.hooks != null && !isObject(v.hooks)) throw new CopyError(`${whose} .claude/settings.json: hooks is not an object`);
  if (v.permissions != null && !isObject(v.permissions)) throw new CopyError(`${whose} .claude/settings.json: permissions is not an object`);
  return v;
};
// One hook is the same hook when it runs the same command the same way; the
// project's own wording (status message, timeout) is the one kept.
const hookKey = (h) => (isObject(h) ? `${h.type ?? ''}\u0000${h.command ?? JSON.stringify(h)}` : JSON.stringify(h));
const matcherOf = (g) => String(g.matcher ?? '');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The project's .claude/settings.json with the loop's merged in: every hook
 * of either, grouped by event and matcher, each command once; every
 * permission rule of either, each once, the project's first; any other
 * setting the project has kept as it is, and the loop's added where the
 * project has none. `existing` null (no settings yet) gives the loop's, as
 * written. Returns { text, added, kept }: `added` one line per thing of the
 * loop's that was missing, `kept` one line per setting both have that the
 * project's value wins.
 */
export function mergeClaudeSettings(existing, loopText) {
  const loop = parseSettings(loopText, 'Spirality\'s');
  if (existing == null) return { text: String(loopText), added: ['all of it (the project had no .claude/settings.json)'], kept: [] };
  const theirs = parseSettings(existing, 'the project\'s');
  const out = JSON.parse(JSON.stringify(theirs));
  const added = [];
  const kept = [];
  for (const [event, groups] of Object.entries(loop.hooks || {})) {
    out.hooks = isObject(out.hooks) ? out.hooks : {};
    out.hooks[event] = Array.isArray(out.hooks[event]) ? out.hooks[event] : [];
    for (const group of groups) {
      let target = out.hooks[event].find((g) => matcherOf(g) === matcherOf(group));
      for (const hook of group.hooks || []) {
        if (out.hooks[event].some((g) => matcherOf(g) === matcherOf(group) && (g.hooks || []).some((h) => hookKey(h) === hookKey(hook)))) continue;
        if (!target) { target = { ...group, hooks: [] }; out.hooks[event].push(target); }
        target.hooks = Array.isArray(target.hooks) ? target.hooks : [];
        target.hooks.push(hook);
        added.push(`hook ${event} ${matcherOf(group) || '(any)'}: ${hook.command ?? JSON.stringify(hook)}`);
      }
    }
  }
  for (const [kind, rules] of Object.entries(loop.permissions || {})) {
    out.permissions = isObject(out.permissions) ? out.permissions : {};
    if (!Array.isArray(rules)) {
      if (!Object.hasOwn(out.permissions, kind)) { out.permissions[kind] = rules; added.push(`permissions.${kind}`); }
      else if (!same(out.permissions[kind], rules)) kept.push(`permissions.${kind}`);
      continue;
    }
    const have = Array.isArray(out.permissions[kind]) ? out.permissions[kind] : [];
    if (out.permissions[kind] != null && !Array.isArray(out.permissions[kind])) { kept.push(`permissions.${kind}`); continue; }
    out.permissions[kind] = have;
    for (const rule of rules) {
      if (have.some((r) => same(r, rule))) continue;
      have.push(rule);
      added.push(`permissions.${kind}: ${typeof rule === 'string' ? rule : JSON.stringify(rule)}`);
    }
  }
  for (const [key, value] of Object.entries(loop)) {
    if (key === 'hooks' || key === 'permissions') continue;
    if (!Object.hasOwn(out, key)) { out[key] = value; added.push(key); }
    else if (!same(out[key], value)) kept.push(key);
  }
  const indent = /^(\s+)"/m.exec(existing)?.[1] || '  ';
  return { text: `${JSON.stringify(out, null, indent)}\n`, added, kept };
}

/**
 * What of `sourceText`'s settings `resultText` does not carry: one line per
 * hook (by event, matcher and command), permission rule or other setting
 * missing. The copy step reads the written file back with this, against both
 * the project's settings and the loop's (rule 5); empty means nothing was
 * dropped. `ownValues` also requires every other setting's value to be the
 * same (the project's, which the merge keeps).
 */
export function settingsMissing(resultText, sourceText, { ownValues = false } = {}) {
  const got = parseSettings(resultText, 'the written');
  const src = parseSettings(sourceText, 'the source');
  const missing = [];
  for (const [event, groups] of Object.entries(src.hooks || {})) {
    const there = Array.isArray(got.hooks?.[event]) ? got.hooks[event] : [];
    for (const group of groups) {
      for (const hook of group.hooks || []) {
        const found = there.some((g) => matcherOf(g) === matcherOf(group) && (g.hooks || []).some((h) => hookKey(h) === hookKey(hook)));
        if (!found) missing.push(`hook ${event} ${matcherOf(group) || '(any)'}: ${hook.command ?? JSON.stringify(hook)}`);
      }
    }
  }
  for (const [kind, rules] of Object.entries(src.permissions || {})) {
    const there = got.permissions?.[kind];
    if (!Array.isArray(rules)) {
      if (there === undefined || (ownValues && !same(there, rules))) missing.push(`permissions.${kind}`);
      continue;
    }
    for (const rule of rules) {
      if (!Array.isArray(there) || !there.some((r) => same(r, rule))) missing.push(`permissions.${kind}: ${typeof rule === 'string' ? rule : JSON.stringify(rule)}`);
    }
  }
  for (const [key, value] of Object.entries(src)) {
    if (key === 'hooks' || key === 'permissions') continue;
    if (!Object.hasOwn(got, key) || (ownValues && !same(got[key], value))) missing.push(key);
  }
  return missing;
}

/**
 * Every file the setup pull request writes, as { to, content, kind, from }:
 * kind "copy" (byte for byte from Spirality), "adapted" (Spirality's with the
 * manifest's edits) or "made" (from a template or the answers). The settings
 * file, package.json, CLAUDE.md and the workflow need the project's own
 * files, so copy.mjs adds them; this covers what Spirality alone decides.
 */
export function planCopies(manifest, { readSpirality, vars }) {
  const out = [];
  for (const entry of manifest.files) {
    const text = readSpirality(entry.from);
    if (text == null) throw new CopyError(`${entry.from} is in scripts/onboard/manifest.json but not in Spirality`);
    if (entry.edits?.length) out.push({ to: entry.to, from: entry.from, kind: 'adapted', why: entry.why, content: applyEdits(text, entry.edits, vars, entry.from) });
    else out.push({ to: entry.to, from: entry.from, kind: 'copy', content: text });
  }
  for (const entry of manifest.made.filter((m) => m.template && m.to !== 'CLAUDE.md')) {
    const template = readSpirality(entry.template);
    if (template == null) throw new CopyError(`${entry.template} is missing`);
    out.push({ to: entry.to, from: entry.template, kind: 'made', content: render(template, vars, entry.template) });
  }
  const seen = new Set();
  for (const f of out) {
    if (seen.has(f.to)) throw new CopyError(`${f.to} is written twice by the manifest`);
    seen.add(f.to);
  }
  return out;
}

/**
 * What each planned file does to the project: "new", "identical" or
 * "replaces" (the project has a different file there). `readProject(path)`
 * returns the project's text or null.
 */
export function compareWithProject(planned, readProject) {
  return planned.map((f) => {
    const theirs = readProject(f.to);
    const status = theirs == null ? 'new' : theirs === f.content ? 'identical' : 'replaces';
    return { ...f, status };
  });
}

/**
 * CI's word on the pull request, from `gh pr checks <url> --json
 * name,bucket,state` (one array, read once, never the --watch table: piped,
 * --watch prints its table again on every refresh, and its first `verify`
 * line is "pending" on any run where CI is still going). Returns
 * { verdict: 'pass' | 'fail' | 'pending' | 'none', why }.
 */
export function ciVerdict(checks, name = 'verify') {
  if (!Array.isArray(checks) || !checks.length) return { verdict: 'none', why: 'GitHub reports no checks on the pull request yet' };
  const mine = checks.filter((c) => c && c.name === name);
  if (!mine.length) return { verdict: 'none', why: `no check named ${name} yet (there are: ${checks.map((c) => c.name).join(', ')})` };
  const buckets = mine.map((c) => String(c.bucket || '').toLowerCase());
  if (buckets.some((b) => b === 'fail' || b === 'cancel')) return { verdict: 'fail', why: `${name} ${mine.map((c) => c.state).join(', ')}` };
  if (buckets.some((b) => b === 'pending')) return { verdict: 'pending', why: `${name} is still running` };
  if (buckets.every((b) => b === 'pass')) return { verdict: 'pass', why: `${name} passed` };
  return { verdict: 'fail', why: `${name} ended ${mine.map((c) => c.state).join(', ')}` };
}

/** Does `whoami` answer as this project's own hand-run seat? */
export function answersAsHandRun(whoamiOut, projectSlug) {
  const m = /Acting as:\s+(\S+)\s+hand-run\b/.exec(String(whoamiOut || ''));
  return Boolean(m) && m[1].toLowerCase() === String(projectSlug).toLowerCase();
}

/**
 * For a project that already ran its own copy of the loop (SP-159): which
 * of its files the setup replaces, and which of its files it leaves in
 * place beside them. `all` is the setup's file list (each with `to` and
 * `status`); `projectFiles` every path on the project's main
 * (`git ls-tree -r --name-only`). "Beside" means in a folder the setup
 * writes into (not the repository's top folder, and not `loop/`, which is
 * the setup's own), or anywhere under `.claude/skills/`: where an old
 * loop's files live. Nothing is deleted; the lists are for the person
 * reading the pull request.
 */
export function oldCopyLists(all, projectFiles) {
  const written = new Set(all.map((f) => f.to));
  const replaced = all.filter((f) => f.status === 'replaces').map((f) => f.to).sort();
  const folders = new Set(all.map((f) => f.to.split('/').slice(0, -1).join('/')).filter((d) => d && d !== 'loop' && !d.startsWith('loop/')));
  const beside = (p) => folders.has(p.split('/').slice(0, -1).join('/')) || p.startsWith('.claude/skills/');
  const leftInPlace = [...new Set(projectFiles)].filter((p) => p && !written.has(p) && beside(p)).sort();
  return { replaced, leftInPlace };
}
