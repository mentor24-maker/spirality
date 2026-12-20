// scripts/scope_project_lanes.sh (SP-608) against a stand-in doppler that keeps
// its projects, configs and service tokens in a JSON file, so no test ever
// reaches the real Doppler. A service token reads the one project/config it was
// made for, as Doppler's do; the stand-in records every command line so the
// tests can say no token was ever on one. Knobs on the vault: `unscoped` (a
// service token reads every config) and `refuse` (a project name whose token
// creation is refused).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const OWN = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));

const FAKE = String.raw`#!/usr/bin/env node
const fs = require('fs');
const VAULT = process.env.FAKE_VAULT;
const v = JSON.parse(fs.readFileSync(VAULT, 'utf8'));
const args = process.argv.slice(2).filter((a) => a !== '--no-check-version');
fs.appendFileSync(VAULT + '.calls', JSON.stringify(args) + '\n');
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const die = (m) => { process.stderr.write('Doppler Error: ' + m + '\n'); process.exit(1); };
const tokenFor = process.env.DOPPLER_TOKEN ? v.tokens[process.env.DOPPLER_TOKEN] : null;
if (process.env.DOPPLER_TOKEN && !tokenFor) die('Invalid Auth token');
const [a, b, c] = args;
const project = opt('--project'), config = opt('--config');
if (tokenFor && !v.unscoped && (tokenFor.project !== project || tokenFor.config !== config)) die('This token does not have access to requested config');
if (a === 'configs' && b === 'tokens' && c === 'create') {
  if (v.refuse === project) die('forbidden');
  const t = 'dp.st.' + project + '.' + Object.keys(v.tokens).length + 'x';
  v.tokens[t] = { project, config };
  fs.writeFileSync(VAULT, JSON.stringify(v));
  console.log(t); process.exit(0);
}
if (a === 'secrets') { if (!(v.projects[project] || []).includes(config)) die('Could not find requested config'); console.log('SOME_KEY'); process.exit(0); }
die('stand-in does not know: ' + args.join(' '));
`;

// Projects, each a folder with a manifest; `extra` is merged into the manifest,
// `pkg` is written as the project's package.json.
function scratch({ projects, vault = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'scope-lanes-'));
  mkdirSync(join(dir, 'repo', 'scripts'), { recursive: true });
  copyFileSync(join(REPO, 'scripts/scope_project_lanes.sh'), join(dir, 'repo/scripts/scope_project_lanes.sh'));
  symlinkSync(join(REPO, 'scripts/project_config.mjs'), join(dir, 'repo/scripts/project_config.mjs'));
  symlinkSync(join(REPO, 'lib'), join(dir, 'repo/lib'));
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'repo/node_modules'));
  writeFileSync(join(dir, 'repo/package.json'), readFileSync(join(REPO, 'package.json')));
  writeFileSync(join(dir, 'repo', 'spirality.project.json'), JSON.stringify({ ...OWN, dopplerProject: 'home', dopplerConfig: 'dev', dopplerOperatorConfig: 'dev_operator', dopplerLaneTokenFile: join(dir, 'home-lanes.token') }));
  const folders = [];
  for (const p of projects) {
    const f = join(dir, 'proj-' + p.slug);
    mkdirSync(f);
    writeFileSync(join(f, 'spirality.project.json'), JSON.stringify({ ...OWN, projectSlug: p.slug, dopplerProject: p.slug, dopplerConfig: 'dev', dopplerOperatorConfig: null, dopplerLaneTokenFile: p.file ?? null, ...(p.extra ?? {}) }));
    if (p.pkg) writeFileSync(join(f, 'package.json'), JSON.stringify(p.pkg));
    if (p.runner !== undefined) { mkdirSync(join(f, 'scripts')); writeFileSync(join(f, 'scripts/loop_runner.sh'), p.runner); }
    if (p.rawManifest) writeFileSync(join(f, 'spirality.project.json'), p.rawManifest);
    folders.push(f);
  }
  writeFileSync(join(dir, 'doppler'), FAKE, { mode: 0o755 });
  const configs = { home: ['dev', 'dev_operator'] };
  for (const p of projects) configs[p.slug] = ['dev', 'prd'];
  writeFileSync(join(dir, 'vault.json'), JSON.stringify({ tokens: {}, projects: configs, ...vault }));
  const run = (args = [], extraEnv = {}) => {
    const { DOPPLER_TOKEN: _outer, ...env } = process.env;
    const r = spawnSync('bash', [join(dir, 'repo/scripts/scope_project_lanes.sh'), ...args, ...folders], {
      cwd: join(dir, 'repo'), encoding: 'utf8',
      env: { ...env, HOME: join(dir, 'home'), DOPPLER_BIN: join(dir, 'doppler'), FAKE_VAULT: join(dir, 'vault.json'), SPIRALITY_PROJECT: '', ...extraEnv },
    });
    return { ...r, vault: JSON.parse(readFileSync(join(dir, 'vault.json'), 'utf8')), calls: existsSync(join(dir, 'vault.json.calls')) ? readFileSync(join(dir, 'vault.json.calls'), 'utf8') : '' };
  };
  return { dir, folders, run, home: join(dir, 'home'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const tokenPath = (s, slug) => join(s.home, '.config', 'spirality', `${slug}-lanes.doppler-token`);

test('scope_project_lanes.sh scopes every project to its own config, owner-only, reads each back, and says what each manifest still needs (SP-608)', () => {
  const s = scratch({ projects: [{ slug: 'alpha' }, { slug: 'beta' }] });
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    for (const slug of ['alpha', 'beta']) {
      const file = tokenPath(s, slug);
      const token = readFileSync(file, 'utf8').trim();
      assert.deepEqual(r.vault.tokens[token], { project: slug, config: 'dev' }, `${slug}'s token is not scoped to its own config`);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.ok(!r.stdout.includes(token) && !r.stderr.includes(token) && !r.calls.includes(token), 'a token was shown or on a command line');
      assert.match(r.stdout, new RegExp(`proj-${slug}: scoped: ${slug}/dev, token in .*${slug}-lanes\\.doppler-token; its manifest still needs a pull request.*"dopplerLaneTokenFile"`));
    }
    assert.match(r.stdout, /^step 3: alpha: the token reads alpha\/dev and none of home$/m);
    // Run again: nothing new made, and a manifest that now names the file needs nothing.
    const again = s.run();
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.match(again.stdout, /holds a token that reads alpha\/dev already/);
    assert.equal(Object.keys(again.vault.tokens).length, 2);
  } finally { s.cleanup(); }
});

test('a project whose manifest says ownLanes is left out with one line naming the decision, and the others go on (SP-636)', () => {
  const s = scratch({ projects: [{ slug: 'alpha', extra: { ownLanes: 'WC-278' } }, { slug: 'beta' }] });
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /^ {2}proj-alpha: LEFT OUT: proj-alpha runs its own lanes \(WC-278\), so Spirality makes no lane token for it\. No token made$/m);
    assert.ok(!existsSync(tokenPath(s, 'alpha')), 'no token file for the project that runs its own lanes');
    assert.equal(Object.keys(r.vault.tokens).length, 1, 'only beta got a token');
    assert.ok(existsSync(tokenPath(s, 'beta')));
  } finally { s.cleanup(); }
});

test('a project whose manifest already names the file needs no manifest change, and the file is where the manifest says', () => {
  const s = scratch({ projects: [{ slug: 'alpha' }] });
  try {
    const file = join(s.dir, 'elsewhere', 'a.token');
    writeFileSync(join(s.folders[0], 'spirality.project.json'), JSON.stringify({ ...OWN, projectSlug: 'alpha', dopplerProject: 'alpha', dopplerConfig: 'dev', dopplerOperatorConfig: null, dopplerLaneTokenFile: file }));
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(existsSync(file));
    assert.match(r.stdout, /proj-alpha: scoped: alpha\/dev, token in .*a\.token$/m);
    assert.doesNotMatch(r.stdout, /still needs a pull request/);
  } finally { s.cleanup(); }
});

test('a project whose commands name another Doppler config is left out and named, not broken; --include takes it anyway', () => {
  const s = scratch({ projects: [{ slug: 'alpha' }, { slug: 'wide', pkg: { scripts: { sync: 'doppler run --project wide --config prd -- node x.mjs' } } }] });
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /proj-wide: LEFT OUT: its commands name Doppler config prd besides dev/);
    assert.ok(!existsSync(tokenPath(s, 'wide')), 'a token was made for a project that was left out');
    assert.equal(Object.keys(r.vault.tokens).length, 1);
    assert.match(r.stdout, /proj-alpha: scoped/);
    const forced = s.run(['--include', 'wide']);
    assert.equal(forced.status, 0, forced.stderr + forced.stdout);
    assert.match(forced.stdout, /proj-wide: scoped: wide\/dev/);
    assert.ok(existsSync(tokenPath(s, 'wide')));
  } finally { s.cleanup(); }
});

test('a project that fails is named and the others go on; a token that can read Spirality\'s own config is refused', () => {
  const refused = scratch({ projects: [{ slug: 'alpha' }, { slug: 'beta' }], vault: { refuse: 'alpha' } });
  try {
    const r = refused.run();
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /FAILED: proj-alpha: NOT SCOPED: Doppler refused to make a service token for alpha\/dev/);
    assert.match(r.stdout, /proj-beta: scoped: beta\/dev/);
    assert.ok(existsSync(tokenPath(refused, 'beta')));
    assert.match(r.stdout, /1 project\(s\) failed, named above/);
  } finally { refused.cleanup(); }
  const wide = scratch({ projects: [{ slug: 'alpha' }], vault: { unscoped: true } });
  try {
    const r = wide.run();
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /NOT SCOPED: the token in .* can read home\/dev, so it is not scoped/);
  } finally { wide.cleanup(); }
});

test('a project in Spirality\'s own Doppler project, or with its token file inside its repository, is refused', () => {
  const s = scratch({ projects: [{ slug: 'alpha', extra: { dopplerProject: 'home' } }, { slug: 'beta' }] });
  try {
    writeFileSync(join(s.folders[1], 'spirality.project.json'), JSON.stringify({ ...OWN, projectSlug: 'beta', dopplerProject: 'beta', dopplerConfig: 'dev', dopplerOperatorConfig: null, dopplerLaneTokenFile: join(s.folders[1], 'lanes.token') }));
    const r = s.run();
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /proj-alpha: NOT SCOPED: it uses Doppler project home, which is Spirality's own/);
    assert.match(r.stderr, /proj-beta: NOT SCOPED: .*lanes\.token is inside the project's repository/);
    assert.equal(Object.keys(r.vault.tokens).length, 0);
  } finally { s.cleanup(); }
});

test('a project running its own runner copy that ignores the token file is left out with no token; one whose copy reads it is scoped (SP-608)', () => {
  const s = scratch({ projects: [{ slug: 'own', runner: '#!/bin/bash\necho old\n' }, { slug: 'new', runner: '# reads dopplerLaneTokenFile\n' }] });
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /proj-own: LEFT OUT: its lanes run a runner/);
    assert.ok(!existsSync(tokenPath(s, 'own')), 'a token was made for a runner that would ignore it');
    assert.match(r.stdout, /proj-new: scoped/);
  } finally { s.cleanup(); }
});

test('what the loop-build launchd job runs decides, not a stale copy in the project: Spirality\'s runner scopes it, its own copy that ignores the field leaves it out (SP-608)', () => {
  const s = scratch({ projects: [
    { slug: 'stale', runner: '#!/bin/bash\necho old\n', extra: { launchdPrefix: 'com.stale' } },
    { slug: 'mine', runner: '#!/bin/bash\necho old\n', extra: { launchdPrefix: 'com.mine' } },
  ] });
  try {
    const agents = join(s.home, 'Library', 'LaunchAgents');
    mkdirSync(agents, { recursive: true });
    const ours = join(s.dir, 'repo/scripts/loop_runner.sh');
    writeFileSync(ours, '# reads dopplerLaneTokenFile\n');
    const plist = (r) => `<plist><dict><key>ProgramArguments</key><array><string>${r}</string><string>loop-build</string></array></dict></plist>\n`;
    writeFileSync(join(agents, 'com.stale.loop-build.plist'), plist(ours));
    writeFileSync(join(agents, 'com.mine.loop-build.plist'), plist(join(s.folders[1], 'scripts/loop_runner.sh')));
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /proj-stale: scoped/);
    assert.match(r.stdout, /proj-mine: LEFT OUT: its lanes run a runner/);
    assert.ok(!existsSync(tokenPath(s, 'mine')), 'a token was made for a runner that would ignore it');
  } finally { s.cleanup(); }
});

test('a manifest Spirality cannot read is named with the loader\'s own reason, not as one naming no Doppler project', () => {
  const s = scratch({ projects: [{ slug: 'bad', rawManifest: JSON.stringify({ dopplerProject: 'bad', dopplerConfig: 'dev' }) }] });
  try {
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /could not read its manifest: .*manifestVersion/);
    assert.doesNotMatch(r.stderr, /names no dopplerProject/);
  } finally { s.cleanup(); }
});
