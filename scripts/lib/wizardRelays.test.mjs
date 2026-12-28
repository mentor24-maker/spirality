// Which relays run a project's own copy of the loop (scripts/lib/wizardRelays.mjs, SP-500).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wizardRelays, plistString } from './wizardRelays.mjs';

const HELPER = join(dirname(fileURLToPath(import.meta.url)), 'wizardRelays.mjs');

const plist = (program, dir) => `<plist><dict>
    <key>ProgramArguments</key>
    <array>
        <string>${program}</string>
    </array>
    <key>WorkingDirectory</key>
    <string>${dir}</string>
</dict></plist>
`;

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'wizard-relays-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'spirality');
  const agents = join(root, 'agents');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(agents);
  const project = (name, manifest) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    if (manifest) writeFileSync(join(dir, 'spirality.project.json'), JSON.stringify(manifest));
    return dir;
  };
  const relay = (label, program, dir) => writeFileSync(join(agents, `${label}.plist`), plist(program, dir));
  return { root, repo, agents, project, relay };
}

test('lists only the relay that runs another checkout, and not the ones on Spirality\'s script', (t) => {
  const s = setup(t);
  const own = join(s.repo, 'scripts', 'run_relay.sh');
  const other = s.project('other', { projectSlug: 'other' });
  s.relay('com.x.relay', own, s.repo);
  s.relay('com.y.relay', own, s.project('third', { projectSlug: 'third' }));
  s.relay('com.other.relay', join(other, 'scripts', 'run_relay.sh'), other);
  assert.deepEqual(wizardRelays({ agentsDir: s.agents, repo: s.repo }), [
    { plist: join(s.agents, 'com.other.relay.plist'), project: { slug: 'other', checkout: other, lane: 'other' } },
  ]);
});

test('a plist whose folder has no spirality.project.json is skipped, with the reason', (t) => {
  const s = setup(t);
  const bare = s.project('bare');
  s.relay('com.bare.relay', join(bare, 'scripts', 'run_relay.sh'), bare);
  const [r] = wizardRelays({ agentsDir: s.agents, repo: s.repo });
  assert.equal(r.project, undefined);
  assert.match(r.skipped, /holds no spirality\.project\.json/);
});

test('a missing folder, an unusable slug and the older productSlug name', (t) => {
  const s = setup(t);
  s.relay('com.a.relay', '/elsewhere/run_relay.sh', join(s.root, 'gone'));
  const noslug = s.project('noslug', { name: 'x' });
  s.relay('com.b.relay', '/elsewhere/run_relay.sh', noslug);
  const old = s.project('old', { productSlug: 'old' });
  s.relay('com.c.relay', '/elsewhere/run_relay.sh', old);
  const got = wizardRelays({ agentsDir: s.agents, repo: s.repo });
  assert.match(got[0].skipped, /is not a folder/);
  assert.match(got[1].skipped, /no usable projectSlug/);
  assert.deepEqual(got[2].project, { slug: 'old', checkout: old, lane: 'old' });
});

test('only *.relay.plist files are read; a bus relay and a missing folder give nothing', (t) => {
  const s = setup(t);
  const other = s.project('other', { projectSlug: 'other' });
  s.relay('com.starcaster.bus-relay', join(other, 'scripts', 'run_relay.sh'), other);
  assert.deepEqual(wizardRelays({ agentsDir: s.agents, repo: s.repo }), []);
  assert.deepEqual(wizardRelays({ agentsDir: join(s.root, 'nope'), repo: s.repo }), []);
});

test('the command prints one tab-separated line per project and per skip', (t) => {
  const s = setup(t);
  const other = s.project('other', { projectSlug: 'other' });
  const bare = s.project('bare');
  s.relay('com.other.relay', '/x/run_relay.sh', other);
  s.relay('com.bare.relay', '/x/run_relay.sh', bare);
  const r = spawnSync('node', [HELPER, '--agents', s.agents, '--repo', s.repo], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.equal(lines[0].split('\t')[0], 'skipped');
  assert.equal(lines[1], `project\tother\t${other}\tother`);
  assert.equal(spawnSync('node', [HELPER], { encoding: 'utf8' }).status, 2);
});

test('plistString reads the first string after a key', () => {
  assert.equal(plistString(plist('/a/b', '/c'), 'WorkingDirectory'), '/c');
  assert.equal(plistString('<plist/>', 'WorkingDirectory'), '');
});

test('--own lists the projects whose relay runs Spirality\'s script, and not Spirality\'s own relay or a wizard copy (SP-499)', (t) => {
  const s = setup(t);
  const own = join(s.repo, 'scripts', 'run_relay.sh');
  const third = s.project('third', { projectSlug: 'third' });
  const other = s.project('other', { projectSlug: 'other' });
  s.relay('com.x.relay', own, s.repo);
  s.relay('com.y.relay', own, third);
  s.relay('com.other.relay', join(other, 'scripts', 'run_relay.sh'), other);
  assert.deepEqual(wizardRelays({ agentsDir: s.agents, repo: s.repo, own: true }), [
    { plist: join(s.agents, 'com.y.relay.plist'), project: { slug: 'third', checkout: third, lane: 'third' } },
  ]);
  const cli = spawnSync('node', [HELPER, '--own', '--agents', s.agents, '--repo', s.repo], { encoding: 'utf8' });
  assert.equal(cli.stdout, `project\tthird\t${third}\tthird\n`);
});

test('the lane name is read from laneName, else the slug, and a bad one falls back to the slug', (t) => {
  const s = setup(t);
  const a = s.project('a', { projectSlug: 'cassidy', laneName: 'phoebe' });
  const b = s.project('b', { projectSlug: 'bee', laneName: 'Not A Slug' });
  s.relay('com.a.relay', '/x/run_relay.sh', a);
  s.relay('com.b.relay', '/x/run_relay.sh', b);
  const got = wizardRelays({ agentsDir: s.agents, repo: s.repo });
  assert.deepEqual(got.map((r) => r.project), [
    { slug: 'cassidy', checkout: a, lane: 'phoebe' },
    { slug: 'bee', checkout: b, lane: 'bee' },
  ]);
  const cli = spawnSync('node', [HELPER, '--agents', s.agents, '--repo', s.repo], { encoding: 'utf8' });
  assert.match(cli.stdout, new RegExp(`^project\\tcassidy\\t${a}\\tphoebe$`, 'm'));
});

test('a project whose manifest sets ownLanes is listed like any other (SP-807)', (t) => {
  const s = setup(t);
  const apart = s.project('apart', { projectSlug: 'apart', ownLanes: 'X-1' });
  s.relay('com.apart.relay', join(apart, 'scripts', 'run_relay.sh'), apart);
  assert.deepEqual(wizardRelays({ agentsDir: s.agents, repo: s.repo }), [
    { plist: join(s.agents, 'com.apart.relay.plist'), project: { slug: 'apart', checkout: apart, lane: 'apart' } },
  ]);
});

test('--all lists every relay, Spirality\'s own and the ones on its script included (SP-807)', (t) => {
  const s = setup(t);
  writeFileSync(join(s.repo, 'spirality.project.json'), JSON.stringify({ projectSlug: 'spirality' }));
  const own = join(s.repo, 'scripts', 'run_relay.sh');
  const other = s.project('other', { projectSlug: 'other' });
  const third = s.project('third', { projectSlug: 'third' });
  s.relay('com.a.relay', own, s.repo);
  s.relay('com.b.relay', own, third);
  s.relay('com.c.relay', join(other, 'scripts', 'run_relay.sh'), other);
  const slugs = wizardRelays({ agentsDir: s.agents, repo: s.repo, all: true }).map((r) => r.project.slug);
  assert.deepEqual(slugs, ['spirality', 'third', 'other']);
});
