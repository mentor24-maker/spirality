#!/usr/bin/env node
/**
 * `npm run doctor`: is every key this project expects actually in Doppler?
 * Looks in the Doppler project and config the project config names
 * (`dopplerProject`, `dopplerConfig`), and says which one it checked.
 * Prints expected names × configs as present / MISSING. Exit 0 when all are
 * there, 1 otherwise. It asks Doppler for NAMES ONLY (`--only-names`), so a
 * value never reaches this process, let alone the screen.
 *
 * Then it asks `npm run clickup -- repo-check` (under Doppler, with the
 * loop's own tracker sign-in) whether the tracker project's GitHub
 * repository field agrees with `githubRepo`: the same, empty (reported, with
 * where to fill it in) or different (a failure, both named). See
 * scripts/lib/repoCheck.mjs.
 *
 * Before the Doppler report it prints one warning line per old field name
 * the settings file still uses (`productSlug` for `projectSlug`, SP-130), so
 * Dane can see which projects still need the rename. A warning never changes
 * the exit code.
 */
import { spawnSync } from 'node:child_process';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_ACCOUNT_SWITCH_KEY, claudeAccountValid } from './lib/claudeAccount.mjs';
import { loadProjectConfig, oldNameWarning, ProjectConfigError } from '../lib/projectConfig.mjs';
import { doctorTarget, doctorReport, formatReport, claudeSignIn } from './lib/expectedSecrets.mjs';

let target;
const oldNames = [];
try {
  target = doctorTarget(loadProjectConfig({ onOldName: (oldName, newName, path) => oldNames.push({ oldName, newName, path }) }));
} catch (err) {
  if (!(err instanceof ProjectConfigError)) throw err;
  console.error(`doctor: the project config is not usable — ${err.message}`);
  process.exit(1);
}
const { project, configs, expected } = target;
for (const { oldName, newName, path } of oldNames) {
  console.log(`doctor: warning: ${oldNameWarning({ oldName, newName }, relative(process.cwd(), path) || path)}`);
}
if (oldNames.length) console.log('');

function namesIn(config) {
  const r = spawnSync('doppler', [
    'secrets', '--project', project, '--config', config, '--only-names', '--json', '--no-check-version',
  ], { encoding: 'utf8' });
  if (r.error) return { error: `could not run the doppler command (${r.error.code}); is the Doppler CLI installed?` };
  let parsed;
  try { parsed = JSON.parse(r.stdout); } catch { parsed = null; }
  if (r.status !== 0 || !parsed || parsed.error) {
    return { error: (parsed && parsed.error) || r.stderr.trim() || `doppler exited ${r.status}` };
  }
  return { names: new Set(Object.keys(parsed)) };
}

const present = {};
const problems = [];
for (const config of configs) {
  const { names, error } = namesIn(config);
  present[config] = names || null;
  if (error) problems.push(`${config}: ${error}`);
}

// The switch's value (an account name, never a token) is read only when the
// switch is there, and only printed when it is a plain account name.
function switchValueIn(config) {
  const r = spawnSync('doppler', ['secrets', 'get', CLAUDE_ACCOUNT_SWITCH_KEY, '--plain', '--project', project, '--config', config, '--no-check-version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}
const lanesNames = present[configs[0]];
const switchValue = lanesNames && lanesNames.has(CLAUDE_ACCOUNT_SWITCH_KEY) ? switchValueIn(configs[0]) : null;

const report = doctorReport(present, expected, configs, { switchValue });
console.log(`Doppler project ${project}, config ${configs.join(', ')} (names only, never values)\n`);
console.log(formatReport(report, configs));
if (lanesNames && expected.some((e) => e.name === CLAUDE_ACCOUNT_SWITCH_KEY)) {
  const { line } = claudeSignIn(lanesNames, switchValue);
  if (line) console.log(`\ndoctor: ${line}.`);
  else if (switchValue === '' || (switchValue != null && !claudeAccountValid(switchValue))) console.log(`\ndoctor: ${CLAUDE_ACCOUNT_SWITCH_KEY} is set but empty.`);
}
for (const p of problems) console.error(`\nCould not read config ${p}`);
for (const row of report.rows) {
  const where = Object.keys(row.cells).filter((c) => row.cells[c] === 'MUST GO');
  if (where.length) console.log(`\ndoctor: ${row.name} is still in ${where.join(', ')}, which the lanes read (MUST GO): run scripts/move_operator_token.sh to move it.`);
}
console.log(report.ok
  ? '\ndoctor: every expected key is in Doppler.'
  : '\ndoctor: something is MISSING or unreadable. Add keys only through the Doppler dashboard.');

// The tracker project's GitHub repository against githubRepo. Its own lines
// pass straight through; a check that could not run is a failure, never a pass.
const here = (file) => fileURLToPath(new URL(file, import.meta.url));
console.log('');
const repo = spawnSync(process.execPath, [here('./with_doppler.mjs'), process.execPath, here('./clickup.mjs'), 'repo-check'], {
  encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'],
});
const repoOk = repo.status === 0;
if (repo.error) console.error(`doctor: could not run the repository check (${repo.error.code}).`);
else if (!repoOk) console.log('doctor: the repository check FAILED (above).');

process.exit(report.ok && repoOk ? 0 : 1);
