'use strict';

/** Boot recovery (lib/bootRecovery.js), driven with no disk, network or clock. */

const test = require('node:test');
const assert = require('node:assert/strict');

const br = require('./bootRecovery.js');

const BOOT = 1796572640 * 1000;
const when = (ms) => `T${ms}`;
const printOf = ({ state = 'running', props = 'keepalive | runatload | managed LWCR', exit = '(never exited)' } = {}) =>
  `gui/501/com.example.job = {\n\tactive count = 1\n\tstate = ${state}\n\n\tproperties = ${props}\n\tlast exit code = ${exit}\n\n\tevent triggers = {\n\t\tstate = active\n\t}\n}\n`;

test('boot time: read from sysctl kern.boottime, null when it is not there', () => {
  assert.equal(br.parseBootTime('{ sec = 1796572640, usec = 123456 } Sun Dec  6 07:37:20 2026'), BOOT);
  assert.equal(br.parseBootTime('sysctl: unknown oid'), null);
  assert.equal(br.parseBootTime(''), null);
});

test('launch file: a dictionary with a Label is one; a lone value or a dictionary without a Label is not', () => {
  assert.equal(br.isLaunchFileXml('<plist version="1.0">\n<dict>\n<key>Label</key><string>x</string></dict></plist>'), true);
  assert.equal(br.isLaunchFileXml('<plist version="1.0">\n<array>\n<string>x</string></array></plist>'), false);
  assert.equal(br.isLaunchFileXml('<plist version="1.0">\n<dict>\n<key>PATH</key></dict></plist>'), false);
  assert.equal(br.isLaunchFileXml(''), false);
});

test('plist: RunAtLoad true is read, false and missing are not', () => {
  assert.equal(br.plistRunsAtLoad('<key>RunAtLoad</key>\n  <true/>'), true);
  assert.equal(br.plistRunsAtLoad('<key>RunAtLoad</key><false/>'), false);
  assert.equal(br.plistRunsAtLoad('<key>Label</key>'), false);
});

test('judge: running is back; a stopped RunAtLoad job with exit 1 or never exited is not back; exit 0 finished is back', () => {
  assert.equal(br.judgeJob(printOf()).verdict, 'back');
  assert.deepEqual(br.judgeJob(printOf({ state: 'not running', exit: '1' })), { verdict: 'not-back', detail: 'last exit 1' });
  assert.deepEqual(br.judgeJob(printOf({ state: 'not running', exit: '(never exited)' })), { verdict: 'not-back', detail: 'never started' });
  assert.equal(br.judgeJob(printOf({ state: 'not running', exit: '0' })).verdict, 'back');
  assert.equal(br.judgeJob(printOf({ state: 'not running', props: 'keepalive', exit: '1' })).verdict, 'not-boot');
});

test('judge: text it does not understand is cannot tell, never fine; a nested state line is not the job\'s', () => {
  assert.equal(br.judgeJob('').verdict, 'cannot-tell');
  assert.equal(br.judgeJob('gui/501/x = {\n\t\tstate = running\n}').verdict, 'cannot-tell');
  assert.equal(br.judgeJob('gui/501/x = {\n\tstate = not running\n}').verdict, 'cannot-tell');
  assert.equal(br.judgeJob(printOf({ state: 'not running', exit: 'weird' })).verdict, 'cannot-tell');
  const noExit = 'gui/501/x = {\n\tstate = not running\n\tproperties = runatload\n}';
  assert.equal(br.judgeJob(noExit).verdict, 'cannot-tell');
});

test('look: a new boot is first, 15 minutes in is late once, otherwise none', () => {
  const rec = { boot: BOOT, told: [], late: false };
  assert.equal(br.planBootLook({ bootMs: BOOT, now: BOOT + 60_000, record: null }), 'first');
  assert.equal(br.planBootLook({ bootMs: BOOT, now: BOOT + 60_000, record: { ...rec, boot: BOOT - 1 } }), 'first');
  assert.equal(br.planBootLook({ bootMs: BOOT, now: BOOT + 60_000, record: rec }), 'none');
  assert.equal(br.planBootLook({ bootMs: BOOT, now: BOOT + br.LATE_CHECK_MS, record: rec }), 'late');
  assert.equal(br.planBootLook({ bootMs: BOOT, now: BOOT + br.LATE_CHECK_MS, record: { ...rec, late: true } }), 'none');
});

test('record: round trips, and unreadable text is no record', () => {
  const r = { boot: BOOT, told: ['a'], late: true };
  assert.deepEqual(br.parseRecord(br.renderRecord(r)), r);
  assert.equal(br.parseRecord('garbage'), null);
  assert.equal(br.parseRecord(''), null);
});

test('posts: one ALARM names the down job and the unreadable one; a second look names only new ones; a closing line when all are back', () => {
  const results = [
    { label: 'com.example.a', verdict: 'not-back', detail: 'last exit 1' },
    { label: 'com.example.b', verdict: 'cannot-tell', detail: 'no "state" line in launchctl print' },
    { label: 'com.example.c', verdict: 'back', detail: 'running' },
  ];
  const first = br.planBootPosts({ look: 'first', bootMs: BOOT, results, told: [], when });
  assert.equal(first.posts.length, 1);
  assert.equal(first.posts[0], `ALARM: after the Mini restarted at T${BOOT}, these jobs did not come back: com.example.a (last exit 1), com.example.b (cannot tell: no "state" line in launchctl print)`);
  const late = br.planBootPosts({ look: 'late', bootMs: BOOT, results, told: first.told, when });
  assert.deepEqual(late.posts, []);
  const allBack = br.planBootPosts({ look: 'late', bootMs: BOOT, results: [{ label: 'com.example.a', verdict: 'back', detail: 'running' }], told: first.told, when });
  assert.equal(allBack.posts.length, 1);
  assert.match(allBack.posts[0], /every job named earlier is back: com\.example\.a, com\.example\.b$/);
  const clean = br.planBootPosts({ look: 'first', bootMs: BOOT, results: [results[2]], told: [], when });
  assert.deepEqual(clean.posts, []);
});

test('line: all back, or the jobs not back and the ones it cannot tell', () => {
  assert.equal(br.bootLine({ bootMs: BOOT, results: [], when }), `after restart: the Mini booted T${BOOT}; all jobs back`);
  const line = br.bootLine({ bootMs: BOOT, when, results: [
    { label: 'colima', verdict: 'not-back', detail: 'colima status failed: FATA[0000] connection refused' },
    { label: 'x', verdict: 'cannot-tell', detail: 'no "state" line in launchctl print' },
  ] });
  assert.match(line, /; not back: colima \(colima status failed: FATA\[0000\] connection refused\); cannot tell: x \(no "state" line/);
});

test('judge: a StartInterval job (the memory recorder, SP-523) is back between runs, and not back when unloaded', () => {
  // Between its minutely runs launchd prints it as not running, last exit 0.
  const between = printOf({ state: 'not running', props: 'runatload | managed LWCR', exit: '0' });
  assert.deepEqual(br.judgeJob(between), { verdict: 'back', detail: 'finished, last exit 0' });
  assert.equal(br.judgeJob(printOf({ state: 'running', props: 'runatload | managed LWCR' })).verdict, 'back');
  // Its last run failed: named.
  assert.equal(br.judgeJob(printOf({ state: 'not running', props: 'runatload | managed LWCR', exit: '1' })).verdict, 'not-back');
  // Its plist is a RunAtLoad one, so a job that is not loaded after a boot is named (heartbeat reads the plist for that).
  const plist = '<key>StartInterval</key>\n<integer>60</integer>\n<key>RunAtLoad</key>\n<true/>';
  assert.equal(br.plistRunsAtLoad(plist), true);
});
