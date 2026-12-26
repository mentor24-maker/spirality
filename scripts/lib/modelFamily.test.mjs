// Which model family a lane's next pass runs on (SP-762): the Settings page's
// id, or, for Claude's default, the `model` setting Claude Code itself reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FAMILIES, familyOf, passFamily } from './modelFamily.mjs';
import { MODELS } from './laneModels.mjs';

const SCRIPT = fileURLToPath(new URL('./modelFamily.mjs', import.meta.url));

function folders(settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'model-family-'));
  const cwd = join(dir, 'project');
  const home = join(dir, 'home');
  for (const [where, name, value] of [[cwd, 'settings.local.json', settings.local], [cwd, 'settings.json', settings.project], [home, 'settings.json', settings.home]]) {
    if (value === undefined) continue;
    mkdirSync(join(where, '.claude'), { recursive: true });
    writeFileSync(join(where, '.claude', name), value.raw !== undefined ? value.raw : JSON.stringify({ model: value }));
  }
  mkdirSync(cwd, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { dir, cwd, home };
}

test('the families come from the Settings page list, never a second one', () => {
  assert.deepEqual([...FAMILIES].sort(), ['fable', 'haiku', 'opus', 'sonnet']);
  for (const m of MODELS) assert.ok(FAMILIES.includes(familyOf(m.id)), m.id);
});

test('a short name, a full id and a context suffix all name their family; anything else names none', () => {
  assert.equal(familyOf('fable'), 'fable');
  assert.equal(familyOf('opus[1m]'), 'opus');
  assert.equal(familyOf('claude-opus-5-6'), 'opus', 'a newer id of a known family');
  assert.equal(familyOf('opusplan'), '');
  assert.equal(familyOf('best'), '');
  assert.equal(familyOf(''), '');
  assert.equal(familyOf(undefined), '');
});

test('a model the Settings page chose is its family, whatever the settings files say', () => {
  const f = folders({ home: 'opus' });
  try {
    assert.equal(passFamily({ chosen: 'claude-sonnet-5-5', cwd: f.cwd, home: f.home }), 'sonnet');
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('Claude\'s default is read from the project\'s local settings, then its settings, then the home ones, each time it is asked', () => {
  const f = folders({ home: 'fable' });
  try {
    assert.equal(passFamily({ chosen: 'default', cwd: f.cwd, home: f.home }), 'fable');
    writeFileSync(join(f.home, '.claude', 'settings.json'), JSON.stringify({ model: 'claude-opus-5-6' }));
    assert.equal(passFamily({ chosen: 'default', cwd: f.cwd, home: f.home }), 'opus', 'changing the default by hand is seen at the next read');
    mkdirSync(join(f.cwd, '.claude'), { recursive: true });
    writeFileSync(join(f.cwd, '.claude', 'settings.json'), JSON.stringify({ model: 'sonnet' }));
    assert.equal(passFamily({ chosen: 'default', cwd: f.cwd, home: f.home }), 'sonnet');
    writeFileSync(join(f.cwd, '.claude', 'settings.local.json'), JSON.stringify({ model: 'haiku' }));
    assert.equal(passFamily({ chosen: 'default', cwd: f.cwd, home: f.home }), 'haiku');
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('a default that cannot be worked out answers nothing, so the lane runs its pass', () => {
  for (const settings of [{}, { home: { raw: '{not json' } }, { home: { raw: '{"model": 5}' } }, { home: 'opusplan' }]) {
    const f = folders(settings);
    try {
      assert.equal(passFamily({ chosen: 'default', cwd: f.cwd, home: f.home }), '', JSON.stringify(settings));
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('the command prints the family on one line, or nothing, and always exits 0', () => {
  const f = folders({ home: 'fable' });
  try {
    const run = (...args) => spawnSync('node', [SCRIPT, ...args, '--cwd', f.cwd, '--home', f.home], { encoding: 'utf8' });
    const a = run('default');
    assert.equal(a.stdout, 'fable\n');
    assert.equal(a.status, 0);
    assert.equal(run('claude-haiku-5-5').stdout, 'haiku\n');
    const none = spawnSync('node', [SCRIPT, 'default', '--cwd', f.cwd, '--home', join(f.dir, 'nowhere')], { encoding: 'utf8' });
    assert.equal(none.stdout, '');
    assert.equal(none.status, 0);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('--setting prints the raw default setting a default pass would read, or a dash (SP-762)', () => {
  const set = folders({ home: 'opus[1m]' });
  const none = folders({});
  try {
    const run = (f) => spawnSync(process.execPath, [SCRIPT, 'default', '--setting', '--cwd', f.cwd, '--home', f.home], { encoding: 'utf8' }).stdout.trim();
    assert.equal(run(set), 'opus[1m]');
    assert.equal(run(none), '-');
  } finally {
    rmSync(set.dir, { recursive: true, force: true });
    rmSync(none.dir, { recursive: true, force: true });
  }
});
