'use strict';

// One Claude limit shared by Dane and every loop lane on the Mini
// (task 86bcgjbfk). The quiet window, the shared stand-down marker, and the
// failure-open rule that keeps a bad file from silencing the lanes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const p = require('./loopPolicy.js');

const REPO = path.join(__dirname, '..');

// Wednesday 2026-10-14, 10:00am in America/Denver (UTC-6 in October).
const WED_10AM = Date.parse('2026-10-14T16:00:00.000Z');
// Saturday 2026-10-17, 10:00am Denver.
const SAT_10AM = Date.parse('2026-10-17T16:00:00.000Z');
// Wednesday 7:00pm Denver.
const WED_7PM = Date.parse('2026-10-15T01:00:00.000Z');

const policyFile = (quietWindow) => JSON.stringify({ quietWindow });
const WORK_HOURS = { days: 'weekdays', start: '08:00', end: '18:00' };

// ---------------------------------------------------------------------------
// The default: no window until Dane names one.
// ---------------------------------------------------------------------------

test('with no policy file and no marker, a lane runs — exactly as before this existed', () => {
  const v = p.policyVerdict({ nowMs: WED_10AM });
  assert.equal(v.action, 'run');
  assert.equal(v.sleepSeconds, 0);
  assert.deepEqual(v.notes, []);
});

test('the committed default window is the one Dane named (none — he answered "B")', () => {
  // Task 86bcgjbfk, 2026-10-11: Dane picked B, no quiet hours. If he ever
  // names hours, this line and DEFAULT_QUIET_WINDOW change together.
  assert.equal(p.DEFAULT_QUIET_WINDOW, null);
});

// ---------------------------------------------------------------------------
// The quiet window.
// ---------------------------------------------------------------------------

test('inside a weekday 8am-6pm window, a lane does not start and says until when', () => {
  const v = p.policyVerdict({ policyText: policyFile(WORK_HOURS), nowMs: WED_10AM });
  assert.equal(v.action, 'quiet');
  assert.match(v.line, /^quiet window until 6pm MT — not starting a pass/);
  // Eight hours left, but it asks again after the re-check interval.
  assert.equal(v.sleepSeconds, p.RECHECK_SECONDS);
});

test('the window ends on time: the last 5 minutes sleep 5 minutes, not 15', () => {
  const at555 = Date.parse('2026-10-14T23:55:00.000Z'); // 5:55pm Denver
  const v = p.policyVerdict({ policyText: policyFile(WORK_HOURS), nowMs: at555 });
  assert.equal(v.action, 'quiet');
  assert.equal(v.sleepSeconds, 5 * 60);
});

test('outside the window (evening, or a weekend for a weekdays window) a lane runs', () => {
  assert.equal(p.policyVerdict({ policyText: policyFile(WORK_HOURS), nowMs: WED_7PM }).action, 'run');
  assert.equal(p.policyVerdict({ policyText: policyFile(WORK_HOURS), nowMs: SAT_10AM }).action, 'run');
  assert.equal(p.policyVerdict({ policyText: policyFile({ ...WORK_HOURS, days: 'all' }), nowMs: SAT_10AM }).action, 'quiet');
});

test('a window crossing midnight belongs to the day it started', () => {
  const night = { days: 'weekdays', start: '22:00', end: '06:00' };
  // Saturday 2am is the tail of FRIDAY night — inside.
  const sat2am = Date.parse('2026-10-17T08:00:00.000Z');
  assert.equal(p.policyVerdict({ policyText: policyFile(night), nowMs: sat2am }).action, 'quiet');
  // Monday 2am is the tail of SUNDAY night — outside a weekdays window.
  const mon2am = Date.parse('2026-10-19T08:00:00.000Z');
  assert.equal(p.policyVerdict({ policyText: policyFile(night), nowMs: mon2am }).action, 'run');
});

test('{"quietWindow": null} in the file turns the window off', () => {
  const v = p.policyVerdict({ policyText: policyFile(null), nowMs: WED_10AM });
  assert.equal(v.action, 'run');
  assert.deepEqual(v.notes, []);
});

// ---------------------------------------------------------------------------
// Failure-open: an unreadable rule runs the lanes as before, and says so.
// ---------------------------------------------------------------------------

test('an unreadable policy file runs the lanes and leaves a note for the log', () => {
  for (const text of ['{not json', '{}', policyFile({ start: '8am', end: '6pm' }), policyFile({ ...WORK_HOURS, days: 'weekends' }), policyFile({ ...WORK_HOURS, zone: 'Mars/Olympus' })]) {
    const v = p.policyVerdict({ policyText: text, nowMs: WED_10AM });
    assert.equal(v.action, 'run', `should run on ${text}`);
    assert.equal(v.notes.length, 1, `should say what it could not read for ${text}`);
  }
});

test('an unreadable stand-down marker is ignored, with a note', () => {
  for (const text of ['garbage', JSON.stringify({ until: 'soon' }), JSON.stringify({})]) {
    const v = p.policyVerdict({ markerText: text, nowMs: WED_10AM });
    assert.equal(v.action, 'run');
    assert.equal(v.notes.length, 1);
    assert.match(v.notes[0], /stand-down marker/);
  }
});

// ---------------------------------------------------------------------------
// The shared stand-down.
// ---------------------------------------------------------------------------

const markerUntil = (ms, setBy = 'wavecenter/loop-review') => JSON.stringify({ until: new Date(ms).toISOString(), setBy });

test('a live marker another lane wrote stands this lane down, naming who set it and until when', () => {
  const v = p.policyVerdict({ markerText: markerUntil(WED_10AM + 50 * 60 * 1000), nowMs: WED_10AM });
  assert.equal(v.action, 'stand-down');
  assert.equal(v.line, 'standing down until Oct 14 10:50am MT (set by wavecenter/loop-review) — not starting a pass');
  assert.equal(v.sleepSeconds, p.RECHECK_SECONDS);
  // ...and the last few minutes sleep only those minutes.
  assert.equal(p.policyVerdict({ markerText: markerUntil(WED_10AM + 90 * 1000), nowMs: WED_10AM }).sleepSeconds, 90);
});

test('a STALE marker (its time has passed) is ignored without a note — that is the normal morning after', () => {
  const v = p.policyVerdict({ markerText: markerUntil(WED_10AM - 1000), nowMs: WED_10AM });
  assert.equal(v.action, 'run');
  assert.deepEqual(v.notes, []);
});

test('a marker past the 8h sanity cap is ignored, loudly, rather than silencing every lane', () => {
  const v = p.policyVerdict({ markerText: markerUntil(WED_10AM + 9 * 3600 * 1000), nowMs: WED_10AM });
  assert.equal(v.action, 'run');
  assert.match(v.notes[0], /sanity cap/);
});

test('a stand-down outranks the quiet window — it is the harder fact and names a time', () => {
  const v = p.policyVerdict({ policyText: policyFile(WORK_HOURS), markerText: markerUntil(WED_10AM + 600000), nowMs: WED_10AM });
  assert.equal(v.action, 'stand-down');
});

test('writing a stand-down: never shortens one another lane already wrote', () => {
  const first = p.standDownText({ lane: 'starcaster/loop-build', sleepSeconds: 3000, nowMs: WED_10AM });
  assert.ok(first);
  assert.equal(JSON.parse(first).setBy, 'starcaster/loop-build');
  assert.equal(Date.parse(JSON.parse(first).until), WED_10AM + 3000 * 1000);
  // A shorter one is refused; a longer one replaces it.
  assert.equal(p.standDownText({ lane: 'starcaster/loop-review', sleepSeconds: 600, existingText: first, nowMs: WED_10AM }), null);
  const longer = p.standDownText({ lane: 'starcaster/loop-review', sleepSeconds: 4000, existingText: first, nowMs: WED_10AM });
  assert.equal(JSON.parse(longer).setBy, 'starcaster/loop-review');
  // A stale or unreadable existing marker never blocks a fresh one.
  assert.ok(p.standDownText({ lane: 'x', sleepSeconds: 600, existingText: markerUntil(WED_10AM - 1), nowMs: WED_10AM }));
  assert.ok(p.standDownText({ lane: 'x', sleepSeconds: 600, existingText: 'garbage', nowMs: WED_10AM }));
  // No time, no marker.
  assert.equal(p.standDownText({ lane: 'x', sleepSeconds: 0, nowMs: WED_10AM }), null);
});

test('the status line names the window, where it came from, and any stand-down', () => {
  assert.equal(p.describePolicy({ nowMs: WED_10AM }), 'policy:   no quiet window (the committed default); may start a pass now');
  assert.equal(p.describePolicy({ policyText: policyFile(WORK_HOURS), nowMs: WED_10AM }),
    'policy:   quiet 8am–6pm MT weekdays (from the project loops.policy file); quiet window until 6pm MT');
  assert.match(p.describePolicy({ markerText: markerUntil(WED_10AM + 600000), nowMs: WED_10AM }),
    /standing down until Oct 14 10:10am MT \(set by wavecenter\/loop-review\)$/);
  assert.match(p.describePolicy({ policyText: '{bad', nowMs: WED_10AM }), /NOTE: the policy file is not valid JSON/);
});

// ---------------------------------------------------------------------------
// The CLI, end to end against a scratch folder: what the runner actually runs.
// ---------------------------------------------------------------------------

function cli(dir, args, now = '2026-10-14T16:00:00.000Z') {
  // The project's short name, as the runner passes it: the files are named for it (SP-396).
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/loop_policy.mjs'), ...args, '--slug', 'proj'], {
    encoding: 'utf8', env: { ...process.env, LOOP_POLICY_DIR: dir, LOOP_POLICY_NOW: now },
  });
  assert.equal(r.status, 0, 'the CLI never fails the runner');
  return { out: r.stdout.trim(), err: r.stderr };
}

test('CLI: one lane records a limit; another lane\'s next check stands down without hitting it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-policy-'));
  assert.equal(cli(dir, ['check', '--lane', 'starcaster/loop-review']).out, 'run 0');
  cli(dir, ['stand-down', '--lane', 'starcaster/loop-build', '--seconds', '3000', '--reason', 'a usage limit']);
  const { out } = cli(dir, ['check', '--lane', 'starcaster/loop-review']);
  assert.match(out, /^stand-down 900 standing down until Oct 14 10:50am MT \(set by starcaster\/loop-build\)/);
  // An hour later the marker is stale and the lane runs.
  assert.equal(cli(dir, ['check', '--lane', 'x'], '2026-10-14T17:00:00.000Z').out, 'run 0');
});

test('CLI: a broken policy file answers run 0 and explains on stderr', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-policy-'));
  fs.writeFileSync(path.join(dir, 'proj-loops.policy'), '{oops');
  const { out, err } = cli(dir, ['check', '--lane', 'x']);
  assert.equal(out, 'run 0');
  assert.match(err, /not valid JSON/);
});

// ---------------------------------------------------------------------------
// The runner really asks, and really tells the others.
// ---------------------------------------------------------------------------

test('loop_runner.sh asks the policy before starting a pass and records a stand-down after one', () => {
  // The stand-down write lives in scripts/lib/lane_signin.sh, which the runner sources (SP-850).
  const sh = ['scripts/loop_runner.sh', 'scripts/lib/lane_signin.sh'].map((f) => fs.readFileSync(path.join(REPO, f), 'utf8')).join('\n')
    .split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const check = sh.indexOf('loop_policy.mjs" check');
  const start = sh.indexOf('START /$SKILL');
  assert.ok(check > 0 && check < start, 'the policy is read before the START banner');
  // The lane key is "<project>/<skill>"; the runner reads the project's short
  // name from the project config ($SLUG = starcaster) rather than typing it.
  assert.match(sh, /loop_policy\.mjs" check --lane "\$LANE\/\$SKILL" --dir "\$LOG_DIR" --slug "\$LANE"/);
  assert.match(sh, /loop_policy\.mjs" stand-down --lane "\$LANE\/\$SKILL" --dir "\$LOG_DIR" --slug "\$LANE"/);
  // StarCaster's installer prints the rule in --status; Spirality's does not
  // yet (SP-396 moved the guard, not the status line).
});

// SP-640: a switch to another account lifts a usage-limit pause set on the old one.
const accountMarker = (ms, account) => JSON.stringify({ until: new Date(ms).toISOString(), setBy: 'x/loop-build', account });

test('standDownText writes the account when given one, and no account key otherwise', () => {
  assert.equal(JSON.parse(p.standDownText({ lane: 'x', sleepSeconds: 600, nowMs: WED_10AM, account: 'alpha' })).account, 'alpha');
  assert.ok(!('account' in JSON.parse(p.standDownText({ lane: 'x', sleepSeconds: 600, nowMs: WED_10AM }))));
  assert.ok(!('account' in JSON.parse(p.standDownText({ lane: 'x', sleepSeconds: 600, nowMs: WED_10AM, account: '  ' }))));
});

test('a live pause on alpha is lifted when the switch names beta, and held in every other case', () => {
  const markerText = accountMarker(WED_10AM + 600000, 'alpha');
  const lifted = p.policyVerdict({ markerText, nowMs: WED_10AM, account: 'beta' });
  assert.equal(lifted.action, 'run');
  assert.equal(lifted.lift, true);
  assert.match(lifted.liftLine, /^lifted the usage-limit stand-down set on account alpha \(until .*\): the switch now names account beta$/);
  for (const held of [
    p.policyVerdict({ markerText, nowMs: WED_10AM, account: 'alpha' }),
    p.policyVerdict({ markerText, nowMs: WED_10AM }),
    p.policyVerdict({ markerText: markerUntil(WED_10AM + 600000), nowMs: WED_10AM, account: 'beta' }),
  ]) {
    assert.equal(held.action, 'stand-down');
    assert.ok(!held.lift);
  }
});

test('a quiet window is never lifted by a switch', () => {
  const v = p.policyVerdict({ policyText: policyFile(WORK_HOURS), nowMs: WED_10AM, account: 'beta' });
  assert.equal(v.action, 'quiet');
  assert.ok(!v.lift);
});

test('an alpha pause with the switch on beta inside a quiet window still answers quiet', () => {
  const markerText = accountMarker(WED_10AM + 600000, 'alpha');
  const v = p.policyVerdict({ policyText: policyFile(WORK_HOURS), markerText, nowMs: WED_10AM, account: 'beta' });
  assert.equal(v.action, 'quiet');
  assert.equal(v.lift, true);
});

// ---------------------------------------------------------------------------
// SP-641: which Claude account a pass signs in with.
// ---------------------------------------------------------------------------

const KEYS = ['CLAUDE_ACCOUNT', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_ALPHA', 'CLAUDE_CODE_OAUTH_TOKEN_BETA'];
const HOUR = 3600_000;
const withOut = (out, switchSeen = 'alpha') => JSON.stringify({ out, inUse: '', switchSeen });

test('accounts come from the token key names only, lower-cased, and the plain key is none', () => {
  assert.deepEqual(p.accountsFromKeys(KEYS), ['alpha', 'beta']);
  assert.deepEqual(p.accountsFromKeys(['CLAUDE_CODE_OAUTH_TOKEN_', 'X']), []);
});

test('nothing out: the switch\'s account is picked, and the record says so', () => {
  const r = p.accountPick({ keys: KEYS, switchAccount: 'alpha', nowMs: WED_10AM });
  assert.equal(r.kind, 'use');
  assert.equal(r.account, 'alpha');
  assert.equal(r.sentence, '');
  assert.deepEqual(JSON.parse(r.recordText), { out: {}, inUse: 'alpha', switchSeen: 'alpha' });
});

test('a record with no switchSeen yet (account-out wrote it first) is not a hand switch: the out mark stays', () => {
  const rec = JSON.stringify({ out: { alpha: new Date(WED_10AM + HOUR).toISOString() }, inUse: '', switchSeen: '' });
  const r = p.accountPick({ keys: KEYS, switchAccount: 'alpha', recordText: rec, nowMs: WED_10AM });
  assert.equal(r.account, 'beta');
});

test('the switch\'s account out for an hour: the next account, and why; once its reset passes it is back', () => {
  const out = withOut({ alpha: new Date(WED_10AM + HOUR).toISOString() });
  const r = p.accountPick({ keys: KEYS, switchAccount: 'alpha', recordText: out, nowMs: WED_10AM });
  assert.equal(r.account, 'beta');
  assert.match(r.sentence, /^account alpha is out until .* MT$/);
  const back = p.accountPick({ keys: KEYS, switchAccount: 'alpha', recordText: out, nowMs: WED_10AM + 2 * HOUR });
  assert.equal(back.account, 'alpha');
  assert.deepEqual(JSON.parse(back.recordText).out, {}, 'the expired mark is dropped');
});

test('every account out: the earliest reset is named', () => {
  const out = withOut({ alpha: new Date(WED_10AM + 3 * HOUR).toISOString(), beta: new Date(WED_10AM + HOUR).toISOString() });
  const r = p.accountPick({ keys: KEYS, switchAccount: 'alpha', recordText: out, nowMs: WED_10AM });
  assert.equal(r.kind, 'all-out');
  assert.equal(r.account, 'beta');
  assert.equal(r.untilMs, WED_10AM + HOUR);
  assert.match(r.sentence, /^every Claude account is out; the lanes pause until .* MT, when account beta resets$/);
});

test('a hand switch back to an out account clears its mark and uses it', () => {
  const out = withOut({ alpha: new Date(WED_10AM + HOUR).toISOString() }, 'beta');
  const r = p.accountPick({ keys: KEYS, switchAccount: 'alpha', recordText: out, nowMs: WED_10AM });
  assert.equal(r.account, 'alpha');
  assert.deepEqual(JSON.parse(r.recordText), { out: {}, inUse: 'alpha', switchSeen: 'alpha' });
});

test('a switch without a stored token, no names, or an unreadable record: no answer, the switch as before', () => {
  assert.equal(p.accountPick({ keys: KEYS, switchAccount: 'ghost', nowMs: WED_10AM }).kind, 'none');
  assert.equal(p.accountPick({ keys: [], switchAccount: 'alpha', nowMs: WED_10AM }).kind, 'none');
  const bad = p.accountPick({ keys: KEYS, switchAccount: 'alpha', recordText: 'not json', nowMs: WED_10AM });
  assert.equal(bad.kind, 'none');
  assert.match(bad.note, /not valid JSON/);
  assert.equal(bad.recordText, null, 'a record that cannot be read is left alone');
});

test('a limit marks the account out; another with quota means no stand-down, none left means one until the earliest reset', () => {
  const first = p.accountOut({ keys: KEYS, account: 'alpha', seconds: 3600, nowMs: WED_10AM });
  assert.equal(first.kind, 'rolled');
  assert.match(first.sentence, /account alpha is out until/);
  const second = p.accountOut({ keys: KEYS, account: 'beta', seconds: 7200, recordText: first.recordText, nowMs: WED_10AM });
  assert.equal(second.kind, 'all-out');
  assert.equal(second.seconds, 3600);
  assert.match(second.sentence, /every Claude account is out; the lanes pause until .* MT, when account alpha resets/);
});

test('account-out with no names or a record it cannot read stands down as before', () => {
  assert.equal(p.accountOut({ keys: [], account: 'alpha', seconds: 60, nowMs: WED_10AM }).kind, 'unknown');
  assert.equal(p.accountOut({ keys: KEYS, account: 'alpha', seconds: 60, recordText: '{', nowMs: WED_10AM }).kind, 'unknown');
  assert.equal(p.accountOut({ keys: KEYS, account: 'alpha', seconds: 0, nowMs: WED_10AM }).kind, 'unknown');
});

test('the record holds names and times and nothing else', () => {
  const r = p.accountOut({ keys: KEYS, account: 'alpha', seconds: 60, nowMs: WED_10AM });
  assert.deepEqual(Object.keys(JSON.parse(r.recordText)).sort(), ['inUse', 'out', 'switchSeen']);
});

// SP-762: a limit on one model holds that model off one account, nothing else.
const KEYS2 = ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA', 'CLAUDE_CODE_OAUTH_TOKEN_BETA'];

test('modelOut marks the model on the account, never the account, and says whether another has it (SP-762)', () => {
  const r = p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 3 * 24 * 3600, nowMs: WED_10AM });
  assert.equal(r.kind, 'rolled');
  const rec = JSON.parse(r.recordText);
  assert.deepEqual(rec.out, {}, 'the account is not out');
  const until = Date.parse(rec.models.alpha.fable);
  assert.equal(until, WED_10AM + 8 * 3600 * 1000, 'the 8-hour ceiling applies');
  const both = p.modelOut({ keys: KEYS2, account: 'beta', model: 'fable', seconds: 3600, recordText: r.recordText, nowMs: WED_10AM });
  assert.equal(both.kind, 'no-model');
  assert.equal(both.seconds, 3600, 'until the first account has the model back');
  assert.match(both.sentence, /no Claude account has fable until/);
});

test('modelOut with no account, a bad record or an unknown account falls to unknown (SP-762)', () => {
  assert.equal(p.modelOut({ keys: KEYS2, account: '', model: 'fable', seconds: 60, nowMs: WED_10AM }).kind, 'unknown');
  assert.equal(p.modelOut({ keys: KEYS2, account: 'ghost', model: 'fable', seconds: 60, nowMs: WED_10AM }).kind, 'unknown');
  assert.equal(p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 60, recordText: 'not json', nowMs: WED_10AM }).kind, 'unknown');
});

test('accountPick with a model skips an account holding that model\'s mark, and only for that model (SP-762)', () => {
  const marked = p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 3600, nowMs: WED_10AM }).recordText;
  const fable = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: marked, nowMs: WED_10AM, model: 'fable' });
  assert.equal(fable.kind, 'use');
  assert.equal(fable.account, 'beta');
  assert.match(fable.sentence, /account alpha has no fable until/);
  const sonnet = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: marked, nowMs: WED_10AM, model: 'sonnet' });
  assert.equal(sonnet.account, 'alpha', 'another model keeps the switch\'s account');
  const none = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: marked, nowMs: WED_10AM });
  assert.equal(none.account, 'alpha', 'a caller naming no model is answered as before');
});

test('accountPick says no-model when accounts have quota but none has the model, and all-out when none has quota (SP-762)', () => {
  let rec = p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 3600, nowMs: WED_10AM }).recordText;
  rec = p.modelOut({ keys: KEYS2, account: 'beta', model: 'fable', seconds: 7200, recordText: rec, nowMs: WED_10AM }).recordText;
  const r = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: rec, nowMs: WED_10AM, model: 'fable' });
  assert.equal(r.kind, 'no-model');
  assert.equal(r.seconds, 3600);
  // A mark that has run out is forgotten, and the model is free again.
  const later = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: rec, nowMs: WED_10AM + 2 * 3600 * 1000 + 1000, model: 'fable' });
  assert.equal(later.kind, 'use');
  assert.equal(JSON.parse(later.recordText).models, undefined, 'expired marks are dropped from the record');
  // Every account out is today's answer, model or not.
  const outA = p.accountOut({ keys: KEYS2, account: 'alpha', seconds: 3600, nowMs: WED_10AM }).recordText;
  const outBoth = p.accountOut({ keys: KEYS2, account: 'beta', seconds: 3600, recordText: outA, nowMs: WED_10AM }).recordText;
  assert.equal(p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: outBoth, nowMs: WED_10AM, model: 'fable' }).kind, 'all-out');
});

test('a record with no model marks is read and written as before, and one with marks read by old code keeps working (SP-762)', () => {
  const plain = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', nowMs: WED_10AM }).recordText;
  assert.deepEqual(Object.keys(JSON.parse(plain)).sort(), ['inUse', 'out', 'switchSeen']);
  const withMarks = p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 3600, nowMs: WED_10AM }).recordText;
  // Old code reads only `out`, `inUse` and `switchSeen`; the extra key is harmless to it.
  assert.deepEqual(Object.keys(JSON.parse(withMarks)).sort(), ['inUse', 'models', 'out', 'switchSeen']);
});

test('a hand switch clears the model marks of the account switched to as well as its out mark (SP-762)', () => {
  let rec = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', nowMs: WED_10AM }).recordText;
  rec = p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 3600, recordText: rec, nowMs: WED_10AM }).recordText;
  rec = p.modelOut({ keys: KEYS2, account: 'beta', model: 'fable', seconds: 3600, recordText: rec, nowMs: WED_10AM }).recordText;
  const held = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: rec, nowMs: WED_10AM, model: 'fable' });
  assert.equal(held.kind, 'no-model');
  // Dane moves the switch from alpha to beta: beta is used, whatever was marked.
  const moved = p.accountPick({ keys: KEYS2, switchAccount: 'beta', recordText: held.recordText, nowMs: WED_10AM, model: 'fable' });
  assert.equal(moved.kind, 'use');
  assert.equal(moved.account, 'beta');
  assert.equal(JSON.parse(moved.recordText).models.beta, undefined);
});

test('the sentence says the real reset when the 8-hour ceiling holds the retry short of it (SP-762)', () => {
  const secs = 52 * 3600;
  const r = p.modelOut({ keys: ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA'], account: 'alpha', model: 'fable', seconds: secs, nowMs: WED_10AM });
  assert.equal(r.kind, 'no-model');
  assert.equal(r.seconds, 8 * 3600, 'the retry is still the ceiling');
  assert.ok(r.sentence.includes(p.instantText(WED_10AM + secs * 1000)), `names the real reset: ${r.sentence}`);
  assert.match(r.sentence, /next try is/);
  // The pick sentence at the next check says the same.
  const pick = p.accountPick({ keys: ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA'], switchAccount: 'alpha', recordText: r.recordText, nowMs: WED_10AM + 1000, model: 'fable' });
  assert.equal(pick.kind, 'no-model');
  assert.ok(pick.sentence.includes(p.instantText(WED_10AM + secs * 1000)), pick.sentence);
  // A reset inside the ceiling is said once, with no next try.
  const near = p.modelOut({ keys: ['CLAUDE_CODE_OAUTH_TOKEN_ALPHA'], account: 'alpha', model: 'fable', seconds: 3600, nowMs: WED_10AM });
  assert.doesNotMatch(near.sentence, /next try/);
});

test('with two accounts the sentence gives the earliest real reset, apart from the earliest next try (SP-762)', () => {
  let rec = p.modelOut({ keys: KEYS2, account: 'alpha', model: 'fable', seconds: 120 * 3600, nowMs: WED_10AM }).recordText;
  const r = p.modelOut({ keys: KEYS2, account: 'beta', model: 'fable', seconds: 48 * 3600, recordText: rec, nowMs: WED_10AM + 30 * 60 * 1000 });
  assert.equal(r.kind, 'no-model');
  const beta = WED_10AM + 30 * 60 * 1000 + 48 * 3600 * 1000;
  assert.ok(r.sentence.includes(`until ${p.instantText(beta)}`), `names beta's real reset: ${r.sentence}`);
  assert.ok(r.sentence.includes(`next try is ${p.instantText(WED_10AM + 8 * 3600 * 1000)}`), r.sentence);
  const pick = p.accountPick({ keys: KEYS2, switchAccount: 'alpha', recordText: r.recordText, nowMs: WED_10AM + 31 * 60 * 1000, model: 'fable' });
  assert.ok(pick.sentence.includes(`until ${p.instantText(beta)}`), pick.sentence);
});
