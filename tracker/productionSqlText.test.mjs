/**
 * Tests for the morning text while production SQL waits
 * (tracker/productionSqlText.mjs): not before 8 AM Mountain, once a day, again
 * next morning, through a stale report, never after a fresh ok, never twice
 * across a restart, and a failed send tried again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from './store.mjs';
import { PRODUCTION_SQL_CHECK } from '../lib/healthReport.mjs';
import { morningTextsDue, productionSqlText, sendDueTexts, mountainHour } from './productionSqlText.mjs';

// Dec 22, 2026 (Mountain standard time, UTC-7).
const at = (day, hour, minute = 0) => Date.parse(`2026-12-${String(day).padStart(2, '0')}T${String(hour + 7).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);

function fixture({ phone = '+15555550100' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sql-text-'));
  let clock = at(22, 6);
  const dbFile = join(dir, 'tracker.db');
  const store = openStore(dbFile, { now: () => new Date(clock).toISOString() });
  const dane = store.createActor({ kind: 'human', name: 'Dane' });
  const loop = store.createActor({ kind: 'machine', name: 'Loop' });
  store.createProject({ slug: 'pp', name: 'PressPlay', prefix: 'PP', operator: dane.id, alertPhone: phone });
  const report = (state, every = 60) => store.recordHealthReport({ project: 'pp', check: PRODUCTION_SQL_CHECK, state, note: '2 file(s) waiting: a.sql, b.sql', every, actor: loop.id });
  const texts = [];
  const logs = [];
  const sendText = async (m) => { texts.push(m); };
  const run = (when, extra = {}) => sendDueTexts(store, { sendText, pageUrl: 'http://tracker.test/', now: when, log: (l) => logs.push(l), ...extra });
  return { store, report, texts, logs, run, setClock: (t) => { clock = t; }, dbFile, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('the Mountain hour is read in Mountain time', () => {
  assert.equal(mountainHour(at(22, 7, 59)), 7);
  assert.equal(mountainHour(at(22, 8)), 8);
});

test('an alarm at 7 AM sends nothing, at 8 AM sends one text, and a second tick that day sends none', async () => {
  const f = fixture();
  try {
    f.setClock(at(22, 6));
    f.report('alarm');
    assert.deepEqual(await f.run(at(22, 7, 59)), { sent: [], failed: [] });
    assert.equal(f.texts.length, 0);
    assert.deepEqual((await f.run(at(22, 8))).sent, ['pp']);
    assert.equal(f.texts.length, 1);
    assert.equal(f.texts[0].to, '+15555550100');
    const lines = f.texts[0].text.split('\n');
    assert.equal(lines[0], '🔴 PRODUCTION');
    assert.match(lines[1], /^PressPlay: 2 file\(s\) waiting/);
    assert.equal(lines[2], 'http://tracker.test/mlist');
    assert.deepEqual((await f.run(at(22, 9))).sent, []);
    assert.equal(f.texts.length, 1);
    assert.ok(f.logs.some((l) => /sent to the project's alert phone/.test(l)));
  } finally { f.done(); }
});

test('the next morning it texts again while the report is an alarm, and while it is stale after an alarm', async () => {
  const f = fixture();
  try {
    f.report('alarm', 10);
    await f.run(at(22, 8));
    assert.deepEqual((await f.run(at(23, 8))).sent, ['pp']);
    // By the 24th the alarm is long past twice its "every": stale, and still texted.
    assert.deepEqual((await f.run(at(24, 8))).sent, ['pp']);
    assert.match(f.texts[2].text, /stopped reporting/);
  } finally { f.done(); }
});

test('a fresh ok report stops the texts, and no report at all sends none', async () => {
  const f = fixture();
  try {
    assert.deepEqual((await f.run(at(22, 9))).sent, []);
    f.report('alarm', 1440);
    f.report('ok', 1440);
    assert.deepEqual((await f.run(at(22, 9))).sent, []);
    assert.equal(f.texts.length, 0);
  } finally { f.done(); }
});

test('a restart on the same day sends no second text', async () => {
  const f = fixture();
  try {
    f.report('alarm', 1440);
    await f.run(at(22, 8));
    f.store.close();
    const again = openStore(f.dbFile);
    const sent = [];
    const out = await sendDueTexts(again, { sendText: async (m) => { sent.push(m); }, pageUrl: 'http://tracker.test/', now: at(22, 10), log: () => {} });
    assert.deepEqual(out.sent, []);
    assert.equal(sent.length, 0);
    again.close();
  } finally { rmSync(join(f.dbFile, '..'), { recursive: true, force: true }); }
});

test('a project with no alert phone is told once in the log and sent nothing', async () => {
  const f = fixture({ phone: null });
  try {
    f.report('alarm', 1440);
    const told = new Set();
    await f.run(at(22, 8), { told });
    await f.run(at(22, 9), { told });
    assert.equal(f.texts.length, 0);
    assert.equal(f.logs.filter((l) => /no alert phone/.test(l)).length, 1);
  } finally { f.done(); }
});

test('a failed send says NOT sent and is tried again at the next tick, without keeping the day', async () => {
  const f = fixture();
  try {
    f.report('alarm', 1440);
    let fail = true;
    const sendText = async (m) => { if (fail) throw new Error('Messages is stuck'); f.texts.push(m); };
    const out = await f.run(at(22, 8), { sendText });
    assert.deepEqual(out, { sent: [], failed: ['pp'] });
    assert.ok(f.logs.some((l) => /NOT sent, Messages is stuck/.test(l)));
    assert.ok(!f.logs.some((l) => /: sent to/.test(l)), 'no sent line over a failed send');
    assert.equal(f.store.productionSqlTextDay('pp'), null);
    fail = false;
    assert.deepEqual((await f.run(at(22, 9), { sendText })).sent, ['pp']);
    assert.equal(f.store.productionSqlTextDay('pp'), '2026-12-22');
  } finally { f.done(); }
});

test('the pure rule and the text hold no project name of their own', () => {
  const project = { slug: 'x', name: 'Zed', alertPhone: '1', reports: [], lastDay: null };
  assert.deepEqual(morningTextsDue({ projects: [project], now: at(22, 9) }), []);
  assert.equal(productionSqlText({ project, waiting: { stale: false, note: 'a\nb' }, pageUrl: 'http://t/' }), '🔴 PRODUCTION\nZed: a b\nhttp://t/mlist');
});
