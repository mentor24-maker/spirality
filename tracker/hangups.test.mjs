import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from './store.mjs';
import { createHangups } from './hangups.mjs';
import { boardOf, consoleOf, everyProjectBoardOf, commentsOf } from './pageData.mjs';

function fixture() {
  let clock = Date.parse('2026-12-27T08:00:00Z');
  const now = () => clock;
  const store = openStore(':memory:', { now: () => new Date(clock).toISOString() });
  const advance = (ms) => { clock += ms; };
  const human = store.createActor({ kind: 'human', name: 'Operator' });
  const machine = store.createActor({ kind: 'machine', name: 'loop-build' });
  store.createProject({ slug: 'alpha', name: 'Alpha', prefix: 'AL', operator: human.id, repo: 'ex/alpha' });
  return { store, human, machine, now, advance };
}
const HOUR = 3_600_000;

test('a ticket quiet past quiet.hours + 1 is hung up, with a reason, a move and the chain it holds', async () => {
  const { store, machine, now, advance } = fixture();
  const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Secret Name A', status: 'Building' });
  const b = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Secret Name B', status: 'Queued', description: `Waits on: ${a.id}` });
  const logs = [];
  const hangups = createHangups({ store, now, log: (l) => logs.push(l) });
  advance(2.5 * HOUR);
  await hangups.check();
  assert.equal(hangups.hangupFor(a, commentsOf(store, a.id)), null, '2.5 hours is under the 3 hour line');
  advance(1 * HOUR);
  const r = await hangups.check();
  assert.deepEqual([r.checked, r.hungUp], [2, 1]);
  const h = hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id));
  assert.equal(h.move, 'The build loop');
  assert.equal(h.holdsUp, 1);
  assert.match(h.reason, /Building/);
  assert.doesNotMatch(h.reason, /Secret Name/);
  assert.equal(hangups.hangupFor(store.getTicket(b.id), commentsOf(store, b.id)), null, 'only the cause is flagged');
  assert.match(logs.at(-1), /^hangups: checked 2 ticket\(s\), 1 hung up, 0 could not be told$/);
});

test('a comment or status change after the check clears the flag at once', async () => {
  const { store, machine, now, advance } = fixture();
  const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'Building' });
  const hangups = createHangups({ store, now });
  advance(4 * HOUR);
  await hangups.check();
  assert.ok(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)));
  store.postComment({ ticket: a.id, author: machine.id, body: 'still here' });
  assert.equal(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)), null);
});

test('a finished pull request is flagged 20 minutes after the check first saw it; an unreadable one is counted, never flagged', async () => {
  const { store, machine, now, advance } = fixture();
  const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'In review' });
  store.postComment({ ticket: a.id, author: machine.id, body: 'PR opened: https://github.com/ex/alpha/pull/9' });
  let state = 'MERGED';
  const hangups = createHangups({ store, now, stateOf: async () => state });
  await hangups.check();
  advance(19 * 60_000);
  await hangups.check();
  assert.equal(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)), null);
  advance(2 * 60_000);
  await hangups.check();
  assert.match(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)).reason, /merged/);
  state = null;
  const logs = [];
  const unread = createHangups({ store, now, stateOf: async () => null, log: (l) => logs.push(l) });
  await unread.check();
  assert.equal(unread.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)), null);
  assert.match(logs.at(-1), /, 1 could not be told$/);
});

test('a check that throws is logged, the last answer and its time stay', async () => {
  const { store, machine, now, advance } = fixture();
  store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'Building' });
  const logs = [];
  const hangups = createHangups({ store, now, log: (l) => logs.push(l) });
  await hangups.check();
  const at = hangups.checkedAt();
  advance(HOUR);
  store.listProjects = () => { throw new Error('boom'); };
  assert.equal(await hangups.check(), null);
  assert.equal(hangups.checkedAt(), at);
  assert.match(logs.at(-1), /check failed.*boom/);
});

test('a paused lane is not quiet; switching it back on restarts the clock', async () => {
  const { store, human, machine, now, advance } = fixture();
  const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'Building' });
  store.setPipelineSetting({ project: 'alpha', setting: 'paused.loop-build', value: 'on', actor: human.id });
  const hangups = createHangups({ store, now });
  advance(5 * HOUR);
  await hangups.check();
  assert.equal(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)), null);
  store.setPipelineSetting({ project: 'alpha', setting: 'paused.loop-build', value: 'off', actor: human.id });
  advance(1 * HOUR);
  await hangups.check();
  assert.equal(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)), null);
  advance(3 * HOUR);
  await hangups.check();
  assert.ok(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)));
});

test('the pages carry hangup and hangupsCheckedAt; reads run no check', async () => {
  const { store, human, machine, now, advance } = fixture();
  const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'Building' });
  let reads = 0;
  const hangups = createHangups({ store, now, stateOf: async () => { reads += 1; return 'OPEN'; } });
  assert.equal(consoleOf(store, { now: now(), hangups }).hangupsCheckedAt, null);
  advance(4 * HOUR);
  await hangups.check();
  const before = reads;
  const c = consoleOf(store, { now: now(), hangups });
  assert.equal(c.hangupsCheckedAt, hangups.checkedAt());
  assert.equal(c.tickets.find((t) => t.id === a.id).hangup.move, 'The build loop');
  const board = boardOf(store, 'alpha', { viewerId: human.id, hangups });
  assert.equal(board.hangupsCheckedAt, hangups.checkedAt());
  assert.ok(board.columns.flatMap((col) => col.tickets).find((t) => t.id === a.id).hangup);
  assert.equal(everyProjectBoardOf(store, { viewerId: human.id, hangups }).hangupsCheckedAt, hangups.checkedAt());
  assert.equal(reads, before);
  assert.equal(consoleOf(store, { now: now() }).tickets[0].hangup, null);
});

test('a failed read keeps the first sighting of a finished pull request; an open one clears it', async () => {
  const { store, machine, now, advance } = fixture();
  const a = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'In review' });
  store.postComment({ ticket: a.id, author: machine.id, body: 'PR opened: https://github.com/ex/alpha/pull/9' });
  let state = 'MERGED';
  const hangups = createHangups({ store, now, stateOf: async () => state });
  await hangups.check();
  advance(10 * 60_000);
  state = null;
  await hangups.check();
  advance(11 * 60_000);
  state = 'MERGED';
  await hangups.check();
  assert.match(hangups.hangupFor(store.getTicket(a.id), commentsOf(store, a.id)).reason, /merged/);
});

test('rule 5 counts from the status change that finished the blocker, not a later edit to it', async () => {
  const { store, machine, now, advance } = fixture();
  const blocker = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'B', status: 'Building' });
  const q = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Q', status: 'Queued', description: `Only a hand-run session may build this ticket: x\nWaits on: ${blocker.id}` });
  store.changeTicket(blocker.id, { actor: machine.id, status: 'Live' });
  advance(3 * HOUR);
  store.changeTicket(blocker.id, { actor: machine.id, tags: ['edited'] });
  const hangups = createHangups({ store, now });
  await hangups.check();
  const h = hangups.hangupFor(store.getTicket(q.id), commentsOf(store, q.id));
  assert.equal(h.move, 'A hand-run session');
  assert.equal(h.rule, 'hand-run-free', 'the page needs the rule to word the prompt (SP-884)');
});

test('a blocker moved to another project is not called missing, and the chain counts it', async () => {
  const { store, machine, now } = fixture();
  store.createProject({ slug: 'beta', name: 'Beta', prefix: 'BE', operator: null, repo: 'ex/beta' });
  const blocker = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'B', status: 'Building' });
  const q = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Q', status: 'Queued', description: `Waits on: ${blocker.id}` });
  const moved = store.moveTicket(blocker.id, { project: 'beta', actor: machine.id }).ticket;
  const hangups = createHangups({ store, now });
  await hangups.check();
  assert.equal(hangups.hangupFor(store.getTicket(q.id), commentsOf(store, q.id)), null, 'waiting on an open moved ticket is not "never starts"');
  assert.ok(moved.id !== blocker.id);
});

test('a hand-run-only ticket sharing a file with an open pull request is held, not flagged free', async () => {
  const { store, machine, now, advance } = fixture();
  store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Other', status: 'Building', description: 'Likely files: tracker/server.mjs' });
  const other = store.listTickets('alpha')[0];
  store.recordPrFiles({ project: 'alpha', number: 9, ticket: other.id, repo: 'ex/alpha', files: ['tracker/server.mjs'], actor: machine.id });
  const q = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Q', status: 'Queued', description: 'Only a hand-run session may build this ticket: x\nLikely files: tracker/server.mjs' });
  advance(3 * HOUR);
  const hangups = createHangups({ store, now });
  await hangups.check();
  assert.equal(hangups.hangupFor(store.getTicket(q.id), commentsOf(store, q.id)), null);
  const free = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'Free', status: 'Queued', description: 'Only a hand-run session may build this ticket: x\nLikely files: docs/other.md' });
  advance(3 * HOUR);
  await hangups.check();
  assert.equal(hangups.hangupFor(store.getTicket(free.id), commentsOf(store, free.id)).move, 'A hand-run session');
});

test('the boards send the short description of a ticket a hand-run session moves, and of no other (SP-884)', async () => {
  const { store, human, machine, now, advance } = fixture();
  const byHand = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'A', status: 'Queued', description: 'Only a hand-run session may build this ticket: it needs a person.\n\n## Brief\nPlug it in.' });
  const never = store.fileTicket({ project: 'alpha', actor: machine.id, name: 'B', status: 'Queued', description: '## Brief\nNever starts.\n\nWaits on: the design review' });
  const hangups = createHangups({ store, now });
  advance(3 * HOUR);
  await hangups.check();
  for (const board of [boardOf(store, 'alpha', { viewerId: human.id, hangups }), everyProjectBoardOf(store, { viewerId: human.id, hangups })]) {
    const tickets = new Map(board.columns.flatMap((c) => c.tickets).map((t) => [t.id, t]));
    assert.equal(tickets.get(byHand.id).hangup.move, 'A hand-run session');
    assert.equal(tickets.get(byHand.id).summary, 'Plug it in.');
    assert.ok(tickets.get(never.id).hangup);
    assert.ok(!('summary' in tickets.get(never.id)));
  }
});
