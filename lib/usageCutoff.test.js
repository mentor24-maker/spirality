'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const u = require('./usageCutoff.js');

// The line a real run printed on 2026-12-18 (SP-647), ids shortened.
const REAL = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1797811200,"rateLimitType":"seven_day","utilization":0.91,"isUsingOverage":false,"surpassedThreshold":0.75,"unifiedWindows":{"five_hour":{"utilization":0.28,"resetsAt":1797669600},"seven_day":{"utilization":0.91,"resetsAt":1797811200}}},"uuid":"x","session_id":"y"}';
const NOW = 1797650000 * 1000;

test('parseUsage reads both windows from a real run, skipping other lines', () => {
  const usage = u.parseUsage(`{"type":"system"}\nnot json\n${REAL}\n{"type":"result"}`);
  assert.deepEqual(usage.map((w) => [w.window, w.utilization, w.resetsAtMs]).sort(), [
    ['five_hour', 0.28, 1797669600000],
    ['seven_day', 0.91, 1797811200000],
  ]);
});

test('parseUsage reads an older report that names one window at the top level', () => {
  const line = '{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"seven_day","utilization":0.5,"resetsAt":1797811200}}';
  assert.deepEqual(u.parseUsage(line).map((w) => [w.window, w.utilization]), [['seven_day', 0.5]]);
});

test('parseUsage finds nothing in output with no usage report', () => {
  assert.deepEqual(u.parseUsage('{"type":"result","result":"ok"}'), []);
  assert.deepEqual(u.parseUsage(''), []);
});

test('91 percent is under a 95 percent cutoff', () => {
  const v = u.usageVerdict({ usage: u.parseUsage(REAL), stopPct: 95, nowMs: NOW });
  assert.equal(v.kind, 'under');
  assert.match(v.sentence, /weekly 91%/);
});

test('91 percent is over a 90 percent cutoff, until the weekly reset', () => {
  const v = u.usageVerdict({ usage: u.parseUsage(REAL), stopPct: 90, nowMs: NOW });
  assert.equal(v.kind, 'over');
  assert.equal(v.window, 'seven_day');
  assert.equal(v.seconds, 1797811200 - 1797650000);
  assert.match(v.sentence, /weekly usage is 91%, at or past the 90% cutoff/);
});

test('exactly at the cutoff counts as over', () => {
  const v = u.usageVerdict({ usage: [{ window: 'five_hour', utilization: 0.95, resetsAtMs: NOW + 3600e3 }], stopPct: 95, nowMs: NOW });
  assert.equal(v.kind, 'over');
  assert.equal(v.seconds, 3600);
});

test('with both windows over, the later reset is the one waited for', () => {
  const usage = [
    { window: 'five_hour', utilization: 0.99, resetsAtMs: NOW + 3600e3 },
    { window: 'seven_day', utilization: 0.97, resetsAtMs: NOW + 40 * 3600e3 },
  ];
  const v = u.usageVerdict({ usage, stopPct: 95, nowMs: NOW });
  assert.equal(v.window, 'seven_day');
  assert.equal(v.seconds, 40 * 3600);
});

test('an unknown or past reset still waits 15 minutes, never spins', () => {
  const v = u.usageVerdict({ usage: [{ window: 'seven_day', utilization: 0.99, resetsAtMs: null }], stopPct: 95, nowMs: NOW });
  assert.equal(v.seconds, 900);
  const past = u.usageVerdict({ usage: [{ window: 'seven_day', utilization: 0.99, resetsAtMs: NOW - 1000 }], stopPct: 95, nowMs: NOW });
  assert.equal(past.seconds, 900);
});

test('a cutoff of 100 turns it off', () => {
  const v = u.usageVerdict({ usage: [{ window: 'seven_day', utilization: 0.99, resetsAtMs: NOW + 1e6 }], stopPct: 100, nowMs: NOW });
  assert.equal(v.kind, 'under');
});

test('no usage reported is unknown: the pass runs as before', () => {
  assert.equal(u.usageVerdict({ usage: [], stopPct: 95, nowMs: NOW }).kind, 'unknown');
});

test('stopPctFrom reads the setting, and falls back to 95 with a note', () => {
  assert.deepEqual(u.stopPctFrom('wake.relay=300\nusage.stop-at=90\n'), { pct: 90, note: '' });
  assert.equal(u.stopPctFrom('wake.relay=300').pct, 95);
  assert.match(u.stopPctFrom('wake.relay=300').note, /no usage.stop-at line/);
  assert.equal(u.stopPctFrom('usage.stop-at=20').pct, 95);
  assert.equal(u.stopPctFrom('usage.stop-at=abc').pct, 95);
  assert.equal(u.stopPctFrom('usage.stop-at=100').pct, 100);
});
