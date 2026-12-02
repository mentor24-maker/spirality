// Tests for lib/logTrim.mjs and its runs from scripts/trim_logs.mjs and
// scripts/run_backup.sh (SP-485: the tracker's log reached 560 MB untrimmed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DEFAULT_LIMIT_MB, earlierCopyOf, logsIn, readEarlierCopy, trimLogs, trimOne } from './logTrim.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sp485-trim-'));
const lines = (n, tag = 'GET /tickets/SP-1 200 actor=3') => Array.from({ length: n }, (_, i) => `${i} ${tag}\n`).join('');

test('the default limit is 50 MB', () => {
  assert.equal(DEFAULT_LIMIT_MB, 50);
});

test('only plain *.log files directly in the folder are covered', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'a-relay.log'), 'x');
    fs.writeFileSync(path.join(dir, 'b-tracker.log'), 'x');
    fs.writeFileSync(path.join(dir, 'a-relay.log.1.gz'), 'x');
    fs.writeFileSync(path.join(dir, 'state.json'), 'x');
    fs.mkdirSync(path.join(dir, 'lane.lock'));
    fs.mkdirSync(path.join(dir, 'folder.log'));
    fs.mkdirSync(path.join(dir, 'onboard'));
    fs.writeFileSync(path.join(dir, 'onboard', 'deep.log'), 'x');
    fs.symlinkSync(path.join(dir, 'b-tracker.log'), path.join(dir, 'link.log'));
    assert.deepEqual(logsIn(dir).map((p) => path.basename(p)), ['a-relay.log', 'b-tracker.log']);
    assert.deepEqual(logsIn(path.join(dir, 'missing')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a log over the limit moves whole into one compressed earlier copy and starts again empty; a small one is left alone', async () => {
  const dir = tmp();
  try {
    const big = path.join(dir, 'spirality-tracker.log');
    const small = path.join(dir, 'spirality-relay.log');
    const bigText = lines(30000); // ~1 MB
    fs.writeFileSync(big, bigText);
    fs.writeFileSync(small, 'one line\n');
    const r = await trimLogs({ dir, limitMb: 0.5 });
    assert.deepEqual(r.failed, []);
    assert.equal(r.checked, 2);
    assert.deepEqual(r.trimmed, [{ log: big, bytes: Buffer.byteLength(bigText) }]);
    assert.equal(fs.statSync(big).size, 0, 'the log starts again from empty');
    assert.equal(gunzipSync(fs.readFileSync(`${big}.1.gz`)).toString(), bigText, 'every line is in the earlier copy');
    assert.ok(fs.statSync(`${big}.1.gz`).size < bigText.length / 5, 'and it is compressed');
    assert.equal(fs.readFileSync(small, 'utf8'), 'one line\n');
    assert.equal(fs.existsSync(`${small}.1.gz`), false);
    assert.equal(fs.readdirSync(dir).some((f) => f.endsWith('.partial')), false, 'no partial file is left');

    // The next time, the older copy is dropped for the newer one.
    const second = lines(30000, 'second stretch');
    fs.writeFileSync(big, second);
    await trimLogs({ dir, limitMb: 0.5 });
    assert.equal(gunzipSync(fs.readFileSync(`${big}.1.gz`)).toString(), second);
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.gz')), ['spirality-tracker.log.1.gz'], 'one earlier copy, never more');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a writer holding the log open in append mode carries on at the start after the trim, with no gap', async () => {
  const dir = tmp();
  try {
    const log = path.join(dir, 'x.log');
    const fd = fs.openSync(log, 'a'); // what launchd's StandardOutPath and bash's >> do
    try {
      fs.writeSync(fd, lines(1000));
      await trimOne(log);
      fs.writeSync(fd, 'after the trim\n');
    } finally { fs.closeSync(fd); }
    assert.equal(fs.readFileSync(log, 'utf8'), 'after the trim\n');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a log that cannot be trimmed is said, left as it was, and never stops the rest', async () => {
  const dir = tmp();
  try {
    const stuck = path.join(dir, 'a-stuck.log');
    const fine = path.join(dir, 'b-fine.log');
    fs.writeFileSync(stuck, lines(2000));
    fs.writeFileSync(fine, lines(2000));
    // The earlier copy's name is taken by a folder, so it cannot be written.
    fs.mkdirSync(`${stuck}.1.gz`);
    fs.writeFileSync(path.join(`${stuck}.1.gz`, 'keep'), 'x');
    const r = await trimLogs({ dir, limitMb: 0.01 });
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].log, stuck);
    assert.equal(fs.readFileSync(stuck, 'utf8'), lines(2000), 'the stuck log is untouched');
    assert.deepEqual(r.trimmed.map((t) => t.log), [fine]);
    assert.equal(fs.readdirSync(dir).some((f) => f.endsWith('.partial')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a missing folder or a bad limit is refused', async () => {
  await assert.rejects(trimLogs({}), /no log folder given/);
  await assert.rejects(trimLogs({ dir: '/nonexistent/sp485' }), /does not exist/);
  await assert.rejects(trimLogs({ dir: os.tmpdir(), limitMb: 0 }), /above 0/);
  await assert.rejects(trimLogs({ dir: os.tmpdir(), limitMb: Number('x') }), /above 0/);
});

test('scripts/trim_logs.mjs says OK, or FAILED with exit 1', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'a.log'), lines(2000));
    const ok = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'trim_logs.mjs'), '--dir', dir, '--limit-mb', '0.01'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /log trimmed: .*a\.log \(0\.\d MB moved to .*a\.log\.1\.gz\)/);
    assert.match(ok.stdout, /log trim OK: 1 log\(s\) in .* checked, 1 over 0\.01 MB trimmed\./);

    const envLimit = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'trim_logs.mjs'), '--dir', dir], { encoding: 'utf8', env: { ...process.env, LOG_TRIM_LIMIT_MB: '7' } });
    assert.match(envLimit.stdout, /0 over 7 MB trimmed/);

    const bad = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'trim_logs.mjs'), '--dir', path.join(dir, 'gone')], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /log trim FAILED: the log folder .*gone does not exist\. No log was trimmed\./);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the nightly backup job trims its log folder first, still backs up when the trim fails, and fails a good night on a failed trim', () => {
  const dir = tmp();
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'lib'));
    fs.mkdirSync(path.join(repo, 'tracker'));
    fs.copyFileSync(path.join(REPO, 'scripts', 'run_backup.sh'), path.join(repo, 'scripts', 'run_backup.sh'));
    fs.copyFileSync(path.join(REPO, 'scripts', 'trim_logs.mjs'), path.join(repo, 'scripts', 'trim_logs.mjs'));
    fs.copyFileSync(path.join(REPO, 'lib', 'logTrim.mjs'), path.join(repo, 'lib', 'logTrim.mjs'));
    // A stand-in backup that says whether the big log was already trimmed when it ran.
    const logs = path.join(dir, 'logs');
    fs.mkdirSync(logs);
    const big = path.join(logs, 'p-tracker.log');
    fs.writeFileSync(path.join(repo, 'tracker', 'backup.mjs'),
      `import fs from 'node:fs';\nconsole.log('backup ran; tracker log now ' + fs.statSync(${JSON.stringify(big)}).size + ' bytes');\n`
      + 'process.exit(Number(process.env.BACKUP_EXIT || 0));\n');
    const log = path.join(logs, 'p-tracker-backup.log');
    const run = (extra = {}) => spawnSync('/bin/bash', [path.join(repo, 'scripts', 'run_backup.sh'), process.execPath, 'tracker-backup', log, path.join(dir, 'stamp')],
      { encoding: 'utf8', timeout: 60000, env: { PATH: '/usr/bin:/bin', HOME: dir, LOG_TRIM_LIMIT_MB: '0.01', ...extra } });

    fs.writeFileSync(big, lines(2000));
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /log trimmed: .*p-tracker\.log/);
    assert.match(good.stdout, /backup ran; tracker log now 0 bytes/, 'the trim runs before the backup');
    assert.ok(fs.existsSync(`${big}.1.gz`));

    fs.writeFileSync(big, lines(2000));
    fs.rmSync(`${big}.1.gz`);
    fs.mkdirSync(`${big}.1.gz`);
    fs.writeFileSync(path.join(`${big}.1.gz`, 'keep'), 'x');
    const trimFailed = run();
    assert.equal(trimFailed.status, 1, 'a failed trim fails an otherwise good night');
    assert.match(trimFailed.stderr, /log trim FAILED: .*p-tracker\.log/);
    assert.match(trimFailed.stdout, /backup ran/, 'and the backup still runs');

    const bothFailed = run({ BACKUP_EXIT: '3' });
    assert.equal(bothFailed.status, 3, 'the backup\'s own failure is the exit said');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the earlier copy reads back as the text the trim moved, two gzip members as one; no copy is empty text (SP-458)', async () => {
  const dir = tmp();
  try {
    const log = path.join(dir, 'p-loop-build.log');
    assert.equal(earlierCopyOf(log), `${log}.1.gz`);
    assert.deepEqual(readEarlierCopy(log), { readable: true, text: '' }, 'no copy yet');
    fs.writeFileSync(log, '===== 2026-12-01 01:00:00 START /loop-build =====\n');
    await trimOne(log);
    // A line written while the copy was compressed lands as a second member.
    fs.appendFileSync(`${log}.1.gz`, gzipSync('late line\n'));
    assert.deepEqual(readEarlierCopy(log), { readable: true, text: '===== 2026-12-01 01:00:00 START /loop-build =====\nlate line\n' });
    assert.deepEqual(readEarlierCopy(log, { tailBytes: 12 }), { readable: true, text: 'late line\n' }, 'the end only, from a whole line');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a damaged earlier copy reads as unreadable, never a throw (SP-458)', () => {
  const dir = tmp();
  try {
    const log = path.join(dir, 'p-relay.log');
    fs.writeFileSync(`${log}.1.gz`, 'not gzip at all');
    const read = readEarlierCopy(log);
    assert.equal(read.readable, false);
    assert.match(read.why, /damaged/);
    fs.rmSync(`${log}.1.gz`);
    fs.mkdirSync(`${log}.1.gz`);
    assert.equal(readEarlierCopy(log).readable, false, 'a folder in its place is unreadable too');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
