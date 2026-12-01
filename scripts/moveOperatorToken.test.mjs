// scripts/move_operator_token.sh (SP-465) against a stand-in doppler that
// keeps its configs, secrets and service tokens in a JSON file, so no test
// ever reaches the real Doppler. The stand-in scopes a service token to its
// one config the way Doppler does, gives a branch config (any config whose
// environment's root config is another) every secret of that root it does
// not hold itself, as Doppler does, and records every command line it is
// given, so the tests can say no value was ever on one. Knobs on the vault:
// `refuse` ('set', 'create', or 'set-after-delete': a write to a branch
// config once anything was removed), `sameIsInherited` (a write to a branch
// config of the value it already inherits stores nothing of its own), and
// `unscoped` (a service token reads every config).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OPERATOR_SECRET as KEY } from './lib/operatorToken.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const OWN = JSON.parse(readFileSync(join(REPO, 'spirality.project.json'), 'utf8'));
const SECRET_VALUE = 'operator-standin-value-7d21';

const FAKE = String.raw`#!/usr/bin/env node
const fs = require('fs');
const VAULT = process.env.FAKE_VAULT;
const v = JSON.parse(fs.readFileSync(VAULT, 'utf8'));
const args = process.argv.slice(2).filter((a) => a !== '--no-check-version');
fs.appendFileSync(VAULT + '.calls', JSON.stringify(args) + '\n');
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const save = () => fs.writeFileSync(VAULT, JSON.stringify(v));
const die = (m) => { process.stderr.write('Doppler Error: ' + m + '\n'); process.exit(1); };
const tokenConfig = process.env.DOPPLER_TOKEN ? v.tokens[process.env.DOPPLER_TOKEN] : null;
if (process.env.DOPPLER_TOKEN && !tokenConfig) die('Invalid Auth token');
const reach = (c) => { if (tokenConfig && tokenConfig !== c && !v.unscoped) die('This token does not have access to requested config'); };
const [a, b, c] = args;
const rootOf = (name) => { const cfg = v.configs[name]; const root = cfg && cfg.environment !== name ? v.configs[cfg.environment] : null; return root || null; };
const read = (name, key) => { const cfg = v.configs[name]; if (key in cfg.secrets) return cfg.secrets[key]; const root = rootOf(name); return root && key in root.secrets ? root.secrets[key] : undefined; };
const names = (name) => [...new Set([...Object.keys(v.configs[name].secrets), ...Object.keys((rootOf(name) || { secrets: {} }).secrets)])];
if (a === 'configs' && b === 'get') { reach(c); const cfg = v.configs[c]; if (!cfg) die('Could not find requested config'); console.log(JSON.stringify({ name: c, environment: cfg.environment })); process.exit(0); }
if (a === 'configs' && b === 'create') { if (v.refuse === 'create') die('forbidden'); v.configs[c] = { environment: opt('--environment'), secrets: {} }; save(); process.exit(0); }
if (a === 'configs' && b === 'tokens' && c === 'create') { const t = 'dp.st.' + opt('--config') + '.' + Object.keys(v.tokens).length + 'x'; v.tokens[t] = opt('--config'); save(); console.log(t); process.exit(0); }
if (a === 'secrets' && (b === undefined || b.startsWith('--'))) { const cfgName = opt('--config'); reach(cfgName); const cfg = v.configs[cfgName]; if (!cfg) die('Could not find requested config'); console.log(names(cfgName).join('\n')); process.exit(0); }
const cfgName = opt('--config'); reach(cfgName);
const cfg = v.configs[cfgName]; if (!cfg) die('Could not find requested config');
if (a === 'secrets' && b === 'get') { const value = read(cfgName, c); if (value === undefined) die('Could not find requested secret: ' + c); console.log(value); process.exit(0); }
if (a === 'secrets' && b === 'set') {
  if (v.refuse === 'set') die('forbidden');
  if (v.refuse === 'set-after-delete' && v.deleted && rootOf(cfgName)) die('forbidden');
  const value = fs.readFileSync(0, 'utf8');
  const root = rootOf(cfgName);
  if (!(v.sameIsInherited && root && root.secrets[c] === value)) cfg.secrets[c] = value;
  save(); console.log('| NAME | VALUE |\n| ' + c + ' | ' + value + ' |'); process.exit(0);
}
if (a === 'secrets' && b === 'delete') { delete cfg.secrets[c]; v.deleted = true; save(); process.exit(0); }
die('stand-in does not know: ' + args.join(' '));
`;

function scratch(vault, manifest = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'move-operator-'));
  mkdirSync(join(dir, 'repo', 'scripts'), { recursive: true });
  copyFileSync(join(REPO, 'scripts/move_operator_token.sh'), join(dir, 'repo/scripts/move_operator_token.sh'));
  symlinkSync(join(REPO, 'scripts/project_config.mjs'), join(dir, 'repo/scripts/project_config.mjs'));
  const tokenFile = join(dir, 'home', '.config', 'lanes.doppler-token');
  writeFileSync(join(dir, 'repo', 'spirality.project.json'), JSON.stringify({
    ...OWN, dopplerProject: 'proj', dopplerConfig: 'dev', dopplerOperatorConfig: 'dev_operator', dopplerLaneTokenFile: tokenFile, ...manifest,
  }));
  writeFileSync(join(dir, 'doppler'), FAKE, { mode: 0o755 });
  writeFileSync(join(dir, 'vault.json'), JSON.stringify({ tokens: {}, ...vault }));
  const run = () => {
    const { DOPPLER_TOKEN: _outer, ...env } = process.env;
    const r = spawnSync('bash', [join(dir, 'repo/scripts/move_operator_token.sh')], {
      cwd: join(dir, 'repo'), encoding: 'utf8',
      env: { ...env, DOPPLER_BIN: join(dir, 'doppler'), FAKE_VAULT: join(dir, 'vault.json'), SPIRALITY_PROJECT: '' },
    });
    return { ...r, vault: JSON.parse(readFileSync(join(dir, 'vault.json'), 'utf8')), calls: existsSync(join(dir, 'vault.json.calls')) ? readFileSync(join(dir, 'vault.json.calls'), 'utf8') : '' };
  };
  return { dir, run, tokenFile, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const START = () => ({ configs: { dev: { environment: 'dev', secrets: { [KEY]: SECRET_VALUE, TRACKER_TOKEN_LOOP_BUILD: 'build' } } } });
const neverShown = (r) => {
  for (const where of [r.stdout, r.stderr, r.calls]) assert.ok(!where.includes(SECRET_VALUE), `the value was shown or on a command line:\n${where}`);
};

test('move_operator_token.sh moves the sign-in, makes an owner-only lanes\' token scoped to the lanes\' config, and reads every step back (SP-465)', () => {
  const s = scratch(START());
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    for (const step of [1, 2, 3, 4, 5]) assert.match(r.stdout, new RegExp(`^step ${step}: `, 'm'));
    assert.ok(!/FAILED/.test(r.stdout + r.stderr));
    assert.equal(r.stdout.trim().split('\n').at(-1), `${KEY}: only in dev_operator`);
    assert.equal(r.vault.configs.dev_operator.environment, 'dev');
    assert.equal(r.vault.configs.dev_operator.secrets[KEY], SECRET_VALUE);
    assert.ok(!(KEY in r.vault.configs.dev.secrets), 'still in the lanes\' config');
    assert.equal(r.vault.configs.dev.secrets.TRACKER_TOKEN_LOOP_BUILD, 'build', 'a lane\'s own sign-in was touched');
    const token = readFileSync(s.tokenFile, 'utf8').trim();
    assert.equal(r.vault.tokens[token], 'dev', 'the lanes\' token is not scoped to the lanes\' config');
    assert.equal(statSync(s.tokenFile).mode & 0o777, 0o600);
    assert.ok(!r.stdout.includes(token), 'the lanes\' token was printed');
    neverShown(r);
    // Run again: every step already done, nothing new made.
    const again = s.run();
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.match(again.stdout, /is there already/);
    assert.match(again.stdout, /holds a token that reads proj\/dev already/);
    assert.equal(Object.keys(again.vault.tokens).length, 1);
    assert.equal(again.stdout.trim().split('\n').at(-1), `${KEY}: only in dev_operator`);
  } finally { s.cleanup(); }
});

test('with Doppler\'s branch inheritance, step 2 writes the operator\'s copy as its own value, so the removal never touches it (SP-465 review)', () => {
  const s = scratch(START());
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /wrote TRACKER_TOKEN_OPERATOR to proj\/dev_operator as its own value/);
    assert.doesNotMatch(r.stdout, /wrote .* back to/);
    assert.equal(r.vault.configs.dev_operator.secrets[KEY], SECRET_VALUE, 'the operator\'s copy is not its own');
    neverShown(r);
  } finally { s.cleanup(); }
});

test('an inherited copy whose write-back after the removal is refused goes back to the lanes\' config, never lost (SP-465 review)', () => {
  const s = scratch({ ...START(), sameIsInherited: true, refuse: 'set-after-delete' });
  try {
    const r = s.run();
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /FAILED: .*writing it back was refused\. TRACKER_TOKEN_OPERATOR was put back in proj\/dev and reads back the same there, so nothing is lost/);
    assert.equal(r.vault.configs.dev.secrets[KEY], SECRET_VALUE, 'the sign-in was lost from both configs');
    assert.doesNotMatch(r.stdout, /^step 5/m);
    assert.ok(!r.stdout.includes(': only in '), r.stdout);
    neverShown(r);
  } finally { s.cleanup(); }
});

test('an inherited copy is written back after the removal when Doppler kept the first write as inherited', () => {
  const s = scratch({ ...START(), sameIsInherited: true });
  try {
    const r = s.run();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /wrote TRACKER_TOKEN_OPERATOR back to proj\/dev_operator after the removal touched it/);
    assert.equal(r.vault.configs.dev_operator.secrets[KEY], SECRET_VALUE);
    assert.ok(!(KEY in r.vault.configs.dev.secrets));
    neverShown(r);
  } finally { s.cleanup(); }
});

test('a refused write leaves the sign-in in the lanes\' config and makes no lanes\' token', () => {
  const s = scratch({ ...START(), refuse: 'set' });
  try {
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAILED: Doppler refused to write .* to proj\/dev_operator/);
    assert.equal(r.vault.configs.dev.secrets[KEY], SECRET_VALUE);
    assert.ok(!existsSync(s.tokenFile));
    assert.doesNotMatch(r.stdout, /^step 3/m);
    neverShown(r);
  } finally { s.cleanup(); }
});

test('two different values, one in each config, stop it before anything is removed', () => {
  const start = START();
  start.configs.dev_operator = { environment: 'dev', secrets: { [KEY]: 'another-value' } };
  const s = scratch(start);
  try {
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /in both dev and dev_operator, with different values/);
    assert.equal(r.vault.configs.dev.secrets[KEY], SECRET_VALUE);
    assert.equal(r.vault.configs.dev_operator.secrets[KEY], 'another-value');
    neverShown(r);
  } finally { s.cleanup(); }
});

test('a lanes\' token that can still read the operator\'s config fails the end check, never a success line', () => {
  const s = scratch({ ...START(), unscoped: true });
  try {
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the lanes' token can still read .* not scoped to dev alone/);
    assert.ok(!r.stdout.includes(': only in '), r.stdout);
    neverShown(r);
  } finally { s.cleanup(); }
});

test('an operator config not named for the lanes\' environment, or a token file inside the repository, is refused before anything changes', () => {
  for (const [manifest, said] of [
    [{ dopplerOperatorConfig: 'operator' }, /must start with "dev_"/],
    [{ dopplerOperatorConfig: 'dev' }, /is the lanes' own config/],
    [{ dopplerOperatorConfig: null }, /names no dopplerOperatorConfig/],
  ]) {
    const s = scratch(START(), manifest);
    try {
      const r = s.run();
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, said);
      assert.equal(r.vault.configs.dev.secrets[KEY], SECRET_VALUE);
      assert.ok(!r.vault.configs.dev_operator);
    } finally { s.cleanup(); }
  }
  const s = scratch(START());
  try {
    const manifestFile = join(s.dir, 'repo', 'spirality.project.json');
    const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
    writeFileSync(manifestFile, JSON.stringify({ ...m, dopplerLaneTokenFile: join(s.dir, 'repo', 'lanes.doppler-token') }));
    const r = s.run();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is inside the repository/);
  } finally { s.cleanup(); }
});
