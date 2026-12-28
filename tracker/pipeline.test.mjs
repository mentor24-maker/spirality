// The Pipeline Status pod's answer (SP-168): read from scratch loop logs in
// the runners' own line shapes, never the Mini's real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { FAILING_AFTER, FAILING_REASONS, heldForDisk, heldFreshMs, logFolderOf, pausedBy, pipelineOf, readEarlierTail, readStage, readTail, RELAY_STALL_AFTER, stallAfterOf, STAGES, STALL_FLOOR, STALL_INTERVALS } from './pipeline.mjs';
import { logClock, logDate } from './demoData.mjs';
import { INTERVALS } from '../scripts/lib/loopSchedule.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const at = (s) => new Date(s); // a local time, as the runners write them
const start = (job, d) => `===== ${logDate(d)} START /${job} =====`;
const end = (job, d) => `===== ${logDate(d)} END /${job} (exit 0 — not a verdict; the pass's report above is) =====`;
const sleeping = (job, d, n = 1800) => `[loop-runner] ${logClock(d)} sleeping ${n}s before the next /${job}`;
const relayStart = (d) => `===== ${logDate(d)} START relay — /Users/someone/WebApps/project =====`;
const relayEnd = (d) => `===== ${logDate(d)} END relay — pass complete (exit 0) =====`;

function scratch(files) {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), `${text}\n`);
  return dir;
}

test('four stages from scratch logs: a sleeping lane, a running lane, the relay, and a stage with no log', () => {
  const dir = scratch({
    'proj-loop-review.log': [
      start('loop-review', at('2026-11-09T18:22:34')),
      'SECRET-LOOKING REPORT TEXT that must never leave the server',
      end('loop-review', at('2026-11-09T18:25:36')),
      sleeping('loop-review', at('2026-11-09T18:25:36')),
    ].join('\n'),
    'proj-loop-build.log': [
      start('loop-build', at('2026-11-09T18:13:25')),
      end('loop-build', at('2026-11-09T18:16:57')),
      sleeping('loop-build', at('2026-11-09T18:16:57')),
      start('loop-build', at('2026-11-09T18:46:58')),
      'a pass under way',
    ].join('\n'),
    'proj-relay.log': [relayStart(at('2026-11-09T18:37:36')), '[relay] working', relayEnd(at('2026-11-09T18:37:52'))].join('\n'),
  });
  try {
    // The clock a few minutes into Build's pass: under way, not stuck (SP-468).
    const answer = pipelineOf({ logDir: dir, slug: 'proj' }, { now: at('2026-11-09T18:50:00').getTime() });
    const by = Object.fromEntries(answer.stages.map((s) => [s.name, s]));
    assert.deepEqual(answer.stages.map((s) => s.name), ['Relay', 'Build', 'Review', 'Intake']);
    assert.deepEqual(by.Review, {
      name: 'Review', job: 'loop-review', logged: true, running: false,
      lastStart: at('2026-11-09T18:22:34').toISOString(), lastEnd: at('2026-11-09T18:25:36').toISOString(), lastExit: 0,
      interval: 1800, set: 1800, used: 1800, nextDue: at('2026-11-09T18:55:36').toISOString(),
      failing: false, failedPasses: 0, failingSince: null, failingReason: null, limitResets: null,
      paused: null, held: null, model: null,
    });
    assert.equal(by.Build.running, true);
    assert.equal(by.Build.nextDue, null);
    assert.equal(by.Build.lastStart, at('2026-11-09T18:46:58').toISOString());
    // While a pass runs, its last end is the pass before it.
    assert.equal(by.Build.lastEnd, at('2026-11-09T18:16:57').toISOString());
    // The relay: its last start plus its wake time, the default while it has kept none.
    assert.equal(by.Relay.running, false);
    assert.equal(by.Relay.nextDue, new Date(at('2026-11-09T18:37:36').getTime() + INTERVALS.relay * 1000).toISOString());
    assert.equal(by.Relay.interval, INTERVALS.relay);
    assert.equal(by.Relay.lastEnd, at('2026-11-09T18:37:52').toISOString());
    assert.equal(by.Relay.lastExit, 0);
    // No log: nothing logged, and it wakes as the installer sets it to.
    assert.deepEqual(by.Intake, { name: 'Intake', job: 'loop-intake', logged: false, running: false, lastStart: null, lastEnd: null, lastExit: null, interval: INTERVALS['loop-intake'], set: INTERVALS['loop-intake'], used: null, nextDue: null, failing: false, failedPasses: 0, failingSince: null, failingReason: null, limitResets: null, paused: null, held: null, model: null });
    // Times and flags only: no log text anywhere in the answer.
    const text = JSON.stringify(answer);
    assert.doesNotMatch(text, /SECRET|REPORT|working|under way|WebApps|=====/);
    for (const s of answer.stages) {
      assert.deepEqual(Object.keys(s).sort(), ['failedPasses', 'failing', 'failingReason', 'failingSince', 'held', 'interval', 'job', 'lastEnd', 'lastExit', 'lastStart', 'limitResets', 'logged', 'model', 'name', 'nextDue', 'paused', 'running', 'set', 'used']);
      // Times, codes and intervals only: every value a flag, a name, an ISO time, a number or null.
      for (const t of [s.lastStart, s.lastEnd, s.nextDue]) assert.ok(t === null || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(t), t);
      assert.ok(s.lastExit === null || Number.isInteger(s.lastExit));
      assert.ok(Number.isInteger(s.interval));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the wake times set on the Settings page: a lane sleeping on an older value shows when it really wakes, and the set one once it has slept on it; the relay goes by the wake time it kept (SP-236)', () => {
  const dir = scratch({
    // The runner's own line since SP-219, with "(a wake ends it early)" after the lane.
    'proj-loop-review.log': [
      start('loop-review', at('2026-11-09T18:22:34')),
      end('loop-review', at('2026-11-09T18:25:36')),
      `${sleeping('loop-review', at('2026-11-09T18:25:36'), 1800)} (a wake ends it early)`,
    ].join('\n'),
    'proj-loop-build.log': [
      start('loop-build', at('2026-11-09T18:13:25')),
      end('loop-build', at('2026-11-09T18:16:57')),
      `${sleeping('loop-build', at('2026-11-09T18:16:57'), 600)} (a wake ends it early)`,
    ].join('\n'),
    'proj-relay.log': [relayStart(at('2026-11-09T18:37:36')), relayEnd(at('2026-11-09T18:37:52'))].join('\n'),
    'proj-relay.interval': '300',
  });
  try {
    const wake = { 'loop-review': 900, 'loop-build': 600, relay: 300, 'loop-intake': 1200 };
    const by = Object.fromEntries(pipelineOf({ logDir: dir, slug: 'proj' }, { wake }).stages.map((s) => [s.job, s]));
    // Set to 900 while it sleeps 1800: it still wakes at the end of the 1800.
    assert.deepEqual([by['loop-review'].set, by['loop-review'].used, by['loop-review'].interval], [900, 1800, 1800]);
    assert.equal(by['loop-review'].nextDue, at('2026-11-09T18:55:36').toISOString());
    // Set to 600 and sleeping 600: picked up.
    assert.deepEqual([by['loop-build'].set, by['loop-build'].used], [600, 600]);
    assert.equal(by['loop-build'].nextDue, at('2026-11-09T18:26:57').toISOString());
    // The relay's next pass is its last start plus the 300 its tick goes by.
    assert.deepEqual([by.relay.set, by.relay.used, by.relay.interval], [300, 300, 300]);
    assert.equal(by.relay.nextDue, at('2026-11-09T18:42:36').toISOString());
    // No log: it sleeps the set value first.
    assert.deepEqual([by['loop-intake'].set, by['loop-intake'].used, by['loop-intake'].interval], [1200, null, 1200]);
    // A kept wake time that is not a number is not used: the default is.
    writeFileSync(join(dir, 'proj-relay.interval'), 'soon\n');
    const relay = pipelineOf({ logDir: dir, slug: 'proj' }, { wake }).stages.find((s) => s.job === 'relay');
    assert.deepEqual([relay.set, relay.used], [300, INTERVALS.relay]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a running relay says running; a log with no passes in it answers "no passes logged yet", never an error', () => {
  const dir = scratch({
    'p-relay.log': [relayEnd(at('2026-11-09T18:27:36')), relayStart(at('2026-11-09T18:37:36'))].join('\n'),
    'p-loop-intake.log': '[loop-runner] another runner (pid 1) holds the lock; not starting a second.',
  });
  try {
    const by = Object.fromEntries(pipelineOf({ logDir: dir, slug: 'p' }, { now: at('2026-11-09T18:38:00').getTime() }).stages.map((s) => [s.job, s]));
    assert.equal(by.relay.running, true);
    assert.equal(by.relay.nextDue, null);
    assert.equal(by['loop-intake'].logged, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only the end of each log is read: a large log still answers from its last lines', () => {
  const filler = `${'x'.repeat(199)}\n`.repeat(20_000); // about 4 MB, far past the tail read
  const dir = scratch({
    'big-loop-build.log': [
      start('loop-build', at('2026-11-01T09:00:00')),
      end('loop-build', at('2026-11-01T09:05:00')),
      sleeping('loop-build', at('2026-11-01T09:05:00')),
      filler,
      start('loop-build', at('2026-11-09T07:00:00')),
      end('loop-build', at('2026-11-09T07:10:00')),
      sleeping('loop-build', at('2026-11-09T07:10:00'), 600),
    ].join('\n'),
  });
  try {
    const file = join(dir, 'big-loop-build.log');
    const tail = readTail(file, 4096);
    assert.ok(tail.length <= 4096);
    assert.doesNotMatch(tail, /2026-11-01/, 'the start of the log was read');
    assert.match(tail.split('\n')[0], /^x+$/, 'the tail starts at a whole line');
    const build = pipelineOf({ logDir: dir, slug: 'big' }, { tailBytes: 4096 }).stages.find((s) => s.job === 'loop-build');
    assert.equal(build.nextDue, at('2026-11-09T07:20:00').toISOString());
    assert.equal(readTail(join(dir, 'missing.log')), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a sleeping line past midnight belongs to the next day; another job\'s lines are not this one\'s', () => {
  const text = [
    start('loop-build', at('2026-11-09T23:50:00')),
    end('loop-build', at('2026-11-09T23:59:59')),
    sleeping('loop-build', at('2026-11-10T00:00:01')),
    start('loop-review', at('2026-11-10T00:01:00')),
  ].join('\n');
  const build = readStage(text, 'loop-build');
  assert.equal(build.running, false);
  assert.equal(build.nextDue.toISOString(), at('2026-11-10T00:30:01').toISOString());
  const review = readStage(text, 'loop-review', { now: at('2026-11-10T00:05:00').getTime() });
  assert.equal(review.running, true);
  // A pass that ended with no sleeping line after it: its next time is not known.
  const noSleep = readStage([start('loop-intake', at('2026-11-09T10:00:00')), end('loop-intake', at('2026-11-09T10:02:00'))].join('\n'), 'loop-intake');
  assert.deepEqual({ logged: noSleep.logged, running: noSleep.running, nextDue: noSleep.nextDue }, { logged: true, running: false, nextDue: null });
});

test('nothing project-specific typed in: the stages are the installer\'s lanes plus the relay, the intervals its one list, the folder the config\'s', () => {
  const installer = readFileSync(join(REPO, 'scripts/install_loop_runner.sh'), 'utf8');
  const lanes = installer.match(/^SKILLS=\(([^)]*)\)$/m)[1].trim().split(/\s+/);
  const relay = installer.match(/^RELAY=(\S+)$/m)[1];
  assert.deepEqual(STAGES.map((s) => s.job).sort(), [...lanes, relay].sort());
  assert.match(installer, /^interval_of\(\) \{ [^\n]*scripts\/lib\/loopSchedule\.mjs" interval "\$1"; \}$/m);
  assert.equal(logFolderOf('~/loop-logs', '/home/someone'), '/home/someone/loop-logs');
  assert.equal(logFolderOf('/var/logs', '/home/someone'), '/var/logs');
  const source = readFileSync(join(REPO, 'tracker/pipeline.mjs'), 'utf8');
  assert.doesNotMatch(source, /loop-logs|spirality|com\.[a-z]/);
});

test('each exit code the runners write on an END line is read back as its number (SP-173)', () => {
  // The relay's four END lines (scripts/run_relay.sh) and the lanes' one shape (scripts/loop_runner.sh).
  const relayLine = {
    0: 'pass complete (exit 0)',
    1: 'A STEP FAILED AND SAID SO ABOVE (exit 1)',
    124: 'hit the 900s time limit and was stopped (exit 124); its tickets are untouched or marked, never half-moved silently',
    127: 'the pass could not run (exit 127)',
  };
  for (const [code, words] of Object.entries(relayLine)) {
    const text = [relayStart(at('2026-11-09T18:37:36')), `===== ${logDate(at('2026-11-09T18:38:00'))} END relay — ${words} =====`].join('\n');
    const relay = readStage(text, 'relay', { interval: 600 });
    assert.equal(relay.lastExit, Number(code), words);
    assert.equal(relay.lastEnd.toISOString(), at('2026-11-09T18:38:00').toISOString());
    assert.equal(relay.interval, 600);
  }
  for (const code of [0, 1, 124, 2]) {
    const text = [
      start('loop-build', at('2026-11-09T10:00:00')),
      `===== ${logDate(at('2026-11-09T10:05:00'))} END /loop-build (exit ${code} — not a verdict; the pass's report above is) =====`,
      sleeping('loop-build', at('2026-11-09T10:05:00'), 900),
    ].join('\n');
    const build = readStage(text, 'loop-build');
    assert.equal(build.lastExit, code);
    assert.equal(build.interval, 900, 'a lane wakes as its own sleeping line says');
  }
  // An END line with no code in it: ended, code unknown.
  const bare = readStage([start('loop-build', at('2026-11-09T10:00:00')), `===== ${logDate(at('2026-11-09T10:01:00'))} END /loop-build =====`].join('\n'), 'loop-build');
  assert.equal(bare.lastExit, null);
  assert.equal(bare.running, false);
});

// ── SP-218: a stage that keeps failing ──────────────────────────────────────
const relayFailed = (d) => `===== ${logDate(d)} END relay — A STEP FAILED AND SAID SO ABOVE (exit 1) =====`;
/** One relay pass that could not resolve GitHub, as on 11/11. */
const offlineRelayPass = (began) => [
  relayStart(began),
  "fatal: unable to access 'https://github.com/someone/project.git/': Could not resolve host: github.com",
  relayFailed(new Date(began.getTime() + 15_000)),
];
/** One lane pass: its exit 0 is "not a verdict", so only a FAILED: line in its report fails it. */
const lanePass = (job, began, reportLines, code = 0) => [
  start(job, began),
  ...reportLines,
  `===== ${logDate(new Date(began.getTime() + 120_000))} END /${job} (exit ${code} — not a verdict; the pass's report above is) =====`,
  sleeping(job, new Date(began.getTime() + 120_000)),
];

test('three relay passes in a row that could not resolve GitHub: failing since the first of them started, and the reason is the internet (SP-218)', () => {
  assert.equal(FAILING_AFTER, 3);
  const firsts = ['2026-11-10T21:00:00', '2026-11-10T21:10:00', '2026-11-10T21:20:00'].map(at);
  const text = [
    relayStart(at('2026-11-10T20:50:00')), relayEnd(at('2026-11-10T20:50:20')),
    ...firsts.flatMap(offlineRelayPass),
  ].join('\n');
  const relay = readStage(text, 'relay', { interval: 600 });
  assert.deepEqual(
    { failing: relay.failing, failedPasses: relay.failedPasses, failingSince: relay.failingSince.toISOString(), failingReason: relay.failingReason },
    { failing: true, failedPasses: 3, failingSince: firsts[0].toISOString(), failingReason: "can't reach the internet" },
  );
  // A fourth pass under way neither breaks the run nor adds to it.
  const running = readStage([text, relayStart(at('2026-11-10T21:30:00'))].join('\n'), 'relay', { interval: 600, now: at('2026-11-10T21:31:00').getTime() });
  assert.equal(running.running, true);
  assert.equal(running.failedPasses, 3);
  assert.equal(running.failing, true);
});

test('two failed passes in a row are not failing; one passing pass after the failures clears it (SP-218)', () => {
  const two = [
    ...offlineRelayPass(at('2026-11-10T21:00:00')),
    ...offlineRelayPass(at('2026-11-10T21:10:00')),
  ];
  const twoRead = readStage(two.join('\n'), 'relay');
  assert.deepEqual([twoRead.failing, twoRead.failedPasses, twoRead.failingReason], [false, 2, null]);
  const many = [...two, ...offlineRelayPass(at('2026-11-10T21:20:00')), ...offlineRelayPass(at('2026-11-10T21:30:00'))];
  assert.equal(readStage(many.join('\n'), 'relay').failedPasses, 4);
  const back = readStage([...many, relayStart(at('2026-11-11T09:22:00')), relayEnd(at('2026-11-11T09:22:30'))].join('\n'), 'relay');
  assert.deepEqual([back.failing, back.failedPasses, back.failingSince, back.failingReason], [false, 0, null, null]);
});

test('a lane pass that exits 0 but reports FAILED: counts as failed; one without such a line counts as passed; a bad exit fails it too (SP-218)', () => {
  const job = 'loop-intake';
  const failedReport = ['the pass did its work', 'FAILED: the intake pass could not hand SP-1 to you.'];
  const quiet = ['the pass did its work', 'Filed SP-2. Nothing FAILED: here mid-line.'];
  const passes = (reports) => reports.flatMap((r, i) => lanePass(job, new Date(at('2026-11-10T14:30:00').getTime() + i * 1800_000), r.lines, r.code ?? 0));
  const allFailed = readStage(passes([{ lines: failedReport }, { lines: failedReport }, { lines: [], code: 1 }]).join('\n'), job);
  assert.deepEqual(
    [allFailed.failing, allFailed.failedPasses, allFailed.failingSince.toISOString(), allFailed.failingReason],
    [true, 3, at('2026-11-10T14:30:00').toISOString(), 'keeps failing'],
  );
  const middlePassed = readStage(passes([{ lines: failedReport }, { lines: quiet }, { lines: failedReport }]).join('\n'), job);
  assert.deepEqual([middlePassed.failing, middlePassed.failedPasses], [false, 1]);
  // The relay's exit is its verdict: a FAILED: line in a relay pass that ended 0 is not a failure.
  const relay = readStage([relayStart(at('2026-11-10T10:00:00')), 'FAILED: something', relayEnd(at('2026-11-10T10:00:10'))].join('\n'), 'relay');
  assert.equal(relay.failedPasses, 0);
});

test('the reason comes from the newest failed pass: offline earlier, failing otherwise now, says "keeps failing" (SP-218)', () => {
  const lines = [
    ...offlineRelayPass(at('2026-11-10T21:00:00')),
    ...offlineRelayPass(at('2026-11-10T21:10:00')),
    relayStart(at('2026-11-10T21:20:00')), 'some other trouble', relayFailed(at('2026-11-10T21:20:10')),
  ];
  assert.equal(readStage(lines.join('\n'), 'relay').failingReason, FAILING_REASONS.failing);
  for (const said of ['getaddrinfo ENOTFOUND api.doppler.com', 'Error: getaddrinfo EAI_AGAIN github.com']) {
    const offline = [0, 10, 20].flatMap((m) => [relayStart(at(`2026-11-10T21:${String(m).padStart(2, '0')}:00`)), said, relayFailed(at(`2026-11-10T21:${String(m).padStart(2, '0')}:10`))]);
    assert.equal(readStage(offline.join('\n'), 'relay').failingReason, FAILING_REASONS.offline, said);
  }
  assert.deepEqual(Object.values(FAILING_REASONS).sort(), ["can't reach the internet", 'is out of its Claude usage limit', 'is stuck partway through a pass', 'keeps failing', 'keeps stopping before its passes finish']);
});

test('GET /pipeline\'s answer for a failing stage carries counts, a time and the fixed reason words, never a line of the log (SP-218)', () => {
  const secret = 'TOKEN=dp.st.made-up-secret-value-1234567890';
  const dir = scratch({
    'proj-relay.log': [0, 10, 20].flatMap((m) => [
      relayStart(at(`2026-11-10T21:${String(m).padStart(2, '0')}:00`)),
      secret,
      "fatal: unable to access 'https://github.com/someone/project.git/': Could not resolve host: github.com",
      relayFailed(at(`2026-11-10T21:${String(m).padStart(2, '0')}:15`)),
    ]).join('\n'),
    'proj-loop-review.log': [0, 1, 2].flatMap((i) => lanePass('loop-review', new Date(at('2026-11-10T12:00:00').getTime() + i * 1800_000), [secret, 'FAILED: review could not run verify'])).join('\n'),
  });
  try {
    const answer = pipelineOf({ logDir: dir, slug: 'proj' });
    const by = Object.fromEntries(answer.stages.map((s) => [s.job, s]));
    assert.deepEqual(
      [by.relay.failing, by.relay.failedPasses, by.relay.failingSince, by.relay.failingReason],
      [true, 3, at('2026-11-10T21:00:00').toISOString(), "can't reach the internet"],
    );
    assert.deepEqual([by['loop-review'].failing, by['loop-review'].failingReason], [true, 'keeps failing']);
    assert.deepEqual([by['loop-build'].failing, by['loop-build'].failedPasses, by['loop-build'].failingSince, by['loop-build'].failingReason], [false, 0, null, null]);
    const text = JSON.stringify(answer);
    assert.doesNotMatch(text, /made-up-secret|TOKEN|dp\.st|github\.com|resolve|FAILED|verify|fatal/);
    for (const s of answer.stages) {
      assert.ok(s.failingReason === null || Object.values(FAILING_REASONS).includes(s.failingReason));
      assert.ok(Number.isInteger(s.failedPasses));
      assert.equal(typeof s.failing, 'boolean');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pausedBy reads the Settings page\'s two switches: the whole pipeline first, then the lane (SP-237)', () => {
  const controls = (on) => ['paused', 'paused.loop-build', 'paused.relay'].map((key) => ({ key, value: on.includes(key) ? 'on' : 'off' }));
  assert.equal(pausedBy(controls([]), 'loop-build'), null);
  assert.equal(pausedBy(controls(['paused.loop-build']), 'loop-build'), 'lane');
  assert.equal(pausedBy(controls(['paused.loop-build']), 'loop-review'), null);
  assert.equal(pausedBy(controls(['paused', 'paused.relay']), 'relay'), 'pipeline');
  assert.equal(pausedBy(controls(['paused']), 'loop-intake'), 'pipeline');
  assert.equal(pausedBy(null, 'relay'), null, 'controls not known: nothing shown paused');
});

test('pipelineOf marks each stage paused from the controls it is given, logged or not (SP-237)', () => {
  const dir = scratch({});
  try {
    const answer = pipelineOf({ logDir: dir, slug: 'proj' }, { controls: [{ key: 'paused', value: 'off' }, { key: 'paused.loop-build', value: 'on' }] });
    const by = Object.fromEntries(answer.stages.map((s) => [s.job, s.paused]));
    assert.deepEqual(by, { relay: null, 'loop-build': 'lane', 'loop-review': null, 'loop-intake': null });
    const whole = pipelineOf({ logDir: dir, slug: 'proj' }, { controls: [{ key: 'paused', value: 'on' }] });
    assert.ok(whole.stages.every((s) => s.paused === 'pipeline'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a lane\'s model is the one its newest START line names; an older START line, or one with no plain model id, names none (SP-239)', () => {
  const started = (job, d, model) => `===== ${logDate(d)} START /${job} (model: ${model}) =====`;
  const dir = scratch({
    'proj-loop-review.log': [
      started('loop-review', at('2026-11-13T12:00:00'), 'claude-opus-5-5'),
      end('loop-review', at('2026-11-13T12:05:00')),
      sleeping('loop-review', at('2026-11-13T12:05:00')),
      started('loop-review', at('2026-11-13T12:35:00'), 'claude-sonnet-5-5'),
      end('loop-review', at('2026-11-13T12:40:00')),
    ].join('\n'),
    'proj-loop-build.log': [
      started('loop-build', at('2026-11-13T12:00:00'), 'claude-haiku-5-5'),
      end('loop-build', at('2026-11-13T12:05:00')),
      start('loop-build', at('2026-11-13T12:35:00')),
    ].join('\n'),
    'proj-loop-intake.log': [started('loop-intake', at('2026-11-13T12:00:00'), 'default'), end('loop-intake', at('2026-11-13T12:05:00'))].join('\n'),
    'proj-relay.log': [relayStart(at('2026-11-13T12:00:00')), relayEnd(at('2026-11-13T12:00:10'))].join('\n'),
  });
  try {
    const by = Object.fromEntries(pipelineOf({ logDir: dir, slug: 'proj' }).stages.map((s) => [s.job, s.model]));
    assert.deepEqual(by, { relay: null, 'loop-build': null, 'loop-review': 'claude-sonnet-5-5', 'loop-intake': 'default' });
    assert.equal(readStage(started('loop-build', at('2026-11-13T12:00:00'), 'Some Thing <b>'), 'loop-build').model, null, 'only a plain id leaves here');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a START line that adds the by-ticket choice still names its model (SP-493)', () => {
  const line = `===== ${logDate(at('2026-11-13T12:00:00'))} START /loop-build (model: claude-haiku-5-5, by ticket SP-12, documentation) =====`;
  assert.equal(readStage(line, 'loop-build').model, 'claude-haiku-5-5');
});

test('a SKIP line (the work check found no work, SP-292) dates the sleeping lines after it but is not a pass: days of skips still give the right next time, and the last pass is the last real one', () => {
  const skip = (job, d) => `===== ${logDate(d)} SKIP /${job} (no work: no claimable ticket (Rework or Queued); Claude not started) =====`;
  const text = [
    ...lanePass('loop-build', at('2026-11-10T09:00:00'), ['FAILED: one step'], 0),
    ...lanePass('loop-build', at('2026-11-10T09:30:00'), ['FAILED: one step'], 0),
    sleeping('loop-build', at('2026-11-10T09:32:00'), 300),
    skip('loop-build', at('2026-11-11T09:00:00')),
    sleeping('loop-build', at('2026-11-11T09:00:02'), 300),
    skip('loop-build', at('2026-11-12T14:00:00')),
    sleeping('loop-build', at('2026-11-12T14:00:03'), 300),
  ].join('\n');
  const build = readStage(text, 'loop-build');
  assert.equal(build.running, false, 'a skip is never a pass under way');
  assert.equal(build.lastStart.toISOString(), at('2026-11-10T09:30:00').toISOString());
  assert.equal(build.nextDue.toISOString(), at('2026-11-12T14:05:03').toISOString(), 'dated by the skip, two days on');
  assert.equal(build.failedPasses, 2, 'skips neither add to nor clear the failed passes');
});

test('a log the nightly trim just emptied reads from its earlier copy: a pass started before the trim is running, a finished one keeps its times (SP-458)', () => {
  const dir = scratch({ 'proj-loop-build.log': '', 'proj-loop-review.log': '' });
  try {
    writeFileSync(join(dir, 'proj-loop-build.log.1.gz'), gzipSync(`${start('loop-build', at('2026-12-01T01:58:00'))}\nworking\n`));
    writeFileSync(join(dir, 'proj-loop-review.log.1.gz'), gzipSync([
      start('loop-review', at('2026-12-01T01:00:00')),
      end('loop-review', at('2026-12-01T01:10:00')),
      sleeping('loop-review', at('2026-12-01T01:10:00')),
    ].join('\n') + '\n'));
    const { stages } = pipelineOf({ logDir: dir, slug: 'proj' }, { now: at('2026-12-01T02:01:00').getTime() });
    const build = stages.find((s) => s.job === 'loop-build');
    assert.equal(build.logged, true);
    assert.equal(build.running, true, 'the START in the copy, with no END after it');
    assert.equal(build.lastStart, at('2026-12-01T01:58:00').toISOString());
    const review = stages.find((s) => s.job === 'loop-review');
    assert.equal(review.running, false);
    assert.equal(review.lastEnd, at('2026-12-01T01:10:00').toISOString());
    assert.equal(review.nextDue, at('2026-12-01T01:40:00').toISOString());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a log holding a pass for its job never opens the earlier copy (SP-458)', () => {
  const dir = scratch({ 'proj-loop-build.log': start('loop-build', at('2026-12-01T03:00:00')) });
  try {
    const asked = [];
    const readEarlier = (log) => { asked.push(log); return { readable: true, text: '' }; };
    pipelineOf({ logDir: dir, slug: 'proj' }, { readEarlier });
    assert.ok(!asked.some((log) => log.endsWith('proj-loop-build.log')), `the build log's copy was read: ${asked}`);
    assert.ok(asked.some((log) => log.endsWith('proj-loop-review.log')), 'a log with nothing in it does look');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('no earlier copy is "no passes logged yet"; a damaged one is unreadable; neither throws (SP-458)', () => {
  const dir = scratch({ 'proj-loop-build.log': '', 'proj-loop-review.log': '' });
  try {
    writeFileSync(join(dir, 'proj-loop-review.log.1.gz'), 'damaged');
    const { stages } = pipelineOf({ logDir: dir, slug: 'proj' });
    const build = stages.find((s) => s.job === 'loop-build');
    assert.equal(build.logged, false);
    assert.equal(build.unreadable, undefined);
    const review = stages.find((s) => s.job === 'loop-review');
    assert.equal(review.logged, false);
    assert.equal(review.unreadable, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an earlier copy is decompressed once until it changes, not on every ask of the Console (SP-458)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pipeline-'));
  try {
    const log = join(dir, 'proj-relay.log');
    writeFileSync(`${log}.1.gz`, gzipSync('first\n'));
    const one = readEarlierTail(log);
    assert.equal(one.text, 'first\n');
    assert.equal(readEarlierTail(log), one, 'the same answer, not a second read');
    writeFileSync(`${log}.1.gz`, gzipSync('the next night\n'));
    assert.equal(readEarlierTail(log).text, 'the next night\n');
    rmSync(`${log}.1.gz`);
    assert.deepEqual(readEarlierTail(log), { readable: true, text: '' });
    mkdirSync(`${log}.1.gz`);
    assert.equal(readEarlierTail(log).readable, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// SP-468: on 2026-11-30 the Mini's disk filled and every relay pass for 40
// minutes died before its END line, while the Console said "running".
const ms = (s) => at(s).getTime();

test('relay passes that start and die with no END line: a START after a START is a failed pass, three of them make the stage failing and not running (SP-468)', () => {
  const dying = ['2026-11-30T13:44:00', '2026-11-30T13:54:00', '2026-11-30T14:04:00'].map((t) => [relayStart(at(t)), 'pulling main']).flat();
  const healthy = [relayStart(at('2026-11-30T13:34:00')), relayEnd(at('2026-11-30T13:34:30'))];
  // Three STARTs and no END, the newest past the relay's stall limit: three failed passes.
  const three = readStage([...healthy, ...dying].join('\n'), 'relay', { interval: 600, now: ms('2026-11-30T15:30:00') });
  assert.deepEqual(
    { failing: three.failing, failedPasses: three.failedPasses, running: three.running, failingSince: three.failingSince.toISOString(), failingReason: three.failingReason, nextDue: three.nextDue },
    { failing: true, failedPasses: 3, running: false, failingSince: at('2026-11-30T13:44:00').toISOString(), failingReason: FAILING_REASONS.stalled, nextDue: null },
  );
  // The outage as it ran: a fourth START a minute old after three that died. Not "running", and its tiles stop saying "Now".
  const fourth = readStage([...healthy, ...dying, relayStart(at('2026-11-30T14:14:00'))].join('\n'), 'relay', { interval: 600, now: ms('2026-11-30T14:15:00') });
  assert.deepEqual(
    [fourth.failing, fourth.failedPasses, fourth.running, fourth.failingReason],
    [true, 3, false, FAILING_REASONS.unfinished],
  );
  assert.equal(fourth.nextDue.toISOString(), at('2026-11-30T14:24:00').toISOString(), 'the next tick is still known');
  // Two dead and one fresh: not failing yet, and the fresh one is under way (the same three as bad exits need).
  const early = readStage([...healthy, ...dying].join('\n'), 'relay', { interval: 600, now: ms('2026-11-30T14:05:00') });
  assert.deepEqual([early.failing, early.failedPasses, early.running], [false, 2, true]);
  // A pass that finishes after them clears it.
  const back = readStage([...healthy, ...dying, relayEnd(at('2026-11-30T14:04:30'))].join('\n'), 'relay', { interval: 600, now: ms('2026-11-30T14:05:00') });
  assert.deepEqual([back.failing, back.failedPasses, back.running], [false, 0, false]);
});

test('one START with no END older than its stall limit is stuck: not running, nothing due, the stage failing; a fresh one, or a long healthy build, still runs (SP-468)', () => {
  const started = at('2026-11-30T10:00:00');
  const text = [start('loop-build', at('2026-11-30T09:00:00')), end('loop-build', at('2026-11-30T09:20:00')), sleeping('loop-build', at('2026-11-30T09:20:00')), start('loop-build', started), 'building'].join('\n');
  const limit = stallAfterOf('loop-build', 1800);
  const stuck = readStage(text, 'loop-build', { now: started.getTime() + limit * 1000 + 1000 });
  assert.deepEqual(
    { running: stuck.running, failing: stuck.failing, failedPasses: stuck.failedPasses, failingSince: stuck.failingSince.toISOString(), failingReason: stuck.failingReason, nextDue: stuck.nextDue, lastStart: stuck.lastStart.toISOString() },
    { running: false, failing: true, failedPasses: 1, failingSince: started.toISOString(), failingReason: FAILING_REASONS.stalled, nextDue: null, lastStart: started.toISOString() },
  );
  // A minute in: under way, exactly as before.
  const fresh = readStage(text, 'loop-build', { now: started.getTime() + 60_000 });
  assert.deepEqual([fresh.running, fresh.failing, fresh.failedPasses, fresh.failingReason, fresh.nextDue], [true, false, 0, null, null]);
  // Two and a half hours in (a build may run its two-hour limit and more to write its END): still running.
  const long = readStage(text, 'loop-build', { now: started.getTime() + 2.5 * 3600_000 });
  assert.deepEqual([long.running, long.failing], [true, false]);
});

test('the stall limit is several wake times for a lane, never shorter than a lane pass may run (SP-468)', () => {
  assert.equal(STALL_INTERVALS, 6);
  assert.equal(stallAfterOf('loop-build', 60), STALL_FLOOR, 'a lane set to wake every minute is not stuck inside its own time limit');
  assert.ok(STALL_FLOOR > 7200, 'longer than the runner\'s default two-hour pass limit');
  assert.equal(stallAfterOf('loop-review', 3600), 6 * 3600);
  assert.equal(stallAfterOf('loop-intake', null), Math.max(6 * INTERVALS['loop-intake'], STALL_FLOOR), 'no wake time known: its default');
});

test('the relay\'s stall limit follows its pass time limit, not its wake time (SP-468)', () => {
  const runner = readFileSync(join(REPO, 'scripts/run_relay.sh'), 'utf8');
  const passLimit = Number(runner.match(/^PASS_LIMIT="\$\{RELAY_PASS_LIMIT_SECONDS:-(\d+)\}"$/m)[1]);
  assert.ok(RELAY_STALL_AFTER > passLimit, `past run_relay.sh's ${passLimit}s pass limit, so a pass it is still allowed to finish is never called stuck`);
  assert.ok(RELAY_STALL_AFTER <= 20 * 60, 'short enough to flag the 2026-11-30 outage while it ran');
  for (const every of [60, 600, 1800, null]) assert.equal(stallAfterOf('relay', every), RELAY_STALL_AFTER);
});

test('the 2026-11-30 outage as the relay logged it: one pass died, the next sat open, and the stage stops saying running within a quarter of an hour (SP-468)', () => {
  // The real log: two STARTs, 13:44:05 and 13:54:07; the passes after them wrote nothing.
  const text = [relayStart(at('2026-11-30T13:34:00')), relayEnd(at('2026-11-30T13:36:00')), relayStart(at('2026-11-30T13:44:05')), relayStart(at('2026-11-30T13:54:07'))].join('\n');
  const read = (t) => readStage(text, 'relay', { interval: 600, now: ms(t) });
  // Six minutes into the second pass: it may yet finish.
  assert.deepEqual([read('2026-11-30T14:00:00').running, read('2026-11-30T14:00:00').failedPasses], [true, 1]);
  // Twenty minutes in, as the reviewer replayed it, and at 14:29 just before the relay recovered: stuck, not running.
  for (const t of ['2026-11-30T14:14:00', '2026-11-30T14:20:00', '2026-11-30T14:29:00']) {
    const stage = read(t);
    assert.deepEqual([stage.running, stage.failing, stage.failingReason, stage.nextDue], [false, true, FAILING_REASONS.stalled, null], t);
  }
});

test('GET /pipeline reads the clock it is given: a stuck lane is not running and its reason is the fixed words (SP-468)', () => {
  const dir = scratch({ 'proj-loop-review.log': [start('loop-review', at('2026-11-30T08:00:00')), 'SECRET-LOOKING report'].join('\n') });
  try {
    const review = pipelineOf({ logDir: dir, slug: 'proj' }, { now: ms('2026-11-30T14:00:00') }).stages.find((s) => s.job === 'loop-review');
    assert.deepEqual(
      [review.logged, review.running, review.nextDue, review.failing, review.failedPasses, review.failingReason],
      [true, false, null, true, 1, 'is stuck partway through a pass'],
    );
    const fresh = pipelineOf({ logDir: dir, slug: 'proj' }, { now: ms('2026-11-30T08:05:00') }).stages.find((s) => s.job === 'loop-review');
    assert.deepEqual([fresh.running, fresh.failing], [true, false]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('pipelineOf reads the relay tick file by the lane name, and the slug when there is none', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pipe-lane-'));
  try {
    writeFileSync(join(dir, 'renamed-relay.interval'), '123\n');
    const relay = (ref) => pipelineOf(ref).stages.find((s) => s.job === 'relay').used;
    assert.equal(relay({ logDir: dir, slug: 'tracker-slug', lane: 'renamed' }), 123);
    assert.equal(relay({ logDir: dir, slug: 'renamed' }), 123, 'no lane: the slug names the file');
    assert.notEqual(relay({ logDir: dir, slug: 'tracker-slug' }), 123);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── SP-580: a spent Claude usage limit is named, with when it resets ────────
test('passes Claude refused for a spent usage limit say so, with the reset time in its fixed shape, and nothing else from the line (SP-580)', () => {
  const said = (reset, kind = 'weekly') => `You've hit your ${kind} limit · resets ${reset} (America/Denver)`;
  const limited = (reset, kind) => [0, 30, 59].flatMap((m) => lanePass('loop-intake', at(`2026-12-11T16:${String(m).padStart(2, '0')}:00`), [said(reset, kind)], 1));
  const today = readStage(limited('4pm').join('\n'), 'loop-intake');
  assert.deepEqual([today.failing, today.failingReason, today.limitResets], [true, FAILING_REASONS.usageLimit, '4pm']);
  assert.equal(readStage(limited('Dec 5 at 4pm').join('\n'), 'loop-intake').limitResets, 'Dec 5 at 4pm');
  // The 5-hour and session limits are named too, even with "out of usage credits" after the zone.
  assert.equal(readStage(limited('10pm', '5-hour').join('\n'), 'loop-intake').limitResets, '10pm');
  assert.equal(readStage(limited('2:50am', 'session').join('\n'), 'loop-intake').limitResets, '2:50am');
  // A reset in no shape it knows still names the limit, and carries no text.
  const odd = readStage(limited('<script>soon').join('\n'), 'loop-intake');
  assert.deepEqual([odd.failingReason, odd.limitResets], [FAILING_REASONS.failing, null]);
  // Only the NEWEST failed pass decides: a limit two passes back, then other trouble, is "keeps failing".
  const mixed = [...limited('4pm').slice(0, 8), ...lanePass('loop-intake', at('2026-12-11T17:30:00'), ['FAILED: other'], 1)];
  assert.deepEqual([readStage(mixed.join('\n'), 'loop-intake').failingReason, readStage(mixed.join('\n'), 'loop-intake').limitResets], [FAILING_REASONS.failing, null]);
  // Under three failures in a row: no reason and no reset time.
  const two = readStage(limited('4pm').slice(0, 8).join('\n'), 'loop-intake');
  assert.deepEqual([two.failing, two.limitResets], [false, null]);
});

test('a lane whose newest word is "held for disk space" shows paused as disk, with the reason, until a pass starts (SP-811)', () => {
  const held = `[loop-runner] 22:10:00 held for disk space: 15.0 GB free, below the 20 GB limit for new builds; starts again above 25 GB — not starting /loop-build; a pass already running finishes`;
  const dir = scratch({
    'proj-loop-build.log': [
      `===== ${logDate(at('2026-12-27T21:00:00'))} START /loop-build =====`, end('loop-build', at('2026-12-27T21:30:00')),
      held, `===== ${logDate(at('2026-12-27T22:10:00'))} PAUSED /loop-build =====`, sleeping('loop-build', at('2026-12-27T22:10:00')),
    ].join('\n'),
    'proj-relay.log': [held, `===== ${logDate(at('2026-12-27T22:10:00'))} START /relay =====`].join('\n'),
  });
  try {
    const by = Object.fromEntries(pipelineOf({ logDir: dir, slug: 'proj' }, { controls: [], now: ms('2026-12-27T22:20:00') }).stages.map((s) => [s.job, s]));
    assert.equal(by['loop-build'].paused, 'disk');
    assert.match(by['loop-build'].held, /^held for disk space: 15\.0 GB free, below the 20 GB limit/);
    assert.doesNotMatch(by['loop-build'].held, /not starting/);
    assert.equal(by.relay.paused, null, 'the relay is never shown held');
    const sw = pipelineOf({ logDir: dir, slug: 'proj' }, { controls: [{ key: 'paused.loop-build', value: 'on' }], now: ms('2026-12-27T22:20:00') }).stages.find((s) => s.job === 'loop-build');
    assert.equal(sw.paused, 'lane', 'a switch on the Settings page wins');
    const dead = Object.fromEntries(pipelineOf({ logDir: dir, slug: 'proj' }, { controls: [], now: ms('2026-12-30T22:20:00') }).stages.map((s) => [s.job, s]));
    assert.equal(dead['loop-build'].held, null, 'a lane whose held line is days old is not shown held');
    assert.equal(dead['loop-build'].paused, null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(heldForDisk(`${held}\n===== ${logDate(at('2026-12-27T22:40:00'))} START /loop-build =====`), null, 'a START after the hold means it lifted');
  assert.equal(heldForDisk(''), null);
  const paused = `===== ${logDate(at('2026-12-27T22:10:00'))} PAUSED /loop-build =====`;
  assert.equal(heldForDisk(`${held}\n${paused}\n===== ${logDate(at('2026-12-27T22:40:00'))} SKIP /loop-build (no work; Claude not started) =====`), null, 'a SKIP after the hold means it lifted (a lane that wakes with room and no work never logs a START)');
  assert.equal(heldForDisk(`${held}\n${paused}\n===== ${logDate(at('2026-12-27T22:40:00'))} END /loop-build (exit 0) =====`), null, 'an END lifts it too');
  assert.match(heldForDisk(`${held}\n${paused}\n[loop-runner] 22:20:00 sleeping 1800s before the next /loop-build`), /^held for disk space: 15\.0 GB/, 'the sleeping line is not a pass');
  assert.equal(heldForDisk(`===== ${logDate(at('2026-12-27T21:00:00'))} START /loop-build =====\nThe report: lanes held for disk space now show on the Console.\n===== ${logDate(at('2026-12-27T21:30:00'))} END /loop-build (exit 0) =====`), null, "a pass's own report that says the words is not a hold");
  assert.equal(heldForDisk(`${held}\nsomething else\n${paused}`), null, "the runner's line must be directly followed by its PAUSED line");
  const fresh = { now: ms('2026-12-27T22:20:00'), maxAgeMs: heldFreshMs(1800) };
  assert.match(heldForDisk(`${held}\n${paused}`, fresh), /^held for disk space: 15\.0 GB/, 'a recent hold counts');
  assert.equal(heldForDisk(`${held}\n${paused}`, { now: ms('2026-12-27T22:10:00') + 8 * 24 * 3600 * 1000, maxAgeMs: heldFreshMs(1800) }), null, 'an 8-day-old hold (a dead lane) does not');
  assert.equal(heldForDisk(`${held}\n${paused}`, { now: ms('2026-12-27T22:10:00') + (2 * 1800 + 300) * 1000 + 1, maxAgeMs: heldFreshMs(1800) }), null, 'just past two wakes and five minutes');
  assert.match(heldForDisk(`${held}\n${paused}`, { now: ms('2026-12-27T22:10:00') + (2 * 1800 + 300) * 1000, maxAgeMs: heldFreshMs(1800) }), /held for disk space/, 'exactly at the limit still counts');
});
