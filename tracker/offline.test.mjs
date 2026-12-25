import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offlineEntryOf, offlineOf } from './offline.mjs';

const NOW = Date.parse('2026-12-24T20:00:00Z');
const at = (min) => new Date(NOW + min * 60_000).toISOString();
const source = (dir, slug = 'alpha') => ({ slug, logDir: dir, lane: slug });
const folder = () => mkdtempSync(join(tmpdir(), 'api-tracker-'));
const standdown = (dir, until, extra = {}) => writeFileSync(join(dir, 'alpha-standdown'), JSON.stringify({ until, setBy: 'alpha/loop-build', reason: 'SECRET LOG TEXT', writtenAt: at(-30), ...extra }));
const accounts = (dir, out) => writeFileSync(join(dir, 'alpha-claude-accounts'), JSON.stringify({ out, switchSeen: 'richbenvin' }));

test('a pause file whose until is still to come lists the project with its stop time, resume time and the accounts out (SP-717)', () => {
  const dir = folder();
  try {
    standdown(dir, at(60));
    accounts(dir, { richbenvin: at(60), mentor24: at(190), old: at(-5) });
    const e = offlineEntryOf(source(dir), 'Alpha', { now: NOW });
    assert.deepEqual(e, {
      project: 'alpha', name: 'Alpha', stoppedAt: at(-30), resumesAt: at(60),
      accounts: [{ account: 'richbenvin', resetsAt: at(60) }, { account: 'mentor24', resetsAt: at(190) }],
      lane: 'loop-build',
    });
    assert.doesNotMatch(JSON.stringify(e), /SECRET LOG TEXT/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('no pause file, one that has run out, or one that cannot be read lists nothing (SP-717)', () => {
  const dir = folder();
  try {
    assert.equal(offlineEntryOf(source(dir), 'Alpha', { now: NOW }), null);
    standdown(dir, at(-1));
    assert.equal(offlineEntryOf(source(dir), 'Alpha', { now: NOW }), null);
    writeFileSync(join(dir, 'alpha-standdown'), 'not json {');
    assert.equal(offlineEntryOf(source(dir), 'Alpha', { now: NOW }), null);
    rmSync(join(dir, 'alpha-standdown'));
    mkdirSync(join(dir, 'alpha-standdown')); // a folder where the file should be
    assert.equal(offlineEntryOf(source(dir), 'Alpha', { now: NOW }), null);
    assert.equal(offlineEntryOf({ slug: 'alpha', logDir: '' }, 'Alpha', { now: NOW }), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unreadable account record still lists the pause, with no accounts; only visible projects are listed, soonest resume first (SP-717)', () => {
  const dir = folder();
  const other = folder();
  try {
    standdown(dir, at(60));
    writeFileSync(join(dir, 'alpha-claude-accounts'), '{{{');
    assert.deepEqual(offlineEntryOf(source(dir), 'Alpha', { now: NOW }).accounts, []);
    writeFileSync(join(other, 'beta-standdown'), JSON.stringify({ until: at(20), writtenAt: at(-5) }));
    const sources = { projects: [source(dir), source(other, 'beta'), source(other, 'gamma')] };
    const list = offlineOf(sources, new Map([['alpha', 'Alpha'], ['beta', 'Beta']]), { now: NOW });
    assert.deepEqual(list.map((o) => o.project), ['beta', 'alpha']);
    assert.deepEqual(offlineOf(sources, new Map(), { now: NOW }), []);
    assert.deepEqual(offlineOf(null, new Map([['alpha', 'Alpha']]), { now: NOW }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
});
