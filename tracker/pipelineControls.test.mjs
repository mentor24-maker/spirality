import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONTROLS, GROUPS, RELEASE_GROUP, LANES, MODEL_LANES, MODELS, checkControl, checkPair, controlOf, controlsFor, settingLines, withValues } from './pipelineControls.mjs';
import { intervalOf } from '../scripts/lib/loopSchedule.mjs';
import wipCap from '../lib/wipCap.js';

test('the defaults are today\'s behaviour, read from where it lives now (SP-224)', () => {
  for (const lane of LANES) assert.equal(CONTROLS.find((c) => c.key === `wake.${lane}`).default, String(intervalOf(lane)));
  assert.equal(CONTROLS.find((c) => c.key === 'wip-cap').default, String(wipCap.DEFAULT_WIP_CAP));
  assert.ok(CONTROLS.filter((c) => c.kind === 'switch').every((c) => c.default === 'off'));
  assert.ok(CONTROLS.filter((c) => c.kind === 'model').every((c) => c.default === 'default'));
  assert.deepEqual(CONTROLS.filter((c) => c.kind === 'model').map((c) => c.key), MODEL_LANES.map((l) => `model.${l}`));
  assert.equal(CONTROLS.find((c) => c.key === 'release.quiet-days').default, '0', 'nothing moves by itself until Dane turns it on (SP-277)');
});

test('every group the lanes do not use yet names the ticket that wires it in (the wake times, SP-236, the pause switches, SP-237, the cap, SP-238, the models, SP-239, and Quiet Days Before Moving, SP-277, are all wired), and every control is in a group', () => {
  assert.deepEqual(GROUPS.map((g) => [g.key, g.wiredBy]), [['wake', null], ['pause', null], ['cap', null], ['model', null], ['disk', null], ['memory', null], ['quiet', null], ['usage', null], ['paid-api', null], ['release-move', null]]);
  assert.deepEqual(GROUPS.filter((g) => g.onlyOnOwnProject).map((g) => g.key), ['disk', 'memory', 'paid-api'], 'one machine, one disk and memory watch, and one paid key: only the home project sets them (SP-447, SP-525, SP-890)');
  assert.deepEqual(GROUPS.filter((g) => g.notOnOwnProject).map((g) => g.key), ['release-move'], 'only the release group is left out for the home project (SP-277)');
  assert.ok(CONTROLS.every((c) => GROUPS.some((g) => g.key === c.group)));
  assert.deepEqual(RELEASE_GROUP, { key: 'release', title: 'Spirality Release', wiredBy: 'SP-276' }, 'the release group is not a control, and SP-276 wires it in (SP-275)');
  assert.ok(!CONTROLS.some((c) => c.group === RELEASE_GROUP.key));
});

test('checkControl stores text: numbers whole and in range, switches on or off, models on the list', () => {
  assert.equal(checkControl('wake.loop-build', 900), '900');
  assert.equal(checkControl('wake.loop-build', ' 60 '), '60');
  assert.equal(checkControl('wip-cap', '50'), '50');
  assert.equal(checkControl('paused', true), 'on');
  assert.equal(checkControl('paused.relay', 'off'), 'off');
  assert.equal(checkControl('model.loop-review', MODELS[0].id), MODELS[0].id);
  assert.equal(checkControl('release.quiet-days', '0'), '0');
  assert.equal(checkControl('release.quiet-days', 30), '30');
  for (const [key, value] of [['wake.loop-build', 59], ['wake.loop-build', ''], ['wip-cap', -1], ['paused', 1], ['model.loop-build', 'opus'], ['release.quiet-days', 31], ['release.quiet-days', -1], ['release.quiet-days', '2.5']]) {
    assert.throws(() => checkControl(key, value), { code: 'bad-setting' }, `${key}=${value}`);
  }
});

test('the settings lines are every control, name=value, defaults included', () => {
  const lines = settingLines(withValues({ 'wake.loop-build': '900' }));
  assert.equal(lines.length, CONTROLS.length);
  assert.ok(lines.includes('wake.loop-build=900'));
  assert.ok(lines.includes('wip-cap=5'));
});

test('a project\'s own lanes each add one pause switch after the built-in ones, on that project only, and never hide or change a built-in control (SP-401)', () => {
  assert.equal(controlsFor([]), CONTROLS);
  assert.equal(controlsFor(), CONTROLS);
  const mine = controlsFor(['loop-handoff', 'loop-tidy']);
  const keys = mine.map((c) => c.key);
  assert.deepEqual(keys.filter((k) => !CONTROLS.some((c) => c.key === k)), ['paused.loop-handoff', 'paused.loop-tidy']);
  for (const c of CONTROLS) assert.deepEqual(mine.find((m) => m.key === c.key), c, `${c.key} is the same control`);
  assert.equal(keys.indexOf('paused.loop-handoff'), keys.indexOf(`paused.${LANES.at(-1)}`) + 1, 'right after the built-in lanes\' switches');
  assert.deepEqual(controlOf('paused.loop-handoff', ['loop-handoff']), {
    key: 'paused.loop-handoff', group: 'pause', kind: 'switch', label: 'loop-handoff paused', title: 'loop-handoff Paused', default: 'off', ownLane: true,
  });
  // A built-in lane named again adds nothing, and a name twice adds one.
  assert.equal(controlsFor(['loop-build', 'relay']), CONTROLS);
  assert.equal(controlsFor(['loop-handoff', 'loop-handoff']).length, CONTROLS.length + 1);
  assert.equal(controlOf('paused.loop-handoff'), null);
  assert.equal(checkControl('paused.loop-handoff', 'on', ['loop-handoff']), 'on');
  assert.throws(() => checkControl('paused.loop-handoff', 'on'), { code: 'unknown-setting' });
  assert.throws(() => checkControl('paused.loop-handoff', 'on', ['loop-other']), { code: 'unknown-setting', message: /paused\.loop-other/ });
  const values = withValues({ 'paused.loop-handoff': 'on' }, ['loop-handoff']);
  assert.equal(values.find((c) => c.key === 'paused.loop-handoff').value, 'on');
  assert.equal(withValues({ 'paused.loop-handoff': 'on' }).find((c) => c.key === 'paused.loop-handoff'), undefined, 'a stored value for a lane not listed is not a control');
});

test('no project id, slug or name is written into the controls (engineering rule 2)', () => {
  const text = readFileSync(new URL('./pipelineControls.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(text, /spirality|starcaster|wavecenter|9014\d{8}/i);
});

test('Memory: two whole-percent limits, 20 and 10 by default, 1 to 99, the alarm below the warning (SP-525)', () => {
  assert.deepEqual(CONTROLS.filter((c) => c.group === 'memory').map((c) => [c.key, c.kind, c.default, c.title]),
    [['memory.warn-pct', 'percent', '20', 'Warning Below (%)'], ['memory.alarm-pct', 'percent', '10', 'Alarm Below (%)']]);
  assert.equal(checkControl('memory.warn-pct', ' 30 '), '30');
  assert.equal(checkControl('memory.alarm-pct', 1), '1');
  for (const value of ['0', '100', '-5', '2.5', 'lots', '', null]) {
    assert.throws(() => checkControl('memory.warn-pct', value), { code: 'bad-setting', message: /memory warning limit must be a whole number from 1 to 99%/ }, String(value));
  }
  const values = { 'memory.warn-pct': '20', 'memory.alarm-pct': '10' };
  assert.equal(checkPair('memory.alarm-pct', '19', values), undefined);
  assert.equal(checkPair('memory.warn-pct', '11', values), undefined);
  assert.throws(() => checkPair('memory.alarm-pct', '20', values), { code: 'bad-setting', message: /memory alarm limit must be below the memory warning limit \(20%\); "20" is not/ });
  assert.throws(() => checkPair('memory.warn-pct', '10', values), { code: 'bad-setting', message: /memory warning limit must be above the memory alarm limit \(10%\); "10" is not/ });
  assert.throws(() => checkPair('memory.warn-pct', '9', {}), { code: 'bad-setting' }, 'with nothing stored, the defaults are the other side');
  assert.equal(checkPair('disk.warn-gb', '6', { 'disk.alarm-gb': '5' }), undefined, 'the disk pair is judged on its own');
});

test('Disk Space: two whole-GB limits, 20 and 5 by default, 1 to 1,000, the alarm below the warning (SP-447)', () => {
  assert.deepEqual(CONTROLS.filter((c) => c.group === 'disk').map((c) => [c.key, c.kind, c.default, c.title]),
    [['disk.warn-gb', 'gigabytes', '20', 'Warning Below (GB)'], ['disk.alarm-gb', 'gigabytes', '5', 'Alarm Below (GB)'],
      ['disk.clean-gb', 'gigabytes', '50', 'Clean Up Below (GB)'], ['disk.hold-build-gb', 'gigabytes', '20', 'Stop Builds Below (GB)'],
      ['disk.hold-all-gb', 'gigabytes', '10', 'Stop All Passes Below (GB)'], ['disk.resume-gb', 'gigabytes', '25', 'Start Again Above (GB)']]);
  assert.equal(checkControl('disk.warn-gb', ' 30 '), '30');
  assert.equal(checkControl('disk.alarm-gb', 1), '1');
  for (const value of [0, 1001, '2.5', 'lots', '']) {
    assert.throws(() => checkControl('disk.warn-gb', value), { code: 'bad-setting', message: /disk warning limit must be a whole number from 1 to 1,000 GB/ }, String(value));
  }
  const values = { 'disk.warn-gb': '20', 'disk.alarm-gb': '5' };
  assert.equal(checkPair('disk.alarm-gb', '19', values), undefined);
  assert.equal(checkPair('disk.warn-gb', '6', values), undefined);
  assert.throws(() => checkPair('disk.alarm-gb', '20', values), { code: 'bad-setting', message: /alarm limit must be below the disk warning limit \(20 GB\); "20" is not/ });
  assert.throws(() => checkPair('disk.warn-gb', '5', values), { code: 'bad-setting', message: /warning limit must be above the disk alarm limit \(5 GB\); "5" is not/ });
  assert.throws(() => checkPair('disk.warn-gb', '4', {}), { code: 'bad-setting' }, 'with nothing stored, the defaults are the other side');
  assert.equal(checkPair('wip-cap', '3', values), undefined, 'other controls have no pair');
});

test('"by-ticket" is stored for loop-build and refused, in words, for the other lanes (SP-493)', () => {
  assert.equal(checkControl('model.loop-build', 'by-ticket'), 'by-ticket');
  for (const lane of ['loop-review', 'loop-intake']) {
    assert.throws(() => checkControl(`model.${lane}`, 'by-ticket'), /"By Ticket" is only for loop-build/);
  }
});

test('Quiet Ticket Alarm: one whole-hour control per project, 2 by default, 1 to 48 (SP-632)', () => {
  assert.deepEqual(CONTROLS.filter((c) => c.group === 'quiet').map((c) => [c.key, c.kind, c.default, c.title, c.min, c.max]),
    [['quiet.hours', 'hours', '2', 'Quiet After (Hours)', 1, 48]]);
  assert.equal(GROUPS.find((g) => g.key === 'quiet').title, 'Quiet Ticket Alarm');
  assert.equal(GROUPS.find((g) => g.key === 'quiet').onlyOnOwnProject, undefined, 'every project has its own');
  assert.equal(checkControl('quiet.hours', ' 6 '), '6');
  for (const value of ['0', '49', '1.5', 'six', '']) {
    assert.throws(() => checkControl('quiet.hours', value), { code: 'bad-setting', message: /quiet ticket line must be a whole number from 1 to 48 hours/ }, String(value));
  }
});

test('Claude Usage holds the usage cutoff: 95 by default, 50 to 100, every project its own (SP-647)', () => {
  assert.deepEqual(CONTROLS.filter((c) => c.group === 'usage').map((c) => [c.key, c.kind, c.default, c.title, c.min, c.max]),
    [['usage.stop-at', 'percent', '95', 'Stop at Usage (%)', 50, 100]]);
  assert.equal(GROUPS.find((g) => g.key === 'usage').title, 'Claude Usage');
  assert.equal(GROUPS.find((g) => g.key === 'usage').onlyOnOwnProject, undefined);
});

test('Paid API Key holds the daily limit: whole dollars, 50 by default, 0 to 1,000 (SP-890)', () => {
  assert.deepEqual(CONTROLS.filter((c) => c.group === 'paid-api').map((c) => [c.key, c.kind, c.default, c.title, c.min, c.max]),
    [['paid-api.daily-limit', 'dollars', '50', 'Daily API Limit ($)', 0, 1000]]);
  assert.equal(checkControl('paid-api.daily-limit', ' 0 '), '0');
  assert.equal(checkControl('paid-api.daily-limit', 1000), '1000');
  for (const value of ['1001', '-1', '49.50', '$50', '']) {
    assert.throws(() => checkControl('paid-api.daily-limit', value), { code: 'bad-setting', message: /daily API limit must be a whole number from 0 to 1,000 dollars/ }, String(value));
  }
});

test('the disk hold limits stay in order: stop-everything below stop-builds below start-again (SP-811)', () => {
  const values = { 'disk.hold-all-gb': '10', 'disk.hold-build-gb': '20', 'disk.resume-gb': '25' };
  assert.equal(checkPair('disk.hold-build-gb', '24', values), undefined);
  assert.equal(checkPair('disk.clean-gb', '5', values), undefined, 'the clean-up limit stands on its own');
  assert.throws(() => checkPair('disk.hold-all-gb', '20', values), { code: 'bad-setting', message: /disk limits must stay in order/ });
  assert.throws(() => checkPair('disk.hold-build-gb', '25', values), { code: 'bad-setting' });
  assert.throws(() => checkPair('disk.resume-gb', '20', values), { code: 'bad-setting' });
  assert.throws(() => checkPair('disk.resume-gb', '9', {}), { code: 'bad-setting' }, 'with nothing stored, the defaults are the other side');
});
