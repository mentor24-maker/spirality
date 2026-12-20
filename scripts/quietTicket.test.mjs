// scripts/quiet_ticket.mjs (SP-631), driven with every read and write handed in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runQuietTicket, readAll, readRecord, writeRecord } from './quiet_ticket.mjs';

const NOW = Date.parse('2026-12-18T01:00:00.000Z');
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const config = { projectSlug: 'rs', busProject: 'bus', trackerUrl: 'http://t' };
const clock = () => { let v = ''; return { read: () => v, write: (x) => { v = x; } }; };

function harness({ own, others = [], record = [] }) {
  const state = { record, posts: [], lines: [], paused: false, failPost: false };
  const run = (extra = {}) => runQuietTicket({
    argv: ['--check', '--force'], config, now: NOW, readClock: clock(),
    readTickets: () => ({ own, all: [...own, ...others], unread: [] }),
    readRecord: () => state.record,
    writeRecord: (r) => { state.record = r; return null; },
    paused: () => ({ paused: state.paused, why: 'test' }),
    post: (text) => { if (state.failPost) return { ok: false, why: 'down' }; state.posts.push(text); return { ok: true }; },
    out: (l) => state.lines.push(l),
    ...extra,
  });
  return { state, run };
}

const rs14 = { id: 'RS-14', name: 'Switch Reel Spinner over to its own app', status: 'building', statusSince: ago(25),
  comments: [{ at: ago(4.4), author: { name: 'reel-spinner hand-run', kind: 'machine' } }], waitsOn: [] };
const waiters = Array.from({ length: 18 }, (_, i) => ({ id: `SC-${i}`, waitsOn: ['rs-14'] }));

test('RS-14: one ALARM post, recorded; a second pass says nothing; moving gives one closing line', () => {
  const h = harness({ own: [rs14], others: waiters });
  assert.equal(h.run(), 0);
  assert.equal(h.state.posts.length, 1);
  assert.match(h.state.posts[0], /^ALARM: RS-14 .*18 tickets wait on it/s);
  assert.equal(h.state.record.length, 1);
  assert.ok(h.state.record[0].lastPostedAt);

  assert.equal(h.run(), 0);
  assert.equal(h.state.posts.length, 1, 'not said again inside 6 hours');

  const moved = { ...rs14, comments: [{ at: ago(0.1), author: { name: 'reel-spinner hand-run', kind: 'machine' } }] };
  const again = harness({ own: [moved], others: waiters, record: h.state.record });
  assert.equal(again.run(), 0);
  assert.equal(again.state.posts.length, 1);
  assert.match(again.state.posts[0], /moving again/);
  assert.ok(again.state.record[0].movedAt);
  assert.equal(again.state.record.length, 1);
});

test('a failed post is not recorded as said, and exits 1', () => {
  const h = harness({ own: [rs14] });
  h.state.failPost = true;
  assert.equal(h.run(), 1);
  assert.equal(h.state.record[0].lastPostedAt, null);
  h.state.failPost = false;
  assert.equal(h.run(), 0);
  assert.equal(h.state.posts.length, 1);
});

test('--dry-run posts and writes nothing', () => {
  const h = harness({ own: [rs14] });
  assert.equal(h.run({ argv: ['--check', '--dry-run', '--force'] }), 0);
  assert.equal(h.state.posts.length, 0);
  assert.deepEqual(h.state.record, []);
  assert.ok(h.state.lines.join('\n').includes('this is what would go to the bus'));
});

test('paused relay: nothing posted, nothing marked said', () => {
  const h = harness({ own: [rs14] });
  h.state.paused = true;
  assert.equal(h.run(), 0);
  assert.equal(h.state.posts.length, 0);
  assert.equal(h.state.record[0].lastPostedAt, null);
});

test('a failed read says CANNOT TELL and exits 2; nothing quiet says so', () => {
  const h = harness({ own: [] });
  assert.equal(h.run({ readTickets: () => { throw new Error('door down'); } }), 2);
  assert.match(h.state.lines.join('\n'), /CANNOT TELL/);
  const quietOne = harness({ own: [] });
  assert.equal(quietOne.run({ argv: [] }), 0);
  assert.match(quietOne.state.lines.join('\n'), /quiet-ticket: no ticket has gone quiet/);
});

test('without --check it reports only: exit 1 on a quiet ticket, no post, no record', () => {
  const h = harness({ own: [rs14] });
  assert.equal(h.run({ argv: [] }), 1);
  assert.equal(h.state.posts.length, 0);
  assert.deepEqual(h.state.record, []);
});

test('no bus: exit 2 on --check', () => {
  const h = harness({ own: [rs14] });
  assert.equal(h.run({ config: { projectSlug: 'rs' } }), 2);
});

test('readAll counts other projects, and names one it cannot read', () => {
  const calls = [];
  const run = (args) => {
    calls.push(args.join(' '));
    if (args.includes('bad')) throw new Error('nope');
    return args.includes('--project') ? [{ id: 'SC-1', waitsOn: ['rs-14'] }] : [{ id: 'RS-14' }];
  };
  const r = readAll({ ownSlug: 'rs', run, projects: () => ['rs', 'sc', 'bad'] });
  assert.equal(r.own[0].id, 'RS-14');
  assert.ok(calls[0].includes('--comments'));
  assert.equal(r.all.length, 2, 'own plus sc');
  assert.match(r.unread.join(), /^bad \(/);
  const down = readAll({ ownSlug: 'rs', run, projects: () => { throw new Error('no list'); } });
  assert.match(down.unread.join(), /other projects/);
});

test('the record file round-trips', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'quiet-')), 'rec.jsonl');
  assert.deepEqual(readRecord(file), []);
  assert.equal(writeRecord(file, [{ ticket: 'SP-1', cause: '' }]), null);
  writeFileSync(file, `${readFileSync(file, 'utf8')}garbage\n`);
  assert.deepEqual(readRecord(file), [{ ticket: 'SP-1', cause: '' }]);
});

test('SP-632: the Settings page line is used and printed first; a failed read falls back and says so', async () => {
  const { readQuietHours } = await import('./quiet_ticket.mjs');
  const quietFor = (h) => ({ id: 'RS-9', name: 'A ticket', status: 'building', statusSince: ago(h), comments: [], waitsOn: [] });
  const six = harness({ own: [quietFor(3), { ...quietFor(7), id: 'RS-10' }] });
  assert.equal(six.run({ readHours: () => ({ hours: 6, note: '' }) }), 0);
  assert.match(six.state.lines[0], /^quiet-ticket: using quiet\.hours=6 \(from the Settings page\)\./);
  assert.equal(six.state.record.length, 1);
  assert.equal(six.state.record[0].ticket, 'RS-10', 'quiet 3 hours is under 6, quiet 7 is over');

  const failed = readQuietHours({ run: () => ({ status: 1, stderr: 'tracker down\n' }) });
  assert.equal(failed.hours, 2);
  assert.match(failed.note, /could not read the Settings page \(tracker down\), using the default of 2 hours/);
  const fb = harness({ own: [quietFor(3)] });
  fb.run({ readHours: () => failed });
  assert.match(fb.state.lines[0], /quiet\.hours=2 \(could not read the Settings page/);
  assert.equal(fb.state.record.length, 1, 'a failed read never silences the check');

  assert.equal(readQuietHours({ run: () => ({ status: 0, stdout: 'wip-cap=5\nquiet.hours=2\n' }) }).hours, 2);
});
