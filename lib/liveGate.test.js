'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('./liveGate.js');

const WATCH = ['tracker/', 'lib/projectConfig.mjs', 'package.json'];

test('Live gate: a doc-only PR does not touch the tracker, so it goes Live at merge', () => {
  assert.equal(g.touchesTracker([{ filename: 'docs/LOOP_CONTRACT.md' }, { filename: '.claude/skills/x/SKILL.md' }], WATCH), false);
});
test('Live gate: a page file, a watched module and a rename out of tracker/ all count', () => {
  assert.equal(g.touchesTracker([{ filename: 'tracker/web/app.css' }], WATCH), true);
  assert.equal(g.touchesTracker([{ filename: 'lib/projectConfig.mjs' }], WATCH), true);
  assert.equal(g.touchesTracker([{ filename: 'docs/a.md', previous_filename: 'tracker/a.mjs' }], WATCH), true);
});
test('Live gate: held for a tracker PR until running reports a commit that contains the merge', () => {
  assert.equal(g.trackerRunsMerge({ running: { commit: 'abc' }, contains: false }), false);
  assert.equal(g.trackerRunsMerge({ running: { commit: 'abc' }, contains: true }), true);
});
test('Live gate: a failed or null running read never confirms', () => {
  assert.equal(g.trackerRunsMerge({ running: null, contains: true }), false);
  assert.equal(g.trackerRunsMerge({ running: { commit: null }, contains: true }), false);
  assert.equal(g.trackerRunsMerge({ running: { commit: 'abc' }, contains: null }), false);
});
test('Live gate: one late alarm, after 15 minutes, never twice', () => {
  const t0 = Date.parse('2026-12-17T18:00:00Z');
  assert.equal(g.alarmDue({ mergedAtMs: t0, nowMs: t0 + 14 * 60000, alarmed: false }), false);
  assert.equal(g.alarmDue({ mergedAtMs: t0, nowMs: t0 + 15 * 60000, alarmed: false }), true);
  assert.equal(g.alarmDue({ mergedAtMs: t0, nowMs: t0 + 60 * 60000, alarmed: true }), false);
  assert.equal(g.alarmDue({ mergedAtMs: NaN, nowMs: t0, alarmed: false }), false);
});
test('Live gate: the trail is read back from the notes by PR', () => {
  const notes = [{ comment_text: g.holdNote(7) }, { comment_text: g.alarmNote(7, '') }, { comment_text: g.holdNote(8) }];
  assert.deepEqual(g.gateTrail(notes, 7), { held: true, alarmed: true, released: false });
  assert.deepEqual(g.gateTrail(notes, 8), { held: true, alarmed: false, released: false });
  assert.match(g.holdNote(7), /^Merged\. This goes Live once the tracker on the Mini is running it/);
  assert.match(g.liveNote(7), /^The tracker is now running this; Live\./);
});
